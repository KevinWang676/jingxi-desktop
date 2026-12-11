import { promises as fs } from 'node:fs'
import path from 'node:path'
import { writeAtomic } from './store.js'

/**
 * 每日任务（整理记忆、写日记）的执行权与完成记录，放在数据目录里：
 *
 *   <root>/daily.json           各项任务最近完成的一天
 *   <root>/.locks/<任务>.lock   正在执行的任务；文件里记着是哪一天、哪个进程、何时开始
 *
 * 锁用「只在文件不存在时创建」实现：两个窗口、甚至两个应用实例同时启动，也只有一个能为同一项任务开工。
 * 持有锁的进程已经不在、或锁放了太久（应用崩溃没来得及删除），下一个来取的可以接手。
 */

const TASK_ID = /^[a-z0-9-]{1,40}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
/** 一项每日任务不会做这么久：超过就当作上次没能收尾 */
export const LOCK_STALE_MS = 30 * 60_000

type Lock = { day: string; pid: number; at: number }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const codeOf = (error: unknown) =>
  isRecord(error) && typeof error.code === 'string' ? error.code : undefined

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM：进程存在，只是无权发信号
    return codeOf(error) === 'EPERM'
  }
}

export class DailyState {
  private readonly stateFile: string
  private readonly lockDir: string
  private readonly pid: number
  private queue: Promise<unknown> = Promise.resolve()

  constructor(root: string, pid = process.pid) {
    this.pid = pid
    this.stateFile = path.join(root, 'daily.json')
    this.lockDir = path.join(root, '.locks')
  }

  private run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task, task)
    this.queue = result.catch(() => {})
    return result
  }

  private lockPath(taskId: string) {
    return path.join(this.lockDir, `${taskId}.lock`)
  }

  private async read(): Promise<Record<string, string>> {
    try {
      const value: unknown = JSON.parse(await fs.readFile(this.stateFile, 'utf8'))
      const done = isRecord(value) && isRecord(value.done) ? value.done : {}
      return Object.fromEntries(
        Object.entries(done).filter(
          (entry): entry is [string, string] =>
            TASK_ID.test(entry[0]) && typeof entry[1] === 'string' && DAY.test(entry[1])
        )
      )
    } catch {
      // 文件不存在或损坏：按都没做过处理，任务会重做一遍（它们本身可以重复执行）
      return {}
    }
  }

  private async readLock(taskId: string): Promise<Lock | null> {
    try {
      const value: unknown = JSON.parse(await fs.readFile(this.lockPath(taskId), 'utf8'))
      return isRecord(value) &&
        typeof value.day === 'string' &&
        typeof value.pid === 'number' &&
        typeof value.at === 'number'
        ? { day: value.day, pid: value.pid, at: value.at }
        : null
    } catch {
      return null
    }
  }

  /** 各项任务最近完成的一天 */
  load(): Promise<Record<string, string>> {
    return this.run(() => this.read())
  }

  /** 取得执行权：run 可以开始，done 这一天已经做过，busy 别的窗口正在做 */
  acquire(taskId: string, day: string, now = Date.now()): Promise<'run' | 'done' | 'busy'> {
    return this.run(async () => {
      if (!TASK_ID.test(taskId) || !DAY.test(day)) {
        throw new Error('Invalid daily task')
      }
      const done = (await this.read())[taskId]
      if (done !== undefined && done >= day) {
        return 'done'
      }
      await fs.mkdir(this.lockDir, { recursive: true })
      const file = this.lockPath(taskId)
      const body = JSON.stringify({ day, pid: this.pid, at: now } satisfies Lock)
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await fs.writeFile(file, body, { flag: 'wx' })
          return 'run'
        } catch (error) {
          if (codeOf(error) !== 'EEXIST') {
            throw error
          }
        }
        const lock = await this.readLock(taskId)
        if (lock && now - lock.at < LOCK_STALE_MS && now >= lock.at && isAlive(lock.pid)) {
          return 'busy'
        }
        // 留下锁的进程已经不在，或锁放了太久：清掉后再取一次
        await fs.rm(file, { force: true })
      }
      return 'busy'
    })
  }

  /** 交还执行权；done 为 true 时记下这一天已经完成 */
  release(taskId: string, day: string, done: boolean): Promise<void> {
    return this.run(async () => {
      if (!TASK_ID.test(taskId) || !DAY.test(day)) {
        return
      }
      if (done) {
        const state = await this.read()
        if (state[taskId] === undefined || state[taskId] < day) {
          await fs.mkdir(path.dirname(this.stateFile), { recursive: true })
          await writeAtomic(this.stateFile, JSON.stringify({ done: { ...state, [taskId]: day } }))
        }
      }
      const lock = await this.readLock(taskId)
      if (!lock || lock.pid === this.pid) {
        await fs.rm(this.lockPath(taskId), { force: true })
      }
    })
  }
}
