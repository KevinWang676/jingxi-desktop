import clsx from 'clsx'
import { memo, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { undoReplyMemory } from '../../services/chat/store.js'
import type { AssistantMessage } from '../../services/chat/types.js'
import type { MemoryChange } from '../../services/memory/store.js'
import { IconChevronDownOutline14, IconSparkleOutline14 } from '../base/icons.js'
import { memoryDisplayText } from '../../services/memory/display.js'
import { openMemoryPage } from '../memory/memoryPageState.js'
import styles from './MemoryNote.module.css'

const LABELS: Record<MemoryChange['op'], TranslationKey> = {
  add: 'memoryNoteAdded',
  update: 'memoryNoteChanged',
  delete: 'memoryNoteForgot',
  unsure: 'memoryNoteUnsure',
}

/**
 * 回答下方的「记忆已更新」：这条回答之后记住、改写或忘记了什么，可以展开查看、撤销或前往管理。
 * 记忆的每一次变化都摆在明面上，用户随时知道 AI 记住了什么。
 */
export const MemoryNote = memo(function MemoryNote({
  sessionId,
  message,
}: {
  sessionId: string
  message: AssistantMessage
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const changes = message.memory
  if (!changes?.length) {
    return null
  }
  const undone = message.memoryUndone === true
  return (
    <div className={styles.note}>
      <button
        type="button"
        className={clsx(styles.chip, undone && styles.undone)}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <IconSparkleOutline14 />
        {t(undone ? 'memoryNoteUndone' : 'memoryNoteUpdated')}
        <span className={clsx(styles.arrow, open && styles.arrowOpen)}>
          <IconChevronDownOutline14 />
        </span>
      </button>
      {open ? (
        <div className={styles.card}>
          <ul className={styles.changes}>
            {changes.map((change, index) => (
              <li key={`${change.id}-${index}`} className={clsx(undone && styles.struck)}>
                <span className={styles.op}>{t(LABELS[change.op])}</span>
                <span className={clsx(change.op === 'delete' && styles.removed)}>
                  {memoryDisplayText(change.text)}
                </span>
              </li>
            ))}
          </ul>
          <div className={styles.actions}>
            {undone ? null : (
              <button
                type="button"
                className={styles.action}
                onClick={() => undoReplyMemory(sessionId, message.id)}
              >
                {t('memoryNoteUndo')}
              </button>
            )}
            <button type="button" className={styles.action} onClick={() => openMemoryPage()}>
              {t('memoryNoteManage')}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
})
