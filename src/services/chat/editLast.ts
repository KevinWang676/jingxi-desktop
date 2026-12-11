import type { Message } from './types.js'

/**
 * 「编辑上一条」的判断，只做纯计算：在空的输入框里按 ↑，最后一条自己说的话进入编辑状态。
 * 界面上的接线在 components/messages/editRequestState.ts。
 */

/** 当前显示的这条分支上，最后一条用户消息的 ID；没有时为 null。纯函数。 */
export const lastUserMessageId = (
  messages: readonly Pick<Message, 'id' | 'role'>[]
): string | null => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role === 'user') {
      return message.id
    }
  }
  return null
}

/**
 * ↑ 键该不该用来编辑上一条：输入框是空的（没有文字也没有附件）、没有按着修饰键、不在输入法选字、对话没在生成。
 * 输入框是空的，光标自然就在开头。纯函数。
 */
export const shouldEditLast = (state: {
  key: string
  modified: boolean
  composing: boolean
  text: string
  attachments: number
  streaming: boolean
}): boolean =>
  state.key === 'ArrowUp' &&
  !state.modified &&
  !state.composing &&
  state.text === '' &&
  state.attachments === 0 &&
  !state.streaming
