import { create } from 'zustand'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { lastUserMessageId } from '../../services/chat/editLast.js'
import { useChatStore } from '../../services/chat/store.js'

/**
 * 「编辑上一条」：在空的输入框里按 ↑，最后一条自己说的话进入编辑状态。
 * 输入框写下请求，那条消息读到后打开编辑框；两边不直接认识对方。
 */
export const useEditRequest = create<{
  request: { messageId: string; nonce: number } | null
}>(() => ({ request: null }))

let nonce = 0

/** 请这段对话里最后一条用户消息进入编辑状态；对话没有读入、正在生成或还没有用户消息时什么也不做。返回是否发出了请求 */
export const requestEditLast = (sessionId: string): boolean => {
  const { sessionCache, streaming } = useChatStore.getState()
  const session = Object.hasOwn(sessionCache, sessionId) ? sessionCache[sessionId] : undefined
  if (!session || Object.hasOwn(streaming, sessionId)) {
    return false
  }
  const messageId = lastUserMessageId(getVisibleMessages(session))
  if (!messageId) {
    return false
  }
  nonce += 1
  useEditRequest.setState({ request: { messageId, nonce } })
  return true
}

export const clearEditRequest = () => useEditRequest.setState({ request: null })

/** 把焦点还给对话的输入框（编辑完或取消之后） */
export const focusChatInput = () => {
  document.querySelector<HTMLTextAreaElement>('textarea[data-chat-input]')?.focus({
    preventScroll: true,
  })
}
