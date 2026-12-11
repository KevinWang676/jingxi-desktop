import { isDay } from '../daily/days.js'

/**
 * 日记的数据结构与校验，只做纯计算。一个角色一天一篇，写在本机：
 * <数据目录>/diary/<角色 ID>/<日期>.json。日期是「那一天」（凌晨 4 点之前算前一天），不是写下它的时刻。
 */

/** 心情：固定的八种，各有一个颜色与一个小图形（见 components/diary/moods.css 与 MoodGlyph） */
export const MOODS = [
  'sunny',
  'calm',
  'missing',
  'joyful',
  'low',
  'sleepy',
  'curious',
  'safe',
] as const

export type Mood = (typeof MOODS)[number]

export const MOOD_LABELS: Record<Mood, { zh: string; en: string }> = {
  sunny: { zh: '晴朗', en: 'Bright' },
  calm: { zh: '平静', en: 'Calm' },
  missing: { zh: '想念', en: 'Missing you' },
  joyful: { zh: '雀跃', en: 'Excited' },
  low: { zh: '低落', en: 'Low' },
  sleepy: { zh: '困倦', en: 'Sleepy' },
  curious: { zh: '好奇', en: 'Curious' },
  safe: { zh: '安心', en: 'At ease' },
}

/** 没给心情、或给了八种之外的词时用它 */
export const DEFAULT_MOOD: Mood = 'calm'

/** 模型偶尔会写近义词：能对上的就对上，对不上的用默认值 */
const MOOD_ALIASES: Record<string, Mood> = {
  开心: 'sunny',
  高兴: 'sunny',
  愉快: 'sunny',
  明朗: 'sunny',
  安静: 'calm',
  平和: 'calm',
  宁静: 'calm',
  思念: 'missing',
  惦记: 'missing',
  牵挂: 'missing',
  兴奋: 'joyful',
  期待: 'joyful',
  欣喜: 'joyful',
  难过: 'low',
  失落: 'low',
  沮丧: 'low',
  疲惫: 'sleepy',
  困: 'sleepy',
  疲倦: 'sleepy',
  新奇: 'curious',
  踏实: 'safe',
  安稳: 'safe',
  放心: 'safe',
  happy: 'sunny',
  sunny: 'sunny',
  peaceful: 'calm',
  quiet: 'calm',
  missing: 'missing',
  excited: 'joyful',
  sad: 'low',
  tired: 'sleepy',
  content: 'safe',
}

/** 把模型写的心情对到八种之一：认 ID、中英文名和常见的近义词 */
export const toMood = (value: unknown): Mood => {
  if (typeof value !== 'string') {
    return DEFAULT_MOOD
  }
  const text = value.trim().toLowerCase()
  const exact = MOODS.find(
    (mood) =>
      mood === text || MOOD_LABELS[mood].zh === text || MOOD_LABELS[mood].en.toLowerCase() === text
  )
  return exact ?? MOOD_ALIASES[text] ?? DEFAULT_MOOD
}

export type DiarySources = {
  /** 写这一篇时摆在面前的记忆（「这里不对」据此列出，方便用户改掉错的那条） */
  memoryIds: string[]
  /** 那一天和这个角色的对话 */
  sessionIds: string[]
  /** 查天气、查消息时看过的网页 */
  urls: string[]
}

export type DiaryEntry = {
  id: string
  characterId: string
  /** 这一篇属于哪一天（YYYY-MM-DD） */
  date: string
  /** 可选，不超过 12 个字 */
  title?: string
  body: string
  mood: Mood
  /** 可选，一个词 */
  weather?: string
  /** 下次见到用户时想问、想说的话（0–2 句），写完后放进话头 */
  hooks: string[]
  /** 角色自己生活里正在进行的小事（2–3 条），带到下一篇 */
  threads: string[]
  sources: DiarySources
  /** 早期版本的「收藏」标记：界面上已不再提供，读写照旧，免得丢掉已有的数据 */
  kept?: boolean
  /** 重写过几次（最多 2 次） */
  rewrites: number
  createdAt: number
  updatedAt: number
  /** 用户读到它的时间；没有就是未读 */
  readAt?: number
}

/**
 * 被用户删掉的一篇：正文不留，只留下「这一天已经删过」的记号，之后不再为这一天补写。
 */
export type DiaryTombstone = {
  characterId: string
  date: string
  deleted: true
  deletedAt: number
}

export type DiaryRecord = DiaryEntry | DiaryTombstone

export const isTombstone = (record: DiaryRecord): record is DiaryTombstone =>
  'deleted' in record && record.deleted === true

export const MAX_TITLE = 12
export const MAX_BODY = 1200
export const MAX_HOOKS = 2
export const MAX_HOOK_CHARS = 60
export const MAX_THREADS = 3
export const MAX_THREAD_CHARS = 60
export const MAX_WEATHER = 8
/** 一篇日记最多重写几次 */
export const MAX_REWRITES = 2

/** 角色 ID 同时是目录名：内置角色为 jingxi，其余为小写的 UUID */
export const isDiaryCharacterId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9_-]{1,64}$/.test(value)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const strings = (value: unknown, max: number, chars: number): string[] =>
  (Array.isArray(value) ? value : [])
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.replace(/\s+/g, ' ').trim().slice(0, chars))
    .filter(Boolean)
    .slice(0, max)

const ids = (value: unknown, max = 200): string[] =>
  (Array.isArray(value) ? value : [])
    .filter((item): item is string => typeof item === 'string' && item.length <= 600)
    .slice(0, max)

/**
 * 读取保存的一篇日记（或删除记号）；结构不对的返回 null，文件留在磁盘上不动。
 * 这里的数据来自本机文件，但文件可能被手改过：每个字段都按类型和长度收一遍。
 */
export const readDiaryRecord = (value: unknown): DiaryRecord | null => {
  if (!isRecord(value) || !isDiaryCharacterId(value.characterId) || !isDay(value.date)) {
    return null
  }
  if (value.deleted === true) {
    return {
      characterId: value.characterId,
      date: value.date,
      deleted: true,
      deletedAt: typeof value.deletedAt === 'number' ? value.deletedAt : 0,
    }
  }
  if (
    typeof value.id !== 'string' ||
    typeof value.body !== 'string' ||
    !value.body.trim() ||
    typeof value.createdAt !== 'number'
  ) {
    return null
  }
  const sources = isRecord(value.sources) ? value.sources : {}
  const title = typeof value.title === 'string' ? value.title.trim().slice(0, MAX_TITLE * 2) : ''
  const weather =
    typeof value.weather === 'string' ? value.weather.trim().slice(0, MAX_WEATHER) : ''
  return {
    id: value.id.slice(0, 80),
    characterId: value.characterId,
    date: value.date,
    ...(title ? { title } : {}),
    body: value.body.slice(0, MAX_BODY * 2),
    mood: toMood(value.mood),
    ...(weather ? { weather } : {}),
    hooks: strings(value.hooks, MAX_HOOKS, MAX_HOOK_CHARS * 2),
    threads: strings(value.threads, MAX_THREADS, MAX_THREAD_CHARS * 2),
    sources: {
      memoryIds: ids(sources.memoryIds),
      sessionIds: ids(sources.sessionIds),
      urls: ids(sources.urls, 20),
    },
    ...(value.kept === true ? { kept: true } : {}),
    rewrites:
      typeof value.rewrites === 'number' && value.rewrites > 0
        ? Math.min(MAX_REWRITES, Math.floor(value.rewrites))
        : 0,
    createdAt: value.createdAt,
    updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : value.createdAt,
    ...(typeof value.readAt === 'number' ? { readAt: value.readAt } : {}),
  }
}

/** 从 JSON 文本读取；解析不了的返回 null */
export const parseDiaryRecord = (json: string): DiaryRecord | null => {
  try {
    return readDiaryRecord(JSON.parse(json))
  } catch {
    return null
  }
}

/** 这一篇还能不能重写 */
export const canRewrite = (entry: Pick<DiaryEntry, 'rewrites'>) => entry.rewrites < MAX_REWRITES

/** 一个角色的日记，只留真正的篇目（不含删除记号），新的在前 */
export const entriesOf = (records: DiaryRecord[], characterId: string): DiaryEntry[] =>
  records
    .filter(
      (record): record is DiaryEntry => record.characterId === characterId && !isTombstone(record)
    )
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))

/** 还没读过的篇目，新的在前 */
export const unreadOf = (records: DiaryRecord[]): DiaryEntry[] =>
  records
    .filter((record): record is DiaryEntry => !isTombstone(record) && record.readAt === undefined)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.createdAt - a.createdAt))
