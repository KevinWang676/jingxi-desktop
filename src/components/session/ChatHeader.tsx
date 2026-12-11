import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import type { Character } from '../../services/characters/types.js'
import { IconButton } from '../base/IconButton.js'
import { IconPanelRightOutline16 } from '../base/icons.js'
import { Tooltip } from '../base/Tooltip.js'
import { CharacterAvatar } from '../characters/CharacterAvatar.js'
import {
  closeProfilePanel,
  toggleProfilePanel,
  useProfilePanel,
} from '../characters/profilePanelState.js'
import { AutoplayToggle } from '../voice/AutoplayToggle.js'
import { tintStyle, useCharacterTint } from '../../services/characters/tintHooks.js'
import { IconIncognitoOutline16 } from '../base/shellIcons.js'
import { ariaShortcut, withShortcut } from '../../utils/shortcut.js'
import styles from './ChatHeader.module.css'

/**
 * 对话上方的标题栏：角色的头像、名字与一句话介绍，点它（或按 ⌘I，Windows 上是 Ctrl+I）开合右侧的角色档案。
 * 右侧只有自动朗读的开关（角色有声音时）与档案面板的开关。新对话页与对话页共用。
 * 无痕聊天在名字旁带一个安静的标记：这段对话不会被记住；故事模式也带一个「故事」的标记。
 */
export const ChatHeader = ({
  character,
  siderCollapsed,
  incognito = false,
}: {
  character: Character
  /** 边栏收起时，左上角浮着展开与新对话按钮：标题让出位置 */
  siderCollapsed: boolean
  /** 这段对话是无痕聊天 */
  incognito?: boolean
}) => {
  const t = useTranslate()
  const open = useProfilePanel((state) => state.open)
  const tint = useCharacterTint(character)
  // 刚点开档案、焦点还在这两个开关上时，Esc 同样收起面板（先于「停止朗读 / 停止回答」）
  const closeOnEscape = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape' && open && !event.defaultPrevented) {
      event.preventDefault()
      closeProfilePanel()
    }
  }
  return (
    <div
      className={clsx('jx-tinted', styles.header, incognito && styles.headerIncognito)}
      style={tintStyle(tint)}
    >
      <button
        type="button"
        className={clsx(styles.identity, siderCollapsed && styles.withCollapsedSider)}
        aria-label={t('characterProfileOf', { name: character.name })}
        aria-expanded={open}
        onClick={toggleProfilePanel}
        onKeyDown={closeOnEscape}
      >
        <CharacterAvatar character={character} size={32} />
        <span className={styles.text}>
          <span className={styles.name}>{character.name}</span>
          {character.tagline ? <span className={styles.tagline}>{character.tagline}</span> : null}
        </span>
      </button>
      {/* 故事模式：TA 不在现实里，也不知道现在几点。标出来，免得以为 TA 忘了昨天聊过的事 */}
      {character.mode === 'story' ? (
        <Tooltip content={t('characterModeStoryDescription')} placement="bottom">
          <span className={styles.story}>{t('storyTag')}</span>
        </Tooltip>
      ) : null}
      {incognito ? (
        <Tooltip content={t('incognitoDescription')} placement="bottom">
          <span className={styles.incognito}>
            <IconIncognitoOutline16 />
            {t('incognitoChat')}
          </span>
        </Tooltip>
      ) : null}
      <div className={styles.actions}>
        <AutoplayToggle character={character} />
        <IconButton
          size="m"
          tone="primary"
          icon={<IconPanelRightOutline16 />}
          tooltip={withShortcut(t('characterProfile'), 'mod+I')}
          aria-label={t('characterProfile')}
          aria-keyshortcuts={ariaShortcut('mod+I')}
          tooltipPlacement="bottom"
          aria-pressed={open}
          onClick={toggleProfilePanel}
          onKeyDown={closeOnEscape}
        />
      </div>
    </div>
  )
}
