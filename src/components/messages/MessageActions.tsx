import clsx from 'clsx'
import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import type { Character } from '../../services/characters/types.js'
import { regenerateReply } from '../../services/chat/store.js'
import type { AssistantMessage } from '../../services/chat/types.js'
import { IconButton } from '../base/IconButton.js'
import { IconEllipsisOutline16, IconRefreshOutline16, IconTrashOutline16 } from '../base/icons.js'
import { Menu } from '../base/Menu.js'
import { useRovingToolbar } from '../base/useRovingToolbar.js'
import { useSpeechStatus } from '../../services/voice/player.js'
import { SpeakButton } from '../voice/SpeakButton.js'
import { CopyButton } from './CopyButton.js'
import { DeleteExchangeDialog } from './DeleteExchangeDialog.js'
import styles from './AssistantMessage.module.css'

/**
 * 角色消息下方的操作按钮：朗读、复制、重新生成，以及「更多」里的删除这一轮。所有针对一条回答的按钮都放在这一处。
 * 悬停时出现，最后一条消息始终显示；正在朗读的那一条也一直显示，随时可以暂停。
 */
export const MessageActions = ({
  sessionId,
  message,
  character,
  copyText,
  speechText,
  isLast,
  busy,
  refused,
}: {
  sessionId: string
  message: AssistantMessage
  character: Character
  /** 可复制的文字；没有内容时不显示复制按钮 */
  copyText: string | undefined
  /** 可朗读的回答正文；没有可读的内容时不显示朗读按钮 */
  speechText: string | undefined
  isLast: boolean
  busy: boolean
  refused: boolean
}) => {
  const t = useTranslate()
  const speaking = useSpeechStatus(message.id) !== 'idle'
  const [deleting, setDeleting] = useState(false)
  // 这一轮的提问：删除时连同它与所有版本的回答一起移除
  const questionId = message.parentId
  // 一条消息的几个按钮是一个工具栏：Tab 只停一次，方向键在按钮间移动
  const toolbar = useRovingToolbar()
  return (
    <div
      ref={toolbar}
      role="toolbar"
      aria-label={t('messageActions')}
      className={clsx(styles.actions, (isLast || speaking || deleting) && styles.alwaysShow)}
    >
      <SpeakButton speechKey={message.id} text={speechText ?? null} character={character} />
      {copyText ? <CopyButton text={copyText} /> : null}
      <IconButton
        icon={<IconRefreshOutline16 />}
        tooltip={t('regenerate')}
        tooltipPlacement="bottom"
        disabled={busy || refused}
        onClick={() => {
          regenerateReply(sessionId, message.id)
        }}
      />
      {questionId ? (
        <Menu
          options={[
            {
              key: 'delete',
              label: t('deleteExchangeMenu'),
              icon: <IconTrashOutline16 />,
              danger: true,
              onSelect: () => setDeleting(true),
            },
          ]}
        >
          {({ open, toggle }) => (
            <IconButton
              icon={<IconEllipsisOutline16 />}
              aria-label={t('more')}
              aria-haspopup="menu"
              aria-expanded={open}
              disabled={busy}
              onClick={toggle}
            />
          )}
        </Menu>
      ) : null}
      {deleting && questionId ? (
        <DeleteExchangeDialog
          sessionId={sessionId}
          messageId={questionId}
          onClose={() => setDeleting(false)}
        />
      ) : null}
    </div>
  )
}
