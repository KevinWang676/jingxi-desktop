import type { TranslationKey, TranslationParams } from '../../../i18n/index.js'
import { throwIfAborted } from '../../../utils/abort.js'
import { buildEditPrompt, buildGreetingPrompt } from '../../chat/prompts/builderEdit.js'
import { buildIdentifyPrompt } from '../../chat/prompts/builderIdentify.js'
import {
  buildKnowledgePrompt,
  buildOriginalPrompt,
  buildSynthesizePrompt,
} from '../../chat/prompts/builderSynthesize.js'
import { LIMITS, normalizeCharacter, type Character } from '../types.js'
import {
  parseCandidates,
  resolveCandidates,
  type Candidate,
  type IdentifyOutcome,
} from './candidates.js'
import {
  assembleCard,
  CONTENT_FIELDS,
  diffCards,
  parseEdit,
  previewCard,
  type Assembled,
  type FieldChange,
  type RefreshDiff,
} from './card.js'
import { extractFields, extractJsonObject, scanJson } from './json.js'
import {
  budgetMaterial,
  cleanPageText,
  excerptsOf,
  MAX_SEARCHES,
  pickPages,
  planQueries,
  rankHits,
  type Material,
  type Query,
  type SearchHit,
} from './sources.js'

/**
 * 角色生成的流程：确认是哪一位 → 查资料 → 写档案；以及之后的重新查资料、让 AI 帮我改、换开场白、原创角色起草。
 * 搜索、读网页与模型调用都从 deps 传入：这里只管顺序、预算与出错时怎么办，可以用假的依赖单独测试。
 */

export type ModelRequest = {
  system: string
  user: string
  /** 是否开思考。目前所有步骤都不开，原因见 synthesize */
  thinking: boolean
  maxTokens: number
}

export type BuilderDeps = {
  /** 界面语言是否为中文：决定提示词与输出的语言 */
  zh: boolean
  now: () => number
  /** 进度文字（界面语言） */
  say: (key: TranslationKey, params?: TranslationParams) => string
  /** 联网搜索；搜索不可用（关闭、未配置、失败）时抛出 */
  search: (query: string, signal: AbortSignal) => Promise<SearchHit[]>
  /** 读一个网页的正文 */
  read: (url: string, signal: AbortSignal) => Promise<{ url: string; title: string; text: string }>
  /** 一次模型调用，返回完整的正文；onText 在流式生成途中反复收到目前为止的全文 */
  complete: (
    request: ModelRequest,
    signal: AbortSignal,
    onText?: (text: string) => void
  ) => Promise<string>
}

export type BuilderErrorCode =
  /** 联网搜索不可用：可以改为凭模型自己的了解起草 */
  | 'search_unavailable'
  /** 搜到了结果，但没有读到可用的资料 */
  | 'no_material'
  /** 模型的输出两次都无法解析 */
  | 'bad_output'

export class BuilderError extends Error {
  readonly code: BuilderErrorCode

  constructor(code: BuilderErrorCode, message: string = code) {
    super(message)
    this.name = 'BuilderError'
    this.code = code
  }
}

/** 一个进度步骤。同一个 id 先以 active 出现，结束时再以 done 或 failed 出现一次 */
export type Progress = { id: string; text: string; state: 'active' | 'done' | 'failed' }
export type ProgressListener = (step: Progress) => void

/** 这一步用掉的搜索与阅读次数（每天有上限，界面与日志据此说明） */
export type Calls = { searches: number; reads: number }

/** 读网页这一步最多等这么久：到时间还没读完的不等了，用已经读到的继续 */
const READ_DEADLINE = 12_000

/**
 * 调用模型并把输出读成 JSON。读不出来、或 accept 不认可（返回 null）时重试一次，仍然不行则报错。
 * expect 是预期会有的字段（按书写顺序）：给了的话，后面的字段被前面的格式错误连累时会单独再读一次；
 * 最后一个字段都没写出来算没写完，重试一次，两次都没写完就用写出来的那部分。
 * 流式途中的输出只在第一次尝试时转给 onText。
 */
const completeJson = async <T>(
  deps: BuilderDeps,
  request: ModelRequest,
  signal: AbortSignal,
  accept: (fields: Record<string, unknown>) => T | null,
  options: { onText?: (text: string) => void; expect?: readonly string[] } = {}
): Promise<T> => {
  const { expect } = options
  let partial: T | null = null
  for (let attempt = 0; attempt < 2; attempt++) {
    const output = await deps.complete(request, signal, attempt === 0 ? options.onText : undefined)
    throwIfAborted(signal)
    const fields = expect ? extractFields(output, expect) : extractJsonObject(output)
    const value = fields ? accept(fields) : null
    const whole = !expect || fields?.[expect[expect.length - 1]] !== undefined
    if (value !== null && whole) {
      return value
    }
    partial = value ?? partial
  }
  if (partial !== null) {
    return partial
  }
  throw new BuilderError('bad_output')
}

// ---------- 确认是哪一位 ----------

export type IdentifyResult = {
  outcome: IdentifyOutcome
  /** 这次搜索的结果：查资料时接着用，不必再搜一遍 */
  hits: SearchHit[]
  /** 搜索是否成功；为 false 时候选只来自模型自己的了解 */
  searched: boolean
  calls: Calls
}

/**
 * 一次搜索加一次模型调用，得到候选。搜索失败时不放弃：请模型凭自己的了解判断，
 * 这样「在世的真人不生成」这道关口在没有网络时同样有效。
 */
export const identify = async (
  input: string,
  deps: BuilderDeps,
  signal: AbortSignal,
  onProgress: ProgressListener = () => {}
): Promise<IdentifyResult> => {
  const step = { id: 'identify', text: deps.say('builderStepIdentify') }
  onProgress({ ...step, state: 'active' })
  const text = input.replace(/\s+/g, ' ').trim().slice(0, 80)
  let hits: SearchHit[] | null = null
  try {
    hits = await deps.search(deps.zh ? `${text} 角色` : `${text} character`, signal)
  } catch {
    throwIfAborted(signal)
  }
  try {
    const candidates = await completeJson(
      deps,
      { ...buildIdentifyPrompt(text, hits, deps.now(), deps.zh), thinking: false, maxTokens: 1000 },
      signal,
      (fields) => (Array.isArray(fields.candidates) ? parseCandidates(fields) : null)
    )
    onProgress({ ...step, state: 'done' })
    return {
      outcome: resolveCandidates(candidates),
      hits: hits ?? [],
      searched: hits !== null,
      calls: { searches: 1, reads: 0 },
    }
  } catch (error) {
    onProgress({ ...step, state: 'failed' })
    throw error
  }
}

// ---------- 查资料 ----------

export type ResearchResult = { material: Material[]; calls: Calls }

const TOPIC_TEXT: Record<Query['topic'], TranslationKey> = {
  profile: 'builderStepSearchProfile',
  quotes: 'builderStepSearchQuotes',
  relations: 'builderStepSearchRelations',
  timeline: 'builderStepSearchTimeline',
  original: 'builderStepSearchOriginal',
}

/**
 * 查资料：几次搜索同时进行，结果合在一起排序，挑最好的几页同时通读，再把读到的正文与其余结果的摘录压进篇幅上限。
 * seed 是「确认是哪一位」时已经搜到的结果；searchBudget 是还能用的搜索次数。
 * 所有搜索都失败时抛出 search_unavailable；搜到了却没有任何可用的文字时抛出 no_material。
 */
export const research = async (
  candidate: Candidate,
  deps: BuilderDeps,
  signal: AbortSignal,
  onProgress: ProgressListener = () => {},
  options: { seed?: SearchHit[]; searchBudget?: number } = {}
): Promise<ResearchResult> => {
  const seed = options.seed ?? []
  const queries = planQueries(candidate, options.searchBudget ?? MAX_SEARCHES, deps.zh)
  const batches = await Promise.all(
    queries.map(async ({ topic, query }) => {
      const step = { id: `search-${topic}`, text: deps.say(TOPIC_TEXT[topic]) }
      onProgress({ ...step, state: 'active' })
      try {
        const hits = await deps.search(query, signal)
        onProgress({ ...step, state: 'done' })
        return hits
      } catch {
        throwIfAborted(signal)
        onProgress({ ...step, state: 'failed' })
        return null
      }
    })
  )
  const found = batches.filter((batch): batch is SearchHit[] => batch !== null)
  if (found.length === 0 && seed.length === 0) {
    throw new BuilderError('search_unavailable')
  }
  const ranked = rankHits([seed, ...found], candidate)
  const picks = pickPages(ranked)

  // 读网页：整体限时，到时间就用已经读到的继续（慢的网站不拖住整个流程）
  const reading = new AbortController()
  const stop = () => reading.abort()
  signal.addEventListener('abort', stop, { once: true })
  const timer = setTimeout(stop, READ_DEADLINE)
  let pages: (Material | null)[]
  try {
    pages = await Promise.all(
      picks.map(async (hit) => {
        const step = {
          id: `read-${hit.url}`,
          text: deps.say('builderStepRead', { site: hit.site }),
        }
        onProgress({ ...step, state: 'active' })
        try {
          const page = await deps.read(hit.url, reading.signal)
          if (!page.text.trim()) {
            throw new Error('Empty page')
          }
          onProgress({ ...step, state: 'done' })
          return {
            url: hit.url,
            // 搜索结果的标题带着站点名（「派蒙 - 萌娘百科」），比页面自己的标题（「派蒙」）好认
            title: hit.title || page.title,
            site: hit.site,
            text: cleanPageText(page.text),
            full: true,
          }
        } catch {
          onProgress({ ...step, state: 'failed' })
          return null
        }
      })
    )
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
  throwIfAborted(signal)
  const read = pages.filter((page): page is Material => page !== null)
  // 没读成的页面仍然可以用搜索给出的摘录
  const material = budgetMaterial([
    ...read,
    ...excerptsOf(ranked, new Set(read.map((page) => page.url))),
  ])
  if (material.length === 0) {
    throw new BuilderError('no_material')
  }
  return { material, calls: { searches: queries.length, reads: picks.length } }
}

// ---------- 写档案 ----------

/** 档案的输出里预期会有的字段。开场白放在最后：它写出来了，就算整份写完了（它前面的都已经写过） */
const CARD_OUTPUT: readonly string[] = [
  ...CONTENT_FIELDS.filter((field) => field !== 'greeting' && field !== 'altGreetings'),
  'evidence',
  'storyGreeting',
  'altGreetings',
  'greeting',
]

/** 写档案的各个阶段：某个字段写完之后，界面上换成下一句进度 */
const WRITE_STAGES: { after: string | null; id: string; text: TranslationKey }[] = [
  { after: null, id: 'write-think', text: 'builderStepThink' },
  { after: 'basics', id: 'write-personality', text: 'builderStepPersonality' },
  { after: 'personality', id: 'write-speech', text: 'builderStepSpeech' },
  { after: 'speech', id: 'write-quotes', text: 'builderStepQuotes' },
  { after: 'quotes', id: 'write-relations', text: 'builderStepRelations' },
  { after: 'relationships', id: 'write-background', text: 'builderStepBackground' },
  { after: 'scene', id: 'write-greeting', text: 'builderStepGreeting' },
]

export type SynthesizeListeners = {
  onProgress?: ProgressListener
  /** 已经写完的部分：档案在界面上一段段出现 */
  onPartial?: (card: Partial<Character>) => void
}

/**
 * 一次模型调用把资料写成档案。material 为空时凭模型自己的了解起草，档案会标上「未经资料核实」。
 * 输出无法解析或没有内容时重试一次。
 *
 * 不开思考。实测（Qwen3.8-27B，2026-12-05）：开思考时模型先在思考里把整份档案打一遍草稿，
 * 8,000 个 token 用完了正文还一个字没出（约 40 秒，两次都是），提示它「想清楚就直接写」也不起作用；
 * 不开思考时 12–20 秒写完，档案从第 2 秒起一段段出现。准确性不靠思考兜底，而靠规则与事后核对：
 * 台词与口头禅要在资料里找得到原话（见 card.ts 的 verifyQuotes），各部分的来历按注明的资料编号推出。
 */
export const synthesize = async (
  candidate: Candidate,
  material: Material[],
  deps: BuilderDeps,
  signal: AbortSignal,
  { onProgress = () => {}, onPartial }: SynthesizeListeners = {}
): Promise<Assembled> => {
  const now = deps.now()
  const prompt =
    material.length > 0
      ? buildSynthesizePrompt(candidate, material, now, deps.zh)
      : buildKnowledgePrompt(candidate, now, deps.zh)
  let stage = -1
  let scanned = 0
  const advance = (to: number) => {
    while (stage < to) {
      if (stage >= 0) {
        const done = WRITE_STAGES[stage]
        onProgress({ id: done.id, text: deps.say(done.text), state: 'done' })
      }
      stage += 1
      if (stage < WRITE_STAGES.length) {
        const next = WRITE_STAGES[stage]
        onProgress({ id: next.id, text: deps.say(next.text), state: 'active' })
      }
    }
  }
  advance(0)
  const onText = (text: string) => {
    // 每多出一小段才重新扫描一次
    if (text.length - scanned < 48) {
      return
    }
    scanned = text.length
    const fields = scanJson(text, false)?.fields
    if (!fields) {
      return
    }
    const reached = WRITE_STAGES.findLastIndex(
      (item) => item.after !== null && fields[item.after] !== undefined
    )
    advance(Math.max(stage, reached))
    const card = previewCard(fields, candidate.name)
    if (card) {
      onPartial?.(card)
    }
  }
  try {
    const assembled = await completeJson(
      deps,
      { ...prompt, thinking: false, maxTokens: 6000 },
      signal,
      (fields) =>
        assembleCard(fields, {
          type: 'canon',
          name: candidate.name,
          work: candidate.work,
          medium: candidate.medium,
          material,
          now,
        }),
      { onText, expect: CARD_OUTPUT }
    )
    advance(WRITE_STAGES.length)
    return assembled
  } catch (error) {
    if (stage >= 0 && stage < WRITE_STAGES.length) {
      const current = WRITE_STAGES[stage]
      onProgress({ id: current.id, text: deps.say(current.text), state: 'failed' })
    }
    throw error
  }
}

/** 原创角色：按名字和用户的一两句话起草一张档案（来历全部是 AI 补全），之后由用户修改 */
export const draftOriginal = async (
  name: string,
  description: string,
  deps: BuilderDeps,
  signal: AbortSignal,
  onProgress: ProgressListener = () => {}
): Promise<Assembled> => {
  const now = deps.now()
  const step = { id: 'draft', text: deps.say('builderStepDraft') }
  onProgress({ ...step, state: 'active' })
  try {
    const assembled = await completeJson(
      deps,
      {
        ...buildOriginalPrompt(name, description.slice(0, 2000), now, deps.zh),
        thinking: false,
        maxTokens: 6000,
      },
      signal,
      (fields) => assembleCard(fields, { type: 'original', name, material: [], now }),
      { expect: CARD_OUTPUT }
    )
    onProgress({ ...step, state: 'done' })
    return assembled
  } catch (error) {
    onProgress({ ...step, state: 'failed' })
    throw error
  }
}

// ---------- 之后的修改 ----------

/** 从档案里还原出「要查的是谁」：名字、作品，以及别名里像原文名的那个 */
export const candidateOf = (character: Character): Candidate => ({
  name: character.name,
  work: character.source.title,
  medium: character.source.medium,
  summary: character.tagline,
  kind: 'fictional',
  originalName:
    character.aliases.find((alias) => /[\u3040-\u30ff]|^[A-Za-z][A-Za-z .'·-]+$/.test(alias)) ?? '',
})

/**
 * 「重新查资料」：再查一遍、再写一遍，然后与现有档案逐项对比。不直接改档案：
 * 由用户看过差别后选择采纳哪些（见 card.ts 的 applyRefresh）；用户亲手改过的字段不在可选之列。
 */
export const refresh = async (
  character: Character,
  deps: BuilderDeps,
  signal: AbortSignal,
  onProgress: ProgressListener = () => {}
): Promise<{ diff: RefreshDiff; calls: Calls }> => {
  const candidate = candidateOf(character)
  const { material, calls } = await research(candidate, deps, signal, onProgress)
  const assembled = await synthesize(candidate, material, deps, signal, { onProgress })
  return { diff: diffCards(character, assembled.character), calls }
}

/**
 * 「让 AI 帮我改」：按用户的一句要求，模型只提出需要改动的字段。返回前后对比，由用户决定是否采纳。
 */
export const editWithAi = async (
  character: Character,
  instruction: string,
  deps: BuilderDeps,
  signal: AbortSignal
): Promise<{ changes: FieldChange[]; summary: string }> =>
  completeJson(
    deps,
    {
      ...buildEditPrompt(character, instruction.trim().slice(0, 1000), deps.now(), deps.zh),
      thinking: false,
      maxTokens: 5000,
    },
    signal,
    (fields) =>
      typeof fields.changes === 'object' && fields.changes !== null
        ? {
            changes: parseEdit(fields, character),
            summary: typeof fields.summary === 'string' ? fields.summary.trim().slice(0, 200) : '',
          }
        : null
  )

/** 「换一句开场白」：按现在的档案重写开场白和两段备选 */
export const regenerateGreeting = async (
  character: Character,
  deps: BuilderDeps,
  signal: AbortSignal
): Promise<Pick<Character, 'greeting' | 'altGreetings'>> =>
  completeJson(
    deps,
    { ...buildGreetingPrompt(character, deps.now(), deps.zh), thinking: false, maxTokens: 2000 },
    signal,
    (fields) => {
      const card = normalizeCharacter({
        ...character,
        greeting: fields.greeting,
        altGreetings: fields.altGreetings,
      })
      // 档案上已有的几段（现在的开场白与备选）都不算「新写的」：模型偶尔把其中一段原样交回来
      const known = new Set([character.greeting, ...character.altGreetings])
      return card?.greeting && !known.has(card.greeting)
        ? {
            greeting: card.greeting.slice(0, LIMITS.greeting),
            altGreetings: card.altGreetings.filter(
              (item) => item !== card.greeting && item !== character.greeting
            ),
          }
        : null
    }
  )
