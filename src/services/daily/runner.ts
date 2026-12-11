import { dueDays, nextBoundary } from './days.js'

/**
 * 每日任务的调度：每天一次、在本机完成的后台工作（整理记忆，之后还有写日记）。
 * 应用开着时在凌晨 4 点触发；没开着就在下次启动后稍等片刻补上。每项任务记下自己最近完成的那一天，
 * 开始前先取得执行权（桌面端是数据目录里的锁文件），两个窗口不会为同一天做两遍。
 * 失败的任务本次运行不再重试，下次启动时再做。
 *
 * 这里不依赖浏览器或应用状态：时钟、定时器与存储都由外面传入，便于测试。
 */

export type DailyTask = {
  id: string
  /** 执行顺序，小的在前（整理记忆排在写日记之前）；相同的按登记顺序 */
  order?: number
  /** 错过了几天时最多补做几天（从最近的往前数），默认只做最近的一天 */
  catchUp?: number
  /** day 是刚结束的那一天；被中止时抛出即可，下次启动重试 */
  run(day: string, signal: AbortSignal): Promise<void>
}

export type DailyBackend = {
  /** 各项任务最近完成的一天 */
  load(): Promise<Record<string, string>>
  /** 取得某项任务某一天的执行权：run 可以开始，done 已经做过，busy 别的窗口正在做 */
  acquire(taskId: string, day: string): Promise<'run' | 'done' | 'busy'>
  /** 交还执行权；done 为 true 时记下这一天已经完成 */
  release(taskId: string, day: string, done: boolean): Promise<void>
}

type Timer = ReturnType<typeof setTimeout>

export type DailyRunnerOptions = {
  backend: DailyBackend
  now?: () => number
  setTimer?: (run: () => void, ms: number) => Timer
  clearTimer?: (timer: Timer) => void
  /** 启动后等这么久再补做，不和启动时的读取抢资源 */
  launchDelay?: number
  /** 电脑休眠时定时器不走：每隔这么久核对一次有没有错过 4 点 */
  recheck?: number
}

export const createDailyRunner = ({
  backend,
  now = Date.now,
  setTimer = (run, ms) => setTimeout(run, ms),
  clearTimer = (timer) => clearTimeout(timer),
  launchDelay = 20_000,
  recheck = 10 * 60_000,
}: DailyRunnerOptions) => {
  const tasks: DailyTask[] = []
  /** 本次运行里失败过的「任务:日期」，不反复重试 */
  const failed = new Set<string>()
  let done: Record<string, string> = {}
  let loaded = false
  let running: Promise<void> | undefined
  let timer: Timer | undefined
  let abort = new AbortController()
  let started = false

  const ordered = () =>
    tasks
      .map((task, index) => ({ task, index }))
      .sort((a, b) => (a.task.order ?? 0) - (b.task.order ?? 0) || a.index - b.index)
      .map(({ task }) => task)

  const runOnce = async () => {
    if (!loaded) {
      done = { ...(await backend.load()) }
      loaded = true
    }
    for (const task of ordered()) {
      for (const day of dueDays(done[task.id], now(), task.catchUp)) {
        const key = `${task.id}:${day}`
        if (abort.signal.aborted) {
          return
        }
        if (failed.has(key)) {
          continue
        }
        const state = await backend.acquire(task.id, day)
        if (state === 'done') {
          done[task.id] = day
        }
        if (state !== 'run') {
          continue
        }
        let ok = false
        try {
          await task.run(day, abort.signal)
          ok = !abort.signal.aborted
        } catch (error) {
          if (!abort.signal.aborted) {
            // eslint-disable-next-line no-console
            console.error(`[daily] ${task.id} failed for ${day}`, error)
          }
        }
        if (ok) {
          done[task.id] = day
        } else {
          failed.add(key)
        }
        await backend.release(task.id, day, ok).catch(() => undefined)
      }
    }
  }

  /** 检查并执行到期的任务；同一时刻只有一轮在进行 */
  const tick = (): Promise<void> =>
    (running ??= runOnce()
      .catch((error: unknown) => {
        // eslint-disable-next-line no-console
        console.error('[daily] run failed', error)
      })
      .finally(() => {
        running = undefined
      }))

  const schedule = (wait: number) => {
    if (timer !== undefined) {
      clearTimer(timer)
    }
    timer = setTimer(() => {
      timer = undefined
      void tick().finally(() => {
        if (started) {
          // 每次都按此刻的时钟重新计算：系统时间被调整、休眠后醒来都不会错过或重复
          schedule(Math.min(Math.max(nextBoundary(now()) - now(), 0) + 1000, recheck))
        }
      })
    }, wait)
  }

  return {
    /** 登记一项每日任务；可以在启动前后任何时候登记 */
    register: (task: DailyTask) => {
      if (!tasks.some((item) => item.id === task.id)) {
        tasks.push(task)
      }
    },
    start: () => {
      if (!started) {
        started = true
        abort = new AbortController()
        schedule(launchDelay)
      }
    },
    /** 关闭窗口前调用：中止进行中的任务，没做完的留到下次启动 */
    stop: () => {
      started = false
      abort.abort()
      if (timer !== undefined) {
        clearTimer(timer)
        timer = undefined
      }
    },
    tick,
    /** 等进行中的一轮结束（测试与关闭窗口时用） */
    idle: () => running ?? Promise.resolve(),
  }
}
