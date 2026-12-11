import type { NetTarget } from '../../../desktop/bridge.js'
import { BUILTIN_ID } from '../../../desktop/builtin.js'
import { ApiError } from './client.js'
import { readErrorCode } from './errors.js'
import { readServerSentEvents } from './sse.js'
import { ThinkSplitter } from './thinkSplitter.js'
import { providerFetch } from './transport.js'
import type { MessageUsage } from './types.js'

/**
 * OpenAI 兼容的 Chat Completions 接口，只用各家实现都支持的标准字段：
 * model、messages、stream、tools。鲸喜自己的服务、Ollama、vLLM、LM Studio、OpenRouter、
 * DeepSeek、OpenAI 的 /chat/completions 都按这个格式工作。
 */

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export type ChatToolCall = {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ChatContentPart[] }
  | {
      role: 'assistant'
      content: string | null
      tool_calls?: ChatToolCall[]
      /** 部分服务要求在同一轮工具调用中原样带回思考内容 */
      reasoning_content?: string
    }
  | { role: 'tool'; tool_call_id: string; content: string }

export type ChatTool = {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export type ChatRequest = {
  model: string
  messages: ChatMessage[]
  tools?: ChatTool[]
  /** vLLM / Qwen 的模板参数，如 enable_thinking */
  chat_template_kwargs?: Record<string, unknown>
  /** 输出长度上限；不填时用服务端默认值 */
  max_tokens?: number
  /** 采样温度；不填时用服务端默认值。后台任务（如生成角色档案）用 0.3 */
  temperature?: number
  /** vLLM：从最后一条 assistant 消息的末尾接着生成（继续生成），需同时关闭 add_generation_prompt */
  continue_final_message?: boolean
  add_generation_prompt?: boolean
  /** 流式响应末尾附带用量 */
  stream_options?: { include_usage: boolean }
}

export type ChatStreamEvent =
  | { type: 'text' | 'thinking'; text: string }
  | {
      type: 'end'
      /** stop、length、tool_calls 等；服务端没有给出时为 null */
      finishReason: string | null
      toolCalls: ChatToolCall[]
      /** 经 reasoning_content 字段下发的思考全文；写在正文 <think> 标签里的不计入 */
      reasoning: string
      usage?: MessageUsage
      /** 实际提供服务的模型（响应里的 model 字段）；别名请求时可能与请求的 ID 不同 */
      model?: string
    }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const str = (value: unknown) => (typeof value === 'string' ? value : '')

/** 各家的报错结构不一：{error:{message}}、{error:"…"}、{message}、{detail}，都取不到时用原文 */
const describeErrorBody = (text: string, fallback: string): string => {
  try {
    const body: unknown = JSON.parse(text)
    if (isRecord(body)) {
      const { error, message, detail } = body
      const found =
        (isRecord(error) && str(error.message)) ||
        str(error) ||
        str(message) ||
        str(detail) ||
        (detail !== undefined ? JSON.stringify(detail) : '')
      if (found) {
        return found
      }
    }
  } catch {
    // 非 JSON 响应体直接展示原文
  }
  return text.trim().slice(0, 500) || fallback
}

/** 请求发往鲸喜自己的接口：已保存的鲸喜服务，或首次启动时正在校验的新密钥 */
const isBuiltinTarget = (provider: NetTarget) =>
  provider === BUILTIN_ID || (typeof provider === 'object' && 'builtinKey' in provider)

/** 发出请求；非 2xx 时把状态码、服务端的说明与错误代码整理成 ApiError 抛出 */
export const send = async (
  provider: NetTarget,
  path: 'chat/completions' | 'models' | 'key',
  body: string | undefined,
  signal?: AbortSignal
): Promise<Response> => {
  const response = await providerFetch({ provider, path, body }, signal)
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    const retryAfter = Number(response.headers.get('Retry-After'))
    const code = readErrorCode(text)
    // 鲸喜接口的密钥问题一定带 JSON 错误代码；没有代码的 401 / 403（Cloudflare、代理拦截的网页）不是密钥的问题
    const blocked =
      isBuiltinTarget(provider) && (response.status === 401 || response.status === 403) && !code
    throw new ApiError(
      'http',
      blocked ? '' : describeErrorBody(text, response.statusText || `HTTP ${response.status}`),
      response.status,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
      blocked ? 'edge_blocked' : code
    )
  }
  return response
}

const readUsage = (value: unknown): MessageUsage | undefined =>
  isRecord(value) && typeof value.prompt_tokens === 'number'
    ? {
        input_tokens: value.prompt_tokens,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        output_tokens: typeof value.completion_tokens === 'number' ? value.completion_tokens : 0,
      }
    : undefined

const readToolCalls = (value: unknown): ChatToolCall[] =>
  (Array.isArray(value) ? value : []).flatMap((item): ChatToolCall[] => {
    if (!isRecord(item) || !isRecord(item.function) || !str(item.function.name)) {
      return []
    }
    const args = item.function.arguments
    return [
      {
        id: str(item.id),
        type: 'function',
        function: {
          name: str(item.function.name),
          // 少数实现直接给出对象而不是 JSON 字符串
          arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}),
        },
      },
    ]
  })

/**
 * POST {baseUrl}/chat/completions（stream: true），逐段产出正文与思考的增量，最后产出一次 end。
 * 思考内容兼容三种下发方式：reasoning_content 字段、reasoning 字段，以及正文开头的 <think> 标签。
 */
export async function* streamChat(
  provider: NetTarget,
  request: ChatRequest,
  signal: AbortSignal
): AsyncGenerator<ChatStreamEvent> {
  const response = await send(
    provider,
    'chat/completions',
    JSON.stringify({ ...request, stream: true }),
    signal
  )
  const splitter = new ThinkSplitter()
  let reasoning = ''
  let finishReason: string | null = null
  let usage: MessageUsage | undefined
  let served: string | undefined
  let finished = false
  const calls: ChatToolCall[] = []

  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body) {
    throw new ApiError('protocol', '')
  }
  if (!contentType.includes('text/event-stream')) {
    // 不支持流式的服务会一次性返回完整结果。
    const text = await response.text()
    let message: unknown
    try {
      const body: unknown = JSON.parse(text)
      const choice = isRecord(body) && Array.isArray(body.choices) ? body.choices[0] : undefined
      message = isRecord(choice) ? choice.message : undefined
      finishReason = isRecord(choice) ? str(choice.finish_reason) || null : null
      usage = isRecord(body) ? readUsage(body.usage) : undefined
      served = (isRecord(body) && str(body.model)) || undefined
    } catch {
      // 下面统一报错
    }
    if (!isRecord(message)) {
      throw new ApiError('protocol', describeErrorBody(text, ''), response.status)
    }
    reasoning = str(message.reasoning_content) || str(message.reasoning)
    if (reasoning) {
      yield { type: 'thinking', text: reasoning }
    }
    yield* [...splitter.push(str(message.content)), ...splitter.flush()]
    yield {
      type: 'end',
      finishReason,
      toolCalls: readToolCalls(message.tool_calls),
      reasoning,
      usage,
      model: served,
    }
    return
  }

  for await (const { data } of readServerSentEvents(response.body, signal)) {
    if (data.trim() === '[DONE]') {
      finished = true
      break
    }
    let payload: unknown
    try {
      payload = JSON.parse(data)
    } catch {
      continue
    }
    if (!isRecord(payload)) {
      continue
    }
    if (payload.error !== undefined && payload.error !== null) {
      // 排队期间已开始流式响应时，限流与过载以流内错误帧返回，状态码写在 error.code 里
      const code = isRecord(payload.error) ? Number(payload.error.code) : NaN
      throw new ApiError(
        'stream',
        describeErrorBody(data, ''),
        Number.isInteger(code) && code >= 400 ? code : undefined,
        undefined,
        readErrorCode(data)
      )
    }
    usage = readUsage(payload.usage) ?? usage
    served ||= str(payload.model) || undefined
    const choice = Array.isArray(payload.choices) ? payload.choices[0] : undefined
    if (!isRecord(choice)) {
      continue
    }
    const delta = isRecord(choice.delta) ? choice.delta : {}
    const thought = str(delta.reasoning_content) || str(delta.reasoning)
    if (thought) {
      reasoning += thought
      yield { type: 'thinking', text: thought }
    }
    const content = str(delta.content)
    if (content) {
      yield* splitter.push(content)
    }
    for (const item of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
      if (!isRecord(item)) {
        continue
      }
      // 分片按 index 归并：首片带 id 与函数名，后续分片追加参数。
      const index = typeof item.index === 'number' ? item.index : calls.length - (item.id ? 0 : 1)
      const call = (calls[Math.max(0, index)] ??= {
        id: '',
        type: 'function',
        function: { name: '', arguments: '' },
      })
      call.id ||= str(item.id)
      if (isRecord(item.function)) {
        call.function.name ||= str(item.function.name)
        call.function.arguments += str(item.function.arguments)
      }
    }
    if (str(choice.finish_reason)) {
      finishReason = str(choice.finish_reason)
    }
  }
  yield* splitter.flush()
  if (!finished && finishReason === null) {
    // 既没有结束原因也没有 [DONE]：连接在生成途中断开。
    throw new ApiError('interrupted', '')
  }
  yield {
    type: 'end',
    finishReason,
    toolCalls: calls.filter((call) => call !== undefined && call.function.name),
    reasoning,
    usage,
    model: served,
  }
}

/** 一次性补全（不流式），用于提炼记忆、生成标题等后台任务；返回去掉思考内容后的正文。 */
export const completeChat = async (
  provider: NetTarget,
  request: ChatRequest,
  signal?: AbortSignal
): Promise<string> => {
  const response = await send(
    provider,
    'chat/completions',
    JSON.stringify({ ...request, stream: false }),
    signal
  )
  const text = await response.text()
  try {
    const body: unknown = JSON.parse(text)
    const choice = isRecord(body) && Array.isArray(body.choices) ? body.choices[0] : undefined
    const message = isRecord(choice) ? choice.message : undefined
    if (isRecord(message)) {
      return str(message.content).replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, '')
    }
  } catch {
    // 下面统一报错
  }
  throw new ApiError('protocol', describeErrorBody(text, ''), response.status)
}

/** GET {baseUrl}/models：校验地址与 Key，并取得可选的模型 ID。 */
export const listModels = async (provider: NetTarget, signal?: AbortSignal): Promise<string[]> => {
  const response = await send(provider, 'models', undefined, signal)
  const text = await response.text()
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw new ApiError('protocol', describeErrorBody(text, ''), response.status)
  }
  const list = isRecord(body)
    ? Array.isArray(body.data)
      ? body.data
      : Array.isArray(body.models)
        ? body.models
        : []
    : Array.isArray(body)
      ? body
      : []
  const ids = list.flatMap((item: unknown) =>
    isRecord(item) ? [str(item.id) || str(item.name)].filter(Boolean) : []
  )
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b))
}
