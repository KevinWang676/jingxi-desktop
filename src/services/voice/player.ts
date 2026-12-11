import { create } from 'zustand'
import { BUILTIN_SECRET } from '../../../desktop/builtin.js'
import type { LinkedMessage, TranslationKey } from '../../i18n/index.js'
import { formatResetTime } from '../api/key.js'
import type { Character } from '../characters/types.js'
import { desktop } from '../desktop.js'
import { refreshKeyStatus, useKeyStatus } from '../keyStatus.js'
import { useProviders } from '../providers.js'
import { useSettings } from '../settings.js'
import { useVoiceOf, voiceAvailable, voiceOf } from './library.js'
import { createAudioSink } from './output.js'
import { SpeechQueue, type SpeechState } from './queue.js'
import type { ResolvedVoice } from './resolve.js'
import { createBackoff, isBusy, synthesize, voiceProblemOf, type VoiceProblem } from './synth.js'

export type { VoiceProblem }

/**
 * 朗读：全应用同一时间只读一条消息。开始读另一条时，正在读的那条停下。
 * 这里把队列（queue.ts）、合成（synth.ts）与播放（output.ts）接起来，并把状态放进一个小 store，
 * 每条消息的朗读按钮据此显示「准备中 / 排队中 / 播放中 / 已暂停 / 出错」。
 *
 * 一段话要等几秒到几十秒才合成出来：朗读从不挡住文字聊天，等待时按钮只是轻轻闪动；
 * 声音服务正忙、要排队时按钮旁边写明「排队中」，用户知道为什么慢。
 */

/** queued：声音服务正忙，正在等着重试（见 synth.ts） */
export type SpeechStatus = 'idle' | 'preparing' | 'queued' | 'playing' | 'paused' | 'error'

type PlayerState = {
  /** 正在读（或刚出错）的那条消息的标识；没有时为 null */
  key: string | null
  status: SpeechStatus
  /** 出错的原因，界面据此选文案；没有出错时为 null */
  problem: VoiceProblem | null
  /** 最近一次朗读从开始到出声用了多久（毫秒）；还没出声时为 null */
  firstSoundMs: number | null
}

export const useVoicePlayer = create<PlayerState>(() => ({
  key: null,
  status: 'idle',
  problem: null,
  firstSoundMs: null,
}))

const { getState: get, setState: set } = useVoicePlayer

/** 正在读：还在准备、排队、播放或暂停中 */
export const isSpeaking = (status: SpeechStatus) =>
  status === 'preparing' || status === 'queued' || status === 'playing' || status === 'paused'

/** 某条消息的朗读状态；不是正在读的那条时为 idle */
export const useSpeechStatus = (key: string): SpeechStatus =>
  useVoicePlayer((state) => (state.key === key ? state.status : 'idle'))

/** 某条消息刚才读不出来的原因；没有出错时为 null */
export const useSpeechProblem = (key: string): VoiceProblem | null =>
  useVoicePlayer((state) => (state.key === key && state.status === 'error' ? state.problem : null))

const PROBLEM_MESSAGES: Record<VoiceProblem, TranslationKey> = {
  quota: 'voiceQuotaExceeded',
  capacity: 'voiceDailyCapacity',
  key: 'voiceKeyRejected',
  missing: 'voiceMissing',
  clip: 'voiceClipFailed',
  unavailable: 'voiceUnavailable',
  failed: 'voiceRetry',
}

/**
 * 读不出来时告诉用户的话。额度与全站用量到顶时写明何时恢复、不建议重试；
 * 只有声音服务用不了这段录音或文字（voice_failed）时才建议换一段录音。
 */
export const problemMessage = (problem: VoiceProblem): LinkedMessage => {
  const key = PROBLEM_MESSAGES[problem]
  if (problem !== 'quota' && problem !== 'capacity') {
    return { key }
  }
  const time = formatResetTime(
    useKeyStatus.getState().info?.resetAt ?? null,
    Date.now(),
    useSettings.getState().locale === 'zh-CN'
  )
  return { key, params: { time } }
}

/**
 * 需要界面配合的事：提示一句话、请用户填密钥、去选一个声音、密钥被拒绝。
 * 朗读模块不直接依赖界面组件，由 VoiceHost 订阅后处理。
 */
export type VoiceNotice =
  | { type: 'toast'; message: LinkedMessage }
  | { type: 'need-key' }
  | { type: 'need-voice' }
  | { type: 'key-rejected' }

type NoticeListener = (notice: VoiceNotice) => void
const noticeListeners = new Set<NoticeListener>()

export const onVoiceNotice = (listener: NoticeListener) => {
  noticeListeners.add(listener)
  return () => {
    noticeListeners.delete(listener)
  }
}

const notify = (notice: VoiceNotice) => noticeListeners.forEach((listener) => listener(notice))

/** user：用户点了朗读；auto：收到回复时自动朗读（出错时只轻轻提示，不打断用户） */
type Source = 'user' | 'auto'

/** 试听（设置与档案面板里的「试听」按钮）的标识以 preview: 开头 */
const isPreview = (key: string) => key.startsWith('preview:')

let active: { key: string; queue: SpeechQueue<AudioBuffer> } | null = null
let errorTimer = 0
/** 自动朗读遇到额度用完或密钥问题后，这个时刻之前不再自动尝试，免得每条回复都提示一遍 */
let autoMutedUntil = 0

const AUTO_MUTE = 10 * 60 * 1000
/** 出错的标记（与按钮旁边的原因）留这么久就收起，按钮回到平常的样子 */
const ERROR_SHOWN = 10_000

/**
 * 合成失败时怎么告诉用户，返回失败的原因。消息、开场白与日记的朗读按钮旁边会写明原因
 * （见 SpeakButton），不用盖在对话上的轻提示；试听按钮在设置与档案面板里，原因用轻提示说。
 */
const report = (error: unknown, key: string, source: Source): VoiceProblem => {
  const problem = voiceProblemOf(error)
  if (problem === 'quota' || problem === 'capacity' || problem === 'key') {
    autoMutedUntil = Date.now() + AUTO_MUTE
    // 顺便刷新密钥状态：设置里的用量、恢复时间与密钥状态随之更新
    void refreshKeyStatus(true)
  }
  if (problem === 'missing') {
    notify({ type: 'need-voice' })
  } else if (problem === 'key' && source === 'user') {
    notify({ type: 'key-rejected' })
  } else if (isPreview(key)) {
    notify({ type: 'toast', message: problemMessage(problem) })
  }
  return problem
}

export type SpeechHandle = {
  /** 追加要读的小段 */
  append(chunks: string[]): void
  /** 不会再有新的小段 */
  end(): void
  /** 这次朗读是否还在进行（没有被别的朗读顶掉，也没有结束） */
  readonly alive: boolean
  /** 此刻没有在合成、也没有等着合成的段（见 prepare.ts 的 eager） */
  readonly hungry: boolean
}

/** 开始读 key 这条消息：正在读的先停下。返回的句柄用来陆续追加小段（流式输出时）。 */
export const startSpeech = (
  key: string,
  voice: Pick<ResolvedVoice, 'voiceId' | 'speed'>,
  source: Source = 'user'
): SpeechHandle => {
  stopSpeech()
  window.clearTimeout(errorTimer)
  const startedAt = performance.now()
  // 整次朗读共用一个退避：上一段刚被拒过，下一段接着往后退
  const backoff = createBackoff()
  let state: Extract<SpeechState, 'preparing' | 'playing' | 'paused'> = 'preparing'
  /** 声音服务正忙、正在等着重试 */
  let queued = false
  let problem: VoiceProblem = 'failed'
  const show = () => {
    if (active?.queue === queue) {
      set({ key, status: state === 'preparing' && queued ? 'queued' : state, problem: null })
    }
  }
  const request = (text: string) => ({ voiceId: voice.voiceId, text, speed: voice.speed })
  const queue = new SpeechQueue<AudioBuffer>({
    synthesize: async (text, signal) => {
      const bytes = await synthesize(desktop?.voice, request(text), signal, {
        backoff,
        onWait: (_ms, error) => {
          if (isBusy(error) && !queued) {
            queued = true
            show()
          }
        },
      })
      if (queued) {
        queued = false
        show()
      }
      return bytes
    },
    sink: createAudioSink(),
    discard: (text) => void desktop?.voice.evict(request(text)).catch(() => {}),
    onState: (next) => {
      if (active?.queue !== queue) {
        return
      }
      if (next === 'done' || next === 'stopped') {
        active = null
        set({ key: null, status: 'idle', problem: null })
      } else if (next === 'error') {
        active = null
        set({ key, status: 'error', problem })
        errorTimer = window.setTimeout(() => {
          if (get().key === key && get().status === 'error') {
            set({ key: null, status: 'idle', problem: null })
          }
        }, ERROR_SHOWN)
      } else {
        state = next
        show()
      }
    },
    onError: (error) => {
      problem = report(error, key, source)
    },
    onFirstAudio: () => set({ firstSoundMs: Math.round(performance.now() - startedAt) }),
  })
  active = { key, queue }
  set({ key, status: 'preparing', problem: null, firstSoundMs: null })
  return {
    append: (chunks) => queue.append(chunks),
    end: () => queue.end(),
    get alive() {
      return active?.queue === queue
    },
    get hungry() {
      return queue.waiting === 0 && queue.loading === 0
    },
  }
}

/** 停止朗读；返回刚才是否正在读 */
export const stopSpeech = (): boolean => {
  if (!active) {
    return false
  }
  active.queue.stop()
  return true
}

/** 停掉试听（标识以 preview: 开头的朗读）；正在读消息时不受影响 */
export const stopPreviews = () => {
  if (active && isPreview(active.key)) {
    stopSpeech()
  }
}

/** 正在读这条消息时停下 */
export const stopSpeechOf = (key: string) => {
  if (active?.key === key) {
    stopSpeech()
  }
}

/** 鲸喜密钥的状态里写明这把密钥不能用声音（GET /v1/key 的 services.voice 为 false） */
const voiceServiceOff = () => useKeyStatus.getState().info?.services.voice === false

/**
 * 这个角色此刻能不能朗读：在桌面应用里、密钥没有停用声音、有可用的声音。
 * 不能时不显示朗读按钮、也不自动朗读；声音从档案面板的「声音」页与设置里添加。
 */
export const useCanSpeak = (character: Pick<Character, 'voice'>): boolean => {
  const voice = useVoiceOf(character)
  const serviceOn = useKeyStatus((state) => state.info?.services.voice !== false)
  return voiceAvailable && serviceOn && voice !== null
}

/**
 * 有没有能用声音的鲸喜密钥。没有密钥时请界面弹出「声音需要鲸喜密钥」；密钥的状态写明不能用声音时
 * 轻轻说一句原因，不发请求（quiet 时都不提示）。
 */
export const readyKey = ({ quiet = false }: { quiet?: boolean } = {}): boolean => {
  if (!desktop) {
    return false
  }
  if (!useProviders.getState().secrets.includes(BUILTIN_SECRET)) {
    if (!quiet) {
      notify({ type: 'need-key' })
    }
    return false
  }
  if (voiceServiceOff()) {
    if (!quiet) {
      notify({ type: 'toast', message: { key: 'voiceServiceOff' } })
    }
    return false
  }
  return true
}

/**
 * 朗读前的检查：有没有鲸喜密钥、角色有没有可用的声音。缺什么就请界面引导用户补上（quiet 时不提示），
 * 都齐了返回要用的声音。
 */
export const readyVoice = (
  character: Pick<Character, 'voice'>,
  options: { quiet?: boolean } = {}
): ResolvedVoice | null => {
  if (!readyKey(options)) {
    return null
  }
  const voice = voiceOf(character)
  if (!voice && !options.quiet) {
    notify({ type: 'need-voice' })
  }
  return voice
}

/** 读一组已经准备好的小段（一条写完的回答、开场白、试听的一句话） */
export const speak = (
  key: string,
  chunks: string[],
  voice: Pick<ResolvedVoice, 'voiceId' | 'speed'>
) => {
  const handle = startSpeech(key, voice)
  handle.append(chunks)
  handle.end()
}

/**
 * 朗读按钮的一次点击：没在读这条时开始读（start）；准备中或排队中再点一次取消；播放中暂停；
 * 暂停时继续；出错后再点一次重试。
 */
export const toggleSpeech = (key: string, start: () => void) => {
  if (active?.key !== key) {
    start()
    return
  }
  const { queue } = active
  if (queue.state === 'playing') {
    queue.pause()
  } else if (queue.state === 'paused') {
    queue.resume()
  } else {
    queue.stop()
  }
}

/** 自动朗读此刻能不能用：刚遇到额度用完或密钥问题时先歇一会儿 */
export const autoSpeechAllowed = () => Date.now() >= autoMutedUntil
