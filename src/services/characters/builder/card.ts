import { applyPatch, type CharacterPatch } from '../core.js'
import { normalizeCharacter, type Character, type FieldOrigin } from '../types.js'
import { foldText } from './fold.js'
import { pageKey, type Material } from './sources.js'

/**
 * 把模型写出的 JSON 变成一张角色卡，以及之后对这张卡的两种改动：重新查资料后的逐项对比、「让 AI 帮我改」的改动。
 * 只做纯计算。模型的输出一律当作不可信数据：字段经 normalizeCharacter 校验，台词要在资料里找得到原话，
 * 各部分的来历（来自资料 / AI 补全）由模型注明的资料编号推出，而不是照单全收。
 */

/** 还没保存的档案用的临时 ID；保存时换成新的 UUID */
export const DRAFT_ID = 'draft'

/** 由模型撰写、与资料无关的字段：来历永远是 ai */
const WRITTEN_FIELDS = ['relationship', 'examples', 'greeting', 'altGreetings'] as const

/** 模型在 evidence 里注明资料编号的各个部分，以及它们对应档案里的哪些字段 */
const EVIDENCE_GROUPS: Record<string, readonly (keyof Character)[]> = {
  basics: ['basics', 'aliases', 'tags', 'tagline'],
  personality: ['personality'],
  speech: ['speech'],
  quotes: ['quotes'],
  relationships: ['relationships'],
  background: ['background'],
  world: ['world'],
  timeline: ['timeline'],
  scene: ['scene'],
}

/** 生成与重新查资料会写的全部内容字段 */
export const CONTENT_FIELDS: readonly (keyof Character)[] = [
  ...new Set(Object.values(EVIDENCE_GROUPS).flat()),
  ...WRITTEN_FIELDS,
]

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

const isEmpty = (value: unknown): boolean =>
  value === '' ||
  value === null ||
  value === undefined ||
  (Array.isArray(value) && value.length === 0) ||
  (isRecord(value) && Object.values(value).every(isEmpty))

// ---------- 台词核对 ----------

/** 去掉台词外面的引号和「名字：」前缀，留下说的话本身 */
const cleanQuote = (text: string, name: string): string => {
  let line = text.trim()
  if (name && line.startsWith(name)) {
    // 名字后面跟着冒号才是前缀；没有冒号时名字是台词的一部分（如「派蒙饿了」）
    const mark = /^\s*[:：]\s*/.exec(line.slice(name.length))
    if (mark) {
      line = line.slice(name.length + mark[0].length)
    }
  }
  return line.replace(/^[「『“"']+|[」』”"']+$/g, '').trim()
}

/** 台词里的每一句（按句末标点分开）：太短的不单独核对 */
const sentencesOf = (text: string): string[] =>
  text
    .split(/[。！？!?…⋯\n]+/)
    .map(foldText)
    .filter((sentence) => sentence.length >= 4)

/**
 * 核对台词是不是资料里的原话：整句（忽略标点、空白与繁简差别）能在某份资料里找到；
 * 或者它的每一小句都能找到（原文里中间隔着别人的话、省略号写法不同）。
 * 找不到的丢掉——宁可少几句，也不留一句可能是模型编的「原话」。
 * 返回留下的台词，以及它们出自哪几份资料（从 1 开始的编号）。
 */
export const verifyQuotes = (
  quotes: unknown,
  material: Material[],
  name = ''
): { kept: { text: string; context: string }[]; evidence: number[]; dropped: number } => {
  const folded = material.map((item) => foldText(item.text))
  const kept: { text: string; context: string }[] = []
  const evidence = new Set<number>()
  let dropped = 0
  for (const item of Array.isArray(quotes) ? quotes : []) {
    if (!isRecord(item) || typeof item.text !== 'string') {
      continue
    }
    const text = cleanQuote(item.text, name)
    const whole = foldText(text)
    if (whole.length < 2) {
      continue
    }
    let found = folded.findIndex((page) => page.includes(whole))
    if (found === -1) {
      // 每一小句都要在同一份资料里找到，而且这些小句要占到整句的大半：零碎的几个字对上了不算
      const sentences = sentencesOf(text)
      const covered = sentences.reduce((sum, sentence) => sum + sentence.length, 0)
      if (sentences.length > 1 && covered >= whole.length * 0.8) {
        found = folded.findIndex((page) => sentences.every((sentence) => page.includes(sentence)))
      }
    }
    if (found === -1) {
      dropped += 1
      continue
    }
    evidence.add(found + 1)
    kept.push({ text, context: typeof item.context === 'string' ? item.context : '' })
  }
  return { kept, evidence: [...evidence].sort((a, b) => a - b), dropped }
}

/** 口头禅最长这么多字（不算标点）：再长的是台词，不是挂在嘴边的话 */
const MAX_CATCHPHRASE = 14

/** 口头禅只留资料里原样出现过的短语（忽略标点、空白与繁简差别） */
export const verifyPhrases = (phrases: unknown, material: Material[]): string[] => {
  const folded = material.map((item) => foldText(item.text))
  return (Array.isArray(phrases) ? phrases : []).filter((phrase): phrase is string => {
    const target = typeof phrase === 'string' ? foldText(phrase) : ''
    return (
      target.length >= 2 &&
      target.length <= MAX_CATCHPHRASE &&
      folded.some((page) => page.includes(target))
    )
  })
}

/**
 * 人际关系里「TA 怎么称呼对方」只留资料里出现过的叫法；找不到的清空——
 * 称呼错了，角色一开口就不像，宁可留给用户自己填。
 */
export const verifyAddresses = (relationships: unknown, material: Material[]): unknown => {
  if (!Array.isArray(relationships)) {
    return relationships
  }
  const folded = material.map((item) => foldText(item.text))
  return relationships.map((item: unknown) => {
    if (!isRecord(item) || typeof item.address !== 'string') {
      return item
    }
    const target = foldText(item.address)
    return target !== '' && folded.some((page) => page.includes(target))
      ? item
      : { ...item, address: '' }
  })
}

// ---------- 组装 ----------

/** 读出 evidence 里某一部分的资料编号：只留合法的编号 */
const readEvidence = (value: unknown, count: number): number[] =>
  [
    ...new Set(
      (Array.isArray(value) ? value : [value]).flatMap((item) => {
        const number = typeof item === 'string' ? Number(item.replace(/[^\d]/g, '')) : item
        return typeof number === 'number' &&
          Number.isInteger(number) &&
          number >= 1 &&
          number <= count
          ? [number]
          : []
      })
    ),
  ].sort((a, b) => a - b)

export type AssembleContext = {
  /** canon：按资料或模型的了解生成的作品角色；original：按用户的一两句话起草的原创角色 */
  type: 'canon' | 'original'
  name: string
  work?: string
  medium?: string
  /** 读到的资料；为空表示没有资料（模型凭自己的了解写，或原创角色） */
  material: Material[]
  now: number
}

export type Assembled = {
  /** 还没保存的档案，ID 为 DRAFT_ID */
  character: Character
  /** 故事模式用的开场白（以经典场景开场）；没有写时为空 */
  storyGreeting: string
  /** 因为在资料里找不到原话而丢掉的台词数 */
  droppedQuotes: number
}

/**
 * 把模型输出的字段组装成一张待确认的档案。
 * - 有资料时：台词逐句核对；各部分注明了资料编号的记为「来自资料」，没有注明的记为「AI 补全」；
 *   sources 只留真正被用到的页面的链接，并记下每一页支持了哪几部分。页面的文字不保存。
 * - 没有资料时：全部记为「AI 补全」；作品角色标上「未经资料核实」。
 * 输出里连一项内容都没有时返回 null（由调用方重试）。
 */
export const assembleCard = (
  fields: Record<string, unknown>,
  context: AssembleContext
): Assembled | null => {
  const { material } = context
  const researched = material.length > 0
  const content: Record<string, unknown> = {}
  for (const field of CONTENT_FIELDS) {
    if (fields[field] !== undefined) {
      content[field] = fields[field]
    }
  }
  const hasEvidence = isRecord(fields.evidence)
  const evidence = new Map<string, number[]>()
  for (const group of Object.keys(EVIDENCE_GROUPS)) {
    evidence.set(
      group,
      hasEvidence
        ? readEvidence((fields.evidence as Record<string, unknown>)[group], material.length)
        : []
    )
  }
  let droppedQuotes = 0
  if (researched) {
    const checked = verifyQuotes(fields.quotes, material, context.name)
    content.quotes = checked.kept
    droppedQuotes = checked.dropped
    // 台词出自哪一页由核对的结果决定，不看模型怎么说
    evidence.set('quotes', checked.evidence)
    // 口头禅会被角色反复挂在嘴边，记错一个字比没有更糟：同样只留资料里找得到的
    if (isRecord(content.speech)) {
      content.speech = {
        ...content.speech,
        catchphrases: verifyPhrases(content.speech.catchphrases, material),
      }
    }
    content.relationships = verifyAddresses(content.relationships, material)
  }
  const card = normalizeCharacter(
    {
      ...content,
      id: DRAFT_ID,
      name: context.name,
      source: { type: context.type, title: context.work ?? '', medium: context.medium ?? '' },
      createdAt: context.now,
      updatedAt: context.now,
    },
    context.now
  )
  if (!card) {
    return null
  }
  const record = card as unknown as Record<string, unknown>
  if (CONTENT_FIELDS.every((field) => isEmpty(record[field]))) {
    return null
  }
  const origin: Record<string, FieldOrigin> = {}
  const supported = (group: string) =>
    researched && (hasEvidence ? (evidence.get(group)?.length ?? 0) > 0 : true)
  for (const [group, groupFields] of Object.entries(EVIDENCE_GROUPS)) {
    for (const field of groupFields) {
      if (!isEmpty(record[field])) {
        origin[field] = supported(group) ? 'source' : 'ai'
      }
    }
  }
  for (const field of WRITTEN_FIELDS) {
    if (!isEmpty(record[field])) {
      origin[field] = 'ai'
    }
  }
  if (context.type === 'canon') {
    origin.name = researched ? 'source' : 'ai'
    origin.source = researched ? 'source' : 'ai'
  }
  const sources = material.flatMap((item, index) => {
    const used = Object.keys(EVIDENCE_GROUPS).filter(
      (group) =>
        evidence.get(group)?.includes(index + 1) &&
        EVIDENCE_GROUPS[group].some((field) => !isEmpty(record[field]))
    )
    // 模型没有注明编号时，通读过的页面都算来源
    return used.length > 0 || (!hasEvidence && item.full)
      ? [{ url: item.url, title: item.title, ...(used.length ? { fields: used } : {}) }]
      : []
  })
  const character = normalizeCharacter(
    {
      ...card,
      sources,
      origin,
      ...(context.type === 'canon' && !researched ? { unverified: true } : {}),
    },
    context.now
  )
  if (!character) {
    return null
  }
  const storyGreeting = typeof fields.storyGreeting === 'string' ? fields.storyGreeting.trim() : ''
  return { character, storyGreeting, droppedQuotes }
}

/** 流式生成途中已经写完的字段，整理成可以显示的样子（不核对台词、不记来历） */
export const previewCard = (
  fields: Record<string, unknown>,
  name: string
): Partial<Character> | null => {
  const content: Record<string, unknown> = {}
  for (const field of CONTENT_FIELDS) {
    if (fields[field] !== undefined) {
      content[field] = fields[field]
    }
  }
  const card = normalizeCharacter({ ...content, id: DRAFT_ID, name })
  if (!card) {
    return null
  }
  const record = card as unknown as Record<string, unknown>
  return Object.fromEntries(
    CONTENT_FIELDS.filter((field) => fields[field] !== undefined && !isEmpty(record[field])).map(
      (field) => [field, record[field]]
    )
  ) as Partial<Character>
}

// ---------- 重新查资料 ----------

export type FieldChange = {
  field: keyof Character & string
  before: unknown
  after: unknown
  /** 采纳之后这个字段的来历 */
  origin: Extract<FieldOrigin, 'source' | 'ai'>
}

export type RefreshDiff = {
  changes: FieldChange[]
  /** 新结果与现在不同、但用户亲手改过所以不动的字段 */
  kept: string[]
  /** 新查到的资料页 */
  sources: Character['sources']
  /** 这次是否真的查到了资料（没有查到时不清除「未经资料核实」） */
  researched: boolean
}

/**
 * 重新查资料后，新结果与现有档案逐项对比。
 * 用户亲手改过的字段（来历为 user）永远不动，只在 kept 里列出；新结果里空着的部分不拿来覆盖已有内容。
 */
export const diffCards = (current: Character, fresh: Character): RefreshDiff => {
  const before = current as unknown as Record<string, unknown>
  const after = fresh as unknown as Record<string, unknown>
  const changes: FieldChange[] = []
  const kept: string[] = []
  for (const field of CONTENT_FIELDS) {
    if (isEmpty(after[field]) || same(before[field], after[field])) {
      continue
    }
    if (current.origin[field] === 'user') {
      kept.push(field)
      continue
    }
    changes.push({
      field,
      before: before[field],
      after: after[field],
      origin: fresh.origin[field] === 'source' ? 'source' : 'ai',
    })
  }
  return { changes, kept, sources: fresh.sources, researched: fresh.sources.length > 0 }
}

/** 新旧资料页合在一起：同一页只留一条（以新的为准），旧的排在后面 */
const mergeSources = (
  fresh: Character['sources'],
  old: Character['sources']
): Character['sources'] => {
  const seen = new Set(fresh.map((source) => pageKey(source.url)))
  return [...fresh, ...old.filter((source) => !seen.has(pageKey(source.url)))]
}

/**
 * 采纳重新查资料的一部分结果：选中的字段换成新值（旧值照常进修订记录，可以撤回），
 * 来历按新结果记（来自资料 / AI 补全）；资料页并入；查到了资料就不再是「未经资料核实」。
 * 用户亲手改过的字段即使被传进来也不动。
 */
export const applyRefresh = (
  character: Character,
  diff: RefreshDiff,
  accepted: readonly string[],
  now = Date.now()
): { character: Character; changed: string[] } => {
  const chosen = diff.changes.filter(
    (change) => accepted.includes(change.field) && character.origin[change.field] !== 'user'
  )
  const patch = Object.fromEntries(
    chosen.map((change) => [change.field, change.after])
  ) as CharacterPatch
  const withSources =
    diff.sources.length > 0 && (chosen.length > 0 || character.sources.length === 0)
      ? { ...patch, sources: mergeSources(diff.sources, character.sources) }
      : patch
  const { character: next, changed } = applyPatch(character, withSources, 'ai', now)
  if (changed.length === 0) {
    return { character, changed }
  }
  const origin = { ...next.origin }
  for (const change of chosen) {
    if (changed.includes(change.field)) {
      origin[change.field] = change.origin
    }
  }
  if (changed.includes('sources')) {
    // 资料页的列表不是内容字段：不留「AI 改过」的标记
    delete origin.sources
  }
  const result: Character = { ...next, origin }
  if (diff.researched) {
    delete result.unverified
  }
  return { character: result, changed }
}

// ---------- 让 AI 帮我改 ----------

/** 「让 AI 帮我改」可以动的字段。名字、出处、「我的理解」与原作台词不在其中：前三样是用户自己的，台词必须是原话 */
export const EDITABLE_FIELDS: readonly (keyof Character & string)[] = [
  'tagline',
  'tags',
  'aliases',
  'basics',
  'personality',
  'speech',
  'relationships',
  'background',
  'world',
  'timeline',
  'scene',
  'relationship',
  'userPersona',
  'examples',
  'greeting',
  'altGreetings',
]

/**
 * 读出模型提议的改动（{"changes":{字段:新值}}）：只认可以改的字段，新值经过与档案相同的校验，
 * 和现在一样的不算改动。speech 可以只给出要改的几项，其余沿用。
 */
export const parseEdit = (
  fields: Record<string, unknown> | null,
  character: Character
): FieldChange[] => {
  const proposed = fields && isRecord(fields.changes) ? fields.changes : null
  if (!proposed) {
    return []
  }
  const patch: Record<string, unknown> = {}
  for (const field of EDITABLE_FIELDS) {
    if (proposed[field] === undefined || proposed[field] === null) {
      continue
    }
    patch[field] =
      field === 'speech' && isRecord(proposed.speech)
        ? { ...character.speech, ...proposed.speech }
        : proposed[field]
  }
  const candidate = normalizeCharacter({ ...character, ...patch })
  if (!candidate) {
    return []
  }
  const before = character as unknown as Record<string, unknown>
  const after = candidate as unknown as Record<string, unknown>
  return Object.keys(patch)
    .filter((field) => !same(before[field], after[field]))
    .map((field) => ({
      field: field as FieldChange['field'],
      before: before[field],
      after: after[field],
      origin: 'ai',
    }))
}

// ---------- 展示 ----------

/** 把一个字段的值写成几行文字，用于改动前后的对比 */
export const describeValue = (value: unknown, zh: boolean): string => {
  if (typeof value === 'string') {
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => describeValue(item, zh)).join('\n')
  }
  if (!isRecord(value)) {
    return ''
  }
  const text = (key: string) => (typeof value[key] === 'string' ? (value[key] as string) : '')
  const colon = zh ? '：' : ': '
  const paren = (inner: string) => (inner ? (zh ? `（${inner}）` : ` (${inner})`) : '')
  if ('label' in value) {
    return [text('label'), text('value')].filter(Boolean).join(colon)
  }
  if ('context' in value) {
    return `${zh ? `「${text('text')}」` : `"${text('text')}"`}${paren(text('context'))}`
  }
  if ('character' in value) {
    return `${zh ? '你' : 'You'}${colon}${text('user')}\nTA${colon}${text('character')}`
  }
  if ('relation' in value) {
    const address = text('address')
      ? zh
        ? `称呼对方「${text('address')}」`
        : `calls them "${text('address')}"`
      : ''
    const detail = [address, text('attitude')].filter(Boolean).join(zh ? '；' : '; ')
    return `${text('name')}${paren(text('relation'))}${detail ? colon : ''}${detail}`
  }
  if ('selfReference' in value) {
    const phrases = Array.isArray(value.catchphrases)
      ? value.catchphrases.join(zh ? '、' : ', ')
      : ''
    return [
      text('style'),
      text('selfReference')
        ? `${zh ? '自称' : 'Self-reference'}${colon}${text('selfReference')}`
        : '',
      text('userAddress') ? `${zh ? '称呼你' : 'Calls you'}${colon}${text('userAddress')}` : '',
      phrases ? `${zh ? '口头禅' : 'Catchphrases'}${colon}${phrases}` : '',
    ]
      .filter(Boolean)
      .join('\n')
  }
  return ''
}
