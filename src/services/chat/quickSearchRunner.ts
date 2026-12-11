import {
  QUICK_LIMITS,
  searchMessages,
  toMessageEntries,
  type MessageEntry,
  type MessageResult,
} from './quickSearch.js'
import type { Session, SessionSummary } from './types.js'

/**
 * 在聊过的话里找：一段一段地读对话文件、摘出文字来比对，每读一段就让出主线程，
 * 找够了、输入变了或面板关了就停。读出来的对话不放进对话缓存（那里只留最近打开的几段），
 * 只在这次打开面板期间留一份摘好的文字，再打几个字不用重读文件。
 */

type Loader = (id: string) => Promise<Session | undefined> | Session | undefined

export type MessageSearcher = {
  /**
   * 开始一轮搜索；上一轮自动作废。每找到新的结果就调用 onUpdate（done 为 true 表示这一轮结束）。
   * sessions 按从新到旧传入。
   */
  search: (
    terms: readonly string[],
    sessions: readonly SessionSummary[],
    onUpdate: (results: MessageResult[], done: boolean) => void
  ) => void
  /** 作废正在进行的搜索 */
  cancel: () => void
  /** 面板关闭：作废搜索并释放摘好的文字 */
  dispose: () => void
}

/** 每处理这么久就让出一次主线程（毫秒） */
const SLICE_MS = 8

const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

export const createMessageSearcher = (
  load: Loader,
  now: () => number = () => performance.now()
): MessageSearcher => {
  /** 对话 ID → 摘好的文字；updatedAt 变了（又聊了几句）就重读 */
  const texts = new Map<string, { updatedAt: number; entries: MessageEntry[] }>()
  let run = 0

  const entriesOf = async (session: SessionSummary): Promise<MessageEntry[]> => {
    const cached = texts.get(session.id)
    if (cached && cached.updatedAt === session.updatedAt) {
      return cached.entries
    }
    let loaded: Session | undefined
    try {
      loaded = await load(session.id)
    } catch {
      loaded = undefined
    }
    const entries = loaded ? toMessageEntries(loaded) : []
    texts.set(session.id, { updatedAt: session.updatedAt, entries })
    return entries
  }

  return {
    search: (terms, sessions, onUpdate) => {
      const current = (run += 1)
      if (terms.length === 0) {
        onUpdate([], true)
        return
      }
      void (async () => {
        const results: MessageResult[] = []
        let sliceStart = now()
        for (const session of sessions) {
          const entries = await entriesOf(session)
          if (current !== run) {
            return
          }
          const found = searchMessages(session, entries, terms)
          if (found.length > 0) {
            results.push(...found.slice(0, QUICK_LIMITS.messages - results.length))
            onUpdate([...results], false)
            if (results.length >= QUICK_LIMITS.messages) {
              break
            }
          }
          if (now() - sliceStart >= SLICE_MS) {
            await pause()
            if (current !== run) {
              return
            }
            sliceStart = now()
          }
        }
        if (current === run) {
          onUpdate(results, true)
        }
      })()
    },
    cancel: () => {
      run += 1
    },
    dispose: () => {
      run += 1
      texts.clear()
    },
  }
}
