import type { NetRequest } from '../../../desktop/bridge.js'
import { getAbortReason } from '../../utils/abort.js'
import { createId } from '../../utils/id.js'
import { desktop } from '../desktop.js'
import { ApiError } from './client.js'

/**
 * 经主进程访问自定义模型服务，返回标准的 Response：响应体随主进程推送的分块流式到达。
 * 请求没有到达服务端时抛出 network 错误；中止时抛出 signal 的中止原因。
 */
export const providerFetch = async (spec: NetRequest, signal?: AbortSignal): Promise<Response> => {
  if (!desktop) {
    throw new ApiError('network', 'The desktop app is required')
  }
  if (signal?.aborted) {
    throw getAbortReason(signal)
  }
  const { net } = desktop
  const id = createId()
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined
  let settled = false
  const body = new ReadableStream<Uint8Array>({
    start(value) {
      controller = value
    },
    cancel() {
      settled = true
      net.abort(id)
    },
  })
  const onAbort = () => {
    net.abort(id)
    if (!settled) {
      settled = true
      controller?.error(signal ? getAbortReason(signal) : new Error('Aborted'))
    }
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  const cleanup = () => signal?.removeEventListener('abort', onAbort)
  let head: Awaited<ReturnType<typeof net.request>>
  try {
    head = await net.request(
      id,
      spec,
      (chunk) => {
        if (!settled) {
          controller?.enqueue(chunk)
        }
      },
      (error) => {
        cleanup()
        if (!settled) {
          settled = true
          if (error) {
            controller?.error(new ApiError('interrupted', error))
          } else {
            controller?.close()
          }
        }
      }
    )
  } catch (error) {
    cleanup()
    throw new ApiError('network', error instanceof Error ? error.message : String(error))
  }
  if (signal?.aborted) {
    throw getAbortReason(signal)
  }
  if (head.error !== undefined) {
    cleanup()
    throw new ApiError('network', head.error)
  }
  return new Response(head.status === 204 || head.status === 304 ? null : body, {
    status: head.status,
    statusText: head.statusText,
    headers: {
      ...(head.contentType ? { 'Content-Type': head.contentType } : {}),
      ...(head.retryAfter ? { 'Retry-After': String(head.retryAfter) } : {}),
    },
  })
}
