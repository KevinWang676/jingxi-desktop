import { promises as fs } from 'node:fs'
import path from 'node:path'
import { writeAtomic } from './store.js'

/**
 * 日记的本地文件：每个角色一个目录，每天一个 JSON 文件，用户可以直接打开看。
 *
 *   <root>/<角色 ID>/<YYYY-MM-DD>.json
 *
 * 内容的校验在界面进程（src/services/diary/types.ts），这里只保证路径安全（角色 ID 与日期都按白名单检查，
 * 不可能写到目录之外）、写入原子，以及文件里的角色与日期和它所在的位置一致。
 * 被用户删掉的一天留下一个只有记号的小文件（见 DiaryTombstone），所以这里的「删除」只在角色被删除时整目录使用。
 */

const CHARACTER_ID = /^[a-z0-9_-]{1,64}$/
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const MONTH = /^\d{4}-\d{2}$/
const TMP_SUFFIX = /\.tmp-[a-f0-9]{12}$/
/** 一篇日记只有几百字：超出这个大小的一定不是正常数据 */
export const DIARY_MAX_BYTES = 64 * 1024

const isMissing = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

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

/** 日历上真有这一天（2 月 30 日之类的不接受） */
const isRealDate = (value: string) => {
  if (!DATE.test(value)) {
    return false
  }
  const [year, month, date] = value.split('-').map(Number)
  const time = new Date(Date.UTC(year, month - 1, date))
  return time.getUTCMonth() === month - 1 && time.getUTCDate() === date
}

export class DiaryStore {
  private readonly root: string

  constructor(root: string) {
    this.root = root
  }

  private dir(characterId: unknown) {
    if (
      typeof characterId !== 'string' ||
      !CHARACTER_ID.test(characterId) ||
      RESERVED.test(characterId)
    ) {
      throw new Error('Invalid diary character id')
    }
    return path.join(this.root, characterId)
  }

  private file(characterId: unknown, date: unknown) {
    if (typeof date !== 'string' || !isRealDate(date)) {
      throw new Error('Invalid diary date')
    }
    return path.join(this.dir(characterId), `${date}.json`)
  }

  /** 有日记目录的角色 */
  async characters(): Promise<string[]> {
    const names: string[] = []
    for (const name of await listDir(this.root)) {
      if (!CHARACTER_ID.test(name) || RESERVED.test(name)) {
        continue
      }
      try {
        if ((await fs.stat(path.join(this.root, name))).isDirectory()) {
          names.push(name)
        }
      } catch {
        // 读不了的目录跳过
      }
    }
    return names
  }

  /**
   * 日记的 JSON 原文，按日期从早到晚。characterId 缺省时列出所有角色的；month（YYYY-MM）只列那一个月的。
   * 读不了、过大的文件跳过，留在磁盘上不动；上次写入中断留下的临时文件顺手清掉。
   */
  async list(characterId?: unknown, month?: unknown): Promise<string[]> {
    if (month !== undefined && (typeof month !== 'string' || !MONTH.test(month))) {
      throw new Error('Invalid diary month')
    }
    const owners =
      characterId === undefined || characterId === null
        ? await this.characters()
        : [path.basename(this.dir(characterId))]
    const files: string[] = []
    for (const owner of owners) {
      const dir = path.join(this.root, owner)
      for (const name of (await listDir(dir)).sort()) {
        const file = path.join(dir, name)
        if (TMP_SUFFIX.test(name)) {
          await fs.rm(file, { force: true }).catch(() => {})
          continue
        }
        const date = name.endsWith('.json') ? name.slice(0, -5) : ''
        if (!isRealDate(date) || (month !== undefined && !date.startsWith(month))) {
          continue
        }
        try {
          const stat = await fs.stat(file)
          if (stat.isFile() && stat.size <= DIARY_MAX_BYTES) {
            files.push(await fs.readFile(file, 'utf8'))
          }
        } catch {
          // 读取失败的不进入列表
        }
      }
    }
    return files
  }

  async load(characterId: unknown, date: unknown): Promise<string | undefined> {
    try {
      return await fs.readFile(this.file(characterId, date), 'utf8')
    } catch (error) {
      if (isMissing(error)) {
        return undefined
      }
      throw error
    }
  }

  /** 文件里的角色与日期必须和位置一致：一篇日记不会被写进另一个角色或另一天的文件 */
  async save(characterId: unknown, date: unknown, json: unknown): Promise<void> {
    const file = this.file(characterId, date)
    if (typeof json !== 'string' || Buffer.byteLength(json) > DIARY_MAX_BYTES) {
      throw new Error('Invalid diary document')
    }
    const parsed: unknown = JSON.parse(json)
    if (!isRecord(parsed) || parsed.characterId !== characterId || parsed.date !== date) {
      throw new Error('Diary entry does not match its location')
    }
    await fs.mkdir(path.dirname(file), { recursive: true })
    await writeAtomic(file, json)
  }

  /** 彻底删除某一天的文件（不留记号） */
  async delete(characterId: unknown, date: unknown): Promise<void> {
    await fs.rm(this.file(characterId, date), { force: true })
  }

  /** 角色被删除、且用户选择一并删除它的对话时：它的日记整个目录删掉 */
  async deleteAll(characterId: unknown): Promise<void> {
    await fs.rm(this.dir(characterId), { recursive: true, force: true })
  }
}
