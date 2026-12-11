/**
 * 消息之间的时间分隔线：两条消息相隔超过一小时，就在后一条上方标出它的时间（如「昨天 23:40」），
 * 让人一眼看出对话在哪里停过。只做纯计算。
 */

/** 相隔超过这么久才标出时间 */
export const TIME_DIVIDER_GAP = 60 * 60 * 1000

/** previous 是上一条消息的时间；对话的第一条消息上方不标 */
export const needsTimeDivider = (previous: number | undefined, current: number): boolean =>
  previous !== undefined &&
  Number.isFinite(previous) &&
  Number.isFinite(current) &&
  current - previous > TIME_DIVIDER_GAP

const pad = (value: number) => String(value).padStart(2, '0')

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * 分隔线上的时间：今天只写钟点，昨天写「昨天 23:40」，今年之内写月日，更早的带上年份。
 * 「今天」「昨天」按日历日算，不按相隔的小时数。
 */
export const formatDividerTime = (time: number, now: number, zh: boolean): string => {
  const date = new Date(time)
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const days = Math.round(
    (new Date(now).setHours(0, 0, 0, 0) - new Date(time).setHours(0, 0, 0, 0)) / 86_400_000
  )
  if (days <= 0) {
    return clock
  }
  if (days === 1) {
    return zh ? `昨天 ${clock}` : `Yesterday ${clock}`
  }
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  if (zh) {
    return `${sameYear ? '' : `${date.getFullYear()}年`}${date.getMonth() + 1}月${date.getDate()}日 ${clock}`
  }
  return `${MONTHS[date.getMonth()]} ${date.getDate()}${sameYear ? '' : `, ${date.getFullYear()}`}, ${clock}`
}
