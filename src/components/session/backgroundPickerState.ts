import { create } from 'zustand'

/**
 * 「聊天背景」的选择框开在哪段对话上。入口在边栏里每段对话的「⋯」菜单：先打开那段对话，再在它上面弹出选择框
 * （对话页手里才有完整的会话，列表里只有摘要）。
 */
export const useBackgroundPicker = create<{ sessionId: string | null }>(() => ({ sessionId: null }))

export const openBackgroundPicker = (sessionId: string) =>
  useBackgroundPicker.setState({ sessionId })

export const closeBackgroundPicker = () => useBackgroundPicker.setState({ sessionId: null })
