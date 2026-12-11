import { create } from 'zustand'
import type { VoiceMeta } from '../../../desktop/bridge.js'
import { createId } from '../../utils/id.js'
import { updateCharacter, useCharacters } from '../characters/store.js'
import type { Character } from '../characters/types.js'
import { desktop } from '../desktop.js'
import { setDefaultVoice, useVoiceDefaults } from './defaults.js'
import { defaultVoiceOf, resolveVoice, type ResolvedVoice } from './resolve.js'

export type { VoiceMeta }

/**
 * 声音库：每个声音是一段参考录音，加上它的名称、录音里说的话与语速，保存在主进程的数据目录里
 * （见 desktop/voice.ts），启动时读入列表。声音可以给多个角色用。
 * 在浏览器里运行（开发调试）时没有主进程，声音库是空的，朗读不可用。
 */
type VoiceLibraryState = {
  ready: boolean
  voices: VoiceMeta[]
}

/** 朗读只在桌面应用里可用：合成请求由主进程发出 */
export const voiceAvailable = desktop !== undefined

export const useVoices = create<VoiceLibraryState>(() => ({ ready: false, voices: [] }))

const { getState: get, setState: set } = useVoices

let initTask: Promise<void> | undefined

export const initVoices = (): Promise<void> =>
  (initTask ??= (desktop ? desktop.voice.list() : Promise.resolve([]))
    .then((voices) => set({ ready: true, voices }))
    .catch((error: unknown) => {
      initTask = undefined
      set({ ready: true })
      // eslint-disable-next-line no-console
      console.error('[voice] load failed', error)
    }))

const upsert = (voice: VoiceMeta) =>
  set((state) => ({
    voices: state.voices.some((item) => item.id === voice.id)
      ? state.voices.map((item) => (item.id === voice.id ? voice : item))
      : [...state.voices, voice],
  }))

/** 把整理好的录音存成一个新的声音；返回保存后的条目 */
export const addVoice = async (
  draft: { name: string; transcript: string; speed?: number },
  wav: Uint8Array
): Promise<VoiceMeta> => {
  if (!desktop) {
    throw new Error('The desktop app is required')
  }
  const voice = await desktop.voice.save(
    {
      id: createId().toLowerCase(),
      name: draft.name,
      transcript: draft.transcript,
      speed: draft.speed ?? 1,
    },
    wav
  )
  upsert(voice)
  return voice
}

/** 改名、改录音里说的话或语速；附带的声音不能改 */
export const updateVoice = async (
  id: string,
  patch: Partial<Pick<VoiceMeta, 'name' | 'transcript' | 'speed'>>
): Promise<void> => {
  const current = get().voices.find((voice) => voice.id === id)
  if (!desktop || !current || current.builtin) {
    return
  }
  const next = { ...current, ...patch }
  if (!next.name.trim()) {
    return
  }
  upsert(await desktop.voice.save(next))
}

/**
 * 删除一个声音。正在用它的角色回到默认声音；它是默认声音时，默认声音清空。
 * 附带的声音不能删除。
 */
export const removeVoice = async (id: string): Promise<void> => {
  const current = get().voices.find((voice) => voice.id === id)
  if (!desktop || !current || current.builtin) {
    return
  }
  await desktop.voice.delete(id)
  set((state) => ({ voices: state.voices.filter((voice) => voice.id !== id) }))
  if (useVoiceDefaults.getState().defaultId === id) {
    setDefaultVoice(null)
  }
  for (const character of useCharacters.getState().characters) {
    if (character.voice.clipId === id) {
      updateCharacter(character.id, { voice: { ...character.voice, clipId: null } }, 'user')
    }
  }
}

/** 这个角色此刻用哪个声音与语速；没有任何可用的声音时为 null */
export const voiceOf = (character: Pick<Character, 'voice'>): ResolvedVoice | null =>
  resolveVoice(character.voice, { voices: get().voices, ...useVoiceDefaults.getState() })

/** 组件里订阅某个角色此刻用的声音 */
export const useVoiceOf = (character: Pick<Character, 'voice'>): ResolvedVoice | null => {
  const voices = useVoices((state) => state.voices)
  const defaultId = useVoiceDefaults((state) => state.defaultId)
  const defaultSpeed = useVoiceDefaults((state) => state.defaultSpeed)
  return resolveVoice(character.voice, { voices, defaultId, defaultSpeed })
}

/** 此刻生效的默认声音 */
export const useDefaultVoice = (): VoiceMeta | null => {
  const voices = useVoices((state) => state.voices)
  const defaultId = useVoiceDefaults((state) => state.defaultId)
  return defaultVoiceOf(voices, defaultId)
}
