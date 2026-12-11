import clsx from 'clsx'
import { useEffect } from 'react'
import { useTranslate } from '../i18n/index.js'
import { useBuilder } from '../services/characters/builder/session.js'
import { initCharacters, useCharacters } from '../services/characters/store.js'
import { refreshKeyStatus } from '../services/keyStatus.js'
import { useNeedsOnboarding } from '../services/providers.js'
import { useSettings } from '../services/settings.js'
import { useIsMobile, useMobileViewport, usePreventPageScroll } from './viewport.js'
import {
  bindChatPersistence,
  initChat,
  onChatNotice,
  retrySaveSessions,
  selectSession,
  useChatStore,
} from '../services/chat/store.js'
import { CharacterBuilder } from '../components/characters/builder/CharacterBuilder.js'
import { CharacterRail } from '../components/characters/CharacterRail.js'
import { ProfilePanel } from '../components/characters/ProfilePanel.js'
import { toggleProfilePanel, useProfilePanel } from '../components/characters/profilePanelState.js'
import { KeyLinkDialog } from '../components/onboarding/KeyLinkDialog.js'
import { NoticeBanner } from '../components/onboarding/NoticeBanner.js'
import { Onboarding } from '../components/onboarding/Onboarding.js'
import { SearchPanel } from '../components/search/SearchPanel.js'
import { closeSearchPanel, useSearchPanel } from '../components/search/searchPanelState.js'
import { ChatSkeleton } from '../components/session/ChatSkeleton.js'
import { SessionView } from '../components/session/SessionView.js'
import { MobileHeader } from '../components/session/MobileHeader.js'
import { Welcome } from '../components/session/Welcome.js'
import { initMemory } from '../services/memory/store.js'
import { startDaily } from '../services/daily/index.js'
import { MemoryPage } from '../components/memory/MemoryPage.js'
import { useMemoryPage } from '../components/memory/memoryPageState.js'
import { BreakBanner } from '../components/care/BreakBanner.js'
import { DiaryPage } from '../components/diary/DiaryPage.js'
import { useDiaryPage } from '../components/diary/diaryPageState.js'
import { initDiary } from '../services/diary/store.js'
import { SettingsDialog } from '../components/settings/SettingsDialog.js'
import { QuickSwitcher } from '../components/switcher/QuickSwitcher.js'
import { VoiceHost } from '../components/voice/VoiceHost.js'
import { Wallpaper } from '../components/background/Wallpaper.js'
import { initBackgrounds } from '../services/backgrounds.js'
import { desktop } from '../services/desktop.js'
import { Toast } from '../components/base/Toast.js'
import { showToast } from '../components/base/toastState.js'
import { Button } from '../components/base/Button.js'
import { CollapsedSider } from '../components/sider/CollapsedSider.js'
import { closeMobileSider } from '../components/sider/mobileSiderState.js'
import { MobileSider, Sider } from '../components/sider/Sider.js'
import styles from './App.module.css'

/**
 * 整个窗口从左到右：角色栏（64px）→ 选中角色的对话列表 → 对话 → 右侧面板（角色档案或搜索结果，同时只有一个）。
 * 窄窗口里角色栏与对话列表收进抽屉，右侧面板铺满。还没有任何可用的模型服务时，先显示首次启动页。
 */
export const App = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const locale = useSettings((state) => state.locale)
  // 移动端侧边栏以独立抽屉管理开合状态
  const siderCollapsed = useSettings((state) => state.siderCollapsed) && !isMobile
  // 对话按角色归类：角色档案读入之后才算准备好，否则别的角色的对话会先闪到鲸喜名下
  const chatReady = useChatStore((state) => state.ready)
  const charactersReady = useCharacters((state) => state.ready)
  const ready = chatReady && charactersReady
  const needsOnboarding = useNeedsOnboarding()
  const searchOpen = useSearchPanel((state) => state.entry !== null)
  const profileOpen = useProfilePanel((state) => state.open)
  const memoryOpen = useMemoryPage((state) => state.open)
  const diaryOpen = useDiaryPage((state) => state.open)
  // 「新角色」页面打开时占据对话区
  const building = useBuilder((state) => state.view !== 'closed')
  const initError = useChatStore((state) => state.initError)
  const saveError = useChatStore((state) => Object.values(state.sessionSaveErrors).some(Boolean))
  const importingHistory = useChatStore((state) => state.importingHistory)
  const session = useChatStore((state) =>
    state.activeId !== null && Object.hasOwn(state.sessionCache, state.activeId)
      ? state.sessionCache[state.activeId]
      : undefined
  )
  const sessionLoadError = useChatStore((state) =>
    state.activeId === null ? false : state.sessionLoadErrors[state.activeId] === true
  )
  const frameRef = useMobileViewport(isMobile)
  const streaming = useChatStore((state) =>
    state.activeId === null ? false : Object.hasOwn(state.streaming, state.activeId)
  )
  const activeId = useChatStore((state) => state.activeId)

  usePreventPageScroll(isMobile)

  // 首次启动页盖住整个窗口时，后面的应用不能被 Tab 走到、也不被读屏读到；
  // 它消失后焦点落到输入框上，可以直接开口说第一句话（设置弹窗还开着时不抢它的焦点）
  useEffect(() => {
    const frame = frameRef.current
    if (!needsOnboarding || !frame) {
      return
    }
    frame.inert = true
    return () => {
      frame.inert = false
      if (!document.querySelector('[role="dialog"][aria-modal="true"]')) {
        document.querySelector<HTMLElement>('[data-chat-input]')?.focus({ preventScroll: true })
      }
    }
  }, [needsOnboarding, frameRef])

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  // 文件数、存储空间达到上限时，附件上只显示「上传失败」，原因用 toast 说明
  useEffect(() => onChatNotice(showToast), [])
  useEffect(bindChatPersistence, [])

  // 搜索结果面板只属于当前会话
  useEffect(closeSearchPanel, [activeId])
  // 移动端选中会话、切换布局后收起抽屉
  useEffect(closeMobileSider, [activeId, isMobile])

  useEffect(() => {
    void initCharacters()
    void initChat()
    void initBackgrounds()
    void initMemory()
    // 日记：读入已有的篇目；它的每日任务排在整理记忆之后（见 services/diary/store.ts）
    void initDiary()
    // 每日任务（整理记忆）：启动后稍等片刻补做错过的日子，之后每到凌晨 4 点执行
    startDaily()
    // 启动时查一次鲸喜密钥的状态：当日用量，以及服务端的通知
    void refreshKeyStatus(true)
  }, [])

  // 浏览器里（开发调试）没有原生菜单：⌘I / Ctrl+I 在这里处理；桌面应用由菜单的快捷键触发
  useEffect(() => {
    if (desktop) {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'i') {
        event.preventDefault()
        toggleProfilePanel()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <>
      <div ref={frameRef} className={styles.frame}>
        <Wallpaper hidden={building || ((memoryOpen || diaryOpen) && ready)} />
        {desktop ? <div className={styles.dragStrip} /> : null}
        {isMobile ? (
          <MobileSider />
        ) : (
          <>
            <CharacterRail />
            <Sider collapsed={siderCollapsed} />
          </>
        )}
        <main className={clsx(styles.main, !isMobile && styles.besideRail)}>
          <NoticeBanner />
          <BreakBanner />
          {saveError ? (
            <div className={clsx('jx-banner jx-banner-danger', styles.saveError)} role="alert">
              <span>{t('sessionSaveFailed')}</span>
              <Button
                variant="outlined"
                size="s"
                disabled={importingHistory}
                onClick={retrySaveSessions}
              >
                {t('retry')}
              </Button>
            </div>
          ) : null}
          <div className={styles.content}>
            {siderCollapsed ? <CollapsedSider /> : null}
            {!ready || (activeId !== null && !session) ? (
              <div className={styles.loadingView}>
                {isMobile ? <MobileHeader /> : null}
                {(!ready ? initError : sessionLoadError) ? null : <ChatSkeleton />}
                <div
                  className={styles.loadingState}
                  role="status"
                  aria-live="polite"
                  hidden={!(!ready ? initError : sessionLoadError)}
                >
                  <span>
                    {(!ready ? initError : sessionLoadError)
                      ? t(!ready ? 'sessionListLoadFailed' : 'sessionLoadFailed')
                      : null}
                  </span>
                  {(!ready ? initError : sessionLoadError) ? (
                    <Button
                      variant="outlined"
                      size="m"
                      onClick={() => {
                        if (!ready) {
                          void initChat()
                        } else if (activeId !== null) {
                          selectSession(activeId)
                        }
                      }}
                    >
                      {t('retry')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : building ? (
              <CharacterBuilder siderCollapsed={siderCollapsed} />
            ) : session ? (
              <SessionView
                session={session}
                streaming={streaming}
                siderCollapsed={siderCollapsed}
              />
            ) : (
              <Welcome siderCollapsed={siderCollapsed} />
            )}
            {/* 「记忆」页盖在对话区上；去任何一段对话或新对话页时自动让开 */}
            {memoryOpen && ready ? <MemoryPage siderCollapsed={siderCollapsed} /> : null}
            {/* 「日记」页同样盖在对话区上，和记忆页互相让开 */}
            {diaryOpen && ready ? <DiaryPage siderCollapsed={siderCollapsed} /> : null}
          </div>
        </main>
        {/* 右侧同一时间只有一个面板：搜索结果打开时暂时盖住角色档案，关掉后档案回来 */}
        {/* 「新角色」页面打开时不显示档案面板：那是另一个角色的档案，摆在旁边容易看混 */}
        {searchOpen ? <SearchPanel /> : profileOpen && ready && !building ? <ProfilePanel /> : null}
      </div>
      {needsOnboarding ? <Onboarding /> : null}
      <SettingsDialog />
      <QuickSwitcher />
      <KeyLinkDialog />
      <VoiceHost />
      <Toast />
    </>
  )
}
