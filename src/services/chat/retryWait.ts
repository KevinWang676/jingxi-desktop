import { create } from 'zustand'

/**
 * 正在等服务端腾出位置的回答（服务满载或限流，带 Retry-After，见 agent.ts）：界面据此显示「排队中…」。
 * 只在内存里，不随对话保存；回答结束时一定清掉。
 */
export const useRetryWait = create<{ waiting: ReadonlySet<string> }>(() => ({ waiting: new Set() }))

export const setRetryWait = (replyId: string, waiting: boolean) => {
  useRetryWait.setState((state) => {
    const current = state.waiting
    if (current.has(replyId) === waiting) {
      return state
    }
    const next = new Set(current)
    if (waiting) {
      next.add(replyId)
    } else {
      next.delete(replyId)
    }
    return { waiting: next }
  })
}

export const useIsWaitingForRetry = (replyId: string) =>
  useRetryWait((state) => state.waiting.has(replyId))
