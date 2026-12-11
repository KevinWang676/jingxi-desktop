import type { ApiErrorCondition } from '../api/errors.js'

/**
 * 什么时候提炼一段对话的记忆。不再每条回答之后都提炼：等对话停下来，把攒下的几轮一起交给模型，
 * 后台请求少了一个数量级，模型也能看着一整段对话来判断，而不是只看一问一答。
 *
 * 触发的时机：
 * - asked：用户明确要求记住或忘记——这条回答一结束就提炼，「记忆已更新」马上出现；
 * - rounds：攒够了十轮；
 * - idle：对话安静了三分钟；
 * - leave：用户离开了这段对话（换了对话或角色）；
 * - retry：上一次失败了，等到约定的时间再试（见下面的 afterFailure）。
 *
 * 这里只管计时与失败之后怎么办，不依赖浏览器或应用状态；时钟与定时器由外面传入，便于测试。
 */

/** 对话安静这么久之后提炼 */
export const IDLE_MS = 3 * 60_000
/** 攒够这么多轮就不再等 */
export const ROUNDS_LIMIT = 10

export type ExtractionReason = 'asked' | 'rounds' | 'idle' | 'leave' | 'retry'

// ---------- 失败之后 ----------

/** 后台请求失败的几种情况，决定接下来怎么办 */
export type FailureKind =
  /** 内容审核拦下、请求太大：同样的内容重来还是一样 */
  | 'rejected'
  /** 输出不可用，或说不清的错误：也许下次就好，但不值得一直试 */
  | 'flaky'
  /** 连不上、服务忙、太频繁：过一会儿再试 */
  | 'busy'
  /** 当日额度用完、全站当天用量到顶、余额不足：到第二天、或哪一次回答顺利完成后再试 */
  | 'quota'
  /** 密钥无效或停用：等哪一次回答顺利完成（换了密钥）再试 */
  | 'key'

/** unreadable：模型的输出读不出来（重试过一次仍然如此） */
export const failureKind = (condition: ApiErrorCondition | 'unreadable'): FailureKind => {
  switch (condition) {
    case 'contentFiltered':
    case 'tooLarge':
      return 'rejected'
    case 'rateLimited':
    case 'serverBusy':
    case 'network':
      return 'busy'
    case 'quotaExceeded':
    case 'dailyCapacity':
    case 'insufficientBalance':
      return 'quota'
    case 'unauthorized':
    case 'keyDisabled':
      return 'key'
    default:
      return 'flaky'
  }
}

/** 一段对话待提炼的状态；没失败过时是空的 */
export type MemoryJob = {
  /** 连续失败的次数 */
  failures?: number
  /** 在这之前不再试 */
  retryAt?: number
  /** 额度或密钥的问题：哪一次回答顺利完成（问题已经解决）就可以再试，不必等到 retryAt */
  held?: boolean
}

/** 输出不可用、说不清的错误连续这么多次，就跳过这几轮，不再为它们花钱 */
export const MAX_FLAKY = 3
const RETRY_BASE = 60_000
const RETRY_MAX = 60 * 60_000
const DAY = 86_400_000

/** 下一个北京时间 0 点：鲸喜服务的当日额度与全站用量都在这时重置 */
export const nextQuotaReset = (now: number): number => {
  const offset = 8 * 3_600_000
  return Math.floor((now + offset) / DAY) * DAY + DAY - offset
}

const backoff = (failures: number) => Math.min(RETRY_MAX, RETRY_BASE * 2 ** (failures - 1))

export type FailureAction = { skip: true } | { skip: false; job: MemoryJob }

/**
 * 提炼失败之后怎么办。skip：跳过这几轮（推进到它们之后，接着提炼后面的）；否则按返回的状态等着再试：
 * - 被内容审核拦下：同样的几轮重发还会被拦，立刻跳过——否则它们会一直堵在待办里，每条新回答都再撞一次；
 * - 输出读不出来：隔 1、2 分钟再试，连续三次就跳过；
 * - 连不上、服务忙：1、2、4……分钟后再试，最长一小时，不跳过（服务端建议的等待时间更长时按它的）；
 * - 额度用完：等到北京时间 0 点，或哪一次回答顺利完成；密钥的问题：只等回答顺利完成。到点重试没有意义。
 */
export const afterFailure = (
  job: MemoryJob,
  kind: FailureKind,
  now: number,
  retryAfter = 0
): FailureAction => {
  const failures = (job.failures ?? 0) + 1
  switch (kind) {
    case 'rejected':
      return { skip: true }
    case 'flaky':
      return failures >= MAX_FLAKY
        ? { skip: true }
        : { skip: false, job: { failures, retryAt: now + backoff(failures) } }
    case 'busy':
      return {
        skip: false,
        job: { failures, retryAt: now + Math.max(backoff(failures), retryAfter) },
      }
    case 'quota':
      return { skip: false, job: { failures, retryAt: nextQuotaReset(now), held: true } }
    case 'key':
      return { skip: false, job: { failures, held: true } }
  }
}

/** 最早什么时候可以再试：0 表示现在就行，Infinity 表示要等一次顺利的回答 */
export const notBefore = (job: MemoryJob | undefined): number =>
  job?.retryAt ?? (job?.held ? Number.POSITIVE_INFINITY : 0)

/** 读取保存的状态；结构不对的字段丢弃 */
export const readJob = (value: unknown): MemoryJob => {
  const raw = value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const { failures, retryAt } = raw
  return {
    ...(typeof failures === 'number' && Number.isInteger(failures) && failures > 0
      ? { failures }
      : {}),
    ...(typeof retryAt === 'number' && Number.isFinite(retryAt) ? { retryAt } : {}),
    ...(raw.held === true ? { held: true } : {}),
  }
}

// ---------- 计时 ----------

type Timer = ReturnType<typeof setTimeout>

/** setTimeout 能等的最长时间（约 24.8 天）；更久的到点后再排一次 */
const MAX_DELAY = 2 ** 31 - 1

export type ExtractionSchedulerOptions = {
  run: (sessionId: string, reason: ExtractionReason) => void
  idleMs?: number
  roundsLimit?: number
  now?: () => number
  setTimer?: (run: () => void, ms: number) => Timer
  clearTimer?: (timer: Timer) => void
}

export const createExtractionScheduler = ({
  run,
  idleMs = IDLE_MS,
  roundsLimit = ROUNDS_LIMIT,
  now = Date.now,
  setTimer = (callback, ms) => setTimeout(callback, ms),
  clearTimer = (timer) => clearTimeout(timer),
}: ExtractionSchedulerOptions) => {
  /** 等着的对话：等它安静下来，或等到失败后约定的时间（retryAt） */
  const timers = new Map<string, { timer: Timer; retryAt?: number }>()

  const cancel = (sessionId: string) => {
    const entry = timers.get(sessionId)
    if (entry !== undefined) {
      clearTimer(entry.timer)
      timers.delete(sessionId)
    }
  }

  const wait = (sessionId: string) => {
    cancel(sessionId)
    timers.set(sessionId, {
      timer: setTimer(() => {
        timers.delete(sessionId)
        run(sessionId, 'idle')
      }, idleMs),
    })
  }

  /** 等到 retryAt 再试；在这之前新的回答、离开对话都不提前它 */
  const later = (sessionId: string, retryAt: number) => {
    cancel(sessionId)
    timers.set(sessionId, {
      retryAt,
      timer: setTimer(
        () => {
          timers.delete(sessionId)
          if (now() >= retryAt) {
            run(sessionId, 'retry')
          } else {
            later(sessionId, retryAt)
          }
        },
        Math.min(MAX_DELAY, Math.max(0, retryAt - now()))
      ),
    })
  }

  const retrying = (sessionId: string) => timers.get(sessionId)?.retryAt !== undefined

  return {
    /**
     * 一轮回答结束。asked：用户这一轮明确提出了记忆要求；rounds：这段对话还没提炼的轮数（含这一轮）；
     * notBefore：上次失败后约定的最早重试时间（见 notBefore）——没到点时只等着，不管攒了多少轮，
     * 否则失败之后每一条新回答都会立刻再发一次请求。Infinity 表示等一次顺利的回答，由调用方另行安排。
     */
    note: (sessionId: string, info: { asked: boolean; rounds: number; notBefore?: number }) => {
      const at = info.notBefore ?? 0
      if (at > now()) {
        if (Number.isFinite(at)) {
          later(sessionId, at)
        } else {
          cancel(sessionId)
        }
      } else if (info.asked || info.rounds >= roundsLimit) {
        cancel(sessionId)
        run(sessionId, info.asked ? 'asked' : 'rounds')
      } else if (!retrying(sessionId)) {
        wait(sessionId)
      }
    },
    /** 等到 retryAt 再试（失败之后、启动时补做还没到点的） */
    later,
    /** 用户又发了一条消息：对话还没停，重新计时（等着重试的不受影响） */
    touch: (sessionId: string) => {
      if (timers.has(sessionId) && !retrying(sessionId)) {
        wait(sessionId)
      }
    },
    /** 用户离开了这段对话：有等着安静下来的就现在提炼（等着重试的照旧等） */
    leave: (sessionId: string) => {
      if (timers.has(sessionId) && !retrying(sessionId)) {
        cancel(sessionId)
        run(sessionId, 'leave')
      }
    },
    cancel,
    /** 停止全部计时（关闭窗口时）：没提炼的留在待办里，下次启动继续 */
    clear: () => [...timers.keys()].forEach(cancel),
    waiting: () => [...timers.keys()],
  }
}
