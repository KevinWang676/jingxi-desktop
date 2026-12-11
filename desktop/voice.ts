import { createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { writeAtomic } from './store.js'

/**
 * 声音：声音库（参考录音）、合成请求与合成结果的本机缓存。
 *
 *   <userData>/data/voices/<id>.json   一个声音的名称、录音里说的话、语速
 *   <userData>/data/voices/<id>.wav    处理好的参考录音（16 kHz 单声道，约 15 秒以内）
 *   <userData>/cache/tts/<clip>-<key>.mp3  合成过的句子：同一个声音、语速与文字再听一遍时不必再请求；
 *                                          <clip> 是参考录音哈希的前 16 位，删除声音时据此删掉它读过的句子
 *
 * 合成只走鲸喜的接口（POST /v1/tts），凭鲸喜密钥；密钥由 main.ts 按 pinning.ts 的规则取出后传进来，
 * 这里不接触配置，也不依赖 Electron，方便测试。
 */

export type VoiceMeta = {
  id: string
  name: string
  /** 录音里说的话；填写后音色更准，随请求作为 prompt_text 发出 */
  transcript: string
  /** 这个声音的默认语速 */
  speed: number
  durationMs: number
  createdAt: number
  updatedAt: number
  /** 随应用附带的声音：只读，不能改名、覆盖或删除 */
  builtin?: boolean
}

export const VOICE_LIMITS = {
  name: 40,
  transcript: 400,
  /** 一次合成的文字上限（接口限制） */
  text: 600,
  /** 参考录音的大小上限（接口限制 10 MB） */
  clipBytes: 10 * 1024 * 1024,
  speedMin: 0.5,
  speedMax: 2,
} as const

const VOICE_ID = /^[a-z0-9_-]{1,64}$/
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/
const TMP_SUFFIX = /\.tmp-[a-f0-9]{12}$/

export const isVoiceId = (value: unknown): value is string =>
  typeof value === 'string' && VOICE_ID.test(value) && !RESERVED.test(value)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isMissing = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'

const readIfExists = async (file: string): Promise<Uint8Array | undefined> => {
  try {
    return (await fs.readFile(file)) as Uint8Array
  } catch (error) {
    if (isMissing(error)) {
      return undefined
    }
    throw error
  }
}

const listDir = async (dir: string): Promise<string[]> => {
  try {
    return await fs.readdir(dir)
  } catch (error) {
    if (isMissing(error)) {
      return []
    }
    throw error
  }
}

/** 语速：限制在接口接受的范围内，保留两位小数（也是缓存键的一部分） */
export const normalizeSpeed = (value: unknown): number => {
  const speed = typeof value === 'number' && Number.isFinite(value) ? value : 1
  return (
    Math.round(Math.min(VOICE_LIMITS.speedMax, Math.max(VOICE_LIMITS.speedMin, speed)) * 100) / 100
  )
}

const time = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback

/** 读入并修复一份不可信的声音信息（界面传来的、磁盘上的、随应用附带的）；没有合法 ID 时返回 null */
export const readVoiceMeta = (value: unknown, now = Date.now()): VoiceMeta | null => {
  if (!isRecord(value) || !isVoiceId(value.id)) {
    return null
  }
  const line = (text: unknown, max: number) =>
    typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, max) : ''
  const createdAt = time(value.createdAt, now)
  return {
    id: value.id,
    name: line(value.name, VOICE_LIMITS.name),
    transcript: line(value.transcript, VOICE_LIMITS.transcript),
    speed: normalizeSpeed(value.speed),
    durationMs: Math.round(time(value.durationMs, 0)),
    createdAt,
    updatedAt: Math.max(createdAt, time(value.updatedAt, createdAt)),
    ...(value.builtin === true ? { builtin: true } : {}),
  }
}

/** 读 WAV 文件头：不是 PCM WAV 时返回 null。只用来校验参考录音并算出时长。 */
export const readWavInfo = (
  bytes: Uint8Array
): { sampleRate: number; channels: number; bitsPerSample: number; durationMs: number } | null => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (offset: number) =>
    String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3])
  if (bytes.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') {
    return null
  }
  let format: { sampleRate: number; channels: number; bitsPerSample: number } | undefined
  for (let offset = 12; offset + 8 <= bytes.length; ) {
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (tag(offset) === 'fmt ' && body + 16 <= bytes.length) {
      format = {
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bitsPerSample: view.getUint16(body + 14, true),
      }
    } else if (tag(offset) === 'data') {
      if (!format || !format.channels || !format.sampleRate || !format.bitsPerSample) {
        return null
      }
      const frame = (format.channels * format.bitsPerSample) / 8
      const length = Math.min(size, bytes.length - body)
      return { ...format, durationMs: Math.round((length / frame / format.sampleRate) * 1000) }
    }
    // 块按偶数字节对齐
    offset = body + size + (size % 2)
  }
  return null
}

/**
 * 声音库：每个声音一份信息（<id>.json）和一段参考录音（<id>.wav），与对话分开存放。
 * 先写录音、再写信息；列表只认两者齐全的声音，中途失败不会留下「有名字没录音」的条目。
 */
export class VoiceStore {
  private readonly dir: string

  constructor(dir: string) {
    this.dir = dir
  }

  private file(id: unknown, ext: 'json' | 'wav') {
    if (!isVoiceId(id)) {
      throw new Error('Invalid voice id')
    }
    return path.join(this.dir, `${id}.${ext}`)
  }

  private async readMeta(id: string): Promise<VoiceMeta | null> {
    const bytes = await readIfExists(this.file(id, 'json'))
    if (!bytes) {
      return null
    }
    try {
      const meta = readVoiceMeta(JSON.parse(Buffer.from(bytes).toString('utf8')))
      return meta && meta.id === id ? meta : null
    } catch {
      return null
    }
  }

  /** 全部声音：附带的在前，其余按添加时间排列。读不了的条目跳过，留在磁盘上不动 */
  async list(): Promise<VoiceMeta[]> {
    const names = await listDir(this.dir)
    const clips = new Set(names.filter((name) => name.endsWith('.wav')))
    const voices: VoiceMeta[] = []
    for (const name of names) {
      if (TMP_SUFFIX.test(name)) {
        // 上次写入中断留下的临时文件，正式文件不受影响。
        await fs.rm(path.join(this.dir, name), { force: true }).catch(() => {})
        continue
      }
      const id = name.endsWith('.json') ? name.slice(0, -'.json'.length) : ''
      if (!isVoiceId(id) || !clips.has(`${id}.wav`)) {
        continue
      }
      const meta = await this.readMeta(id).catch(() => null)
      if (meta) {
        voices.push(meta)
      }
    }
    return voices.sort(
      (a, b) => Number(b.builtin === true) - Number(a.builtin === true) || a.createdAt - b.createdAt
    )
  }

  /**
   * 新增或修改一个声音。带 clip 时写入（或换掉）参考录音；不带时只改名称、文字与语速，录音必须已经存在。
   * 附带的声音不能修改。返回保存后的信息。
   */
  async save(input: unknown, clip?: Uint8Array, now = Date.now()): Promise<VoiceMeta> {
    const draft = readVoiceMeta(input, now)
    if (!draft) {
      throw new Error('Invalid voice')
    }
    const existing = await this.readMeta(draft.id)
    if (existing?.builtin) {
      throw new Error('Built-in voices are read-only')
    }
    const wav = this.file(draft.id, 'wav')
    let durationMs = existing?.durationMs ?? draft.durationMs
    if (clip !== undefined) {
      const info =
        clip instanceof Uint8Array && clip.byteLength <= VOICE_LIMITS.clipBytes
          ? readWavInfo(clip)
          : null
      if (!info || info.durationMs <= 0) {
        throw new Error('Invalid voice clip')
      }
      durationMs = info.durationMs
      await fs.mkdir(this.dir, { recursive: true })
      await writeAtomic(wav, clip)
    } else if (!(await readIfExists(wav))) {
      throw new Error('Voice clip is missing')
    }
    const meta: VoiceMeta = {
      id: draft.id,
      name: draft.name || draft.id,
      transcript: draft.transcript,
      speed: draft.speed,
      durationMs,
      createdAt: existing?.createdAt ?? draft.createdAt,
      updatedAt: Math.max(now, (existing?.updatedAt ?? 0) + 1),
    }
    await writeAtomic(this.file(draft.id, 'json'), JSON.stringify(meta, null, 2))
    return meta
  }

  get(id: string): Promise<VoiceMeta | null> {
    return this.readMeta(id)
  }

  loadClip(id: string): Promise<Uint8Array | undefined> {
    return readIfExists(this.file(id, 'wav'))
  }

  /** 删除一个声音；附带的声音不能删除 */
  async delete(id: string): Promise<void> {
    const json = this.file(id, 'json')
    if ((await this.readMeta(id))?.builtin) {
      throw new Error('Built-in voices are read-only')
    }
    await fs.rm(json, { force: true })
    await fs.rm(this.file(id, 'wav'), { force: true })
  }

  /**
   * 把随应用附带的声音（source 目录里成对的 <id>.json 与 <id>.wav）放进声音库，标为只读。
   * 声音库里已经有一模一样的（录音、名称、文字、语速都相同）就跳过；应用升级后附带的内容变了才覆盖。
   * 目录不存在时什么也不做。返回这次放进来的声音 ID。
   */
  async importBundled(source: string, now = Date.now()): Promise<string[]> {
    const names = await listDir(source)
    const imported: string[] = []
    for (const name of names) {
      const id = name.endsWith('.json') ? name.slice(0, -'.json'.length) : ''
      if (!isVoiceId(id) || !names.includes(`${id}.wav`)) {
        continue
      }
      try {
        const raw: unknown = JSON.parse(await fs.readFile(path.join(source, name), 'utf8'))
        const clip = (await fs.readFile(path.join(source, `${id}.wav`))) as Uint8Array
        const info = clip.byteLength <= VOICE_LIMITS.clipBytes ? readWavInfo(clip) : null
        const bundled = readVoiceMeta({ ...(isRecord(raw) ? raw : {}), id }, now)
        if (!info || info.durationMs <= 0 || !bundled) {
          continue
        }
        const existing = await this.readMeta(id)
        const current = await readIfExists(this.file(id, 'wav'))
        const meta: VoiceMeta = {
          id,
          name: bundled.name || id,
          transcript: bundled.transcript,
          speed: bundled.speed,
          durationMs: info.durationMs,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
          builtin: true,
        }
        if (
          existing?.builtin &&
          current !== undefined &&
          Buffer.from(current).equals(Buffer.from(clip)) &&
          existing.name === meta.name &&
          existing.transcript === meta.transcript &&
          existing.speed === meta.speed
        ) {
          continue
        }
        await fs.mkdir(this.dir, { recursive: true })
        await writeAtomic(this.file(id, 'wav'), clip)
        await writeAtomic(this.file(id, 'json'), JSON.stringify(meta, null, 2))
        imported.push(id)
      } catch {
        // 读不了的附带声音跳过，不影响其余的
      }
    }
    return imported
  }
}

// ---------- 合成结果的缓存 ----------

export const SPEECH_CACHE_MAX = 500 * 1024 * 1024

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')

/** 缓存文件名里标记参考录音的部分：录音哈希的前 16 位 */
const clipTag = (clipHash: string) => clipHash.slice(0, 16)

const CACHE_KEY = /^[a-f0-9]{16}-[a-f0-9]{64}$/
const CACHE_FILE = /^[a-f0-9]{16}-[a-f0-9]{64}\.mp3$/

/**
 * 缓存键：参考录音的内容、录音里说的话、语速与要读的文字共同决定合成结果。
 * 用录音内容的哈希而不是声音 ID：换了录音就不会读到旧的声音，同一段录音存成两个声音也能共用。
 * 键以录音哈希的前 16 位开头：删除一个声音时，能找出它读过的句子一并删掉。
 */
export const speechCacheKey = (input: {
  clipHash: string
  transcript: string
  speed: number
  text: string
}): string =>
  `${clipTag(input.clipHash)}-${sha256(
    JSON.stringify(['mp3', input.clipHash, input.transcript, input.speed.toFixed(2), input.text])
  )}`

export type CacheEntry = { name: string; size: number; mtimeMs: number }

/**
 * 缓存超出上限时该删哪些：按最后使用时间从旧到新删，直到总量不超过 keep（默认是上限的九成，
 * 免得刚删完又立刻超出）。没超出上限时什么也不删。
 */
export const pickEvictions = (
  entries: CacheEntry[],
  maxBytes: number,
  keepBytes = Math.floor(maxBytes * 0.9)
): string[] => {
  let total = entries.reduce((sum, entry) => sum + entry.size, 0)
  if (total <= maxBytes) {
    return []
  }
  const evicted: string[] = []
  for (const entry of [...entries].sort(
    (a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name)
  )) {
    if (total <= keepBytes) {
      break
    }
    evicted.push(entry.name)
    total -= entry.size
  }
  return evicted
}

/**
 * 看起来是不是一段 mp3：以 ID3 标签或 MPEG 帧同步字开头。只有这样的才写进缓存——
 * 服务端（或中途的代理）偶尔答回别的东西，缓存了就会每次都放不出来。
 */
export const looksLikeMp3 = (bytes: Uint8Array): boolean =>
  bytes.byteLength >= 4 &&
  ((bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
    (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0))

/**
 * 合成结果的磁盘缓存：一句一个文件，读到时更新它的时间（最近用过的最后删）。
 * 写入、删除与清空排成一队依次进行，互不打架。
 */
export class SpeechCache {
  private readonly dir: string
  private readonly maxBytes: number
  /** 目录里文件的总大小；第一次用到时扫描一遍，之后随写入与删除增减 */
  private total: number | undefined
  private queue: Promise<unknown> = Promise.resolve()

  constructor(dir: string, maxBytes = SPEECH_CACHE_MAX) {
    this.dir = dir
    this.maxBytes = maxBytes
  }

  private file(key: string) {
    if (!CACHE_KEY.test(key)) {
      throw new Error('Invalid cache key')
    }
    return path.join(this.dir, `${key}.mp3`)
  }

  private run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task)
    this.queue = next.catch(() => {})
    return next
  }

  async get(key: string): Promise<Uint8Array | undefined> {
    const file = this.file(key)
    const bytes = await readIfExists(file).catch(() => undefined)
    if (bytes && bytes.byteLength > 0) {
      const now = new Date()
      void fs.utimes(file, now, now).catch(() => {})
      return bytes
    }
    return undefined
  }

  /** 目录里的缓存文件；顺手删掉中断的写入与旧版本留下的文件（文件名里没有录音标记，再也用不到） */
  private async entries(): Promise<CacheEntry[]> {
    const entries: CacheEntry[] = []
    for (const name of await listDir(this.dir)) {
      const file = path.join(this.dir, name)
      if (!CACHE_FILE.test(name)) {
        await fs.rm(file, { force: true }).catch(() => {})
        continue
      }
      try {
        const stat = await fs.stat(file)
        if (stat.isFile()) {
          entries.push({ name, size: stat.size, mtimeMs: stat.mtimeMs })
        }
      } catch {
        // 刚被删掉的文件
      }
    }
    return entries
  }

  /** 删掉符合条件的缓存文件 */
  private async remove(match: (name: string) => boolean): Promise<void> {
    const entries = await this.entries()
    const gone = entries.filter((entry) => match(entry.name))
    await Promise.all(
      gone.map((entry) => fs.rm(path.join(this.dir, entry.name), { force: true }).catch(() => {}))
    )
    const removed = new Set(gone.map((entry) => entry.name))
    this.total = entries
      .filter((entry) => !removed.has(entry.name))
      .reduce((sum, entry) => sum + entry.size, 0)
  }

  /** 写入一条缓存；总量超出上限时删掉最久没用过的。缓存写不进去不算错误，下次重新合成即可 */
  put(key: string, bytes: Uint8Array): Promise<void> {
    return this.run(async () => {
      try {
        const file = this.file(key)
        await fs.mkdir(this.dir, { recursive: true })
        this.total ??= (await this.entries()).reduce((sum, entry) => sum + entry.size, 0)
        await writeAtomic(file, bytes)
        this.total += bytes.byteLength
        if (this.total > this.maxBytes) {
          const evicted = new Set(pickEvictions(await this.entries(), this.maxBytes))
          await this.remove((name) => evicted.has(name))
        }
      } catch {
        this.total = undefined
      }
    })
  }

  /** 删掉一条缓存（这份音频放不出来时：下次重新合成） */
  delete(key: string): Promise<void> {
    const file = this.file(key)
    return this.run(async () => {
      const size = await fs.stat(file).then(
        (stat) => stat.size,
        () => 0
      )
      await fs.rm(file, { force: true }).catch(() => {})
      if (this.total !== undefined) {
        this.total = Math.max(0, this.total - size)
      }
    })
  }

  /** 删掉用这段参考录音读过的全部句子（声音被删除时） */
  forgetClip(clipHash: string): Promise<void> {
    const prefix = `${clipTag(clipHash)}-`
    return this.run(() => this.remove((name) => name.startsWith(prefix)))
  }

  /** 清空缓存（设置里的「清除朗读缓存」、删除全部对话时） */
  clear(): Promise<void> {
    return this.run(() => this.remove(() => true))
  }

  /** 缓存目前占用的字节数 */
  size(): Promise<number> {
    return this.run(async () => {
      this.total = (await this.entries()).reduce((sum, entry) => sum + entry.size, 0)
      return this.total
    })
  }
}

// ---------- 合成请求 ----------

export type VoiceRequest = { voiceId: string; text: string; speed: number }

/**
 * 合成失败的原因，结构与界面处理模型错误时用的一致（见 src/services/api/client.ts 的 ApiError）：
 * http 为服务端的非 2xx 响应（status、code 取自响应），network 为请求没有到达或超时，protocol 为响应不是音频。
 * 两个代码是本机加的：timeout（等到 speechTimeout 还没合成完）与 edge_blocked（401 / 403 却没有
 * JSON 错误代码：请求被 Cloudflare 或代理拦下，没到鲸喜的入口，不是密钥的问题，见 api/errors.ts）。
 */
export type VoiceFailure = {
  kind: 'http' | 'network' | 'protocol'
  message: string
  status?: number
  code?: string
  /** 429 / 503 时服务端建议的等待秒数 */
  retryAfter?: number
}

export type VoiceResult =
  | { ok: true; bytes: Uint8Array; cached: boolean }
  | { ok: false; aborted?: boolean; error: VoiceFailure }

export class VoiceError extends Error {
  readonly failure: VoiceFailure

  constructor(failure: VoiceFailure) {
    super(failure.message)
    this.name = 'VoiceError'
    this.failure = failure
  }
}

/**
 * 等一段话合成的最长时间，随字数增长：声音服务每个字要算 0.6–0.9 秒，开始出声前还有 5–7 秒，
 * 前面可能还有人在排队。按 25 秒（排队）+ 每字 1.2 秒 + 10 秒（余量）算：36 字约 78 秒。
 * 固定的 60 秒曾让长段一定超时、再被重发一遍。
 */
export const speechTimeout = (text: string): number =>
  25_000 + 1_200 * Array.from(text).length + 10_000

type Fetch = (url: string, init: RequestInit) => Promise<Response>

/** multipart/form-data 请求体：文字字段加一个文件。自己拼是为了长度确定、不依赖运行环境对 FormData 的支持 */
export const buildMultipart = (
  fields: Record<string, string>,
  file: { field: string; name: string; type: string; bytes: Uint8Array },
  boundary = `----jingxi${randomBytes(12).toString('hex')}`
): { body: Uint8Array; contentType: string } => {
  const parts: Uint8Array[] = []
  const push = (text: string) => parts.push(Buffer.from(text, 'utf8'))
  for (const [name, value] of Object.entries(fields)) {
    push(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`)
  }
  push(
    `--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.name}"\r\n` +
      `Content-Type: ${file.type}\r\n\r\n`
  )
  parts.push(file.bytes)
  push(`\r\n--${boundary}--\r\n`)
  return {
    body: new Uint8Array(Buffer.concat(parts)),
    contentType: `multipart/form-data; boundary=${boundary}`,
  }
}

/** 错误响应体 {"error":{"code","message"}} 里的代码与说明 */
const readErrorBody = (text: string): { code?: string; message?: string } => {
  try {
    const error = (JSON.parse(text) as { error?: unknown } | null)?.error
    if (isRecord(error)) {
      return {
        code:
          typeof error.code === 'string' && /^[a-z][a-z0-9_]{0,63}$/i.test(error.code)
            ? error.code
            : undefined,
        message: typeof error.message === 'string' ? error.message.slice(0, 300) : undefined,
      }
    }
  } catch {
    // 不是 JSON
  }
  return {}
}

/**
 * 向鲸喜的声音接口请求一句话的音频（mp3）。失败时抛出 VoiceError；被 signal 中止时抛出中止原因。
 * 这里不重试：排队（503）与限流（429）何时重试由界面决定（见 src/services/voice/synth.ts）。
 */
export const requestSpeech = async (options: {
  url: string
  apiKey: string
  clip: Uint8Array
  transcript: string
  text: string
  speed: number
  fetch: Fetch
  signal?: AbortSignal
  timeout?: number
}): Promise<Uint8Array> => {
  const { body, contentType } = buildMultipart(
    {
      tts_text: options.text,
      ...(options.transcript ? { prompt_text: options.transcript } : {}),
      speed: options.speed.toFixed(2),
      response_format: 'mp3',
    },
    { field: 'prompt_audio', name: 'voice.wav', type: 'audio/wav', bytes: options.clip }
  )
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(
    () => {
      timedOut = true
      controller.abort()
    },
    options.timeout ?? speechTimeout(options.text)
  )
  const onAbort = () => controller.abort()
  options.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    // 发出之前就已经被中止：不必再请求
    if (options.signal?.aborted) {
      throw (options.signal.reason as unknown) ?? new Error('Aborted')
    }
    const response = await options.fetch(options.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        'Content-Type': contentType,
        Accept: 'audio/mpeg, application/json',
      },
      body: body as BodyInit,
      signal: controller.signal,
    })
    if (!response.ok) {
      const { code, message } = readErrorBody(await response.text().catch(() => ''))
      const retryAfter = Number(response.headers.get('retry-after'))
      const blocked = (response.status === 401 || response.status === 403) && !code
      throw new VoiceError({
        kind: 'http',
        message: blocked
          ? 'Blocked before reaching the voice service'
          : (message ?? `HTTP ${response.status}`),
        status: response.status,
        code: blocked ? 'edge_blocked' : code,
        ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfter } : {}),
      })
    }
    const bytes = new Uint8Array(await response.arrayBuffer())
    const type = response.headers.get('content-type') ?? ''
    if (bytes.byteLength === 0 || /json|text\//i.test(type)) {
      throw new VoiceError({ kind: 'protocol', message: 'The voice service returned no audio' })
    }
    return bytes
  } catch (error) {
    if (error instanceof VoiceError) {
      throw error
    }
    if (timedOut) {
      throw new VoiceError({
        kind: 'network',
        code: 'timeout',
        message: 'The voice service timed out',
      })
    }
    if (options.signal?.aborted) {
      throw error
    }
    throw new VoiceError({
      kind: 'network',
      message: error instanceof Error ? error.message : String(error),
    })
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onAbort)
  }
}

type SpeechDeps = {
  store: Pick<VoiceStore, 'get' | 'loadClip'>
  cache: Pick<SpeechCache, 'get' | 'put' | 'delete'>
}

/** 读入并检查一次合成请求，找出它用的声音与缓存键；请求不合法或声音不存在时返回失败原因 */
const lookupSpeech = async (
  input: unknown,
  store: SpeechDeps['store']
): Promise<
  | { meta: VoiceMeta; clip: Uint8Array; text: string; speed: number; key: string }
  | { failure: VoiceFailure }
> => {
  const request = (isRecord(input) ? input : {}) as Partial<VoiceRequest>
  const text = typeof request.text === 'string' ? request.text.trim() : ''
  if (!isVoiceId(request.voiceId) || !text || text.length > VOICE_LIMITS.text) {
    return {
      failure: { kind: 'http', status: 400, code: 'invalid_request', message: 'Invalid request' },
    }
  }
  const [meta, clip] = await Promise.all([
    store.get(request.voiceId),
    store.loadClip(request.voiceId),
  ])
  if (!meta || !clip) {
    return {
      failure: { kind: 'http', status: 404, code: 'voice_missing', message: 'Voice not found' },
    }
  }
  const speed = normalizeSpeed(request.speed)
  const key = speechCacheKey({ clipHash: sha256(clip), transcript: meta.transcript, speed, text })
  return { meta, clip, text, speed, key }
}

/**
 * 合成一句话：先查缓存，没有才请求，成功后写入缓存。getKey 返回要随请求发出的鲸喜密钥
 * （main.ts 里经 secretFor 取出，只在目标是鲸喜的地址时才有值）；没有密钥时按 401 处理。
 * 不抛出：结果统一为 VoiceResult，中止时 aborted 为 true。
 */
export const synthesizeSpeech = async (
  input: unknown,
  deps: SpeechDeps & {
    url: string
    getKey: () => string | null
    fetch: Fetch
    timeout?: number
  },
  signal?: AbortSignal
): Promise<VoiceResult> => {
  const fail = (error: VoiceFailure): VoiceResult => ({ ok: false, error })
  try {
    const found = await lookupSpeech(input, deps.store)
    if ('failure' in found) {
      return fail(found.failure)
    }
    const { meta, clip, text, speed, key } = found
    const cached = await deps.cache.get(key)
    if (cached) {
      return { ok: true, bytes: cached, cached: true }
    }
    const apiKey = deps.getKey()
    if (!apiKey) {
      return fail({ kind: 'http', status: 401, code: 'unauthorized', message: 'No key' })
    }
    const bytes = await requestSpeech({
      url: deps.url,
      apiKey,
      clip,
      transcript: meta.transcript,
      text,
      speed,
      fetch: deps.fetch,
      signal,
      timeout: deps.timeout,
    })
    // 缓存写入不挡住返回：写不进去也只是下次重新合成。不像 mp3 的不缓存，免得一直放不出来
    if (looksLikeMp3(bytes)) {
      void deps.cache.put(key, bytes)
    }
    return { ok: true, bytes, cached: false }
  } catch (error) {
    if (error instanceof VoiceError) {
      return fail(error.failure)
    }
    return {
      ok: false,
      aborted: signal?.aborted === true,
      error: { kind: 'network', message: error instanceof Error ? error.message : String(error) },
    }
  }
}

/** 界面解码这句话的音频失败时：删掉它的缓存，下次重新合成。请求不合法时什么也不做 */
export const evictSpeech = async (input: unknown, deps: SpeechDeps): Promise<void> => {
  const found = await lookupSpeech(input, deps.store)
  if (!('failure' in found)) {
    await deps.cache.delete(found.key)
  }
}

/**
 * 删除一个声音，连同用它的录音读过的句子（缓存里的音频也是这个声音的一部分）。
 * 附带的声音不能删除（抛出错误，缓存不动）。
 */
export const deleteVoice = async (
  id: string,
  deps: { store: Pick<VoiceStore, 'loadClip' | 'delete'>; cache: Pick<SpeechCache, 'forgetClip'> }
): Promise<void> => {
  const clip = await deps.store.loadClip(id)
  await deps.store.delete(id)
  if (clip) {
    await deps.cache.forgetClip(sha256(clip)).catch(() => {})
  }
}
