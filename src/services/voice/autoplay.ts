import { getCharacter } from '../characters/store.js'
import { characterIdOf, useChatStore } from '../chat/store.js'
import type { AssistantMessage } from '../chat/types.js'
import {
  autoSpeechAllowed,
  readyVoice,
  startSpeech,
  stopSpeech,
  stopSpeechOf,
  type SpeechHandle,
} from './player.js'
import { nextSpeechChunks, SPEECH_START, type SpeechProgress } from './prepare.js'
import type { ResolvedVoice } from './resolve.js'

/**
 * 自动朗读：角色打开了「收到回复时自动朗读」时，回答一边流式输出一边读——
 * 每写完一句就交给声音服务（prepare.ts 的 nextSpeechChunks），按顺序播放。
 *
 * 做法是旁听对话的状态，不改动对话模块：只跟当前打开的那段对话里正在生成的回答。
 * 用户按 Esc 或点按钮停下后，这条回答不再自动接着读；切到别的对话时停止朗读。
 * 回答中途出错（包括被内容审核拦下）或被安全拒绝时，已经排好的句子也不再读：立刻停下。
 */

type Tracking = {
  sessionId: string
  messageId: string
  characterId: string
  voice: ResolvedVoice
  /**
   * 回答正文从第几个内容块开始。模型先说一句「我查一下」再去搜索时，这句话之后会出现工具块，
   * 真正的回答从头另起：起点变了就重新开始，不把查资料前的话当作回答读。
   */
  segment: number
  progress: SpeechProgress
  handle: SpeechHandle | null
  /** 被停止或出错：这条回答不再自动读 */
  dead: boolean
}

let tracking: Tracking | null = null
let lastActiveId: string | null = null
let lastAdvance = 0

/** 流式输出时两次取句之间的最短间隔：每一帧都重新解析正文没有必要 */
const ADVANCE_INTERVAL = 120

const isLive = (message: AssistantMessage) =>
  message.status === 'pending' || message.status === 'streaming'

/** 回答的正文（最后一个思考或工具块之后的文字）与它的起点；服务端的模板提示不读 */
const answerOf = (reply: AssistantMessage) => {
  const segment = reply.blocks.findLastIndex((block) => block.type !== 'text') + 1
  const text = reply.blocks
    .slice(segment)
    .map((block) => (block.type === 'text' && !block.isTemplate ? block.text : ''))
    .join('')
  return { segment, text }
}

const advance = (reply: AssistantMessage, done: boolean) => {
  const current = tracking
  if (!current || current.dead) {
    return
  }
  const character = getCharacter(current.characterId)
  if (current.handle && !current.handle.alive) {
    current.dead = true
    return
  }
  // 中途关掉了自动朗读：停下
  if (!character.voice.autoplay) {
    current.dead = true
    if (current.handle?.alive) {
      stopSpeech()
    }
    return
  }
  const { segment, text } = answerOf(reply)
  if (segment !== current.segment) {
    if (current.handle?.alive) {
      stopSpeech()
    }
    current.handle = null
    current.segment = segment
    current.progress = SPEECH_START
  }
  // 被安全拒绝或出错的回答（如内容审核拦下了它）：已经写出、已经排好的部分都不读，正在读的停下
  if (reply.stopReason === 'refusal' || reply.status === 'error') {
    current.dead = true
    stopSpeechOf(reply.id)
    return
  }
  const { chunks, progress } = nextSpeechChunks(text, current.progress, {
    readNarration: character.voice.readNarration,
    final: done,
    eager: current.handle?.hungry ?? true,
  })
  current.progress = progress
  if (chunks.length > 0) {
    // 与这条消息的朗读按钮用同一个标识：回答写完后，按钮上能看到它正在读、可以暂停
    current.handle ??= startSpeech(reply.id, current.voice, 'auto')
    current.handle.append(chunks)
  }
  if (done) {
    current.handle?.end()
  }
}

const onChatChange = (state: ReturnType<typeof useChatStore.getState>) => {
  const { activeId } = state
  if (activeId !== lastActiveId) {
    // 换了对话（或回到新对话页）：别的对话的声音不再继续
    lastActiveId = activeId
    tracking = null
    stopSpeech()
  }
  const session =
    activeId !== null && Object.hasOwn(state.sessionCache, activeId)
      ? state.sessionCache[activeId]
      : undefined
  if (!session) {
    return
  }
  if (tracking) {
    const { messageId } = tracking
    const reply = session.messages.find((message) => message.id === messageId)
    if (!reply || reply.role !== 'assistant') {
      tracking = null
      return
    }
    const done = !isLive(reply)
    const now = Date.now()
    if (done || now - lastAdvance >= ADVANCE_INTERVAL) {
      lastAdvance = now
      advance(reply, done)
    }
    if (done) {
      tracking = null
    }
    return
  }
  if (!Object.hasOwn(state.streaming, session.id)) {
    return
  }
  const reply = session.messages.findLast(
    (message): message is AssistantMessage => message.role === 'assistant' && isLive(message)
  )
  if (!reply) {
    return
  }
  const character = getCharacter(characterIdOf(session))
  if (!character.voice.autoplay || !autoSpeechAllowed()) {
    return
  }
  // 没有密钥或没有声音时不出声也不提示：打开自动朗读的那一刻已经引导过（见 AutoplayToggle）
  const voice = readyVoice(character, { quiet: true })
  if (!voice) {
    return
  }
  tracking = {
    sessionId: session.id,
    messageId: reply.id,
    characterId: character.id,
    voice,
    segment: -1,
    progress: SPEECH_START,
    handle: null,
    dead: false,
  }
  // 新的回答开始了：上一条还在读的话停下
  stopSpeech()
  lastAdvance = Date.now()
  advance(reply, false)
}

/** 开始旁听对话状态；返回取消的函数 */
export const bindAutoplay = () => {
  lastActiveId = useChatStore.getState().activeId
  return useChatStore.subscribe(onChatChange)
}
