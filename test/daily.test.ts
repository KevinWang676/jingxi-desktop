// 夏令时的用例需要一个有夏令时的时区：在读取任何日期之前设定（每个测试文件在独立的进程里运行）
process.env.TZ = 'America/New_York'

import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { DailyState, LOCK_STALE_MS } from '../desktop/daily.ts'
import {
  addDays,
  calendarDay,
  dayEnd,
  dayOf,
  daysBetween,
  dueDays,
  isDay,
  lastEndedDay,
  nextBoundary,
} from '../src/services/daily/days.ts'
import {
  createDailyRunner,
  type DailyBackend,
  type DailyTask,
} from '../src/services/daily/runner.ts'

const at = (year: number, month: number, date: number, hour = 0, minute = 0) =>
  new Date(year, month - 1, date, hour, minute).getTime()

test('a day ends at 04:00 local time', () => {
  assert.equal(dayOf(at(2026, 12, 5, 3, 59)), '2026-12-04')
  assert.equal(dayOf(at(2026, 12, 5, 4, 0)), '2026-12-05')
  assert.equal(dayOf(at(2026, 12, 5, 4, 1)), '2026-12-05')
  assert.equal(dayOf(at(2026, 12, 5, 23, 59)), '2026-12-05')
  assert.equal(dayOf(at(2026, 12, 6, 0, 30)), '2026-12-05')
  // 跨月、跨年
  assert.equal(dayOf(at(2027, 1, 1, 1)), '2026-12-31')
  assert.equal(dayOf(at(2026, 3, 1, 2)), '2026-02-28')
  assert.equal(calendarDay(at(2027, 1, 1, 1)), '2027-01-01')
  assert.equal(dayEnd('2026-12-05'), at(2026, 12, 6, 4))
  assert.equal(nextBoundary(at(2026, 12, 5, 3, 59)), at(2026, 12, 5, 4))
  assert.equal(nextBoundary(at(2026, 12, 5, 4, 1)), at(2026, 12, 6, 4))
  assert.equal(lastEndedDay(at(2026, 12, 5, 3, 59)), '2026-12-03')
  assert.equal(lastEndedDay(at(2026, 12, 5, 4, 1)), '2026-12-04')
})

test('date arithmetic survives daylight-saving changes', () => {
  // 2026-03-08 02:00 拨快一小时（这一天只有 23 小时）；2026-11-01 02:00 拨慢一小时（25 小时）
  assert.equal(new Date(at(2026, 3, 8, 12)).getTimezoneOffset(), 240)
  assert.equal(new Date(at(2026, 3, 7, 12)).getTimezoneOffset(), 300)
  assert.equal(addDays('2026-03-07', 1), '2026-03-08')
  assert.equal(addDays('2026-03-08', 1), '2026-03-09')
  assert.equal(addDays('2026-11-01', 1), '2026-11-02')
  assert.equal(addDays('2026-11-02', -1), '2026-11-01')
  assert.equal(addDays('2026-12-31', 1), '2027-01-01')
  assert.equal(addDays('2028-02-28', 1), '2028-02-29')
  assert.equal(daysBetween('2026-03-07', '2026-03-09'), 2)
  assert.equal(daysBetween('2026-10-31', '2026-11-02'), 2)
  assert.equal(daysBetween('2026-12-05', '2026-11-30'), -5)
  // 切换当天，4 点的边界仍然落在日历上的那一天
  assert.equal(dayOf(at(2026, 3, 8, 3, 30)), '2026-03-07')
  assert.equal(dayOf(at(2026, 3, 8, 4)), '2026-03-08')
  assert.equal(dayEnd('2026-03-07'), at(2026, 3, 8, 4))
  // 拨快的那一天，从这个 4 点到下一个 4 点只有 23 小时；拨慢的那一天有 25 小时
  assert.equal(dayEnd('2026-03-08') - dayEnd('2026-03-07'), 24 * 3_600_000)
  assert.equal(dayEnd('2026-03-07') - dayEnd('2026-03-06'), 23 * 3_600_000)
  assert.equal(dayEnd('2026-10-31') - dayEnd('2026-10-30'), 25 * 3_600_000)
  // 拨慢时 1 点出现两次：两次都还算前一天
  const firstOne = at(2026, 11, 1, 0, 30) + 3_600_000
  assert.equal(dayOf(firstOne), '2026-10-31')
  assert.equal(dayOf(firstOne + 3_600_000), '2026-10-31')
  assert.equal(isDay('2026-12-05'), true)
  assert.equal(isDay('2026-02-30'), false)
  assert.equal(isDay('2026-13-01'), false)
  assert.equal(isDay('12/05/2026'), false)
  assert.equal(isDay(20261205), false)
})

test('dueDays lists what is still to do and tolerates clock changes', () => {
  // 3:59 启动：昨天（12-04）还没结束，要做的是 12-03；4:01 启动：要做的是 12-04
  assert.deepEqual(dueDays('2026-12-02', at(2026, 12, 5, 3, 59)), ['2026-12-03'])
  assert.deepEqual(dueDays('2026-12-03', at(2026, 12, 5, 3, 59)), [])
  assert.deepEqual(dueDays('2026-12-03', at(2026, 12, 5, 4, 1)), ['2026-12-04'])
  assert.deepEqual(dueDays('2026-12-04', at(2026, 12, 5, 4, 1)), [])
  // 第一次运行：只做最近结束的那一天
  assert.deepEqual(dueDays(undefined, at(2026, 12, 5, 10)), ['2026-12-04'])
  // 很久没开：默认只做最近的一天；允许补做时最多补 max 天，更早的空着
  assert.deepEqual(dueDays('2026-11-20', at(2026, 12, 5, 10)), ['2026-12-04'])
  assert.deepEqual(dueDays('2026-11-20', at(2026, 12, 5, 10), 3), [
    '2026-12-02',
    '2026-12-03',
    '2026-12-04',
  ])
  assert.deepEqual(dueDays('2026-12-03', at(2026, 12, 5, 10), 3), ['2026-12-04'])
  // 系统时间被往回拨：上次完成的日子在「未来」，什么都不做
  assert.deepEqual(dueDays('2026-12-10', at(2026, 12, 5, 10), 3), [])
})

/** 内存里的完成记录与锁，可以让两个调度器共用（模拟两个窗口） */
const memoryBackend = (done: Record<string, string> = {}) => {
  const busy = new Set<string>()
  const log: string[] = []
  const backend: DailyBackend = {
    load: async () => ({ ...done }),
    acquire: async (taskId, day) => {
      if (done[taskId] !== undefined && done[taskId] >= day) {
        return 'done'
      }
      if (busy.has(taskId)) {
        return 'busy'
      }
      busy.add(taskId)
      log.push(`acquire ${taskId} ${day}`)
      return 'run'
    },
    release: async (taskId, day, ok) => {
      busy.delete(taskId)
      if (ok) {
        done[taskId] = day
      }
      log.push(`release ${taskId} ${day} ${ok}`)
    },
  }
  return { backend, done, log }
}

/** 手动推进的时钟与定时器 */
const clock = (start: number) => {
  let now = start
  let timers: { at: number; run: () => void; id: number }[] = []
  let next = 0
  return {
    now: () => now,
    setTimer: (run: () => void, ms: number) => {
      const id = ++next
      timers.push({ at: now + ms, run, id })
      return id as unknown as ReturnType<typeof setTimeout>
    },
    clearTimer: (timer: ReturnType<typeof setTimeout>) => {
      timers = timers.filter((item) => item.id !== (timer as unknown as number))
    },
    /** 把时间推进到 target，途中到期的定时器依次触发，并等它们引起的异步工作结束 */
    advanceTo: async (target: number, settle: () => Promise<void>) => {
      for (;;) {
        const due = timers.filter((item) => item.at <= target).sort((a, b) => a.at - b.at)[0]
        if (!due) {
          break
        }
        timers = timers.filter((item) => item !== due)
        now = Math.max(now, due.at)
        due.run()
        await new Promise((resolve) => setImmediate(resolve))
        await settle()
        await new Promise((resolve) => setImmediate(resolve))
      }
      now = target
    },
    pending: () => timers.length,
  }
}

test('tasks run in order after launch and again at each 04:00 while the app stays open', async () => {
  const time = clock(at(2026, 12, 5, 22))
  const { backend, done } = memoryBackend()
  const runs: string[] = []
  const runner = createDailyRunner({ backend, ...time, launchDelay: 20_000 })
  const task = (id: string, order: number): DailyTask => ({
    id,
    order,
    run: async (day) => {
      runs.push(`${id} ${day}`)
    },
  })
  // 登记顺序与执行顺序无关：整理记忆排在日记之前
  runner.register(task('diary', 20))
  runner.register(task('memory-tidy', 10))
  runner.register(task('memory-tidy', 10))
  runner.start()
  runner.start()
  await time.advanceTo(at(2026, 12, 5, 22) + 19_000, runner.idle)
  assert.deepEqual(runs, [])
  // 启动后稍等片刻，补做最近结束的一天
  await time.advanceTo(at(2026, 12, 5, 22, 1), runner.idle)
  assert.deepEqual(runs, ['memory-tidy 2026-12-04', 'diary 2026-12-04'])
  // 之后的定时核对不会重复执行
  await time.advanceTo(at(2026, 12, 6, 3, 59), runner.idle)
  assert.equal(runs.length, 2)
  // 应用一直开着：每到 4 点各做一次
  await time.advanceTo(at(2026, 12, 6, 4, 1), runner.idle)
  assert.deepEqual(runs.slice(2), ['memory-tidy 2026-12-05', 'diary 2026-12-05'])
  await time.advanceTo(at(2026, 12, 8, 12), runner.idle)
  assert.deepEqual(runs.slice(4), [
    'memory-tidy 2026-12-06',
    'diary 2026-12-06',
    'memory-tidy 2026-12-07',
    'diary 2026-12-07',
  ])
  assert.deepEqual(done, { 'memory-tidy': '2026-12-07', diary: '2026-12-07' })
  runner.stop()
  assert.equal(time.pending(), 0)
})

test("a computer asleep across several days catches up once, within each task's limit", async () => {
  const time = clock(at(2026, 12, 1, 10))
  const { backend } = memoryBackend({ tidy: '2026-11-30', diary: '2026-11-30' })
  const runs: string[] = []
  const runner = createDailyRunner({ backend, ...time })
  runner.register({ id: 'tidy', order: 1, run: async (day) => void runs.push(`tidy ${day}`) })
  runner.register({
    id: 'diary',
    order: 2,
    catchUp: 3,
    run: async (day) => void runs.push(`diary ${day}`),
  })
  runner.start()
  await time.advanceTo(at(2026, 12, 1, 10, 5), runner.idle)
  assert.deepEqual(runs, [])
  // 休眠了五天：定时器没有走，醒来时时钟直接跳到 12 月 6 日
  await runner.tick()
  assert.deepEqual(runs, [])
  const awake = clock(at(2026, 12, 6, 9))
  const later = createDailyRunner({ backend, ...awake })
  later.register({ id: 'tidy', order: 1, run: async (day) => void runs.push(`tidy ${day}`) })
  later.register({
    id: 'diary',
    order: 2,
    catchUp: 3,
    run: async (day) => void runs.push(`diary ${day}`),
  })
  await later.tick()
  // 整理只做最近的一天；日记最多补三天，更早的空着
  assert.deepEqual(runs, [
    'tidy 2026-12-05',
    'diary 2026-12-03',
    'diary 2026-12-04',
    'diary 2026-12-05',
  ])
  await later.tick()
  assert.equal(runs.length, 4)
  runner.stop()
})

test('a failed task is not retried in the same run but is retried after a restart', async () => {
  const time = clock(at(2026, 12, 5, 10))
  const { backend, done, log } = memoryBackend()
  let attempts = 0
  const flaky: DailyTask = {
    id: 'memory-tidy',
    run: async () => {
      attempts += 1
      if (attempts === 1) {
        throw new Error('network down')
      }
    },
  }
  const errors = console.error
  console.error = () => {}
  try {
    const first = createDailyRunner({ backend, ...time })
    first.register(flaky)
    await first.tick()
    await first.tick()
    assert.equal(attempts, 1)
    assert.deepEqual(done, {})
    // 失败后交还了执行权，没有记为完成
    assert.deepEqual(log, [
      'acquire memory-tidy 2026-12-04',
      'release memory-tidy 2026-12-04 false',
    ])
    // 下次启动：重试成功
    const second = createDailyRunner({ backend, ...time })
    second.register(flaky)
    await second.tick()
    assert.equal(attempts, 2)
    assert.deepEqual(done, { 'memory-tidy': '2026-12-04' })
  } finally {
    console.error = errors
  }
})

test('two windows never run the same task for the same day, and a stopped run counts as unfinished', async () => {
  const time = clock(at(2026, 12, 5, 10))
  const { backend, done } = memoryBackend()
  let release: () => void = () => {}
  let started = 0
  const slow: DailyTask = {
    id: 'memory-tidy',
    run: () =>
      new Promise<void>((resolve) => {
        started += 1
        release = resolve
      }),
  }
  const a = createDailyRunner({ backend, ...time })
  const b = createDailyRunner({ backend, ...time })
  a.register(slow)
  b.register(slow)
  const first = a.tick()
  await new Promise((resolve) => setImmediate(resolve))
  // 第一个窗口正在做：第二个窗口取不到执行权
  await b.tick()
  assert.equal(started, 1)
  release()
  await first
  assert.deepEqual(done, { 'memory-tidy': '2026-12-04' })
  // 做完之后，第二个窗口再核对也不会重做
  await b.tick()
  assert.equal(started, 1)

  // 关闭窗口时中止：不算完成，下次启动重做
  const other = memoryBackend()
  const c = createDailyRunner({ backend: other.backend, ...time })
  c.register({
    id: 'memory-tidy',
    run: (_day, signal) =>
      new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')))
      }),
  })
  c.start()
  const running = c.tick()
  await new Promise((resolve) => setImmediate(resolve))
  c.stop()
  await running
  assert.deepEqual(other.done, {})
  assert.equal(other.log.at(-1), 'release memory-tidy 2026-12-04 false')
})

// ---------- 数据目录里的锁文件 ----------

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'jingxi-daily-'))

test('the lock file lets only one instance run a task and records completed days', async () => {
  const root = await tmp()
  // 两个应用实例共用一个数据目录
  const a = new DailyState(root, process.pid)
  const b = new DailyState(root, process.pid)
  assert.deepEqual(await a.load(), {})
  assert.equal(await a.acquire('memory-tidy', '2026-12-04'), 'run')
  assert.equal(await b.acquire('memory-tidy', '2026-12-04'), 'busy')
  // 另一项任务不受影响
  assert.equal(await b.acquire('diary', '2026-12-04'), 'run')
  await a.release('memory-tidy', '2026-12-04', true)
  assert.equal(await b.acquire('memory-tidy', '2026-12-04'), 'done')
  assert.equal(await b.acquire('memory-tidy', '2026-12-03'), 'done')
  assert.equal(await b.acquire('memory-tidy', '2026-12-05'), 'run')
  // 失败：交还执行权，但不记为完成
  await b.release('memory-tidy', '2026-12-05', false)
  await b.release('diary', '2026-12-04', false)
  assert.deepEqual(await new DailyState(root).load(), { 'memory-tidy': '2026-12-04' })
  assert.equal(await a.acquire('memory-tidy', '2026-12-05'), 'run')
  await a.release('memory-tidy', '2026-12-05', true)
  // 完成记录不会被更早的日子覆盖
  await a.release('memory-tidy', '2026-12-01', true)
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'daily.json'), 'utf8')), {
    done: { 'memory-tidy': '2026-12-05' },
  })
  assert.deepEqual(await fs.readdir(path.join(root, '.locks')), [])
  await assert.rejects(a.acquire('../escape', '2026-12-05'))
  await assert.rejects(a.acquire('memory-tidy', 'yesterday'))
})

test('a lock left by a dead process or held too long can be taken over', async () => {
  const root = await tmp()
  const state = new DailyState(root)
  const lock = path.join(root, '.locks', 'memory-tidy.lock')
  await fs.mkdir(path.dirname(lock), { recursive: true })
  const now = Date.now()
  // 持有锁的进程已经不在了（应用崩溃）
  await fs.writeFile(lock, JSON.stringify({ day: '2026-12-04', pid: 2 ** 22 + 12345, at: now }))
  assert.equal(await state.acquire('memory-tidy', '2026-12-04', now), 'run')
  await state.release('memory-tidy', '2026-12-04', false)
  // 进程还在，但锁放了太久
  await fs.writeFile(
    lock,
    JSON.stringify({ day: '2026-12-04', pid: process.pid, at: now - LOCK_STALE_MS - 1 })
  )
  assert.equal(await state.acquire('memory-tidy', '2026-12-04', now), 'run')
  await state.release('memory-tidy', '2026-12-04', false)
  // 进程还在、锁也新：不能抢
  await fs.writeFile(lock, JSON.stringify({ day: '2026-12-04', pid: process.pid, at: now }))
  assert.equal(
    await new DailyState(root, 999_999).acquire('memory-tidy', '2026-12-04', now),
    'busy'
  )
  // 别人的锁不会被自己的 release 删掉
  await new DailyState(root, 999_999).release('memory-tidy', '2026-12-04', false)
  assert.equal(await state.acquire('memory-tidy', '2026-12-04', now), 'busy')
  // 损坏的锁文件与完成记录不会卡住任务
  await fs.writeFile(lock, 'not json')
  await fs.writeFile(path.join(root, 'daily.json'), '{broken')
  assert.equal(await state.acquire('memory-tidy', '2026-12-04', now), 'run')
})
