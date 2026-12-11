import type { Message, Session } from './types.js'

/** 将线性消息列表规范化为单分支，保留消息 ID、内容及时间。 */
export const normalizeSession = (session: Session): Session =>
  session.rootMessageId !== undefined
    ? session
    : {
        ...session,
        rootMessageId: session.messages[0]?.id ?? null,
        messages: session.messages.map((message, index, messages) => ({
          ...message,
          parentId: messages[index - 1]?.id ?? null,
          selectedChildId: messages[index + 1]?.id,
        })),
      }

/** 展示内容与请求上下文共用当前选中的分支路径。 */
export const getVisibleMessages = (session: Session): Message[] => {
  if (session.rootMessageId === undefined) {
    return session.messages
  }
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  const path: Message[] = []
  let id = session.rootMessageId
  while (id) {
    const message = byId.get(id)
    if (!message) {
      break
    }
    path.push(message)
    byId.delete(id)
    id = message.selectedChildId ?? null
  }
  return path
}

export type MessageVersions = { ids: string[]; index: number }

/** 一次遍历收集兄弟版本；版本列表未变化时复用旧对象与索引，避免流式正文更新重绘历史消息。 */
export const buildMessageVersions = (
  session: Session,
  previous: ReadonlyMap<string, MessageVersions>
): ReadonlyMap<string, MessageVersions> => {
  const groups = new Map<string | null | undefined, string[]>()
  for (const message of session.messages) {
    const key = session.rootMessageId === undefined ? message.id : message.parentId
    const ids = groups.get(key)
    if (ids) {
      ids.push(message.id)
    } else {
      groups.set(key, [message.id])
    }
  }

  const versions = new Map<string, MessageVersions>()
  let unchanged = previous.size === session.messages.length
  for (const ids of groups.values()) {
    const cachedIds = previous.get(ids[0])?.ids
    const stableIds =
      cachedIds?.length === ids.length && ids.every((id, index) => id === cachedIds[index])
        ? cachedIds
        : ids
    ids.forEach((id, index) => {
      const cached = previous.get(id)
      const version =
        cached?.ids === stableIds && cached.index === index ? cached : { ids: stableIds, index }
      versions.set(id, version)
      if (version !== cached) {
        unchanged = false
      }
    })
  }
  return unchanged ? previous : versions
}

/**
 * 让某条消息出现在当前显示的路径上，需要依次切换到的版本（自上而下）。
 * 已经在路径上时返回空数组；对话里没有这条消息时返回 null。
 */
export const versionsToReveal = (session: Session, messageId: string): string[] | null => {
  if (session.rootMessageId === undefined) {
    return session.messages.some((message) => message.id === messageId) ? [] : null
  }
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  if (!byId.has(messageId)) {
    return null
  }
  const visible = new Set(getVisibleMessages(session).map((message) => message.id))
  const chain: string[] = []
  const seen = new Set<string>()
  for (let id: string | null | undefined = messageId; id && !seen.has(id); ) {
    seen.add(id)
    if (visible.has(id)) {
      break
    }
    chain.push(id)
    id = byId.get(id)?.parentId
  }
  return chain.reverse()
}

/**
 * 一条记忆在这段对话里的出处：最后一条记下或改写了它（且没有被撤销）的回答，「记忆已更新」就标在那条下面。
 * 当前显示的路径上的优先，其次是别的回答版本里的；找不到时返回 null。
 */
export const findMemorySource = (session: Session, memoryId: string): string | null => {
  const touches = (message: Message) =>
    message.role === 'assistant' &&
    !message.memoryUndone &&
    (message.memory ?? []).some(
      (change) => change.id === memoryId && (change.op === 'add' || change.op === 'update')
    )
  const visible = getVisibleMessages(session)
  for (let index = visible.length - 1; index >= 0; index -= 1) {
    const message = visible[index] as Message
    if (touches(message)) {
      return message.id
    }
  }
  for (let index = session.messages.length - 1; index >= 0; index -= 1) {
    const message = session.messages[index] as Message
    if (touches(message)) {
      return message.id
    }
  }
  return null
}

/** 新消息挂在指定父节点下，并选择新分支；原节点与其后续对话保持不变。 */
export const appendBranch = (
  original: Session,
  parentId: string | null,
  messages: Message[]
): Session => {
  const session = normalizeSession(original)
  const first = messages[0]
  if (!first) {
    return session
  }
  return {
    ...session,
    rootMessageId: parentId === null ? first.id : session.rootMessageId,
    messages: [
      ...session.messages.map((message) =>
        message.id === parentId ? { ...message, selectedChildId: first.id } : message
      ),
      ...messages.map((message, index) => ({
        ...message,
        parentId: messages[index - 1]?.id ?? parentId,
        selectedChildId: messages[index + 1]?.id,
      })),
    ],
  }
}

/** 仅允许切换当前路径上某一节点的兄弟版本，恢复该版本已选中的后续分支。 */
export const selectVersion = (original: Session, messageId: string): Session => {
  const session = normalizeSession(original)
  const message = session.messages.find((item) => item.id === messageId)
  if (!message || !getVisibleMessages(session).some((item) => item.parentId === message.parentId)) {
    return original
  }
  return {
    ...session,
    rootMessageId: message.parentId === null ? message.id : session.rootMessageId,
    messages: session.messages.map((item) =>
      item.id === message.parentId ? { ...item, selectedChildId: message.id } : item
    ),
  }
}

/**
 * 删除当前路径上的一轮对话：这条提问、它的所有回答版本，以及非当前回答版本之后的对话。
 * 当前回答之后的对话接到这轮之前，对话照常连贯。返回新的会话与被删除的消息；不是提问时返回 null。
 */
export const removeExchange = (
  original: Session,
  questionId: string
): { session: Session; removed: Message[] } | null => {
  const session = normalizeSession(original)
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  const question = byId.get(questionId)
  if (question?.role !== 'user') {
    return null
  }
  const childrenOf = (id: string) => session.messages.filter((message) => message.parentId === id)
  const replies = childrenOf(question.id)
  const kept = question.selectedChildId ? byId.get(question.selectedChildId) : undefined
  const followers = kept ? childrenOf(kept.id) : []
  const removed = new Set<string>([question.id, ...replies.map((reply) => reply.id)])
  const pending = replies.filter((reply) => reply.id !== kept?.id).map((reply) => reply.id)
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    for (const child of childrenOf(id)) {
      removed.add(child.id)
      pending.push(child.id)
    }
  }
  const parentId = question.parentId ?? null
  const followerIds = new Set(followers.map((message) => message.id))
  const siblings = session.messages.filter(
    (message) =>
      (message.parentId ?? null) === parentId &&
      message.id !== question.id &&
      !removed.has(message.id)
  )
  // 接着显示原来这轮之后的对话；没有后续时显示同一位置的其他提问版本。
  const next =
    (kept?.selectedChildId && followerIds.has(kept.selectedChildId)
      ? kept.selectedChildId
      : followers.at(-1)?.id) ?? siblings.at(-1)?.id
  return {
    removed: session.messages.filter((message) => removed.has(message.id)),
    session: {
      ...session,
      rootMessageId:
        parentId === null && session.rootMessageId === question.id
          ? (next ?? null)
          : session.rootMessageId,
      messages: session.messages.flatMap((message) => {
        if (removed.has(message.id)) {
          return []
        }
        if (followerIds.has(message.id)) {
          return [{ ...message, parentId }]
        }
        if (message.id === parentId && message.selectedChildId === question.id) {
          return [{ ...message, selectedChildId: next }]
        }
        return [message]
      }),
    },
  }
}
