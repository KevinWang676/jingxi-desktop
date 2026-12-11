import type { KeyboardEvent } from 'react'
import { create } from 'zustand'
import { panelOverlayQuery } from '../../app/viewport.js'
import type { Source } from '../../services/chat/view.js'

/** 右侧「搜索结果」面板：同一入口再次点击收起，换入口时替换内容 */
type SearchPanelState = {
  /** 打开面板的入口，用于判断再次点击是否收起 */
  entry: string | null
  sources: Source[]
}

export const useSearchPanel = create<SearchPanelState>(() => ({ entry: null, sources: [] }))

export const toggleSearchPanel = (entry: string, sources: Source[]) =>
  useSearchPanel.setState((state) =>
    state.entry === entry ? { entry: null, sources: [] } : { entry, sources }
  )

export const closeSearchPanel = () => useSearchPanel.setState({ entry: null, sources: [] })

// 窗口从宽拉窄时，并排的面板不该突然变成一层盖住对话的浮层：和角色档案一样先收起来
panelOverlayQuery.addEventListener('change', (event) => {
  if (event.matches && useSearchPanel.getState().entry !== null) {
    closeSearchPanel()
  }
})

/**
 * 打开面板的按钮上按 Esc：收起面板（并排显示时焦点还在按钮上，面板自己收不到这个 Esc）。
 * 标记为已处理，同一下 Esc 不再去停朗读或正在生成的回答。
 */
export const closeSearchOnEscape = (event: KeyboardEvent) => {
  if (
    event.key === 'Escape' &&
    !event.defaultPrevented &&
    !event.nativeEvent.isComposing &&
    useSearchPanel.getState().entry !== null
  ) {
    event.preventDefault()
    closeSearchPanel()
  }
}
