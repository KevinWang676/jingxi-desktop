/**
 * Esc 的先后顺序，一次只做一件事：
 *   1. 关掉最上面的一层（菜单、下拉、弹窗、快速切换），或退出正在编辑的小输入框——这些由各自的组件处理；
 *   2. 没有可关的，就停下正在朗读的声音；
 *   3. 也没有声音，就停下正在生成的回答。
 * 这里只做判断（纯函数），真正去停的是 components/voice/VoiceHost.tsx 里挂的监听。
 */

export type EscapeContext = {
  /** 事件已被别处用掉（preventDefault） */
  defaultPrevented: boolean
  /** 输入法正在选字：Esc 是取消选字 */
  composing: boolean
  /** 有打开着的菜单、下拉或模态弹窗：这一下 Esc 归它 */
  overlayOpen: boolean
  /** 焦点在对话输入框以外的输入框里（改标题、编辑消息、档案里的字段）：这一下 Esc 是退出编辑 */
  inEditor: boolean
  /** 正在朗读（含准备中、已暂停） */
  speaking: boolean
  /** 当前对话正在生成回答 */
  streaming: boolean
}

export type EscapeAction = 'none' | 'stop-speech' | 'stop-reply'

export const escapeAction = (context: EscapeContext): EscapeAction => {
  if (context.defaultPrevented || context.composing || context.overlayOpen || context.inEditor) {
    return 'none'
  }
  if (context.speaking) {
    return 'stop-speech'
  }
  return context.streaming ? 'stop-reply' : 'none'
}
