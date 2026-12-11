import type { Character } from '../characters/types.js'
import { getVisibleMessages } from './branches.js'
import type { Message, Session, SessionSummary } from './types.js'

/**
 * 快速切换（⌘K / Ctrl+K）的搜索：角色、对话标题、聊过的话。这里只做纯计算——
 * 归一化、匹配与排序、摘录片段、结果上限、上下键的索引；读取对话文件与取消在 quickSearchRunner.ts。
 *
 * 匹配规则：不分大小写、不分全角半角，中文按连续的字匹配（不做拼音）；
 * 空格隔开的几个词都要出现才算命中。
 */

/** 各组最多显示多少条 */
export const QUICK_LIMITS = {
  characters: 6,
  chats: 8,
  /** 没输入时列出的最近对话 */
  recentChats: 6,
  messages: 20,
  /** 同一段对话里最多列出几条消息，免得一段长对话占满结果 */
  messagesPerChat: 3,
} as const

/** 摘录片段时命中处前后各留多少字 */
const SNIPPET_BEFORE = 14
const SNIPPET_AFTER = 46

/**
 * 归一化成用于比较的文字，并记下每个字符在原文中的位置（摘录片段时按它切原文）。
 * NFKC 把全角字母数字、兼容字符折成普通形式，再转小写；一个原字符可能折成多个（如「㎏」→「kg」）。
 */
export const fold = (text: string): { folded: string; map: number[] } => {
  let folded = ''
  const map: number[] = []
  let index = 0
  for (const char of text) {
    const piece = char.normalize('NFKC').toLowerCase()
    folded += piece
    for (let count = 0; count < piece.length; count += 1) {
      map.push(index)
    }
    index += char.length
  }
  // 末尾哨兵：命中结束位置等于折叠后长度时，映射回原文的长度
  map.push(text.length)
  return { folded, map }
}

const foldText = (text: string) => text.normalize('NFKC').toLowerCase()

/** 把输入拆成要找的词：归一化、按空白分开、去重，空输入得到空数组 */
export const parseQuery = (query: string): string[] => [
  ...new Set(foldText(query).split(/\s+/).filter(Boolean)),
]

/** 一段文字对一组词的匹配分：全部命中才有分。完全相同 100，以它开头 80，包含 60（越靠前略高）。没命中为 0。 */
export const matchScore = (text: string, terms: readonly string[]): number => {
  if (terms.length === 0) {
    return 0
  }
  const folded = foldText(text).trim()
  if (!folded) {
    return 0
  }
  let total = 0
  for (const term of terms) {
    const at = folded.indexOf(term)
    if (at < 0) {
      return 0
    }
    total += folded === term ? 100 : at === 0 ? 80 : 60 - Math.min(10, Math.floor(at / 4))
  }
  return total / terms.length
}

export type CharacterResult = {
  kind: 'character'
  /** 结果在列表里的唯一标识 */
  id: string
  characterId: string
  title: string
  subtitle: string
}

export type ChatResult = {
  kind: 'chat'
  id: string
  sessionId: string
  characterId: string | undefined
  /** 没有标题的对话为空串，界面换成「新对话」 */
  title: string
  updatedAt: number
  incognito: boolean
}

/** 片段的一小段：hit 为命中的词，界面上加重 */
export type SnippetPart = { text: string; hit: boolean }

export type MessageResult = {
  kind: 'message'
  id: string
  sessionId: string
  messageId: string
  characterId: string | undefined
  chatTitle: string
  role: Message['role']
  createdAt: number
  snippet: SnippetPart[]
}

export type QuickResult = CharacterResult | ChatResult | MessageResult

type CharacterLike = Pick<Character, 'id' | 'name' | 'aliases' | 'tagline'>

/**
 * 找角色：名字最重，其次别名，最后是一句话介绍。characters 按角色栏的顺序传入，同分时保持这个顺序。
 * 没有输入时全部列出（同样受上限约束）。
 */
export const searchCharacters = (
  characters: readonly CharacterLike[],
  terms: readonly string[],
  limit: number = QUICK_LIMITS.characters
): CharacterResult[] => {
  const scored = characters.map((character, order) => {
    const score =
      terms.length === 0
        ? 1
        : Math.max(
            matchScore(character.name, terms),
            ...character.aliases.map((alias) => matchScore(alias, terms) * 0.7),
            matchScore(character.tagline, terms) * 0.4
          )
    return { character, order, score }
  })
  return scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, limit)
    .map(({ character }) => ({
      kind: 'character',
      id: `character:${character.id}`,
      characterId: character.id,
      title: character.name,
      subtitle: character.tagline,
    }))
}

const toChatResult = (session: SessionSummary): ChatResult => ({
  kind: 'chat',
  id: `chat:${session.id}`,
  sessionId: session.id,
  characterId: session.characterId,
  title: session.title,
  updatedAt: session.updatedAt,
  incognito: session.incognito === true,
})

/** 找对话：按标题匹配，同分时新的在前。没有输入时列出最近的几段。 */
export const searchChats = (
  sessions: readonly SessionSummary[],
  terms: readonly string[],
  limit: number = terms.length === 0 ? QUICK_LIMITS.recentChats : QUICK_LIMITS.chats
): ChatResult[] => {
  if (terms.length === 0) {
    return [...sessions]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit)
      .map(toChatResult)
  }
  return sessions
    .map((session) => ({ session, score: matchScore(session.title, terms) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || b.session.updatedAt - a.session.updatedAt)
    .slice(0, limit)
    .map(({ session }) => toChatResult(session))
}

/** 各个词在折叠后的文字里出现的范围，按位置排序，重叠的并在一起 */
const hitRanges = (folded: string, terms: readonly string[]): [number, number][] => {
  const ranges: [number, number][] = []
  for (const term of terms) {
    for (let at = folded.indexOf(term); at >= 0; at = folded.indexOf(term, at + term.length)) {
      ranges.push([at, at + term.length])
    }
  }
  ranges.sort((a, b) => a[0] - b[0])
  const merged: [number, number][] = []
  for (const range of ranges) {
    const last = merged.at(-1)
    if (last && range[0] <= last[1]) {
      last[1] = Math.max(last[1], range[1])
    } else {
      merged.push([...range])
    }
  }
  return merged
}

/** 把一行文字（名字、标题）里命中的词标出来，不截断。没有命中时整行是一段普通文字。 */
export const highlight = (text: string, terms: readonly string[]): SnippetPart[] => {
  const { folded, map } = fold(text)
  const parts: SnippetPart[] = []
  let cursor = 0
  for (const [from, to] of hitRanges(folded, terms)) {
    const start = map[from] ?? text.length
    const end = map[to] ?? text.length
    if (start > cursor) {
      parts.push({ text: text.slice(cursor, start), hit: false })
    }
    if (end > start) {
      parts.push({ text: text.slice(start, end), hit: true })
    }
    cursor = Math.max(cursor, end)
  }
  if (cursor < text.length || parts.length === 0) {
    parts.push({ text: text.slice(cursor), hit: false })
  }
  return parts
}

/**
 * 从一段文字里摘出命中处附近的片段，命中的词单独成段。只要有一个词没出现就返回 null。
 * 片段以最先出现的那个词为中心；前后被截掉时加省略号。换行并成空格，片段是一行。
 */
export const makeSnippet = (text: string, terms: readonly string[]): SnippetPart[] | null => {
  if (terms.length === 0) {
    return null
  }
  const { folded, map } = fold(text)
  let first = Infinity
  for (const term of terms) {
    const at = folded.indexOf(term)
    if (at < 0) {
      return null
    }
    first = Math.min(first, at)
  }
  const merged = hitRanges(folded, terms)
  const original = (index: number) => map[Math.min(index, map.length - 1)] ?? text.length
  const isLowSurrogate = (index: number) => (text.charCodeAt(index) & 0xfc00) === 0xdc00
  let start = Math.max(0, original(first) - SNIPPET_BEFORE)
  let end = Math.min(text.length, original(first) + SNIPPET_AFTER)
  // 不从一个字（代理对）的中间切开
  if (start > 0 && isLowSurrogate(start)) {
    start -= 1
  }
  if (end < text.length && isLowSurrogate(end)) {
    end += 1
  }
  const parts: SnippetPart[] = []
  const push = (from: number, to: number, hit: boolean) => {
    const piece = text.slice(Math.max(from, start), Math.min(to, end)).replace(/\s+/g, ' ')
    if (piece) {
      parts.push({ text: piece, hit })
    }
  }
  let cursor = start
  for (const [from, to] of merged) {
    const hitStart = original(from)
    const hitEnd = original(to)
    if (hitEnd <= start || hitStart >= end) {
      continue
    }
    push(cursor, hitStart, false)
    push(hitStart, hitEnd, true)
    cursor = Math.max(cursor, hitEnd)
  }
  push(cursor, end, false)
  // 前后被截掉的地方加省略号；省略号不算命中
  if (start > 0) {
    const head = parts[0]
    if (head && !head.hit) {
      parts[0] = { text: `…${head.text.trimStart()}`, hit: false }
    } else {
      parts.unshift({ text: '…', hit: false })
    }
  }
  if (end < text.length) {
    const tail = parts.at(-1)
    if (tail && !tail.hit) {
      parts[parts.length - 1] = { text: `${tail.text.trimEnd()}…`, hit: false }
    } else {
      parts.push({ text: '…', hit: false })
    }
  }
  return parts
}

/** 一条消息里可以被搜到的文字：用户的原话；角色回答的正文（不含思考过程、联网步骤与引用角标） */
export const messageText = (message: Message): string =>
  message.role === 'user'
    ? message.content
    : message.blocks
        .flatMap((block) => (block.type === 'text' && !block.isTemplate ? [block.text] : []))
        .join('\n')
        .replace(/\[citation:\d+\]/g, '')

/** 一段对话里可搜的消息（只取当前显示的这一条分支），从新到旧 */
export type MessageEntry = { id: string; role: Message['role']; createdAt: number; text: string }

export const toMessageEntries = (session: Session): MessageEntry[] =>
  getVisibleMessages(session)
    .map((message) => ({
      id: message.id,
      role: message.role,
      createdAt: message.createdAt,
      text: messageText(message),
    }))
    .filter((entry) => entry.text.trim() !== '')
    .reverse()

/** 在一段对话的消息里找：每段对话最多 perChat 条，新的在前 */
export const searchMessages = (
  session: Pick<SessionSummary, 'id' | 'title' | 'characterId'>,
  entries: readonly MessageEntry[],
  terms: readonly string[],
  perChat: number = QUICK_LIMITS.messagesPerChat
): MessageResult[] => {
  const results: MessageResult[] = []
  if (terms.length === 0) {
    return results
  }
  for (const entry of entries) {
    const snippet = makeSnippet(entry.text, terms)
    if (!snippet) {
      continue
    }
    results.push({
      kind: 'message',
      id: `message:${session.id}:${entry.id}`,
      sessionId: session.id,
      messageId: entry.id,
      characterId: session.characterId,
      chatTitle: session.title,
      role: entry.role,
      createdAt: entry.createdAt,
      snippet,
    })
    if (results.length >= perChat) {
      break
    }
  }
  return results
}

/**
 * 上下键、Home、End 之后选中第几条：到头循环。没有结果时为 -1；其他按键返回 null（不处理）。
 */
export const moveSelection = (key: string, current: number, count: number): number | null => {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) {
    return null
  }
  if (count <= 0) {
    return -1
  }
  switch (key) {
    case 'ArrowDown':
      return current < 0 ? 0 : (current + 1) % count
    case 'ArrowUp':
      return current < 0 ? count - 1 : (current - 1 + count) % count
    case 'Home':
      return 0
    default:
      return count - 1
  }
}
