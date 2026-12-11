import type { DesktopBridge, VoiceRequest, VoiceResult } from '../../../desktop/bridge.js'
import { getAbortReason } from '../../utils/abort.js'
import { createId } from '../../utils/id.js'
import { ApiError } from '../api/client.js'
import { classifyApiError } from '../api/errors.js'

/**
 * 合成一句话的音频：经主进程请求鲸喜的声音接口（密钥与参考录音都在主进程），拿回 mp3。
 * 失败时抛出与模型请求相同的 ApiError，界面按同一套分类（api/errors.ts）决定怎么提示。
 *
 * 声音服务很慢（每个字要算 0.6–0.9 秒），所有人一共只能同时合成两句；鲸喜的入口让每把密钥同时只合成
 * 一句、按先来后到排队，队满了就答「正忙」（503 busy，带 Retry-After）。所以一次朗读同一时间只有一段
 * 在路上（见 queue.ts），遇到正忙时整次朗读共用一个退避（Backoff）：按 Retry-After 等，再加一点随机，
 * 许多人同时被拒时不会在同一刻一起重试。
 */

/** 主进程返回的结果转成音频或 ApiError */
export const readVoiceResult = (result: VoiceResult): Uint8Array => {
  if (result.ok) {
    return result.bytes
  }
  const { kind, message, status, retryAfter, code } = result.error
  throw new ApiError(kind, message, status, retryAfter, code)
}

/**
 * 朗读失败的原因，界面据此选文案（见 player.ts）：
 * quota 当日额度用完；capacity 鲸喜服务当天的总用量到顶；key 密钥失效或停用；missing 声音找不到了；
 * clip 声音服务用不了这段录音或文字（voice_failed）；unavailable 暂时不可用（正忙、超时、连不上、
 * 被代理拦下）；failed 其他。
 */
export type VoiceProblem =
  | 'quota'
  | 'capacity'
  | 'key'
  | 'missing'
  | 'clip'
  | 'unavailable'
  | 'failed'

export const voiceProblemOf = (error: unknown): VoiceProblem => {
  if (!(error instanceof ApiError)) {
    return 'failed'
  }
  switch (error.code) {
    case 'voice_missing':
      return 'missing'
    case 'voice_failed':
      return 'clip'
    case 'timeout':
      return 'unavailable'
    default:
  }
  switch (classifyApiError(error)) {
    case 'quotaExceeded':
      return 'quota'
    case 'dailyCapacity':
      return 'capacity'
    case 'unauthorized':
    case 'keyDisabled':
      return 'key'
    case 'serverBusy':
    case 'rateLimited':
    case 'network':
      return 'unavailable'
    default:
      return 'failed'
  }
}

/** 一次朗读共用的退避：strikes 是接连失败的次数，成功一次清零 */
export type Backoff = { strikes: number }

export const createBackoff = (): Backoff => ({ strikes: 0 })

/** 正忙时最多再试几次（整次朗读接连失败的次数） */
const BUSY_RETRIES = 4
const MAX_WAIT = 15_000
/** 服务端建议等这么久（秒）以上就不等了：朗读不该让人干等 */
const MAX_RETRY_AFTER = 30

/** 声音服务暂时排不上（正忙或限流），稍等就好；额度用完、全站到顶不在此列 */
export const isBusy = (error: unknown): boolean =>
  error instanceof ApiError &&
  (error.code === 'busy' ||
    error.code === 'rate_limited' ||
    (error.code === undefined && (error.status === 503 || error.status === 429)))

/** 在 ms 上下浮动 30%：random 可以换掉（测试里固定） */
export const jitter = (ms: number, random: () => number = Math.random): number =>
  Math.round(ms * (0.7 + 0.6 * random()))

/**
 * 这次失败之后要不要再试：返回等待的毫秒数，不再试时返回 null。strikes 是这次朗读里接连失败的次数
 * （含这一次，从 1 开始）。
 * - 正忙与限流：最多再试 4 次。等 Retry-After 与 1、2、4… 秒中较长的那个（最长 15 秒），上下浮动 30%，
 *   但不早于 Retry-After。服务端要等 30 秒以上时不再试。
 * - voice_unavailable、其他 5xx 与网络错误：再试 1 次，约 1.5 秒后。
 * - 超时（本机的 timeout）：不再试。服务端多半还在算这一段，原样重发只会再排一次队、白白多算一遍。
 * - 密钥问题、额度用完、全站到顶、被代理拦下、请求或录音本身有问题：等多久都一样，不再试。
 */
export const retryDelay = (
  error: unknown,
  strikes: number,
  random: () => number = Math.random
): number | null => {
  if (!(error instanceof ApiError)) {
    return null
  }
  const after = error.retryAfter
  if (isBusy(error)) {
    if (strikes > BUSY_RETRIES || (after !== undefined && after > MAX_RETRY_AFTER)) {
      return null
    }
    const floor = (after ?? 0) * 1000
    const base = Math.max(floor, Math.min(MAX_WAIT, 1000 * 2 ** (strikes - 1)))
    return Math.max(floor, jitter(base, random))
  }
  if (error.code !== undefined && error.code !== 'voice_unavailable') {
    return null
  }
  const transient =
    error.code === 'voice_unavailable' || error.kind === 'network' || (error.status ?? 0) >= 500
  if (!transient || strikes > 1 || (after !== undefined && after > MAX_RETRY_AFTER)) {
    return null
  }
  return Math.max((after ?? 0) * 1000, jitter(1500, random))
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(getAbortReason(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })

export type RetryOptions = {
  /** 整次朗读共用的退避；不给时只管这一次 */
  backoff?: Backoff
  /** 失败后决定等一等再试时调用（界面据此显示「排队中」） */
  onWait?: (ms: number, error: unknown) => void
  /** 可以换掉（测试里不必真的等） */
  wait?: (ms: number, signal: AbortSignal) => Promise<void>
  random?: () => number
}

/** 按 retryDelay 的规则重试 run */
export const withRetry = async <T>(
  run: () => Promise<T>,
  signal: AbortSignal,
  { backoff = createBackoff(), onWait, wait = sleep, random }: RetryOptions = {}
): Promise<T> => {
  for (;;) {
    try {
      const result = await run()
      backoff.strikes = 0
      return result
    } catch (error) {
      if (signal.aborted) {
        throw error
      }
      backoff.strikes += 1
      const delay = retryDelay(error, backoff.strikes, random)
      if (delay === null) {
        throw error
      }
      onWait?.(delay, error)
      await wait(delay, signal)
    }
  }
}

/**
 * 向主进程要一句话的音频（含重试）；中止时抛出 signal 的中止原因。
 * voice 是主进程暴露的声音接口（window.desktop.voice）；在浏览器里运行时没有。
 */
export const synthesize = async (
  voice: DesktopBridge['voice'] | undefined,
  request: VoiceRequest,
  signal: AbortSignal,
  options?: RetryOptions
): Promise<Uint8Array> =>
  withRetry(
    async () => {
      if (!voice) {
        throw new ApiError('network', 'The desktop app is required')
      }
      if (signal.aborted) {
        throw getAbortReason(signal)
      }
      const id = createId()
      const onAbort = () => voice.abort(id)
      signal.addEventListener('abort', onAbort, { once: true })
      try {
        const result = await voice.synthesize(id, request)
        if (signal.aborted) {
          throw getAbortReason(signal)
        }
        return readVoiceResult(result)
      } finally {
        signal.removeEventListener('abort', onAbort)
      }
    },
    signal,
    options
  )
