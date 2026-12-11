import { BUILTIN_ID, BUILTIN_SECRET } from './builtin.js'
import type { AppConfig, ProviderConfig } from './config.js'

/**
 * 密钥与主机的绑定：每一把保存的密钥只发往它所属的主机。
 *
 * 界面进程可以指定请求的目标（测试连接时的草稿地址、搜索设置），但拿不到已保存的密钥；
 * 如果主进程把已保存的密钥随请求发往界面给出的任意地址，一个被注入的页面就能把密钥骗到别处。
 * 所以：鲸喜密钥只发往鲸喜的接口地址；自定义服务的密钥只发往保存它时那个服务的地址；
 * 搜索密钥只发往保存它时的搜索后端。用户刚刚亲手输入、尚未保存的密钥不受此限（「测试连接」）。
 * 这里只做纯计算，读写在 config.ts，使用在 main.ts。
 */

/** 地址的源（协议 + 主机 + 端口）；不是 http(s) 地址时返回 null */
export const originOf = (url: unknown): string | null => {
  if (typeof url !== 'string') {
    return null
  }
  try {
    const parsed = new URL(url)
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.origin : null
  } catch {
    return null
  }
}

export const SEARCH_SECRET_NAME = 'search'
export const providerSecretName = (id: string) => `provider:${id}`

/** 第三方搜索服务的固定地址 */
export const SEARCH_ORIGINS = {
  tavily: 'https://api.tavily.com',
  bocha: 'https://api.bochaai.com',
} as const

/**
 * 按当前配置，一把密钥应当属于哪个源：保存密钥时记下它，之后只发往这里。
 * 配置里找不到对应的服务（已删除、搜索已关闭）时返回 null。
 */
export const expectedOrigin = (
  name: string,
  config: AppConfig,
  builtinOrigin: string
): string | null => {
  if (name === BUILTIN_SECRET) {
    return originOf(builtinOrigin)
  }
  if (name === SEARCH_SECRET_NAME) {
    const { backend, url } = config.search
    return backend === 'searxng'
      ? originOf(url)
      : backend === 'tavily' || backend === 'bocha'
        ? SEARCH_ORIGINS[backend]
        : null
  }
  const provider = config.providers.find((item) => providerSecretName(item.id) === name)
  return provider ? originOf(provider.baseUrl) : null
}

/** 密钥能否发往这个地址：目标的源必须与绑定的源完全相同 */
export const isPinnedTo = (pinned: string | null | undefined, target: unknown): boolean =>
  typeof pinned === 'string' && pinned !== '' && originOf(target) === pinned

/** 界面给出的请求目标（见 bridge.ts 的 NetTarget） */
export type TargetSpec =
  | string
  | { baseUrl?: unknown; apiKey?: unknown; keyOf?: unknown }
  | { builtinKey?: unknown }
  | null
  | undefined

export type TargetDeps = {
  /** 鲸喜接口的地址（发布版本固定；开发时可指向本机的模拟服务） */
  builtinBaseUrl: string
  getProvider(id: string): ProviderConfig | undefined
  /** 取出一把已保存的密钥，前提是它绑定的源就是 url 的源；否则为 null */
  secretFor(name: string, url: string): string | null
  normalizeBaseUrl(value: unknown): string
}

/**
 * 把请求目标解析成实际的地址与密钥。无法解析时返回 null。
 * - 已保存的服务（按 ID）：地址与密钥都取自配置，界面无从改动。
 * - { builtinKey }：验证用户刚输入的鲸喜密钥，只发往鲸喜的地址。
 * - 草稿 { baseUrl, apiKey }：用户刚输入的密钥发往用户刚输入的地址。
 * - 草稿 { baseUrl, keyOf }：沿用已保存的密钥——仅当草稿地址与保存密钥时的地址同源，否则不带密钥。
 */
export const resolveTarget = (
  target: TargetSpec,
  deps: TargetDeps
): { baseUrl: string; apiKey: string | null } | null => {
  if (target === BUILTIN_ID) {
    return {
      baseUrl: deps.builtinBaseUrl,
      apiKey: deps.secretFor(BUILTIN_SECRET, deps.builtinBaseUrl),
    }
  }
  if (typeof target === 'string') {
    const provider = deps.getProvider(target)
    return provider
      ? {
          baseUrl: provider.baseUrl,
          apiKey: deps.secretFor(providerSecretName(provider.id), provider.baseUrl),
        }
      : null
  }
  if (typeof target !== 'object' || target === null) {
    return null
  }
  if ('builtinKey' in target) {
    const apiKey = typeof target.builtinKey === 'string' ? target.builtinKey.trim() : ''
    return apiKey ? { baseUrl: deps.builtinBaseUrl, apiKey } : null
  }
  const draft = target as { baseUrl?: unknown; apiKey?: unknown; keyOf?: unknown }
  const baseUrl = deps.normalizeBaseUrl(draft.baseUrl)
  if (!baseUrl) {
    return null
  }
  const typed = typeof draft.apiKey === 'string' ? draft.apiKey.trim() : ''
  if (typed) {
    return { baseUrl, apiKey: typed }
  }
  return {
    baseUrl,
    apiKey:
      typeof draft.keyOf === 'string' && typeof draft.apiKey !== 'string'
        ? deps.secretFor(providerSecretName(draft.keyOf), baseUrl)
        : null,
  }
}

/** 搜索请求实际使用的后端、地址与密钥 */
export type SearchTarget = {
  backend: AppConfig['search']['backend']
  /** SearXNG 实例地址，或鲸喜搜索的地址 */
  url: string
  apiKey: string | null
}

/**
 * 解析搜索请求。override 是设置页「测试」时尚未保存的配置：
 * 其中亲手输入的密钥可以发往输入的地址；没有输入时沿用已保存的密钥，同样只在目标与绑定的源一致时才带上。
 */
export const resolveSearch = (
  saved: AppConfig['search'],
  override: { backend?: unknown; url?: unknown; apiKey?: unknown } | null | undefined,
  deps: Pick<TargetDeps, 'secretFor' | 'normalizeBaseUrl'> & { builtinOrigin: string }
): SearchTarget => {
  const search = override
    ? { backend: override.backend, url: deps.normalizeBaseUrl(override.url) }
    : saved
  const backend =
    (['jingxi', 'searxng', 'tavily', 'bocha'] as const).find((name) => name === search.backend) ??
    'none'
  const url =
    backend === 'jingxi' ? deps.builtinOrigin : String(search.url ?? '').replace(/\/search$/i, '')
  const typed =
    typeof override?.apiKey === 'string' && override.apiKey.trim() ? override.apiKey.trim() : null
  if (typed) {
    return { backend, url, apiKey: typed }
  }
  const destination =
    backend === 'jingxi'
      ? deps.builtinOrigin
      : backend === 'searxng'
        ? url
        : backend === 'none'
          ? ''
          : SEARCH_ORIGINS[backend]
  return {
    backend,
    url,
    apiKey: destination
      ? deps.secretFor(backend === 'jingxi' ? BUILTIN_SECRET : SEARCH_SECRET_NAME, destination)
      : null,
  }
}
