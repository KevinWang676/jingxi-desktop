import type { PageResult, SearchResult, WebResult } from '../../../desktop/bridge.js'
import { getAbortReason, throwIfAborted } from '../../utils/abort.js'
import { createId } from '../../utils/id.js'
import { ApiError } from '../api/client.js'
import { isContentFiltered, isContextOverflow, isOverloaded } from '../api/errors.js'
import {
  streamChat,
  type ChatMessage,
  type ChatStreamEvent,
  type ChatTool,
  type ChatToolCall,
} from '../api/openai.js'
import type {
  ServerToolUseBlock,
  WebFetchToolResultBlock,
  WebSearchToolResultBlock,
} from '../api/types.js'
import { desktop } from '../desktop.js'
import { isBuiltin, noteServedModel, type ProviderConfig } from '../providers.js'
import { useSettings } from '../settings.js'
import { CONTINUE_HEAD, continueInstruction, trimRepeatedTail } from './continuation.js'
import { toContentPart } from './localFiles.js'
import { searchNote } from './prompts/index.js'
import { getAnswerText, getContextRounds, stripCitationMarks } from './reply.js'
import { createEchoFilter, formatStamp, stripStampEchoes } from './stamp.js'
import type { AssistantMessage, Message, ReplyBlock, UserMessage } from './types.js'
import { buildReplyView } from './view.js'

/**
 * 一轮回答：流式生成，并执行模型发起的联网工具调用（搜索与阅读网页，经主进程调用鲸喜搜索服务或用户配置的后端）。
 * 这是应用里唯一的工具循环，只有这两个工具。工具块沿用 DeepSeek 服务端工具的结构保存，
 * 与导入的历史共用同一套搜索步骤、来源面板与引用角标。
 */

/** 一轮回答最多执行几次「模型 → 工具」的往返；到达上限后要求模型直接作答 */
const MAX_TOOL_STEPS = 6

const TOOLS: Record<'web_search' | 'read_url', ChatTool> = {
  web_search: {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        'Search the web. Returns numbered results with titles, URLs, snippets and the most relevant passages of each page. Use for current events, live information, facts you are unsure about, or anything that may have changed recently.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'The search query, in the language most likely to find good results.',
          },
        },
        required: ['query'],
      },
    },
  },
  read_url: {
    type: 'function',
    function: {
      name: 'read_url',
      description:
        'Fetch a public web page and return its main text. Use for links the user gives you, or to read a search result in full.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'The http(s) URL of the page.' } },
        required: ['url'],
      },
    },
  },
}

/**
 * 历史里最多再附上几张较早的图片（从最近的往前数）。每次请求都要把图片整张重新上传：
 * 早已讨论过的图片换成一行说明，请求体积与等待时间不会随对话增长。本轮提问的图片全部附上。
 */
export const HISTORY_IMAGE_LIMIT = 4
/** 服务端每次请求最多接受的图片数 */
const REQUEST_IMAGE_LIMIT = 20
/** 两条提问相隔超过这么久，就在后一条前面注明时间，让模型知道中间隔了多久 */
const STAMP_GAP = 60 * 60 * 1000

type ContextOptions = {
  /** 本轮提问的发送时间；缺省用提问记录的时间 */
  now?: number
  /**
   * 是否在提问开头注明现实的发送时间。只有「TA 来到我的世界」的角色需要；
   * 故事里的时间由剧情决定，现实的时间标记只会让角色出戏。缺省为注明。
   */
  stamps?: boolean
  /** 本轮可以搜索现实世界的信息：在提问末尾附上一句提示（见 prompts/notes.ts 的 searchNote） */
  search?: boolean
  /** 附在本轮提问末尾的场记（见 prompts/notes.ts 的 stageNoteFor）；空串表示不附 */
  stageNote?: string
}

/**
 * 历史与本轮提问转成 Chat Completions 的 messages（不含 system）；附件按本机原件转换。
 * - 提问开头注明发送时间（stamps 为 false 时不注明）：对话里的第一条、与上一条相隔一小时以上的，以及本轮提问。
 *   同一条历史消息每次生成的内容相同，服务端的前缀缓存得以复用。
 * - 历史回答只带最终回答正文；当时的搜索结果与引用角标不回传。
 * - 图片：本轮的全部附上，历史里只附最近的几张，其余换成说明。
 */
export const toChatMessages = async (
  history: Message[],
  question: UserMessage,
  provider: ProviderConfig,
  signal: AbortSignal,
  options: ContextOptions = {}
): Promise<ChatMessage[]> => {
  const zh = useSettings.getState().locale === 'zh-CN'
  const rounds = getContextRounds(history)
  const users = [...rounds.map(([user]) => user), question]
  // 从最新的提问往前分配图片名额
  const imageBudget = new Map<string, number>()
  let historyImages = HISTORY_IMAGE_LIMIT
  let totalImages = REQUEST_IMAGE_LIMIT
  for (const user of [...users].reverse()) {
    const count = user.files.filter((file) => file.isImage).length
    const allowed =
      user === question ? Math.min(count, totalImages) : Math.min(count, historyImages, totalImages)
    imageBudget.set(user.id, allowed)
    totalImages -= allowed
    if (user !== question) {
      historyImages -= allowed
    }
  }

  const toUser = async (
    user: UserMessage,
    stamp: string,
    note = ''
  ): Promise<ChatMessage | null> => {
    let images = imageBudget.get(user.id) ?? 0
    const notes: string[] = []
    const parts = (
      await Promise.all(
        user.files.map((file) => {
          if (!file.isImage) {
            return toContentPart(file, provider.vision)
          }
          if (!provider.vision) {
            notes.push(
              zh
                ? `[图片「${file.name}」：当前模型无法查看图片]`
                : `[Image "${file.name}": this model cannot view images]`
            )
            return null
          }
          if (images <= 0) {
            notes.push(
              zh
                ? `[较早发送的图片「${file.name}」未再附上]`
                : `[Earlier image "${file.name}" not re-attached]`
            )
            return null
          }
          images -= 1
          return toContentPart(file, true)
        })
      )
    ).filter((part) => part !== null)
    throwIfAborted(signal)
    // 文件内容在前、提问在后：模型读完材料再看问题。
    const files = parts.filter((part) => part.type === 'text')
    const pictures = parts.filter((part) => part.type === 'image_url')
    const body = [...notes, ...files.map((part) => part.text), user.content, note]
      .filter(Boolean)
      .join('\n\n')
    const text = stamp && body ? `${stamp}\n${body}` : stamp || body
    if (!user.content && files.length === 0 && pictures.length === 0 && notes.length === 0) {
      return null
    }
    if (pictures.length === 0) {
      return { role: 'user', content: text }
    }
    return { role: 'user', content: [...pictures, { type: 'text' as const, text }] }
  }

  const messages: ChatMessage[] = []
  const stamps = options.stamps !== false
  let previous: number | undefined
  const stampFor = (time: number, force: boolean) => {
    const show = stamps && (force || previous === undefined || time - previous >= STAMP_GAP)
    previous = time
    return show ? formatStamp(time, zh) : ''
  }
  for (const [user, reply] of rounds) {
    const message = await toUser(user, stampFor(user.createdAt, false))
    if (message) {
      messages.push(message, {
        role: 'assistant',
        content: stripStampEchoes(stripCitationMarks(getAnswerText(reply))).trim(),
      })
    }
  }
  // 只在请求里、不写入对话的说明（搜索提示、场记）都附在本轮提问末尾
  const note = [options.search ? searchNote(zh) : '', options.stageNote ?? '']
    .filter(Boolean)
    .join('\n')
  const stamp = stampFor(options.now ?? question.createdAt, true)
  messages.push(
    (await toUser(question, stamp, note)) ?? {
      role: 'user',
      content: stamp ? `${stamp}\n…` : '…',
    }
  )
  return messages
}

const closeThinking = (blocks: ReplyBlock[], now: number): ReplyBlock[] => {
  const last = blocks.at(-1)
  return last?.type === 'thinking' && last.endedAt === undefined
    ? [...blocks.slice(0, -1), { ...last, endedAt: now }]
    : blocks
}

const appendDelta = (
  reply: AssistantMessage,
  event: Extract<ChatStreamEvent, { type: 'text' | 'thinking' }>,
  now: number,
  continuation = false
): AssistantMessage => {
  const last = reply.blocks.at(-1)
  if (event.type === 'thinking' && continuation) {
    // 续写只接正文：个别模型仍会先输出思考，丢弃，免得思考块插在正文中间把回答截成两段。
    return reply
  }
  if (event.type === 'thinking') {
    const blocks: ReplyBlock[] =
      last?.type === 'thinking' && last.endedAt === undefined
        ? [...reply.blocks.slice(0, -1), { ...last, thinking: last.thinking + event.text }]
        : [...reply.blocks, { type: 'thinking', thinking: event.text, startedAt: now }]
    // 模型自行输出了思考内容：即使没有打开开关，也按思考过程展示。
    return { ...reply, status: 'streaming', thinking: true, blocks }
  }
  // 续写时接在原有正文之后，即使中间隔着思考块
  const target = continuation
    ? reply.blocks.findLastIndex((block) => block.type === 'text')
    : last?.type === 'text'
      ? reply.blocks.length - 1
      : -1
  if (target !== -1) {
    const block = reply.blocks[target] as Extract<ReplyBlock, { type: 'text' }>
    const blocks = [...reply.blocks]
    blocks[target] = { ...block, text: block.text + event.text }
    return { ...reply, status: 'streaming', blocks }
  }
  // 回答开头的空白不单独成块。
  const text = reply.blocks.some((block) => block.type === 'text')
    ? event.text
    : event.text.trimStart()
  if (!text) {
    return reply
  }
  return {
    ...reply,
    status: 'streaming',
    blocks: [...closeThinking(reply.blocks, now), { type: 'text', text, citations: [] }],
  }
}

const pushBlock = (reply: AssistantMessage, block: ReplyBlock, now: number): AssistantMessage => ({
  ...reply,
  status: 'streaming',
  blocks: [...closeThinking(reply.blocks, now), block],
})

const parseArguments = (call: ChatToolCall): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(call.function.arguments || '{}')
    return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** 等待主进程的工具结果；停止生成时立即中止并抛出 */
const callWeb = async <T>(
  signal: AbortSignal,
  run: (id: string) => Promise<WebResult<T>>
): Promise<WebResult<T>> => {
  throwIfAborted(signal)
  const id = createId()
  const onAbort = () => desktop?.net.abort(id)
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    const result = await run(id)
    throwIfAborted(signal)
    return result
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

const sourceIndex = (reply: AssistantMessage, url: string) =>
  buildReplyView(reply, true).sources.find((source) => source.url === url)?.index

const describeFailure = (result: { code: string; message: string }) => {
  switch (result.code) {
    case 'blocked':
      return 'This address is not allowed (local or private network).'
    case 'unsupported':
      return 'This file type cannot be read.'
    case 'empty':
      return 'The page has no readable text (it may require JavaScript or a login).'
    case 'timeout':
      return 'The request timed out.'
    case 'not_configured':
      return 'Web search is not configured.'
    case 'rate_limited':
      return 'Too many searches right now; answer with what you have.'
    case 'unauthorized':
      return 'The search service rejected the access key.'
    default:
      return `Request failed: ${result.message}`
  }
}

/** 搜索结果交给模型的格式：编号与界面上的引用角标一致，正文摘录放在摘要之后 */
const formatSearchResults = (
  results: SearchResult[],
  indexOf: (url: string) => number | undefined
) =>
  results
    .map((item) => {
      const lines = [
        `[${indexOf(item.url) ?? '?'}] ${item.title}${item.publishedAt ? ` (${item.publishedAt})` : ''}`,
        `URL: ${item.url}`,
      ]
      if (item.snippet) {
        lines.push(item.snippet)
      }
      if (item.content) {
        lines.push(`Page excerpt:\n${item.content}`)
      }
      return lines.join('\n')
    })
    .join('\n\n')

/** 限流或满载时的等待：优先用服务端给的 Retry-After，停止生成时立即结束 */
const waitBeforeRetry = (seconds: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(done, seconds * 1000)
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })

/** 排队满时最多重试几次；仍然排不上就把服务端的说明展示给用户 */
const OVERLOAD_RETRIES = 4

export type TurnOptions = {
  provider: ProviderConfig
  model: string
  system: string
  /**
   * 内容审核拦下了请求、还没有任何输出时，换用这份系统提示词（不带记忆）重试一次。
   * 用户自己的话被拦下时重试同样会被拦，只多花一次请求；拦下的若是某条记忆，这一次就能照常回答。
   */
  fallbackSystem?: string
  /** 历史与本轮提问 */
  messages: ChatMessage[]
  /** 本轮可用的工具；null 表示不声明工具 */
  tools: { search: boolean } | null
  /** 鲸喜服务用请求参数开关思考；自定义服务靠换模型，这里不起作用 */
  thinking: boolean
  /**
   * 接着已有的回答继续写（已写出的正文与界面语言）：不思考、不联网，输出追加在原有正文之后。
   * 鲸喜服务原样续写，其他服务或服务端拒绝时改用说明续写（见 continuation.ts）。
   */
  continuation?: { partial: string; zh: boolean }
  signal: AbortSignal
  getReply: () => AssistantMessage
  commit: (reply: AssistantMessage) => void
  /** 服务端拒绝了带工具的请求、改为不带工具重试成功时调用 */
  onToolsUnsupported?: () => void
  /** 服务满载、正等着重试时为 true，重试开始时为 false（界面据此显示「排队中」） */
  onRetryWait?: (waiting: boolean) => void
}

type ToolOutcome = { call: ChatToolCall; content: () => string }

/**
 * 执行一轮回答直到模型给出最终答复。出错时抛出（ApiError 或中止原因），
 * 已经生成的内容保留在回复里，由调用方按出错或停止收尾。
 */
export const runTurn = async (options: TurnOptions): Promise<void> => {
  const { provider, model, signal, getReply, commit } = options
  if (!desktop) {
    throw new ApiError('network', 'The desktop app is required')
  }
  const { web } = desktop
  const builtin = isBuiltin(provider)
  const { continuation } = options
  let tools = continuation ? null : options.tools
  const conversation = [...options.messages]
  // 续写：已写出的部分作为最后一条回答。鲸喜服务从它的末尾原样接着生成；其他服务附一条说明请模型接着写。
  let native = continuation !== undefined && builtin
  if (continuation) {
    conversation.push({ role: 'assistant', content: continuation.partial })
    if (!native) {
      conversation.push({
        role: 'user',
        content: continueInstruction(continuation.partial, continuation.zh),
      })
    }
  }

  let baseSystem = options.system
  let filteredRetry = false
  for (let step = 0, overloads = 0; ; step++) {
    const allowTools = tools !== null && step < MAX_TOOL_STEPS
    const declared = allowTools
      ? [...(tools?.search ? [TOOLS.web_search] : []), TOOLS.read_url]
      : undefined
    const system =
      tools !== null && !allowTools
        ? `${baseSystem}\n\n${
            useSettings.getState().locale === 'zh-CN'
              ? '你已经完成了足够的检索，现在请直接根据已有信息回答。'
              : 'You have gathered enough. Answer now using the information you already have.'
          }`
        : baseSystem
    let end: Extract<ChatStreamEvent, { type: 'end' }> | undefined
    let stepText = ''
    let produced = false
    const emit = (event: Extract<ChatStreamEvent, { type: 'text' | 'thinking' }>) => {
      if (event.type === 'text') {
        stepText += event.text
      }
      produced = true
      commit(appendDelta(getReply(), event, Date.now(), continuation !== undefined))
    }
    // 正文先去掉照抄的时间标记（见 stamp.ts）；说明续写时开头再攒一小段，去掉与前文末尾重复的部分
    const echo = createEchoFilter()
    let head: string | null = continuation && !native ? '' : null
    const onText = (raw: string, final = false) => {
      let text = final ? echo.push(raw) + echo.flush() : echo.push(raw)
      if (head !== null && continuation) {
        head += text
        if (head.length < CONTINUE_HEAD && !final) {
          return
        }
        text = trimRepeatedTail(continuation.partial, head)
        head = null
      }
      if (text) {
        emit({ type: 'text', text })
      }
    }
    try {
      for await (const event of streamChat(
        provider.id,
        {
          model,
          messages: [{ role: 'system', content: system }, ...conversation],
          ...(declared ? { tools: declared } : {}),
          ...(builtin
            ? {
                chat_template_kwargs: {
                  enable_thinking: options.thinking && !continuation,
                },
                stream_options: { include_usage: true },
              }
            : {}),
          ...(native ? { continue_final_message: true, add_generation_prompt: false } : {}),
        },
        signal
      )) {
        if (event.type === 'end') {
          end = event
        } else if (event.type === 'text') {
          onText(event.text)
        } else {
          emit(event)
        }
      }
      onText('', true)
    } catch (error) {
      // 内容审核：原样重发只会再被拦一次。还没有输出、系统提示词里带着记忆时，去掉记忆重试一次
      if (isContentFiltered(error)) {
        if (!produced && !signal.aborted && options.fallbackSystem && !filteredRetry) {
          filteredRetry = true
          baseSystem = options.fallbackSystem
          step -= 1
          continue
        }
        throw error
      }
      // 服务端不接受原生续写（拒绝 continue_final_message）：改用说明续写，立即重试。
      if (
        native &&
        continuation &&
        !produced &&
        !signal.aborted &&
        error instanceof ApiError &&
        error.kind === 'http' &&
        (error.status === 400 || error.status === 422) &&
        !isContextOverflow(error)
      ) {
        native = false
        conversation.push({
          role: 'user',
          content: continueInstruction(continuation.partial, continuation.zh),
        })
        step -= 1
        continue
      }
      // 每人并发已满或服务满载：还没有任何输出时稍等重试，对用户表现为多等了一会儿。
      if (!produced && !signal.aborted && isOverloaded(error) && overloads < OVERLOAD_RETRIES) {
        const after = error instanceof ApiError ? error.retryAfter : undefined
        options.onRetryWait?.(true)
        try {
          await waitBeforeRetry(Math.min(20, after ?? 2 ** overloads * 2), signal)
        } finally {
          options.onRetryWait?.(false)
        }
        throwIfAborted(signal)
        overloads += 1
        step -= 1
        continue
      }
      // 不支持工具调用的模型会直接拒绝带 tools 的请求：去掉工具重试一次。
      if (
        step === 0 &&
        declared &&
        !builtin &&
        !signal.aborted &&
        getReply().blocks.length === 0 &&
        error instanceof ApiError &&
        error.kind === 'http' &&
        [400, 404, 422, 501].includes(error.status ?? 0) &&
        /tool|function/i.test(error.message)
      ) {
        tools = null
        step = -1
        options.onToolsUnsupported?.()
        continue
      }
      throw error
    }
    if (!end) {
      throw new ApiError('interrupted', '')
    }
    if (builtin) {
      noteServedModel(end.model)
    }
    // 生成途中被内容审核截断：已经写出的部分留着，按出错收尾，提示用户重新生成或换个说法
    if (end.finishReason === 'content_filter') {
      throw new ApiError('stream', '', undefined, undefined, 'content_filtered')
    }
    const usage = end.usage ?? getReply().usage
    if (end.toolCalls.length === 0 || !allowTools) {
      commit({
        ...getReply(),
        usage,
        stopReason: end.finishReason === 'length' ? 'max_tokens' : 'end_turn',
      })
      return
    }

    const calls = end.toolCalls.map((call) => ({ ...call, id: call.id || `call_${createId()}` }))
    conversation.push({
      role: 'assistant',
      content: stepText || null,
      tool_calls: calls,
      ...(end.reasoning ? { reasoning_content: end.reasoning } : {}),
    })
    // 同一步的多个调用（常见于同时用中英文搜索）并行执行：先把调用全部登记到界面，结果陆续补上。
    const pending = calls.map((call) => {
      const args = parseArguments(call)
      // 各服务生成的调用 ID 可能在多次往返间重复，界面用自己的 ID 区分每次调用。
      const blockId = `local_${createId()}`
      if (call.function.name === 'web_search') {
        const query = typeof args.query === 'string' ? args.query.trim() : ''
        const use: ServerToolUseBlock = {
          type: 'server_tool_use',
          id: blockId,
          name: 'deepseek_web_search',
          input: { action: 'search', queries: query ? [query] : [] },
          caller: { type: 'direct' },
          kind: 'deep_search',
        }
        commit(pushBlock(getReply(), use, Date.now()))
        return async (): Promise<ToolOutcome> => {
          const result: WebResult<SearchResult[]> = query
            ? await callWeb(signal, (id) => web.search(id, query))
            : { ok: false, code: 'invalid_url', message: 'Empty query' }
          const block: WebSearchToolResultBlock = {
            type: 'web_search_tool_result',
            tool_use_id: blockId,
            kind: 'deep_search',
            content: result.ok
              ? result.value.map((item) => ({
                  type: 'web_search_result',
                  title: item.title,
                  url: item.url,
                  snippet: item.snippet,
                  site_icon: item.icon,
                  site_name: item.siteName,
                  encrypted_content: '',
                  page_age: item.publishedAt,
                }))
              : [{ type: 'web_search_tool_result_error', error_code: 'unavailable' }],
          }
          commit(pushBlock(getReply(), block, Date.now()))
          return {
            call,
            content: () => {
              if (!result.ok) {
                return `Search failed. ${describeFailure(result)}`
              }
              if (result.value.length === 0) {
                return 'No results found.'
              }
              const reply = getReply()
              return formatSearchResults(result.value, (url) => sourceIndex(reply, url))
            },
          }
        }
      }
      if (call.function.name === 'read_url') {
        const url = typeof args.url === 'string' ? args.url.trim() : ''
        const use: ServerToolUseBlock = {
          type: 'server_tool_use',
          id: blockId,
          name: 'deepseek_read_url',
          input: { action: 'open_page', url },
          caller: { type: 'direct' },
          kind: 'deep_search',
        }
        commit(pushBlock(getReply(), use, Date.now()))
        return async (): Promise<ToolOutcome> => {
          const result: WebResult<PageResult> = await callWeb(signal, (id) => web.read(id, url))
          const block: WebFetchToolResultBlock = {
            type: 'web_fetch_tool_result',
            tool_use_id: blockId,
            kind: 'deep_search',
            content: result.ok
              ? {
                  type: 'web_fetch_result',
                  url: result.value.url,
                  content: {
                    type: 'document',
                    // 网页正文只在本轮交给模型，不写入对话文件。
                    source: { type: 'text', media_type: 'text/plain', data: '' },
                    title: result.value.title || null,
                  },
                  published_at: result.value.publishedAt,
                }
              : {
                  type: 'web_fetch_tool_result_error',
                  error_code: result.code === 'blocked' ? 'url_not_allowed' : 'url_not_accessible',
                },
          }
          commit(pushBlock(getReply(), block, Date.now()))
          return {
            call,
            content: () => {
              if (!result.ok) {
                return `Could not read the page. ${describeFailure(result)}`
              }
              const page = result.value
              return `[${sourceIndex(getReply(), page.url) ?? '?'}] ${page.title}\nURL: ${page.url}${
                page.publishedAt ? `\nPublished: ${page.publishedAt}` : ''
              }\n\n${page.text}${page.truncated ? '\n\n[Content truncated]' : ''}`
            },
          }
        }
      }
      return async (): Promise<ToolOutcome> => ({
        call,
        content: () => `Unknown tool: ${call.function.name}`,
      })
    })
    const outcomes = await Promise.all(pending.map((run) => run()))
    throwIfAborted(signal)
    // 全部结果到齐后才确定来源编号，给模型的编号与界面角标一致。
    for (const { call, content } of outcomes) {
      conversation.push({ role: 'tool', tool_call_id: call.id, content: content() })
    }
    if (signal.aborted) {
      throw getAbortReason(signal)
    }
  }
}
