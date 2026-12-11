import { promises as fs, readFileSync } from 'node:fs'
import path from 'node:path'
import { BUILTIN_API_ORIGIN, BUILTIN_ID, BUILTIN_SECRET } from './builtin.js'
import { expectedOrigin, isPinnedTo, providerSecretName, SEARCH_SECRET_NAME } from './pinning.js'

/**
 * 用户添加的模型服务（OpenAI 兼容接口）。内置的鲸喜服务固定在 builtin.ts，不在这里保存。
 */
export type ProviderConfig = {
  id: string
  name: string
  /** 接口地址，如 https://api.openai.com/v1；请求发往 {baseUrl}/chat/completions */
  baseUrl: string
  model: string
  /** 开启「深度思考」时改用的模型；留空表示该服务没有单独的思考模型 */
  reasoningModel: string
  /** 模型是否接受图片输入 */
  vision: boolean
}

/** jingxi：鲸喜自建的搜索服务（默认）；其余为用户自行配置的搜索后端 */
export type SearchBackend = 'jingxi' | 'none' | 'searxng' | 'tavily' | 'bocha'

/** 联网搜索的后端；url 仅 SearXNG 使用，为自建实例的地址 */
export type SearchConfig = { backend: SearchBackend; url: string }

export type AppConfig = { providers: ProviderConfig[]; search: SearchConfig }

export const DEFAULT_CONFIG: AppConfig = { providers: [], search: { backend: 'jingxi', url: '' } }

export const MAX_PROVIDERS = 20

const text = (value: unknown, max: number) =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''

/** 去掉末尾的斜杠与误填的 /chat/completions；不是 http(s) 地址时返回空串 */
export const normalizeBaseUrl = (value: unknown): string => {
  const raw = text(value, 500)
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/+$/, '')
  try {
    const url = new URL(raw)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      return ''
    }
    return raw
  } catch {
    return ''
  }
}

const SAFE_ID = /^[a-z0-9-]{1,64}$/

/** 配置来自界面进程或磁盘，逐字段校验后才使用；不合法的条目丢弃。 */
export const sanitizeConfig = (value: unknown): AppConfig => {
  const input = (value ?? {}) as { providers?: unknown; search?: unknown }
  const providers: ProviderConfig[] = []
  const seen = new Set<string>()
  for (const item of Array.isArray(input.providers) ? input.providers : []) {
    const raw = (item ?? {}) as Record<string, unknown>
    const id =
      typeof raw.id === 'string' && SAFE_ID.test(raw.id) && raw.id !== BUILTIN_ID ? raw.id : ''
    const baseUrl = normalizeBaseUrl(raw.baseUrl)
    const model = text(raw.model, 200)
    if (!id || seen.has(id) || !baseUrl || !model || providers.length >= MAX_PROVIDERS) {
      continue
    }
    seen.add(id)
    providers.push({
      id,
      name: text(raw.name, 60) || model,
      baseUrl,
      model,
      reasoningModel: text(raw.reasoningModel, 200),
      vision: raw.vision === true,
    })
  }
  // 没有保存过搜索设置时使用鲸喜搜索；明确选择过「不使用搜索」的保持关闭。
  const search = (input.search ?? { backend: 'jingxi' }) as Record<string, unknown>
  const backend = (['jingxi', 'searxng', 'tavily', 'bocha'] as const).find(
    (name) => name === search.backend
  )
  return {
    providers,
    search: {
      backend: backend ?? 'none',
      url: backend === 'searxng' ? normalizeBaseUrl(search.url).replace(/\/search$/i, '') : '',
    },
  }
}

/** 密钥名：鲸喜密钥、第三方搜索后端，或某个自定义模型服务 */
export { BUILTIN_SECRET }
export const SEARCH_SECRET = SEARCH_SECRET_NAME
export const providerSecret = providerSecretName

const isSecretName = (name: unknown): name is string =>
  name === BUILTIN_SECRET ||
  name === SEARCH_SECRET ||
  (typeof name === 'string' && /^provider:[a-z0-9-]{1,64}$/.test(name))

export type Cipher = {
  available(): boolean
  encrypt(value: string): Buffer
  decrypt(value: Buffer): string
}

/** hosts：每把密钥保存时所属的源（协议 + 主机 + 端口），见 pinning.ts */
type SecretsFile = {
  encrypted?: boolean
  keys?: Record<string, string>
  hosts?: Record<string, string>
}

/**
 * 模型服务配置与密钥。密钥用系统钥匙串加密后写入 secrets.json，只在主进程解密（钥匙串不可用时只留在内存里，不写盘）；
 * 所有请求都由主进程发出，密钥不会交给界面进程。
 * 每把密钥保存时记下它所属的主机，之后只发往那里（secretFor）：界面改了地址，密钥不会跟着去。
 */
export class ConfigStore {
  private readonly configFile: string
  private readonly secretsFile: string
  private readonly cipher: Cipher
  private readonly write: (file: string, data: string) => Promise<void>
  private readonly builtinOrigin: string
  private config: AppConfig = DEFAULT_CONFIG
  private secrets = new Map<string, string>()
  /** 自定义服务与搜索密钥所属的源；鲸喜密钥固定属于鲸喜的接口地址，不在这里 */
  private pins = new Map<string, string>()
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    dir: string,
    cipher: Cipher,
    write: (file: string, data: string) => Promise<void> = (file, data) => fs.writeFile(file, data),
    /** 鲸喜接口的地址；只有开发与测试时会指向别处 */
    builtinOrigin: string = BUILTIN_API_ORIGIN
  ) {
    this.configFile = path.join(dir, 'config.json')
    this.secretsFile = path.join(dir, 'secrets.json')
    this.cipher = cipher
    this.write = write
    this.builtinOrigin = builtinOrigin
  }

  private loaded = false

  /**
   * 首次使用时才读盘：系统钥匙串要等应用就绪后才能解密，
   * 而这个对象在启动之初就会创建。
   */
  private load() {
    if (this.loaded) {
      return
    }
    this.loaded = true
    try {
      this.config = sanitizeConfig(JSON.parse(readFileSync(this.configFile, 'utf8')))
    } catch {
      // 尚未保存过配置
    }
    try {
      const file = JSON.parse(readFileSync(this.secretsFile, 'utf8')) as SecretsFile
      const entries = Object.entries(file.keys ?? {})
      for (const [name, stored] of entries) {
        if (!isSecretName(name) || typeof stored !== 'string' || !stored) {
          continue
        }
        try {
          this.secrets.set(
            name,
            file.encrypted ? this.cipher.decrypt(Buffer.from(stored, 'base64')) : stored
          )
        } catch {
          // 钥匙串拒绝解密：按未设置处理，由用户重新输入。
          continue
        }
        // 旧版本没有记录所属的源：按此刻的配置绑定一次，之后不再跟着配置变
        const pinned = file.hosts?.[name]
        const origin =
          typeof pinned === 'string' && pinned
            ? pinned
            : expectedOrigin(name, this.config, this.builtinOrigin)
        if (origin && name !== BUILTIN_SECRET) {
          this.pins.set(name, origin)
        }
      }
    } catch {
      // 尚未保存过密钥
    }
  }

  private pinOf(name: string): string | null {
    return name === BUILTIN_SECRET
      ? expectedOrigin(name, this.config, this.builtinOrigin)
      : (this.pins.get(name) ?? null)
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task)
    this.queue = run.catch(() => {})
    return run
  }

  getConfig(): AppConfig {
    this.load()
    return this.config
  }

  getProvider(id: string): ProviderConfig | undefined {
    this.load()
    return this.config.providers.find((provider) => provider.id === id)
  }

  /** 密钥原文，不检查去向：只用于判断是否已保存。发请求时一律用 secretFor。 */
  getSecret(name: string): string | null {
    this.load()
    return this.secrets.get(name) ?? null
  }

  /**
   * 取出要随请求发往 url 的密钥：只有 url 的源与这把密钥保存时所属的源相同才返回，否则为 null。
   * 主进程发出的每一个带密钥的请求都经过这里。
   */
  secretFor(name: string, url: string): string | null {
    this.load()
    const secret = this.secrets.get(name)
    return secret !== undefined && isPinnedTo(this.pinOf(name), url) ? secret : null
  }

  /** 已保存密钥的名称，供界面显示「已配置」 */
  secretNames(): string[] {
    this.load()
    return [...this.secrets.keys()]
  }

  /**
   * 保存配置。被删除的模型服务的密钥一并清除；地址换了主机的服务（或搜索后端），
   * 原来的密钥不再属于它，同样清除，由用户重新输入。返回校验后的配置。
   */
  setConfig(value: unknown): Promise<AppConfig> {
    return this.enqueue(async () => {
      this.load()
      const config = sanitizeConfig(value)
      await this.write(this.configFile, JSON.stringify(config, null, 2))
      this.config = config
      const stale = [...this.secrets.keys()].filter(
        (name) =>
          name !== BUILTIN_SECRET &&
          expectedOrigin(name, config, this.builtinOrigin) !== (this.pins.get(name) ?? null)
      )
      if (stale.length > 0) {
        for (const name of stale) {
          this.secrets.delete(name)
          this.pins.delete(name)
        }
        await this.writeSecrets()
      }
      return config
    })
  }

  setSecret(name: unknown, value: unknown): Promise<void> {
    return this.enqueue(async () => {
      this.load()
      if (!isSecretName(name)) {
        throw new Error('Invalid secret name')
      }
      const secret = text(value, 2000)
      // 密钥属于保存它时配置里的那个服务：先保存服务，再保存它的密钥
      const origin = expectedOrigin(name, this.config, this.builtinOrigin)
      if (secret) {
        this.secrets.set(name, secret)
        if (origin && name !== BUILTIN_SECRET) {
          this.pins.set(name, origin)
        } else {
          this.pins.delete(name)
        }
      } else {
        this.secrets.delete(name)
        this.pins.delete(name)
      }
      await this.writeSecrets()
    })
  }

  private async writeSecrets() {
    if (this.secrets.size === 0) {
      await fs.rm(this.secretsFile, { force: true })
      return
    }
    const encrypted = this.cipher.available()
    const keys: Record<string, string> = {}
    // 系统钥匙串不可用时不把密钥明文写进磁盘：只在这次运行期间留在内存里，下次启动请用户重新输入
    if (encrypted) {
      for (const [name, secret] of this.secrets) {
        keys[name] = this.cipher.encrypt(secret).toString('base64')
      }
    }
    const hosts = Object.fromEntries([...this.pins].filter(([name]) => this.secrets.has(name)))
    await this.write(
      this.secretsFile,
      JSON.stringify({ encrypted, keys, hosts } satisfies SecretsFile)
    )
    await fs.chmod(this.secretsFile, 0o600).catch(() => {})
  }
}
