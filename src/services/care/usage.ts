/**
 * 「已经聊了两个小时了」的计时，只做纯计算。
 *
 * 连续使用按发出的消息来算：两条消息相隔不到 10 分钟，这段时间算在连续使用里；
 * 相隔 10 到 15 分钟算是歇了一小会儿——不计入，但也不清零；停了 15 分钟以上就重新算起。
 * 累计满两个小时提醒一次，然后从零开始累计下一段：同一个两小时里不会提醒第二次。
 */

/** 连续使用多久后提醒休息 */
export const BREAK_AFTER = 2 * 60 * 60_000
/** 两条消息相隔不到这么久，中间的时间算作在用 */
export const CONTINUOUS_GAP = 10 * 60_000
/** 停了这么久，之前的累计清零 */
export const RESET_GAP = 15 * 60_000

export type UsageState = {
  /** 这一段里已经累计的使用时间（毫秒） */
  active: number
  /** 上一条消息发出的时间 */
  lastAt?: number
}

export const INITIAL_USAGE: UsageState = { active: 0 }

/**
 * 用户又发了一条消息。返回新的状态，以及这一刻是否该提醒休息。
 * 时钟被往回拨（now 比上一条还早）时当作重新开始。
 */
export const noteActivity = (
  state: UsageState,
  now: number,
  breakAfter = BREAK_AFTER
): { state: UsageState; remind: boolean } => {
  const gap = state.lastAt === undefined ? Number.POSITIVE_INFINITY : now - state.lastAt
  if (gap < 0 || gap >= RESET_GAP) {
    return { state: { active: 0, lastAt: now }, remind: false }
  }
  const active = state.active + (gap < CONTINUOUS_GAP ? gap : 0)
  if (active >= breakAfter) {
    // 提醒过了：下一个两小时从这里重新累计
    return { state: { active: 0, lastAt: now }, remind: true }
  }
  return { state: { active, lastAt: now }, remind: false }
}

/** 读取保存的状态；结构不对的当作没有 */
export const readUsage = (value: unknown): UsageState => {
  if (typeof value !== 'object' || value === null) {
    return INITIAL_USAGE
  }
  const { active, lastAt } = value as Record<string, unknown>
  return typeof active === 'number' && active >= 0 && Number.isFinite(active)
    ? { active, ...(typeof lastAt === 'number' ? { lastAt } : {}) }
    : INITIAL_USAGE
}
