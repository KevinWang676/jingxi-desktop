import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useCharacters } from '../../services/characters/store.js'
import { useChatStore } from '../../services/chat/store.js'
import {
  confirmMemory,
  editMemory,
  MAX_ITEM_CHARS,
  moveMemory,
  removeMemory,
  restoreMemory,
  SHARED,
  type MemoryItem,
} from '../../services/memory/store.js'
import { memoryDisplayText, memoryStoredText } from '../../services/memory/display.js'
import { useSettings } from '../../services/settings.js'
import { formatDay } from '../../utils/format.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import {
  IconEditOutline16,
  IconEllipsisOutline16,
  IconTrashOutline16,
  IconUserOutline16,
  IconUsersOutline16,
} from '../base/icons.js'
import { Menu, type MenuOption } from '../base/Menu.js'
import { showToast } from '../base/toastState.js'
import { jumpToMemorySource } from '../messages/jumpState.js'
import styles from './MemoryItemRow.module.css'

/** 记忆的出处：最近一个仍然存在的来源对话，点开即跳转过去，停在记下这条记忆的那条回答上 */
const MemorySource = ({ sources, memoryId }: { sources: string[]; memoryId: string }) => {
  const t = useTranslate()
  const session = useChatStore((state) => {
    for (const id of [...sources].reverse()) {
      const found = state.sessions.find((item) => item.id === id)
      if (found) {
        return found
      }
    }
    return undefined
  })
  if (!session) {
    return null
  }
  return (
    <button
      type="button"
      className={styles.source}
      onClick={() => jumpToMemorySource(session.id, memoryId)}
    >
      {session.title ? t('memorySource', { title: session.title }) : t('memorySourceUntitled')}
    </button>
  )
}

/**
 * 「谁知道这件事」：收在「⋯」里，每个可以去的范围一项（「让所有角色都知道」「只让某个角色知道」）。
 * 记忆页按范围分页，换了范围，这一条就挪到那一页。只有用户能在这里放宽一条记忆的范围；任何自动流程都不会。
 */
const useScopeOptions = (item: MemoryItem): MenuOption[] => {
  const t = useTranslate()
  const characters = useCharacters((state) => state.characters)
  const move = (scope: string) => {
    const error = moveMemory(item.id, scope)
    if (error) {
      showToast({ key: error, type: 'error' })
    }
  }
  return [
    ...(item.scope === SHARED
      ? []
      : [
          {
            key: SHARED,
            label: t('memoryMoveShared'),
            icon: <IconUsersOutline16 />,
            onSelect: () => move(SHARED),
          },
        ]),
    ...characters
      .filter((character) => character.id !== item.scope)
      .map((character) => ({
        key: character.id,
        label: t('memoryMoveOnly', { name: character.name }),
        icon: <IconUserOutline16 />,
        onSelect: () => move(character.id),
      })),
  ]
}

/**
 * 一条记忆：一句话，下面一行小字写着什么时候记下的、出自哪段对话。
 * 悬停时右上角出现「编辑」和「⋯」（谁知道这件事、删除）；双击文字也能改。
 * 待确认的条目多两个按钮：「还是这样」保留，「已经变了」直接进入编辑（或者删除）。
 * 「记忆」页与角色档案里的「我们之间」共用；compact 用于较窄的档案面板。
 */
export const MemoryItemRow = ({
  item,
  compact = false,
}: {
  item: MemoryItem
  compact?: boolean
}) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const [draft, setDraft] = useState<string | null>(null)
  const [showHistory, setShowHistory] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const editing = draft !== null
  const unsure = item.status === 'unsure'
  const scopeOptions = useScopeOptions(item)

  const remove = () => {
    // 删除立即生效，不弹确认框；提示条上留几秒「撤销」，点错了能放回去
    const removed = removeMemory(item.id)
    if (removed) {
      showToast(
        { key: 'memoryDeleted' },
        {
          key: 'memoryNoteUndo',
          run: () => {
            const error = restoreMemory(removed)
            if (error) {
              showToast({ key: error, type: 'error' })
            }
          },
        }
      )
    }
  }

  useEffect(() => {
    const textarea = textareaRef.current
    if (editing && textarea) {
      textarea.focus()
      textarea.setSelectionRange(textarea.value.length, textarea.value.length)
    }
  }, [editing])

  const commit = () => {
    if (draft === null) {
      return
    }
    // 清空内容视为放弃修改；删除有单独的按钮。
    const next = memoryStoredText(draft.trim(), item.text)
    if (next && next !== item.text) {
      const error = editMemory(item.id, next)
      if (error) {
        showToast({ key: error, type: 'error' })
        return
      }
    }
    setDraft(null)
  }

  return (
    <li className={clsx(styles.item, compact && styles.compact)} data-memory-id={item.id}>
      <div className={styles.main}>
        {editing ? (
          <textarea
            ref={textareaRef}
            className={clsx('jx-textarea', styles.input)}
            value={draft}
            rows={2}
            maxLength={MAX_ITEM_CHARS}
            aria-label={t('memoryEdit')}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                commit()
              } else if (event.key === 'Escape') {
                event.stopPropagation()
                event.nativeEvent.stopImmediatePropagation()
                setDraft(null)
              }
            }}
          />
        ) : (
          <div className={styles.text} onDoubleClick={() => setDraft(memoryDisplayText(item.text))}>
            {memoryDisplayText(item.text)}
          </div>
        )}
        <div className={styles.meta}>
          {unsure ? <span className="jx-chip jx-chip-gold">{t('memoryUnsure')}</span> : null}
          {item.sensitive ? <span className="jx-chip">{t('memorySensitive')}</span> : null}
          {item.date ? (
            <span className={styles.note}>{t('memoryHappens', { date: item.date })}</span>
          ) : null}
          <span className={styles.note}>
            {t('memoryLearned', { date: formatDay(item.createdAt, zh) ?? '' })}
          </span>
          {item.sources?.length ? <MemorySource sources={item.sources} memoryId={item.id} /> : null}
          {item.history?.length ? (
            <button
              type="button"
              className={styles.source}
              aria-expanded={showHistory}
              onClick={() => setShowHistory((value) => !value)}
            >
              {t('memoryHistory', { count: item.history.length })}
            </button>
          ) : null}
        </div>
        {showHistory && item.history?.length ? (
          <ul className={styles.history}>
            {[...item.history].reverse().map((entry, index) => (
              <li key={`${entry.at}-${index}`}>
                <span className={styles.historyDate}>{formatDay(entry.at, zh)}</span>
                {memoryDisplayText(entry.text)}
              </li>
            ))}
          </ul>
        ) : null}
        {unsure && !editing ? (
          <div className={styles.confirm}>
            <Button variant="outlined" size="s" onClick={() => confirmMemory(item.id)}>
              {t('memoryStillTrue')}
            </Button>
            <Button
              variant="outlined"
              size="s"
              onClick={() => setDraft(memoryDisplayText(item.text))}
            >
              {t('memoryChanged')}
            </Button>
          </div>
        ) : null}
      </div>
      {editing ? null : (
        <div className={styles.actions}>
          <IconButton
            icon={<IconEditOutline16 />}
            tooltip={t('memoryEdit')}
            onClick={() => setDraft(memoryDisplayText(item.text))}
          />
          <Menu
            options={[
              ...scopeOptions,
              {
                key: 'delete',
                label: t('delete'),
                icon: <IconTrashOutline16 />,
                danger: true,
                onSelect: remove,
              },
            ]}
          >
            {({ open, toggle }) => (
              <IconButton
                icon={<IconEllipsisOutline16 />}
                aria-label={t('more')}
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={toggle}
              />
            )}
          </Menu>
        </div>
      )}
    </li>
  )
}
