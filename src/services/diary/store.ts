import { create } from 'zustand'
import { throwIfAborted } from '../../utils/abort.js'
import { createId } from '../../utils/id.js'
import {
  initCharacters,
  onCharacterDeleted,
  onCharacterEdited,
  useCharacters,
} from '../characters/store.js'
import { JINGXI_ID, type Character } from '../characters/types.js'
import { getVisibleMessages, normalizeSession } from '../chat/branches.js'
import { canComplete, completeText } from '../chat/complete.js'
import * as db from '../chat/db.js'
import { getAnswerText } from '../chat/reply.js'
import { characterIdOf, initChat, useChatStore } from '../chat/store.js'
import { addHooks, dropHooks, listHooks } from '../companion/hooks.js'
import { DAILY_ORDER, registerDailyTask } from '../daily/index.js'
import { dayOf } from '../daily/days.js'
import { desktop } from '../desktop.js'
import { readLocal, writeLocal } from '../localStore.js'
import { getRegionName, provinces } from '../location.js'
import { isSealed, visibleTo } from '../memory/core.js'
import { initMemory, isAutoMemoryOn, useMemory } from '../memory/store.js'
import { isSearchConfigured } from '../providers.js'
import { useSettings } from '../settings.js'
import type { ChatMessage, DiaryChat } from './material.js'
import { deleteDiaryOf, loadDiary, saveDiaryRecord } from './storage.js'
import {
  canRewrite,
  isTombstone,
  type DiaryEntry,
  type DiaryRecord,
  type DiaryTombstone,
} from './types.js'
import {
  FIRST_ENTRY_IDLE,
  firstEntryDue,
  runDiaryDay,
  writeEntry,
  type WriteOutcome,
  type WriterDeps,
} from './writer.js'

/**
 * 日记在应用里的状态：读进来的全部篇目、哪些还没读、哪一篇正在写。
 * 写日记的流程在 writer.ts（纯逻辑），这里给它接上真实的东西——对话、记忆、搜索、模型、文件，
 * 并把它挂到每天的任务上（排在整理记忆之后：日记读到的是整理过的记忆）。
 *
 * 日记只读记忆、不写记忆：这个模块不向记忆模块写任何东西，记忆的提炼与整理也不读日记。
 */

type DiaryState = {
  ready: boolean
  /** 所有角色的日记与删除记号 */
  records: DiaryRecord[]
  /** 正在写或重写的篇目，键为「角色 ID/日期」 */
  writing: Record<string, 'write' | 'rewrite'>
}

export const useDiary = create<DiaryState>(() => ({ ready: false, records: [], writing: {} }))

const { getState: get, setState: set } = useDiary

export const diaryKey = (characterId: string, date: string) => `${characterId}/${date}`

/** 写日记的角色：打开了日记开关的，鲸喜在最前（它的开关默认开着，可以在设置里关掉） */
export const diaristsOf = (characters: Character[]): Character[] =>
  characters
    .filter((character) => character.diary)
    .sort((a, b) => Number(b.id === JINGXI_ID) - Number(a.id === JINGXI_ID))

/** 日记页上可以翻看的角色：正在写日记的，加上以前写过、还留着日记的 */
export const diaryOwnersOf = (characters: Character[], records: DiaryRecord[]): Character[] => {
  const written = new Set(
    records.filter((record) => !isTombstone(record)).map((record) => record.characterId)
  )
  return characters
    .filter((character) => character.diary || written.has(character.id))
    .sort((a, b) => Number(b.id === JINGXI_ID) - Number(a.id === JINGXI_ID))
}

// ---------- 从哪一天开始写 ----------

const SINCE_KEY = 'jingxi:diary-since'

const readSince = (): Record<string, string> => {
  try {
    const saved: unknown = JSON.parse(readLocal(SINCE_KEY) ?? '{}')
    return saved && typeof saved === 'object' && !Array.isArray(saved)
      ? Object.fromEntries(
          Object.entries(saved).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string'
          )
        )
      : {}
  } catch {
    return {}
  }
}

/**
 * 每个角色从哪一天开始写日记：第一次看到它开着日记开关的那一天。更早的日子不补写——
 * 刚装上应用、刚给一个角色打开开关时，不会凭空冒出前几天的日记。关掉开关后记录清掉，再打开从那天重新算起。
 */
const syncSince = (now = Date.now()): Record<string, string> => {
  const diarists = diaristsOf(useCharacters.getState().characters).map((item) => item.id)
  const saved = readSince()
  const today = dayOf(now)
  const next = Object.fromEntries(diarists.map((id) => [id, saved[id] ?? today]))
  if (JSON.stringify(next) !== JSON.stringify(saved)) {
    writeLocal(SINCE_KEY, JSON.stringify(next))
  }
  return next
}

// ---------- 读写 ----------

let saveQueue: Promise<void> = Promise.resolve()

/** 按顺序写盘；失败只在控制台留痕，内存里的内容不受影响，下次修改时会再写 */
const persist = (record: DiaryRecord): Promise<void> => {
  saveQueue = saveQueue
    .then(() => saveDiaryRecord(record))
    .catch((error: unknown) => {
      // eslint-disable-next-line no-console
      console.error('[diary] save failed', error)
    })
  return saveQueue
}

const put = (record: DiaryRecord) =>
  set((state) => ({
    records: [
      ...state.records.filter(
        (item) => !(item.characterId === record.characterId && item.date === record.date)
      ),
      record,
    ],
  }))

const entryAt = (characterId: string, date: string): DiaryEntry | undefined =>
  get().records.find(
    (record): record is DiaryEntry =>
      record.characterId === characterId && record.date === date && !isTombstone(record)
  )

const update = (characterId: string, date: string, change: (entry: DiaryEntry) => DiaryEntry) => {
  const entry = entryAt(characterId, date)
  if (!entry) {
    return
  }
  const next = change(entry)
  if (next !== entry) {
    put(next)
    void persist(next)
  }
}

/** 读到了这一篇：侧边栏和欢迎页上的提示随之消失 */
export const markDiaryRead = (characterId: string, date: string) =>
  update(characterId, date, (entry) =>
    entry.readAt === undefined ? { ...entry, readAt: Date.now() } : entry
  )

const dropEntryHooks = (characterId: string, texts: string[]) =>
  dropHooks(
    (hook) =>
      hook.characterId === characterId &&
      hook.reason === 'diary' &&
      hook.consumedAt === undefined &&
      texts.includes(hook.text)
  )

/**
 * 删除一篇日记：正文从本机删掉，只留下「这一天删过」的记号，之后不会再为这一天补写。
 * 它留下的、还没用上的话头一并收回。
 */
export const deleteDiaryEntry = (characterId: string, date: string) => {
  const entry = entryAt(characterId, date)
  if (!entry) {
    return
  }
  const tombstone: DiaryTombstone = { characterId, date, deleted: true, deletedAt: Date.now() }
  put(tombstone)
  void persist(tombstone)
  dropEntryHooks(characterId, entry.hooks)
}

// ---------- 接上真实的依赖 ----------

const placeName = (): string => {
  const { locale, location } = useSettings.getState()
  if (!location) {
    return ''
  }
  if (location.region === 'CN') {
    const province = provinces.find((item) => item.code === location.province)
    const city = province?.cities.find((item) => item.code === location.city)
    // 只知道国家时不查天气：「中国 天气」查不出有用的东西
    return city?.name ?? province?.name ?? ''
  }
  return getRegionName(location.region, locale)
}

const chatList = (): DiaryChat[] =>
  useChatStore.getState().sessions.map((session) => ({
    id: session.id,
    characterId: characterIdOf(session),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    ...(session.incognito === true ? { incognito: true } : {}),
    ...(session.summary ? { summary: { text: session.summary.text, at: session.summary.at } } : {}),
  }))

/** 一段对话当前显示的那条分支上的消息；开着的对话用内存里的（比磁盘上的新） */
const messagesOf = async (sessionId: string): Promise<ChatMessage[]> => {
  const cached = useChatStore.getState().sessionCache[sessionId]
  const stored = cached ?? (await db.loadSession(sessionId))
  if (!stored || stored.incognito === true) {
    return []
  }
  return getVisibleMessages(normalizeSession(stored)).map((message) => ({
    role: message.role,
    text: message.role === 'user' ? message.content : getAnswerText(message),
    createdAt: message.createdAt,
  }))
}

const searchWeb = async (query: string, signal: AbortSignal) => {
  const web = desktop?.web
  if (!web) {
    return []
  }
  throwIfAborted(signal)
  const id = createId()
  const onAbort = () => desktop?.net.abort(id)
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    const result = await web.search(id, query)
    if (!result.ok) {
      throw new Error(result.message)
    }
    return result.value.map(({ title, snippet, url, content }) => ({
      title,
      snippet,
      url,
      content,
    }))
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/** 日记的采样温度：比别的后台任务高，日记要有性情 */
const DIARY_TEMPERATURE = 0.9

const deps = (): WriterDeps => ({
  now: () => Date.now(),
  newId: createId,
  zh: () => useSettings.getState().locale === 'zh-CN',
  character: (id) => useCharacters.getState().characters.find((item) => item.id === id),
  userName: () => useSettings.getState().userName,
  place: placeName,
  chats: chatList,
  messages: messagesOf,
  // 自动记忆关着时，用户的意思是「先别记」：那天的聊天也不写进日记，只用日子、外面的世界和以前就记得的事
  useChats: isAutoMemoryOn,
  memory: (characterId) => {
    const { ready, items } = useMemory.getState()
    const { memoryEnabled, memoryShare } = useSettings.getState()
    const character = useCharacters.getState().characters.find((item) => item.id === characterId)
    if (!ready || !memoryEnabled || !character) {
      return { shared: [], own: [] }
    }
    // 和对话时看到的是同一份：「关于你」（没被隔离时）与它自己名下的，别的角色名下的一概看不到
    return visibleTo(items, character.id, isSealed(character, memoryShare))
  },
  // 用户关了联网、或没有可用的搜索后端时不查：日记照常写，只是不提天气
  ...(desktop && useSettings.getState().search && isSearchConfigured()
    ? { search: searchWeb }
    : {}),
  complete: (prompt, signal) =>
    completeText(prompt, signal, undefined, { thinking: false, temperature: DIARY_TEMPERATURE }),
  records: () => get().records,
  save: async (entry) => {
    put(entry)
    await persist(entry)
  },
  addHooks: (characterId, texts) => {
    addHooks(texts.map((text) => ({ characterId, text, reason: 'diary' })))
  },
  dropHooks: dropEntryHooks,
  report: (characterId, day, problem, error) => {
    // eslint-disable-next-line no-console
    console.warn(`[diary] ${characterId} ${day}: ${problem}`, error ?? '')
  },
})

/** 写日记的请求一个一个来：内置模型的并发名额是所有用户共用的 */
let queue: Promise<unknown> = Promise.resolve()
const exclusive = <T>(run: () => Promise<T>): Promise<T> => {
  const result = queue.then(run, run)
  queue = result.catch(() => undefined)
  return result
}

const withWriting = async <T>(
  key: string,
  kind: 'write' | 'rewrite',
  run: () => Promise<T>
): Promise<T> => {
  set((state) => ({ writing: { ...state.writing, [key]: kind } }))
  try {
    return await run()
  } finally {
    set((state) => ({
      writing: Object.fromEntries(Object.entries(state.writing).filter(([item]) => item !== key)),
    }))
  }
}

const abort = new AbortController()

/**
 * 重写一篇日记（每篇最多两次）：日期、收藏不变，换一个角度再写。
 * capped：次数用完了；failed：这次没写成（原来的那一篇还在）。
 */
export const rewriteDiaryEntry = async (
  characterId: string,
  date: string
): Promise<'done' | 'capped' | 'failed'> => {
  const entry = entryAt(characterId, date)
  if (!entry || !canRewrite(entry)) {
    return 'capped'
  }
  if (!canComplete()) {
    return 'failed'
  }
  const outcome = await withWriting(diaryKey(characterId, date), 'rewrite', () =>
    exclusive(() => writeEntry(deps(), characterId, date, abort.signal, { rewriteOf: entry }))
  )
  return outcome.status === 'written' ? 'done' : outcome.status === 'skipped' ? 'capped' : 'failed'
}

const writeOne = (characterId: string, day: string): Promise<WriteOutcome> =>
  withWriting(diaryKey(characterId, day), 'write', () =>
    exclusive(() => writeEntry(deps(), characterId, day, abort.signal))
  )

/**
 * 每日任务：一天结束后，为每个写日记的角色写下这一天（以及最近三天里错过的日子）。
 * 没有可用的模型服务时什么也不做——之后的任务会把最近三天里缺的补上。
 */
export const runDailyDiary = async (day: string, signal: AbortSignal): Promise<void> => {
  await initDiary()
  if (!get().ready || !canComplete()) {
    return
  }
  const diarists = diaristsOf(useCharacters.getState().characters).map((item) => item.id)
  if (diarists.length === 0) {
    return
  }
  const combined = AbortSignal.any([signal, abort.signal])
  await exclusive(() => runDiaryDay(deps(), { day, diarists, since: syncSince() }, combined))
}

// ---------- 第一天 ----------

/** 第一篇日记写不成时，隔一阵再试，一次运行里最多试这么多次（之后交给每天的任务） */
const FIRST_RETRIES = 3
const FIRST_RETRY_WAIT = 5 * 60_000
let firstTries = 0
let firstNotBefore = 0
let firstRunning = false

const checkFirstEntry = async () => {
  const now = Date.now()
  if (firstRunning || firstTries >= FIRST_RETRIES || now < firstNotBefore || !get().ready) {
    return
  }
  const chat = useChatStore.getState()
  const jingxi = useCharacters.getState().characters.find((item) => item.id === JINGXI_ID)
  const day = firstEntryDue({
    now,
    chats: chatList(),
    records: get().records,
    enabled: chat.ready && jingxi?.diary === true && canComplete(),
    busy: Object.keys(chat.streaming).length > 0,
    idleMs: desktop?.devDiary?.firstIdleMs,
  })
  if (day === undefined) {
    return
  }
  firstRunning = true
  firstTries += 1
  try {
    const outcome = await writeOne(JINGXI_ID, day)
    if (outcome.status === 'failed') {
      firstNotBefore = Date.now() + FIRST_RETRY_WAIT
    }
  } finally {
    firstRunning = false
  }
}

// ---------- 启动 ----------

let initTask: Promise<void> | undefined

/** 读入全部日记，并开始留意「第一天」。可以重复调用 */
export const initDiary = (): Promise<void> =>
  (initTask ??= (async () => {
    try {
      await Promise.all([initCharacters(), initChat(), initMemory()])
      const records = await loadDiary()
      set({ ready: true, records })
      syncSince()
      const idle = desktop?.devDiary?.firstIdleMs ?? FIRST_ENTRY_IDLE
      setInterval(() => void checkFirstEntry(), Math.max(1000, Math.min(30_000, idle / 2)))
    } catch (error) {
      initTask = undefined
      // eslint-disable-next-line no-console
      console.error('[diary] load failed', error)
    }
  })())

/** 关闭窗口前：写到一半的日记中止（下次启动重做），已经写好的等它落盘 */
export const flushDiary = async (): Promise<void> => {
  abort.abort()
  await saveQueue
}

registerDailyTask({ id: 'diary', order: DAILY_ORDER.diary, run: runDailyDiary })

// 角色被删除、且用户选择一并删除它的对话时：它的日记、等着用的话头也一起删掉。
// 只删角色、留下对话（对话归到鲸喜名下）时日记不动——文件还在数据目录里，只是页面上不再有它的入口。
onCharacterDeleted((character, options) => {
  if (!options.deleteChats) {
    return
  }
  set((state) => ({
    records: state.records.filter((record) => record.characterId !== character.id),
  }))
  dropHooks((hook) => hook.characterId === character.id)
  saveQueue = saveQueue
    .then(() => deleteDiaryOf(character.id))
    .catch((error: unknown) => {
      // eslint-disable-next-line no-console
      console.error('[diary] delete failed', error)
    })
})

// 日记开关变了：记下（或清掉）这个角色从哪一天开始写
onCharacterEdited((_character, changed) => {
  if (changed.includes('diary')) {
    syncSince()
  }
})

// 开发与测试：指定角色和日期写一篇、把某一天当作刚结束的一天跑一遍。发布版本里没有这个入口。
if (desktop?.devDiary?.tools) {
  Object.assign(window, {
    __jingxiDiary: {
      write: (characterId: string, day: string) => writeOne(characterId, day),
      // 调提示词时反复重写同一天：先把这一天清掉（不留删除记号），再写
      redo: async (characterId: string, day: string) => {
        set((state) => ({
          records: state.records.filter(
            (record) => !(record.characterId === characterId && record.date === day)
          ),
        }))
        await desktop?.diary.delete(characterId, day)
        return writeOne(characterId, day)
      },
      runDay: (day: string) => runDailyDiary(day, abort.signal),
      records: () => get().records,
      hooks: (characterId: string) => listHooks(characterId),
      setSince: (since: Record<string, string>) => writeLocal(SINCE_KEY, JSON.stringify(since)),
    },
  })
}
