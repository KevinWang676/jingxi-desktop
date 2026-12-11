import { desktop } from '../desktop.js'
import { readLocal, writeLocal } from '../localStore.js'
import { runDailyTidy } from '../memory/store.js'
import { createDailyRunner, type DailyBackend, type DailyTask } from './runner.js'

/**
 * 应用里的每日任务：一天在凌晨 4 点结束，之后按顺序做——先整理记忆，再写日记（日记登记在它后面）。
 * 完成记录与执行权在桌面端放在数据目录里（见 desktop/daily.ts）；在浏览器里调试时放在 localStorage。
 */

const WEB_KEY = 'jingxi:daily'

const localBackend = (): DailyBackend => {
  const busy = new Set<string>()
  const read = (): Record<string, string> => {
    try {
      const saved: unknown = JSON.parse(readLocal(WEB_KEY) ?? '{}')
      return saved && typeof saved === 'object' ? (saved as Record<string, string>) : {}
    } catch {
      return {}
    }
  }
  return {
    load: async () => read(),
    acquire: async (taskId, day) => {
      const done = read()[taskId]
      if (done !== undefined && done >= day) {
        return 'done'
      }
      if (busy.has(taskId)) {
        return 'busy'
      }
      busy.add(taskId)
      return 'run'
    },
    release: async (taskId, day, done) => {
      busy.delete(taskId)
      if (done) {
        writeLocal(WEB_KEY, JSON.stringify({ ...read(), [taskId]: day }))
      }
    },
  }
}

const runner = createDailyRunner({ backend: desktop?.daily ?? localBackend() })

/** 整理记忆排在最前：之后的任务（日记）读到的是整理过的记忆 */
export const DAILY_ORDER = { memoryTidy: 10, diary: 20 } as const

/**
 * 登记一项每日任务：run(day, signal) 在 day 这一天结束后执行一次；order 小的先做。
 * 失败（抛出）的任务下次启动时重试。
 */
export const registerDailyTask = (task: DailyTask) => runner.register(task)

registerDailyTask({ id: 'memory-tidy', order: DAILY_ORDER.memoryTidy, run: runDailyTidy })

/** 启动每日任务的调度：稍等片刻补做错过的日子，之后每到凌晨 4 点执行 */
export const startDaily = () => runner.start()

/** 关闭窗口前停下：做到一半的任务中止，下次启动重做 */
export const stopDaily = () => runner.stop()
