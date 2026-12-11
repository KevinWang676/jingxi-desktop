import { create } from 'zustand'
import { isProviderReady } from '../../services/providers.js'

/** 设置弹窗的分组：通用设置 / 密钥与服务 / 外观 / 数据管理（记忆有自己的一页，不在这里） */
export type SettingsSection = 'general' | 'keys' | 'appearance' | 'data'

/** 设置弹窗：侧边栏底部、密钥失效时的提示、首次启动页都可以打开；section 为打开时选中的分组 */
export const useSettingsDialog = create(() => ({
  open: false,
  section: 'general' as SettingsSection,
  /** 打开后直接进入「添加模型服务」（首次启动页的「使用其他模型服务」）；表单打开后复位 */
  addProvider: false,
}))

export const openSettings = (section: SettingsSection, options: { addProvider?: boolean } = {}) =>
  useSettingsDialog.setState({ open: true, section, addProvider: options.addProvider ?? false })

export const closeSettings = () => useSettingsDialog.setState({ open: false })

/** 当前模型服务还不能用（选中了鲸喜服务却没有密钥）时打开设置的「密钥与服务」，返回是否可用 */
export const ensureProvider = () => {
  if (isProviderReady()) {
    return true
  }
  openSettings('keys')
  return false
}
