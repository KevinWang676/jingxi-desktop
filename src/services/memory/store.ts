import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { classifyApiError } from '../api/errors.js'
import { getCharacter, hasCharacter, onCharacterDeleted } from '../characters/store.js'
import { JINGXI_ID } from '../characters/types.js'
import { canComplete, completeText } from '../chat/complete.js'
import { addHooks, dropHooks } from '../companion/hooks.js'
import { dayOf } from '../daily/days.js'
import { desktop } from '../desktop.js'
import { readLocal, writeLocal } from '../localStore.js'
import { useSettings } from '../settings.js'
import {
  addTombstones,
  applyOps,
  archiveItems,
  CAP_HEADROOM,
  capOf,
  DOC_FIELDS,
  dropTombstone,
  evictOverCap,
  forgetFromSessions,
  inScope,
  isRecord,
  isScopeFull,
  isSealed,
  memoriesOnlyFrom,
  normalizeText,
  pruneTombstones,
  rewrite,
  sanitizeDoc,
  settled,
  SHARED,
  undoChanges,
  visibleTo,
  type ArchivedItem,
  type Lang,
  type MemoryChange,
  type MemoryDoc,
  type MemoryItem,
  type Round,
  type TidyRetry,
  type Tombstone,
} from './core.js'
import { exportMarkdown } from './export.js'
import {
  buildExtractionPrompt,
  EXTRACTION_MAX_TOKENS,
  parseExtraction,
  UnreadableExtraction,
} from './extract.js'
import { buildMemoryPrompt } from './prompt.js'
import { failureKind } from './schedule.js'
import {
  applyTidy,
  buildTidyPrompt,
  canTidyNow,
  needsTidy,
  TIDY_MAX_TOKENS,
  tidyRetryAfter,
  type TidyAsk,
} from './tidy.js'

export type { ArchivedItem, MemoryChange, MemoryItem, Round }
export { MAX_ITEM_CHARS, SHARED } from './core.js'

/**
 * 长期记忆：保存在本机数据目录的 memory.json。分两个范围——所有角色都知道的「关于你」，
 * 和只属于某一个角色的「我们之间」。对话停下来之后由模型提炼值得记住的内容（可关闭），每天整理一次，
 * 也可以在「记忆」页里手动增删改；发起对话时，角色看得到的条目全部写进系统提示词。
 */
type MemoryState = {
  ready: boolean
  items: MemoryItem[]
  /** 最近一次整理前的条目；存在时可以撤销整理 */
  backup?: MemoryDoc['backup']
  /** 最近一次整理完成的时间 */
  tidiedAt?: number
  /** 上次整理之后有过变化的范围 */
  dirty: string[]
  /** 整理时移走的条目（见 core.ts 的 ArchivedItem），可以在记忆页里放回 */
  archive: ArchivedItem[]
  /** 用户删掉的记忆的指纹（见 core.ts 的 Tombstone） */
  forgotten: Tombstone[]
  /** 整理连续失败的范围：等到 until 再自动整理 */
  tidyRetry: Record<string, TidyRetry>
  tidying: boolean
  /** 最近一次保存失败：内存中的修改仍然有效，下次修改时会再次写入 */
  saveFailed: boolean
  /** 第一次记住了东西：在对话里提示一次「记住了 N 件事」，让用户知道记忆看得见、改得了 */
  intro?: { count: number; characterId: string }
}

export const useMemory = create<MemoryState>(() => ({
  ready: false,
  items: [],
  dirty: [],
  archive: [],
  forgotten: [],
  tidyRetry: {},
  tidying: false,
  saveFailed: false,
}))

const WEB_KEY = 'jingxi:memory'
/** 「记住了 N 件事」的提示：'done' 表示已经看过，否则是还没看的那一条 */
const INTRO_KEY = 'jingxi:memory-intro'

const lang = (): Lang => (useSettings.getState().locale === 'zh-CN' ? 'zh' : 'en')

let initTask: Promise<void> | undefined
let saveQueue: Promise<void> = Promise.resolve()
/** 文档里认不出的字段（更新的版本写下的）：保存时原样带回去 */
let extra: Record<string, unknown> = {}

/**
 * 记忆的「生效版本」：用户亲手改动记忆（添加、编辑、删除、挪动、撤销、清空），或任何内容被忘掉时加一。
 * 每个对话发送的记忆段落是一份快照，版本不变就沿用，系统提示词保持不变，服务端的前缀缓存得以复用；
 * 后台自动记下的新内容在下一个对话里生效（本对话里它本来就在上下文中）。
 */
let revision = 0
const snapshots = new Map<string, { key: string; text: string; usedAt: number }>()
/**
 * 对话停下来超过这么久，下一次请求换用最新的记忆：连续聊天时沿用快照、复用缓存；
 * 隔了一阵再回来，其他对话里新记下的内容也能用上（服务端的缓存此时多半也已失效）。
 */
const SNAPSHOT_IDLE = 30 * 60 * 1000
const bump = () => {
  revision += 1
}
/** 记忆被整体清空的次数：清空前已经发出的提炼回来后作废，不会往清空后的记忆里写东西 */
let generation = 0

// ---------- 对话那边的情况（由对话模块提供，记忆模块自己不依赖它） ----------

export type ChatBridge = {
  /** 和这个角色最近几次聊天的摘要（不含 excludeId 这段），新的在前 */
  recentChats(characterId: string, excludeId?: string): { text: string; at: number }[]
  /** 这段对话是不是无痕聊天 */
  isIncognito(sessionId: string): boolean
  /** 这段对话属于哪个角色；对话已经不在时为 undefined */
  characterOf(sessionId: string): string | undefined
  /** 对话的标题；对话已经不在时为 undefined */
  titleOf(sessionId: string): string | undefined
  /**
   * 丢掉这些对话的摘要（'all' 为全部）：用户删掉或要求忘掉的记忆可能也写在那里，
   * 而摘要会进别的对话的「最近聊过」。摘要在这段对话下一次提炼时重新写。
   */
  forgetSummaries?(sessionIds: string[] | 'all'): void
}

let chats: ChatBridge | undefined

export const provideChats = (bridge: ChatBridge) => {
  chats = bridge
}

/** 这些条目来自的对话（去重） */
const sourcesOf = (items: MemoryItem[]) => [...new Set(items.flatMap((item) => item.sources ?? []))]

/** 用户删掉了这些条目：别的对话的「最近聊过」里也不该再看到它们 */
const forgetSummariesOf = (items: MemoryItem[], except?: string) => {
  const ids = sourcesOf(items).filter((id) => id !== except)
  if (ids.length > 0) {
    chats?.forgetSummaries?.(ids)
  }
}

// ---------- 读写 ----------

const loadDoc = async (): Promise<string | undefined> => {
  if (desktop) {
    return desktop.memory.load()
  }
  return readLocal(WEB_KEY) ?? undefined
}

const pad = (value: number) => String(value).padStart(2, '0')

/** 文件名里的时间：20261211-153000 */
const fileStamp = (time: number) => {
  const date = new Date(time)
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

/**
 * 读不出来的记忆文件先挪到一边（带时间的文件名）再从空记忆开始：否则下一次保存就会把它覆盖，
 * 里面的东西再也找不回来。挪不动时抛出，这次就不用记忆，原文件原封不动。
 */
const setAside = async (json: string) => {
  const stamp = fileStamp(Date.now())
  if (desktop) {
    await desktop.memory.setAside(stamp)
  } else {
    // 直接写，不经 writeLocal：存不下（空间满了）时要抛出，原来的内容才不会被下一次保存覆盖
    localStorage.setItem(`${WEB_KEY}-corrupt-${stamp}`, json)
  }
  // eslint-disable-next-line no-console
  console.warn(`[memory] memory.json could not be read; it was set aside (${stamp})`)
}

const readIntro = (): MemoryState['intro'] => {
  try {
    const saved: unknown = JSON.parse(readLocal(INTRO_KEY) ?? 'null')
    const intro = saved as { count?: unknown; characterId?: unknown } | null
    return intro && typeof intro.count === 'number' && typeof intro.characterId === 'string'
      ? { count: intro.count, characterId: intro.characterId }
      : undefined
  } catch {
    return undefined
  }
}

const parseDoc = (json: string): unknown => {
  try {
    return JSON.parse(json)
  } catch {
    return undefined
  }
}

export const initMemory = (): Promise<void> =>
  (initTask ??= loadDoc()
    .then(async (json) => {
      let doc = sanitizeDoc(undefined)
      if (json) {
        const parsed = parseDoc(json)
        if (isRecord(parsed)) {
          doc = sanitizeDoc(parsed)
        } else {
          await setAside(json)
        }
      }
      const { items, backup, tidiedAt, dirty, archive, forgotten, tidyRetry } = doc
      extra = Object.fromEntries(Object.entries(doc).filter(([key]) => !DOC_FIELDS.has(key)))
      // 旧版本就已经有记忆的用户不需要「第一次记住」的提示
      if (items.length > 0 && readLocal(INTRO_KEY) === null) {
        writeLocal(INTRO_KEY, JSON.stringify('done'))
      }
      useMemory.setState({
        ready: true,
        items,
        backup,
        tidiedAt,
        dirty: dirty ?? [],
        archive: archive ?? [],
        forgotten: forgotten ?? [],
        tidyRetry: tidyRetry ?? {},
        intro: readIntro(),
      })
      bump()
    })
    .catch((error: unknown) => {
      initTask = undefined
      // eslint-disable-next-line no-console
      console.error('[memory] load failed', error)
    }))

/** 按顺序写盘：后一次保存总是包含前一次的内容 */
const save = () => {
  const { items, backup, tidiedAt, dirty, archive, forgotten, tidyRetry } = useMemory.getState()
  const json = JSON.stringify({
    ...extra,
    version: 2,
    items,
    ...(backup ? { backup } : {}),
    ...(tidiedAt === undefined ? {} : { tidiedAt }),
    ...(dirty.length > 0 ? { dirty } : {}),
    ...(archive.length > 0 ? { archive } : {}),
    ...(forgotten.length > 0 ? { forgotten } : {}),
    ...(Object.keys(tidyRetry).length > 0 ? { tidyRetry } : {}),
  } satisfies MemoryDoc)
  saveQueue = saveQueue
    .then(async () => {
      if (desktop) {
        await desktop.memory.save(json)
      } else {
        writeLocal(WEB_KEY, json)
      }
      useMemory.setState({ saveFailed: false })
    })
    .catch((error: unknown) => {
      useMemory.setState({ saveFailed: true })
      // eslint-disable-next-line no-console
      console.error('[memory] save failed', error)
    })
  return saveQueue
}

/** 关闭窗口前等记忆写完 */
export const flushMemory = () => saveQueue

/** 两份条目之间有变化的范围 */
const changedScopes = (before: MemoryItem[], after: MemoryItem[]): string[] =>
  [...new Set([...before, ...after].map((item) => item.scope))].filter((scope) => {
    const [a, b] = [inScope(before, scope), inScope(after, scope)]
    return a.length !== b.length || a.some((item, index) => item !== b[index])
  })

/** 用户删除、编辑、清空记忆的次数：整理期间有过这些操作，整理结束时就不留撤销用的备份（见 runTidy） */
let forgets = 0

/**
 * 写入新的条目，并记下哪些范围变了（每日整理只处理变过的范围）。forgetting 表示这次修改删掉或改写了已有内容：
 * 撤销整理的备份随之丢弃，否则「撤销整理」会让刚忘掉的内容回来。
 */
const setItems = (items: MemoryItem[], forgetting = false) => {
  if (forgetting) {
    forgets += 1
  }
  const state = useMemory.getState()
  const dirty = [...new Set([...state.dirty, ...changedScopes(state.items, items)])]
  useMemory.setState(forgetting ? { items, dirty, backup: undefined } : { items, dirty })
  // 已经不在的记忆，相关的话头一并作废
  const ids = new Set(items.map((item) => item.id))
  dropHooks((hook) => hook.itemId !== undefined && !ids.has(hook.itemId))
  void save()
}

/** 用户删掉了这些句子：记下指纹，之后提炼出一模一样的句子不再记回来 */
const rememberForgotten = (texts: string[]) => {
  if (texts.length > 0) {
    useMemory.setState((state) => ({
      forgotten: addTombstones(state.forgotten, texts, Date.now()),
    }))
  }
}

/** 用户亲手写下、放回了这句话：它的指纹不再拦着 */
const unforget = (text: string) => {
  const { forgotten } = useMemory.getState()
  const next = dropTombstone(forgotten, text)
  if (next !== forgotten) {
    useMemory.setState({ forgotten: next })
  }
}

export type MemoryEditError = 'memoryEmpty' | 'memoryFull' | 'memoryDuplicate'

const sameText = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** 手动添加一条记忆到某个范围（缺省为「关于你」）。用户写下的条目，自动流程不会改它 */
export const addMemory = (value: string, scope: string = SHARED): MemoryEditError | null => {
  const text = normalizeText(value)
  const { items, ready } = useMemory.getState()
  if (!text || !ready) {
    return 'memoryEmpty'
  }
  if (isScopeFull(items, scope)) {
    return 'memoryFull'
  }
  if (items.some((item) => item.scope === scope && sameText(item.text, text))) {
    return 'memoryDuplicate'
  }
  const now = Date.now()
  unforget(text)
  setItems([
    ...items,
    {
      id: createId(),
      text,
      createdAt: now,
      updatedAt: now,
      scope,
      origin: 'user',
      status: 'active',
    },
  ])
  bump()
  return null
}

/** 手动改写一条记忆：旧的说法留档，条目从此算用户亲手写下的，「待确认」随之了结 */
export const editMemory = (id: string, value: string): MemoryEditError | null => {
  const text = normalizeText(value)
  const { items } = useMemory.getState()
  const target = items.find((item) => item.id === id)
  if (!text) {
    return 'memoryEmpty'
  }
  if (!target || target.text === text) {
    return null
  }
  if (
    items.some((item) => item.id !== id && item.scope === target.scope && sameText(item.text, text))
  ) {
    return 'memoryDuplicate'
  }
  unforget(text)
  setItems(
    items.map((item) =>
      item.id === id
        ? { ...rewrite(item, text, Date.now()), origin: 'user', status: 'active' }
        : item
    ),
    true
  )
  dropHooks((hook) => hook.itemId === id && hook.reason === 'unsure')
  bump()
  return null
}

/** 「还是这样」：待确认的条目经用户确认，仍然有效 */
export const confirmMemory = (id: string) => {
  const { items } = useMemory.getState()
  if (items.some((item) => item.id === id && item.status === 'unsure')) {
    // 和编辑一样算用户亲手改动：整理的备份随之作废，「撤销整理」不会把它改回待确认
    setItems(
      items.map((item) => (item.id === id ? { ...item, status: 'active' } : item)),
      true
    )
    // 用户已经确认过，角色不必再问
    dropHooks((hook) => hook.itemId === id && hook.reason === 'unsure')
    bump()
  }
}

/**
 * 把一条记忆挪到另一个范围：「所有角色都知道」或「只有某个角色知道」。
 * 范围只由用户在这里改——没有任何自动流程会把角色名下的事放进「关于你」。
 */
export const moveMemory = (id: string, scope: string): MemoryEditError | null => {
  const { items } = useMemory.getState()
  const target = items.find((item) => item.id === id)
  if (!target || target.scope === scope) {
    return null
  }
  if (isScopeFull(items, scope)) {
    return 'memoryFull'
  }
  if (items.some((item) => item.scope === scope && sameText(item.text, target.text))) {
    return 'memoryDuplicate'
  }
  // 从「关于你」收回时，别的角色不该再记得它：和忘掉一样，备份作废、立即生效
  setItems(
    items.map((item) => (item.id === id ? { ...settled(item), scope } : item)),
    true
  )
  bump()
  return null
}

/**
 * 用户删掉一条记忆：留下它的指纹（同一句话不再被自动记回来），它出处对话的摘要一并作废
 * （摘要会进「最近聊过」）。返回删掉的条目，用于「撤销」。
 */
export const removeMemory = (id: string): MemoryItem | undefined => {
  const { items } = useMemory.getState()
  const target = items.find((item) => item.id === id)
  if (!target) {
    return undefined
  }
  rememberForgotten([target.text])
  setItems(
    items.filter((item) => item.id !== id),
    true
  )
  forgetSummariesOf([target])
  bump()
  return target
}

/** 撤销删除：把刚删掉的那一条原样放回去（已经作废的对话摘要不会回来，下次提炼时重写） */
export const restoreMemory = (item: MemoryItem): MemoryEditError | null => {
  const { items } = useMemory.getState()
  if (items.some((entry) => entry.id === item.id)) {
    return null
  }
  if (isScopeFull(items, item.scope)) {
    return 'memoryFull'
  }
  if (items.some((entry) => entry.scope === item.scope && sameText(entry.text, item.text))) {
    return 'memoryDuplicate'
  }
  unforget(item.text)
  setItems([...items, item].sort((a, b) => a.createdAt - b.createdAt))
  bump()
  return null
}

/** 清空记忆：不指定范围时全部清空，否则只清空那个范围（「关于你」或某个角色名下的） */
export const clearMemory = (scope?: string) => {
  generation += 1
  const { items, archive } = useMemory.getState()
  const cleared = scope === undefined ? items : inScope(items, scope)
  rememberForgotten(cleared.map((item) => item.text))
  // 移走的条目也一并清掉：清空之后不该还能从那里放回来
  useMemory.setState({
    archive: scope === undefined ? [] : archive.filter((entry) => entry.item.scope !== scope),
  })
  setItems(scope === undefined ? [] : items.filter((item) => item.scope !== scope), true)
  if (scope === undefined) {
    chats?.forgetSummaries?.('all')
  } else {
    forgetSummariesOf(cleared)
  }
  bump()
}

/**
 * 撤销某次回答带来的记忆修改。撤掉的新增算用户不要的：留下指纹、出处对话的摘要作废；
 * 放回来的删除，指纹随之去掉。
 */
export const undoMemoryChanges = (changes: MemoryChange[]) => {
  const { items } = useMemory.getState()
  const next = undoChanges(items, changes, Date.now())
  const kept = new Set(next.map((item) => item.id))
  const dropped = items.filter(
    (item) =>
      !kept.has(item.id) && changes.some((change) => change.op === 'add' && change.id === item.id)
  )
  rememberForgotten(dropped.map((item) => item.text))
  const before = new Set(items.map((item) => item.id))
  next.filter((item) => !before.has(item.id)).forEach((item) => unforget(item.text))
  setItems(next, true)
  forgetSummariesOf(dropped)
  bump()
}

/** 只来自这些对话的记忆：删除对话时询问是否一并忘掉 */
export const getMemoriesOnlyFrom = (sessionIds: string[]): MemoryItem[] =>
  memoriesOnlyFrom(useMemory.getState().items, sessionIds)

/** 忘掉这些对话带来的记忆（见 forgetFromSessions），返回忘掉的条数 */
export const forgetSessions = (sessionIds: string[]): number => {
  const { items, backup, archive } = useMemory.getState()
  const result = forgetFromSessions(items, sessionIds)
  // 整理前的备份里还有这些对话带来的条目：撤销整理会把它们找回来，备份一并作废
  const ids = new Set(sessionIds)
  const backupTouched =
    backup?.items.some((item) => item.sources?.some((id) => ids.has(id))) === true
  // 移走的条目同样处理：只来自这些对话的去掉，其余的去掉这些出处
  const kept = forgetFromSessions(
    archive.map((entry) => entry.item),
    sessionIds
  )
  if (kept.changed) {
    const byId = new Map(kept.items.map((item) => [item.id, item]))
    useMemory.setState({
      archive: archive.flatMap((entry) => {
        const item = byId.get(entry.item.id)
        return item ? [{ ...entry, item }] : []
      }),
    })
  }
  if (result.changed || backupTouched || kept.changed) {
    setItems(result.items, true)
    if (result.removed > 0) {
      bump()
    }
  }
  return result.removed
}

/**
 * 删除一轮对话时一并忘掉它带来的记忆：撤销当时的新增与改写（之后又被改过的不动），
 * 当时按用户要求删掉的内容不会找回。
 */
export const forgetChanges = (changes: MemoryChange[]) => {
  const { items } = useMemory.getState()
  const next = undoChanges(items, changes, Date.now(), false)
  if (next !== items) {
    setItems(next, true)
    bump()
  }
}

/** 一组修改里此刻仍然有效的部分：新增的条目还在、改写后的内容没被再改过 */
export const liveChanges = (changes: MemoryChange[]): MemoryChange[] => {
  const { items } = useMemory.getState()
  return changes.filter(
    (change) =>
      (change.op === 'add' || change.op === 'update') &&
      items.some((item) => item.id === change.id && item.text === change.text)
  )
}

/** 把一条移走的记忆放回原来的范围：此后它和别的条目一样，参加下一次整理 */
export const restoreArchived = (id: string): MemoryEditError | null => {
  const { items, archive } = useMemory.getState()
  const entry = archive.find((value) => value.item.id === id)
  if (!entry) {
    return null
  }
  const { item } = entry
  if (isScopeFull(items, item.scope)) {
    return 'memoryFull'
  }
  const others = archive.filter((value) => value !== entry)
  if (
    items.some(
      (value) =>
        value.id === item.id || (value.scope === item.scope && sameText(value.text, item.text))
    )
  ) {
    useMemory.setState({ archive: others })
    void save()
    return 'memoryDuplicate'
  }
  useMemory.setState({ archive: others })
  unforget(item.text)
  setItems([...items, item].sort((a, b) => a.createdAt - b.createdAt))
  bump()
  return null
}

// ---------- 读取：写进系统提示词的记忆段落 ----------

/**
 * 注入系统提示词的记忆段落；记忆关闭或尚未读取完成时为空。
 * 角色只看得到它该看的：「关于你」（没被隔离时）、它自己名下的、和它最近几次聊天的摘要。
 * 传入对话 ID 时按对话取快照：生效版本与开关不变就返回同一段文字——「三天前」这样的说法也就只算一次。
 */
export const getMemoryPrompt = (sessionId?: string, characterId: string = JINGXI_ID): string => {
  const { ready, items } = useMemory.getState()
  const { memoryEnabled, memoryAuto, memoryShare } = useSettings.getState()
  if (!ready || !memoryEnabled) {
    return ''
  }
  const character = getCharacter(characterId)
  const incognito = sessionId !== undefined && chats?.isIncognito(sessionId) === true
  const key = [
    revision,
    memoryAuto,
    memoryShare,
    lang(),
    character.id,
    character.mode,
    incognito,
  ].join(':')
  const now = Date.now()
  const cached = sessionId === undefined ? undefined : snapshots.get(sessionId)
  if (cached?.key === key && now - cached.usedAt < SNAPSHOT_IDLE) {
    cached.usedAt = now
    return cached.text
  }
  const text = buildMemoryPrompt(
    {
      ...visibleTo(items, character.id, isSealed(character, memoryShare)),
      recent: chats?.recentChats(character.id, sessionId) ?? [],
    },
    { lang: lang(), mode: character.mode, auto: memoryAuto, now, incognito }
  )
  if (sessionId !== undefined) {
    snapshots.set(sessionId, { key, text, usedAt: now })
  }
  return text
}

/** 丢弃对话的记忆快照：下一次请求取最新的记忆（如对话整理了前情提要、前缀反正要重算时） */
export const refreshMemorySnapshot = (sessionId: string) => {
  snapshots.delete(sessionId)
}

export const isAutoMemoryOn = () => {
  const { memoryEnabled, memoryAuto } = useSettings.getState()
  return memoryEnabled && memoryAuto
}

// ---------- 提炼 ----------

/** 「记住了 N 件事」的提示已经看过（点开了记忆页，或关掉了提示） */
export const dismissMemoryIntro = () => {
  writeLocal(INTRO_KEY, JSON.stringify('done'))
  if (useMemory.getState().intro) {
    useMemory.setState({ intro: undefined })
  }
}

const noteFirstMemories = (changes: MemoryChange[], characterId: string) => {
  const count = changes.filter((change) => change.op === 'add').length
  if (count === 0 || readLocal(INTRO_KEY) !== null) {
    return
  }
  const intro = { count, characterId }
  writeLocal(INTRO_KEY, JSON.stringify(intro))
  useMemory.setState({ intro })
}

/** 后台提示词的采样温度：要的是稳定的判断，不是文采 */
const BACKGROUND_TEMPERATURE = 0.3
/** 条数到了上限之上这么多，等不到每天的整理，现在就整理这个范围（只多出一两条时留给每天的整理） */
const TIDY_NOW_AT = CAP_HEADROOM / 2

/**
 * 从一段对话尚未处理的几轮里提炼记忆并保存，返回实际发生的修改与这段对话的摘要。
 * 输出无法解析时重试一次；仍然失败时抛出 UnreadableExtraction，请求出错时抛出原来的错误，
 * 由调用方按错误的种类决定跳过、稍后重试还是等条件变化（见 schedule.ts 的 afterFailure）。
 */
export const learnFromRounds = async (
  rounds: Round[],
  signal: AbortSignal,
  options: {
    /** 这段对话的角色：决定它看得到哪些记忆、新内容记到哪里 */
    characterId: string
    providerId?: string
    sessionId?: string
    context?: Round[]
    /** 这几轮里用户明确提出过记住或忘记的要求 */
    asked?: boolean
    /** 这段对话此前的摘要 */
    summary?: string
  }
): Promise<{ changes: MemoryChange[]; summary: string }> => {
  const { providerId, sessionId, context } = options
  await initMemory()
  if (rounds.length === 0 || !canComplete(providerId)) {
    return { changes: [], summary: '' }
  }
  if (!useMemory.getState().ready) {
    // 记忆没能读出来：不要把这几轮当作处理过了
    throw new Error('Memory is not loaded')
  }
  const character = getCharacter(options.characterId)
  const sealed = isSealed(character, useSettings.getState().memoryShare)
  const visible = visibleTo(useMemory.getState().items, character.id, sealed)
  const snapshot = [...visible.shared, ...visible.own]
  const started = generation
  const now = Date.now()
  const prompt = buildExtractionPrompt({
    items: snapshot,
    rounds,
    context,
    lang: lang(),
    now,
    character: {
      name: character.name,
      mode: character.mode,
      work: character.source.title,
      userPersona: character.userPersona,
    },
    summary: options.summary,
  })
  let parsed: ReturnType<typeof parseExtraction> = null
  for (let attempt = 0; attempt < 2 && parsed === null; attempt++) {
    parsed = parseExtraction(
      await completeText(prompt, signal, providerId, {
        thinking: false,
        temperature: BACKGROUND_TEMPERATURE,
        maxTokens: EXTRACTION_MAX_TOKENS,
      }),
      snapshot.length
    )
  }
  if (parsed === null) {
    throw new UnreadableExtraction()
  }
  // 提炼期间记忆被清空（如删除全部对话并清空记忆）或自动记忆被关掉：修改作废，摘要照常留下
  if (parsed.ops.length === 0 || !isAutoMemoryOn() || generation !== started) {
    return { changes: [], summary: parsed.summary }
  }
  const before = useMemory.getState().items
  const { items, changes } = applyOps(before, snapshot, parsed.ops, {
    now,
    createId,
    source: sessionId,
    characterId: character.id,
    sealed,
    asked: options.asked === true,
    forgotten: new Set(pruneTombstones(useMemory.getState().forgotten, now).map((t) => t.print)),
  })
  if (changes.length > 0) {
    // 用户要求忘掉的内容立即在所有对话中生效；新记下的在之后的对话里生效。
    const forgetting = changes.some((change) => change.op !== 'add')
    const deleted = changes.flatMap((change) =>
      change.op === 'delete' && change.prev ? [change.prev] : []
    )
    // 提炼里的删除只来自用户「忘掉」「别再提」的要求：和在记忆页里删掉一样处理
    rememberForgotten(deleted.map((item) => item.text))
    setItems(items, forgetting)
    if (deleted.length > 0) {
      bump()
      // 这段对话自己的摘要由这次提炼重写（提示词要求不写忘掉的事），别的对话的摘要作废
      forgetSummariesOf(deleted, sessionId)
    }
    noteFirstMemories(changes, character.id)
    // 攒得太多、等不到每天的整理了：现在就整理这个范围（只整理它，不顺带整理别的）
    const crowded = [SHARED, character.id].filter(
      (scope) => inScope(items, scope).length >= capOf(scope) + TIDY_NOW_AT
    )
    if (crowded.length > 0) {
      void tidyMemory({ providerId, scopes: crowded })
    }
  }
  return { changes, summary: parsed.summary }
}

// ---------- 整理 ----------

/** 旧版本留下的条目：出处是否都来自同一个（仍然存在的）角色的对话 */
const ownerOf = (item: MemoryItem): string | undefined => {
  const owners = (item.sources ?? []).map((id) => chats?.characterOf(id))
  const [first] = owners
  return first !== undefined && owners.every((owner) => owner === first) && hasCharacter(first)
    ? first
    : undefined
}

/** 整理挑出来的、值得问一句的事，交给话头：由听到这件事的角色来问（它不在了、或不读「关于你」时由鲸喜问） */
const raiseHooks = (asks: TidyAsk[], scope: string, items: MemoryItem[]) => {
  const { memoryShare } = useSettings.getState()
  const candidates = asks.flatMap((ask) => {
    const item = items.find((entry) => entry.id === ask.itemId)
    // 敏感的事用户没提就不主动提起（提示词第 5 条）：话头是角色主动开口，同样不问
    if (!item || item.sensitive) {
      return []
    }
    const told = [...(item.sources ?? [])]
      .reverse()
      .map((id) => chats?.characterOf(id))
      .find((id): id is string => id !== undefined && hasCharacter(id))
    const characterId = scope === SHARED ? (told ?? JINGXI_ID) : scope
    if (!hasCharacter(characterId)) {
      return []
    }
    const character = getCharacter(characterId)
    // 故事里的角色不过问现实；读不到「关于你」的角色也问不了里面的事
    if (character.mode === 'story') {
      return []
    }
    const asker = scope === SHARED && isSealed(character, memoryShare) ? JINGXI_ID : characterId
    return [{ characterId: asker, text: ask.text, reason: ask.reason, itemId: ask.itemId }]
  })
  if (candidates.length > 0) {
    addHooks(candidates)
  }
}

export type TidyOutcome = 'tidied' | 'nothing' | 'failed'

/** 把移走的条目放进「移走的」，从这些范围里拿掉 */
const evictScopes = (scopes: string[], today: string, now: number): boolean => {
  let { items } = useMemory.getState()
  const evicted: MemoryItem[] = []
  for (const scope of scopes) {
    const result = evictOverCap(items, scope, today)
    items = result.kept
    evicted.push(...result.evicted)
  }
  if (evicted.length === 0) {
    return false
  }
  useMemory.setState((state) => ({
    archive: archiveItems(
      state.archive,
      evicted.map((item): ArchivedItem => ({ item, at: now, reason: 'cap' }))
    ),
  }))
  setItems(items)
  return true
}

/**
 * 整理一遍，返回结果，以及有没有值得下次启动时重试的失败（连不上、服务忙）。
 * 每个范围单独处理：一个范围出错不影响其余范围。被内容审核拦下、输出不可用、改动太多被拒的范围
 * 记下失败，隔几天再自动整理（见 tidy.ts 的 tidyRetryAfter）；额度或密钥出了问题就停下，其余范围也不必再试。
 * 没整理成、又超出了上限的范围，由代码淘汰价值最低的条目压回上限（进「移走的」），范围不会一直卡在上限之上。
 */
const runTidy = async (options: {
  force?: boolean
  providerId?: string
  signal?: AbortSignal
  scopes?: string[]
}): Promise<{ outcome: TidyOutcome; retryable: boolean }> => {
  const { providerId } = options
  await initMemory()
  const state = useMemory.getState()
  if (
    !state.ready ||
    state.tidying ||
    !useSettings.getState().memoryEnabled ||
    !canComplete(providerId)
  ) {
    return { outcome: 'nothing', retryable: false }
  }
  const now = Date.now()
  const today = dayOf(now)
  const tidiedDay = state.tidiedAt === undefined ? undefined : dayOf(state.tidiedAt)
  const before = state.items
  const due = [...new Set(before.map((item) => item.scope))].filter(
    (scope) =>
      (options.scopes === undefined || options.scopes.includes(scope)) &&
      (options.force === true ||
        needsTidy(inScope(before, scope), {
          scope,
          dirty: state.dirty.includes(scope),
          today,
          tidiedDay: state.tidyRetry[scope] ? state.tidyRetry[scope].since : tidiedDay,
        }))
  )
  // 刚失败过的范围先不找模型（用户点了「整理」时除外）；超出上限的照样压回上限
  const waiting = due.filter(
    (scope) => options.force !== true && !canTidyNow(state.tidyRetry[scope], today)
  )
  const scopes = due.filter((scope) => !waiting.includes(scope))
  const evictedWaiting = evictScopes(waiting, today, now)
  if (scopes.length === 0) {
    return { outcome: evictedWaiting ? 'tidied' : 'nothing', retryable: false }
  }
  useMemory.setState({ tidying: true })
  const signal = options.signal ?? new AbortController().signal
  const forgetsAtStart = forgets
  // 整理新写出的条目：撤销整理时只去掉它们，整理期间别处新记下的条目都留着
  const made: string[] = []
  let changed = false
  let failed = false
  let retryable = false
  const unsettled: string[] = []
  const fail = (scope: string) => {
    failed = true
    unsettled.push(scope)
    useMemory.setState((value) => {
      const previous = value.tidyRetry[scope]
      // 记下开始失败之前这个范围整理到哪天：之后全局的整理日往前挪，它到期的内容仍然算数
      const since = previous ? previous.since : tidiedDay
      return {
        tidyRetry: {
          ...value.tidyRetry,
          [scope]: { ...tidyRetryAfter(previous, today), ...(since ? { since } : {}) },
        },
      }
    })
  }
  try {
    for (const scope of scopes) {
      const snapshot = inScope(useMemory.getState().items, scope)
      if (snapshot.length === 0) {
        continue
      }
      let output: string
      try {
        output = await completeText(
          buildTidyPrompt(
            snapshot,
            { scope, name: scope === SHARED ? undefined : getCharacter(scope).name },
            lang(),
            today
          ),
          signal,
          providerId,
          // 开着思考：一天一次，要通盘权衡哪些是重复、哪条是明确的更正、什么已经无关紧要；
          // 服务端把思考限制在约 2,000 token，只写改动的输出又很短，多花的不多
          { thinking: true, temperature: 0.2, maxTokens: TIDY_MAX_TOKENS }
        )
      } catch (error) {
        if (signal.aborted) {
          throw error
        }
        const kind = failureKind(classifyApiError(error))
        // eslint-disable-next-line no-console
        console.warn(`[memory] tidy of ${scope} failed (${kind})`, error)
        failed = true
        unsettled.push(scope)
        if (kind === 'busy') {
          retryable = true
          continue
        }
        if (kind === 'quota' || kind === 'key') {
          // 其余范围也会一样失败：今天到此为止，明天再整理
          unsettled.push(...scopes.slice(scopes.indexOf(scope) + 1))
          break
        }
        fail(scope)
        continue
      }
      // 整理期间这个范围又有变化时放弃这次结果，留到下一次整理。
      const current = useMemory.getState().items
      const latest = inScope(current, scope)
      if (latest.length !== snapshot.length || latest.some((item, i) => item !== snapshot[i])) {
        failed = true
        continue
      }
      const result = applyTidy(snapshot, output, { scope, now, today, createId, ownerOf })
      if (!result) {
        // eslint-disable-next-line no-console
        console.warn(`[memory] tidy of ${scope} was rejected`)
        fail(scope)
        continue
      }
      const items = [...current.filter((item) => item.scope !== scope), ...result.items].sort(
        (a, b) => a.createdAt - b.createdAt
      )
      useMemory.setState((value) => ({
        items,
        dirty: value.dirty.filter((entry) => entry !== scope),
        archive: archiveItems(value.archive, result.archived),
        // 整理成了：之前失败的记录作废
        tidyRetry: Object.fromEntries(
          Object.entries(value.tidyRetry).filter(([key]) => key !== scope)
        ),
      }))
      changed ||= result.changed
      const old = new Set(snapshot.map((item) => item.id))
      made.push(...result.items.filter((item) => !old.has(item.id)).map((item) => item.id))
      raiseHooks(result.asks, scope, items)
    }
  } catch (error) {
    if (!signal.aborted) {
      // eslint-disable-next-line no-console
      console.error('[memory] tidy failed', error)
    }
    failed = true
  } finally {
    // 没整理成、却超出了上限的范围：由代码压回上限，新内容才记得进来（关闭窗口时的中止除外）
    const evicted = !signal.aborted && evictScopes(unsettled, today, now)
    useMemory.setState({
      tidying: false,
      // 没有一个范围出错才算整理过了；否则下次还会再试没整理成的范围。
      // 还在等着重试的范围按自己的 since 判断（见 TidyRetry），全局的整理日往前挪不影响它们
      ...(failed ? {} : { tidiedAt: now }),
      // 整理期间用户删过、改过或清空过记忆：不留备份，免得「撤销整理」把刚忘掉的内容带回来
      ...(changed
        ? forgets === forgetsAtStart
          ? { backup: { at: now, items: before, made } }
          : { backup: undefined }
        : {}),
    })
    changed ||= evicted || evictedWaiting
  }
  await save()
  return { outcome: changed ? 'tidied' : failed ? 'failed' : 'nothing', retryable }
}

/**
 * 整理记忆：逐个范围交给模型归并、更新、分类、控制条数（见 tidy.ts）。整理前的条目留作备份，一周内可以撤销。
 * force 为 true（用户点了「整理」）时整理每一个有内容的范围；否则只整理上次之后变过、或有计划到期的范围。
 * scopes 限定只整理这几个范围（某个范围攒得太多时）。
 */
export const tidyMemory = async (
  options: { force?: boolean; providerId?: string; signal?: AbortSignal; scopes?: string[] } = {}
): Promise<TidyOutcome> => (await runTidy(options)).outcome

/**
 * 每日任务：一天结束后整理一次。记忆或自动记忆关着时不做；没有变化时不发请求。
 * 只有连不上、服务忙这样过一会儿就好的失败才抛出，由调度器下次启动时重试；
 * 其余的失败（额度、密钥、某个范围的整理被拒）不必每次启动都再试一遍：没整理成的范围留着「有变化」的标记，明天照常整理。
 */
export const runDailyTidy = async (_day: string, signal: AbortSignal): Promise<void> => {
  if (!isAutoMemoryOn()) {
    return
  }
  if ((await runTidy({ signal })).retryable) {
    throw new Error('Memory tidy did not complete')
  }
}

/** 撤销最近一次整理：恢复整理前的条目，并保留整理之后新增的记忆 */
export const restoreMemoryBackup = () => {
  const { backup, items } = useMemory.getState()
  if (!backup) {
    return
  }
  // 整理之外新增的条目都留着（包括整理开始前就在提炼、整理期间才记下的）；只去掉整理自己写出的新句子
  const made = new Set(backup.made ?? [])
  const added = items.filter(
    (item) =>
      !backup.items.some((old) => old.id === item.id) &&
      (backup.made === undefined ? item.createdAt > backup.at : !made.has(item.id))
  )
  const restored = [...backup.items, ...added]
  const back = new Set(restored.map((item) => item.id))
  useMemory.setState((state) => ({
    items: restored,
    backup: undefined,
    // 回到了整理之前：这次整理移走的条目已经放回去了，不必再留在「移走的」里
    archive: state.archive.filter((entry) => !back.has(entry.item.id)),
    // 恢复回来的内容还没整理过
    dirty: [...new Set([...state.dirty, ...restored.map((item) => item.scope)])],
  }))
  bump()
  void save()
}

export const dismissMemoryBackup = () => {
  useMemory.setState({ backup: undefined })
  void save()
}

// ---------- 导出与联动 ----------

/** 把全部记忆导出成可读的 Markdown */
export const exportMemory = (): string =>
  exportMarkdown(useMemory.getState().items, {
    lang: lang(),
    now: Date.now(),
    characterName: (id) => (hasCharacter(id) ? getCharacter(id).name : undefined),
    sessionTitle: (id) => chats?.titleOf(id),
  })

// 角色被删除：选择了一并删除对话时，只属于它的记忆也一起删除；留下对话的，记忆也留着（在「记忆」页里可以处理）。
onCharacterDeleted((character, options) => {
  dropHooks((hook) => hook.characterId === character.id)
  const { items, archive } = useMemory.getState()
  if (options.deleteChats && items.some((i) => i.scope === character.id)) {
    setItems(
      items.filter((item) => item.scope !== character.id),
      true
    )
  }
  if (options.deleteChats && archive.some((entry) => entry.item.scope === character.id)) {
    useMemory.setState({ archive: archive.filter((entry) => entry.item.scope !== character.id) })
    void save()
  }
})
