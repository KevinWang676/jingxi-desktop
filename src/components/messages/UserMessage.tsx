import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { IconEditOutline16, IconTrashOutline16 } from '../base/icons.js'
import { getFileViewType, isImage } from '../../services/attachments.js'
import { editMessage } from '../../services/chat/store.js'
import type { UserMessage as UserMessageType } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { useRovingToolbar } from '../base/useRovingToolbar.js'
import { ensureProvider } from '../settings/settingsDialogState.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import { MessageFile } from './MessageFile.js'
import { CopyButton } from './CopyButton.js'
import { DeleteExchangeDialog } from './DeleteExchangeDialog.js'
import { clearEditRequest, focusChatInput, useEditRequest } from './editRequestState.js'
import styles from './UserMessage.module.css'

export const UserMessage = memo(function UserMessage({
  sessionId,
  message,
  isFirst,
  isLast,
  busy,
  versions,
  onSelectVersion,
}: {
  sessionId: string
  message: UserMessageType
  isFirst: boolean
  isLast: boolean
  busy: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [draft, setDraft] = useState(message.content)
  // 复制、编辑、删除是一个工具栏：Tab 只停一次，方向键在按钮间移动
  const toolbar = useRovingToolbar()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const isMobile = useIsMobile()
  const canSend = !busy && (draft.trim() !== '' || message.files.length > 0)

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (editing && textarea) {
      textarea.style.height = 'auto'
      textarea.style.height = `${Math.min(textarea.scrollHeight, 202)}px`
    }
  }, [editing, draft])

  // 在空的输入框里按 ↑：这条是最后一条用户消息时进入编辑
  const editRequest = useEditRequest((state) =>
    state.request?.messageId === message.id ? state.request.nonce : 0
  )
  useEffect(() => {
    if (editRequest === 0) {
      return
    }
    clearEditRequest()
    if (!busy) {
      setDraft(message.content)
      setEditing(true)
    }
    // 只在收到新的请求时触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editRequest])

  /** 退出编辑（取消或 Esc）：焦点回到对话的输入框，可以接着打字 */
  const cancelEdit = () => {
    setEditing(false)
    focusChatInput()
  }

  const sendEdit = () => {
    if (canSend && ensureProvider() && editMessage(sessionId, message.id, draft.trim())) {
      setEditing(false)
    }
  }

  return (
    <div className={clsx(styles.container, isFirst && styles.isFirst)}>
      {message.files.length > 0 ? (
        <div
          className={clsx(
            styles.files,
            message.files.some((file) => !isImage(getFileViewType(file.name))) &&
              styles.filesWithDocuments
          )}
        >
          {message.files.map((file) => (
            <MessageFile key={file.id} file={file} />
          ))}
        </div>
      ) : null}
      {editing ? (
        <div className={styles.editor}>
          <textarea
            ref={textareaRef}
            className={styles.textarea}
            aria-label={t('editMessage')}
            autoFocus
            // 进入编辑时光标落在末尾：多半是想接着改最后几个字
            onFocus={(event) => {
              const end = event.currentTarget.value.length
              event.currentTarget.setSelectionRange(end, end)
            }}
            rows={1}
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) {
                return
              }
              if (event.key === 'Escape') {
                cancelEdit()
              } else if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !isMobile) {
                event.preventDefault()
                sendEdit()
              }
            }}
          />
          <div className={styles.editorActions}>
            <Button size="s" variant="outlined" onClick={cancelEdit}>
              {t('cancel')}
            </Button>
            <Button size="s" disabled={!canSend} onClick={sendEdit}>
              {t('send')}
            </Button>
          </div>
        </div>
      ) : (
        <>
          {message.content ? <div className={styles.bubble}>{message.content}</div> : null}
          <div className={styles.bottom}>
            <div
              ref={toolbar}
              role="toolbar"
              aria-label={t('messageActions')}
              className={clsx(styles.actions, isLast && styles.alwaysShow)}
            >
              {message.content ? <CopyButton text={message.content} /> : null}
              <IconButton
                icon={<IconEditOutline16 />}
                tooltip={t('editMessage')}
                tooltipPlacement="bottom"
                disabled={busy}
                onClick={() => {
                  setDraft(message.content)
                  setEditing(true)
                }}
              />
              <IconButton
                icon={<IconTrashOutline16 />}
                tooltip={t('deleteExchange')}
                tooltipPlacement="bottom"
                disabled={busy}
                onClick={() => setDeleting(true)}
              />
            </div>
            <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
          </div>
        </>
      )}
      {deleting ? (
        <DeleteExchangeDialog
          sessionId={sessionId}
          messageId={message.id}
          onClose={() => setDeleting(false)}
        />
      ) : null}
    </div>
  )
})
