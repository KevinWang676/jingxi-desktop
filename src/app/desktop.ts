import { desktop } from '../services/desktop.js'
import { flushCharacters } from '../services/characters/store.js'
import { flushChats, newChat } from '../services/chat/store.js'
import { stopDaily } from '../services/daily/index.js'
import { flushDiary } from '../services/diary/store.js'
import { useSettings } from '../services/settings.js'
import { toggleProfilePanel } from '../components/characters/profilePanelState.js'
import { openSettings } from '../components/settings/settingsDialogState.js'
import { toggleQuickSwitcher } from '../components/switcher/quickSwitcherState.js'
import { getAppliedTheme, onThemeApplied } from './theme.js'

/**
 * 接入桌面应用的原生部分：窗口按钮的避让、菜单命令、原生界面的深浅色与语言，
 * 以及关闭窗口前的落盘。在浏览器中运行时不做任何事。
 */
export const setupDesktop = () => {
  if (!desktop) {
    return
  }
  const { classList } = document.body
  classList.add('desktop', `platform-${desktop.platform}`)
  desktop.onFullscreen((fullscreen) => classList.toggle('fullscreen', fullscreen))

  const syncAppearance = () => {
    const { themePreference, locale } = useSettings.getState()
    desktop?.setAppearance({ theme: getAppliedTheme(), preference: themePreference, locale })
  }
  syncAppearance()
  onThemeApplied(syncAppearance)
  useSettings.subscribe((state, previous) => {
    if (state.locale !== previous.locale) {
      syncAppearance()
    }
  })

  desktop.onCommand((command) => {
    if (command === 'new-chat') {
      newChat()
    } else if (command === 'profile') {
      toggleProfilePanel()
    } else if (command === 'quick-switcher') {
      toggleQuickSwitcher()
    } else {
      openSettings('general')
    }
  })
  // 关闭窗口前把对话、记忆与角色档案都写完
  desktop.onBeforeClose(async () => {
    // 做到一半的每日任务中止，下次启动重做
    stopDaily()
    await flushChats()
    await flushCharacters()
    // 写到一半的日记中止（下次启动重做），已经写好的等它落盘
    await flushDiary()
  })
}
