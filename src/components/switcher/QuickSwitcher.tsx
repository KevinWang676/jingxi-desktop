import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import { orderCharacters, resolveCharacterId } from '../../services/characters/core.js'
import { useCharacters } from '../../services/characters/store.js'
import { JINGXI_ID, type Character } from '../../services/characters/types.js'
import * as db from '../../services/chat/db.js'
import {
  highlight,
  moveSelection,
  parseQuery,
  searchCharacters,
  searchChats,
  type MessageResult,
  type QuickResult,
  type SnippetPart,
} from '../../services/chat/quickSearch.js'
import { createMessageSearcher } from '../../services/chat/quickSearchRunner.js'
import { openCharacter, selectSession, useChatStore } from '../../services/chat/store.js'
import { formatDividerTime } from '../../services/chat/timeline.js'
import { desktop } from '../../services/desktop.js'
import { useNeedsOnboarding } from '../../services/providers.js'
import { useSettings } from '../../services/settings.js'
import { formatShortcut } from '../../utils/shortcut.js'
import { IconSearchOutline16 } from '../base/icons.js'
import { CharacterAvatar } from '../characters/CharacterAvatar.js'
import { jumpToMessage } from '../messages/jumpState.js'
import { closeMobileSider } from '../sider/mobileSiderState.js'
import { closeQuickSwitcher, toggleQuickSwitcher, useQuickSwitcher } from './quickSwitcherState.js'
import styles from './QuickSwitcher.module.css'

/** 停止输入这么久之后才去翻聊天记录；角色与对话标题是即时的 */
const MESSAGE_SEARCH_DELAY = 140

/**
 * 快速切换：⌘K / Ctrl+K 打开，输入即搜。角色、对话标题立刻出结果，聊过的话随后一段段补上。
 * 上下键选择，回车打开，Esc 关闭。整个应用只挂一次；面板关着时不渲染任何东西。
 */
export const QuickSwitcher = () => {
  const open = useQuickSwitcher((state) => state.open)
  // 首次启动页盖着整个窗口时不打开
  const onboarding = useNeedsOnboarding()

  // 浏览器里（开发调试）没有原生菜单：⌘K / Ctrl+K 在这里处理；桌面应用由菜单的快捷键触发
  useEffect(() => {
    if (desktop) {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === 'k'
      ) {
        event.preventDefault()
        toggleQuickSwitcher()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (onboarding) {
      closeQuickSwitcher()
    }
  }, [onboarding])

  return open && !onboarding ? <Palette /> : null
}

type Group = { key: string; label: string; items: QuickResult[] }

/** 命中的词用 mark 标出 */
const marked = (parts: SnippetPart[]) =>
  parts.map((part, index) => (part.hit ? <mark key={index}>{part.text}</mark> : part.text))

const Palette = () => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const characters = useCharacters((state) => state.characters)
  const sessions = useChatStore((state) => state.sessions)
  const [query, setQuery] = useState('')
  const [messages, setMessages] = useState<{ query: string; items: MessageResult[] }>({
    query: '',
    items: [],
  })
  const [searching, setSearching] = useState(false)
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const now = useMemo(() => Date.now(), [])

  const known = useMemo(() => new Set(characters.map((item) => item.id)), [characters])
  const byId = useMemo(() => new Map(characters.map((item) => [item.id, item])), [characters])
  const characterOf = (id: string | undefined): Character | undefined =>
    byId.get(resolveCharacterId(id, known)) ?? byId.get(JINGXI_ID)

  // 与角色栏同一个顺序：鲸喜在前，其余按最近聊过的排列
  const ordered = useMemo(() => {
    const lastChat = new Map<string, number>()
    for (const session of sessions) {
      const id = resolveCharacterId(session.characterId, known)
      lastChat.set(id, Math.max(lastChat.get(id) ?? 0, session.updatedAt))
    }
    return orderCharacters(characters, lastChat)
  }, [characters, sessions, known])
  const recent = useMemo(() => [...sessions].sort((a, b) => b.updatedAt - a.updatedAt), [sessions])

  const terms = useMemo(() => parseQuery(query), [query])
  const termKey = terms.join(' ')

  // 聊过的话：停止输入片刻后开始找，一段对话一段对话地补进结果
  const searcher = useMemo(
    () =>
      createMessageSearcher((id) => {
        const cache = useChatStore.getState().sessionCache
        return Object.hasOwn(cache, id) ? cache[id] : db.loadSession(id)
      }),
    []
  )
  useEffect(() => () => searcher.dispose(), [searcher])
  const recentRef = useRef(recent)
  recentRef.current = recent
  useEffect(() => {
    searcher.cancel()
    if (!termKey) {
      setSearching(false)
      return
    }
    setSearching(true)
    const timer = window.setTimeout(() => {
      searcher.search(termKey.split(' '), recentRef.current, (items, done) => {
        setMessages({ query: termKey, items })
        if (done) {
          setSearching(false)
        }
      })
    }, MESSAGE_SEARCH_DELAY)
    return () => window.clearTimeout(timer)
  }, [searcher, termKey])

  const groups = useMemo<Group[]>(() => {
    const found: Group[] = [
      {
        key: 'characters',
        label: t('quickSwitcherCharacters'),
        items: searchCharacters(ordered, terms, terms.length === 0 ? 8 : undefined),
      },
      {
        key: 'chats',
        label: t(terms.length === 0 ? 'quickSwitcherRecent' : 'quickSwitcherChats'),
        items: searchChats(recent, terms),
      },
      {
        key: 'messages',
        label: t('quickSwitcherMessages'),
        // 上一次输入找到的结果不混进这一次
        items: messages.query === termKey ? messages.items : [],
      },
    ]
    return found.filter((group) => group.items.length > 0)
  }, [t, ordered, recent, terms, termKey, messages])
  const rows = useMemo(() => groups.flatMap((group) => group.items), [groups])

  // 输入变了回到第一条；结果陆续补进来时选中的位置不动
  useEffect(() => setActive(0), [termKey])
  const activeIndex = rows.length === 0 ? -1 : Math.min(active, rows.length - 1)
  const activeRow = activeIndex >= 0 ? rows[activeIndex] : undefined
  const optionId = (row: QuickResult) => `${listId}-${row.id}`

  useEffect(() => {
    if (activeRow) {
      document.getElementById(`${listId}-${activeRow.id}`)?.scrollIntoView({ block: 'nearest' })
    }
  }, [activeRow, listId])

  // 打开时焦点进输入框，关闭后还给原来的元素（切到别的对话时由那里的输入框接手）
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    inputRef.current?.focus({ preventScroll: true })
    // Esc 只关这一层：在捕获阶段拦下，后面的弹窗、朗读与生成都不受影响
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing) {
        event.stopPropagation()
        event.preventDefault()
        closeQuickSwitcher()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      const current = document.activeElement
      if (opener?.isConnected && (current === document.body || current === null)) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [])

  const activate = (row: QuickResult) => {
    closeQuickSwitcher()
    closeMobileSider()
    if (row.kind === 'character') {
      openCharacter(row.characterId)
    } else if (row.kind === 'chat') {
      selectSession(row.sessionId)
    } else {
      // 打开对话（不是当前对话时）也由 jumpToMessage 负责：对话打不开时不会留下悬着的目标
      jumpToMessage(row.sessionId, row.messageId)
    }
  }

  const renderRow = (row: QuickResult) => {
    const character = characterOf(row.characterId)
    const selected = row === activeRow
    return (
      <div
        key={row.id}
        id={optionId(row)}
        role="option"
        aria-selected={selected}
        className={styles.row}
        // 鼠标真的动了才跟着选中：列表滚动时指针下换了一行不算
        onMouseMove={() => {
          const index = rows.indexOf(row)
          if (index !== activeIndex) {
            setActive(index)
          }
        }}
        onClick={() => activate(row)}
      >
        {character ? <CharacterAvatar character={character} size={28} /> : null}
        {row.kind === 'character' ? (
          <span className={styles.text}>
            <span className={styles.title}>{marked(highlight(row.title, terms))}</span>
            {row.subtitle ? (
              <span className={styles.meta}>{marked(highlight(row.subtitle, terms))}</span>
            ) : null}
          </span>
        ) : row.kind === 'chat' ? (
          <>
            <span className={styles.text}>
              <span className={styles.title}>
                {row.title ? marked(highlight(row.title, terms)) : t('untitledChat')}
              </span>
              <span className={styles.meta}>
                {character?.name}
                {row.incognito ? ` · ${t('incognitoChat')}` : ''}
              </span>
            </span>
            <span className={styles.time}>{formatDividerTime(row.updatedAt, now, zh)}</span>
          </>
        ) : (
          <>
            <span className={styles.text}>
              <span className={styles.snippet}>{marked(row.snippet)}</span>
              <span className={styles.meta}>
                {row.role === 'user' ? t('quickSwitcherYou') : character?.name}
                {' · '}
                {row.chatTitle || t('untitledChat')}
              </span>
            </span>
            <span className={styles.time}>{formatDividerTime(row.createdAt, now, zh)}</span>
          </>
        )}
      </div>
    )
  }

  return createPortal(
    <div
      className={styles.overlay}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          closeQuickSwitcher()
        }
      }}
    >
      <div
        className={styles.panel}
        role="dialog"
        aria-modal="true"
        aria-label={t('quickSwitcherTitle')}
      >
        <div className={styles.inputRow}>
          <span className={styles.searchIcon}>
            <IconSearchOutline16 />
          </span>
          <input
            ref={inputRef}
            className={styles.input}
            type="text"
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeRow ? optionId(activeRow) : undefined}
            aria-label={t('quickSwitcherTitle')}
            placeholder={t('quickSwitcherPlaceholder')}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) {
                return
              }
              if (event.key === 'Enter') {
                event.preventDefault()
                if (activeRow) {
                  activate(activeRow)
                }
                return
              }
              if (event.key === 'Tab') {
                // 面板里只有输入框接收焦点
                event.preventDefault()
                return
              }
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                const next = moveSelection(event.key, activeIndex, rows.length)
                if (next !== null) {
                  event.preventDefault()
                  setActive(Math.max(0, next))
                }
              }
            }}
          />
        </div>
        <div
          ref={listRef}
          id={listId}
          className={styles.list}
          role="listbox"
          aria-label={t('quickSwitcherTitle')}
          // 点结果时焦点留在输入框
          onMouseDown={(event) => event.preventDefault()}
        >
          {groups.map((group) => (
            <div
              key={group.key}
              role="group"
              aria-labelledby={`${listId}-${group.key}`}
              className={styles.group}
            >
              <div id={`${listId}-${group.key}`} className={styles.groupLabel}>
                {group.label}
              </div>
              {group.items.map(renderRow)}
            </div>
          ))}
          {rows.length === 0 && termKey && !searching ? (
            <div className={styles.empty} role="status">
              <div className={styles.emptyTitle}>
                {t('quickSwitcherEmpty', { query: query.trim() })}
              </div>
              <div>{t('quickSwitcherEmptyHint')}</div>
            </div>
          ) : null}
        </div>
        <div className={styles.footer}>
          <span className={styles.hints}>
            <span className={styles.hint}>
              <kbd className="jx-kbd">↑</kbd>
              <kbd className="jx-kbd">↓</kbd>
              {t('quickSwitcherHintMove')}
            </span>
            <span className={styles.hint}>
              <kbd className="jx-kbd">{formatShortcut('enter')}</kbd>
              {t('quickSwitcherHintOpen')}
            </span>
            <span className={styles.hint}>
              <kbd className="jx-kbd">Esc</kbd>
              {t('quickSwitcherHintClose')}
            </span>
          </span>
          {searching ? (
            <span className={styles.searching} role="status">
              {t('quickSwitcherSearching')}
            </span>
          ) : null}
        </div>
      </div>
    </div>,
    document.body
  )
}
