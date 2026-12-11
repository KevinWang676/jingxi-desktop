import type { VoiceMeta } from '../../../desktop/bridge.js'
import type { Character } from '../characters/types.js'

/**
 * 一个角色此刻用哪个声音、什么语速。只做纯计算。
 * - 角色自己选了声音（且它还在声音库里）：用它，语速取角色自己的。
 * - 否则用默认声音与默认语速；没有设置默认声音时，用随应用附带的第一个声音（如果有）。
 * - 都没有：返回 null，界面引导用户去选一个声音。
 */

/** 界面上语速滑块的范围；接口本身接受 0.5–2.0 */
export const SPEED_MIN = 0.8
export const SPEED_MAX = 1.2
export const SPEED_STEP = 0.05

export const clampSpeed = (value: number) =>
  Math.round(Math.min(SPEED_MAX, Math.max(SPEED_MIN, Number.isFinite(value) ? value : 1)) * 100) /
  100

export type ResolvedVoice = {
  voiceId: string
  speed: number
  /** 是角色自己的声音，还是沿用的默认声音 */
  own: boolean
}

/** 默认声音：设置里选的那个；没选或已被删除时，用附带的第一个声音 */
export const defaultVoiceOf = (voices: VoiceMeta[], defaultId: string | null): VoiceMeta | null =>
  voices.find((voice) => voice.id === defaultId) ?? voices.find((voice) => voice.builtin) ?? null

export const resolveVoice = (
  voice: Character['voice'],
  library: { voices: VoiceMeta[]; defaultId: string | null; defaultSpeed: number }
): ResolvedVoice | null => {
  const own = library.voices.find((item) => item.id === voice.clipId)
  if (own) {
    return { voiceId: own.id, speed: clampSpeed(voice.speed), own: true }
  }
  const fallback = defaultVoiceOf(library.voices, library.defaultId)
  return fallback
    ? { voiceId: fallback.id, speed: clampSpeed(library.defaultSpeed), own: false }
    : null
}

/**
 * 试听时说的话：角色档案里的一句原作台词；没有就用开场白；再没有用一句通用的话。
 * seed 用来在几句台词里换着选（传入一个会变的数，如点击次数）。
 */
export const previewLineOf = (
  character: Pick<Character, 'quotes' | 'greeting'> | null,
  fallback: string,
  seed = 0
): string => {
  const quotes = character?.quotes.map((quote) => quote.text.trim()).filter(Boolean) ?? []
  if (quotes.length > 0) {
    return quotes[Math.abs(Math.floor(seed)) % quotes.length]
  }
  return character?.greeting.trim() || fallback
}
