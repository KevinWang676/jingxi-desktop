import type { ReactNode } from 'react'
import { IconMenuOutline20, IconNewChatOutline20 } from '../base/icons.js'
import { useTranslate } from '../../i18n/index.js'
import { newChat } from '../../services/chat/store.js'
import { IconButton } from '../base/IconButton.js'
import { toggleProfilePanel } from '../characters/profilePanelState.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import clsx from 'clsx'
import type { Character } from '../../services/characters/types.js'
import { tintStyle, useCharacterTint } from '../../services/characters/tintHooks.js'
import { CharacterAvatar } from '../characters/CharacterAvatar.js'
import styles from './MobileHeader.module.css'

/** 移动端顶栏：左侧菜单打开侧边栏；会话页再显示角色的名字（点它打开角色档案）与开启新对话 */
export const MobileHeader = ({
  title,
  action,
  character,
}: {
  title?: string
  action?: ReactNode
  /** 这段对话的角色：名字前显示头像，顶栏带上它的色调 */
  character?: Character
}) => {
  const t = useTranslate()
  return (
    <MobileHeaderFrame character={character}>
      <IconButton
        size="xl"
        tone="primary"
        icon={<IconMenuOutline20 />}
        aria-label={t('expandSiderbarButton')}
        onClick={openMobileSider}
      />
      {title === undefined ? null : (
        <>
          <button type="button" className={styles.title} onClick={toggleProfilePanel}>
            {character ? <CharacterAvatar character={character} size={28} /> : null}
            <span className={styles.titleText}>{title}</span>
          </button>
          {action}
          <IconButton
            size="xl"
            tone="primary"
            icon={<IconNewChatOutline20 />}
            aria-label={t('newChat')}
            onClick={newChat}
          />
        </>
      )}
    </MobileHeaderFrame>
  )
}

/** 顶栏的外框：有角色时铺一层它的色调，和宽窗口的标题栏一致 */
const MobileHeaderFrame = ({
  character,
  children,
}: {
  character: Character | undefined
  children: ReactNode
}) =>
  character ? (
    <TintedHeader character={character}>{children}</TintedHeader>
  ) : (
    <div className={styles.header}>{children}</div>
  )

const TintedHeader = ({ character, children }: { character: Character; children: ReactNode }) => {
  const tint = useCharacterTint(character)
  return (
    <div className={clsx('jx-tinted', styles.header, styles.tinted)} style={tintStyle(tint)}>
      {children}
    </div>
  )
}
