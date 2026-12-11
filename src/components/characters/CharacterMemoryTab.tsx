import clsx from 'clsx'
import { useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { resolveCharacterId } from '../../services/characters/core.js'
import { useCharacters } from '../../services/characters/store.js'
import type { Character } from '../../services/characters/types.js'
import { selectSession, useChatStore } from '../../services/chat/store.js'
import { isSealed } from '../../services/memory/core.js'
import { relativeDay } from '../../services/memory/prompt.js'
import { addMemory, MAX_ITEM_CHARS, useMemory } from '../../services/memory/store.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { showToast } from '../base/toastState.js'
import { MemoryItemRow } from '../memory/MemoryItemRow.js'
import { openMemoryPage } from '../memory/memoryPageState.js'
import styles from './CharacterMemoryTab.module.css'

/** 「最近聊过」里列出的聊天数，与写进提示词的一致 */
const RECENT_CHATS = 5

/**
 * 档案面板的「我们之间」页：只属于这段关系的记忆（昵称、约定、一起经历的事、对 TA 说过的心事），
 * 以及最近几次聊天的摘要——也就是这个角色除了「关于你」之外记得的全部。条目的操作与「记忆」页相同。
 */
export const CharacterMemoryTab = ({ character }: { character: Character }) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const enabled = useSettings((state) => state.memoryEnabled)
  const share = useSettings((state) => state.memoryShare)
  const allItems = useMemory((state) => state.items)
  const ready = useMemory((state) => state.ready)
  const sessions = useChatStore((state) => state.sessions)
  const characters = useCharacters((state) => state.characters)
  const [text, setText] = useState('')
  const [now] = useState(Date.now)

  const items = useMemo(
    () =>
      allItems
        .filter((item) => item.scope === character.id)
        .sort(
          (a, b) =>
            Number(b.status === 'unsure') - Number(a.status === 'unsure') ||
            b.updatedAt - a.updatedAt
        ),
    [allItems, character.id]
  )
  const recent = useMemo(() => {
    const known = new Set(characters.map((item) => item.id))
    return sessions
      .filter(
        (session) =>
          session.summary !== undefined &&
          session.incognito !== true &&
          resolveCharacterId(session.characterId, known) === character.id
      )
      .sort((a, b) => (b.summary?.at ?? 0) - (a.summary?.at ?? 0))
      .slice(0, RECENT_CHATS)
  }, [sessions, characters, character.id])

  const add = () => {
    if (!text.trim()) {
      return
    }
    const error = addMemory(text, character.id)
    if (error) {
      showToast({ key: error, type: 'error' })
    } else {
      setText('')
    }
  }

  return (
    <div className={styles.tab} data-character={character.id}>
      <div className={styles.hint}>
        {t(
          !enabled
            ? 'characterMemoryOff'
            : isSealed(character, share)
              ? 'characterMemorySealed'
              : 'characterMemoryHint',
          { name: character.name }
        )}
      </div>
      <div className={styles.addRow}>
        <input
          className={clsx('jx-input', styles.input)}
          value={text}
          maxLength={MAX_ITEM_CHARS}
          disabled={!ready}
          placeholder={t('characterMemoryAddPlaceholder', { name: character.name })}
          aria-label={t('characterMemoryAddPlaceholder', { name: character.name })}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              add()
            }
          }}
        />
        <Button variant="outlined" size="m" disabled={!text.trim() || !ready} onClick={add}>
          {t('memoryAdd')}
        </Button>
      </div>
      {items.length > 0 ? (
        <ul className={styles.list}>
          {items.map((item) => (
            <MemoryItemRow key={item.id} item={item} compact />
          ))}
        </ul>
      ) : (
        <div className={styles.empty}>{t('memoryEmptyCharacter', { name: character.name })}</div>
      )}
      {recent.length > 0 ? (
        <section className={styles.recent}>
          <div className={styles.title}>{t('memoryRecentTitle')}</div>
          <ul className={styles.list}>
            {recent.map((session) => (
              <li key={session.id}>
                <button
                  type="button"
                  className={styles.chat}
                  onClick={() => selectSession(session.id)}
                >
                  <span className={styles.chatWhen}>
                    {relativeDay(session.summary?.at ?? now, now, zh ? 'zh' : 'en')}
                    {session.title ? ` · ${session.title}` : ''}
                  </span>
                  <span className={styles.chatText}>{session.summary?.text}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <button
        type="button"
        className={clsx('jx-link', styles.link)}
        onClick={() => openMemoryPage(character.id)}
      >
        {t('memoryOpenPage')}
      </button>
    </div>
  )
}
