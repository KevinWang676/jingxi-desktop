/**
 * 「一天」的边界与日期计算，只做纯计算。
 * 鲸喜的一天在本地时间凌晨 4 点结束：凌晨 1 点的聊天还算前一天，每天的整理与日记在 4 点之后进行。
 * 日期一律写成本地日历上的 'YYYY-MM-DD'，可以直接按字符串比较先后。
 */

/** 一天在本地时间几点结束 */
export const DAY_BOUNDARY_HOUR = 4

const pad = (value: number) => String(value).padStart(2, '0')

const format = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

/** 取这一天的正午：夏令时切换都发生在凌晨，用正午做加减不会算错日期 */
const parse = (day: string): Date | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!match) {
    return null
  }
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const value = new Date(year, month - 1, date, 12)
  // 2 月 30 日之类不存在的日期会被自动进位：不接受
  return value.getMonth() === month - 1 && value.getDate() === date ? value : null
}

export const isDay = (value: unknown): value is string =>
  typeof value === 'string' && parse(value) !== null

/** 日历上的日期（不看 4 点的边界），用于把「明天」换算成具体日期等场合 */
export const calendarDay = (time: number): string => format(new Date(time))

/** 这个时刻属于哪一天：凌晨 4 点之前算前一天 */
export const dayOf = (time: number): string => {
  const date = new Date(time)
  return format(
    new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate() - (date.getHours() < DAY_BOUNDARY_HOUR ? 1 : 0),
      12
    )
  )
}

/** 往后（负数往前）数几天 */
export const addDays = (day: string, count: number): string => {
  const date = parse(day)
  if (!date) {
    return day
  }
  return format(new Date(date.getFullYear(), date.getMonth(), date.getDate() + count, 12))
}

/** 从 from 到 to 隔了几天（to 在后为正） */
export const daysBetween = (from: string, to: string): number => {
  const [a, b] = [parse(from), parse(to)]
  // 两个正午之间可能差一个小时的夏令时：四舍五入到整天
  return a && b ? Math.round((b.getTime() - a.getTime()) / 86_400_000) : 0
}

/** 这一天结束的时刻：第二天的本地 4 点 */
export const dayEnd = (day: string): number => {
  const date = parse(day)
  if (!date) {
    return Number.NaN
  }
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + 1,
    DAY_BOUNDARY_HOUR
  ).getTime()
}

/** 下一个 4 点：应用开着时，每日任务在这个时刻触发 */
export const nextBoundary = (now: number): number => dayEnd(dayOf(now))

/** 最近一个已经结束的一天：每日任务为它而做 */
export const lastEndedDay = (now: number): string => addDays(dayOf(now), -1)

/**
 * 还没做的日子（从早到晚）。lastDone 是这项任务上次完成的那一天；最多补 max 天，更早的空着。
 * 系统时间被往回拨（lastDone 在未来）时什么都不做。
 */
export const dueDays = (lastDone: string | undefined, now: number, max = 1): string[] => {
  const last = lastEndedDay(now)
  const days: string[] = []
  for (let back = Math.max(1, max) - 1; back >= 0; back--) {
    const day = addDays(last, -back)
    if (lastDone === undefined || day > lastDone) {
      days.push(day)
    }
  }
  return days
}
