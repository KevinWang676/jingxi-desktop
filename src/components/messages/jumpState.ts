import { create } from 'zustand'
import { selectSession, useChatStore } from '../../services/chat/store.js'

/**
 * 「跳到这条消息」：从别处（快速切换面板的搜索结果、记忆的出处）打开一段对话并滚到指定的消息，
 * 消息短暂高亮一下。对话还没读进来、消息不在页面里（长对话只渲染视口附近的消息）都没关系：
 * 消息列表读到这里的目标后，自己把它放进页面、滚过去，再调用 clearJump。
 */
export type JumpTarget = {
  sessionId: string
  /** 每次请求递增：连续两次跳到同一条消息也会再滚一次、再亮一次 */
  nonce: number
} & (
  | { messageId: string }
  /** 记忆的出处：记下（或改写）这条记忆的那条回答。对话读进来之后才知道是哪一条，由消息列表去找 */
  | { memoryId: string }
)

export const useJump = create<{ target: JumpTarget | null }>(() => ({ target: null }))

let nonce = 0

const request = (target: JumpTarget) => {
  useJump.setState({ target })
  // 已经是当前对话时也走一遍：盖在对话上的记忆页、日记页随之让开
  selectSession(target.sessionId)
  // 对话不存在（已删除）或正在导入历史时打不开：不留下悬着的目标
  if (useChatStore.getState().activeId !== target.sessionId) {
    useJump.setState({ target: null })
  }
}

/** 打开 sessionId 这段对话（不是当前对话时），滚到 messageId 这条消息并高亮 */
export const jumpToMessage = (sessionId: string, messageId: string) => {
  nonce += 1
  request({ sessionId, messageId, nonce })
}

/** 打开 sessionId 这段对话，滚到记下 memoryId 这条记忆的回答；对话里找不到时停在对话末尾 */
export const jumpToMemorySource = (sessionId: string, memoryId: string) => {
  nonce += 1
  request({ sessionId, memoryId, nonce })
}

/** 消息列表处理完（或发现目标不存在）之后清掉，避免之后重新进入这段对话时又跳一次 */
export const clearJump = (target: JumpTarget) => {
  if (useJump.getState().target === target) {
    useJump.setState({ target: null })
  }
}
