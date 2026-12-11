import { create } from 'zustand'
import { BUILTIN_ID, BUILTIN_PROVIDER, BUILTIN_SECRET } from '../../desktop/builtin.js'
import type { ProviderConfig, SearchConfig } from '../../desktop/bridge.js'
import { createId } from '../utils/id.js'
import { desktop } from './desktop.js'
import { readLocal, writeLocal } from './localStore.js'

export type { ProviderConfig, SearchConfig }
export { BUILTIN_ID }

/** 内置的鲸喜服务（凭鲸喜密钥使用）；其余 ID 对应用户添加的 OpenAI 兼容服务 */
export const BUILTIN: ProviderConfig = { ...BUILTIN_PROVIDER }

const ACTIVE_KEY = 'jingxi:provider'
/** 记录服务端实际模型的键；更早版本用过的旧键在启动时清掉 */
const SERVED_KEY = 'jingxi:served-model'
const OLD_SERVED_KEY = 'jingxi:builtin-served-model'
/** 还没收到过回答时展示的模型：鲸喜服务当前提供的 Qwen4-35B-A3B */
const DEFAULT_SERVED = BUILTIN_PROVIDER.model

const readActive = () => readLocal(ACTIVE_KEY) ?? BUILTIN_ID

type ProviderState = {
  /** 用户添加的服务，不含内置服务 */
  providers: ProviderConfig[]
  search: SearchConfig
  /** 已保存密钥的名称（jingxi、provider:<id>、search）；密钥本身只保存在主进程 */
  secrets: string[]
  /** 新回答使用的模型服务 */
  activeId: string
  /** 鲸喜服务实际提供回答的模型。客户端始终请求固定的别名 ID，服务端换模型时这里随回答更新 */
  servedModel: string
}

const initial = desktop?.initialConfig

export const useProviders = create<ProviderState>(() => ({
  providers: initial?.providers ?? [],
  search: initial?.search ?? { backend: 'jingxi', url: '' },
  secrets: desktop?.initialSecrets ?? [],
  activeId: initial?.providers.some((provider) => provider.id === readActive())
    ? readActive()
    : BUILTIN_ID,
  servedModel: readServed(),
}))

function readServed() {
  writeLocal(OLD_SERVED_KEY, null)
  return readLocal(SERVED_KEY) || DEFAULT_SERVED
}

/** 记下鲸喜服务回答里的 model 字段（如 qwen4-35b-a3b）：服务端换模型时，设置里的名称随第一条回答更新 */
export const noteServedModel = (model: string | undefined) => {
  const value = model?.trim().slice(0, 80)
  if (!value || value === useProviders.getState().servedModel) {
    return
  }
  writeLocal(SERVED_KEY, value)
  useProviders.setState({ servedModel: value })
}

/** 模型 ID 转成展示名：qwen3.8-27b → Qwen3.8-27B，qwen4-35b-a3b → Qwen4-35B-A3B */
export const formatModelName = (id: string) =>
  id
    .split('-')
    .map((part, index) =>
      /^a?\d+(\.\d+)?[bkm]$/i.test(part)
        ? part.toUpperCase()
        : index === 0
          ? part.charAt(0).toUpperCase() + part.slice(1)
          : part
    )
    .join('-')

/** 所有请求都由主进程发出，只在桌面应用中可用 */
export const providersAvailable = desktop !== undefined

/** 按 ID 取服务；旧记录里没有 ID 的回答属于内置服务。已删除的自定义服务返回 undefined。 */
export const getProvider = (id: string | undefined): ProviderConfig | undefined =>
  id === undefined || id === BUILTIN_ID
    ? BUILTIN
    : useProviders.getState().providers.find((item) => item.id === id)

export const getActiveProvider = (): ProviderConfig =>
  getProvider(useProviders.getState().activeId) ?? BUILTIN

export const useActiveProvider = (): ProviderConfig =>
  useProviders((state) => state.providers.find((item) => item.id === state.activeId) ?? BUILTIN)

export const isBuiltin = (provider: Pick<ProviderConfig, 'id'> | undefined) =>
  provider?.id === BUILTIN_ID

export const setActiveProvider = (id: string) => {
  const activeId = id !== BUILTIN_ID && getProvider(id) ? id : BUILTIN_ID
  writeLocal(ACTIVE_KEY, activeId)
  useProviders.setState({ activeId })
}

export const providerSecretName = (id: string) => `provider:${id}`

const markSecret = (name: string, present: boolean) =>
  useProviders.setState((state) => ({
    secrets: present
      ? [...new Set([...state.secrets, name])]
      : state.secrets.filter((item) => item !== name),
  }))

/** 鲸喜密钥是否已保存 */
export const useBuiltinKeySaved = () =>
  useProviders((state) => state.secrets.includes(BUILTIN_SECRET))

/** 保存或清除鲸喜密钥；模型、声音与搜索共用这一把 */
export const saveBuiltinKey = async (key: string | null) => {
  if (!desktop) {
    throw new Error('The desktop app is required')
  }
  const value = key?.trim() || null
  await desktop.setSecret(BUILTIN_SECRET, value)
  markSecret(BUILTIN_SECRET, value !== null)
}

const saveConfig = async (next: Pick<ProviderState, 'providers' | 'search'>) => {
  if (!desktop) {
    throw new Error('The desktop app is required')
  }
  const saved = await desktop.setConfig(next)
  // 被删除的服务、换了主机的服务，它们的密钥已由主进程清除：以主进程此刻的清单为准
  const secrets = await desktop.secretNames()
  useProviders.setState((state) => ({
    providers: saved.providers,
    search: saved.search,
    activeId: saved.providers.some((item) => item.id === state.activeId)
      ? state.activeId
      : BUILTIN_ID,
    secrets,
  }))
  return saved
}

export const createProviderId = () =>
  `p-${createId()
    .replace(/[^a-z0-9]/gi, '')
    .slice(0, 16)
    .toLowerCase()}`

/**
 * 新增或更新模型服务。apiKey 为 undefined 时保留已保存的 Key，空串表示清除。
 * 返回保存后的条目；地址或模型不合法时返回 undefined。
 */
export const saveProvider = async (
  provider: ProviderConfig,
  apiKey?: string
): Promise<ProviderConfig | undefined> => {
  const { providers, search } = useProviders.getState()
  const exists = providers.some((item) => item.id === provider.id)
  const saved = await saveConfig({
    providers: exists
      ? providers.map((item) => (item.id === provider.id ? provider : item))
      : [...providers, provider],
    search,
  })
  const result = saved.providers.find((item) => item.id === provider.id)
  if (result && apiKey !== undefined) {
    const name = providerSecretName(provider.id)
    await desktop?.setSecret(name, apiKey.trim() || null)
    markSecret(name, apiKey.trim() !== '')
  }
  return result
}

export const removeProvider = async (id: string) => {
  const { providers, search } = useProviders.getState()
  await saveConfig({ providers: providers.filter((item) => item.id !== id), search })
  if (useProviders.getState().activeId === BUILTIN_ID) {
    setActiveProvider(BUILTIN_ID)
  }
}

/** 保存联网搜索配置。apiKey 为 undefined 时保留已保存的 Key（仅第三方后端使用）。 */
export const saveSearch = async (search: SearchConfig, apiKey?: string) => {
  await saveConfig({ providers: useProviders.getState().providers, search })
  if (apiKey !== undefined) {
    await desktop?.setSecret('search', apiKey.trim() || null)
    markSecret('search', apiKey.trim() !== '')
  }
}

/** 当前模型服务能否发起对话：内置服务需要鲸喜密钥，自定义服务保存后即可使用 */
export const isProviderReady = () => {
  const { activeId, secrets } = useProviders.getState()
  return !providersAvailable ? false : activeId !== BUILTIN_ID || secrets.includes(BUILTIN_SECRET)
}

/**
 * 是否还没有任何可用的模型服务（没有鲸喜密钥，也没有添加别的服务）：此时显示首次启动页。
 * 在浏览器中运行（开发调试）时不显示，那里本来就发不出请求。
 */
export const useNeedsOnboarding = () =>
  useProviders(
    (state) =>
      providersAvailable && !state.secrets.includes(BUILTIN_SECRET) && state.providers.length === 0
  )

/** 搜索后端是否可用：鲸喜搜索需要鲸喜密钥；SearXNG 需要地址；其他需要各自的 Key */
export const isSearchConfigured = (state: ProviderState = useProviders.getState()) => {
  const { backend, url } = state.search
  switch (backend) {
    case 'jingxi':
      return state.secrets.includes(BUILTIN_SECRET)
    case 'searxng':
      return url !== ''
    case 'tavily':
    case 'bocha':
      return state.secrets.includes('search')
    default:
      return false
  }
}
