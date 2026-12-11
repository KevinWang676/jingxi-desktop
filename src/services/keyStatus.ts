import { create } from 'zustand'
import { BUILTIN_ID, BUILTIN_SECRET } from '../../desktop/builtin.js'
import { ApiError } from './api/client.js'
import { classifyApiError, type ApiErrorCondition } from './api/errors.js'
import { parseKeyInfo, type KeyInfo } from './api/key.js'
import { send } from './api/openai.js'
import { readLocal, writeLocal } from './localStore.js'
import { providersAvailable, saveBuiltinKey, useProviders } from './providers.js'

/**
 * 鲸喜密钥的状态：启动时、保存密钥后查询一次，设置页开着时每隔几分钟刷新。
 * 密钥本身只在主进程；这里拿到的是用量与额度，用来在设置里画三条细线，并展示服务端的通知。
 */
type KeyStatusState = {
  /** 最近一次查询到的状态；还没查过、没有密钥或查询失败时为 null */
  info: KeyInfo | null
  /** 最近一次查询失败的原因；成功后清除 */
  error: ApiErrorCondition | null
  loading: boolean
  fetchedAt: number
  /** 用户已经关掉的通知：同一条不再显示 */
  dismissedNotice: string
}

const NOTICE_KEY = 'jingxi:notice-dismissed'
/** 设置页开着时的刷新间隔，也是两次自动查询之间的最短间隔 */
export const KEY_STATUS_INTERVAL = 5 * 60 * 1000

export const useKeyStatus = create<KeyStatusState>(() => ({
  info: null,
  error: null,
  loading: false,
  fetchedAt: 0,
  dismissedNotice: readLocal(NOTICE_KEY) ?? '',
}))

const { getState: get, setState: set } = useKeyStatus

/** GET /v1/key。key 为要验证的新密钥；缺省查询已保存的那一把。失败时抛出 ApiError。 */
const fetchKeyInfo = async (key?: string, signal?: AbortSignal): Promise<KeyInfo> => {
  const response = await send(key ? { builtinKey: key } : BUILTIN_ID, 'key', undefined, signal)
  const text = await response.text()
  let info: KeyInfo | null = null
  try {
    info = parseKeyInfo(JSON.parse(text))
  } catch {
    // 下面统一报错
  }
  if (!info) {
    throw new ApiError('protocol', text.trim().slice(0, 200), response.status)
  }
  return info
}

let pending: Promise<void> | undefined

/**
 * 刷新已保存密钥的状态。force 为 false 时，距上次查询不到一个间隔就不再请求。
 * 失败不抛出：原因记在 error 里，已有的状态保留。
 */
export const refreshKeyStatus = (force = false): Promise<void> => {
  const saved = useProviders.getState().secrets.includes(BUILTIN_SECRET)
  if (!providersAvailable || !saved) {
    set({ info: null, error: null, fetchedAt: 0 })
    return Promise.resolve()
  }
  if (pending) {
    return pending
  }
  if (!force && Date.now() - get().fetchedAt < KEY_STATUS_INTERVAL) {
    return Promise.resolve()
  }
  set({ loading: true })
  pending = fetchKeyInfo()
    .then((info) => set({ info, error: null, fetchedAt: Date.now() }))
    .catch((error: unknown) => {
      const condition = classifyApiError(error)
      // 密钥已经失效时不再显示旧的用量；网络问题等保留上一次的状态
      set({
        error: condition,
        fetchedAt: Date.now(),
        ...(condition === 'unauthorized' || condition === 'keyDisabled' ? { info: null } : {}),
      })
    })
    .finally(() => {
      pending = undefined
      set({ loading: false })
    })
  return pending
}

/**
 * 验证并保存一把鲸喜密钥：先用它查询一次状态（约一秒），通过后才保存，模型、声音与搜索随之可用。
 * 验证失败时抛出 ApiError，由调用方按原因给出提示；原来保存的密钥不受影响。
 */
export const verifyAndSaveKey = async (key: string, signal?: AbortSignal): Promise<KeyInfo> => {
  const value = key.trim()
  const info = await fetchKeyInfo(value, signal)
  await saveBuiltinKey(value)
  set({ info, error: null, fetchedAt: Date.now() })
  return info
}

/** 此刻该显示的通知：服务端给出、且用户还没关掉的那一条 */
export const useNotice = () =>
  useKeyStatus((state) =>
    state.info?.notice && state.info.notice.id !== state.dismissedNotice ? state.info.notice : null
  )

export const dismissNotice = (id: string) => {
  writeLocal(NOTICE_KEY, id)
  set({ dismissedNotice: id })
}
