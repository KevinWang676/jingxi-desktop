import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { ApiError } from '../api/client.js'
import { classifyApiError, isContextOverflow } from '../api/errors.js'
import type { LinkedMessage } from '../../i18n/index.js'
import { getAvatarIds } from '../characters/avatars.js'
import { greetingOf, resolveCharacterId } from '../characters/core.js'
import {
  getCharacter,
  getSelectedCharacter,
  hasCharacter,
  onCharacterDeleted,
  onCharacterEdited,
  selectCharacter,
} from '../characters/store.js'
import { JINGXI_ID, PROMPT_FIELDS, type Character } from '../characters/types.js'
import { consumeHook, listHooks } from '../companion/hooks.js'
import { chooseOpener } from '../companion/opener.js'
import { desktop } from '../desktop.js'
import { readLocal, writeLocal } from '../localStore.js'
import { isMemoryRequest, MAX_ROUNDS, UnreadableExtraction } from '../memory/extract.js'
import {
  afterFailure,
  createExtractionScheduler,
  failureKind,
  notBefore,
  readJob,
  type MemoryJob,
} from '../memory/schedule.js'
import {
  clearMemory,
  flushMemory,
  forgetChanges,
  forgetSessions,
  getMemoriesOnlyFrom,
  isAutoMemoryOn,
  learnFromRounds,
  liveChanges,
  provideChats,
  refreshMemorySnapshot,
  undoMemoryChanges,
  type MemoryChange,
} from '../memory/store.js'
import { getActiveProvider, getProvider, isBuiltin, isSearchConfigured } from '../providers.js'
import { useSettings } from '../settings.js'
import { stopSpeechOf } from '../voice/player.js'
import { runTurn, toChatMessages } from './agent.js'
import { setRetryWait } from './retryWait.js'
import { canComplete, completeText } from './complete.js'
import {
  buildSummaryPrompt,
  chooseCompactionStart,
  COMPACT_AT,
  estimateRound,
  estimateTokens,
  readSummary,
  roundsBetween,
  SUMMARY_MAX_TOKENS,
  usableSummary,
} from './compaction.js'
import { PROMPT_REV, stageNoteFor } from './prompts/index.js'
import { buildSystemPrompt } from './system.js'
import {
  appendBranch,
  getVisibleMessages,
  normalizeSession,
  removeExchange,
  selectVersion,
} from './branches.js'
import * as db from './db.js'
import { pendingPairs } from './memoryRounds.js'
import {
  clearAllDrafts,
  clearDraft,
  clearSentDraft,
  draftKeyOf,
  getDraft,
  newChatDraftKey,
  prepareDraftMessage,
} from './drafts.js'
import {
  canContinueReply,
  getAnswerText,
  getContextRounds,
  settleReply,
  stripCitationMarks,
} from './reply.js'
import {
  toSessionSummary,
  type AssistantMessage,
  type Message,
  type Session,
  type SessionSummary,
  type UserMessage,
} from './types.js'

/** 保留最近打开的详情；当前会话、生成中及尚未成功保存的会话不淘汰。 */
const SESSION_CACHE_LIMIT = 5
/** 对话超出上下文长度时，每次从最早的轮次起舍去的比例，以及一次提问内最多收缩的次数 */
const CONTEXT_DROP_RATIO = 0.3
const CONTEXT_RETRY_LIMIT = 8
/** 生成过程中定期落盘的间隔：崩溃或断电时最多丢失这段时间内的增量 */
const STREAM_PERSIST_INTERVAL = 3000

type NoticeListener = (notice: LinkedMessage) => void
const noticeListeners = new Set<NoticeListener>()

/** 订阅对话过程中需要另行提示的情况（如模型不支持联网工具），由界面层转成 toast */
export const onChatNotice = (listener: NoticeListener) => {
  noticeListeners.add(listener)
  return () => {
    noticeListeners.delete(listener)
  }
}

const notify = (notice: LinkedMessage) => noticeListeners.forEach((listener) => listener(notice))

type ChatState = {
  ready: boolean
  initError: boolean
  /** 历史导入或全部删除期间锁定交互，提交成功前仍展示原有记录。 */
  importingHistory: boolean
  /** 仅列表元数据，按 updatedAt 降序；流式消息更新不会改变此数组。 */
  sessions: SessionSummary[]
  sessionCache: Record<string, Session>
  sessionLoadErrors: Record<string, boolean>
  sessionSaveErrors: Record<string, boolean>
  /** null 表示新对话（欢迎页） */
  activeId: string | null
  /** 新对话页上的「无痕聊天」开关：发出第一条消息时定下这段对话是不是无痕的，之后不能改 */
  newChatIncognito: boolean
  /** 新对话页上已经定好由角色先说的一句话（从日记页「回应这篇」过来时）；发出第一条消息时成为这段对话的开场白 */
  newChatOpening: string | null
  /** 正在生成回复的会话 */
  streaming: Record<string, AbortController>
}

export const useChatStore = create<ChatState>(() => ({
  ready: false,
  initError: false,
  importingHistory: false,
  sessions: [],
  sessionCache: {},
  sessionLoadErrors: {},
  sessionSaveErrors: {},
  activeId: null,
  newChatIncognito: false,
  newChatOpening: null,
  streaming: {},
}))

const { getState: get, setState: set } = useChatStore

const sortSessions = (sessions: SessionSummary[]) =>
  [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)

const getSession = (id: string) => {
  const cache = get().sessionCache
  return Object.hasOwn(cache, id) ? cache[id] : undefined
}

const getStreamController = (id: string) => {
  const streams = get().streaming
  return Object.hasOwn(streams, id) ? streams[id] : undefined
}

const sameSummary = (a: SessionSummary, b: SessionSummary) =>
  a.title === b.title &&
  a.createdAt === b.createdAt &&
  a.updatedAt === b.updatedAt &&
  a.characterId === b.characterId &&
  a.incognito === b.incognito &&
  a.summary?.at === b.summary?.at &&
  a.summary?.text === b.summary?.text

/** 对话的角色：没有记录、或角色已不存在（被删除、尚未导入）的对话都归鲸喜 */
export const characterIdOf = (session: Pick<Session, 'characterId'> | undefined): string =>
  resolveCharacterId(session?.characterId, hasCharacter)

const characterOf = (session: Pick<Session, 'characterId'> | undefined): Character =>
  getCharacter(characterIdOf(session))

const sessionAccess = new Map<string, number>()
const unsavedSessions = new Set<string>()
/** 保存失败时保留原件，重试成功后才释放。 */
const pendingFiles = new Map<string, db.StoredFile[]>()
const deletingSessions = new Set<string>()
const deletionTasks = new Set<Promise<boolean>>()
const streamFlushes = new Map<string, () => void>()
/** 尚未完成的落盘请求；关闭窗口前等待它们结束。 */
const pendingSaves = new Set<Promise<void>>()
let accessSequence = 0
let historyEpoch = 0
let initTask: Promise<void> | undefined
const sessionLoads = new Map<string, { promise: Promise<void> }>()

const touchSession = (id: string) => sessionAccess.set(id, ++accessSequence)

const trimSessionCache = () => {
  const state = get()
  const ids = Object.keys(state.sessionCache)
  if (ids.length <= SESSION_CACHE_LIMIT) {
    return
  }
  const removable = ids
    .filter(
      (id) =>
        id !== state.activeId &&
        !Object.hasOwn(state.streaming, id) &&
        !unsavedSessions.has(id) &&
        !deletingSessions.has(id)
    )
    .sort((a, b) => (sessionAccess.get(a) ?? 0) - (sessionAccess.get(b) ?? 0))
  const evicted = new Set(removable.slice(0, ids.length - SESSION_CACHE_LIMIT))
  for (const id of evicted) {
    sessionAccess.delete(id)
  }
  if (evicted.size > 0) {
    set({
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([id]) => !evicted.has(id))
      ),
    })
  }
}

const updateSession = (id: string, update: (session: Session) => Session) =>
  set((state) => {
    const previous = Object.hasOwn(state.sessionCache, id) ? state.sessionCache[id] : undefined
    if (!previous) {
      return state
    }
    const session = update(previous)
    if (session === previous) {
      return state
    }
    return {
      sessionCache: { ...state.sessionCache, [id]: session },
      sessions: sameSummary(previous, session)
        ? state.sessions
        : sortSessions(
            state.sessions.map((summary) =>
              summary.id === id ? toSessionSummary(session) : summary
            )
          ),
    }
  })

const updateReply = (sessionId: string, reply: AssistantMessage) =>
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.id === reply.id
        ? { ...reply, parentId: message.parentId, selectedChildId: message.selectedChildId }
        : message
    ),
  }))

const persist = (sessionId: string) => {
  const session = getSession(sessionId)
  if (session) {
    unsavedSessions.add(sessionId)
    if (deletingSessions.has(sessionId)) {
      return
    }
    const epoch = historyEpoch
    const files = pendingFiles.get(sessionId)
    const task = db
      .saveSession(session, files)
      .then(() => {
        if (epoch !== historyEpoch || !getSession(sessionId)) {
          return
        }
        if (pendingFiles.get(sessionId) === files) {
          pendingFiles.delete(sessionId)
        }
        if (getSession(sessionId) === session) {
          unsavedSessions.delete(sessionId)
          set((state) => ({
            sessionSaveErrors: Object.fromEntries(
              Object.entries(state.sessionSaveErrors).filter(([id]) => id !== sessionId)
            ),
          }))
          trimSessionCache()
        }
      })
      .catch((error: unknown) => {
        db.reportStorageError('save session')(error)
        if (epoch === historyEpoch && getSession(sessionId)) {
          set((state) => ({
            sessionSaveErrors: { ...state.sessionSaveErrors, [sessionId]: true },
          }))
        }
      })
      .finally(() => pendingSaves.delete(task))
    pendingSaves.add(task)
  }
}

export const retrySaveSessions = () => {
  if (!get().importingHistory) {
    unsavedSessions.forEach(persist)
  }
}

const saveAll = () => {
  if (get().importingHistory) {
    return
  }
  for (const [id, flush] of streamFlushes) {
    flush()
    persist(id)
  }
  for (const id of unsavedSessions) {
    if (!streamFlushes.has(id)) {
      persist(id)
    }
  }
}

/** 关闭窗口前调用：停止生成，等所有内容写入本机后返回。 */
export const flushChats = async (): Promise<void> => {
  for (const controller of Object.values(get().streaming)) {
    controller.abort()
  }
  // 还没提炼完记忆的对话留在待办里，下次启动时继续。
  memorySchedule.clear()
  memoryAbort.abort()
  await waitForIdle()
  saveAll()
  while (pendingSaves.size > 0) {
    await Promise.allSettled([...pendingSaves])
  }
  await flushMemory()
}

/** 离开前先合并尚未绘制的增量；隐藏期间浏览器可能暂停动画帧。 */
export const bindChatPersistence = () => {
  const save = saveAll
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      save()
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', save)
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('pagehide', save)
  }
}

/**
 * 按当前选择的模型服务、开关与角色创建回复：深度思考对应 thinking，search 决定是否声明搜索工具。
 * 「TA 来到我的世界」看输入框的联网开关；「我走进 TA 的世界」没有现实里的联网，
 * 只有档案打开了「拿不准的原作细节先查证」才搜索，并且回答里不留引用角标。
 */
const createReply = (character: Character): AssistantMessage => {
  const { thinking, search } = useSettings.getState()
  const provider = getActiveProvider()
  const builtin = isBuiltin(provider)
  const story = character.mode === 'story'
  // 鲸喜服务用请求参数开关思考；自定义服务配置了单独的思考模型时才能思考。
  const reasoning = thinking && (builtin || provider.reasoningModel !== '')
  return {
    id: createId(),
    role: 'assistant',
    createdAt: Date.now(),
    provider: provider.id,
    model: reasoning && !builtin ? provider.reasoningModel : provider.model,
    promptRev: PROMPT_REV,
    thinking: reasoning,
    search: story ? character.canonCheck : search,
    ...(story ? { citations: false } : {}),
    // 本应用生成的回答都可以续写（鲸喜服务原样续写，其他服务附说明接着写）。
    prefix: true,
    status: 'pending',
    blocks: [],
  }
}

/** 仍在生成中的回复（页面关闭或导出时未结束）按「已停止」处理 */
const settleInterrupted = (session: Session): Session => {
  if (
    !session.messages.some(
      (m) => m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
    )
  ) {
    return session
  }
  return {
    ...session,
    messages: session.messages.map((m) =>
      m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
        ? settleReply(m, 'stopped', session.updatedAt)
        : m
    ),
  }
}

export const initChat = (): Promise<void> => {
  if (get().ready) {
    return Promise.resolve()
  }
  if (initTask) {
    return initTask
  }
  const epoch = historyEpoch
  set({ initError: false })
  initTask = (async () => {
    try {
      const summaries = await db.loadSessionSummaries()
      if (epoch === historyEpoch) {
        set({ ready: true, sessions: sortSessions(summaries) })
        resumeMemoryJobs()
        void resumeTitles()
      }
    } catch (error) {
      if (epoch === historyEpoch) {
        set({ initError: true })
        db.reportStorageError('read local sessions')(error)
      }
    } finally {
      if (epoch === historyEpoch) {
        initTask = undefined
      }
    }
  })()
  return initTask
}

/** 同一会话合并并发读取；切换只改变 activeId，旧请求不会把界面切回去。 */
const ensureSessionLoaded = (id: string): Promise<void> => {
  if (getSession(id)) {
    return Promise.resolve()
  }
  const pending = sessionLoads.get(id)
  if (pending) {
    return pending.promise
  }
  const epoch = historyEpoch
  set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: false } }))
  const load = { promise: Promise.resolve() }
  sessionLoads.set(id, load)
  load.promise = (async () => {
    try {
      const stored = await db.loadSession(id)
      if (epoch !== historyEpoch || sessionLoads.get(id) !== load) {
        return
      }
      const summary = get().sessions.find((session) => session.id === id)
      if (!summary) {
        return
      }
      if (!stored) {
        throw new Error(`Session ${id} is missing from local storage`)
      }
      const settled = settleInterrupted(normalizeSession(stored))
      // 读取期间可能已在列表重命名，保留最新元数据，不能让旧读取覆盖它。
      const session = sameSummary(settled, summary) ? settled : { ...settled, ...summary }
      touchSession(id)
      set((state) => ({ sessionCache: { ...state.sessionCache, [id]: session } }))
      if (session !== stored) {
        persist(id)
      }
      trimSessionCache()
    } catch (error) {
      if (epoch === historyEpoch && sessionLoads.get(id) === load) {
        set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: true } }))
        db.reportStorageError('read session')(error)
      }
    } finally {
      if (sessionLoads.get(id) === load) {
        sessionLoads.delete(id)
      }
    }
  })()
  return load.promise
}

/** 等所有回复的收尾（落盘）完成 */
const waitForIdle = (sessionId?: string) =>
  new Promise<void>((resolve) => {
    const isIdle = (state: ChatState) =>
      sessionId === undefined
        ? Object.keys(state.streaming).length === 0
        : !Object.hasOwn(state.streaming, sessionId)
    if (isIdle(get())) {
      resolve()
      return
    }
    const unsubscribe = useChatStore.subscribe((state) => {
      if (isIdle(state)) {
        unsubscribe()
        resolve()
      }
    })
  })

/**
 * 批量改写本地历史（导入合并、全部删除）：期间停止生成并禁止修改会话，完成后按磁盘上的结果重建列表。
 * 失败时保留原有记录。
 */
const rewriteHistory = async <T>(run: () => Promise<T>, clearDrafts: boolean): Promise<T> => {
  if (get().importingHistory) {
    throw new Error('History update is already in progress')
  }
  set({ importingHistory: true })
  try {
    for (const controller of Object.values(get().streaming)) {
      controller.abort()
    }
    // 已开始的单条删除先同步到内存，避免本次改写失败后列表残留已被删除的记录。
    await Promise.all(deletionTasks)
    await waitForIdle()
    // 等停止生成后的收尾落盘完成：合并时按更新时间比较，本机较新的对话不会被归档覆盖。
    while (pendingSaves.size > 0) {
      await Promise.allSettled([...pendingSaves])
    }
    historyEpoch += 1
    initTask = undefined
    sessionLoads.clear()
    const result = await run()
    const summaries = await db.loadSessionSummaries()
    sessionAccess.clear()
    unsavedSessions.clear()
    pendingFiles.clear()
    if (clearDrafts) {
      clearAllDrafts()
    }
    set({
      ready: true,
      initError: false,
      sessions: sortSessions(summaries),
      sessionCache: {},
      sessionLoadErrors: {},
      sessionSaveErrors: {},
      activeId: null,
    })
    return result
  } finally {
    set({ importingHistory: false })
    retrySaveSessions()
    const { activeId, ready } = get()
    // 改写失败时恢复被取消的详情读取，原有记录继续可用。
    if (activeId !== null) {
      void ensureSessionLoaded(activeId)
    } else if (!ready) {
      void initChat()
    }
  }
}

/**
 * 合并导入：先写入暂存，全部校验通过后并入本地记录，只增不减。
 * 失败时清除暂存，原有记录不受影响。
 */
export const mergeHistory = (write: () => Promise<void>): Promise<db.MergeResult> =>
  rewriteHistory(async () => {
    await db.clearStaging()
    try {
      await write()
      return await db.commitStaging()
    } catch (error) {
      await db.clearStaging().catch(db.reportStorageError('clear unfinished history import'))
      throw error
    }
  }, false)

/**
 * 删除全部会话、附件原件、未发送的草稿与朗读缓存（读过的句子）；仅在用户确认后调用。
 * forgetMemory 为 true 时同时清空长期记忆（默认保留：删除记录不等于让 AI 忘记你）。
 */
export const deleteAllHistory = async (options: { forgetMemory?: boolean } = {}): Promise<void> => {
  // 角色头像与附件原件放在同一个文件库里：清空对话时留下它们
  await rewriteHistory(() => db.clearAll(getAvatarIds()), true)
  // 朗读缓存里是对话读出来的声音，一并删掉；删不掉不影响对话的删除
  await desktop?.voice.clearCache().catch(() => undefined)
  if (options.forgetMemory) {
    clearMemory()
  }
}

type NavigateListener = () => void
const navigateListeners = new Set<NavigateListener>()

/**
 * 用户去了某段对话或新对话页（哪怕就是当前这一段）时调用：
 * 盖在对话区上的整页内容（如「记忆」页）据此让出位置。
 */
export const onChatNavigate = (listener: NavigateListener) => {
  navigateListeners.add(listener)
  return () => {
    navigateListeners.delete(listener)
  }
}

const navigated = () => navigateListeners.forEach((listener) => listener())

/** 回到新对话页：和当前选中的角色开始一段新对话 */
export const newChat = () => {
  if (!get().importingHistory) {
    set({ activeId: null, newChatIncognito: false, newChatOpening: null })
    trimSessionCache()
    navigated()
  }
}

/**
 * 和某个角色开始一段新对话，并由它先说一句话（日记页的「回应这篇」：那句话引的是日记里的一句）。
 * 这句话先显示在新对话页上，发出第一条消息时成为这段对话的开场白。
 */
export const startChatWith = (characterId: string, opening: string): boolean => {
  if (get().importingHistory) {
    return false
  }
  selectCharacter(characterId)
  set({ activeId: null, newChatIncognito: false, newChatOpening: opening.trim() || null })
  trimSessionCache()
  navigated()
  return true
}

/** 新对话页上的「无痕聊天」开关 */
export const setNewChatIncognito = (newChatIncognito: boolean) => set({ newChatIncognito })

/** 打开一段对话。它属于别的角色时（如从记忆的出处点过来），选中的角色跟着切换过去。 */
export const selectSession = (id: string) => {
  const summary = get().sessions.find((session) => session.id === id)
  if (!get().importingHistory && summary) {
    touchSession(id)
    selectCharacter(characterIdOf(summary))
    set({ activeId: id, newChatIncognito: false, newChatOpening: null })
    void ensureSessionLoaded(id)
    trimSessionCache()
    navigated()
  }
}

/** 切换到某个角色：打开和它最近的一段对话；还没聊过就停在新对话页 */
export const openCharacter = (characterId: string) => {
  if (get().importingHistory) {
    return
  }
  selectCharacter(characterId)
  const target = hasCharacter(characterId) ? characterId : JINGXI_ID
  const active = get().sessions.find((session) => session.id === get().activeId)
  if (active && characterIdOf(active) === target) {
    navigated()
    return
  }
  // 列表按更新时间从新到旧排列
  const recent = get().sessions.find((session) => characterIdOf(session) === target)
  if (recent) {
    selectSession(recent.id)
  } else {
    newChat()
  }
}

type OpenerState = Pick<ChatState, 'sessions'> &
  Partial<Pick<ChatState, 'newChatOpening' | 'newChatIncognito'>>

/**
 * 新对话开头由角色先说的话，以及它用的是哪条话头（怎么选见 companion/opener.ts）。
 * 没有话头时：别的角色用档案里的开场白；鲸喜平时用欢迎页按钟点的问候（那不算它说的话），
 * 只有第一次见面（还没有任何对话，也不知道怎么称呼用户）时用它的自我介绍。
 */
const newChatOpener = (
  character: Character,
  state: OpenerState,
  userName: string
): { text: string; hookId?: string } =>
  chooseOpener({
    opening: state.newChatOpening,
    hooks: listHooks(character.id),
    incognito: state.newChatIncognito,
    met: state.sessions.some((session) => characterIdOf(session) === character.id),
    greeting:
      character.id !== JINGXI_ID || (state.sessions.length === 0 && !userName.trim())
        ? greetingOf(character)
        : '',
  })

/** 新对话开头由角色先说的话（见 newChatOpener）；没有时为空串 */
export const getNewChatGreeting = (
  character: Character,
  state: OpenerState = get(),
  userName: string = useSettings.getState().userName
): string => newChatOpener(character, state, userName).text

export const renameSession = (id: string, title: string) => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return
  }
  titleJobs.delete(id)
  if (getSession(id)) {
    updateSession(id, (session) => ({ ...session, title }))
    persist(id)
  } else {
    set((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === id ? { ...session, title } : session
      ),
    }))
    void db.renameSession(id, title).catch(db.reportStorageError('rename session'))
  }
}

/** 一组回答里此刻仍然有效的记忆修改（新增与改写；已撤销的不算） */
const memoryChangesOf = (messages: Message[]): MemoryChange[] =>
  liveChanges(
    messages.flatMap((message) =>
      message.role === 'assistant' && !message.memoryUndone ? (message.memory ?? []) : []
    )
  )

/** 删除时选择了一并忘掉的会话：删除前已经发出的记忆提炼回来后，结果同样作废 */
const forgottenSessions = new Set<string>()

/** 记忆修改与只来自该会话的记忆合并成要展示的条目文字（去重） */
const describeMemory = (changes: MemoryChange[], sessionIds: string[]): string[] => [
  ...new Set([
    ...changes.map((change) => change.text),
    ...getMemoriesOnlyFrom(sessionIds).map((item) => item.text),
  ]),
]

/**
 * 删除会话前的预览：AI 从这个对话里记住、此刻仍然记得的内容。
 * 用于在确认框里让用户决定是否一并忘掉。
 */
export const previewSessionMemory = async (id: string): Promise<string[]> => {
  await ensureSessionLoaded(id)
  const session = getSession(id)
  return describeMemory(session ? memoryChangesOf(session.messages) : [], [id])
}

/**
 * 删除会话：对话文件、只被它引用的附件原件、未发送的草稿与待处理的记忆任务都从本机移除。
 * forgetMemory 为 true 时，同时忘掉 AI 从这个对话里记住的内容（还来自其他对话或手动添加的保留）。
 */
export const removeSession = (
  id: string,
  options: { forgetMemory?: boolean } = {}
): Promise<boolean> => {
  const forget = options.forgetMemory === true
  // 立即标记：删除过程中才完成的记忆提炼，结果同样作废
  if (forget) {
    forgottenSessions.add(id)
  }
  const task = (async () => {
    let changes: MemoryChange[] = []
    if (forget) {
      // 未打开过的对话要先读出来，才知道它的回答带来了哪些记忆修改
      await ensureSessionLoaded(id).catch(() => undefined)
      changes = memoryChangesOf(getSession(id)?.messages ?? [])
    }
    const removed = await removeSessionData(id)
    if (forget) {
      if (removed) {
        forgetChanges(changes)
        forgetSessions([id])
        // 已经发出的提炼处理完之后不再需要这个标记（之后导入同一个对话时照常记忆）
        void memoryChain.then(() => forgottenSessions.delete(id))
      } else {
        forgottenSessions.delete(id)
      }
    }
    return removed
  })().finally(() => deletionTasks.delete(task))
  deletionTasks.add(task)
  return task
}

/** 删除一轮对话前的预览：这轮对话带来、此刻仍然有效的记忆 */
export const previewExchangeMemory = (sessionId: string, questionId: string): string[] => {
  const session = getSession(sessionId)
  const result = session && removeExchange(session, questionId)
  return result ? describeMemory(memoryChangesOf(result.removed), []) : []
}

/**
 * 删除一轮对话（提问与它的所有回答版本），从本机的对话文件里彻底移除；之后的对话保留并接上。
 * 不再被引用的附件原件随保存删除。这一轮已经并入前情提要时，提要作废并在后台重新整理。
 * 删除的是对话里唯一的一轮时，整个对话一起删除。
 */
export const deleteExchange = async (
  sessionId: string,
  questionId: string,
  options: { forgetMemory?: boolean } = {}
): Promise<boolean> => {
  if (get().importingHistory || deletingSessions.has(sessionId) || getStreamController(sessionId)) {
    return false
  }
  const session = getSession(sessionId)
  const result = session && removeExchange(session, questionId)
  if (!session || !result) {
    return false
  }
  // 被删掉的回答正在朗读时停下
  for (const message of result.removed) {
    stopSpeechOf(message.id)
  }
  if (result.session.messages.length === 0) {
    return removeSession(sessionId, options)
  }
  const removed = new Set(result.removed.map((message) => message.id))
  const changes = memoryChangesOf(result.removed)
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  const question = byId.get(questionId)
  /** 被删的提问是否在 id 这条消息之前（沿父链向上能找到它；不论哪个分支正在显示） */
  const precedes = (id: string | undefined) => {
    let parentId = id === undefined ? undefined : byId.get(id)?.parentId
    // 步数上限防止损坏的父链形成环
    for (let steps = 0; parentId !== undefined && parentId !== null; steps++) {
      if (parentId === questionId || steps > byId.size) {
        return parentId === questionId
      }
      parentId = byId.get(parentId)?.parentId
    }
    return false
  }
  // 原来这一轮的位置现在由谁接替：之后的提问，或同一位置的其他提问版本
  const successor = getVisibleMessages(result.session).find(
    (message) =>
      message.role === 'user' && (message.parentId ?? null) === (question?.parentId ?? null)
  )?.id
  // 指向被删提问的标记移到接替它的提问；指向随之删除的其他分支的标记作废
  const replace = (id: string | undefined) =>
    id === questionId ? successor : id !== undefined && removed.has(id) ? undefined : id
  // 被删的一轮在提要起点之前，说明它已经并入前情提要：提要作废，稍后重新整理。
  const summary = session.contextSummary
  const summarized = summary !== undefined && precedes(summary.startId)
  const contextStartId = replace(session.contextStartId)
  const summaryStart = summary && !summarized ? replace(summary.startId) : undefined
  const contextSummary =
    summary && summaryStart !== undefined ? { ...summary, startId: summaryStart } : undefined
  const memoryCursor =
    session.memoryCursor !== undefined && removed.has(session.memoryCursor)
      ? (question?.parentId ?? undefined)
      : session.memoryCursor
  sessionRevisions.set(sessionId, (sessionRevisions.get(sessionId) ?? 0) + 1)
  // 失效的标记置为 undefined，写入文件时不会保留指向已删除消息的字段
  updateSession(sessionId, () => ({
    ...result.session,
    contextStartId,
    contextSummary,
    memoryCursor,
    // 对话的摘要可能还写着被删掉的内容：作废，下次提炼时按之后的对话重写
    summary: undefined,
  }))
  persist(sessionId)
  const pending = compactionRequests.get(sessionId)
  if (pending?.target !== undefined && removed.has(pending.target)) {
    compactionRequests.set(sessionId, { ...pending, target: replace(pending.target) })
  }
  if (options.forgetMemory) {
    forgetChanges(changes)
  }
  if (summarized && contextStartId !== undefined) {
    queueCompaction(sessionId, { target: contextStartId })
  }
  return true
}

const removeSessionData = async (id: string): Promise<boolean> => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return false
  }
  const epoch = historyEpoch
  deletingSessions.add(id)
  try {
    getStreamController(id)?.abort()
    // 等本会话的流收尾，避免删除之后又被收尾保存写回来。
    await waitForIdle(id)
    if (epoch !== historyEpoch) {
      return false
    }
    await db.deleteSession(id)
    if (epoch !== historyEpoch) {
      return true
    }
    sessionLoads.delete(id)
    sessionAccess.delete(id)
    unsavedSessions.delete(id)
    pendingFiles.delete(id)
    clearDraft(id)
    set((state) => ({
      sessions: state.sessions.filter((session) => session.id !== id),
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([key]) => key !== id)
      ),
      sessionLoadErrors: Object.fromEntries(
        Object.entries(state.sessionLoadErrors).filter(([key]) => key !== id)
      ),
      sessionSaveErrors: Object.fromEntries(
        Object.entries(state.sessionSaveErrors).filter(([key]) => key !== id)
      ),
      activeId: state.activeId === id ? null : state.activeId,
    }))
    return true
  } catch (error) {
    db.reportStorageError('delete session')(error)
    return false
  } finally {
    deletingSessions.delete(id)
    // 删除失败时保留会话，并保存停止生成后的最新状态。
    if (getSession(id)) {
      if (get().importingHistory) {
        unsavedSessions.add(id)
      } else {
        persist(id)
      }
    }
  }
}

/** 设置本对话的聊天背景：undefined 跟随默认，null 不使用背景。 */
export const setSessionBackground = (
  sessionId: string,
  backgroundId: string | null | undefined
) => {
  if (get().importingHistory || deletingSessions.has(sessionId) || !getSession(sessionId)) {
    return
  }
  updateSession(sessionId, (session) => {
    const next = { ...session, backgroundId }
    if (backgroundId === undefined) {
      delete next.backgroundId
    }
    return next
  })
  persist(sessionId)
}

export const stopReply = (sessionId: string) => getStreamController(sessionId)?.abort()

/**
 * 提交指定会话的最新草稿；null 表示新建会话。
 * 同步接收成功才清空草稿，附件原件由会话接管；保存失败仍通过保存入口重试。
 */
export const sendMessage = (targetSessionId: string | null) => {
  if (get().importingHistory || !get().ready) {
    return false
  }
  // 新对话的草稿按角色各存一份：发出去的是当前选中角色名下的那一份
  const draftKey = draftKeyOf(targetSessionId, getSelectedCharacter().id)
  const prepared = prepareDraftMessage(getDraft(draftKey))
  if (!prepared) {
    return false
  }
  const { text, files } = prepared
  const now = Date.now()
  let sessionId = targetSessionId
  if (
    sessionId !== null &&
    (deletingSessions.has(sessionId) || getStreamController(sessionId) || !getSession(sessionId))
  ) {
    return false
  }
  if (sessionId === null) {
    // 新对话属于当前选中的角色；它的开场白此刻取快照，之后档案再改也不影响这段对话
    const character = getSelectedCharacter()
    const opener = newChatOpener(character, get(), useSettings.getState().userName)
    const greeting = opener.text
    // 角色拿话头开了口，用户也接了话：这条话头用掉了，之后不再出现
    if (opener.hookId) {
      consumeHook(opener.hookId)
    }
    const session: Session = {
      id: createId(),
      title: '',
      createdAt: now,
      updatedAt: now,
      messages: [],
      rootMessageId: null,
      characterId: character.id,
      ...(greeting ? { greeting } : {}),
      // 无痕聊天在开始时选定：这段对话从头到尾都不留下记忆
      ...(get().newChatIncognito ? { incognito: true } : {}),
    }
    sessionId = session.id
    touchSession(session.id)
    set((state) => ({
      sessions: [toSessionSummary(session), ...state.sessions],
      sessionCache: { ...state.sessionCache, [session.id]: session },
      activeId: session.id,
      newChatIncognito: false,
      newChatOpening: null,
    }))
  }
  const current = getSession(sessionId)
  if (!current) {
    return false
  }
  const history = getVisibleMessages(current)
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: files.map(({ id, name, size, isImage, mimeType }) => ({
      id,
      name,
      size,
      isImage,
      mimeType,
    })),
    createdAt: now,
  }
  const reply = createReply(characterOf(current))
  updateSession(sessionId, (session) => ({
    ...appendBranch(session, history.at(-1)?.id ?? null, [question, reply]),
    updatedAt: now,
  }))
  if (files.length > 0) {
    pendingFiles.set(sessionId, [
      ...(pendingFiles.get(sessionId) ?? []),
      ...files.map(({ id, blob }) => ({ id, blob })),
    ])
  }
  persist(sessionId)
  clearSentDraft(draftKey)
  // 对话还在继续：等它安静下来再提炼记忆
  memorySchedule.touch(sessionId)
  void streamReply(sessionId, reply, { history, question })
  return true
}

/** 重新生成当前路径上的回答：在原问题下新增版本，不覆盖旧回答和后续对话。 */
export const regenerateReply = (sessionId: string, messageId?: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index =
    messageId === undefined ? path.length - 1 : path.findIndex((m) => m.id === messageId)
  const question = path[index - 1]
  if (question?.role !== 'user' || path[index]?.role !== 'assistant') {
    return
  }
  const history = path.slice(0, index - 1)
  const reply = createReply(characterOf(session))
  // 换成新版本的回答：旧的那条正在朗读时停下
  stopSpeechOf(path[index].id)
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, question.id, [reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history, question })
}

/** 编辑提问后新增同父版本，保留原文件；旧问题的所有回答与后续对话仍可切回。 */
export const editMessage = (sessionId: string, messageId: string, content: string): boolean => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return false
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return false
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const previous = path[index]
  const text = content.trim()
  if (previous?.role !== 'user' || (!text && previous.files.length === 0)) {
    return false
  }
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: previous.files,
    createdAt: Date.now(),
  }
  const reply = createReply(characterOf(session))
  // 改过的提问另起一个分支：原来分支上之后的回答正在朗读时停下
  for (const message of path.slice(index)) {
    stopSpeechOf(message.id)
  }
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, path[index - 1]?.id ?? null, [question, reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index), question })
  return true
}

export const selectMessageVersion = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  if (getStreamController(sessionId)) {
    return
  }
  updateSession(sessionId, (session) => selectVersion(session, messageId))
  persist(sessionId)
}

/** 继续最后一条未完成的回答：保留原消息与开关，仅将新流的内容追加到原块之后。 */
export const continueReply = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const question = path.at(-2)
  const previous = path.at(-1)
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.id !== messageId ||
    !canContinueReply(previous)
  ) {
    return
  }
  const { search } = useSettings.getState()
  const reply: AssistantMessage = {
    ...previous,
    // 续写只接着正文写，不再思考，也不再联网。
    search: previous.search ?? search,
    status: 'pending',
    stopReason: undefined,
    stopDetails: undefined,
    error: undefined,
  }
  updateReply(sessionId, reply)
  updateSession(sessionId, (s) => ({ ...s, updatedAt: Date.now() }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, -2), question, prefix: previous })
}

type Request = { history: Message[]; question: UserMessage; prefix?: AssistantMessage }

/** 按会话记录的上下文起点裁剪历史；起点不在当前分支上时发送全部历史。 */
export const scopeHistory = (
  history: Message[],
  question: UserMessage,
  contextStartId: string | undefined
): Message[] => {
  if (contextStartId === undefined) {
    return history
  }
  if (contextStartId === question.id) {
    return []
  }
  const index = history.findIndex((message) => message.id === contextStartId)
  return index > 0 ? history.slice(index) : history
}

/**
 * 对话超出模型上下文长度：把上下文起点后移，舍去最早的一部分轮次后重发。
 * 被舍去的消息仍完整保存在本机并照常显示，只是不再发送给模型，这样对话可以一直继续下去。
 * 已经没有历史可舍去（单条提问本身过长）时返回 false，按原始报错收尾。
 */
const shrinkContext = (sessionId: string, request: Request): boolean => {
  const session = getSession(sessionId)
  if (!session) {
    return false
  }
  const history = scopeHistory(request.history, request.question, session.contextStartId)
  const rounds = getContextRounds(history)
  if (rounds.length === 0) {
    return false
  }
  const drop = Math.max(1, Math.ceil(rounds.length * CONTEXT_DROP_RATIO))
  const contextStartId = drop < rounds.length ? rounds[drop][0].id : request.question.id
  updateSession(sessionId, (current) => ({ ...current, contextStartId }))
  persist(sessionId)
  // 被舍去的部分随后在后台并入前情提要
  queueCompaction(sessionId, { target: contextStartId })
  return true
}

/**
 * 请求并消费流：把历史与附件转成请求，执行一轮回答（含联网工具），流式增量按动画帧刷新界面，定期落盘。
 * 上下文超长时舍去最早的轮次后重发；限流与满载的等待重试在 runTurn 里。
 */
const streamReply = async (sessionId: string, initial: AssistantMessage, request: Request) => {
  const controller = new AbortController()
  // 新对话在第一条回答完成后另行生成标题；用户手动改名后放弃。
  const needsTitle = !getSession(sessionId)?.title
  set((state) => ({ streaming: { ...state.streaming, [sessionId]: controller } }))
  let reply = initial
  let frame = 0
  let contextRetries = 0
  let systemTokens = 0
  /** 最后一次请求时的上下文起点：之后起点变了，这次的用量就不再代表当前的上下文 */
  let requestStart: string | undefined
  let persistedAt = Date.now()
  const flush = () => {
    cancelAnimationFrame(frame)
    frame = 0
    updateReply(sessionId, reply)
  }
  streamFlushes.set(sessionId, flush)
  /** 内容有增量后安排刷新：按动画帧更新界面，并定期写入本机 */
  const schedule = () => {
    const now = Date.now()
    if (now - persistedAt >= STREAM_PERSIST_INTERVAL) {
      // 定期把生成中的回答写入本机，意外退出后已生成的部分不会丢。
      persistedAt = now
      flush()
      persist(sessionId)
    } else if (document.visibilityState === 'hidden') {
      flush()
    } else {
      frame ||= requestAnimationFrame(flush)
    }
  }

  try {
    for (;;) {
      let receivedContent = false
      try {
        // 生成它的自定义服务已被删除：无法继续，提示重新生成（会改用当前选中的服务）。
        const provider = getProvider(initial.provider)
        if (!provider) {
          throw new ApiError('protocol', { key: 'providerMissing' })
        }
        const builtin = isBuiltin(provider)
        // 上下文起点、提要与记录的起点取自同一时刻：读取附件期间整理完成，也不会拼出前后不一致的请求
        const session = getSession(sessionId)
        const scoped = {
          ...request,
          history: scopeHistory(request.history, request.question, session?.contextStartId),
        }
        const continuation = request.prefix !== undefined
        // 每次请求都读取角色此刻的档案：对话中途改了设定或换了模式，从这一条消息起生效
        const character = characterOf(session)
        const story = character.mode === 'story'
        // 「TA 来到我的世界」：阅读网页始终可用，搜索需要搜索后端可用。
        // 「我走进 TA 的世界」：故事里没有互联网，只有打开了原作查证才声明工具。续写不联网。
        const tools = continuation
          ? null
          : story
            ? character.canonCheck
              ? { search: isSearchConfigured() }
              : null
            : initial.search
              ? { search: isSearchConfigured() }
              : { search: false }
        const messages = await toChatMessages(
          scoped.history,
          scoped.question,
          provider,
          controller.signal,
          {
            now: Date.now(),
            // 现实的发送时间与「先搜索再回答」的提示只属于「TA 来到我的世界」
            stamps: !story,
            search: !story && tools?.search === true,
            stageNote: continuation
              ? ''
              : stageNoteFor(
                  character.name,
                  getContextRounds(request.history).length + 1,
                  useSettings.getState().locale === 'zh-CN'
                ),
          }
        )
        const promptInput = {
          character,
          tools,
          sessionId,
          greeting: session?.greeting,
          summary: session
            ? usableSummary(session, [...scoped.history, scoped.question])
            : undefined,
        }
        const system = buildSystemPrompt(promptInput)
        const bare = buildSystemPrompt({ ...promptInput, withoutMemory: true })
        systemTokens = estimateTokens(system)
        requestStart = session?.contextStartId
        await runTurn({
          provider,
          // 鲸喜服务固定一个模型；自定义服务按当前配置选普通或思考模型，续写不思考。
          model: builtin
            ? provider.model
            : initial.thinking && provider.reasoningModel && !continuation
              ? provider.reasoningModel
              : provider.model,
          system,
          // 某条记忆触发了模型服务的内容审核时，去掉记忆重试一次：总比整段对话都发不出去好
          fallbackSystem: bare === system ? undefined : bare,
          messages,
          tools,
          thinking: initial.thinking === true,
          // 续写接在已写出的正文之后（鲸喜服务原样续写，其他服务附说明，见 continuation.ts）
          continuation: continuation
            ? { partial: getAnswerText(reply), zh: useSettings.getState().locale === 'zh-CN' }
            : undefined,
          signal: controller.signal,
          getReply: () => reply,
          commit: (next) => {
            reply = next
            receivedContent = true
            schedule()
          },
          onToolsUnsupported: () => notify({ key: 'toolsUnsupported', type: 'error' }),
          onRetryWait: (waiting) => setRetryWait(reply.id, waiting),
        })
        reply = settleReply(reply, 'done', Date.now())
        if (needsTitle && !get().importingHistory) {
          requestTitle(sessionId, request.question, reply)
        }
        break
      } catch (error) {
        if (controller.signal.aborted) {
          reply = settleReply(reply, 'stopped', Date.now())
          break
        }
        // 上下文超长：舍去最早的轮次后立即重发，对用户表现为一次正常的回答。
        if (
          !receivedContent &&
          contextRetries < CONTEXT_RETRY_LIMIT &&
          isContextOverflow(error) &&
          shrinkContext(sessionId, request)
        ) {
          contextRetries += 1
          continue
        }
        reply = settleReply(
          reply,
          'error',
          Date.now(),
          error instanceof ApiError
            ? {
                kind: error.kind,
                message: error.message,
                status: error.status,
                code: error.code,
                localMessage: error.localMessage,
              }
            : { kind: 'protocol', message: error instanceof Error ? error.message : String(error) }
        )
        break
      }
    }
  } finally {
    streamFlushes.delete(sessionId)
    cancelAnimationFrame(frame)
    updateReply(sessionId, reply)
    set((state) => ({
      streaming: Object.fromEntries(
        Object.entries(state.streaming).filter(([id]) => id !== sessionId)
      ),
    }))
    persist(sessionId)
    if (reply.status === 'done' || reply.status === 'stopped') {
      noteMemory(sessionId, request.question, reply.status === 'done')
    }
    if (reply.status === 'done') {
      maybeCompact(sessionId, reply, systemTokens, requestStart)
    }
  }
}

// ---------- 长对话自动整理：较早的轮次整理成前情提要 ----------

/** 正在整理的会话 */
const compacting = new Set<string>()
/** 会话内容被删减的次数：整理期间删过内容，整理结果作废（提要里可能还有被删的内容） */
const sessionRevisions = new Map<string, number>()

/** 当前请求范围内（上下文起点之后）的完整轮次 */
const scopedRounds = (session: Session, path: Message[]) => {
  const start =
    session.contextStartId === undefined
      ? -1
      : path.findIndex((message) => message.id === session.contextStartId)
  return getContextRounds(start > 0 ? path.slice(start) : path)
}

/**
 * 回答结束后检查对话长度：上一次请求（提示 + 输出）达到整理阈值时，在后台整理。
 * 有服务端用量时以用量为准；做过联网搜索的回答，用量里含有搜索结果（不会留在上下文里），改用估算。
 */
const maybeCompact = (
  sessionId: string,
  reply: AssistantMessage,
  systemTokens: number,
  requestStart: string | undefined
) => {
  const session = getSession(sessionId)
  if (!session) {
    return
  }
  const path = getVisibleMessages(session)
  // 上下文有起点却没有对应的提要（上次整理失败，或提要因删除而作废）：较早的部分此刻既没逐字发送也没有提要，补上
  const start = session.contextStartId
  const startIndex = start === undefined ? -1 : path.findIndex((message) => message.id === start)
  if (start !== undefined && startIndex > 0 && usableSummary(session, path) === undefined) {
    queueCompaction(sessionId, { target: start })
    return
  }
  // 回答期间上下文已经整理过（起点变了）：用量是整理前的，不再需要
  if (session.contextStartId !== requestStart) {
    return
  }
  const rounds = scopedRounds(session, path)
  const estimated = systemTokens + rounds.reduce((sum, round) => sum + estimateRound(round), 0)
  const usedTools = reply.blocks.some((block) => block.type !== 'text' && block.type !== 'thinking')
  const measured =
    reply.usage && !usedTools ? reply.usage.input_tokens + reply.usage.output_tokens : undefined
  if ((measured ?? estimated) >= COMPACT_AT) {
    queueCompaction(sessionId, { measured: measured && Math.max(0, measured - systemTokens) })
  }
}

/** 整理进行中又有新的整理请求（如删掉了已并入提要的内容）：等这次结束后再做 */
const compactionRequests = new Map<string, { target?: string; measured?: number }>()

const queueCompaction = (sessionId: string, options: { target?: string; measured?: number }) => {
  if (compacting.has(sessionId)) {
    // 合并等待中的请求：指定的起点（来自删减或舍去）优先保留
    const pending = compactionRequests.get(sessionId)
    compactionRequests.set(sessionId, { ...options, target: options.target ?? pending?.target })
    return
  }
  compacting.add(sessionId)
  void compactSession(sessionId, options)
    .catch((error: unknown) => {
      // eslint-disable-next-line no-console
      console.error('[chat] compaction failed', error)
    })
    .finally(() => {
      compacting.delete(sessionId)
      const next = compactionRequests.get(sessionId)
      if (next) {
        compactionRequests.delete(sessionId)
        queueCompaction(sessionId, next)
      }
    })
}

/**
 * 整理一个会话：选出新的上下文起点（或使用给定的起点），把起点之前、尚未并入提要的轮次
 * 与原有提要一起交给模型，写成新的提要。整理期间会话被删减、起点或提要变了，就放弃这次结果。
 */
const compactSession = async (
  sessionId: string,
  options: { target?: string; measured?: number }
) => {
  const epoch = historyEpoch
  const session = getSession(sessionId)
  if (!session || get().importingHistory) {
    return
  }
  const revision = sessionRevisions.get(sessionId) ?? 0
  const path = getVisibleMessages(session)
  const target =
    options.target ?? chooseCompactionStart(scopedRounds(session, path), options.measured ?? 0)
  const targetIndex =
    target === undefined || target === null ? -1 : path.findIndex((m) => m.id === target)
  if (target === null || target === undefined || targetIndex === -1) {
    return
  }
  // 原有提要仍在当前分支上、且在新起点之前时，在它的基础上续写；否则从头整理。
  const previous = session.contextSummary
  const previousIndex = previous ? path.findIndex((m) => m.id === previous.startId) : -1
  const merge =
    previous && previousIndex !== -1 && previousIndex <= targetIndex ? previous : undefined
  if (merge?.startId === target) {
    return
  }
  const rounds = roundsBetween(path, merge?.startId, target)
  const providerId = [...path].reverse().find((m) => m.role === 'assistant')?.provider
  if (rounds.length === 0 || !canComplete(providerId)) {
    return
  }
  const character = characterOf(session)
  const output = await completeText(
    buildSummaryPrompt(merge?.text, rounds, useSettings.getState().locale === 'zh-CN', {
      name: character.name,
      work: character.source.title,
      mode: character.mode,
      userPersona: character.userPersona,
    }),
    new AbortController().signal,
    providerId,
    { maxTokens: SUMMARY_MAX_TOKENS }
  )
  const text = readSummary(output)
  const current = getSession(sessionId)
  if (
    text &&
    epoch === historyEpoch &&
    current &&
    !get().importingHistory &&
    !deletingSessions.has(sessionId) &&
    (sessionRevisions.get(sessionId) ?? 0) !== revision
  ) {
    // 整理期间删过内容：这次的提要可能还带着被删的内容，作废后按删减后的对话重新整理
    queueCompaction(sessionId, {
      ...options,
      target: options.target === undefined ? undefined : current.contextStartId,
    })
    return
  }
  if (
    !text ||
    epoch !== historyEpoch ||
    !current ||
    get().importingHistory ||
    deletingSessions.has(sessionId) ||
    (sessionRevisions.get(sessionId) ?? 0) !== revision ||
    current.contextSummary !== session.contextSummary ||
    // 按给定起点整理时起点不能变；自动整理时起点只能是整理开始时的那个
    current.contextStartId !== session.contextStartId ||
    !getVisibleMessages(current).some((message) => message.id === target)
  ) {
    return
  }
  updateSession(sessionId, (latest) => ({
    ...latest,
    contextStartId: target,
    contextSummary: { startId: target, text, createdAt: Date.now() },
  }))
  // 上下文的开头变了，服务端反正要重新计算：顺带换上最新的记忆。
  refreshMemorySnapshot(sessionId)
  persist(sessionId)
}

// ---------- 标题（自定义模型服务没有随回答生成标题的能力，另发一次请求） ----------

/** 等待生成标题的会话；期间用户手动重命名则放弃 */
const titleJobs = new Set<string>()
const TITLE_MAX = 40
/** 标题的输出上限（token）：十几个字的标题绰绰有余，只为挡住失控的输出 */
const TITLE_MAX_TOKENS = 64

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text)

const requestTitle = (sessionId: string, question: UserMessage, reply: AssistantMessage) => {
  if (titleJobs.has(sessionId)) {
    return
  }
  titleJobs.add(sessionId)
  const epoch = historyEpoch
  const zh = useSettings.getState().locale === 'zh-CN'
  const fallback = question.content.replace(/\s+/g, ' ').trim().slice(0, 20)
  const apply = (title: string) => {
    if (titleJobs.delete(sessionId) && epoch === historyEpoch && title && !get().importingHistory) {
      updateSession(sessionId, (session) => (session.title ? session : { ...session, title }))
      persist(sessionId)
    }
  }
  completeText(
    {
      system: zh
        ? '为下面这段对话起一个标题：不超过 12 个字，概括用户在聊什么。只输出标题本身，不要引号、标点或任何解释。'
        : 'Write a title for the conversation below: at most 6 words, capturing what the user is talking about. Output only the title, with no quotes, trailing punctuation, or explanation.',
      user: `${zh ? '用户' : 'User'}: ${clip(question.content, 600)}\n\nAI: ${clip(getAnswerText(reply), 400)}`,
    },
    new AbortController().signal,
    reply.provider,
    { maxTokens: TITLE_MAX_TOKENS }
  ).then(
    (output) => {
      const title = (output.trim().split('\n')[0] ?? '')
        .replace(/^[\s"'“”‘’「」《》#*]+|[\s"'“”‘’「」《》。.!！?？*]+$/g, '')
        .slice(0, TITLE_MAX)
      apply(title || fallback)
    },
    () => apply(fallback)
  )
}

/**
 * 上次退出时还没来得及生成标题的对话（回答刚结束就关闭了窗口）：启动后补上。
 * 只看最近的几个，逐个读取，不影响启动速度。
 */
const resumeTitles = async () => {
  const epoch = historyEpoch
  const untitled = get()
    .sessions.filter((session) => !session.title)
    .slice(0, 5)
  for (const { id } of untitled) {
    await ensureSessionLoaded(id)
    const session = getSession(id)
    if (epoch !== historyEpoch || !session || session.title || getStreamController(id)) {
      continue
    }
    const path = getVisibleMessages(session)
    const index = path.findIndex(
      (message, i) =>
        message.role === 'user' &&
        path[i + 1]?.role === 'assistant' &&
        (path[i + 1] as AssistantMessage).status === 'done'
    )
    if (index !== -1) {
      requestTitle(id, path[index] as UserMessage, path[index + 1] as AssistantMessage)
    }
  }
}

// ---------- 记忆：对话停下来之后在后台提炼 ----------

const MEMORY_PENDING_KEY = 'jingxi:memory-pending'
/** 自动记忆最近一次打开的时间（见 pendingPairs 的 since） */
const MEMORY_SINCE_KEY = 'jingxi:memory-since'
/** 「最近聊过」里带上的聊天摘要数 */
const RECENT_CHATS = 5

/** 读取待提炼的对话与各自的失败状态；旧版本存的是对话 ID 的数组 */
const readMemoryPending = (): Map<string, MemoryJob> => {
  try {
    const saved: unknown = JSON.parse(readLocal(MEMORY_PENDING_KEY) ?? '[]')
    if (Array.isArray(saved)) {
      return new Map(
        saved.filter((id): id is string => typeof id === 'string').map((id) => [id, {}])
      )
    }
    return new Map(
      saved !== null && typeof saved === 'object'
        ? Object.entries(saved).map(([id, job]) => [id, readJob(job)])
        : []
    )
  } catch {
    return new Map()
  }
}

/**
 * 还有对话没提炼记忆的会话，以及失败过的次数、什么时候再试（见 memory/schedule.ts 的 afterFailure）；
 * 写入 localStorage，应用中途退出后下次启动继续，失败后的等待也不会因为重启而被跳过。
 */
const memoryPending = readMemoryPending()
let memoryChain: Promise<void> = Promise.resolve()
const memoryAbort = new AbortController()
/** 自动记忆最近一次打开的时间：这之前（关着的时候）说的话不提炼 */
let memorySince = Number(readLocal(MEMORY_SINCE_KEY)) || 0
/** 每段对话的摘要被作废的次数：提炼期间摘要作废了，这次提炼写出的摘要（基于旧摘要）也不要 */
const summaryResets = new Map<string, number>()

const saveMemoryPending = () =>
  writeLocal(MEMORY_PENDING_KEY, JSON.stringify(Object.fromEntries(memoryPending)))

const queueMemoryRun = (sessionId: string) => {
  memoryChain = memoryChain.then(() =>
    runMemory(sessionId).catch((error: unknown) => {
      // 意外的错误：会话留在待办里，该对话下一次回答结束或下次启动时再试。关闭窗口时的中止不是错误。
      if (!memoryAbort.signal.aborted) {
        // eslint-disable-next-line no-console
        console.error('[memory] extraction failed', error)
      }
    })
  )
}

/**
 * 什么时候提炼（见 memory/schedule.ts）：用户明确要求记住时立刻，攒够十轮时，对话安静了三分钟后，
 * 或用户离开这段对话时；失败过的等到约定的时间。开发与测试时可以用环境变量缩短安静的时长。
 */
const memorySchedule = createExtractionScheduler({
  idleMs: desktop?.memoryIdleMs,
  run: queueMemoryRun,
})

// 离开一段对话（换了对话、换了角色、回到新对话页）：它攒下的内容现在提炼
useChatStore.subscribe((state, previous) => {
  if (previous.activeId !== null && previous.activeId !== state.activeId) {
    memorySchedule.leave(previous.activeId)
  }
})

// 自动记忆（或记忆）重新打开：关着的时候说的话不回头去学。记下打开的时刻，之前发出的提问一概跳过
useSettings.subscribe((state, previous) => {
  const on = state.memoryEnabled && state.memoryAuto
  if (on && !(previous.memoryEnabled && previous.memoryAuto)) {
    memorySince = Date.now()
    writeLocal(MEMORY_SINCE_KEY, String(memorySince))
  }
})

const settleMemory = (sessionId: string) => {
  memorySchedule.cancel(sessionId)
  memoryPending.delete(sessionId)
  saveMemoryPending()
}

/**
 * 一次顺利完成的回答说明密钥和额度又能用了：因为它们搁置的提炼现在接着做（见 schedule.ts 的 held）。
 */
const releaseHeldJobs = () => {
  const held = [...memoryPending].filter(([, job]) => job.held).map(([id]) => id)
  for (const id of held) {
    memorySchedule.cancel(id)
    memoryPending.set(id, {})
    queueMemoryRun(id)
  }
  if (held.length > 0) {
    saveMemoryPending()
  }
}

/**
 * 这段对话是否可以提炼记忆：无痕聊天不留下任何记忆，也不写摘要。
 * 「我走进 TA 的世界」的对话照常提炼，只是学到的一切都留在那个角色名下（见 memory/core.ts 的 isSealed）。
 */
const canLearnFrom = (session: Session | SessionSummary | undefined) =>
  session !== undefined && session.incognito !== true

/** 还没提炼的轮次（自动记忆关着时说的不算） */
const memoryPairs = (session: Session) =>
  pendingPairs(session, getVisibleMessages(session), 2, memorySince)

/**
 * 一轮回答结束：记下这段对话有内容待提炼，由调度决定是现在提炼还是等它安静下来。
 * succeeded：回答正常完成（不是被停下的），说明此刻密钥和额度都没问题。
 */
const noteMemory = (sessionId: string, question: UserMessage, succeeded: boolean) => {
  const session = getSession(sessionId)
  if (!session || !isAutoMemoryOn()) {
    return
  }
  if (succeeded) {
    releaseHeldJobs()
  }
  if (!canLearnFrom(session)) {
    return
  }
  if (session.memoryCursor === undefined && !memoryPending.has(sessionId)) {
    // 第一次轮到这段对话，而它已经有更早的内容（导入的历史，或之前关着自动记忆）：
    // 只从这一轮开始提炼，不回头翻整段旧对话。
    const path = getVisibleMessages(session)
    const previous = path[path.findIndex((message) => message.id === question.id) - 1]
    if (previous?.role === 'assistant') {
      updateSession(sessionId, (current) => ({ ...current, memoryCursor: previous.id }))
      persist(sessionId)
    }
  }
  if (!memoryPending.has(sessionId)) {
    memoryPending.set(sessionId, {})
    saveMemoryPending()
  }
  const latest = getSession(sessionId) ?? session
  memorySchedule.note(sessionId, {
    asked: isMemoryRequest(question.content),
    rounds: memoryPairs(latest).pending.length,
    notBefore: notBefore(memoryPending.get(sessionId)),
  })
}

/**
 * 上次退出时还没提炼的对话：它们早就安静下来了，启动后直接补上；
 * 失败后还没到再试时间的等到那时，因为密钥问题搁置的等一次顺利的回答。
 */
const resumeMemoryJobs = () => {
  const known = new Set(get().sessions.map((session) => session.id))
  const now = Date.now()
  for (const [id, job] of [...memoryPending]) {
    const at = notBefore(job)
    if (!known.has(id)) {
      settleMemory(id)
    } else if (at <= now) {
      queueMemoryRun(id)
    } else if (Number.isFinite(at)) {
      memorySchedule.later(id, at)
    }
  }
}

/**
 * 丢掉这些对话的摘要：用户删掉或要求忘掉的记忆可能也写在里面，而摘要会进别的对话的「最近聊过」。
 * 列表里的立即去掉；对话文件里的读出来改好再存。摘要在这段对话下一次提炼时重新写。
 */
const withoutSummary = <T extends { summary?: unknown }>(session: T): T => {
  const next = { ...session }
  delete next.summary
  return next
}

const forgetSummaries = (sessionIds: string[] | 'all') => {
  const ids =
    sessionIds === 'all'
      ? get()
          .sessions.filter((session) => session.summary !== undefined)
          .map((session) => session.id)
      : sessionIds
  const targets = new Set(ids)
  for (const id of targets) {
    summaryResets.set(id, (summaryResets.get(id) ?? 0) + 1)
  }
  set((state) => ({
    sessions: state.sessions.map((session) =>
      targets.has(session.id) && session.summary !== undefined ? withoutSummary(session) : session
    ),
  }))
  for (const id of targets) {
    void ensureSessionLoaded(id)
      .then(() => {
        if (getSession(id)?.summary !== undefined && !get().importingHistory) {
          updateSession(id, withoutSummary)
          persist(id)
        }
      })
      .catch(() => undefined)
  }
}

// 记忆模块需要知道的对话情况：最近聊过什么、哪段是无痕的、一段对话属于谁
provideChats({
  recentChats: (characterId, excludeId) =>
    get()
      .sessions.flatMap((session) =>
        session.summary !== undefined &&
        session.id !== excludeId &&
        session.incognito !== true &&
        characterIdOf(session) === characterId
          ? [session.summary]
          : []
      )
      .sort((a, b) => b.at - a.at)
      .slice(0, RECENT_CHATS),
  isIncognito: (sessionId) =>
    (getSession(sessionId) ?? get().sessions.find((session) => session.id === sessionId))
      ?.incognito === true,
  characterOf: (sessionId) => {
    const session = get().sessions.find((item) => item.id === sessionId)
    return session ? characterIdOf(session) : undefined
  },
  titleOf: (sessionId) => get().sessions.find((item) => item.id === sessionId)?.title,
  forgetSummaries,
})

/**
 * 提炼一个会话里尚未处理的对话：从上次处理到的回答之后，沿当前显示的分支取每一轮的提问与回答
 * （带着发出的时间，「明天」按说话那天算），一次交给模型；同一次请求写下这段对话的摘要。
 * 修改记在最后一条处理到的回答上（「记忆已更新」显示在它下面）。
 * 攒下的超过 MAX_ROUNDS 轮（失败后等了很久）时从最早的开始，一批一批地处理，不跳过中间的。
 * 失败时按错误的种类处理（见 memory/schedule.ts 的 afterFailure）：被内容审核拦下的几轮跳过，
 * 其余的留在待办里等到约定的时间再试。
 */
const runMemory = async (sessionId: string) => {
  if (!memoryPending.has(sessionId) || memoryAbort.signal.aborted || get().importingHistory) {
    return
  }
  if (!isAutoMemoryOn()) {
    settleMemory(sessionId)
    return
  }
  const epoch = historyEpoch
  await ensureSessionLoaded(sessionId)
  const session = getSession(sessionId)
  if (!session || epoch !== historyEpoch) {
    if (epoch === historyEpoch && !get().sessions.some((item) => item.id === sessionId)) {
      settleMemory(sessionId)
    }
    return
  }
  // 正在删除（或删除时选择了忘掉）的对话：不再把它的内容发出去提炼
  if (forgottenSessions.has(sessionId) || !canLearnFrom(session)) {
    settleMemory(sessionId)
    return
  }
  if (deletingSessions.has(sessionId)) {
    return
  }
  const { pending: fresh, context: earlier } = memoryPairs(session)
  // 一次最多交给模型若干轮，从最早的开始；剩下的下一批再处理
  const pending = fresh.slice(0, MAX_ROUNDS)
  const last = pending.at(-1)?.pair[1]
  if (!last) {
    settleMemory(sessionId)
    return
  }
  const toRound = ([user, reply]: [UserMessage, AssistantMessage]) => ({
    user: user.content,
    // 被安全拒绝的回答没有可用正文；引用角标对提炼没有意义。
    assistant: reply.stopReason === 'refusal' ? '' : stripCitationMarks(getAnswerText(reply)),
    at: user.createdAt,
  })
  const rounds = pending.map(({ pair }) => toRound(pair)).filter((round) => round.user.trim())
  // 紧挨在前面、已处理过的两轮作为理解上下文的材料
  const context = earlier.map(({ pair }) => toRound(pair)).filter((round) => round.user.trim())
  const revision = sessionRevisions.get(sessionId) ?? 0
  const resets = summaryResets.get(sessionId) ?? 0
  let outcome: { changes: MemoryChange[]; summary: string } = { changes: [], summary: '' }
  try {
    if (rounds.length > 0) {
      outcome = await learnFromRounds(rounds, memoryAbort.signal, {
        characterId: characterIdOf(session),
        providerId: last.provider,
        sessionId,
        context,
        // 这几轮里用户明确提过「记住」「忘掉」：这样记下的内容算用户要求的
        asked: rounds.some((round) => isMemoryRequest(round.user)),
        summary: session.summary?.text,
      })
    }
  } catch (error) {
    if (memoryAbort.signal.aborted) {
      return
    }
    // 不是模型服务的错误（如记忆文件没能读出来）：与这几轮无关，不计入失败、不跳过，留给外层照旧处理
    if (!(error instanceof ApiError) && !(error instanceof UnreadableExtraction)) {
      throw error
    }
    const kind = failureKind(
      error instanceof UnreadableExtraction ? 'unreadable' : classifyApiError(error)
    )
    const retryAfter =
      error instanceof ApiError && error.retryAfter ? error.retryAfter * 1000 : undefined
    const action = afterFailure(memoryPending.get(sessionId) ?? {}, kind, Date.now(), retryAfter)
    // eslint-disable-next-line no-console
    console.warn(
      `[memory] extraction failed (${kind})${action.skip ? '; skipping these rounds' : ''}`,
      error
    )
    if (!action.skip) {
      if (memoryPending.has(sessionId)) {
        memoryPending.set(sessionId, action.job)
        saveMemoryPending()
        const at = notBefore(action.job)
        if (Number.isFinite(at)) {
          memorySchedule.later(sessionId, at)
        }
      }
      return
    }
    // 同样的几轮重来还是一样（如被内容审核拦下）：跳过它们，往下记录进度，接着处理后面的
  }
  const { changes, summary } = outcome
  if (forgottenSessions.has(sessionId)) {
    forgetChanges(changes)
    // 改写已有条目时会把这个对话加进出处：一并去掉
    forgetSessions([sessionId])
    settleMemory(sessionId)
    return
  }
  // 正在删除这个对话：不再写回它（否则可能把刚删除的文件写回来）；删除失败时下次再提炼
  if (epoch !== historyEpoch || memoryAbort.signal.aborted || deletingSessions.has(sessionId)) {
    return
  }
  // 提炼期间删掉了对话里的内容：结果可能来自被删的那一轮，作废后按删减后的对话重新提炼
  if ((sessionRevisions.get(sessionId) ?? 0) !== revision) {
    forgetChanges(changes)
    queueMemoryRun(sessionId)
    return
  }
  // 提炼期间打开了很多别的对话，这个对话可能已移出内存：重新读入再记录，否则记忆修改与进度会丢失
  await ensureSessionLoaded(sessionId).catch(() => undefined)
  if (
    epoch !== historyEpoch ||
    deletingSessions.has(sessionId) ||
    forgottenSessions.has(sessionId) ||
    !getSession(sessionId)
  ) {
    return
  }
  // 提炼期间摘要被作废了（用户删掉了来自这段对话的记忆）：这次的摘要基于旧摘要写成，也不要
  const summaryKept = (summaryResets.get(sessionId) ?? 0) === resets
  // 用户这几轮要求忘掉了什么，模型却没写出新摘要：旧摘要里可能还有，不再留着
  const forgot = changes.some((change) => change.op === 'delete')
  updateSession(sessionId, (current) => {
    const next: Session = {
      ...current,
      memoryCursor: last.id,
      ...(summary && summaryKept
        ? { summary: { text: summary, at: last.createdAt, upTo: last.id } }
        : {}),
      messages:
        changes.length > 0
          ? current.messages.map((message) =>
              message.id === last.id && message.role === 'assistant'
                ? { ...message, memory: changes, memoryUndone: undefined }
                : message
            )
          : current.messages,
    }
    if (forgot && !summary) {
      delete next.summary
    }
    return next
  })
  persist(sessionId)
  // 提炼期间又聊了几轮，或者攒下的还有下一批：留在待办里，等它再安静下来（失败的记录随之清掉）
  const latest = getSession(sessionId)
  const rest = latest ? memoryPairs(latest).pending : []
  if (rest.length === 0) {
    settleMemory(sessionId)
  } else {
    memoryPending.set(sessionId, {})
    saveMemoryPending()
    if (!memorySchedule.waiting().includes(sessionId)) {
      memorySchedule.note(sessionId, {
        asked: rest.some(({ pair }) => isMemoryRequest(pair[0].content)),
        rounds: rest.length,
      })
    }
  }
}

/** 撤销某条回答带来的记忆修改 */
export const undoReplyMemory = (sessionId: string, messageId: string) => {
  const message = getSession(sessionId)?.messages.find((item) => item.id === messageId)
  if (
    get().importingHistory ||
    message?.role !== 'assistant' ||
    !message.memory?.length ||
    message.memoryUndone
  ) {
    return
  }
  undoMemoryChanges(message.memory)
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((item) =>
      item.id === messageId && item.role === 'assistant' ? { ...item, memoryUndone: true } : item
    ),
  }))
  persist(sessionId)
}

// ---------- 角色：档案被修改、角色被删除时的联动 ----------

const promptFields = new Set<string>(PROMPT_FIELDS)

// 正在进行的对话里，角色设定被改动：在当前位置留一条「角色设定已更新」的分隔线。
// 只标记打开着的那段对话——用户正是看着它改的；新设定从下一条消息起对这个角色的所有对话生效。
onCharacterEdited((character, changed) => {
  const { activeId, importingHistory } = get()
  const session = activeId === null ? undefined : getSession(activeId)
  if (
    !session ||
    importingHistory ||
    deletingSessions.has(session.id) ||
    characterIdOf(session) !== character.id ||
    !changed.some((field) => promptFields.has(field))
  ) {
    return
  }
  const last = getVisibleMessages(session).at(-1)
  // 还没有消息的对话、或刚在同一位置标记过的，不重复标记
  if (!last || session.cardUpdates?.at(-1)?.afterMessageId === last.id) {
    return
  }
  updateSession(session.id, (current) => ({
    ...current,
    cardUpdates: [
      ...(current.cardUpdates ?? []),
      { afterMessageId: last.id, at: Date.now() },
    ].slice(-50),
  }))
  persist(session.id)
})

// 角色被删除：选择了一并删除对话的，逐个删除它的对话；否则这些对话归到鲸喜名下（见 characterIdOf）。
onCharacterDeleted((character, options) => {
  // 给这个角色的新对话打到一半的话没有去处了，一并释放
  clearDraft(newChatDraftKey(character.id))
  if (!options.deleteChats) {
    return
  }
  for (const session of get().sessions) {
    if (session.characterId === character.id) {
      void removeSession(session.id)
    }
  }
})
