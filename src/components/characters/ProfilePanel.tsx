import clsx from 'clsx'
import { useEffect, useId, useRef } from 'react'
import { usePanelOverlay } from '../../app/viewport.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { isModified } from '../../services/characters/core.js'
import {
  restoreField,
  updateCharacter,
  useCharacter,
  useCharacters,
} from '../../services/characters/store.js'
import { tintStyle, useCharacterTint } from '../../services/characters/tintHooks.js'
import { LIMITS } from '../../services/characters/types.js'
import { keepTabInside } from '../base/focusTrap.js'
import { IconButton } from '../base/IconButton.js'
import { IconCloseOutline16, IconImageOutline16 } from '../base/icons.js'
import { CharacterAvatar } from './CharacterAvatar.js'
import { CharacterCardTab } from './CharacterCardTab.js'
import { CharacterMemoryTab } from './CharacterMemoryTab.js'
import { CharacterSettingsTab, useAvatarPicker } from './CharacterSettingsTab.js'
import { CharacterVoiceTab } from './CharacterVoiceTab.js'
import { TextField } from './fields.js'
import {
  closeProfilePanel,
  setProfileTab,
  useProfilePanel,
  type ProfileTab,
} from './profilePanelState.js'
import styles from './ProfilePanel.module.css'

const TABS: { value: ProfileTab; label: TranslationKey }[] = [
  { value: 'card', label: 'profileTabCard' },
  { value: 'voice', label: 'profileTabVoice' },
  { value: 'memory', label: 'profileTabMemory' },
  { value: 'settings', label: 'profileTabSettings' },
]

/** 焦点在这些输入框里时，Esc 归输入框（退出编辑），不关面板 */
const EDITING = 'input:not([type="checkbox"], [type="radio"], [type="range"]), textarea, select'

/**
 * 右侧的「角色档案」面板（360px）：一页纸。宽窗口里排在对话旁边；窄于 1100px 时盖在页面上，
 * 768px 以上从右侧滑出，更窄时从底部升起——这两种都垫一层遮罩，点遮罩或按 Esc 收起，焦点留在面板里。
 * 顶上是当前角色的头像、名字与一句话介绍，垫着这个角色自己的色调；下面分四页：档案、声音、我们之间、设置。
 * 面板里的修改立即保存，从下一条消息起生效。
 */
export const ProfilePanel = () => {
  const t = useTranslate()
  const character = useCharacter()
  const tab = useProfilePanel((state) => state.tab)
  const saveFailed = useCharacters((state) => state.saveFailed)
  const avatar = useAvatarPicker(character.id)
  const tint = useCharacterTint(character)
  const nameModified = isModified(character, 'name')
  const id = useId()
  const tabsRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const overlay = usePanelOverlay()

  // 盖在页面上时像一个弹窗：打开时焦点进入面板，收起后回到打开它的那个按钮
  useEffect(() => {
    const panel = panelRef.current
    if (!overlay || !panel) {
      return
    }
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (!panel.contains(document.activeElement)) {
      panel.focus({ preventScroll: true })
    }
    return () => {
      const active = document.activeElement
      if (opener?.isConnected && (!active || active === document.body || panel.contains(active))) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [overlay])

  /**
   * Esc 收起面板；盖在页面上时 Tab 只在面板里循环。
   * 菜单、下拉挂在面板之外（事件沿组件树冒泡上来），焦点在它们里面时不管，Esc 归它们。
   * 收起时标记为已处理：同一下 Esc 不再去停朗读或正在生成的回答。
   */
  const onPanelKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    const panel = event.currentTarget
    const target = event.target as HTMLElement
    if (!panel.contains(target)) {
      return
    }
    if (overlay) {
      keepTabInside(event, panel)
    }
    if (
      event.key === 'Escape' &&
      !event.defaultPrevented &&
      !event.nativeEvent.isComposing &&
      !target.matches(EDITING)
    ) {
      event.preventDefault()
      closeProfilePanel()
    }
  }

  /** 标签页之间用左右方向键移动（Home / End 到两端），焦点跟着走 */
  const onTabKeyDown = (event: React.KeyboardEvent) => {
    const index = TABS.findIndex((item) => item.value === tab)
    const next =
      event.key === 'ArrowRight'
        ? (index + 1) % TABS.length
        : event.key === 'ArrowLeft'
          ? (index - 1 + TABS.length) % TABS.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? TABS.length - 1
              : -1
    const target = TABS[next]
    if (!target) {
      return
    }
    event.preventDefault()
    setProfileTab(target.value)
    tabsRef.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus()
  }

  return (
    <>
      {/* 窄窗口里面板盖在页面上：后面垫一层遮罩，点一下收起 */}
      <div className={styles.scrim} aria-hidden onClick={closeProfilePanel} />
      <aside
        ref={panelRef}
        className={clsx(styles.panel, 'jx-tinted')}
        style={tintStyle(tint)}
        role={overlay ? 'dialog' : undefined}
        aria-modal={overlay || undefined}
        aria-label={t('characterProfile')}
        tabIndex={-1}
        onKeyDown={onPanelKeyDown}
      >
        <div className={styles.head}>
          <div className={styles.header}>
            <div role="heading" aria-level={2} className={styles.title}>
              {t('characterProfile')}
            </div>
            <IconButton
              icon={<IconCloseOutline16 />}
              aria-label={t('close')}
              onClick={closeProfilePanel}
            />
          </div>
          <div className={styles.identity}>
            <button
              type="button"
              className={styles.avatarButton}
              aria-label={t('characterAvatarChange')}
              onClick={avatar.pick}
            >
              <CharacterAvatar character={character} size={64} />
              {/* 悬停时右下角出现一枚小图标：头像是可以点的，点了就换 */}
              <span className={styles.avatarBadge} aria-hidden>
                <IconImageOutline16 />
              </span>
            </button>
            {avatar.input}
            <div className={styles.identityText}>
              <TextField
                key={`${character.id}-name`}
                className={styles.name}
                value={character.name}
                maxLength={LIMITS.name}
                ariaLabel={t('characterName')}
                onCommit={(name) => updateCharacter(character.id, { name: name.trim() }, 'user')}
              />
              <TextField
                key={`${character.id}-tagline`}
                className={styles.tagline}
                value={character.tagline}
                maxLength={LIMITS.tagline}
                placeholder={t('characterTaglinePlaceholder')}
                ariaLabel={t('characterTagline')}
                onCommit={(tagline) =>
                  updateCharacter(character.id, { tagline: tagline.trim() }, 'user')
                }
              />
              {nameModified ? (
                <div className={styles.nameRestore}>
                  <span className="jx-chip">{t('characterFieldModified')}</span>
                  <button
                    type="button"
                    className="jx-link jx-link-quiet"
                    onClick={() => restoreField(character.id, 'name')}
                  >
                    {t('characterFieldRestore')}
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </div>
        <div
          ref={tabsRef}
          role="tablist"
          aria-label={t('characterProfile')}
          className={clsx('jx-tabs', styles.tabs)}
          onKeyDown={onTabKeyDown}
        >
          {TABS.map((item) => (
            <button
              key={item.value}
              type="button"
              role="tab"
              id={`${id}-tab-${item.value}`}
              aria-selected={tab === item.value}
              aria-controls={`${id}-panel`}
              tabIndex={tab === item.value ? 0 : -1}
              className="jx-tab"
              onClick={() => setProfileTab(item.value)}
            >
              {t(item.label)}
            </button>
          ))}
        </div>
        {saveFailed ? (
          <div className={clsx('jx-banner', 'jx-banner-danger', styles.saveFailed)} role="alert">
            {t('characterSaveFailed')}
          </div>
        ) : null}
        {/* 换角色时整页重建：正在输入的内容不会带到另一个角色身上 */}
        <div
          key={character.id}
          id={`${id}-panel`}
          role="tabpanel"
          aria-labelledby={`${id}-tab-${tab}`}
          className={styles.content}
        >
          {tab === 'card' ? (
            <CharacterCardTab character={character} />
          ) : tab === 'voice' ? (
            <CharacterVoiceTab character={character} />
          ) : tab === 'memory' ? (
            <CharacterMemoryTab character={character} />
          ) : (
            <CharacterSettingsTab character={character} />
          )}
        </div>
      </aside>
    </>
  )
}
