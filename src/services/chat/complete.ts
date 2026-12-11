import { completeChat } from '../api/openai.js'
import { getActiveProvider, getProvider, isBuiltin, type ProviderConfig } from '../providers.js'
import { useProviders } from '../providers.js'
import { BUILTIN_SECRET } from '../../../desktop/builtin.js'

/** 后台任务使用的模型服务：指定的服务已删除时退回当前选中的服务 */
export const resolveBackgroundProvider = (id?: string): ProviderConfig =>
  getProvider(id) ?? getActiveProvider()

/** 当前是否有可用的模型服务来执行后台任务 */
export const canComplete = (id?: string) => {
  const provider = resolveBackgroundProvider(id)
  return !isBuiltin(provider) || useProviders.getState().secrets.includes(BUILTIN_SECRET)
}

/**
 * 一次性的文本补全，用于提炼记忆、整理记忆、生成标题等后台任务。
 * 使用与对话相同的模型服务：对话内容不会发给额外的第三方。后台任务默认不开思考，回答更快；
 * 每天一次的整理要通盘权衡，可以用 thinking 打开（只有鲸喜服务能按请求开关）。temperature 不填时用服务端默认值。
 *
 * maxTokens 是这项任务的输出上限，只为挡住失控的输出（复读、写个没完）：鲸喜服务按 token 计费，
 * 各任务按最长的合法输出留出一倍以上的余量。只发给鲸喜服务：别的服务可能是推理模型，
 * 思考也算在 max_tokens 里，按这里的预算会被截断；有的（OpenAI 的推理模型）干脆不接受这个参数。
 */
export const completeText = async (
  prompt: { system: string; user: string },
  signal: AbortSignal,
  providerId?: string,
  options: { thinking?: boolean; temperature?: number; maxTokens?: number } = {}
): Promise<string> => {
  const provider = resolveBackgroundProvider(providerId)
  const builtin = isBuiltin(provider)
  return completeChat(
    provider.id,
    {
      model: provider.model,
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
      ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
      ...(builtin ? { chat_template_kwargs: { enable_thinking: options.thinking === true } } : {}),
      ...(builtin && options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
    },
    signal
  )
}
