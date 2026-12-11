import {
  Component,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { flushSync } from 'react-dom'
import clsx from 'clsx'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { useWallpaper } from '../../services/backgrounds.js'
import {
  buildMessageVersions,
  findMemorySource,
  getVisibleMessages,
  versionsToReveal,
  type MessageVersions,
} from '../../services/chat/branches.js'
import type { Character } from '../../services/characters/types.js'
import { selectMessageVersion } from '../../services/chat/store.js'
import { formatDividerTime, needsTimeDivider } from '../../services/chat/timeline.js'
import type { Message, Session } from '../../services/chat/types.js'
import { useSettings } from '../../services/settings.js'
import { formatDay } from '../../utils/format.js'
import { Modal } from '../base/Modal.js'
import { IconArrowDownOutline16 } from '../base/shellIcons.js'
import { HelpCard, useHelpDays } from '../care/HelpCard.js'
import { closeSearchPanel } from '../search/searchPanelState.js'
import { AssistantMessage } from './AssistantMessage.js'
import type { SelectMessageVersion } from './BranchSwitcher.js'
import { GreetingMessage } from './GreetingMessage.js'
import { clearJump, useJump } from './jumpState.js'
import { ScrollToBottomContext } from './scrollContext.js'
import { UserMessage } from './UserMessage.js'
import {
  anchorCorrection,
  buildOffsets,
  calibration,
  estimateRowHeight,
  MAX_ANCHORS,
  needsImmediateRender,
  nextRange,
  pickAnchors,
  rangeAround,
  resizeShift,
  shapeOfText,
  showsLatestButton,
  spacerHeights,
  tailRange,
  type RowRange,
  type RowShape,
  type ScrollAnchor,
} from './windowing.js'

import styles from './MessageList.module.css'

/** 距底部小于该值时视为在底部，流式内容增长时跟随 */
const STICKY_THRESHOLD = 40
/** 跳到某条消息后高亮多久 */
const HIGHLIGHT_MS = 1300
/** 有输入焦点或被选中文字的行会留在页面里；跨度超过这么多行就不再迁就，照常回收 */
const MAX_PINNED_SPAN = 300
const EMPTY_VERSIONS: MessageVersions = { ids: [], index: -1 }
const ROW_SELECTOR = '[data-message-row]'

// ---------- 行高的记录与估算 ----------

/** 每段对话量到的行高（按消息 ID），连同量的时候消息栏的宽度；回到刚看过的对话时滚动条立刻是准的 */
type HeightCache = { width: number; heights: Map<string, number> }
const heightCaches = new Map<string, HeightCache>()
const MAX_HEIGHT_CACHES = 6

const heightCacheOf = (sessionId: string): HeightCache => {
  let cache = heightCaches.get(sessionId)
  if (cache) {
    // 最近用过的排到最后
    heightCaches.delete(sessionId)
  } else {
    cache = { width: 0, heights: new Map() }
  }
  heightCaches.set(sessionId, cache)
  for (const key of heightCaches.keys()) {
    if (heightCaches.size <= MAX_HEIGHT_CACHES) {
      break
    }
    heightCaches.delete(key)
  }
  return cache
}

/** 估算的校准：所有量过的行的「真实高度 ÷ 估算高度」，整个应用共用，字号与间距变化后估算自己跟上 */
const calibrationSamples = { measured: 0, estimated: 0, count: 0 }

/** 文字大小改了：所有对话量过的行高都不再作数，校准从头再来 */
const forgetMeasuredHeights = () => {
  for (const cache of heightCaches.values()) {
    cache.heights.clear()
  }
  calibrationSamples.measured = 0
  calibrationSamples.estimated = 0
  calibrationSamples.count = 0
}

const shapes = new WeakMap<Message, RowShape>()

/** 一条消息的文字量；消息对象不可变，按对象缓存，流式输出时只有正在增长的那条会重算 */
const shapeOf = (message: Message): RowShape => {
  let shape = shapes.get(message)
  if (!shape) {
    if (message.role === 'user') {
      shape = shapeOfText('user', message.content, message.files.length)
    } else {
      let text = ''
      for (const block of message.blocks) {
        if (block.type === 'text') {
          text += block.text
        }
      }
      shape = shapeOfText('assistant', text)
    }
    shapes.set(message, shape)
  }
  return shape
}

// ---------- 锚定：列表更新前后，视口里的内容留在原地 ----------

/**
 * 在列表每次提交前记下锚点（视口里的前几行及其位置），提交后把滚动位置补回来。
 * getSnapshotBeforeUpdate 是 React 里唯一能在 DOM 变动之前读到布局的时机，所以这里用类组件。
 */
class AnchorKeeper extends Component<{
  capture: () => ScrollAnchor[]
  restore: (anchors: ScrollAnchor[]) => void
  children: ReactNode
}> {
  override getSnapshotBeforeUpdate() {
    return this.props.capture()
  }

  override componentDidUpdate(_props: unknown, _state: unknown, snapshot: ScrollAnchor[]) {
    this.props.restore(snapshot)
  }

  override render() {
    return this.props.children
  }
}

// ---------- 一行 ----------

/**
 * 列表里的一行：一条消息，连同它上方的时间分隔、前情提要线和下方的「角色设定已更新」。
 * 每一行自成一个块（见样式里的 .row），高度可以单独量、相加，离开视口后整行从页面里拿掉。
 */
const MessageRow = memo(function MessageRow({
  sessionId,
  session,
  message,
  character,
  timeLabel,
  contextDivider,
  cardUpdated,
  helpDay,
  grouped,
  isFirst,
  isLast,
  nearLast,
  streaming,
  busy,
  versions,
  highlight,
  onSelectVersion,
}: {
  sessionId: string
  /** 只在需要显示前情提要线的那一行传入，其余行不随会话更新而重绘 */
  session: Session | null
  message: Message
  character: Character
  /** 上方时间分隔线的文字；没有分隔线时为 null */
  timeLabel: string | null
  contextDivider: boolean
  cardUpdated: boolean
  /** 这一轮下面要出现求助卡片时，那一轮提问所在的「天」（见 useHelpDays）；否则为 null */
  helpDay: string | null
  /** 与上一条消息是同一个说话人、且中间没有分隔线：可以省掉头像与名字 */
  grouped: boolean
  isFirst: boolean
  isLast: boolean
  /** 最后一条或倒数第二条（用户消息的操作按钮据此显示） */
  nearLast: boolean
  streaming: boolean
  busy: boolean
  versions: MessageVersions
  /** 跳到这一行后的高亮：每次跳转一个新的编号（连续两次跳到同一行也会再亮一次）；不高亮时为 0 */
  highlight: number
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  return (
    <div
      className={clsx(styles.row, highlight !== 0 && styles.jumpHighlight)}
      data-message-row={message.id}
      data-grouped={grouped || undefined}
    >
      {/* 按跳转的编号换一个新元素，动画从头播放 */}
      {highlight === 0 ? null : <span key={highlight} className={styles.jumpFlash} aria-hidden />}
      {timeLabel === null ? null : (
        <div className={styles.timeDivider} role="separator">
          {timeLabel}
        </div>
      )}
      {message.role === 'user' ? (
        <>
          {contextDivider && session ? (
            <ContextDivider session={session} name={character.name} />
          ) : null}
          <UserMessage
            sessionId={sessionId}
            message={message}
            isFirst={isFirst}
            isLast={nearLast}
            busy={busy}
            versions={versions}
            onSelectVersion={onSelectVersion}
          />
        </>
      ) : (
        // 说话人分组：grouped 为真时这条消息紧跟同一个角色的上一条，头像与名字可以省掉
        <AssistantMessage
          sessionId={sessionId}
          message={message}
          character={character}
          isLast={isLast}
          streaming={streaming}
          busy={busy}
          versions={versions}
          onSelectVersion={onSelectVersion}
        />
      )}
      {/* 用户的话里有伤害自己的念头时，这一轮下面出现求助卡片（与模型怎么回答无关） */}
      {helpDay === null ? null : <HelpCard sessionId={sessionId} day={helpDay} />}
      {cardUpdated ? (
        <div className={styles.contextStart} role="note">
          <span>{t('characterCardUpdated')}</span>
        </div>
      ) : null}
    </div>
  )
})

export const MessageList = ({
  session,
  character,
  streaming,
  footer,
}: {
  session: Session
  /** 这段对话的角色 */
  character: Character
  streaming: boolean
  footer: React.ReactNode
}) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const textSize = useSettings((state) => state.textSize)
  const isMobile = useIsMobile()
  // 叠在背景图上时与窄窗口一样由内层滚动，输入框留在滚动区之外，消息不会从输入框背后透出来。
  const innerScroll = useWallpaper((state) => state.active) || isMobile
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const rowsRef = useRef<HTMLDivElement>(null)
  const stickyRef = useRef(true)
  const scrollTopRef = useRef(0)
  const restoreScrollRef = useRef<{ messageId: string; top: number } | null>(null)
  /** 已把跳转目标放进页面、等它渲染出来后滚过去（见下方「跳到某条消息」） */
  const pendingJumpRef = useRef<{ messageId: string; top: number | null } | null>(null)
  const sessionId = session.id
  const messages = useMemo(() => getVisibleMessages(session), [session])
  const helpDays = useHelpDays(messages)
  const lastIndex = messages.length - 1
  const lastMessageId = messages.at(-1)?.id

  // ---------- 行高 ----------
  const cacheRef = useRef<HeightCache | null>(null)
  const cacheSessionRef = useRef<string | null>(null)
  /** 估算的校准系数：进入一段对话时取一次，之后不变，没渲染的行高度才稳定 */
  const scaleRef = useRef(1)
  /** 量到的行高有变化时递增，据此重算各行位置 */
  const measuredVersionRef = useRef(0)
  /** 消息栏变宽变窄、文字大小改变后递增：量到的行高作废，占位要按估算重画 */
  const [layoutVersion, setLayoutVersion] = useState(0)
  if (cacheSessionRef.current !== sessionId) {
    cacheSessionRef.current = sessionId
    cacheRef.current = heightCacheOf(sessionId)
    measuredVersionRef.current += 1
    scaleRef.current = calibration(
      calibrationSamples.measured,
      calibrationSamples.estimated,
      calibrationSamples.count
    )
  }

  // 档案在对话中途被修改的位置：在这些消息之后标一条「角色设定已更新」
  const cardUpdates = useMemo(
    () => new Set(session.cardUpdates?.map((item) => item.afterMessageId)),
    [session.cardUpdates]
  )
  const contextStartId = session.contextStartId

  /** 一行上下附带几条分隔线（估算高度用） */
  const dividersOf = useCallback(
    (index: number) => {
      const message = messages[index]
      if (!message) {
        return 0
      }
      const previous = messages[index - 1]
      return (
        (needsTimeDivider(previous?.createdAt, message.createdAt) ? 1 : 0) +
        (message.id === contextStartId && index > 0 ? 1 : 0) +
        (cardUpdates.has(message.id) ? 1 : 0)
      )
    },
    [messages, contextStartId, cardUpdates]
  )

  const messagesRef = useRef(messages)
  messagesRef.current = messages
  const dividersOfRef = useRef(dividersOf)
  dividersOfRef.current = dividersOf
  const offsetsMemo = useRef<{
    messages: Message[]
    version: number
    width: number
    offsets: Float64Array
  } | null>(null)
  /** 各行顶部的位置：量过的行用量到的高度，其余按文字量估算。结果按（消息、测量版本、宽度）缓存 */
  const getOffsets = useCallback((): Float64Array => {
    const list = messagesRef.current
    const cache = cacheRef.current as HeightCache
    const memo = offsetsMemo.current
    if (
      memo &&
      memo.messages === list &&
      memo.version === measuredVersionRef.current &&
      memo.width === cache.width
    ) {
      return memo.offsets
    }
    const width = cache.width || 680
    const rowHeights = new Float64Array(list.length)
    for (let index = 0; index < list.length; index += 1) {
      const message = list[index] as Message
      const measured = cache.heights.get(message.id)
      rowHeights[index] =
        measured ??
        estimateRowHeight(
          { ...shapeOf(message), dividers: dividersOfRef.current(index) },
          width,
          scaleRef.current
        )
    }
    const offsets = buildOffsets(rowHeights)
    offsetsMemo.current = {
      messages: list,
      version: measuredVersionRef.current,
      width: cache.width,
      offsets,
    }
    return offsets
  }, [])

  // ---------- 窗口：页面里只放视口附近的行 ----------
  const viewportHeight = () => scrollRef.current?.clientHeight || window.innerHeight
  const windowKey = `${sessionId}:${lastMessageId ?? ''}`
  const [windowState, setWindowState] = useState<{ key: string; range: RowRange }>(() => ({
    key: windowKey,
    range: tailRange(getOffsets(), viewportHeight()),
  }))
  let range = windowState.range
  if (windowState.key !== windowKey) {
    // 换了对话或来了新消息：回到底部。切换回答版本、跳到某条消息时留在原处，由下方的逻辑定位。
    const keepPlace =
      (restoreScrollRef.current !== null || pendingJumpRef.current !== null) &&
      windowState.key.startsWith(`${sessionId}:`)
    if (!keepPlace) {
      // 在这次提交的测量与窗口校正之前就定下来：它们要按「贴着底部」来算，而不是按上一段对话的滚动位置
      stickyRef.current = true
      range = tailRange(getOffsets(), viewportHeight())
    }
    setWindowState({ key: windowKey, range })
  }
  // 消息变少（删除、切换版本）后窗口不能越界
  if (range.end > messages.length || range.start >= range.end) {
    const end = Math.min(messages.length, Math.max(range.end, 1))
    range = { start: Math.max(0, Math.min(range.start, end - 1)), end }
  }
  const rangeRef = useRef(range)
  rangeRef.current = range

  const indexOfId = useMemo(() => {
    const map = new Map<string, number>()
    messages.forEach((message, index) => map.set(message.id, index))
    return map
  }, [messages])
  const indexOfIdRef = useRef(indexOfId)
  indexOfIdRef.current = indexOfId

  /** 应当留在页面里的行：正在输入（编辑消息）的行、被选中文字的行 */
  const pinnedRange = useCallback((): RowRange | null => {
    const rows = rowsRef.current
    if (!rows) {
      return null
    }
    const indexes: number[] = []
    const add = (node: Node | null) => {
      const element = node instanceof Element ? node : (node?.parentElement ?? null)
      const row = element?.closest<HTMLElement>(ROW_SELECTOR)
      const index =
        row && rows.contains(row)
          ? indexOfIdRef.current.get(row.dataset.messageRow ?? '')
          : undefined
      if (index !== undefined) {
        indexes.push(index)
      }
    }
    // 只迁就正在输入的地方（编辑消息的文本框）；按钮上的焦点不算，否则点过一次按钮的行会一直留着
    const active = document.activeElement
    if (
      active instanceof HTMLElement &&
      (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || active.isContentEditable)
    ) {
      add(active)
    }
    const selection = document.getSelection()
    if (selection && !selection.isCollapsed) {
      add(selection.anchorNode)
      add(selection.focusNode)
    }
    if (indexes.length === 0) {
      return null
    }
    const pinned = { start: Math.min(...indexes), end: Math.max(...indexes) + 1 }
    return pinned.end - pinned.start > MAX_PINNED_SPAN ? null : pinned
  }, [])

  /**
   * 当前真正在滚动的那一层。窗口刚跨过窄屏断点时，样式先于组件切换了滚动层：这一瞬间登记着的滚动层
   * 已经不再包着这些行（或没有盒子），按它读出来的位置都不作数，返回 null，等组件切换过来再说。
   */
  const activeScroller = useCallback(() => {
    const scroll = scrollRef.current
    const rows = rowsRef.current
    if (!scroll || !rows || scroll.clientHeight === 0) {
      return null
    }
    // 行都在滚动层里面：它的可滚动高度不可能比行的总高度还小
    return scroll.scrollHeight + 1 < rows.offsetHeight ? null : scroll
  }, [])

  /** 视口相对第一行顶部的位置 */
  const readViewport = useCallback(() => {
    const scroll = activeScroller()
    const rows = rowsRef.current
    if (!scroll || !rows) {
      return null
    }
    const top = scroll.getBoundingClientRect().top - rows.getBoundingClientRect().top
    return { top, bottom: top + scroll.clientHeight }
  }, [activeScroller])

  /**
   * 按当前滚动位置校正窗口：还盖得住视口就不动。urgent（滚动事件里）：已渲染的行连视口都盖不住时
   * 当场同步渲染，不等下一帧——否则拖动滚动条、按 Home / End 时会先露出一帧空白。
   */
  const syncWindow = useCallback(
    (urgent = false) => {
      const view = readViewport()
      if (!view) {
        return
      }
      const current = rangeRef.current
      const offsets = getOffsets()
      const next = nextRange(offsets, current, view.top, view.bottom, pinnedRange())
      if (next === current) {
        return
      }
      rangeRef.current = next
      const update = () => setWindowState((state) => ({ ...state, range: next }))
      if (urgent && needsImmediateRender(offsets, current, view.top, view.bottom)) {
        flushSync(update)
      } else {
        update()
      }
    },
    [getOffsets, pinnedRange, readViewport]
  )

  /** 每个行元素上一次的高度：行自己变高变矮（图片、代码块、流式文字）时据此补偿滚动位置 */
  const rowHeights = useRef(new WeakMap<Element, number>())
  /** 已接上尺寸监听的行元素 */
  const observedRows = useRef(new Set<Element>())

  /**
   * 量一遍页面里的行，记下高度。消息栏的宽度变了时返回 'width'：这时以前量的高度全部作废，
   * 各行的位置要按新的估算重排，而页面里的占位还是旧的——要等列表按新位置重画（这里会安排）之后
   * 才能按滚动位置校正窗口，否则视口会被对到别的行上去。
   */
  const measureRows = useCallback((): 'width' | 'heights' | null => {
    const rows = rowsRef.current
    const content = contentRef.current
    if (!rows || !content) {
      return null
    }
    const cache = cacheRef.current as HeightCache
    let changed: 'width' | 'heights' | null = null
    const width = content.clientWidth
    if (width > 0 && Math.abs(width - cache.width) > 0.5) {
      // 宽度变了：没渲染的行以前量的高度不再可信
      cache.width = width
      cache.heights.clear()
      changed = 'width'
      setLayoutVersion((version) => version + 1)
    }
    for (const row of rows.querySelectorAll<HTMLElement>(`:scope > ${ROW_SELECTOR}`)) {
      const id = row.dataset.messageRow
      if (!id) {
        continue
      }
      const height = row.getBoundingClientRect().height
      const previous = cache.heights.get(id)
      if (previous === undefined || Math.abs(previous - height) > 0.5) {
        cache.heights.set(id, height)
        changed ??= 'heights'
        if (previous === undefined) {
          const index = indexOfIdRef.current.get(id)
          const message = index === undefined ? undefined : messagesRef.current[index]
          if (message && index !== undefined) {
            calibrationSamples.measured += height
            calibrationSamples.estimated += estimateRowHeight(
              { ...shapeOf(message), dividers: dividersOfRef.current(index) },
              cache.width || 680,
              1
            )
            calibrationSamples.count += 1
          }
        }
      }
      // 只给新出现的行记下初始高度：已有记录的行，高度变化留给尺寸监听去比较、补偿滚动位置
      if (!rowHeights.current.has(row)) {
        rowHeights.current.set(row, height)
      }
    }
    if (changed) {
      measuredVersionRef.current += 1
    }
    return changed
  }, [])
  const [previousVersions, setPreviousVersions] = useState(() =>
    buildMessageVersions(session, new Map())
  )
  const versions = useMemo(
    () => buildMessageVersions(session, previousVersions),
    [session, previousVersions]
  )
  if (versions !== previousVersions) {
    setPreviousVersions(versions)
  }
  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current
    if (el && stickyRef.current) {
      el.scrollTop = el.scrollHeight
      scrollTopRef.current = el.scrollTop
    }
  }, [])

  // ---------- 「回到最新」 ----------
  const [latestShown, setLatestShown] = useState(false)
  /** 离开底部够远（且不再跟随）时出现；滚动、内容增长后重新判断 */
  const updateLatest = useCallback(() => {
    const el = activeScroller()
    if (!el) {
      return
    }
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    setLatestShown(!stickyRef.current && showsLatestButton(distance, el.clientHeight))
  }, [activeScroller])

  /** 最近一次滚动后视口里的前几行：切换滚动层（窄窗口、聊天背景）、文字大小改变时据此恢复阅读位置 */
  const lastAnchorRef = useRef<ScrollAnchor[]>([])
  /** 锚点行现在的顶部（相对视口顶部）；不在页面里时为 undefined */
  const anchorTop = useCallback((id: string) => {
    const scroll = scrollRef.current
    const row = rowsRef.current?.querySelector<HTMLElement>(
      `:scope > [data-message-row="${CSS.escape(id)}"]`
    )
    return row && scroll
      ? row.getBoundingClientRect().top - scroll.getBoundingClientRect().top
      : undefined
  }, [])

  /** 这次更新里行高的变化已经补过：记下现在的高度，尺寸监听不再重复补偿 */
  const settleRowHeights = useCallback(() => {
    for (const item of rowsRef.current?.querySelectorAll<HTMLElement>(`:scope > ${ROW_SELECTOR}`) ??
      []) {
      rowHeights.current.set(item, item.getBoundingClientRect().height)
    }
  }, [])

  /**
   * 把上次记下的阅读位置对回来：记下的几行里第一行还在页面里，就把它放回原来离视口顶部的距离。
   * 消息栏变宽变窄时用它：窗口跨过窄屏断点那一下，列表是在旧的布局（边栏还在）里重画的，
   * 那时记下的锚点不可信；以用户最后一次滚动时看到的为准。返回是否对上了。
   */
  const realignRemembered = useCallback(
    (el: HTMLElement) => {
      const anchors = lastAnchorRef.current
      if (!anchors.some((anchor) => anchorTop(anchor.id) !== undefined)) {
        return false
      }
      const shift = anchorCorrection(anchors, anchorTop)
      if (Math.abs(shift) > 0.5) {
        el.scrollTop += shift
        scrollTopRef.current = el.scrollTop
      }
      settleRowHeights()
      return true
    },
    [anchorTop, settleRowHeights]
  )

  // 内容、键盘和输入框高度变化时，继续遵循当前跟随状态。
  useLayoutEffect(() => {
    const content = contentRef.current
    const scroll = scrollRef.current
    if (!content || !scroll) {
      return
    }
    const observer = new ResizeObserver(() => {
      scrollToBottom()
      // 宽度变化后：先回到用户最后看到的那一行，再重新量行高；窗口等列表按新的位置重画之后再校正（见 measureRows）
      if (Math.abs(content.clientWidth - (cacheRef.current as HeightCache).width) > 0.5) {
        const el = activeScroller()
        if (el && !stickyRef.current) {
          realignRemembered(el)
        }
        measureRows()
      }
      updateLatest()
    })
    observer.observe(content)
    observer.observe(scroll)
    return () => observer.disconnect()
  }, [innerScroll, scrollToBottom, measureRows, updateLatest, activeScroller, realignRemembered])

  /** 视口上方的行变高变矮之后补滚动位置（见 resizeShift）；贴着底部跟随时由 scrollToBottom 负责 */
  const applyShift = useCallback(
    (
      scroll: HTMLElement,
      rows: { previous: number | undefined; height: number; top: number }[]
    ) => {
      if (stickyRef.current) {
        return
      }
      const shift = resizeShift(rows, scroll.getBoundingClientRect().top)
      if (Math.abs(shift) > 0.5) {
        scroll.scrollTop += shift
        scrollTopRef.current = scroll.scrollTop
      }
    },
    []
  )

  /**
   * 列表重画时，有的行已经变了高、尺寸监听却还没回调（图片刚解码、代码块刚高亮、文字大小刚改）：
   * 当场补上，再记锚点。否则锚点记下的是已经被挤走的位置，这一次补偿就漏掉了。
   */
  const compensateResizedRows = useCallback(() => {
    const scroll = activeScroller()
    const rows = rowsRef.current
    if (!scroll || !rows) {
      return
    }
    const changed: { previous: number | undefined; height: number; top: number }[] = []
    for (const row of rows.querySelectorAll<HTMLElement>(`:scope > ${ROW_SELECTOR}`)) {
      const rect = row.getBoundingClientRect()
      const previous = rowHeights.current.get(row)
      if (previous !== undefined && Math.abs(previous - rect.height) > 0.5) {
        changed.push({ previous, height: rect.height, top: rect.top })
      }
      rowHeights.current.set(row, rect.height)
    }
    if (changed.length > 0) {
      applyShift(scroll, changed)
    }
  }, [activeScroller, applyShift])

  // 行自己的高度变化（不经过列表更新）：视口上方的行变了多少，滚动位置就补多少
  const rowObserver = useRef<ResizeObserver | null>(null)
  useLayoutEffect(() => {
    const observer = new ResizeObserver((entries) => {
      const scroll = activeScroller()
      if (!scroll) {
        return
      }
      const cache = cacheRef.current as HeightCache
      const resized: { previous: number | undefined; height: number; top: number }[] = []
      let changed = false
      for (const entry of entries) {
        const row = entry.target as HTMLElement
        const id = row.dataset.messageRow
        if (!id || !row.isConnected) {
          continue
        }
        const height = entry.borderBoxSize[0]?.blockSize ?? row.getBoundingClientRect().height
        const previous = rowHeights.current.get(row)
        rowHeights.current.set(row, height)
        if (Math.abs((cache.heights.get(id) ?? -1) - height) > 0.5) {
          cache.heights.set(id, height)
          changed = true
        }
        resized.push({ previous, height, top: row.getBoundingClientRect().top })
      }
      if (changed) {
        measuredVersionRef.current += 1
      }
      applyShift(scroll, resized)
    })
    rowObserver.current = observer
    const observed = observedRows.current
    return () => {
      observer.disconnect()
      observed.clear()
      rowObserver.current = null
    }
  }, [activeScroller, applyShift])

  // 每次提交后：新进入页面的行量高度、接上尺寸监听，离开页面的行解除监听；
  // 有新行时再看窗口还够不够（估算偏差大时补一轮）。没有新行时不读布局，流式输出的每一帧都很轻。
  const measuredLayoutRef = useRef(-1)
  useLayoutEffect(() => {
    const rows = rowsRef.current
    const observer = rowObserver.current
    if (!rows || !observer) {
      return
    }
    const observed = observedRows.current
    for (const row of observed) {
      if (!row.isConnected) {
        observer.unobserve(row)
        observed.delete(row)
      }
    }
    let added = false
    for (const row of rows.querySelectorAll<HTMLElement>(`:scope > ${ROW_SELECTOR}`)) {
      if (!observed.has(row)) {
        observed.add(row)
        observer.observe(row)
        added = true
      }
    }
    if (added || measuredLayoutRef.current !== layoutVersion) {
      measuredLayoutRef.current = layoutVersion
      const change = measureRows()
      // 跟随底部时先贴到底再校正窗口：窗口要按底部的视口来算
      scrollToBottom()
      if (change !== 'width') {
        syncWindow()
      }
    }
  })

  /** 锚点：视口里的前几行。贴着底部跟随时不需要（由 scrollToBottom 负责） */
  const captureAnchor = useCallback((): ScrollAnchor[] => {
    const scroll = activeScroller()
    const rows = rowsRef.current
    if (!scroll || !rows || stickyRef.current) {
      return []
    }
    compensateResizedRows()
    const viewTop = scroll.getBoundingClientRect().top
    const viewHeight = scroll.clientHeight
    const candidates: { id: string; top: number; bottom: number }[] = []
    for (const row of rows.querySelectorAll<HTMLElement>(`:scope > ${ROW_SELECTOR}`)) {
      const rect = row.getBoundingClientRect()
      if (rect.top - viewTop >= viewHeight || candidates.length >= MAX_ANCHORS) {
        break
      }
      if (rect.bottom - viewTop > 0) {
        candidates.push({
          id: row.dataset.messageRow ?? '',
          top: rect.top - viewTop,
          bottom: rect.bottom - viewTop,
        })
      }
    }
    return pickAnchors(candidates, viewHeight)
  }, [activeScroller, compensateResizedRows])

  const restoreAnchor = useCallback(
    (anchors: ScrollAnchor[]) => {
      const scroll = scrollRef.current
      if (anchors.length === 0 || !scroll || stickyRef.current) {
        return
      }
      const shift = anchorCorrection(anchors, anchorTop)
      if (Math.abs(shift) > 0.5) {
        scroll.scrollTop += shift
        scrollTopRef.current = scroll.scrollTop
      }
      settleRowHeights()
    },
    [anchorTop, settleRowHeights]
  )

  /** 记下现在视口里的前几行；视口里暂时没有行（刚拖动滚动条，新的行还没换上来）时不记 */
  const rememberAnchor = useCallback(() => {
    lastAnchorRef.current = stickyRef.current ? [] : captureAnchor()
  }, [captureAnchor])

  // ---------- 跳到某条消息 ----------
  const jump = useJump((state) => (state.target?.sessionId === sessionId ? state.target : null))
  const [highlight, setHighlight] = useState<{ messageId: string; nonce: number } | null>(null)
  // 用布局阶段的副作用：刚打开对话就要跳转时，不先画一帧底部再跳
  useLayoutEffect(() => {
    if (!jump) {
      return
    }
    // 记忆的出处：读到对话之后才知道是哪一条回答；找不到（已删除、已撤销）时停在对话末尾
    const messageId =
      'messageId' in jump ? jump.messageId : findMemorySource(session, jump.memoryId)
    if (messageId === null) {
      clearJump(jump)
      return
    }
    const index = indexOfId.get(messageId)
    if (index === undefined) {
      // 目标在别的回答版本里：依次切过去（正在生成时不能切换版本，放弃这次跳转）
      const reveal = streaming ? null : versionsToReveal(session, messageId)
      if (!reveal || reveal.length === 0) {
        clearJump(jump)
        return
      }
      restoreScrollRef.current = null
      for (const id of reveal) {
        selectMessageVersion(sessionId, id)
      }
      return
    }
    stickyRef.current = false
    setLatestShown(false)
    pendingJumpRef.current = { messageId, top: null }
    const target = rangeAround(getOffsets(), index, viewportHeight())
    rangeRef.current = target.range
    setWindowState((state) => ({ ...state, range: target.range }))
    setHighlight({ messageId, nonce: jump.nonce })
    clearJump(jump)
  }, [jump, indexOfId, session, sessionId, streaming, getOffsets])
  useEffect(() => {
    if (!highlight) {
      return
    }
    const timer = window.setTimeout(() => setHighlight(null), HIGHLIGHT_MS)
    return () => window.clearTimeout(timer)
  }, [highlight])
  // 目标行渲染出来之后，按它的真实位置滚过去：跳转时放在视口上方，恢复阅读位置时放回原来的高度
  useLayoutEffect(() => {
    const pending = pendingJumpRef.current
    const scroll = scrollRef.current
    const rows = rowsRef.current
    if (!pending || !scroll || !rows) {
      return
    }
    const row = rows.querySelector<HTMLElement>(
      `:scope > [data-message-row="${CSS.escape(pending.messageId)}"]`
    )
    if (!row) {
      return
    }
    pendingJumpRef.current = null
    stickyRef.current = false
    const offset = row.getBoundingClientRect().top - scroll.getBoundingClientRect().top
    scroll.scrollTop += offset - (pending.top ?? Math.min(scroll.clientHeight / 3, 160))
    scrollTopRef.current = scroll.scrollTop
    settleRowHeights()
    rememberAnchor()
    syncWindow()
    updateLatest()
  })

  // 切换版本后将选择器留在原位置，避免回答长短变化导致操作区跳出视口。
  useLayoutEffect(() => {
    const anchor = restoreScrollRef.current
    const scroll = scrollRef.current
    if (anchor && scroll) {
      const switcher = scroll.querySelector<HTMLElement>(
        `[data-message-version="${CSS.escape(anchor.messageId)}"]`
      )
      if (switcher) {
        scroll.scrollTop += switcher.getBoundingClientRect().top - anchor.top
        scrollTopRef.current = scroll.scrollTop
        settleRowHeights()
      }
      restoreScrollRef.current = null
      syncWindow()
      rememberAnchor()
      return
    }
    if (pendingJumpRef.current) {
      return
    }
    stickyRef.current = true
    lastAnchorRef.current = []
    setLatestShown(false)
    scrollToBottom()
  }, [sessionId, lastMessageId, scrollToBottom, syncWindow, settleRowHeights, rememberAnchor])

  useEffect(closeSearchPanel, [sessionId, lastMessageId])

  const selectVersion = useCallback(
    (messageId: string, anchorTop: number) => {
      if (streaming) {
        return
      }
      restoreScrollRef.current = { messageId, top: anchorTop }
      stickyRef.current = false
      closeSearchPanel()
      selectMessageVersion(sessionId, messageId)
    },
    [sessionId, streaming]
  )

  /**
   * 回到上次记下的阅读位置（换了滚动层、文字大小变了）：按那几行恢复，而不是按像素。
   * 那几行已不在页面里时，把第一行放回页面、等它渲染出来再滚过去。
   */
  const restoreRemembered = useCallback(
    (el: HTMLElement) => {
      if (realignRemembered(el)) {
        return
      }
      const first = lastAnchorRef.current[0]
      const index = first ? indexOfIdRef.current.get(first.id) : undefined
      el.scrollTop = scrollTopRef.current
      if (first && index !== undefined) {
        const target = rangeAround(getOffsets(), index, el.clientHeight || window.innerHeight)
        pendingJumpRef.current = { messageId: first.id, top: first.top }
        rangeRef.current = target.range
        setWindowState((state) => ({ ...state, range: target.range }))
      }
    },
    [getOffsets, realignRemembered]
  )

  // 文字大小改了：所有量过的行高作废，按上次的阅读位置留在原处
  const textSizeRef = useRef(textSize)
  useLayoutEffect(() => {
    if (textSizeRef.current === textSize) {
      return
    }
    textSizeRef.current = textSize
    forgetMeasuredHeights()
    measuredVersionRef.current += 1
    const el = activeScroller()
    if (stickyRef.current) {
      scrollToBottom()
    } else if (el) {
      restoreRemembered(el)
    }
    setLayoutVersion((version) => version + 1)
  }, [textSize, activeScroller, scrollToBottom, restoreRemembered])

  // 跨移动端断点时切换滚动层，并保持输入框及当前阅读位置。
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) {
      return
    }
    if (stickyRef.current) {
      scrollToBottom()
    } else {
      restoreRemembered(el)
    }
    const onScroll = () => {
      // 样式先于组件切换了滚动层的那一瞬间，旧滚动层发出的滚动事件不作数
      if (activeScroller() !== el) {
        return
      }
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICKY_THRESHOLD
      // 仅在用户向上滚动时停止跟随底部，布局或内容增高时保持跟随状态。
      if (nearBottom) {
        stickyRef.current = true
      } else if (el.scrollTop < scrollTopRef.current) {
        stickyRef.current = false
      }
      scrollTopRef.current = el.scrollTop
      syncWindow(true)
      rememberAnchor()
      updateLatest()
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [
    innerScroll,
    scrollToBottom,
    syncWindow,
    rememberAnchor,
    activeScroller,
    restoreRemembered,
    updateLatest,
  ])

  /** 「回到最新」：直接换上最后几行并贴到底部（几十万像素的长对话里不做平滑滚动） */
  const jumpToLatest = useCallback(() => {
    stickyRef.current = true
    pendingJumpRef.current = null
    lastAnchorRef.current = []
    const next = tailRange(getOffsets(), viewportHeight())
    rangeRef.current = next
    flushSync(() => {
      setWindowState((state) => ({ ...state, range: next }))
      setLatestShown(false)
    })
    scrollToBottom()
  }, [getOffsets, scrollToBottom])

  const offsets = getOffsets()
  const spacers = spacerHeights(offsets, range)
  const now = Date.now()
  /** 列表里的一行。说话人分组（grouped）在这里按上一条可见消息算出，交给 MessageRow */
  const renderRow = (index: number) => {
    const message = messages[index] as Message
    const previous = messages[index - 1]
    const timeLabel = needsTimeDivider(previous?.createdAt, message.createdAt)
      ? formatDividerTime(message.createdAt, now, zh)
      : null
    const contextDivider = message.role === 'user' && message.id === contextStartId && index > 0
    const last = index === lastIndex
    return (
      <MessageRow
        key={message.id}
        sessionId={sessionId}
        session={contextDivider ? session : null}
        message={message}
        character={character}
        timeLabel={timeLabel}
        contextDivider={contextDivider}
        cardUpdated={cardUpdates.has(message.id) && !(streaming && last)}
        helpDay={helpDays.get(message.id) ?? null}
        grouped={
          previous !== undefined &&
          previous.role === message.role &&
          timeLabel === null &&
          !contextDivider &&
          !cardUpdates.has(previous.id)
        }
        isFirst={index === 0 && !session.greeting}
        isLast={last}
        nearLast={last || index === lastIndex - 1}
        streaming={streaming && last}
        busy={streaming}
        versions={versions.get(message.id) ?? EMPTY_VERSIONS}
        highlight={highlight?.messageId === message.id ? highlight.nonce : 0}
        onSelectVersion={selectVersion}
      />
    )
  }
  const rows: ReactNode[] = []
  for (let index = range.start; index < range.end; index += 1) {
    rows.push(renderRow(index))
  }
  return (
    <ScrollToBottomContext.Provider value={scrollToBottom}>
      <div
        ref={innerScroll ? undefined : scrollRef}
        className={clsx(styles.container, innerScroll && styles.innerScroll)}
      >
        <div ref={innerScroll ? scrollRef : undefined} className={styles.scroll}>
          <div ref={contentRef} className={styles.column}>
            {session.greeting ? (
              <div className={styles.greeting}>
                <GreetingMessage
                  character={character}
                  greeting={session.greeting}
                  cacheKey={`${session.id}-greeting`}
                />
              </div>
            ) : null}
            <div ref={rowsRef} className={styles.rows} data-total-rows={messages.length}>
              <AnchorKeeper capture={captureAnchor} restore={restoreAnchor}>
                {spacers.top > 0 ? (
                  <div className={styles.spacer} style={{ height: spacers.top }} aria-hidden />
                ) : null}
                {rows}
                {spacers.bottom > 0 ? (
                  <div className={styles.spacer} style={{ height: spacers.bottom }} aria-hidden />
                ) : null}
              </AnchorKeeper>
            </div>
          </div>
        </div>
        {/* 输入框连同它上方的「回到最新」：按钮跟着输入框的高度走，不压住输入框 */}
        {/* data-latest-shown：「回到最新」出现时，输入框上方别的提示先让开（见 SessionView.module.css） */}
        <div
          className={clsx(styles.footer, innerScroll && styles.footerInner)}
          data-latest-shown={latestShown || undefined}
        >
          {latestShown ? (
            <button
              type="button"
              className={styles.latest}
              aria-label={t('scrollToLatest')}
              onClick={jumpToLatest}
            >
              <IconArrowDownOutline16 />
              <span>{t('scrollToLatest')}</span>
            </button>
          ) : null}
          {footer}
        </div>
      </div>
    </ScrollToBottomContext.Provider>
  )
}

/**
 * 上下文起点的分隔线：以上的内容已整理成前情提要（可以查看），或者只是不再发送给模型。
 * 让用户知道长对话里发生了什么，原始消息都还在。
 */
const ContextDivider = ({ session, name }: { session: Session; name: string }) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const [open, setOpen] = useState(false)
  const summary =
    session.contextSummary?.startId === session.contextStartId ? session.contextSummary : undefined
  return (
    <div className={styles.contextStart} role="note">
      {summary ? (
        <span>
          {t('contextSummarized', { name })}
          <button type="button" className={styles.contextAction} onClick={() => setOpen(true)}>
            {t('contextSummaryView')}
          </button>
        </span>
      ) : (
        <span>{t('contextTrimmed')}</span>
      )}
      {open && summary ? (
        <Modal
          title={t('contextSummaryTitle')}
          closable
          className={styles.summaryDialog}
          onClose={() => setOpen(false)}
        >
          <div className={styles.summaryMeta}>
            {t('contextSummaryNote', { date: formatDay(summary.createdAt, zh) ?? '' })}
          </div>
          <div className={styles.summaryText}>{summary.text}</div>
        </Modal>
      ) : null}
    </div>
  )
}
