import { createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

/**
 * 对话的本地文件存储：每个对话一个 JSON 文件，附件原件各自一个文件。
 *
 *   <root>/sessions/<key>.json   对话正文（唯一事实来源）
 *   <root>/files/<key>           附件原件，以及不属于任何对话的文件（角色头像）
 *   <root>/index.json            列表缓存，可随时由 sessions/ 重建
 *   <root>/characters/<id>.json  角色档案（见文件末尾的 CharacterStore）
 *
 * 所有写入先落到同目录临时文件并 fsync，再原子重命名；断电或崩溃只会留下旧版本或新版本，
 * 不会出现写了一半的文件。除显式删除外，这里没有任何会移除对话的代码路径。
 */

export type SessionMeta = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  /** 对话所属的角色；旧对话没有这个字段，按内置角色鲸喜处理 */
  characterId?: string
  /** 这段对话的摘要（提炼记忆时写下），用于角色的「最近聊过」 */
  summary?: { text: string; at: number; upTo: string }
  /** 无痕聊天：不留下记忆，也不进入日记 */
  incognito?: boolean
  /** 对话引用的附件 ID，删除对话时据此判断原件是否仍被其他对话使用 */
  fileIds: string[]
}

export type FileRecord = { id: string; bytes: Uint8Array }

export type MergeResult = { added: number; updated: number; skipped: number }

type IndexEntry = SessionMeta & { mtimeMs: number; size: number }

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/
const SAFE_KEY = /^[a-z0-9_-]{1,120}$/
const TMP_SUFFIX = /\.tmp-[a-f0-9]{12}$/

/**
 * ID 到文件名：小写字母、数字、下划线与连字符原样使用（UUID 均满足）；
 * 其余（大小写混用、保留设备名、特殊字符）取哈希，避免 Windows 不区分大小写及路径穿越。
 */
export const keyOf = (id: string): string =>
  SAFE_KEY.test(id) && !RESERVED.test(id)
    ? id
    : `h-${createHash('sha256').update(id).digest('hex').slice(0, 40)}`

const isMissing = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Windows 上杀毒或索引服务短暂占用文件时重命名会失败，稍后重试。 */
const renameWithRetry = async (from: string, to: string) => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(from, to)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (attempt >= 5 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
        throw error
      }
      await sleep(40 * 2 ** attempt)
    }
  }
}

export const writeAtomic = async (target: string, data: string | Uint8Array) => {
  const tmp = `${target}.tmp-${randomBytes(6).toString('hex')}`
  try {
    const handle = await fs.open(tmp, 'w')
    try {
      await handle.writeFile(data)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await renameWithRetry(tmp, target)
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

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

const decode = <T extends Uint8Array | undefined>(bytes: T) =>
  (bytes === undefined ? undefined : Buffer.from(bytes).toString('utf8')) as T extends undefined
    ? undefined
    : string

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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** 从对话 JSON 提取列表元数据；结构不符时返回 null，文件保留在磁盘上不动。 */
const readMeta = (value: unknown): SessionMeta | null => {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.title !== 'string' ||
    typeof value.createdAt !== 'number' ||
    typeof value.updatedAt !== 'number' ||
    !Array.isArray(value.messages)
  ) {
    return null
  }
  const fileIds = new Set<string>()
  for (const message of value.messages) {
    if (isRecord(message) && Array.isArray(message.files)) {
      for (const file of message.files) {
        if (isRecord(file) && typeof file.id === 'string') {
          fileIds.add(file.id)
        }
      }
    }
  }
  return {
    id: value.id,
    title: value.title,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    ...(typeof value.characterId === 'string' ? { characterId: value.characterId } : {}),
    ...(isRecord(value.summary) &&
    typeof value.summary.text === 'string' &&
    typeof value.summary.at === 'number'
      ? {
          summary: {
            text: value.summary.text,
            at: value.summary.at,
            upTo: typeof value.summary.upTo === 'string' ? value.summary.upTo : '',
          },
        }
      : {}),
    ...(value.incognito === true ? { incognito: true } : {}),
    fileIds: [...fileIds],
  }
}

export class ChatStore {
  private readonly sessionsDir: string
  private readonly filesDir: string
  private readonly indexFile: string
  private index: Map<string, IndexEntry> | null = null
  /** 所有操作串行执行，读取总能看到之前发起的写入。 */
  private queue: Promise<unknown> = Promise.resolve()
  private indexDirty = false
  private indexTimer: NodeJS.Timeout | null = null

  readonly root: string

  constructor(root: string) {
    this.root = root
    this.sessionsDir = path.join(root, 'sessions')
    this.filesDir = path.join(root, 'files')
    this.indexFile = path.join(root, 'index.json')
  }

  private run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task, task)
    this.queue = result.catch(() => {})
    return result
  }

  private sessionPath(id: string) {
    return path.join(this.sessionsDir, `${keyOf(id)}.json`)
  }

  private filePath(id: string) {
    return path.join(this.filesDir, keyOf(id))
  }

  /** 以磁盘上的对话文件为准校正列表缓存：未变化的文件沿用缓存，新增或改动的重新读取。 */
  private async ensureIndex(): Promise<Map<string, IndexEntry>> {
    if (this.index) {
      return this.index
    }
    await fs.mkdir(this.sessionsDir, { recursive: true })
    await fs.mkdir(this.filesDir, { recursive: true })
    const cached = new Map<string, IndexEntry>()
    try {
      const raw: unknown = JSON.parse((await fs.readFile(this.indexFile)).toString('utf8'))
      if (Array.isArray(raw)) {
        for (const entry of raw as IndexEntry[]) {
          if (readMeta({ ...entry, messages: [] }) && Array.isArray(entry.fileIds)) {
            cached.set(`${keyOf(entry.id)}.json`, entry)
          }
        }
      }
    } catch {
      // 缓存缺失或损坏时完整重建。
    }
    const index = new Map<string, IndexEntry>()
    const names = await listDir(this.sessionsDir)
    let changed = names.length !== cached.size
    const pending = [...names]
    const worker = async () => {
      for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
        const file = path.join(this.sessionsDir, name)
        if (TMP_SUFFIX.test(name)) {
          // 上次写入中断留下的临时文件，正式文件不受影响。
          await fs.rm(file, { force: true }).catch(() => {})
          continue
        }
        if (!name.endsWith('.json')) {
          continue
        }
        try {
          const stat = await fs.stat(file)
          const hit = cached.get(name)
          if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
            index.set(hit.id, hit)
            continue
          }
          changed = true
          const meta = readMeta(JSON.parse((await fs.readFile(file)).toString('utf8')))
          if (meta && `${keyOf(meta.id)}.json` === name) {
            index.set(meta.id, { ...meta, mtimeMs: stat.mtimeMs, size: stat.size })
          }
        } catch {
          // 无法解析的文件不进入列表，也不删除，留给用户自行处理。
          changed = true
        }
      }
    }
    await Promise.all(Array.from({ length: 16 }, worker))
    this.index = index
    if (changed) {
      this.touchIndex()
    }
    return index
  }

  private touchIndex() {
    this.indexDirty = true
    this.indexTimer ??= setTimeout(() => {
      this.indexTimer = null
      void this.run(() => this.writeIndex()).catch(() => {})
    }, 1000)
  }

  private async writeIndex() {
    if (!this.indexDirty || !this.index) {
      return
    }
    this.indexDirty = false
    try {
      await writeAtomic(this.indexFile, JSON.stringify([...this.index.values()]))
    } catch (error) {
      this.indexDirty = true
      throw error
    }
  }

  private async record(meta: SessionMeta) {
    const index = await this.ensureIndex()
    const stat = await fs.stat(this.sessionPath(meta.id))
    index.set(meta.id, { ...meta, mtimeMs: stat.mtimeMs, size: stat.size })
    this.touchIndex()
  }

  private async writeFiles(files: FileRecord[]) {
    for (const { id, bytes } of files) {
      await writeAtomic(this.filePath(id), bytes)
    }
  }

  /** 退出前调用：等待排队中的写入完成并落盘列表缓存。 */
  flush(): Promise<void> {
    if (this.indexTimer) {
      clearTimeout(this.indexTimer)
      this.indexTimer = null
    }
    return this.run(() => this.writeIndex())
  }

  list(): Promise<SessionMeta[]> {
    return this.run(async () =>
      [...(await this.ensureIndex()).values()].map(
        ({ id, title, createdAt, updatedAt, characterId, summary, incognito, fileIds }) => ({
          id,
          title,
          createdAt,
          updatedAt,
          ...(characterId === undefined ? {} : { characterId }),
          ...(summary === undefined ? {} : { summary }),
          ...(incognito === true ? { incognito } : {}),
          fileIds,
        })
      )
    )
  }

  /** 返回 JSON 原文，由界面进程解析，避免大对话在两个进程各序列化一遍。 */
  load(id: string): Promise<string | undefined> {
    return this.run(async () => decode(await readIfExists(this.sessionPath(id))))
  }

  /**
   * 先写附件再写对话，对话文件出现时它引用的原件已经就位。
   * 对话不再引用（如删除了其中一轮）、其他对话也没有引用的原件随之删除。
   */
  save(meta: SessionMeta, json: string, files: FileRecord[] = []): Promise<void> {
    return this.run(async () => {
      const index = await this.ensureIndex()
      const before = index.get(meta.id)?.fileIds ?? []
      await this.writeFiles(files)
      await writeAtomic(this.sessionPath(meta.id), json)
      await this.record(meta)
      const kept = new Set(meta.fileIds)
      await this.removeUnused(before.filter((fileId) => !kept.has(fileId)))
    })
  }

  /** 删除不再被任何对话引用的附件原件 */
  private async removeUnused(fileIds: string[]) {
    if (fileIds.length === 0 || !this.index) {
      return
    }
    const used = new Set<string>()
    for (const entry of this.index.values()) {
      entry.fileIds.forEach((fileId) => used.add(fileId))
    }
    for (const fileId of fileIds) {
      if (!used.has(fileId)) {
        await fs.rm(this.filePath(fileId), { force: true })
      }
    }
  }

  rename(id: string, title: string): Promise<void> {
    return this.run(async () => {
      const index = await this.ensureIndex()
      const raw = await readIfExists(this.sessionPath(id))
      const entry = index.get(id)
      if (!raw || !entry) {
        return
      }
      const session = JSON.parse(decode(raw)) as Record<string, unknown>
      session.title = title
      await writeAtomic(this.sessionPath(id), JSON.stringify(session))
      await this.record({ ...entry, title })
    })
  }

  /** 删除对话，并清理不再被任何对话引用的附件原件。 */
  delete(id: string): Promise<void> {
    return this.run(async () => {
      const index = await this.ensureIndex()
      const entry = index.get(id)
      await fs.rm(this.sessionPath(id), { force: true })
      index.delete(id)
      this.touchIndex()
      await this.removeUnused(entry?.fileIds ?? [])
    })
  }

  putFiles(files: FileRecord[]): Promise<void> {
    return this.run(async () => {
      await this.ensureIndex()
      await this.writeFiles(files)
    })
  }

  getFile(id: string): Promise<Uint8Array | undefined> {
    return this.run(() => readIfExists(this.filePath(id)))
  }

  /** 删除不属于任何对话的文件（如换下来的角色头像）；仍被对话引用的原件不动。 */
  removeFiles(ids: string[]): Promise<void> {
    return this.run(async () => {
      await this.ensureIndex()
      await this.removeUnused(ids.filter((id) => typeof id === 'string'))
    })
  }

  /**
   * 用户确认「删除所有对话」后调用。keepFileIds 是不属于对话、需要留下的文件（角色头像等）：
   * 文件库与对话共用一个目录，清空对话不能把它们一起带走。
   */
  clear(keepFileIds: string[] = []): Promise<void> {
    return this.run(async () => {
      this.index = null
      if (this.indexTimer) {
        clearTimeout(this.indexTimer)
        this.indexTimer = null
      }
      this.indexDirty = false
      await fs.rm(this.sessionsDir, { recursive: true, force: true })
      const keep = new Set(
        keepFileIds.filter((id): id is string => typeof id === 'string').map(keyOf)
      )
      if (keep.size === 0) {
        await fs.rm(this.filesDir, { recursive: true, force: true })
      } else {
        for (const name of await listDir(this.filesDir)) {
          if (!keep.has(name)) {
            await fs.rm(path.join(this.filesDir, name), { recursive: true, force: true })
          }
        }
      }
      await fs.rm(this.indexFile, { force: true })
      await this.ensureIndex()
    })
  }

  /** 导入时回填附件 MIME，保留归档中的图片标识。 */
  patchFileTypes(types: Record<string, string>, sessionIds: string[]): Promise<void> {
    return this.run(async () => {
      const index = await this.ensureIndex()
      for (const id of sessionIds) {
        const entry = index.get(id)
        const raw = await readIfExists(this.sessionPath(id))
        if (!entry || !raw) {
          continue
        }
        const session = JSON.parse(decode(raw)) as { messages?: unknown }
        let changed = false
        for (const message of Array.isArray(session.messages) ? session.messages : []) {
          if (!isRecord(message) || message.role !== 'user' || !Array.isArray(message.files)) {
            continue
          }
          for (const file of message.files) {
            if (isRecord(file) && typeof file.id === 'string') {
              const type = Object.hasOwn(types, file.id) ? types[file.id] : ''
              if (file.mimeType !== type) {
                file.mimeType = type
                changed = true
              }
            }
          }
        }
        if (changed) {
          await writeAtomic(this.sessionPath(id), JSON.stringify(session))
          await this.record(entry)
        }
      }
    })
  }

  /**
   * 把导入暂存合并进来，只增不减：本机没有的对话直接加入；两边都有时保留最近更新的一份；
   * 已有的附件原件不覆盖。先移入附件再移入对话，中途失败也不会留下缺原件的新对话，
   * 重新导入即可补齐。
   */
  mergeFrom(staging: ChatStore): Promise<MergeResult> {
    return this.run(async () => {
      const index = await this.ensureIndex()
      const incoming = await staging.list()
      await staging.flush()
      const result: MergeResult = { added: 0, updated: 0, skipped: 0 }
      for (const name of await listDir(staging.filesDir)) {
        if (TMP_SUFFIX.test(name)) {
          continue
        }
        const target = path.join(this.filesDir, name)
        const exists = await fs.stat(target).then(
          () => true,
          () => false
        )
        if (!exists) {
          await renameWithRetry(path.join(staging.filesDir, name), target)
        }
      }
      for (const meta of incoming) {
        const existing = index.get(meta.id)
        if (existing && existing.updatedAt >= meta.updatedAt) {
          result.skipped += 1
          continue
        }
        await renameWithRetry(staging.sessionPath(meta.id), this.sessionPath(meta.id))
        await this.record(meta)
        if (existing) {
          result.updated += 1
        } else {
          result.added += 1
        }
      }
      return result
    })
  }

  /** 丢弃整个存储目录，仅用于导入暂存。 */
  destroy(): Promise<void> {
    return this.run(async () => {
      this.index = null
      if (this.indexTimer) {
        clearTimeout(this.indexTimer)
        this.indexTimer = null
      }
      this.indexDirty = false
      await fs.rm(this.root, { recursive: true, force: true })
    })
  }
}

/** 聊天背景图库：与对话分开存放，删除对话或清空历史都不影响。 */
export class BackgroundStore {
  private readonly dir: string

  constructor(dir: string) {
    this.dir = dir
  }

  private file(id: string) {
    if (!SAFE_KEY.test(id) || RESERVED.test(id)) {
      throw new Error('Invalid background id')
    }
    return path.join(this.dir, id)
  }

  /** 按添加时间从新到旧排列 */
  async list(): Promise<string[]> {
    const entries = await Promise.all(
      (await listDir(this.dir))
        .filter((name) => SAFE_KEY.test(name))
        .map(async (name) => ({
          name,
          time: (await fs.stat(path.join(this.dir, name))).mtimeMs,
        }))
    )
    return entries.sort((a, b) => b.time - a.time).map((entry) => entry.name)
  }

  async save(id: string, bytes: Uint8Array): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true })
    await writeAtomic(this.file(id), bytes)
  }

  load(id: string): Promise<Uint8Array | undefined> {
    return readIfExists(this.file(id))
  }

  async delete(id: string): Promise<void> {
    await fs.rm(this.file(id), { force: true })
  }
}

/**
 * 角色档案：每个角色一个 JSON 文件（<root>/<id>.json），与对话分开存放，删除对话或清空历史都不影响。
 * 内容的校验在界面进程（src/services/characters/types.ts），这里只保证 ID 安全、写入原子。
 */
export class CharacterStore {
  private readonly dir: string
  /** 单个档案的大小上限：一张卡只有几千字，超出的一定不是正常数据 */
  static readonly MAX_BYTES = 512 * 1024

  constructor(dir: string) {
    this.dir = dir
  }

  private file(id: unknown) {
    if (typeof id !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(id) || RESERVED.test(id)) {
      throw new Error('Invalid character id')
    }
    return path.join(this.dir, `${id}.json`)
  }

  /** 全部档案的 JSON 原文；读不了的文件跳过，留在磁盘上不动 */
  async list(): Promise<string[]> {
    const files: string[] = []
    for (const name of await listDir(this.dir)) {
      const file = path.join(this.dir, name)
      if (TMP_SUFFIX.test(name)) {
        // 上次写入中断留下的临时文件，正式文件不受影响。
        await fs.rm(file, { force: true }).catch(() => {})
        continue
      }
      if (!/^[a-z0-9_-]{1,64}\.json$/.test(name)) {
        continue
      }
      try {
        const stat = await fs.stat(file)
        if (stat.isFile() && stat.size <= CharacterStore.MAX_BYTES) {
          files.push(decode((await fs.readFile(file)) as Uint8Array))
        }
      } catch {
        // 读取失败的档案不进入列表
      }
    }
    return files
  }

  async load(id: string): Promise<string | undefined> {
    return decode(await readIfExists(this.file(id)))
  }

  /** 档案里的 ID 必须与文件名一致，避免一个角色被写进另一个角色的文件 */
  async save(id: string, json: string): Promise<void> {
    const file = this.file(id)
    if (typeof json !== 'string' || Buffer.byteLength(json) > CharacterStore.MAX_BYTES) {
      throw new Error('Invalid character document')
    }
    const parsed: unknown = JSON.parse(json)
    if (!isRecord(parsed) || parsed.id !== id) {
      throw new Error('Character id does not match')
    }
    await fs.mkdir(this.dir, { recursive: true })
    await writeAtomic(file, json)
  }

  async delete(id: string): Promise<void> {
    await fs.rm(this.file(id), { force: true })
  }
}
