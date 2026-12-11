import type { Character } from '../characters/types.js'
import { addDays, dayEnd, dayOf, daysBetween } from '../daily/days.js'
import { calendarFacts, type CalendarFacts } from './calendar.js'
import type { DiaryEntry, DiarySources } from './types.js'

/**
 * 一篇日记的材料：那一天和这个角色的聊天、它记得的事、日子、外面的世界、最近几篇日记、它自己的事。
 * 这里只做挑选与整理（纯计算），不读文件、不发请求；读取在 store.ts，写成提示词在 prompt.ts。
 */

/** 对话列表里日记用得到的字段；characterId 是已经解析过的（旧对话、角色已删除的都归鲸喜） */
export type DiaryChat = {
  id: string
  characterId: string
  createdAt: number
  updatedAt: number
  incognito?: boolean
  summary?: { text: string; at: number }
}

/** 一天的起止：前一天的凌晨 4 点到当天的凌晨 4 点（本地时间） */
export const dayWindow = (day: string): { start: number; end: number } => ({
  start: dayEnd(addDays(day, -1)),
  end: dayEnd(day),
})

/**
 * 这一天和这个角色聊过的对话：只要它自己的（别的角色的对话一概不看），无痕聊天不算，
 * 对话的时间范围和这一天有交集才算。按最近活动的时间从早到晚。
 */
export const chatsOfDay = (chats: DiaryChat[], characterId: string, day: string): DiaryChat[] => {
  const { start, end } = dayWindow(day)
  return chats
    .filter(
      (chat) =>
        chat.characterId === characterId &&
        chat.incognito !== true &&
        chat.createdAt < end &&
        chat.updatedAt >= start
    )
    .sort((a, b) => a.updatedAt - b.updatedAt)
}

/** 和这个角色第一次聊天是哪一天（无痕聊天不算）；还没聊过时为 undefined */
export const firstChatDay = (chats: DiaryChat[], characterId: string): string | undefined => {
  const times = chats
    .filter((chat) => chat.characterId === characterId && chat.incognito !== true)
    .map((chat) => chat.createdAt)
  return times.length > 0 ? dayOf(Math.min(...times)) : undefined
}

/**
 * 到这一天为止，最近一次和这个角色聊天是哪一天（无痕聊天不算）。
 * 对话列表里只有每段对话的起止时间：一段跨了好几天的长对话，中间哪几天说过话并不知道，
 * 这里按「这几天都在」算——宁可照常写，也不把日记无故放慢（那一天实际说了什么，仍以消息的时间为准）。
 */
export const lastChatDay = (
  chats: DiaryChat[],
  characterId: string,
  day: string
): string | undefined => {
  const { end } = dayWindow(day)
  const days = chats
    .filter(
      (chat) => chat.characterId === characterId && chat.incognito !== true && chat.createdAt < end
    )
    .map((chat) => {
      const last = dayOf(chat.updatedAt)
      return last < day ? last : day
    })
  return days.length > 0 ? days.reduce((a, b) => (a > b ? a : b)) : undefined
}

/** 一周没有聊天之后，日记从每天一篇变成每周一篇 */
export const THIN_AFTER_DAYS = 7

/**
 * 这一天该不该写：还没和这个角色聊过时不写（第一篇在第一次聊天之后）；
 * 最近一周聊过就每天写；更久没聊，就只在每隔七天的那一天写——日记慢下来，但不断。
 */
export const shouldWriteOn = (day: string, lastChat: string | undefined): boolean => {
  if (lastChat === undefined) {
    return false
  }
  const gap = daysBetween(lastChat, day)
  return gap < THIN_AFTER_DAYS || gap % THIN_AFTER_DAYS === 0
}

// ---------- 那一天说过的话 ----------

export type ChatMessage = { role: 'user' | 'assistant'; text: string; createdAt: number }

/** 用户的一句原话，和角色当时的回应 */
export type ChatLine = { user: string; reply: string; at: number }

export const MAX_LINES = 8
const USER_CHARS = 120
const REPLY_CHARS = 80
const KEEP_EDGE = 2

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

/**
 * 从一段对话里挑出这一天用户说过的几句原话（连同角色的回应）。
 * 多于上限时留下开头两句、结尾两句，中间挑最长的几句——长的句子里通常才有具体的事。
 */
export const linesOfDay = (messages: ChatMessage[], day: string, max = MAX_LINES): ChatLine[] => {
  const { start, end } = dayWindow(day)
  const lines: ChatLine[] = []
  messages.forEach((message, index) => {
    if (message.role !== 'user' || message.createdAt < start || message.createdAt >= end) {
      return
    }
    const user = clip(message.text, USER_CHARS)
    if (!user) {
      return
    }
    const next = messages[index + 1]
    lines.push({
      user,
      reply: next?.role === 'assistant' ? clip(next.text, REPLY_CHARS) : '',
      at: message.createdAt,
    })
  })
  if (lines.length <= max) {
    return lines
  }
  const head = lines.slice(0, KEEP_EDGE)
  const tail = lines.slice(-KEEP_EDGE)
  const middle = lines
    .slice(KEEP_EDGE, -KEEP_EDGE)
    .sort((a, b) => b.user.length - a.user.length)
    .slice(0, Math.max(0, max - KEEP_EDGE * 2))
  return [...head, ...middle, ...tail].sort((a, b) => a.at - b.at)
}

// ---------- 记忆 ----------

/** 记忆条目里日记用得到的字段 */
export type DiaryMemory = {
  id: string
  text: string
  kind?: string
  date?: string
  status?: string
  sensitive?: boolean
  createdAt: number
  updatedAt: number
}

export const MAX_MEMORY_ITEMS = 50

/**
 * 写这一天的日记时可以摆在面前的记忆：这一天结束之后才记下的不算（补写前几天的日记时，角色还不知道后来的事）；
 * 敏感的条目不进日记（健康、金钱这类事，不该出现在一篇可能被分享出去的文字里）；
 * 太多时留最近更新的。
 */
export const memoryForDay = (items: DiaryMemory[], day: string): DiaryMemory[] => {
  const { end } = dayWindow(day)
  return items
    .filter((item) => item.sensitive !== true && item.createdAt < end)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_MEMORY_ITEMS)
}

// ---------- 外面的世界 ----------

export type WorldResult = { title: string; snippet: string; url: string }

export type WorldNote = {
  /** weather：用户所在城市的天气；interest：和用户的喜好有关的一件事 */
  kind: 'weather' | 'interest'
  query: string
  results: WorldResult[]
}

/** 一篇日记最多查两次：天气一次，和喜好有关的事一次 */
export const MAX_SEARCHES = 2
const MAX_RESULTS = 3
const SNIPPET_CHARS = 160

export const weatherQuery = (place: string, day: string, zh: boolean): string => {
  const [, month, date] = day.split('-').map(Number)
  return zh ? `${place} ${month}月${date}日 天气` : `${place} weather ${day}`
}

/** 句子开头的主语和「喜欢」之类的词去掉，剩下的才是能拿去查的东西 */
const LEAD_ZH =
  /^用户(?:平时|一直|最近|现在|从小|特别|非常|很|最|也|还)*(?:喜欢|爱好是|热爱|爱|迷上了|痴迷于|在追|在看|在玩|在学|常看|常听|常玩|关注|支持|是)(?:看|听|玩|吃|喝|读|追|打|去)?/
const LEAD_EN =
  /^the user (?:really |also |has always )?(?:likes|loves|enjoys|is into|follows|is a fan of|supports)\s+(?:to |watching |playing |listening to |reading )?/i

/**
 * 从记忆里的喜好挑一件，拿它的关键词去查一条近况。每天换着挑（按日期轮转），挑不出像样的关键词就不查。
 * 只是个粗略的办法：查回来的东西用不用，由写日记的角色自己判断。
 */
export const interestQuery = (
  items: Pick<DiaryMemory, 'text' | 'kind'>[],
  day: string,
  zh: boolean
): string | undefined => {
  const subjects = items
    .filter((item) => item.kind === 'preference')
    .map((item) => {
      const rest = item.text.trim().replace(zh ? LEAD_ZH : LEAD_EN, '')
      // 第一个标点之前的部分；「的」字结构留下中心词之前的修饰也无妨
      const subject = rest.split(/[，。；、,.;:：（(！!？?]/)[0].trim()
      return rest !== item.text.trim() ? subject : ''
    })
    .filter((subject) => [...subject].length >= 2 && [...subject].length <= (zh ? 12 : 40))
  if (subjects.length === 0) {
    return undefined
  }
  const [year, month, date] = day.split('-').map(Number)
  const pick = subjects[(year * 372 + month * 31 + date) % subjects.length]
  return zh ? `${pick} 最新消息` : `${pick} latest news`
}

/** 搜索结果整理成材料：每次留前三条，摘要截短 */
export const toWorldNote = (
  kind: WorldNote['kind'],
  query: string,
  results: { title: string; snippet: string; url: string; content?: string | null }[]
): WorldNote => ({
  kind,
  query,
  results: results.slice(0, MAX_RESULTS).map((item) => ({
    title: clip(item.title, 60),
    snippet: clip(item.content || item.snippet, SNIPPET_CHARS),
    url: item.url,
  })),
})

/** 天上的样子：晴、多云、阴、各种雨雪雾霾。「阴历」「大雪节气」「降雨量」都不算 */
const SKY_ZH =
  '(?:晴|多云|阴(?!历)|(?:小|中|大|暴|阵|雷阵|冻)雨(?!量|天数)|雨夹雪|(?:小|中|大|暴|阵)雪(?!节气)|雾|霾|沙尘)'
const SKY_EN =
  '(?:sunny|clear|partly cloudy|mostly cloudy|cloudy|overcast|light rain|heavy rain|rain|showers|drizzle|thunderstorms?|snow|sleet|fog|haze)'
/** 日期后面这么多个字以内出现的天气才算这一天的 */
const SKY_WINDOW = 24

const pad2 = (value: number) => String(value).padStart(2, '0')

/**
 * 从天气搜索的结果里找出这一天的天气，只留一个短语（「阴转小雨」）。
 * 搜回来的多半是天气网站的目录页和历年的月平均气温：原样交给模型，它会照抄城市名、气温和「体感湿冷」，
 * 甚至拿月平均值编出一个天气。所以只认写着这一天的日期、而且日期后面紧跟着天气说法的那一条；
 * 日期前写着别的年份的（「2018年12月06日历史天气」）不算。找不到就不提天气。
 */
export const weatherOf = (
  results: { title: string; snippet: string; url: string; content?: string | null }[],
  day: string,
  zh: boolean
): { text: string; url: string } | undefined => {
  const [year, month, date] = day.split('-').map(Number)
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const dateText = [
    `${month}\\s*月\\s*0?${date}\\s*[日号]`,
    `${year}-${pad2(month)}-${pad2(date)}`,
    `${year}${pad2(month)}${pad2(date)}`,
    ...(zh ? [] : [`\\b${names[month - 1]}[a-z]*\\.?\\s+0?${date}\\b`, `\\b${month}/${date}\\b`]),
  ].join('|')
  const sky = zh ? SKY_ZH : SKY_EN
  const pattern = new RegExp(
    `(${dateText})[^\\n]{0,${SKY_WINDOW}}?(${sky}(?:\\s*(?:转|to|then)\\s*${sky})?)`,
    zh ? '' : 'i'
  )
  for (const item of results) {
    const text = [item.title, item.snippet, item.content ?? ''].join('\n')
    // 提到别的年份的，多是历史天气和往年同期的页面：整条不用。网址也看（实测有一条是 …/weather/2025-12-07/…）
    const years = `${text}\n${item.url}`.match(/(?:19|20)\d{2}(?=\s*年|-\d{2}-|\d{4}\b)/g) ?? []
    if (years.some((value) => Number(value) !== year)) {
      continue
    }
    const match = pattern.exec(text)
    if (match) {
      return { text: match[2].replace(/\s+/g, zh ? '' : ' ').trim(), url: item.url }
    }
  }
  return undefined
}

/** 天气的材料：只有一个短语；这一天的天气找不到时为 null（日记里不提天气） */
export const toWeatherNote = (
  query: string,
  results: { title: string; snippet: string; url: string; content?: string | null }[],
  day: string,
  zh: boolean
): WorldNote | null => {
  const found = weatherOf(results, day, zh)
  return found
    ? { kind: 'weather', query, results: [{ title: '', snippet: found.text, url: found.url }] }
    : null
}

// ---------- 汇总 ----------

/** 角色档案里写日记用得到的部分（见 prompt.ts） */
export type Diarist = Character

export type DiaryMaterial = {
  day: string
  zh: boolean
  diarist: Diarist
  /** 设置里「怎么称呼我」；故事里的角色不用 */
  userName: string
  /** 日子；故事里的角色活在自己的世界里，不带现实的日历 */
  calendar?: CalendarFacts
  /** 那一天的每段对话：摘要（有的话）与几句原话 */
  chats: { sessionId: string; summary: string; lines: ChatLine[] }[]
  memory: { shared: DiaryMemory[]; own: DiaryMemory[] }
  world: WorldNote[]
  /** 最近几篇日记，旧的在前 */
  recent: Pick<DiaryEntry, 'date' | 'title' | 'body'>[]
  /** 上一篇留下的「自己的事」 */
  threads: string[]
  /** 认识的第一天：鲸喜的这一篇叫「遇见你的第一天」 */
  firstDay: boolean
}

export const MAX_RECENT = 5

export type MaterialInput = {
  day: string
  zh: boolean
  diarist: Diarist
  userName: string
  /** 和这个角色第一次聊天的那一天 */
  firstDay?: string
  chats: DiaryMaterial['chats']
  /** 角色看得到的记忆（按记忆模块的规则已经筛过：别的角色名下的不在里面） */
  memory: { shared: DiaryMemory[]; own: DiaryMemory[] }
  world: WorldNote[]
  /** 这个角色在这一天之前写过的日记（顺序不限） */
  entries: DiaryEntry[]
}

/**
 * 把各处取来的东西合成一篇日记的材料。
 * 故事里的角色（「我走进 TA 的世界」）只带它自己的记忆与对话，不带现实的日历、天气和「关于你」。
 */
export const assembleMaterial = (input: MaterialInput): DiaryMaterial => {
  const { day, zh, diarist } = input
  const story = diarist.mode === 'story'
  const shared = story ? [] : memoryForDay(input.memory.shared, day)
  const own = memoryForDay(input.memory.own, day)
  const earlier = input.entries
    .filter((entry) => entry.characterId === diarist.id && entry.date < day)
    .sort((a, b) => (a.date < b.date ? -1 : 1))
  const calendar = calendarFacts(day, {
    items: [...shared, ...own],
    firstDay: input.firstDay,
    zh,
  })
  return {
    day,
    zh,
    diarist,
    userName: story ? '' : input.userName.trim(),
    ...(story ? {} : { calendar }),
    chats: input.chats.filter((chat) => chat.summary.trim() || chat.lines.length > 0),
    memory: { shared, own },
    world: story ? [] : input.world.filter((note) => note.results.length > 0),
    recent: earlier
      .slice(-MAX_RECENT)
      .map((entry) => ({ date: entry.date, title: entry.title, body: entry.body })),
    threads: earlier.at(-1)?.threads ?? [],
    firstDay: calendar.firstDay,
  }
}

/** 这一篇用到了哪些材料：「这里不对」据此列出记忆，方便用户改掉错的那条 */
export const sourcesOf = (material: DiaryMaterial): DiarySources => ({
  memoryIds: [...material.memory.shared, ...material.memory.own].map((item) => item.id),
  sessionIds: material.chats.map((chat) => chat.sessionId),
  urls: [...new Set(material.world.flatMap((note) => note.results.map((result) => result.url)))],
})
