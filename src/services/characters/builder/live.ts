import type { WebResult } from '../../../../desktop/bridge.js'
import { translate } from '../../../i18n/index.js'
import { getAbortReason, throwIfAborted } from '../../../utils/abort.js'
import { createId } from '../../../utils/id.js'
import { ApiError } from '../../api/client.js'
import { classifyApiError, isContextOverflow, isOverloaded } from '../../api/errors.js'
import { formatResetTime } from '../../api/key.js'
import { streamChat } from '../../api/openai.js'
import { resolveBackgroundProvider } from '../../chat/complete.js'
import { desktop } from '../../desktop.js'
import { useKeyStatus } from '../../keyStatus.js'
import { isBuiltin, isSearchConfigured, noteServedModel } from '../../providers.js'
import { useSettings } from '../../settings.js'
import { BuilderError, type BuilderDeps, type ModelRequest } from './pipeline.js'

/**
 * 角色生成流程用到的真实依赖：搜索与读网页经主进程（与对话里的联网工具同一条路），
 * 模型用当前选中的服务，流式接收——非流式的长输出超过两分钟没有数据会被网络掐断。
 */

/** 后台提示词统一的采样温度 */
const TEMPERATURE = 0.3
/** 服务排不上时最多再等几次：内置模型的并发名额是所有用户共用的 */
const OVERLOAD_RETRIES = 4

/** 联网搜索现在能不能用：后端已配置，且用户没有关掉「联网」 */
export const isSearchUsable = () => useSettings.getState().search && isSearchConfigured()

const callWeb = async <T>(
  signal: AbortSignal,
  run: (id: string) => Promise<WebResult<T>>
): Promise<T> => {
  throwIfAborted(signal)
  const id = createId()
  const onAbort = () => desktop?.net.abort(id)
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    const result = await run(id)
    throwIfAborted(signal)
    if (!result.ok) {
      throw new BuilderError('search_unavailable', result.message)
    }
    return result.value
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

const wait = (seconds: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, seconds * 1000)
    signal.addEventListener('abort', done, { once: true })
  })

const complete = async (
  request: ModelRequest,
  signal: AbortSignal,
  onText?: (text: string) => void
): Promise<string> => {
  const provider = resolveBackgroundProvider()
  const builtin = isBuiltin(provider)
  for (let overloads = 0; ; overloads++) {
    let text = ''
    let ended = false
    try {
      for await (const event of streamChat(
        provider.id,
        {
          model: provider.model,
          messages: [
            { role: 'system', content: request.system },
            { role: 'user', content: request.user },
          ],
          temperature: TEMPERATURE,
          max_tokens: request.maxTokens,
          ...(builtin ? { chat_template_kwargs: { enable_thinking: request.thinking } } : {}),
        },
        signal
      )) {
        if (event.type === 'text') {
          text += event.text
          onText?.(text)
        } else if (event.type === 'end') {
          ended = true
          if (builtin) {
            noteServedModel(event.model)
          }
        }
      }
      if (!ended) {
        throw new ApiError('interrupted', '')
      }
      return text
    } catch (error) {
      if (signal.aborted) {
        throw getAbortReason(signal)
      }
      // 并发名额已满：还没有任何输出时稍等再试，对用户只是多等了一会儿
      if (text === '' && isOverloaded(error) && overloads < OVERLOAD_RETRIES) {
        const after = error instanceof ApiError ? error.retryAfter : undefined
        await wait(Math.min(20, after ?? 2 ** overloads * 2), signal)
        throwIfAborted(signal)
        continue
      }
      throw error
    }
  }
}

export const createLiveDeps = (): BuilderDeps => ({
  zh: useSettings.getState().locale === 'zh-CN',
  now: () => Date.now(),
  say: translate,
  search: async (query, signal) => {
    if (!desktop || !isSearchUsable()) {
      throw new BuilderError('search_unavailable')
    }
    const { web } = desktop
    const results = await callWeb(signal, (id) => web.search(id, query))
    return results.map((item) => ({
      title: item.title,
      url: item.url,
      snippet: item.snippet,
      siteName: item.siteName,
      content: item.content,
    }))
  },
  read: async (url, signal) => {
    if (!desktop) {
      throw new BuilderError('search_unavailable')
    }
    const { web } = desktop
    const page = await callWeb(signal, (id) => web.read(id, url))
    return { url: page.url, title: page.title, text: page.text }
  },
  complete,
})

/** 额度恢复的时间：按最近一次查到的密钥状态，查不到时说「明天 0 点」 */
const resetTime = () =>
  formatResetTime(
    useKeyStatus.getState().info?.resetAt ?? null,
    Date.now(),
    useSettings.getState().locale === 'zh-CN'
  )

/**
 * 把出错的原因说成一句人话。每一种原因都有对应的说法：服务端或网关的原文（常常是英文）从不直接给用户看。
 */
export const describeBuilderError = (error: unknown): string => {
  if (error instanceof BuilderError) {
    return translate(error.code === 'bad_output' ? 'builderErrorOutput' : 'builderErrorSearch')
  }
  const builtin = isBuiltin(resolveBackgroundProvider())
  if (error instanceof ApiError && (error.kind === 'network' || error.kind === 'interrupted')) {
    return translate(builtin ? 'builtinUnreachable' : 'providerUnreachable')
  }
  if (isContextOverflow(error)) {
    return translate('builderErrorTooLong')
  }
  const condition = classifyApiError(error)
  switch (condition) {
    case 'unauthorized':
      return translate(builtin ? 'replyInvalidAccessKey' : 'replyInvalidApiKey')
    case 'keyDisabled':
      return translate(builtin ? 'replyKeyDisabled' : 'replyInvalidApiKey')
    case 'quotaExceeded':
      return translate('replyQuotaExceeded', { time: resetTime() })
    case 'insufficientBalance':
      return translate('replyInsufficientBalance')
    case 'tooLarge':
      return translate('builderErrorTooLong')
    case 'contentFiltered':
      return translate('builderErrorFiltered')
    case 'dailyCapacity':
      return translate('replyDailyCapacity', { time: resetTime() })
    case 'rateLimited':
    case 'serverBusy':
      return translate(builtin ? 'replyBuiltinBusy' : 'completionServerBusyToast')
    case 'network':
      return translate(builtin ? 'builtinUnreachable' : 'providerUnreachable')
    case 'other':
      return translate('builderErrorUnknown')
    default:
      return condition satisfies never
  }
}
