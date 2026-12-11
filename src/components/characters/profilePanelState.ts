import { create } from 'zustand'
import { panelOverlayQuery } from '../../app/viewport.js'
import { readLocal, writeLocal } from '../../services/localStore.js'
import { closeSearchPanel } from '../search/searchPanelState.js'

/** 角色档案面板的分页：档案 / 声音 / 我们之间 / 设置 */
export type ProfileTab = 'card' | 'voice' | 'memory' | 'settings'

const OPEN_KEY = 'jingxi:profile-open'

/**
 * 右侧的「角色档案」面板：点标题栏的角色信息或按 ⌘I / Ctrl+I 开合，记住上次是否打开。
 * 与「搜索结果」面板共用右侧的位置，同一时间只显示一个（搜索结果优先，见 App.tsx）。
 * 窄窗口里面板盖在页面上：启动时不自动打开，免得一打开应用对话就被挡住。
 */
export const useProfilePanel = create(() => ({
  open: readLocal(OPEN_KEY) === 'true' && !panelOverlayQuery.matches,
  tab: 'card' as ProfileTab,
}))

const setOpen = (open: boolean) => {
  writeLocal(OPEN_KEY, String(open))
  useProfilePanel.setState({ open })
}

// 窗口从宽拉窄时，原来并排的面板不该突然变成一层盖住对话的浮层：先收起来。
// 只收起这一次，不改记下的偏好，下次在宽窗口里启动仍按上次打开
panelOverlayQuery.addEventListener('change', (event) => {
  if (event.matches && useProfilePanel.getState().open) {
    useProfilePanel.setState({ open: false })
  }
})

/** 打开档案面板。没有指定分页时从「档案」看起：上次停在哪一页，和这次想看什么没有关系 */
export const openProfilePanel = (tab?: ProfileTab) => {
  // 档案面板打开时收起搜索结果，两者不同时出现
  closeSearchPanel()
  if (tab || !useProfilePanel.getState().open) {
    useProfilePanel.setState({ tab: tab ?? 'card' })
  }
  setOpen(true)
}

export const closeProfilePanel = () => setOpen(false)

export const toggleProfilePanel = () =>
  useProfilePanel.getState().open ? closeProfilePanel() : openProfilePanel()

export const setProfileTab = (tab: ProfileTab) => useProfilePanel.setState({ tab })
