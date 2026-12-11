/**
 * 角色档案（角色卡）的数据结构与校验。只做纯计算：创建、修复不可信数据、字段长度上限。
 * 一张卡保持精炼（约 3000 字以内）：每多一段文字，真正重要的特质就被稀释一分。
 */

/** companion：TA 来到我的世界（用户是自己）；story：我走进 TA 的世界（用户扮演作品里的身份） */
export type CharacterMode = 'companion' | 'story'

/** 字段内容的来历：source 来自资料，ai 由模型补全，user 由用户亲手修改 */
export type FieldOrigin = 'source' | 'ai' | 'user'

export type Character = {
  /** 内置角色为 'jingxi'，其余为 UUID */
  id: string
  schema: 1
  builtin?: boolean
  /** 这份记录上一次按内置卡刷新时的版本 */
  builtinRev?: number
  name: string
  aliases: string[]
  source: { type: 'builtin' | 'canon' | 'original' | 'imported'; title: string; medium: string }
  /** 名字下方的一句话，不超过 30 字 */
  tagline: string
  /** 本机文件库里的图片 ID；null 时用生成的字标（内置角色用鲸鱼标志） */
  avatar: string | null
  tags: string[]
  basics: { label: string; value: string }[]
  personality: string
  background: string
  relationships: { name: string; relation: string; address: string; attitude: string }[]
  speech: { style: string; selfReference: string; userAddress: string; catchphrases: string[] }
  quotes: { text: string; context: string }[]
  examples: { user: string; character: string }[]
  world: string
  timeline: string
  scene: string
  mode: CharacterMode
  relationship: string
  userPersona: string
  /** 「TA 来到我的世界」时新对话的开场白 */
  greeting: string
  altGreetings: string[]
  /**
   * 「我走进 TA 的世界」时新对话的开场：从一个经典场景开始。两种模式的开场白都留着，切换模式时用对应的那一段；
   * 为空时（旧的档案、导入的角色卡）两种模式都用 greeting。
   */
  storyGreeting: string
  /** 「我的理解」：用户自己对角色的理解，优先于其他所有字段 */
  userNotes: string
  voice: {
    clipId: string | null
    transcript: string
    speed: number
    autoplay: boolean
    readNarration: boolean
  }
  diary: boolean
  canonCheck: boolean
  /** 资料页的链接（只存链接，不存页面文字）；fields 是这一页支持了档案的哪几部分 */
  sources: { url: string; title: string; fields?: string[] }[]
  /**
   * 这个角色的默认聊天背景（背景图库里的 ID）：和它的对话没有单独指定背景时用这一张，新对话从它开始。
   * 只是本机的显示偏好：不进入提示词、不记修订，也不随角色文件导出（图库里的 ID 在别的电脑上没有意义）。
   * 「背景」一词已被 background（角色的经历）占用，所以叫 chatBackground。
   */
  chatBackground?: string
  /** 没查到资料、只凭模型自己的了解写成的档案：档案页提示「未经资料核实」，直到用户关掉提示或重新查资料 */
  unverified?: boolean
  /** 导入的角色卡里作者写的说明：只给用户看，不进入提示词 */
  creatorNotes?: string
  /** 各顶层字段的来历；缺省时，生成的卡视为 ai，手写的卡视为 user */
  origin: Record<string, FieldOrigin>
  /** 被改动字段此前的值，新的在前，最多 10 份 */
  revisions: { at: number; fields: Record<string, unknown> }[]
  createdAt: number
  updatedAt: number
}

/** 内置角色鲸喜的 ID；对话没有记录角色时也按它处理 */
export const JINGXI_ID = 'jingxi'

export const MAX_REVISIONS = 10

/** 各字段的长度上限（字符数或条数）；界面输入与数据修复共用 */
export const LIMITS = {
  name: 40,
  alias: 40,
  aliases: 8,
  sourceTitle: 80,
  sourceMedium: 40,
  tagline: 30,
  tag: 20,
  tags: 12,
  basics: 16,
  basicLabel: 20,
  basicValue: 200,
  personality: 2000,
  background: 3000,
  relationships: 16,
  relationName: 40,
  relationText: 80,
  relationAttitude: 300,
  speechStyle: 1000,
  speechShort: 80,
  catchphrases: 12,
  catchphrase: 80,
  quotes: 16,
  quoteText: 300,
  quoteContext: 200,
  examples: 6,
  exampleText: 600,
  world: 800,
  timeline: 300,
  scene: 1000,
  relationship: 600,
  userPersona: 600,
  greeting: 1500,
  altGreetings: 6,
  userNotes: 2000,
  transcript: 400,
  sources: 20,
  url: 500,
  sourceLabel: 200,
  sourceFields: 12,
  creatorNotes: 2000,
} as const

/** 会进入系统提示词的字段：这些字段改动后，正在进行的对话里标出「角色设定已更新」 */
export const PROMPT_FIELDS: readonly (keyof Character)[] = [
  'name',
  'source',
  'basics',
  'personality',
  'background',
  'relationships',
  'speech',
  'quotes',
  'examples',
  'world',
  'timeline',
  'scene',
  'mode',
  'relationship',
  'userPersona',
  'userNotes',
  'canonCheck',
  'sources',
]

/** 这些字段由应用维护，不接受外部补丁，也不记入修订 */
const META_FIELDS = new Set<string>([
  'id',
  'schema',
  'builtin',
  'builtinRev',
  'origin',
  'revisions',
  'createdAt',
  'updatedAt',
  'unverified',
  'chatBackground',
])

export const isMetaField = (field: string) => META_FIELDS.has(field)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** 多行文本：统一换行、去掉首尾空白并截断 */
const text = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim().slice(0, max) : ''

/** 单行文本：换行与连续空白并成一个空格 */
const line = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''

const list = <T>(value: unknown, max: number, read: (item: unknown) => T | null): T[] => {
  const items: T[] = []
  for (const item of Array.isArray(value) ? value : []) {
    const parsed = read(item)
    if (parsed !== null) {
      items.push(parsed)
    }
    if (items.length >= max) {
      break
    }
  }
  return items
}

const lines = (value: unknown, max: number, each: number): string[] =>
  [...new Set(list(value, max * 2, (item) => line(item, each) || null))].slice(0, max)

const SAFE_ID = /^[a-z0-9_-]{1,64}$/

/** 角色 ID 同时是文件名：只接受小写字母、数字、下划线与连字符 */
export const isCharacterId = (value: unknown): value is string =>
  typeof value === 'string' && SAFE_ID.test(value)

const time = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback

const SOURCE_TYPES = ['builtin', 'canon', 'original', 'imported'] as const
const ORIGINS: readonly unknown[] = ['source', 'ai', 'user']

const readSource = (value: unknown, builtin: boolean): Character['source'] => {
  const raw = isRecord(value) ? value : {}
  const type = SOURCE_TYPES.find((item) => item === raw.type)
  return {
    // 内置身份只由 ID 决定，导入的卡不能冒充
    type: builtin ? 'builtin' : type && type !== 'builtin' ? type : 'original',
    title: line(raw.title, LIMITS.sourceTitle),
    medium: line(raw.medium, LIMITS.sourceMedium),
  }
}

const readVoice = (value: unknown): Character['voice'] => {
  const raw = isRecord(value) ? value : {}
  const speed = typeof raw.speed === 'number' && Number.isFinite(raw.speed) ? raw.speed : 1
  return {
    clipId: isCharacterId(raw.clipId) ? raw.clipId : null,
    transcript: text(raw.transcript, LIMITS.transcript),
    speed: Math.min(2, Math.max(0.5, speed)),
    autoplay: raw.autoplay === true,
    readNarration: raw.readNarration === true,
  }
}

const readOrigin = (value: unknown): Character['origin'] => {
  const origin: Character['origin'] = {}
  for (const [field, by] of Object.entries(isRecord(value) ? value : {})) {
    if (ORIGINS.includes(by) && field.length <= 40 && !isMetaField(field)) {
      origin[field] = by as FieldOrigin
    }
  }
  return origin
}

const readRevisions = (value: unknown): Character['revisions'] =>
  list(value, MAX_REVISIONS, (item) => {
    if (!isRecord(item) || !isRecord(item.fields) || Object.keys(item.fields).length === 0) {
      return null
    }
    return { at: time(item.at, 0), fields: { ...item.fields } }
  })

/**
 * 读入并修复一张不可信的角色卡（磁盘上的文件、导入的文件、模型的输出）。
 * 认识的字段逐个校验并截断；不认识的顶层字段原样保留——旧版本重写文件时，不会抹掉新版本写入的内容。
 * 连名字和 ID 都没有的不算角色卡，返回 null。
 */
export const normalizeCharacter = (value: unknown, now = Date.now()): Character | null => {
  if (!isRecord(value) || !isCharacterId(value.id)) {
    return null
  }
  const name = line(value.name, LIMITS.name)
  if (!name) {
    return null
  }
  const builtin = value.id === JINGXI_ID
  const speech = isRecord(value.speech) ? value.speech : {}
  const createdAt = time(value.createdAt, now)
  const source = readSource(value.source, builtin)
  const known: Character = {
    id: value.id,
    schema: 1,
    ...(builtin ? { builtin: true } : {}),
    ...(builtin && typeof value.builtinRev === 'number' ? { builtinRev: value.builtinRev } : {}),
    name,
    aliases: lines(value.aliases, LIMITS.aliases, LIMITS.alias),
    source,
    tagline: line(value.tagline, LIMITS.tagline),
    avatar: isCharacterId(value.avatar) ? value.avatar : null,
    tags: lines(value.tags, LIMITS.tags, LIMITS.tag),
    basics: list(value.basics, LIMITS.basics, (item) => {
      const raw = isRecord(item) ? item : {}
      const label = line(raw.label, LIMITS.basicLabel)
      const content = line(raw.value, LIMITS.basicValue)
      return label || content ? { label, value: content } : null
    }),
    personality: text(value.personality, LIMITS.personality),
    background: text(value.background, LIMITS.background),
    relationships: list(value.relationships, LIMITS.relationships, (item) => {
      const raw = isRecord(item) ? item : {}
      const who = line(raw.name, LIMITS.relationName)
      return who
        ? {
            name: who,
            relation: line(raw.relation, LIMITS.relationText),
            address: line(raw.address, LIMITS.relationText),
            attitude: line(raw.attitude, LIMITS.relationAttitude),
          }
        : null
    }),
    speech: {
      style: text(speech.style, LIMITS.speechStyle),
      selfReference: line(speech.selfReference, LIMITS.speechShort),
      userAddress: line(speech.userAddress, LIMITS.speechShort),
      catchphrases: lines(speech.catchphrases, LIMITS.catchphrases, LIMITS.catchphrase),
    },
    quotes: list(value.quotes, LIMITS.quotes, (item) => {
      const raw = isRecord(item) ? item : {}
      const quote = text(raw.text, LIMITS.quoteText)
      return quote ? { text: quote, context: line(raw.context, LIMITS.quoteContext) } : null
    }),
    examples: list(value.examples, LIMITS.examples, (item) => {
      const raw = isRecord(item) ? item : {}
      const user = text(raw.user, LIMITS.exampleText)
      const character = text(raw.character, LIMITS.exampleText)
      return user && character ? { user, character } : null
    }),
    world: text(value.world, LIMITS.world),
    timeline: text(value.timeline, LIMITS.timeline),
    scene: text(value.scene, LIMITS.scene),
    mode: value.mode === 'story' ? 'story' : 'companion',
    relationship: text(value.relationship, LIMITS.relationship),
    userPersona: text(value.userPersona, LIMITS.userPersona),
    greeting: text(value.greeting, LIMITS.greeting),
    storyGreeting: text(value.storyGreeting, LIMITS.greeting),
    altGreetings: list(
      value.altGreetings,
      LIMITS.altGreetings,
      (item) => text(item, LIMITS.greeting) || null
    ),
    userNotes: text(value.userNotes, LIMITS.userNotes),
    voice: readVoice(value.voice),
    diary: value.diary === true,
    // 没有记录过时：来自作品的角色默认先查证拿不准的原作细节，原创角色没有原作可查
    canonCheck:
      typeof value.canonCheck === 'boolean'
        ? value.canonCheck
        : source.type === 'canon' || source.type === 'imported',
    sources: list(value.sources, LIMITS.sources, (item) => {
      const raw = isRecord(item) ? item : {}
      const url = line(raw.url, LIMITS.url)
      const fields = lines(raw.fields, LIMITS.sourceFields, 40)
      return /^https?:\/\//i.test(url)
        ? { url, title: line(raw.title, LIMITS.sourceLabel), ...(fields.length ? { fields } : {}) }
        : null
    }),
    ...(value.unverified === true ? { unverified: true } : {}),
    ...(isCharacterId(value.chatBackground) ? { chatBackground: value.chatBackground } : {}),
    ...(text(value.creatorNotes, LIMITS.creatorNotes)
      ? { creatorNotes: text(value.creatorNotes, LIMITS.creatorNotes) }
      : {}),
    origin: readOrigin(value.origin),
    revisions: readRevisions(value.revisions),
    createdAt,
    updatedAt: Math.max(createdAt, time(value.updatedAt, createdAt)),
  }
  // 未知字段在前、已校验的字段在后：同名时以校验后的为准。内置身份不随未知字段带入。
  const rest = { ...value }
  delete rest.builtin
  delete rest.builtinRev
  delete rest.unverified
  delete rest.chatBackground
  delete rest.creatorNotes
  return { ...rest, ...known }
}

/**
 * 新建一张角色卡：没给的字段取安全的默认值。默认是「TA 来到我的世界」、不写日记、拿不准的原作细节先查证。
 * 缺少 ID 或名字时抛出（由调用方保证）。
 */
export const createCharacter = (
  partial: Partial<Character> & Pick<Character, 'id' | 'name'>,
  now = Date.now()
): Character => {
  const character = normalizeCharacter(
    { source: { type: 'original' }, createdAt: now, updatedAt: now, ...partial },
    now
  )
  if (!character) {
    throw new Error('A character needs a valid id and a name')
  }
  return character
}
