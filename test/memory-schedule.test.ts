import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { cursorIndex, pendingPairs } from '../src/services/chat/memoryRounds.ts'
import type { AssistantMessage, Message, Session, UserMessage } from '../src/services/chat/types.ts'
import {
  caseInput,
  caseItems,
  checkCase,
  runCase,
  type MemoryCase,
} from '../src/services/memory/cases.ts'
import { buildExtractionPrompt } from '../src/services/memory/extract.ts'
import {
  afterFailure,
  createExtractionScheduler,
  failureKind,
  IDLE_MS,
  MAX_FLAKY,
  nextQuotaReset,
  notBefore,
  readJob,
  ROUNDS_LIMIT,
  type ExtractionReason,
} from '../src/services/memory/schedule.ts'

// ---------- 什么时候提炼 ----------

const scheduler = () => {
  const runs: [string, ExtractionReason][] = []
  return {
    runs,
    schedule: createExtractionScheduler({ run: (id, reason) => runs.push([id, reason]) }),
  }
}

test('extraction waits for three quiet minutes and restarts the wait on every reply', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { runs, schedule } = scheduler()
  assert.equal(IDLE_MS, 3 * 60_000)
  schedule.note('a', { asked: false, rounds: 1 })
  t.mock.timers.tick(IDLE_MS - 1)
  assert.deepEqual(runs, [])
  // 又聊了一轮：重新计时
  schedule.note('a', { asked: false, rounds: 2 })
  t.mock.timers.tick(IDLE_MS - 1)
  assert.deepEqual(runs, [])
  assert.deepEqual(schedule.waiting(), ['a'])
  t.mock.timers.tick(1)
  assert.deepEqual(runs, [['a', 'idle']])
  assert.deepEqual(schedule.waiting(), [])
  // 之后没有新的回答就不再触发
  t.mock.timers.tick(IDLE_MS * 3)
  assert.equal(runs.length, 1)
})

test('an explicit request or ten pending rounds run at once', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { runs, schedule } = scheduler()
  schedule.note('a', { asked: false, rounds: 3 })
  schedule.note('a', { asked: true, rounds: 4 })
  assert.deepEqual(runs, [['a', 'asked']])
  // 立刻提炼之后不再留着安静计时
  t.mock.timers.tick(IDLE_MS)
  assert.equal(runs.length, 1)
  assert.equal(ROUNDS_LIMIT, 10)
  schedule.note('b', { asked: false, rounds: ROUNDS_LIMIT - 1 })
  assert.equal(runs.length, 1)
  schedule.note('b', { asked: false, rounds: ROUNDS_LIMIT })
  assert.deepEqual(runs[1], ['b', 'rounds'])
  t.mock.timers.tick(IDLE_MS)
  assert.equal(runs.length, 2)
})

test('leaving a chat runs what it has pending; typing again postpones; cancel and clear drop the wait', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { runs, schedule } = scheduler()
  schedule.note('a', { asked: false, rounds: 1 })
  schedule.note('b', { asked: false, rounds: 1 })
  // 离开的对话没有待提炼的内容：什么都不做
  schedule.leave('z')
  schedule.leave('a')
  assert.deepEqual(runs, [['a', 'leave']])
  schedule.leave('a')
  assert.equal(runs.length, 1)
  // 用户又发了一条消息：对话还没停，重新计时；没在等的对话不受影响
  t.mock.timers.tick(IDLE_MS - 10)
  schedule.touch('b')
  schedule.touch('z')
  t.mock.timers.tick(IDLE_MS - 10)
  assert.equal(runs.length, 1)
  t.mock.timers.tick(10)
  assert.deepEqual(runs[1], ['b', 'idle'])
  schedule.note('c', { asked: false, rounds: 1 })
  schedule.note('d', { asked: false, rounds: 1 })
  schedule.cancel('c')
  assert.deepEqual(schedule.waiting(), ['d'])
  schedule.clear()
  t.mock.timers.tick(IDLE_MS * 2)
  assert.equal(runs.length, 2)
  // 可以缩短等待（开发与测试用）
  const quick = createExtractionScheduler({
    idleMs: 500,
    run: (id, reason) => runs.push([id, reason]),
  })
  quick.note('e', { asked: false, rounds: 1 })
  t.mock.timers.tick(500)
  assert.deepEqual(runs[2], ['e', 'idle'])
})

// ---------- 失败之后 ----------

test('each kind of failure maps to its own way of waiting', () => {
  const kinds = {
    contentFiltered: 'rejected',
    tooLarge: 'rejected',
    rateLimited: 'busy',
    serverBusy: 'busy',
    network: 'busy',
    quotaExceeded: 'quota',
    dailyCapacity: 'quota',
    insufficientBalance: 'quota',
    unauthorized: 'key',
    keyDisabled: 'key',
    other: 'flaky',
    unreadable: 'flaky',
  } as const
  for (const [condition, kind] of Object.entries(kinds)) {
    assert.equal(failureKind(condition as keyof typeof kinds), kind, condition)
  }
})

test('after a failure: skip what was filtered, back off when busy, wait for the quota or the key', () => {
  const now = Date.UTC(2026, 11, 8, 10) // 北京时间 18:00
  const minute = 60_000
  // 内容审核拦下：重发还会被拦，立刻跳过
  assert.deepEqual(afterFailure({}, 'rejected', now), { skip: true })
  // 读不出来：1、2 分钟后再试，第三次跳过
  assert.deepEqual(afterFailure({}, 'flaky', now), {
    skip: false,
    job: { failures: 1, retryAt: now + minute },
  })
  assert.deepEqual(afterFailure({ failures: 1 }, 'flaky', now), {
    skip: false,
    job: { failures: 2, retryAt: now + 2 * minute },
  })
  assert.equal(MAX_FLAKY, 3)
  assert.deepEqual(afterFailure({ failures: 2 }, 'flaky', now), { skip: true })
  // 服务忙：翻倍等待，最长一小时，不跳过；服务端建议更久时按它的
  const busy = (failures: number, retryAfter?: number) =>
    afterFailure({ failures }, 'busy', now, retryAfter)
  assert.deepEqual(busy(0), { skip: false, job: { failures: 1, retryAt: now + minute } })
  assert.deepEqual(busy(3), { skip: false, job: { failures: 4, retryAt: now + 8 * minute } })
  assert.deepEqual(busy(20), { skip: false, job: { failures: 21, retryAt: now + 60 * minute } })
  assert.deepEqual(busy(0, 5 * minute), {
    skip: false,
    job: { failures: 1, retryAt: now + 5 * minute },
  })
  // 额度用完：等到北京时间 0 点（或一次顺利的回答）
  const midnight = Date.UTC(2026, 11, 8, 16)
  assert.equal(nextQuotaReset(now), midnight)
  assert.equal(nextQuotaReset(midnight), midnight + 86_400_000)
  assert.deepEqual(afterFailure({}, 'quota', now), {
    skip: false,
    job: { failures: 1, retryAt: midnight, held: true },
  })
  // 密钥的问题：只等一次顺利的回答
  const key = afterFailure({}, 'key', now)
  assert.deepEqual(key, { skip: false, job: { failures: 1, held: true } })
  assert.equal(notBefore(key.skip ? undefined : key.job), Number.POSITIVE_INFINITY)
  assert.equal(notBefore({ failures: 1, retryAt: midnight, held: true }), midnight)
  assert.equal(notBefore({}), 0)
  assert.equal(notBefore(undefined), 0)
  // 存下来的状态读回来；结构不对的字段丢弃
  assert.deepEqual(readJob({ failures: 2, retryAt: midnight, held: true }), {
    failures: 2,
    retryAt: midnight,
    held: true,
  })
  assert.deepEqual(readJob({ failures: -1, retryAt: 'soon', held: 'yes' }), {})
  assert.deepEqual(readJob(null), {})
})

test('a chat waiting to retry is not hurried by new replies, typing or leaving', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let clock = 1_000_000
  const tick = (ms: number) => {
    clock += ms
    t.mock.timers.tick(ms)
  }
  const runs: [string, ExtractionReason][] = []
  const schedule = createExtractionScheduler({
    run: (id, reason) => runs.push([id, reason]),
    now: () => clock,
  })
  const retryAt = clock + 4 * 60_000
  schedule.later('a', retryAt)
  // 没到点：攒够轮数、明确要求、打字、离开，都不提前
  schedule.note('a', { asked: false, rounds: ROUNDS_LIMIT, notBefore: retryAt })
  schedule.note('a', { asked: true, rounds: 1, notBefore: retryAt })
  schedule.touch('a')
  schedule.leave('a')
  tick(IDLE_MS)
  assert.deepEqual(runs, [])
  tick(60_000)
  assert.deepEqual(runs, [['a', 'retry']])
  // 到点之后照常
  schedule.note('a', { asked: true, rounds: 1, notBefore: retryAt })
  assert.deepEqual(runs[1], ['a', 'asked'])
  // 等一次顺利的回答（额度或密钥）：取消原来的等待，不安排任何请求
  schedule.note('b', { asked: false, rounds: 1 })
  assert.deepEqual(schedule.waiting(), ['b'])
  schedule.note('b', { asked: true, rounds: 5, notBefore: Number.POSITIVE_INFINITY })
  assert.deepEqual(schedule.waiting(), [])
  tick(IDLE_MS * 10)
  assert.equal(runs.length, 2)
  // 等着重试的对话，新的一轮不会把它换回「安静三分钟」
  schedule.later('c', clock + 30 * 60_000)
  schedule.note('c', { asked: false, rounds: 1 })
  tick(IDLE_MS)
  assert.equal(runs.length, 2)
  tick(30 * 60_000)
  assert.deepEqual(runs[2], ['c', 'retry'])
})

// ---------- 哪些轮次还没提炼 ----------

const user = (id: string, parentId: string | null): UserMessage => ({
  id,
  role: 'user',
  content: id,
  files: [],
  createdAt: 0,
  parentId,
})

const reply = (
  id: string,
  parentId: string,
  status: AssistantMessage['status'] = 'done'
): AssistantMessage => ({
  id,
  role: 'assistant',
  createdAt: 0,
  model: null,
  prefix: true,
  status,
  blocks: [{ type: 'text', text: `answer ${id}` }],
  parentId,
})

const session = (messages: Message[], memoryCursor?: string): Session => ({
  id: 's',
  title: '',
  createdAt: 0,
  updatedAt: 0,
  messages,
  rootMessageId: messages[0]?.id ?? null,
  ...(memoryCursor === undefined ? {} : { memoryCursor }),
})

test('pending rounds are everything after the cursor on the visible branch', () => {
  const path = [
    user('q1', null),
    reply('a1', 'q1'),
    user('q2', 'a1'),
    reply('a2', 'q2'),
    user('q3', 'a2'),
    reply('a3', 'q3', 'stopped'),
    user('q4', 'a3'),
    reply('a4', 'q4', 'error'),
  ]
  const ids = (list: { pair: [UserMessage, AssistantMessage] }[]) =>
    list.map(({ pair }) => pair[0].id)
  // 从未处理过：全部（出错的回答不算一轮）
  const fresh = pendingPairs(session(path), path)
  assert.deepEqual(ids(fresh.pending), ['q1', 'q2', 'q3'])
  assert.deepEqual(fresh.context, [])
  // 处理到 a1：之后的两轮待处理，紧挨在前面的一轮作为上下文
  const later = pendingPairs(session(path, 'a1'), path)
  assert.deepEqual(ids(later.pending), ['q2', 'q3'])
  assert.deepEqual(ids(later.context), ['q1'])
  assert.deepEqual(ids(pendingPairs(session(path, 'a3'), path).context), ['q2', 'q3'])
  assert.deepEqual(pendingPairs(session(path, 'a3'), path).pending, [])
})

test('a cursor on another branch falls back to where the branches meet', () => {
  // q2 重新生成过：a2 是旧版本（已经处理过），当前显示的是 a2b，之后又聊了 q3
  const messages = [
    user('q1', null),
    reply('a1', 'q1'),
    user('q2', 'a1'),
    reply('a2', 'q2'),
    reply('a2b', 'q2'),
    user('q3', 'a2b'),
    reply('a3', 'q3'),
  ]
  const path = messages.filter((message) => message.id !== 'a2')
  const current = session(messages, 'a2')
  // 交汇在 q2：这条提问已经处理过，只有 q3 是新的
  assert.equal(cursorIndex(current, path), 2)
  assert.deepEqual(
    pendingPairs(current, path).pending.map(({ pair }) => pair[0].id),
    ['q3']
  )
  // 游标指向已经不存在的消息：按从未处理过
  assert.equal(cursorIndex(session(messages, 'gone'), path), -1)
})

test('rounds sent while automatic memory was off are never learned after it is turned back on', () => {
  const at = (message: UserMessage, createdAt: number) => ({ ...message, createdAt })
  const path = [
    at(user('q1', null), 100),
    reply('a1', 'q1'),
    at(user('q2', 'a1'), 200),
    reply('a2', 'q2'),
    at(user('q3', 'a2'), 300),
    reply('a3', 'q3'),
  ]
  const ids = (list: { pair: [UserMessage, AssistantMessage] }[]) =>
    list.map(({ pair }) => pair[0].id)
  // 在 250 打开：之前说的既不提炼，也不作上下文
  const since = pendingPairs(session(path), path, 2, 250)
  assert.deepEqual(ids(since.pending), ['q3'])
  assert.deepEqual(since.context, [])
  // 不传时照旧
  assert.deepEqual(ids(pendingPairs(session(path), path).pending), ['q1', 'q2', 'q3'])
})

// ---------- 回归用例：用手写的「录制输出」检验判定逻辑 ----------

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/memory-cases')
const cases: MemoryCase[] = readdirSync(dir)
  .filter((name) => name.endsWith('.json'))
  .sort()
  .map((name) => JSON.parse(readFileSync(path.join(dir, name), 'utf8')) as MemoryCase)

test('the regression set covers the situations the memory prompt must handle', () => {
  assert.ok(cases.length >= 20)
  assert.equal(new Set(cases.map((item) => item.id)).size, cases.length)
  for (const item of cases) {
    // 每个用例都能拼出与应用里相同的提炼请求
    const prompt = buildExtractionPrompt(caseInput(item))
    assert.ok(prompt.user.includes(item.rounds[0].user.slice(0, 20)), item.id)
    assert.ok(item.recorded?.pass, `${item.id} 缺少录制输出`)
  }
  // 故事模式与关闭共享的用例里，交给模型的记忆不含「关于你」
  const story = cases.find((item) => item.id === '07-story-isolation') as MemoryCase
  assert.equal(caseItems(story).length, 1)
  assert.match(buildExtractionPrompt(caseInput(story)).user, /<已有记忆>\n（暂无）/)
  const sealed = cases.find((item) => item.id === '17-sharing-off') as MemoryCase
  assert.doesNotMatch(buildExtractionPrompt(caseInput(sealed)).user, /小宁/)
})

for (const item of cases) {
  test(`memory case ${item.id}: recorded outputs are judged correctly`, () => {
    const good = checkCase(item, runCase(item, item.recorded?.pass ?? ''))
    assert.deepEqual(good.failures, [])
    assert.equal(good.pass, true)
    if (item.recorded?.fail !== undefined) {
      const bad = checkCase(item, runCase(item, item.recorded.fail))
      assert.equal(bad.pass, false, '应当不通过的输出被判为通过')
      assert.ok(bad.failures.length > 0)
    }
    // 无法解析的输出一律不通过
    assert.equal(checkCase(item, runCase(item, '我想想……')).pass, false)
  })
}

test('scope rules are enforced by code even when the model gets them wrong', () => {
  const byId = (id: string) => cases.find((item) => item.id === id) as MemoryCase
  // 故事模式：模型说「现实、共享」，结果仍然只在角色名下
  const story = runCase(byId('07-story-isolation'), byId('07-story-isolation').recorded?.pass ?? '')
  assert.ok(story.changes.length > 0)
  assert.ok(
    story.items.filter((entry) => entry.id.startsWith('n')).every((entry) => entry.scope === 'gojo')
  )
  // 敏感内容：模型说共享，结果留在听到它的角色那里
  const secret = runCase(byId('05-sensitive'), byId('05-sensitive').recorded?.pass ?? '')
  assert.deepEqual(
    secret.items.map((entry) => [entry.scope, entry.sensitive]),
    [['jingxi', true]]
  )
  // 用户写下的条目：模型要改写，结果是待确认 + 另记一条
  const locked = runCase(
    byId('19-protected-conflict'),
    byId('19-protected-conflict').recorded?.pass ?? ''
  )
  assert.deepEqual(
    locked.items.map((entry) => [entry.id, entry.status, entry.origin]),
    [
      ['e1', 'unsure', 'user'],
      ['n1', 'active', 'auto'],
    ]
  )
})
