import type { AssistantMessage, Message, ReplyBlock, ReplyStatus, UserMessage } from './types.js'

/**
 * 回复结束：未结束的思考块以当前时间收尾。
 * 安全拒绝（stop_reason: refusal）时已下发的思考与正文不能撤回，按协议要求由客户端丢弃，只保留工具块。
 */
export const settleReply = (
  reply: AssistantMessage,
  status: Extract<ReplyStatus, 'done' | 'stopped' | 'error'>,
  now: number,
  error?: AssistantMessage['error']
): AssistantMessage => ({
  ...reply,
  status,
  error,
  blocks: reply.blocks.flatMap((block): ReplyBlock[] => {
    if (reply.stopReason === 'refusal' && (block.type === 'thinking' || block.type === 'text')) {
      return []
    }
    return block.type === 'thinking' && block.startedAt !== undefined && block.endedAt === undefined
      ? [{ ...block, endedAt: now }]
      : [block]
  }),
})

/** 回复里所有文本块拼起来（含工具调用前的说明文字） */
export const getReplyText = (reply: AssistantMessage) =>
  reply.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')

/**
 * 最终回答：最后一个思考或工具块之后的正文，与界面上展示、复制的回答一致。
 * 工具调用前的说明文字（“我来查一下”）只属于当时的检索过程，不作为回答进入之后的上下文。
 */
/**
 * 去掉正文里的引用角标 [citation:N]（传给模型时，当时的搜索结果已不在上下文里），
 * 连同模型把记忆或时间当作出处时误写的 [citation:无]、[citation:memory] 之类。
 */
export const stripCitationMarks = (text: string) => text.replace(/\[citation:[^\]\n]{0,24}\]/g, '')

/**
 * 回答正文在界面上的样子。故事模式的回答（citations 为 false）不显示引用角标：
 * 联网只是在幕后核对原作，正文与复制出来的文字里都去掉 [citation:N]，来源仍在来源面板里。
 */
export const displayAnswer = <T extends { markdown: string; text: string }>(
  answer: T,
  reply: Pick<AssistantMessage, 'citations'>
): T =>
  reply.citations === false
    ? {
        ...answer,
        markdown: stripCitationMarks(answer.markdown),
        text: stripCitationMarks(answer.text),
      }
    : answer

export const getAnswerText = (reply: AssistantMessage) => {
  const start = reply.blocks.findLastIndex((block) => block.type !== 'text') + 1
  return reply.blocks
    .slice(start)
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('')
}

/**
 * 只有正常达到输出上限或被停止、且已经写出正文的回复可续写，报错回复不能续写。
 * 末条限制由调用方判断。prefix 为 false 的是导入的历史回答，不提供续写。
 * 本轮做过联网搜索或阅读的回复不能续写：续写请求不会重放工具结果，引用编号无从对应。
 * 导入的服务端模板提示不能作为续写前缀。
 */
export const canContinueReply = (reply: AssistantMessage): boolean => {
  if (
    !reply.prefix ||
    !getReplyText(reply).trim() ||
    reply.stopReason === 'refusal' ||
    reply.stopReason === 'tool_use' ||
    reply.blocks.some(
      (block) =>
        block.type === 'server_tool_use' ||
        block.type === 'web_search_tool_result' ||
        block.type === 'web_fetch_tool_result' ||
        (block.type === 'text' && block.isTemplate)
    )
  ) {
    return false
  }
  return (
    reply.status === 'stopped' || (reply.status === 'done' && reply.stopReason === 'max_tokens')
  )
}

/**
 * 已结束或停止且有回答文本的回复才放进上下文；被安全拒绝的轮次不回传。
 * 服务端模板提示不进入上下文。
 */
const isUsableReply = (message: Message): message is AssistantMessage =>
  message.role === 'assistant' &&
  (message.status === 'done' || message.status === 'stopped') &&
  message.stopReason !== 'refusal' &&
  !message.blocks.some((block) => block.type === 'text' && block.isTemplate) &&
  getAnswerText(message).trim() !== ''

/** 历史中会进入请求上下文的轮次：提问后紧跟可用回答的才保留 */
export const getContextRounds = (history: Message[]): [UserMessage, AssistantMessage][] => {
  const rounds: [UserMessage, AssistantMessage][] = []
  for (let i = 0; i + 1 < history.length; i++) {
    const [user, reply] = [history[i], history[i + 1]]
    if (user.role === 'user' && isUsableReply(reply)) {
      rounds.push([user, reply])
      i++
    }
  }
  return rounds
}
