import { create } from 'zustand'
import { readLocal as read, writeLocal as write } from './localStore.js'
import { normalizeLocation, type UserLocation } from './location.js'

export type Locale = 'zh-CN' | 'en-US'

/** 主题偏好；默认跟随系统 */
export type ThemePreference = 'light' | 'dark' | 'system'

/** 文字大小：小 / 标准 / 大。对话正文与界面文字一起换一档（见 theme.css 的 data-text-size） */
export type TextSize = 'small' | 'standard' | 'large'

export const TEXT_SIZES: readonly TextSize[] = ['small', 'standard', 'large']

/** 保存的值不认识（没存过、被改坏、来自以后的版本）时按标准大小处理 */
export const normalizeTextSize = (saved: unknown): TextSize =>
  saved === 'small' || saved === 'large' ? saved : 'standard'

/**
 * 本机设置，存 localStorage：语言、主题、文字大小、聊天背景、位置、对用户的称呼、记忆开关、深度思考与智能搜索开关、侧边栏收起状态。
 * 密钥由主进程用系统钥匙串加密保存，不进入 localStorage。角色的名字与设定在角色档案里（见 characters/）。
 */
type Settings = {
  locale: Locale
  themePreference: ThemePreference
  textSize: TextSize
  /** 默认聊天背景在背景图库中的 ID；null 为不使用背景 */
  background: string | null
  /** 背景遮罩强度（0–90）：按当前主题的底色压暗或提亮背景，保证文字可读 */
  backgroundDim: number
  /** 背景模糊半径（0–30px） */
  backgroundBlur: number
  /** 每张背景图的取景：用户拖动、缩放后确定的显示区域 */
  backgroundFrames: Record<string, BackgroundFrame>
  /** 怎么称呼用户：所有「TA 来到我的世界」的角色都用这个称呼；留空即不设定 */
  userName: string
  /** 记忆总开关：对话时参考记忆 */
  memoryEnabled: boolean
  /** 每次回答后自动记下值得记住的内容 */
  memoryAuto: boolean
  /** 角色之间共享「关于你」：关闭后，鲸喜以外的角色都只读写自己名下的记忆 */
  memoryShare: boolean
  location: UserLocation | null
  thinking: boolean
  search: boolean
  siderCollapsed: boolean
}

/**
 * 背景取景：x、y 为图片超出窗口的部分向左、向上移出的比例（0–1，0.5 居中），
 * zoom 为在铺满窗口的基础上再放大的倍数。与窗口比例无关，窗口变化时主体仍留在画面里。
 */
export type BackgroundFrame = { x: number; y: number; zoom: number }

export const DEFAULT_FRAME: BackgroundFrame = { x: 0.5, y: 0.3, zoom: 1 }
export const BACKGROUND_ZOOM_MAX = 4
export const USER_NAME_MAX = 24

const KEYS = {
  locale: 'jingxi:locale',
  location: 'jingxi:location',
  themePreference: 'jingxi:theme-preference',
  textSize: 'jingxi:text-size',
  background: 'jingxi:background',
  backgroundDim: 'jingxi:background-dim',
  backgroundBlur: 'jingxi:background-blur',
  backgroundFrames: 'jingxi:background-frames',
  userName: 'jingxi:user-name',
  memoryEnabled: 'jingxi:memory-enabled',
  memoryAuto: 'jingxi:memory-auto',
  memoryShare: 'jingxi:memory-share',
  thinking: 'jingxi:thinking',
  search: 'jingxi:search',
  siderCollapsed: 'jingxi:sider-collapsed',
} as const

/** 旧版的全局角色设定（AI 的名字、性格与说话方式）：已并入鲸喜的角色档案，这里只留迁移用的键名 */
const LEGACY_PERSONA_KEYS = {
  assistantName: 'jingxi:assistant-name',
  persona: 'jingxi:persona',
} as const

/** 读取尚未迁移的旧版角色设定；都为空表示没有需要迁移的内容 */
export const readLegacyPersona = () => ({
  assistantName: (read(LEGACY_PERSONA_KEYS.assistantName) ?? '').trim(),
  persona: (read(LEGACY_PERSONA_KEYS.persona) ?? '').trim(),
})

/** 旧设定写进鲸喜的档案并保存成功后调用 */
export const clearLegacyPersona = () => {
  write(LEGACY_PERSONA_KEYS.assistantName, null)
  write(LEGACY_PERSONA_KEYS.persona, null)
}

/** 位置选择模式跟随浏览器语言，与应用内选择的界面语言无关。 */
export const isChineseBrowser = (): boolean =>
  (typeof navigator === 'undefined' ? 'zh' : navigator.language).toLowerCase().startsWith('zh')

const initialLocale = (): Locale => {
  const saved = read(KEYS.locale)
  if (saved === 'zh-CN' || saved === 'en-US') {
    return saved
  }
  return isChineseBrowser() ? 'zh-CN' : 'en-US'
}

const initialLocation = (): UserLocation | null => {
  try {
    const location = normalizeLocation(JSON.parse(read(KEYS.location) ?? 'null'))
    if (!location) {
      return null
    }
    return isChineseBrowser()
      ? location.region === 'CN' && location.province
        ? location
        : null
      : { region: location.region }
  } catch {
    return null
  }
}

/** 未保存过时跟随系统 */
const initialThemePreference = (): ThemePreference => {
  const saved = read(KEYS.themePreference)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

export const BACKGROUND_DIM_MAX = 90
export const BACKGROUND_BLUR_MAX = 30

const readNumber = (key: string, fallback: number, max: number) => {
  const saved = read(key)
  const value = saved === null ? NaN : Number(saved)
  return Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : fallback
}

const clamp = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback

const normalizeFrame = (value: unknown): BackgroundFrame => {
  const frame = (value ?? {}) as Partial<BackgroundFrame>
  return {
    x: clamp(frame.x, 0, 1, DEFAULT_FRAME.x),
    y: clamp(frame.y, 0, 1, DEFAULT_FRAME.y),
    zoom: clamp(frame.zoom, 1, BACKGROUND_ZOOM_MAX, 1),
  }
}

const initialFrames = (): Record<string, BackgroundFrame> => {
  try {
    const saved: unknown = JSON.parse(read(KEYS.backgroundFrames) ?? '{}')
    return saved !== null && typeof saved === 'object' && !Array.isArray(saved)
      ? Object.fromEntries(Object.entries(saved).map(([id, frame]) => [id, normalizeFrame(frame)]))
      : {}
  } catch {
    return {}
  }
}

export const useSettings = create<Settings>(() => ({
  locale: initialLocale(),
  location: initialLocation(),
  themePreference: initialThemePreference(),
  textSize: normalizeTextSize(read(KEYS.textSize)),
  background: read(KEYS.background) || null,
  backgroundDim: readNumber(KEYS.backgroundDim, 30, BACKGROUND_DIM_MAX),
  backgroundBlur: readNumber(KEYS.backgroundBlur, 0, BACKGROUND_BLUR_MAX),
  backgroundFrames: initialFrames(),
  userName: (read(KEYS.userName) ?? '').slice(0, USER_NAME_MAX),
  memoryEnabled: read(KEYS.memoryEnabled) !== 'false',
  memoryAuto: read(KEYS.memoryAuto) !== 'false',
  memoryShare: read(KEYS.memoryShare) !== 'false',
  thinking: read(KEYS.thinking) === 'true',
  // 智能搜索默认打开：问到实时信息时自然会去查，闲聊时模型自己判断不需要搜索。
  search: read(KEYS.search) !== 'false',
  siderCollapsed: read(KEYS.siderCollapsed) === 'true',
}))

export const setLocale = (locale: Locale) => {
  write(KEYS.locale, locale)
  useSettings.setState({ locale })
}

export const setLocation = (value: UserLocation | null) => {
  const location = normalizeLocation(value)
  write(KEYS.location, location ? JSON.stringify(location) : null)
  useSettings.setState({ location })
}

export const setThemePreference = (themePreference: ThemePreference) => {
  write(KEYS.themePreference, themePreference)
  useSettings.setState({ themePreference })
}

export const setTextSize = (value: TextSize) => {
  const textSize = normalizeTextSize(value)
  // 标准大小不必保存：没有这个键就是标准
  write(KEYS.textSize, textSize === 'standard' ? null : textSize)
  useSettings.setState({ textSize })
}

export const setBackground = (background: string | null) => {
  write(KEYS.background, background)
  useSettings.setState({ background })
}

export const setBackgroundDim = (value: number) => {
  const backgroundDim = Math.min(BACKGROUND_DIM_MAX, Math.max(0, Math.round(value)))
  write(KEYS.backgroundDim, String(backgroundDim))
  useSettings.setState({ backgroundDim })
}

export const setBackgroundBlur = (value: number) => {
  const backgroundBlur = Math.min(BACKGROUND_BLUR_MAX, Math.max(0, Math.round(value)))
  write(KEYS.backgroundBlur, String(backgroundBlur))
  useSettings.setState({ backgroundBlur })
}

/** 保存某张背景的取景；传 null 表示图片已删除，清掉记录 */
export const setBackgroundFrame = (id: string, frame: BackgroundFrame | null) => {
  const backgroundFrames = Object.fromEntries(
    Object.entries(useSettings.getState().backgroundFrames).filter(([key]) => key !== id)
  )
  if (frame) {
    backgroundFrames[id] = normalizeFrame(frame)
  }
  write(KEYS.backgroundFrames, JSON.stringify(backgroundFrames))
  useSettings.setState({ backgroundFrames })
}

export const setUserName = (value: string) => {
  const userName = value.slice(0, USER_NAME_MAX)
  write(KEYS.userName, userName.trim() ? userName : null)
  useSettings.setState({ userName })
}

export const setMemoryEnabled = (memoryEnabled: boolean) => {
  write(KEYS.memoryEnabled, String(memoryEnabled))
  useSettings.setState({ memoryEnabled })
}

export const setMemoryAuto = (memoryAuto: boolean) => {
  write(KEYS.memoryAuto, String(memoryAuto))
  useSettings.setState({ memoryAuto })
}

export const setMemoryShare = (memoryShare: boolean) => {
  write(KEYS.memoryShare, String(memoryShare))
  useSettings.setState({ memoryShare })
}

export const setThinking = (thinking: boolean) => {
  write(KEYS.thinking, String(thinking))
  useSettings.setState({ thinking })
}

export const setSearch = (search: boolean) => {
  write(KEYS.search, String(search))
  useSettings.setState({ search })
}

export const setSiderCollapsed = (siderCollapsed: boolean) => {
  write(KEYS.siderCollapsed, String(siderCollapsed))
  useSettings.setState({ siderCollapsed })
}
