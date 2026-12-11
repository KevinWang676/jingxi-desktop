import { create } from 'zustand'
import { readLocal, writeLocal } from '../localStore.js'
import { clampSpeed } from './resolve.js'

/**
 * 声音的默认设置（设置 › 通用 › 声音），存 localStorage：默认声音、默认语速、新角色是否自动朗读。
 * 单独成一个模块、不依赖角色与声音库：角色模块新建角色时要读「自动朗读」的默认值。
 */
type VoiceDefaults = {
  /** 没有自己声音的角色用它；null 表示没有选（有附带的声音时用第一个附带的） */
  defaultId: string | null
  defaultSpeed: number
  /** 「收到回复时自动朗读」：新建的角色默认是否打开，之后每个角色可以在标题栏单独开关 */
  autoplayDefault: boolean
}

const KEYS = {
  defaultId: 'jingxi:voice-default',
  defaultSpeed: 'jingxi:voice-speed',
  autoplayDefault: 'jingxi:voice-autoplay',
} as const

export const useVoiceDefaults = create<VoiceDefaults>(() => ({
  defaultId: readLocal(KEYS.defaultId) || null,
  defaultSpeed: clampSpeed(Number(readLocal(KEYS.defaultSpeed) ?? 1)),
  autoplayDefault: readLocal(KEYS.autoplayDefault) === 'true',
}))

export const setDefaultVoice = (defaultId: string | null) => {
  writeLocal(KEYS.defaultId, defaultId)
  useVoiceDefaults.setState({ defaultId })
}

export const setDefaultSpeed = (value: number) => {
  const defaultSpeed = clampSpeed(value)
  writeLocal(KEYS.defaultSpeed, String(defaultSpeed))
  useVoiceDefaults.setState({ defaultSpeed })
}

export const setAutoplayDefault = (autoplayDefault: boolean) => {
  writeLocal(KEYS.autoplayDefault, String(autoplayDefault))
  useVoiceDefaults.setState({ autoplayDefault })
}

/** 新角色的「自动朗读」默认值（见 characters/store.ts 的 addCharacter） */
export const getAutoplayDefault = () => useVoiceDefaults.getState().autoplayDefault
