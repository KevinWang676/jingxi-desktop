import type { AssistantMessage, Message, Session, UserMessage } from './types.js'

/**
 * 一段对话里哪些轮次还没有提炼过记忆。只做纯计算：沿当前显示的分支，从上次处理到的回答之后取每一轮。
 */

export type MemoryPair = {
  pair: [UserMessage, AssistantMessage]
  /** 提问在当前分支上的位置 */
  index: number
}

/** 当前分支上已经结束（正常结束或被停止）的每一轮提问与回答 */
export const completedPairs = (path: Message[]): MemoryPair[] => {
  const pairs: MemoryPair[] = []
  for (let index = 0; index + 1 < path.length; index++) {
    const [user, reply] = [path[index], path[index + 1]]
    if (
      user.role === 'user' &&
      reply.role === 'assistant' &&
      (reply.status === 'done' || reply.status === 'stopped')
    ) {
      pairs.push({ pair: [user, reply], index })
      index++
    }
  }
  return pairs
}

/**
 * 上次处理到的回答在当前分支上的位置；从未处理过时为 -1。
 * 它不在当前分支上时（之后切换过版本、重新生成过），沿它的父链往上找到与当前分支交汇的那条消息：
 * 交汇之前的内容已经处理过，之后的才是新的。
 */
export const cursorIndex = (session: Session, path: Message[]): number => {
  if (session.memoryCursor === undefined) {
    return -1
  }
  const onPath = new Map(path.map((message, index) => [message.id, index]))
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  let id: string | null | undefined = session.memoryCursor
  // 步数上限防止损坏的父链形成环
  for (let steps = 0; id !== undefined && id !== null && steps <= byId.size; steps++) {
    const index = onPath.get(id)
    if (index !== undefined) {
      return index
    }
    id = byId.get(id)?.parentId
  }
  return -1
}

/**
 * 还没提炼的轮次，以及紧挨在前面、已经处理过的几轮（帮助理解上下文）。
 * since 之前发出的提问一概不算（既不提炼，也不作上下文）：那是自动记忆关着的时候说的，
 * 重新打开自动记忆时不回头去学（相当于把每段对话的进度都推到了打开的那一刻）。
 */
export const pendingPairs = (
  session: Session,
  path: Message[],
  contextRounds = 2,
  since = 0
): { pending: MemoryPair[]; context: MemoryPair[] } => {
  const pairs = completedPairs(path).filter(({ pair }) => pair[0].createdAt >= since)
  const cursor = cursorIndex(session, path)
  const pending = pairs.filter(({ index }) => index > cursor)
  const first = pending[0]?.index ?? Number.POSITIVE_INFINITY
  return {
    pending,
    context: pairs.filter(({ index }) => index < first).slice(-contextRounds),
  }
}
