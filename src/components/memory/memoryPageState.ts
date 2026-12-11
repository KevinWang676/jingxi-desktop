import { create } from 'zustand'
import { useBuilder } from '../../services/characters/builder/session.js'
import { onChatNavigate } from '../../services/chat/store.js'
import { dismissMemoryIntro } from '../../services/memory/store.js'

/**
 * 「记忆」页：占据对话区的一整页，从边栏底部进入。tab 是当前看的范围（'shared' 为「关于你」，其余为角色 ID）。
 * 用户去了某段对话或新对话页时自动关闭。
 */
export const useMemoryPage = create(() => ({
  open: false,
  tab: 'shared',
}))

export const openMemoryPage = (tab?: string) => {
  useMemoryPage.setState(tab === undefined ? { open: true } : { open: true, tab })
  // 看到记忆页，就不再需要「记住了 N 件事」的提示
  dismissMemoryIntro()
}

export const closeMemoryPage = () => useMemoryPage.setState({ open: false })

export const setMemoryTab = (tab: string) => useMemoryPage.setState({ tab })

onChatNavigate(closeMemoryPage)

// 「新角色」页面也占据对话区：它一打开，记忆页就让开（否则会盖在它上面）
useBuilder.subscribe((state, previous) => {
  if (state.view !== 'closed' && previous.view === 'closed') {
    closeMemoryPage()
  }
})
