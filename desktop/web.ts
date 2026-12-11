import { isIP } from 'node:net'
import { Readability } from '@mozilla/readability'
import { parseHTML } from 'linkedom'

/**
 * 本机完成的联网能力：调用搜索后端、抓取网页并提取正文。
 * 不依赖模型服务商的服务端工具，搜索后端可以换成自己部署的 SearXNG。
 * 这里不引用 Electron，网络请求由调用方注入，便于单独测试。
 */

export type WebErrorCode =
  /** 没有配置搜索后端或缺少密钥 */
  | 'not_configured'
  | 'unauthorized'
  | 'invalid_url'
  /** 指向本机或内网的地址：模型给出的链接不允许访问 */
  | 'blocked'
  | 'http'
  | 'unsupported'
  /** 页面没有可提取的正文（多为依赖脚本渲染的页面） */
  | 'empty'
  | 'timeout'
  | 'network'
  | 'bad_response'
  /** 搜索服务限流：稍后再试 */
  | 'rate_limited'

export class WebError extends Error {
  readonly code: WebErrorCode
  readonly status?: number

  constructor(code: WebErrorCode, message: string, status?: number) {
    super(message)
    this.name = 'WebError'
    this.code = code
    this.status = status
  }
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

// ---------- 地址检查 ----------

const parseIPv4 = (address: string): number[] | null => {
  const parts = address.split('.').map(Number)
  return parts.length === 4 &&
    parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)
    ? parts
    : null
}

const isPrivateIPv4 = ([a, b]: number[]) =>
  a === 0 ||
  a === 10 ||
  a === 127 ||
  (a === 100 && b >= 64 && b <= 127) ||
  (a === 169 && b === 254) ||
  (a === 172 && b >= 16 && b <= 31) ||
  (a === 192 && (b === 168 || b === 0)) ||
  // 198.18.0.0/15 不算内网：代理软件的 fake-ip 模式会把所有公网域名解析到这一段，
  // 拦掉它，使用这类代理的用户就读不了任何网页。
  a >= 224

/** 把 IPv6 文本展开成 8 组 16 位数；末尾内嵌的 IPv4 一并换算。无法解析时返回 null。 */
const parseIPv6 = (address: string): number[] | null => {
  let text = address.split('%')[0].toLowerCase()
  const lastColon = text.lastIndexOf(':')
  const tail = text.slice(lastColon + 1)
  if (tail.includes('.')) {
    const v4 = parseIPv4(tail)
    if (!v4) {
      return null
    }
    text = `${text.slice(0, lastColon + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`
  }
  const halves = text.split('::')
  if (halves.length > 2) {
    return null
  }
  const head = halves[0] ? halves[0].split(':') : []
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = 8 - head.length - rest.length
  if (halves.length === 1 ? missing !== 0 : missing < 1) {
    return null
  }
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...rest]
  const values = groups.map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : NaN))
  return values.some(Number.isNaN) ? null : values
}

/** 回环、内网、链路本地、保留与组播地址；无法解析的一律按不可访问处理。 */
export const isPrivateAddress = (address: string): boolean => {
  const version = isIP(address.split('%')[0])
  if (version === 4) {
    const parts = parseIPv4(address)
    return !parts || isPrivateIPv4(parts)
  }
  if (version !== 6) {
    return true
  }
  const groups = parseIPv6(address)
  if (!groups) {
    return true
  }
  const embedded = [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255]
  const leadingZero = groups.slice(0, 5).every((group) => group === 0)
  // ::、::1，以及 IPv4 映射（::ffff:a.b.c.d）与兼容（::a.b.c.d）地址
  if (leadingZero && (groups[5] === 0xffff || groups[5] === 0)) {
    return groups[5] === 0 && groups[6] === 0 && groups[7] <= 1 ? true : isPrivateIPv4(embedded)
  }
  // NAT64（64:ff9b::/96）内嵌的也是 IPv4 地址
  if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0)) {
    return isPrivateIPv4(embedded)
  }
  return (
    (groups[0] & 0xfe00) === 0xfc00 ||
    (groups[0] & 0xffc0) === 0xfe80 ||
    (groups[0] & 0xff00) === 0xff00 ||
    // 文档与 6to4/Teredo 等过渡前缀不指向公网站点
    (groups[0] === 0x2001 && groups[1] === 0x0db8) ||
    groups[0] === 0x2002 ||
    (groups[0] === 0x2001 && groups[1] === 0)
  )
}

const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.localdomain']

/** 只凭主机名即可判定为本机或内网的地址 */
export const isLocalHostname = (hostname: string): boolean => {
  const host = hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase()
  if (isIP(host.split('%')[0])) {
    return isPrivateAddress(host)
  }
  return (
    host === 'localhost' ||
    // 没有点的单段主机名只可能解析到局域网
    !host.includes('.') ||
    LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))
  )
}

export type Lookup = (hostname: string) => Promise<string[]>

/**
 * 模型给出的链接只允许访问公网的 http(s) 页面：防止被网页内容诱导去读取本机或内网服务。
 * 主机名需解析后逐个检查，避免域名指向内网地址。
 */
export const assertPublicUrl = async (value: string, lookup: Lookup): Promise<URL> => {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new WebError('invalid_url', 'Invalid URL')
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new WebError('invalid_url', 'Only http(s) URLs are supported')
  }
  if (isLocalHostname(url.hostname)) {
    throw new WebError('blocked', 'Local and private addresses are not allowed')
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!isIP(host)) {
    // 本机解析不了的域名不拦：经系统代理上网时域名由代理解析，本机查不到是正常的，
    // 而解析不出地址的域名也无从直连到本机或内网。
    const addresses = await lookup(host).catch((): string[] => [])
    if (addresses.some(isPrivateAddress)) {
      throw new WebError('blocked', 'Local and private addresses are not allowed')
    }
  }
  return url
}

// ---------- 正文提取 ----------

type DomNode = {
  nodeType: number
  nodeName: string
  textContent: string | null
  childNodes: ArrayLike<DomNode>
  getAttribute?: (name: string) => string | null
}

const SKIPPED = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'SVG',
  'IFRAME',
  'CANVAS',
  'BUTTON',
  'SELECT',
  'INPUT',
  'TEXTAREA',
  'OBJECT',
  'EMBED',
  'AUDIO',
  'VIDEO',
  'HEAD',
])
/** 没能识别出正文、退回整页提取时，额外去掉导航与页脚这类版面元素 */
const CHROME = new Set(['NAV', 'FOOTER', 'ASIDE', 'FORM', 'DIALOG', 'MENU'])
const BLOCKS = new Set([
  'P',
  'DIV',
  'SECTION',
  'ARTICLE',
  'HEADER',
  'FOOTER',
  'MAIN',
  'ASIDE',
  'NAV',
  'UL',
  'OL',
  'DL',
  'DT',
  'DD',
  'TABLE',
  'BLOCKQUOTE',
  'FIGURE',
  'FIGCAPTION',
  'DETAILS',
  'SUMMARY',
  'ADDRESS',
  'HR',
])

/** 把 DOM 转成便于模型阅读的纯文本：保留标题层级、列表、代码块与表格的行结构。 */
const toText = (root: DomNode, skipChrome: boolean): string => {
  const out: string[] = []
  const walk = (node: DomNode) => {
    if (node.nodeType === 3) {
      out.push((node.textContent ?? '').replace(/\s+/g, ' '))
      return
    }
    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) {
      return
    }
    const name = node.nodeName.toUpperCase()
    if (SKIPPED.has(name) || (skipChrome && CHROME.has(name))) {
      return
    }
    if (node.getAttribute?.('aria-hidden') === 'true' || node.getAttribute?.('hidden') != null) {
      return
    }
    if (name === 'BR') {
      out.push('\n')
      return
    }
    if (name === 'PRE') {
      out.push(`\n\n\`\`\`\n${(node.textContent ?? '').replace(/\n+$/, '')}\n\`\`\`\n\n`)
      return
    }
    const heading = /^H([1-6])$/.exec(name)
    if (heading) {
      out.push(`\n\n${'#'.repeat(Number(heading[1]))} `)
    } else if (name === 'LI') {
      out.push('\n- ')
    } else if (name === 'TR') {
      out.push('\n')
    } else if (BLOCKS.has(name)) {
      out.push('\n\n')
    }
    for (const child of Array.from(node.childNodes)) {
      walk(child)
    }
    if (name === 'TD' || name === 'TH') {
      out.push(' | ')
    } else if (heading || BLOCKS.has(name)) {
      out.push('\n\n')
    }
  }
  walk(root)
  return out
    .join('')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export type PageContent = {
  title: string
  text: string
  /** 页面标注的发布时间，原样返回；没有时为 null */
  publishedAt: string | null
}

/** 正文过短时多半没有识别对，退回整页提取 */
const MIN_ARTICLE_CHARS = 200

/** 用 Readability（Firefox 阅读模式的算法）提取正文；识别不出文章时退回整页文字。 */
export const extractPage = (html: string, url: string): PageContent => {
  const { document } = parseHTML(html)
  const title = (document.title ?? '').replace(/\s+/g, ' ').trim()
  // Readability 会改动传入的文档，整页提取用的文字要先取出来。
  const whole = toText(document as unknown as DomNode, true)
  let article: ReturnType<Readability['parse']> = null
  try {
    // linkedom 的文档没有 baseURI，相对链接的换算用不到，这里只取正文。
    article = new Readability(document as unknown as Document, { charThreshold: 200 }).parse()
  } catch {
    // 结构异常的页面交给下面的整页提取
  }
  let text = ''
  if (article?.content && (article.textContent ?? '').trim().length >= MIN_ARTICLE_CHARS) {
    const parsed = parseHTML(`<!doctype html><html><body>${article.content}</body></html>`)
    text = toText(parsed.document as unknown as DomNode, false)
  }
  if (text.length < MIN_ARTICLE_CHARS && whole.length > text.length) {
    text = whole
  }
  if (!text) {
    throw new WebError('empty', `No readable content at ${url}`)
  }
  return {
    title: (article?.title ?? '').replace(/\s+/g, ' ').trim() || title,
    text,
    publishedAt: article?.publishedTime?.trim() || null,
  }
}

/** 按响应头或页面内声明的编码解码；中文站点仍有不少使用 GBK。 */
export const decodeBody = (bytes: Uint8Array, contentType: string): string => {
  const declared =
    /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] ??
    /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(
      new TextDecoder('latin1').decode(bytes.subarray(0, 4096))
    )?.[1]
  if (declared) {
    try {
      return new TextDecoder(declared).decode(bytes)
    } catch {
      // 不认识的编码名按 UTF-8 处理
    }
  }
  return new TextDecoder().decode(bytes)
}

/** 单个页面最多读取的字节数与交给模型的字符数 */
const MAX_PAGE_BYTES = 4 * 1024 * 1024
export const MAX_PAGE_CHARS = 24_000
const PAGE_TIMEOUT = 20_000
const SEARCH_TIMEOUT = 15_000

const BROWSER_HEADERS = {
  // 不少站点拒绝不像浏览器的请求。
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
}

const withTimeout = async <T>(
  ms: number,
  signal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>
): Promise<T> => {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted) {
    controller.abort()
  }
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, ms)
  try {
    return await run(controller.signal)
  } catch (error) {
    if (error instanceof WebError) {
      throw error
    }
    if (timedOut) {
      throw new WebError('timeout', 'Request timed out')
    }
    if (signal?.aborted) {
      throw error
    }
    throw new WebError('network', error instanceof Error ? error.message : String(error))
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

const readLimited = async (response: Response, limit: number): Promise<Uint8Array> => {
  const reader = response.body?.getReader()
  if (!reader) {
    return new Uint8Array()
  }
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (size < limit) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      chunks.push(value)
      size += value.byteLength
    }
  } finally {
    reader.cancel().catch(() => {})
  }
  const bytes = new Uint8Array(Math.min(size, limit))
  let offset = 0
  for (const chunk of chunks) {
    const part = chunk.subarray(0, Math.max(0, bytes.byteLength - offset))
    bytes.set(part, offset)
    offset += part.byteLength
  }
  return bytes
}

export type PageResult = PageContent & { url: string; truncated: boolean }

/**
 * 抓取并提取一个网页。check 在请求前校验地址，并在跟随重定向后对最终地址再校验一次；
 * 重定向途中的每一跳由调用方的网络层拦截。
 */
export const readPage = async (
  target: string,
  options: {
    fetch: FetchLike
    check: (url: string) => Promise<unknown>
    signal?: AbortSignal
  }
): Promise<PageResult> => {
  await options.check(target)
  return withTimeout(PAGE_TIMEOUT, options.signal, async (signal) => {
    const response = await options.fetch(target, {
      headers: BROWSER_HEADERS,
      redirect: 'follow',
      credentials: 'omit',
      signal,
    })
    const url = response.url || target
    if (url !== target) {
      await options.check(url)
    }
    if (!response.ok) {
      response.body?.cancel().catch(() => {})
      throw new WebError('http', `HTTP ${response.status}`, response.status)
    }
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
    const mime = contentType.split(';')[0].trim()
    const isHtml = mime === 'text/html' || mime === 'application/xhtml+xml' || mime === ''
    const isText =
      mime.startsWith('text/') ||
      ['application/json', 'application/xml', 'application/ld+json'].includes(mime) ||
      mime.endsWith('+json') ||
      mime.endsWith('+xml')
    if (!isHtml && !isText) {
      response.body?.cancel().catch(() => {})
      throw new WebError('unsupported', `Unsupported content type: ${mime}`)
    }
    const body = decodeBody(await readLimited(response, MAX_PAGE_BYTES), contentType)
    const page: PageContent =
      isHtml && /<[a-z!][\s\S]*>/i.test(body)
        ? extractPage(body, url)
        : { title: '', text: body.trim(), publishedAt: null }
    if (!page.text) {
      throw new WebError('empty', `No readable content at ${url}`)
    }
    const truncated = page.text.length > MAX_PAGE_CHARS
    return {
      url,
      title: page.title,
      text: truncated ? page.text.slice(0, MAX_PAGE_CHARS) : page.text,
      publishedAt: page.publishedAt,
      truncated,
    }
  })
}

// ---------- 搜索 ----------

export type SearchResult = {
  title: string
  url: string
  snippet: string
  siteName: string | null
  publishedAt: string | null
  /** 鲸喜搜索从网页正文中摘出的、与搜索词最相关的段落；其他后端没有 */
  content: string | null
  /** 站点图标地址：经鲸喜搜索服务转发，界面加载图标时不会暴露给各个网站 */
  icon: string | null
}

export type SearchOptions = {
  backend: 'jingxi' | 'none' | 'searxng' | 'tavily' | 'bocha'
  /** SearXNG 实例地址，或鲸喜搜索服务的地址 */
  url: string
  apiKey: string | null
  fetch: FetchLike
  signal?: AbortSignal
}

const MAX_RESULTS = 8
const MAX_SNIPPET_CHARS = 600
/** 每条结果附带的正文摘录上限：足够回答问题，又不会让几次搜索就塞满上下文 */
const MAX_CONTENT_CHARS = 3000

const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

const normalizeResults = (
  items: unknown,
  pick: (item: Record<string, unknown>) => {
    title: unknown
    url: unknown
    snippet: unknown
    siteName?: unknown
    publishedAt?: unknown
    content?: unknown
  },
  iconOrigin?: string
): SearchResult[] => {
  const results: SearchResult[] = []
  const seen = new Set<string>()
  for (const item of Array.isArray(items) ? items : []) {
    if (item === null || typeof item !== 'object') {
      continue
    }
    const raw = pick(item as Record<string, unknown>)
    const url = str(raw.url)
    let valid = false
    try {
      valid = ['http:', 'https:'].includes(new URL(url).protocol)
    } catch {
      // 不是网页地址的结果丢弃
    }
    if (!valid || seen.has(url)) {
      continue
    }
    seen.add(url)
    results.push({
      url,
      title: str(raw.title) || url,
      snippet: str(raw.snippet).replace(/\s+/g, ' ').slice(0, MAX_SNIPPET_CHARS),
      siteName: str(raw.siteName) || null,
      publishedAt: str(raw.publishedAt) || null,
      content: str(raw.content).slice(0, MAX_CONTENT_CHARS) || null,
      icon: iconOrigin
        ? `${iconOrigin}/v1/icon?d=${encodeURIComponent(new URL(url).hostname)}`
        : null,
    })
    if (results.length >= MAX_RESULTS) {
      break
    }
  }
  return results
}

/** 鲸喜搜索服务的错误码与本地错误码一一对应 */
const SERVICE_ERRORS: Record<string, WebErrorCode> = {
  unauthorized: 'unauthorized',
  invalid_url: 'invalid_url',
  blocked: 'blocked',
  unsupported: 'unsupported',
  empty: 'empty',
  timeout: 'timeout',
  rate_limited: 'rate_limited',
  http: 'http',
}

const readJson = async (response: Response): Promise<Record<string, unknown>> => {
  if (!response.ok) {
    let code: WebErrorCode =
      response.status === 401 || response.status === 403
        ? 'unauthorized'
        : response.status === 429
          ? 'rate_limited'
          : 'http'
    let message = `HTTP ${response.status}`
    let status = response.status
    try {
      const body = (await response.json()) as {
        error?: { code?: unknown; message?: unknown; status?: unknown }
      }
      const mapped =
        typeof body.error?.code === 'string' ? SERVICE_ERRORS[body.error.code] : undefined
      if (mapped) {
        code = mapped
      }
      if (typeof body.error?.message === 'string' && body.error.message) {
        message = body.error.message
      }
      // 抓取网页失败时，服务端转述目标网站的状态码
      if (typeof body.error?.status === 'number') {
        status = body.error.status
      }
    } catch {
      // 非 JSON 错误体按状态码处理
    }
    throw new WebError(code, message, status)
  }
  try {
    const body: unknown = await response.json()
    if (body !== null && typeof body === 'object') {
      return body as Record<string, unknown>
    }
  } catch {
    // 下面统一报错
  }
  throw new WebError('bad_response', 'Search backend returned an unexpected response')
}

/** 调用配置的搜索后端，返回统一结构的结果（最多 8 条）。 */
export const searchWeb = async (query: string, options: SearchOptions): Promise<SearchResult[]> => {
  const q = query.trim().slice(0, 400)
  if (!q) {
    return []
  }
  const { backend, apiKey, fetch } = options
  if (backend === 'none' || (backend === 'searxng' ? !options.url : !apiKey)) {
    throw new WebError('not_configured', 'Web search is not configured')
  }
  return withTimeout(SEARCH_TIMEOUT, options.signal, async (signal) => {
    if (backend === 'jingxi') {
      const response = await fetch(`${options.url}/v1/search`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey ?? ''}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ query: q, max_results: MAX_RESULTS }),
        signal,
      })
      const body = await readJson(response)
      return normalizeResults(
        body.results,
        (item) => ({
          title: item.title,
          url: item.url,
          snippet: item.snippet,
          siteName: item.site,
          publishedAt: item.published,
          content: item.content,
        }),
        options.url
      )
    }
    if (backend === 'searxng') {
      // SearXNG 需在 settings.yml 的 search.formats 中开启 json，否则返回 403。
      const response = await fetch(`${options.url}/search?q=${encodeURIComponent(q)}&format=json`, {
        headers: {
          Accept: 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        signal,
      })
      const body = await readJson(response)
      return normalizeResults(body.results, (item) => ({
        title: item.title,
        url: item.url,
        snippet: item.content,
        publishedAt: item.publishedDate,
      }))
    }
    const headers = {
      Authorization: `Bearer ${apiKey ?? ''}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }
    if (backend === 'tavily') {
      const response = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers,
        body: JSON.stringify({ query: q, max_results: MAX_RESULTS, search_depth: 'basic' }),
        signal,
      })
      const body = await readJson(response)
      return normalizeResults(body.results, (item) => ({
        title: item.title,
        url: item.url,
        snippet: item.content,
        publishedAt: item.published_date,
      }))
    }
    const response = await fetch('https://api.bochaai.com/v1/web-search', {
      method: 'POST',
      headers,
      body: JSON.stringify({ query: q, summary: true, count: MAX_RESULTS, freshness: 'noLimit' }),
      signal,
    })
    const body = await readJson(response)
    const data = (body.data ?? body) as { webPages?: { value?: unknown } }
    return normalizeResults(data.webPages?.value, (item) => ({
      title: item.name,
      url: item.url,
      snippet: item.summary || item.snippet,
      siteName: item.siteName,
      publishedAt: item.datePublished,
    }))
  })
}

/**
 * 通过鲸喜搜索服务阅读网页：服务器在海外，能打开不少在国内直连困难的网站，
 * 也免去在本机解析大页面的开销。返回结构与本机阅读相同。
 */
export const readPageViaService = async (
  target: string,
  options: { origin: string; apiKey: string; fetch: FetchLike; signal?: AbortSignal }
): Promise<PageResult> =>
  withTimeout(PAGE_TIMEOUT + 5000, options.signal, async (signal) => {
    const response = await options.fetch(`${options.origin}/v1/read`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ url: target }),
      signal,
    })
    const body = await readJson(response)
    const text = str(body.text)
    if (!text) {
      throw new WebError('empty', `No readable content at ${target}`)
    }
    return {
      url: str(body.url) || target,
      title: str(body.title),
      text: text.slice(0, MAX_PAGE_CHARS),
      publishedAt: str(body.published) || null,
      truncated: body.truncated === true || text.length > MAX_PAGE_CHARS,
    }
  })
