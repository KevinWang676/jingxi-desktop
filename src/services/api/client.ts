import { translate, type TranslationMessage } from '../../i18n/index.js'

export type ApiErrorKind =
  /** 非 2xx 响应 */
  | 'http'
  /** 流中返回的错误帧，随后连接关闭 */
  | 'stream'
  /** 请求没有到达服务端（断网、地址错误、服务未启动等） */
  | 'network'
  /** 流在正常结束之前中断 */
  | 'interrupted'
  /** 响应不符合协议（如既不是 SSE 也不是 JSON） */
  | 'protocol'

export class ApiError extends Error {
  readonly kind: ApiErrorKind
  readonly status?: number
  /** 429 / 503 时服务端建议的等待秒数 */
  readonly retryAfter?: number
  /** 响应体里的错误代码（{"error":{"code":"…"}}），如鲸喜接口的 quota_exceeded；没有时为 undefined */
  readonly code?: string
  readonly localMessage?: TranslationMessage

  constructor(
    kind: ApiErrorKind,
    message: string | TranslationMessage,
    status?: number,
    retryAfter?: number,
    code?: string
  ) {
    super(typeof message === 'string' ? message : translate(message.key, message.params))
    this.name = 'ApiError'
    this.kind = kind
    this.status = status
    this.retryAfter = retryAfter
    this.code = code
    this.localMessage = typeof message === 'string' ? undefined : message
  }
}
