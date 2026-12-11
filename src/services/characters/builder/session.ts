import { create } from 'zustand'
import { translate } from '../../../i18n/index.js'
import { canComplete } from '../../chat/complete.js'
import { openCharacter } from '../../chat/store.js'
import { setSearch, useSettings } from '../../settings.js'
import { storeAvatar } from '../avatars.js'
import { parseCardJson, parseCardPng } from '../cardFormats.js'
import { applyPatch, restoreField, type CharacterPatch } from '../core.js'
import { isPng } from '../png.js'
import { addCharacter } from '../store.js'
import {
  createCharacter,
  LIMITS,
  type Character,
  type CharacterMode,
  type FieldOrigin,
} from '../types.js'
import type { Candidate } from './candidates.js'
import { DRAFT_ID, type Assembled } from './card.js'
import { createLiveDeps, describeBuilderError, isSearchUsable } from './live.js'
import {
  BuilderError,
  draftOriginal,
  identify,
  research,
  synthesize,
  type Calls,
  type Progress,
} from './pipeline.js'
import { MAX_SEARCHES, type SearchHit } from './sources.js'

/**
 * 「新角色」页面的状态：从输入名字到确认档案的每一步，以及正在进行的请求。
 * 页面占据对话区（见 CharacterBuilder.tsx）；任何一步取消，都中止请求、丢掉草稿，不留痕迹。
 * 角色只在最后点「开始聊天」时才真正创建。
 */

export type BuilderView =
  | 'closed'
  /** 从作品中来：输入角色名 */
  | 'canon'
  /** 原创角色：名字与一两句描述 */
  | 'original'
  /** 正在查资料、写档案：显示进度与逐段出现的档案 */
  | 'working'
  /** 有好几个同名的角色：请用户选 */
  | 'choose'
  /** 是在世的真人：说明不能生成 */
  | 'declined'
  /** 没找到这样的角色 */
  | 'none'
  /** 联网搜索不可用，或没查到资料：可以凭模型自己的了解起草 */
  | 'nosearch'
  /** 档案写好了：确认、修改，然后开始聊天 */
  | 'review'
  | 'error'

/** 进度步骤，带起止时间：界面显示每一步用了多久 */
export type StepView = Progress & { startedAt: number; endedAt?: number }

export type ReviewDraft = {
  kind: 'canon' | 'original' | 'imported'
  /** 还没保存的档案（ID 为 DRAFT_ID）；确认页上的修改都落在它身上 */
  character: Character
  /** 生成时各字段的来历：字段「恢复原样」后回到这里记的标记 */
  baseOrigin: Record<string, FieldOrigin>
  /** 选好的头像图片（导入 PNG 角色卡时就是那张图）；null 用名字的第一个字 */
  avatar: Blob | null
  /** 导入的卡自带的指令：只在这一页给用户看一眼，不保存、不生效 */
  cardInstructions: string
  /** 这次生成用了多久、查了几次、读了几页；没有查资料时为 null */
  stats: { seconds: number; searches: number; reads: number } | null
  /** 因为在资料里找不到原话而丢掉的台词数 */
  droppedQuotes: number
}

type BuilderState = {
  view: BuilderView
  kind: ReviewDraft['kind']
  /** 「从作品中来」里输入的文字 */
  input: string
  /** 原创角色的名字与描述 */
  name: string
  description: string
  steps: StepView[]
  /** 这一轮等待开始的时间 */
  startedAt: number
  /** 正在生成的是谁（名字 · 作品），显示在进度上方 */
  subject: string
  /** 已经写完的部分：等待时档案一段段出现 */
  preview: Partial<Character> | null
  candidates: Candidate[]
  declined: Candidate | null
  /** 搜索为什么用不了：off 用户关掉了联网；unavailable 搜索失败或未配置；empty 没查到可用的资料 */
  searchIssue: 'off' | 'unavailable' | 'empty'
  draft: ReviewDraft | null
  error: string
  /** 正在保存（存头像、建角色） */
  saving: boolean
}

const INITIAL: BuilderState = {
  view: 'closed',
  kind: 'canon',
  input: '',
  name: '',
  description: '',
  steps: [],
  startedAt: 0,
  subject: '',
  preview: null,
  candidates: [],
  declined: null,
  searchIssue: 'unavailable',
  draft: null,
  error: '',
  saving: false,
}

export const useBuilder = create<BuilderState>(() => INITIAL)

const { getState: get, setState: set } = useBuilder

/** 正在进行的请求；取消或开始下一步时中止 */
let controller: AbortController | null = null
/** 出错后「重试」要重新执行的那一步 */
let retryTask: (() => void) | null = null
/** 「确认是哪一位」时搜到的结果与用掉的次数：查资料时接着用 */
let seed: SearchHit[] = []
let used: Calls = { searches: 0, reads: 0 }
/** 之前几轮等待累计的时间（确认是哪一位 → 选人 → 查资料，中间停在选人页的时间不算） */
let workedMs = 0
/** 等用户决定的候选：搜索不可用时停在这里，可以重试，也可以凭模型的了解起草 */
let pending: Candidate | null = null

const reset = () => {
  controller?.abort()
  controller = null
  retryTask = null
  seed = []
  used = { searches: 0, reads: 0 }
  workedMs = 0
  pending = null
}

/** 打开「新角色」页面：从作品中来，或原创角色 */
export const openBuilder = (kind: 'canon' | 'original') => {
  reset()
  set({ ...INITIAL, view: kind, kind })
}

/** 取消：中止请求、丢掉草稿，回到对话 */
export const closeBuilder = () => {
  reset()
  set(INITIAL)
}

const onProgress = (step: Progress) => {
  const now = Date.now()
  set((state) => {
    const known = state.steps.find((item) => item.id === step.id)
    return {
      steps: known
        ? state.steps.map((item) =>
            item === known
              ? { ...item, ...step, ...(step.state === 'active' ? {} : { endedAt: now }) }
              : item
          )
        : [...state.steps, { ...step, startedAt: now }],
    }
  })
}

/**
 * 执行一步需要等待的任务：显示进度；被取消时什么都不做；出错时停在错误页，可以重试这一步。
 * fresh 为 false 时接着上一轮的进度往下列（选完候选之后继续）。
 */
const run = (task: (signal: AbortSignal) => Promise<void>, fresh = true) => {
  controller?.abort()
  const current = new AbortController()
  controller = current
  retryTask = () => run(task, fresh)
  if (!canComplete()) {
    set({ view: 'error', error: translate('builderErrorNoModel') })
    return
  }
  set((state) => ({
    view: 'working',
    error: '',
    preview: null,
    startedAt: Date.now(),
    steps: fresh ? [] : state.steps.filter((step) => step.state === 'done'),
  }))
  void task(current.signal)
    .catch((error: unknown) => {
      if (!current.signal.aborted) {
        set({ view: 'error', error: describeBuilderError(error) })
      }
    })
    .finally(() => {
      if (controller === current) {
        workedMs += Date.now() - get().startedAt
      }
    })
}

export const retryBuilder = () => retryTask?.()

const subjectOf = (candidate: Candidate) =>
  [candidate.name, candidate.work].filter(Boolean).join(' · ')

const toReview = (
  assembled: Assembled,
  kind: ReviewDraft['kind'],
  stats: ReviewDraft['stats'] = null
) => {
  // 故事模式的开场白和平常的开场白都留在档案上：之后在档案里切换模式，开场随之换成对应的那一段
  const storyGreeting = assembled.storyGreeting.slice(0, LIMITS.greeting)
  const character: Character = storyGreeting
    ? {
        ...assembled.character,
        storyGreeting,
        origin: { ...assembled.character.origin, storyGreeting: 'ai' },
      }
    : assembled.character
  set({
    view: 'review',
    kind,
    draft: {
      kind,
      character,
      baseOrigin: { ...character.origin },
      avatar: null,
      cardInstructions: '',
      stats,
      droppedQuotes: assembled.droppedQuotes,
    },
  })
}

/** 这一轮结束时的统计：用时把之前几轮的也算上 */
const statsOf = (calls: Calls): NonNullable<ReviewDraft['stats']> => ({
  seconds: Math.max(1, Math.round((workedMs + Date.now() - get().startedAt) / 1000)),
  searches: used.searches + calls.searches,
  reads: used.reads + calls.reads,
})

/** 查资料并写档案；搜索不可用或没查到资料时停下来问用户 */
const build = async (candidate: Candidate, signal: AbortSignal) => {
  pending = candidate
  set({ subject: subjectOf(candidate) })
  if (!isSearchUsable()) {
    set({ view: 'nosearch', searchIssue: useSettings.getState().search ? 'unavailable' : 'off' })
    return
  }
  const deps = createLiveDeps()
  let found
  try {
    found = await research(candidate, deps, signal, onProgress, {
      seed,
      searchBudget: MAX_SEARCHES - used.searches,
    })
  } catch (error) {
    if (!signal.aborted && error instanceof BuilderError && error.code !== 'bad_output') {
      set({
        view: 'nosearch',
        searchIssue: error.code === 'no_material' ? 'empty' : 'unavailable',
      })
      return
    }
    throw error
  }
  const assembled = await synthesize(candidate, found.material, deps, signal, {
    onProgress,
    onPartial: (preview) => set({ preview }),
  })
  toReview(assembled, 'canon', statsOf(found.calls))
}

/** 从作品中来：提交输入的名字。一个明确的结果直接往下走；好几个就停下来让用户选 */
export const submitName = (text: string) => {
  const input = text.replace(/\s+/g, ' ').trim()
  if (!input) {
    return
  }
  reset()
  set({ ...INITIAL, kind: 'canon', input })
  run(async (signal) => {
    const result = await identify(input, createLiveDeps(), signal, onProgress)
    seed = result.hits
    used = result.searched ? result.calls : { searches: 0, reads: 0 }
    const { outcome } = result
    if (outcome.type === 'none') {
      set({ view: 'none' })
    } else if (outcome.type === 'declined') {
      set({ view: 'declined', declined: outcome.candidate })
    } else if (outcome.type === 'choose') {
      set({ view: 'choose', candidates: outcome.candidates })
    } else {
      await build(outcome.candidate, signal)
    }
  })
}

/** 在几个同名的角色里选定一个 */
export const chooseCandidate = (candidate: Candidate) =>
  run((signal) => build(candidate, signal), false)

/** 搜索不可用时：再试一次查资料。用户关掉了联网的，先替 TA 打开 */
export const retrySearch = () => {
  const candidate = pending
  if (!candidate) {
    return
  }
  if (!useSettings.getState().search) {
    setSearch(true)
  }
  run((signal) => build(candidate, signal), false)
}

/** 搜索不可用时：凭模型自己的了解起草，档案标上「未经资料核实」 */
export const draftWithoutSearch = () => {
  const candidate = pending
  if (!candidate) {
    return
  }
  run(async (signal) => {
    const assembled = await synthesize(candidate, [], createLiveDeps(), signal, {
      onProgress,
      onPartial: (preview) => set({ preview }),
    })
    toReview(assembled, 'canon')
  }, false)
}

/**
 * 改走「原创角色」。没找到角色时把输入的文字带过去当名字；
 * 因为是在世的真人而婉拒时不带：不为真人生成角色，换一条路也一样。
 */
export const switchToOriginal = () => {
  const keep = get().view === 'none' ? get().input : ''
  reset()
  set({ ...INITIAL, view: 'original', kind: 'original', name: keep.slice(0, 40) })
}

/** 回到输入名字的那一页，输入的文字留着 */
export const backToInput = () => {
  const { kind, input, name, description } = get()
  reset()
  set({
    ...INITIAL,
    view: kind === 'original' ? 'original' : 'canon',
    kind,
    input,
    name,
    description,
  })
}

/** 原创角色：有描述就请模型起草，没有就从一张空白的档案开始 */
export const submitOriginal = (rawName: string, rawDescription: string) => {
  const name = rawName.replace(/\s+/g, ' ').trim()
  const description = rawDescription.trim()
  if (!name) {
    return
  }
  reset()
  set({ ...INITIAL, kind: 'original', name, description, subject: name })
  if (!description) {
    const character = createCharacter({
      id: DRAFT_ID,
      name,
      source: { type: 'original', title: '', medium: '' },
    })
    toReview({ character, storyGreeting: '', droppedQuotes: 0 }, 'original')
    return
  }
  run(async (signal) => {
    toReview(
      await draftOriginal(name, description, createLiveDeps(), signal, onProgress),
      'original'
    )
  })
}

/** JSON 角色文件只有几千字；PNG 角色卡带着一张图 */
const MAX_JSON_BYTES = 2 * 1024 * 1024
const MAX_PNG_BYTES = 20 * 1024 * 1024

/**
 * 导入角色文件：本应用的角色文件、Character Card V2 / V3 的 JSON，或 PNG 角色卡（图片本身成为头像）。
 * 读出来之后同样先到确认页，点「开始聊天」才保存。认不出来时返回 false。
 */
export const importCardFile = async (file: File): Promise<boolean> => {
  if (file.size > MAX_PNG_BYTES) {
    return false
  }
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  } catch {
    return false
  }
  const image = isPng(bytes)
  if (!image && bytes.length > MAX_JSON_BYTES) {
    return false
  }
  const card = image
    ? parseCardPng(bytes, DRAFT_ID)
    : parseCardJson(new TextDecoder().decode(bytes), DRAFT_ID)
  if (!card) {
    return false
  }
  reset()
  const { character } = card
  set({
    ...INITIAL,
    view: 'review',
    kind: 'imported',
    subject: character.name,
    draft: {
      kind: 'imported',
      character,
      baseOrigin: { ...character.origin },
      avatar: image ? file : null,
      cardInstructions: card.instructions,
      stats: null,
      droppedQuotes: 0,
    },
  })
  return true
}

// ---------- 确认页 ----------

const updateDraft = (update: (draft: ReviewDraft) => ReviewDraft) =>
  set((state) => (state.draft ? { draft: update(state.draft) } : {}))

/** 确认页上的就地修改：与档案面板相同的规则（记来历、留旧值，可以恢复原样） */
export const patchDraft = (patch: CharacterPatch) =>
  updateDraft((draft) => ({
    ...draft,
    character: applyPatch(draft.character, patch, 'user').character,
  }))

export const restoreDraftField = (field: string) =>
  updateDraft((draft) => {
    const character = restoreField(draft.character, field)
    const mark = draft.baseOrigin[field]
    return {
      ...draft,
      character: mark
        ? { ...character, origin: { ...character.origin, [field]: mark } }
        : character,
    }
  })

/**
 * 选择关系模式。这是用户的选择，不算对档案内容的修改；
 * 两种模式的开场白都在档案上，确认页显示的是这种模式的那一段（见 core.ts 的 greetingOf）。
 */
export const setDraftMode = (mode: CharacterMode) =>
  updateDraft((draft) => ({ ...draft, character: { ...draft.character, mode } }))

export const setDraftAvatar = (avatar: Blob | null) =>
  updateDraft((draft) => ({ ...draft, avatar }))

/** 导入的卡自带的指令只给用户看一次：关掉之后不再出现 */
export const dismissCardInstructions = () =>
  updateDraft((draft) => ({ ...draft, cardInstructions: '' }))

/**
 * 「开始聊天」：保存头像与档案，选中这个新角色，回到对话区——新对话页上已经是 TA 的开场白。
 * 头像存不了时照常创建（用名字的第一个字）；档案建不了时留在确认页。返回新角色的 ID。
 */
export const finishDraft = async (): Promise<string | null> => {
  const { draft, saving } = get()
  if (!draft || saving) {
    return null
  }
  set({ saving: true })
  try {
    const avatar = draft.avatar ? await storeAvatar(draft.avatar) : null
    const now = Date.now()
    // 草稿的临时 ID 在这里换成新的 UUID（addCharacter 负责）
    const created = addCharacter({ ...draft.character, avatar, createdAt: now, updatedAt: now })
    if (!created) {
      set({ saving: false })
      return null
    }
    reset()
    set(INITIAL)
    openCharacter(created.id)
    return created.id
  } catch {
    set({ saving: false })
    return null
  }
}
