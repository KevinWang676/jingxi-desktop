import clsx from 'clsx'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { useWallpaper } from '../../services/backgrounds.js'
import { setCharacterChatBackground, useCharacter } from '../../services/characters/store.js'
import { characterIdOf, setSessionBackground } from '../../services/chat/store.js'
import type { Session } from '../../services/chat/types.js'
import { BackgroundPicker } from '../background/BackgroundPicker.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MemoryIntroNote } from '../memory/MemoryIntroNote.js'
import { MessageList } from '../messages/MessageList.js'
import { AutoplayToggle } from '../voice/AutoplayToggle.js'
import { closeBackgroundPicker, useBackgroundPicker } from './backgroundPickerState.js'
import { ChatHeader } from './ChatHeader.js'
import { MobileHeader } from './MobileHeader.js'
import styles from './SessionView.module.css'

/** 会话页：角色的标题栏（移动端为顶栏）+ 消息列表，输入框吸底 */
export const SessionView = ({
  session,
  streaming,
  siderCollapsed,
}: {
  session: Session
  streaming: boolean
  siderCollapsed: boolean
}) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const wallpaper = useWallpaper((state) => state.active)
  // 「聊天背景」从边栏里这段对话的「⋯」菜单打开：标题栏上只留角色档案（和有声音时的自动朗读）
  const pickingBackground = useBackgroundPicker((state) => state.sessionId === session.id)
  // 对话的角色；它被删除后这段对话归鲸喜
  const character = useCharacter(characterIdOf(session))
  return (
    <div className={styles.view}>
      {isMobile ? (
        <MobileHeader
          character={character}
          title={session.incognito ? `${character.name} · ${t('incognitoChat')}` : character.name}
          action={<AutoplayToggle character={character} size="xl" />}
        />
      ) : (
        <ChatHeader
          character={character}
          siderCollapsed={siderCollapsed}
          incognito={session.incognito === true}
        />
      )}
      <MessageList
        session={session}
        character={character}
        streaming={streaming}
        footer={
          <div className={clsx(styles.inputContainer, wallpaper && styles.inputOnWallpaper)}>
            {/* 「记住了 N 件事」叠在输入框上方的淡出层之上，不被它刷淡 */}
            <div className={styles.note}>
              <MemoryIntroNote />
            </div>
            <ChatInput sessionId={session.id} character={character} />
            <div className={styles.caveat}>{t('contentCaveat')}</div>
          </div>
        }
      />
      {pickingBackground ? (
        <Modal
          title={t('sessionBackgroundTitle')}
          className={styles.backgroundDialog}
          onClose={closeBackgroundPicker}
          footer={<Button onClick={closeBackgroundPicker}>{t('done')}</Button>}
        >
          <div className={styles.backgroundHint}>{t('sessionBackgroundDescription')}</div>
          <BackgroundPicker
            label={t('sessionBackgroundTitle')}
            allowInherit
            value={session.backgroundId}
            onChange={(value) => setSessionBackground(session.id, value)}
            characterDefault={{
              name: character.name,
              id: character.chatBackground,
              onChange: (id) => setCharacterChatBackground(character.id, id),
            }}
          />
        </Modal>
      ) : null}
    </div>
  )
}
