import { JINGXI_ID, type Character } from '../characters/types.js'
import { addDays, dayOf } from '../daily/days.js'
import {
  assembleMaterial,
  chatsOfDay,
  dayWindow,
  firstChatDay,
  interestQuery,
  lastChatDay,
  linesOfDay,
  MAX_SEARCHES,
  shouldWriteOn,
  sourcesOf,
  toWeatherNote,
  toWorldNote,
  weatherQuery,
  type ChatMessage,
  type DiaryChat,
  type DiaryMaterial,
  type DiaryMemory,
  type WorldNote,
} from './material.js'
import { echoesOpening, parseDraft, type DiaryDraft, type DraftProblem } from './parse.js'
import { buildDiaryPrompt, FIRST_DAY_TITLE, retryNote } from './prompt.js'
import { canRewrite, isTombstone, type DiaryEntry, type DiaryRecord } from './types.js'

/**
 * 写日记的流程：为某个角色的某一天收集材料 → 一次模型请求 → 检查 → 保存 → 把话头交出去。
 * 这里不碰文件、网络和应用状态：这些都由 deps 传进来（真实的在 store.ts），所以整个流程可以用假的依赖来测试。
 */

export type SearchHit = { title: string; snippet: string; url: string; content?: string | null }

export type WriterDeps = {
  now(): number
  newId(): string
  zh(): boolean
  /** 角色的档案；已经不在了返回 undefined */
  character(id: string): Character | undefined
  /** 设置里「怎么称呼我」 */
  userName(): string
  /** 用户所在的城市；没设置时为空串（不查天气） */
  place(): string
  /** 全部对话的列表（characterId 已解析） */
  chats(): DiaryChat[]
  /** 一段对话当前显示的消息；读不到时返回空数组 */
  messages(sessionId: string): Promise<ChatMessage[]>
  /** 能不能把聊天内容用进日记：自动记忆关着时不用（用户说了「先别记」） */
  useChats(): boolean
  /** 这个角色看得到的记忆（记忆关着时两边都是空的） */
  memory(characterId: string): { shared: DiaryMemory[]; own: DiaryMemory[] }
  /** 联网搜索；不可用（没有后端、用户关了联网）时为 undefined */
  search?: (query: string, signal: AbortSignal) => Promise<SearchHit[]>
  complete(prompt: { system: string; user: string }, signal: AbortSignal): Promise<string>
  /** 此刻所有的日记与删除记号 */
  records(): DiaryRecord[]
  save(entry: DiaryEntry): Promise<void>
  /** 新日记里的话头交给话头模块（三天后过期）；重写时先收回旧的 */
  addHooks(characterId: string, texts: string[]): void
  dropHooks(characterId: string, texts: string[]): void
  /** 这一次输出为什么没用上（日志用） */
  report?(characterId: string, day: string, problem: DraftProblem | 'error', error?: unknown): void
}

/** 一天里最多读几段对话：聊得再多，日记也只写得下这么些 */
const MAX_CHATS = 6
/** 输出不合要求时再试一次，还不行就跳过这一天 */
const ATTEMPTS = 2

export type WriteOutcome =
  | { status: 'written'; entry: DiaryEntry }
  /** 角色不在了、这一天已经有日记或删除记号、重写次数用完 */
  | { status: 'skipped' }
  /** 模型两次都没写出能用的内容，或请求出错：下次启动再试 */
  | { status: 'failed' }

export type WriteOptions = {
  /** 重写：换掉这一篇，日期与收藏不变 */
  rewriteOf?: DiaryEntry
  /** 同一轮里几个角色共用的天气查询结果，免得同一座城市查好几遍 */
  weatherCache?: Map<string, WorldNote | null>
}

const recordFor = (records: DiaryRecord[], characterId: string, day: string) =>
  records.find((record) => record.characterId === characterId && record.date === day)

/** 这一天和这个角色的聊天：摘要（写于这一天的才用）与几句原话 */
const gatherChats = async (
  deps: WriterDeps,
  characterId: string,
  day: string
): Promise<DiaryMaterial['chats']> => {
  if (!deps.useChats()) {
    return []
  }
  const { start, end } = dayWindow(day)
  const chats = chatsOfDay(deps.chats(), characterId, day).slice(-MAX_CHATS)
  const result: DiaryMaterial['chats'] = []
  for (const chat of chats) {
    const lines = linesOfDay(await deps.messages(chat.id).catch(() => []), day)
    const summary =
      chat.summary && chat.summary.at >= start && chat.summary.at < end ? chat.summary.text : ''
    // 这段对话在这一天里其实没有说话（比如只是摘要更新了时间）：不算
    if (lines.length > 0) {
      result.push({ sessionId: chat.id, summary, lines })
    }
  }
  return result
}

/** 天气与一条和喜好有关的消息；任何一步失败都只是少一份材料，不影响写日记 */
const gatherWorld = async (
  deps: WriterDeps,
  character: Character,
  day: string,
  memory: { shared: DiaryMemory[]; own: DiaryMemory[] },
  signal: AbortSignal,
  cache?: Map<string, WorldNote | null>
): Promise<WorldNote[]> => {
  const { search } = deps
  // 故事里的角色不知道现实世界：不查
  if (!search || character.mode === 'story') {
    return []
  }
  const zh = deps.zh()
  const notes: WorldNote[] = []
  let used = 0
  const look = async (kind: WorldNote['kind'], query: string): Promise<WorldNote | null> => {
    if (used >= MAX_SEARCHES || signal.aborted) {
      return null
    }
    used += 1
    try {
      const hits = await search(query, signal)
      // 天气只留这一天确实写明的那个短语；喜好的消息留前几条，用不用由角色自己判断
      const note =
        kind === 'weather' ? toWeatherNote(query, hits, day, zh) : toWorldNote(kind, query, hits)
      return note && note.results.length > 0 ? note : null
    } catch {
      return null
    }
  }
  const place = deps.place().trim()
  if (place) {
    const query = weatherQuery(place, day, zh)
    const key = `${day}|${query}`
    const cached = cache?.get(key)
    const note = cached !== undefined ? cached : await look('weather', query)
    cache?.set(key, note)
    if (note) {
      notes.push(note)
    }
  }
  const interest = interestQuery([...memory.shared, ...memory.own], day, zh)
  if (interest) {
    const note = await look('interest', interest)
    if (note) {
      notes.push(note)
    }
  }
  return notes
}

/**
 * 为一个角色写某一天的日记。已经有这一天的日记或删除记号时不写（重写除外）。
 * 一次模型请求；输出不合要求时再请求一次，仍不行就算失败，什么也不保存。
 */
export const writeEntry = async (
  deps: WriterDeps,
  characterId: string,
  day: string,
  signal: AbortSignal,
  options: WriteOptions = {}
): Promise<WriteOutcome> => {
  const character = deps.character(characterId)
  const { rewriteOf } = options
  if (!character) {
    return { status: 'skipped' }
  }
  if (rewriteOf ? !canRewrite(rewriteOf) : recordFor(deps.records(), characterId, day)) {
    return { status: 'skipped' }
  }
  const zh = deps.zh()
  const memory = deps.memory(characterId)
  const chats = await gatherChats(deps, characterId, day)
  const world = await gatherWorld(deps, character, day, memory, signal, options.weatherCache)
  const material = assembleMaterial({
    day,
    zh,
    diarist: character,
    userName: deps.userName(),
    firstDay: firstChatDay(deps.chats(), characterId),
    chats,
    memory,
    world,
    entries: deps
      .records()
      .filter(
        (record): record is DiaryEntry => !isTombstone(record) && record.id !== rewriteOf?.id
      ),
  })
  const prompt = buildDiaryPrompt(material)
  if (rewriteOf) {
    // 重写时把上一版给它看：换一个角度写，而不是把同一篇再抄一遍
    prompt.user += zh
      ? `\n\n<这一天你已经写过的一版>\n${rewriteOf.body}\n</这一天你已经写过的一版>\n这一版要重写：换一个开头和角度，不要和它雷同。`
      : `\n\n<Your earlier version of this day>\n${rewriteOf.body}\n</Your earlier version of this day>\nRewrite it: a different opening and angle, not a copy.`
  }
  let draft: DiaryDraft | undefined
  let problem: DraftProblem | undefined
  // 不和这些撞开头：最近几篇，重写时还有被换掉的那一版
  const earlier = [
    ...material.recent.map((entry) => entry.body),
    ...(rewriteOf ? [rewriteOf.body] : []),
  ]
  for (let attempt = 0; attempt < ATTEMPTS && !draft; attempt++) {
    let output: string
    try {
      // 再试一次时告诉它上一次差在哪里：原样再请求，同样的毛病常常再来一遍
      output = await deps.complete(
        problem ? { ...prompt, user: `${prompt.user}\n\n${retryNote(problem, zh)}` } : prompt,
        signal
      )
    } catch (error) {
      if (!signal.aborted) {
        deps.report?.(characterId, day, 'error', error)
      }
      return { status: 'failed' }
    }
    if (signal.aborted) {
      return { status: 'failed' }
    }
    const parsed = parseDraft(output, zh)
    if (parsed.draft && attempt < ATTEMPTS - 1 && echoesOpening(parsed.draft.body, earlier)) {
      // 开头和最近的某一篇撞上了：换个开头再写一次；最后一次就不挑了，宁可像一点也不空着这一天
      problem = 'repeat'
      deps.report?.(characterId, day, problem)
    } else if (parsed.draft) {
      draft = parsed.draft
    } else {
      problem = parsed.problem
      deps.report?.(characterId, day, parsed.problem)
    }
  }
  if (!draft) {
    return { status: 'failed' }
  }
  // 等模型的这段时间里，这一天可能已经被别处写下或删掉了：以先落盘的为准
  if (!rewriteOf && recordFor(deps.records(), characterId, day)) {
    return { status: 'skipped' }
  }
  const now = deps.now()
  const title =
    material.firstDay && characterId === JINGXI_ID ? FIRST_DAY_TITLE[zh ? 'zh' : 'en'] : draft.title
  const entry: DiaryEntry = {
    id: rewriteOf?.id ?? deps.newId(),
    characterId,
    date: day,
    ...(title ? { title } : {}),
    body: draft.body,
    mood: draft.mood,
    ...(draft.weather ? { weather: draft.weather } : {}),
    hooks: draft.hooks,
    threads: draft.threads,
    sources: sourcesOf(material),
    ...(rewriteOf?.kept ? { kept: true } : {}),
    rewrites: rewriteOf ? rewriteOf.rewrites + 1 : 0,
    createdAt: rewriteOf?.createdAt ?? now,
    updatedAt: now,
    // 重写是用户看着做的：新的一版不算未读
    ...(rewriteOf ? { readAt: now } : {}),
  }
  await deps.save(entry)
  if (rewriteOf && rewriteOf.hooks.length > 0) {
    deps.dropHooks(characterId, rewriteOf.hooks)
  }
  if (entry.hooks.length > 0) {
    deps.addHooks(characterId, entry.hooks)
  }
  return { status: 'written', entry }
}

// ---------- 每天该写哪些 ----------

/** 应用没开着时错过的日子，下次启动最多补最近的三天；更早的空着 */
export const CATCH_UP_DAYS = 3

export type DiaryPlanInput = {
  /** 刚结束的那一天（每日任务给的） */
  day: string
  /** 写日记的角色，按先后顺序（鲸喜在前） */
  diarists: string[]
  records: DiaryRecord[]
  chats: DiaryChat[]
  /** 每个角色从哪一天开始写日记（打开开关的那一天）：更早的日子不补 */
  since: Record<string, string>
}

/**
 * 这一轮要写的日记：最近三天里，每个写日记的角色还没有日记、也没被删过的那些天，从早到晚。
 * 还没和它聊过的角色不写；一周没聊之后只在每隔七天的那一天写（见 shouldWriteOn）。
 */
export const planDiary = (input: DiaryPlanInput): { characterId: string; day: string }[] => {
  const plan: { characterId: string; day: string }[] = []
  for (let back = CATCH_UP_DAYS - 1; back >= 0; back--) {
    const day = addDays(input.day, -back)
    for (const characterId of input.diarists) {
      const since = input.since[characterId]
      if (since === undefined || day < since || recordFor(input.records, characterId, day)) {
        continue
      }
      if (shouldWriteOn(day, lastChatDay(input.chats, characterId, day))) {
        plan.push({ characterId, day })
      }
    }
  }
  return plan
}

/**
 * 每日任务：把这一轮该写的日记一篇一篇写完（内置模型的并发名额是所有用户共用的，不同时发两个请求）。
 * 有写不成的就抛出：调度器不把这一天记为完成，下次启动再试——已经写好的那些不会重写。
 */
export const runDiaryDay = async (
  deps: WriterDeps,
  input: Omit<DiaryPlanInput, 'records' | 'chats'>,
  signal: AbortSignal
): Promise<DiaryEntry[]> => {
  const written: DiaryEntry[] = []
  const weatherCache = new Map<string, WorldNote | null>()
  let failed = 0
  for (const item of planDiary({ ...input, records: deps.records(), chats: deps.chats() })) {
    if (signal.aborted) {
      break
    }
    const outcome = await writeEntry(deps, item.characterId, item.day, signal, { weatherCache })
    if (outcome.status === 'written') {
      written.push(outcome.entry)
    } else if (outcome.status === 'failed') {
      failed += 1
    }
  }
  if (failed > 0 && !signal.aborted) {
    throw new Error(`Diary: ${failed} entr${failed === 1 ? 'y' : 'ies'} could not be written`)
  }
  return written
}

// ---------- 第一天 ----------

/** 第一次聊天停下来这么久之后，写下第一篇日记 */
export const FIRST_ENTRY_IDLE = 10 * 60_000

/**
 * 「遇见你的第一天」现在该不该写：鲸喜还没有任何日记（也没删过），和它的第一次聊天就在今天，
 * 而且已经安静了一阵子、没有回答正在生成。满足时返回要写的那一天。
 * 第一次聊天不在今天（老用户升级上来）时不走这条路：由每天的任务照常写。
 */
export const firstEntryDue = (input: {
  now: number
  chats: DiaryChat[]
  records: DiaryRecord[]
  /** 鲸喜是否在写日记（用户没有关掉） */
  enabled: boolean
  /** 有没有回答正在生成 */
  busy: boolean
  idleMs?: number
}): string | undefined => {
  if (!input.enabled || input.busy) {
    return undefined
  }
  if (input.records.some((record) => record.characterId === JINGXI_ID)) {
    return undefined
  }
  const own = input.chats.filter(
    (chat) => chat.characterId === JINGXI_ID && chat.incognito !== true
  )
  const today = dayOf(input.now)
  if (own.length === 0 || firstChatDay(own, JINGXI_ID) !== today) {
    return undefined
  }
  const last = Math.max(...own.map((chat) => chat.updatedAt))
  return input.now - last >= (input.idleMs ?? FIRST_ENTRY_IDLE) ? today : undefined
}
