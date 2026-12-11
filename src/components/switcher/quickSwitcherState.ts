import { create } from 'zustand'
import { useBuilder } from '../../services/characters/builder/session.js'
import { useChatStore } from '../../services/chat/store.js'

/** 快速切换面板（⌘K / Ctrl+K）是否打开 */
export const useQuickSwitcher = create<{ open: boolean }>(() => ({ open: false }))

/**
 * 能不能打开：对话还没读入、正在导入历史时没有可切换的东西；
 * 「新角色」页面占着对话区时也不打开——切走会丢下正在做的角色，那里有自己的取消。
 */
const available = () => {
  const { ready, importingHistory } = useChatStore.getState()
  return ready && !importingHistory && useBuilder.getState().view === 'closed'
}

export const openQuickSwitcher = () => {
  if (available()) {
    useQuickSwitcher.setState({ open: true })
  }
}

export const closeQuickSwitcher = () => useQuickSwitcher.setState({ open: false })

export const toggleQuickSwitcher = () =>
  useQuickSwitcher.getState().open ? closeQuickSwitcher() : openQuickSwitcher()
