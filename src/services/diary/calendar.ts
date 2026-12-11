import { addDays, daysBetween, isDay } from '../daily/days.js'
import { festivalsOf, lunarLabel, lunarOf, lunarYearName, solarTermOf } from './lunar.js'

/**
 * 日记里的「日子」：这一天是星期几、农历几月几、什么节气和节日，是不是记忆里某个要紧的日子，
 * 认识用户第几天。全部在本机算出，不发任何请求。
 */

const ZH_DIGITS = '〇一二三四五六七八九'
const ZH_WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']
const EN_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const EN_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

const partsOf = (day: string) => {
  const [year, month, date] = day.split('-').map(Number)
  return { year, month, date }
}

/** 1–99 的中文数字：五、十、十五、二十、三十一 */
export const zhNumber = (value: number): string => {
  const tens = Math.floor(value / 10)
  const ones = value % 10
  return `${tens > 1 ? ZH_DIGITS[tens] : ''}${tens > 0 ? '十' : ''}${ones > 0 || tens === 0 ? ZH_DIGITS[ones] : ''}`
}

/** 年份逐位读：2026 → 二〇二六 */
export const zhYear = (year: number): string =>
  [...String(year)].map((digit) => ZH_DIGITS[Number(digit)]).join('')

/** 「二〇二六年十二月五日」；日期不合法时原样返回 */
export const zhDate = (day: string): string => {
  if (!isDay(day)) {
    return day
  }
  const { year, month, date } = partsOf(day)
  return `${zhYear(year)}年${zhNumber(month)}月${zhNumber(date)}日`
}

/** 「二〇二六年十二月」：月历的标题 */
export const zhMonth = (year: number, month: number): string =>
  `${zhYear(year)}年${zhNumber(month)}月`

/** 这一天是星期几（0 为星期日）；按日历上的日期算，与时区无关 */
export const weekdayIndex = (day: string): number => {
  const { year, month, date } = partsOf(day)
  return new Date(Date.UTC(year, month - 1, date)).getUTCDay()
}

export const weekdayName = (day: string, zh = true): string =>
  (zh ? ZH_WEEKDAYS : EN_WEEKDAYS)[weekdayIndex(day)]

/** 页面上显示的日期：中文用汉字数字，英文用「December 5, 2026」 */
export const displayDate = (day: string, zh = true): string => {
  if (!isDay(day)) {
    return day
  }
  if (zh) {
    return zhDate(day)
  }
  const { year, month, date } = partsOf(day)
  return `${EN_MONTHS[month - 1]} ${date}, ${year}`
}

export const displayMonth = (year: number, month: number, zh = true): string =>
  zh ? zhMonth(year, month) : `${EN_MONTHS[month - 1]} ${year}`

/** 农历的小字：「丙午马年 十月廿七」；超出年表范围时为空串 */
export const lunarLine = (day: string, zh = true): string => {
  const lunar = lunarOf(day)
  if (!lunar) {
    return ''
  }
  return zh
    ? `${lunarYearName(lunar.year)} ${lunarLabel(lunar)}`
    : `Lunar ${lunar.leap ? 'leap ' : ''}${lunar.month}/${lunar.day}`
}

/**
 * 一篇日记页眉上日期下面的那一行：星期与天气，然后是小字的农历、节气与节日。日记页与分享卡片共用。
 * 节气跟着农历走，不挨着天气：「晴 · 大雪」读起来像两种天气。
 * 故事里的角色活在自己的世界里：只写星期和它那里的天气，不印现实里的节气、节日和农历
 * （甄嬛的日记上不该出现「丙午马年」和「冬至」）。
 */
export const entryMeta = (
  entry: { date: string; weather?: string },
  options: { zh: boolean; story: boolean }
): { meta: string[]; lunar: string } => {
  const { zh, story } = options
  return {
    meta: [weekdayName(entry.date, zh), entry.weather ?? ''].filter(Boolean),
    lunar: story
      ? ''
      : [lunarLine(entry.date, zh), ...occasionsOf(entry.date, zh)].filter(Boolean).join(' · '),
  }
}

/** 节气与节日合成一行；冬至、清明既是节气也是节日，只写一次 */
export const occasionsOf = (day: string, zh = true): string[] => {
  const term = solarTermOf(day, zh)
  const festivals = festivalsOf(day, zh)
  return [...(term && !festivals.some((name) => name.startsWith(term)) ? [term] : []), ...festivals]
}

// ---------- 记忆里的日子 ----------

/** 记忆里和日子有关的条目；只用到这几个字段，便于测试 */
export type DatedMemory = { id: string; text: string; date?: string; kind?: string }

export type Anniversary = {
  itemId: string
  text: string
  /** today：就是今天；yearly：每年的这一天（生日、纪念日）；soon：还有几天；past：刚过去几天 */
  when: 'today' | 'yearly' | 'soon' | 'past'
  /** soon / past 时离这一天几天 */
  days?: number
}

/** 每年都过的日子：生日、纪念日、周年 */
const YEARLY = /生日|纪念日|周年|birthday|anniversary/i
/** 句子里写明的月日：「3 月 12 日」「3月12号」 */
const MONTH_DAY_ZH = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g
const MONTH_DAY_EN = new RegExp(`\\b(${EN_MONTHS.join('|')})\\s+(\\d{1,2})\\b`, 'gi')

const monthDaysIn = (text: string): { month: number; date: number }[] => [
  ...[...text.matchAll(MONTH_DAY_ZH)].map((match) => ({
    month: Number(match[1]),
    date: Number(match[2]),
  })),
  ...[...text.matchAll(MONTH_DAY_EN)].map((match) => ({
    month: EN_MONTHS.findIndex((name) => name.toLowerCase() === match[1].toLowerCase()) + 1,
    date: Number(match[2]),
  })),
]

/** 快到的事提前几天开始惦记，过去的事几天之内还可以想起 */
const SOON_DAYS = 7
const PAST_DAYS = 3

/**
 * 这一天和记忆里的哪些日子有关：
 * - 条目的日期就是这一天（考试、面试、出发的日子）；
 * - 生日、纪念日这类每年都过的日子，月日对上（来自条目的日期，或句子里写明的「3 月 12 日」）；
 * - 一周之内要到的计划、刚过去三天的事——没有聊天的日子，角色可以惦记它们。
 * 只做匹配，不改写句子：怎么写由角色决定。
 */
export const anniversariesOf = (items: DatedMemory[], day: string): Anniversary[] => {
  if (!isDay(day)) {
    return []
  }
  const today = partsOf(day)
  const found: Anniversary[] = []
  for (const item of items) {
    const date = isDay(item.date) ? item.date : undefined
    if (date === day) {
      found.push({ itemId: item.id, text: item.text, when: 'today' })
      continue
    }
    if (YEARLY.test(item.text)) {
      const dates = [
        ...(date ? [{ month: partsOf(date).month, date: partsOf(date).date }] : []),
        ...monthDaysIn(item.text),
      ]
      if (dates.some((entry) => entry.month === today.month && entry.date === today.date)) {
        found.push({ itemId: item.id, text: item.text, when: 'yearly' })
        continue
      }
    }
    if (date) {
      const gap = daysBetween(day, date)
      if (gap > 0 && gap <= SOON_DAYS) {
        found.push({ itemId: item.id, text: item.text, when: 'soon', days: gap })
      } else if (gap < 0 && gap >= -PAST_DAYS) {
        found.push({ itemId: item.id, text: item.text, when: 'past', days: -gap })
      }
    }
  }
  const order = { today: 0, yearly: 1, soon: 2, past: 3 }
  return found.sort((a, b) => order[a.when] - order[b.when] || (a.days ?? 0) - (b.days ?? 0))
}

// ---------- 认识第几天 ----------

/** 值得记一笔的天数；之后每满一年也算 */
const MILESTONES = [1, 7, 30, 100, 200, 365, 500, 730, 1000]

/** 这一天是认识的第几天（第一次聊天那天是第 1 天）；还没聊过、或这一天在第一次聊天之前时为 undefined */
export const dayCount = (firstDay: string | undefined, day: string): number | undefined => {
  if (!firstDay || !isDay(firstDay) || !isDay(day)) {
    return undefined
  }
  const count = daysBetween(firstDay, day) + 1
  return count >= 1 ? count : undefined
}

/** 第 1、7、30、100、365 天……以及之后的每一个周年 */
export const isMilestone = (count: number | undefined): boolean =>
  count !== undefined && (MILESTONES.includes(count) || (count > 1000 && count % 365 === 0))

// ---------- 汇总 ----------

export type CalendarFacts = {
  day: string
  /** 「2026 年 12 月 5 日，星期六」 */
  dateLine: string
  /** 农历的月日；超出年表范围时为空串 */
  lunar: string
  /** 节气与节日 */
  occasions: string[]
  anniversaries: Anniversary[]
  /** 认识第几天，只在整数的日子给出 */
  milestone?: number
  /** 是不是认识的第一天 */
  firstDay: boolean
  /** 第二天有没有节日或节气：可以期待一下 */
  tomorrow: string[]
}

export const calendarFacts = (
  day: string,
  options: { items?: DatedMemory[]; firstDay?: string; zh?: boolean } = {}
): CalendarFacts => {
  const zh = options.zh !== false
  const { year, month, date } = partsOf(day)
  const count = dayCount(options.firstDay, day)
  const lunar = lunarOf(day)
  return {
    day,
    dateLine: zh
      ? `${year} 年 ${month} 月 ${date} 日，${weekdayName(day, true)}`
      : `${weekdayName(day, false)}, ${EN_MONTHS[month - 1]} ${date}, ${year}`,
    lunar: lunar
      ? zh
        ? `农历${lunarLabel(lunar)}`
        : `lunar ${lunar.leap ? 'leap ' : ''}month ${lunar.month}, day ${lunar.day}`
      : '',
    occasions: occasionsOf(day, zh),
    anniversaries: anniversariesOf(options.items ?? [], day),
    ...(isMilestone(count) && count !== 1 ? { milestone: count } : {}),
    firstDay: count === 1,
    tomorrow: occasionsOf(addDays(day, 1), zh),
  }
}

// ---------- 月历 ----------

const pad = (value: number) => String(value).padStart(2, '0')

/** 往后（负数往前）翻几个月：'2026-12' + 1 → '2027-01' */
export const shiftMonth = (month: string, delta: number): string => {
  const [year, index] = month.split('-').map(Number)
  const total = year * 12 + (index - 1) + delta
  return `${Math.floor(total / 12)}-${pad((total % 12) + 1)}`
}

/**
 * 月历的格子：一周从周一开始，每行七格；这个月之前、之后的空格为 null。
 * month 为 'YYYY-MM'。
 */
export const monthGrid = (month: string): (string | null)[] => {
  const [year, index] = month.split('-').map(Number)
  const days = new Date(Date.UTC(year, index, 0)).getUTCDate()
  // 这个月 1 号前面空几格（周一为 0）
  const lead = (new Date(Date.UTC(year, index - 1, 1)).getUTCDay() + 6) % 7
  const cells: (string | null)[] = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: days }, (_, day) => `${month}-${pad(day + 1)}`),
  ]
  while (cells.length % 7 !== 0) {
    cells.push(null)
  }
  return cells
}
