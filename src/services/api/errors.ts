import { ApiError } from './client.js'

/**
 * 接口失败的统一分类。各调用方按自己的场景配文案，这里只归类，不生成文案。
 */
export type ApiErrorCondition =
  /** 密钥不对：没有这把密钥，或已被重置 */
  | 'unauthorized'
  /** 密钥已停用（被重置或封禁），需要到官网处理 */
  | 'keyDisabled'
  /** 当日额度用完，到重置时间自动恢复 */
  | 'quotaExceeded'
  | 'insufficientBalance'
  | 'tooLarge'
  /** 模型服务的内容审核拦下了提问或回答（鲸喜接口的 content_filtered；直接接入的服务可能回 data_inspection_failed） */
  | 'contentFiltered'
  /** 鲸喜服务当天的总用量到了上限（与个人额度无关），北京时间 0 点恢复 */
  | 'dailyCapacity'
  | 'rateLimited'
  | 'serverBusy'
  | 'network'
  | 'other'

/**
 * 按 HTTP 状态码与服务端的错误代码归类。
 * 鲸喜接口用 JSON 错误体 {"error":{"code","message"}} 说明原因，代码比状态码更准：
 * unauthorized（401，没有这把密钥）、key_disabled（403，已重置或封禁）、quota_exceeded（429，当日额度）、
 * rate_limited（429，稍等即可）、busy / model_unavailable / voice_unavailable（502 / 503）、
 * content_filtered（400，内容审核）、daily_capacity（503，全站当日用量到顶，不必重试）。
 * edge_blocked 是本机加的：鲸喜接口答 401 / 403 却没有 JSON 错误代码，说明请求没到达鲸喜的入口
 * （例如被 Cloudflare 或代理拦下），不是密钥的问题，按连不上处理。
 * 其他服务没有这些代码：401 与 403 都按密钥问题处理，其余按状态码。
 */
export const classifyStatus = (status: number | undefined, code?: string): ApiErrorCondition => {
  switch (code) {
    case 'unauthorized':
      return 'unauthorized'
    case 'key_disabled':
      return 'keyDisabled'
    case 'quota_exceeded':
      return 'quotaExceeded'
    case 'rate_limited':
      return 'rateLimited'
    case 'content_filtered':
    case 'data_inspection_failed':
      return 'contentFiltered'
    case 'daily_capacity':
      return 'dailyCapacity'
    case 'edge_blocked':
      return 'network'
    case 'busy':
    case 'model_unavailable':
    case 'voice_unavailable':
      return 'serverBusy'
    default:
  }
  if (status === 401 || status === 403) {
    return 'unauthorized'
  }
  if (status === 402) {
    return 'insufficientBalance'
  }
  if (status === 413) {
    return 'tooLarge'
  }
  if (status === 429) {
    return 'rateLimited'
  }
  if ((status ?? 0) >= 500) {
    return 'serverBusy'
  }
  return 'other'
}

/** 报错里的错误代码：{error:{code:"quota_exceeded"}}；只取字符串形式的代码，数字状态码不算 */
export const readErrorCode = (text: string): string | undefined => {
  try {
    const body: unknown = JSON.parse(text)
    const error = (body as { error?: unknown } | null)?.error
    const code = (error as { code?: unknown } | null | undefined)?.code
    return typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/i.test(code) ? code : undefined
  } catch {
    return undefined
  }
}

export const classifyApiError = (error: unknown): ApiErrorCondition => {
  if (!(error instanceof ApiError)) {
    return 'other'
  }
  if (error.status === undefined && error.code === undefined) {
    return error.kind === 'network' ? 'network' : 'other'
  }
  return classifyStatus(error.status, error.code)
}

/**
 * 服务暂时排不上（每人并发已满或服务满载）：稍等即可重试，尚未产生任何内容。
 * 当日额度用完也是 429、全站当日用量到顶也是 503，等多久都不会好，不在此列。
 */
export const isOverloaded = (error: unknown): boolean =>
  error instanceof ApiError &&
  (error.status === 429 || error.status === 503) &&
  error.code !== 'quota_exceeded' &&
  error.code !== 'daily_capacity'

/** 内容审核拦下的请求：原样重发只会再被拦一次，不自动重试（换个说法或重新生成由用户决定） */
export const isContentFiltered = (error: unknown): boolean =>
  error instanceof ApiError &&
  (error.code === 'content_filtered' || error.code === 'data_inspection_failed')

/** 服务端因对话超出模型上下文长度而拒绝请求；各网关措辞不一，按常见说法识别。 */
const CONTEXT_OVERFLOW_PATTERN =
  /context[ _-]?(length|window|size|limit)|maximum context|context_length_exceeded|(prompt|input|request|messages?) (is|are) too long|too many (input )?tokens|exceeds? the (maximum|max|model'?s?) .{0,40}(tokens?|length)|reduce the length/i

export const isContextOverflow = (error: unknown): boolean =>
  error instanceof ApiError &&
  (error.status === 400 || error.status === 413 || error.kind === 'stream') &&
  CONTEXT_OVERFLOW_PATTERN.test(error.message)
