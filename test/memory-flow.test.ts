// 记忆模块与模型服务之间的来回：给它一个假的桌面桥接（memory.json 与模型请求都在内存里），
// 模型的回答按顺序从 replies 里取。不连真实的服务。
const storage = new Map<string, string>()
const encoder = new TextEncoder()

type Reply = { status: number; body: unknown }
const replies: (Reply | ((request: Record<string, unknown>) => Reply))[] = []
const requests: Record<string, unknown>[] = []
const disk: { json?: string; aside: string[]; failAside: boolean } = {
  // 写到一半的文件：读不出来
  json: '{"version":2,"items":[{"id":"m1","text":"用户叫小宁"',
  aside: [],
  failAside: true,
}

Object.assign(globalThis, {
  window: {
    desktop: {
      initialSecrets: ['jingxi'],
      memory: {
        load: async () => disk.json,
        save: async (json: string) => {
          disk.json = json
        },
        setAside: async (stamp: string) => {
          if (disk.failAside) {
            throw new Error('EACCES')
          }
          disk.aside.push(`${stamp}:${disk.json}`)
          disk.json = undefined
        },
      },
      net: {
        request: async (
          _id: string,
          spec: { body?: string },
          onChunk: (chunk: Uint8Array) => void,
          onEnd: () => void
        ) => {
          const request = JSON.parse(spec.body ?? '{}') as Record<string, unknown>
          requests.push(request)
          const next = replies.shift()
          if (next === undefined) {
            throw new Error('unexpected request')
          }
          const { status, body } = typeof next === 'function' ? next(request) : next
          onChunk(encoder.encode(JSON.stringify(body)))
          onEnd()
          return { status, statusText: '', contentType: 'application/json' }
        },
        abort: () => {},
      },
    },
  },
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
    key: (index: number) => [...storage.keys()][index] ?? null,
    get length() {
      return storage.size
    },
  },
})

import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

const memory = await import('../src/services/memory/store.ts')
const { printOf, SHARED, SHARED_CAP } = await import('../src/services/memory/core.ts')
const { EXTRACTION_MAX_TOKENS, UnreadableExtraction } =
  await import('../src/services/memory/extract.ts')
const { TIDY_MAX_TOKENS } = await import('../src/services/memory/tidy.ts')
const { failureKind } = await import('../src/services/memory/schedule.ts')
const { classifyApiError } = await import('../src/services/api/errors.ts')
const { addDays, dayOf } = await import('../src/services/daily/days.ts')
const { useSettings } = await import('../src/services/settings.ts')

type MemoryItem = import('../src/services/memory/core.ts').MemoryItem

const NOW = new Date(2026, 11, 5, 12).getTime()
const DAY = 86_400_000

useSettings.setState({ locale: 'zh-CN' })

/** 对话那边被要求作废的摘要 */
const forgotSummaries: (string[] | 'all')[] = []
memory.provideChats({
  recentChats: () => [],
  isIncognito: () => false,
  characterOf: () => undefined,
  titleOf: () => undefined,
  forgetSummaries: (ids) => void forgotSummaries.push(ids),
})

const answer = (content: unknown): Reply => ({
  status: 200,
  body: {
    choices: [
      {
        message: {
          role: 'assistant',
          content: typeof content === 'string' ? content : JSON.stringify(content),
        },
      },
    ],
  },
})
const failure = (status: number, code: string): Reply => ({
  status,
  body: { error: { code, message: code } },
})

const quiet = (t: TestContext, now = NOW) => {
  t.mock.timers.enable({ apis: ['Date'], now })
  t.mock.method(console, 'warn', () => {})
  t.mock.method(console, 'error', () => {})
}

const state = () => memory.useMemory.getState()
const texts = (scope?: string) =>
  state()
    .items.filter((item) => scope === undefined || item.scope === scope)
    .map((item) => item.text)
const learn = (sessionId: string, user: string, extra: { asked?: boolean } = {}) =>
  memory.learnFromRounds([{ user, assistant: '', at: Date.now() }], new AbortController().signal, {
    characterId: 'jingxi',
    sessionId,
    ...extra,
  })

test('a memory file that cannot be read is set aside before anything new is saved', async (t) => {
  quiet(t)
  const corrupt = disk.json
  // 挪不动：这次不用记忆，原文件原封不动
  await memory.initMemory()
  assert.equal(state().ready, false)
  assert.equal(disk.json, corrupt)
  await assert.rejects(learn('s0', '你好'), /not loaded/)
  assert.equal(requests.length, 0)
  // 挪得动：带时间的文件名，之后从空记忆开始
  disk.failAside = false
  await memory.initMemory()
  assert.equal(state().ready, true)
  assert.deepEqual(state().items, [])
  assert.deepEqual(disk.aside, [`20261205-120000:${corrupt}`])
  assert.equal(memory.addMemory('用户叫小宁'), null)
  await memory.flushMemory()
  assert.match(disk.json ?? '', /用户叫小宁/)
  assert.deepEqual(disk.aside, [`20261205-120000:${corrupt}`])
  memory.clearMemory()
  forgotSummaries.length = 0
  memory.useMemory.setState({ forgotten: [] })
})

test('extraction runs without thinking, with a token cap, and records where a memory came from', async (t) => {
  quiet(t)
  replies.push(
    answer({
      ops: [{ op: 'add', text: '用户住在杭州', real: true, scope: 'shared', kind: 'basic' }],
      summary: '用户说自己住在杭州。',
    })
  )
  const result = await learn('s1', '我住在杭州')
  const [request] = requests.splice(0)
  assert.equal(request.max_tokens, EXTRACTION_MAX_TOKENS)
  assert.equal(EXTRACTION_MAX_TOKENS, 3072)
  assert.deepEqual(request.chat_template_kwargs, { enable_thinking: false })
  assert.equal(request.temperature, 0.3)
  // 对话的时间标在用户说的话前面
  const user = (request.messages as { content: string }[])[1].content
  assert.match(user, /\[2026-12-05 周六 12:00\] 用户: 我住在杭州/)
  assert.equal(result.summary, '用户说自己住在杭州。')
  assert.deepEqual(
    state().items.map((item) => [item.text, item.scope, item.sources]),
    [['用户住在杭州', SHARED, ['s1']]]
  )
})

test('a deleted memory leaves a fingerprint, drops the summaries it may hide in, and can be undone', async (t) => {
  quiet(t)
  const id = state().items[0].id
  const removed = memory.removeMemory(id) as MemoryItem
  assert.equal(removed.text, '用户住在杭州')
  assert.deepEqual(state().forgotten, [{ print: printOf('用户住在杭州'), at: NOW }])
  assert.deepEqual(forgotSummaries.splice(0), [['s1']])
  await memory.flushMemory()
  // 文件里只有指纹，没有原文
  assert.doesNotMatch(disk.json ?? '', /杭州/)
  // 模型又从别的对话里把它提炼出来：不再记回来
  replies.push(
    answer({
      ops: [{ op: 'add', text: '用户住在杭州。', real: true, scope: 'shared', kind: 'basic' }],
      summary: '',
    })
  )
  assert.deepEqual((await learn('s2', '杭州今天下雨了')).changes, [])
  assert.deepEqual(state().items, [])
  // 撤销删除：原样放回，指纹去掉
  assert.equal(memory.restoreMemory(removed), null)
  assert.deepEqual(state().items, [removed])
  assert.deepEqual(state().forgotten, [])
  // 用户在对话里要求忘掉：和在记忆页删掉一样；这段对话自己的摘要由这次提炼重写，不作废
  replies.push(answer({ ops: [{ op: 'delete', id: 1 }], summary: '用户让我忘掉住址。' }))
  const forget = await learn('s3', '忘掉我住哪', { asked: true })
  assert.deepEqual(
    forget.changes.map((change) => change.op),
    ['delete']
  )
  assert.equal(state().forgotten.length, 1)
  assert.deepEqual(forgotSummaries.splice(0), [['s1']])
  // 用户明确要求记住：照记
  replies.push(
    answer({
      ops: [
        {
          op: 'add',
          text: '用户住在杭州',
          real: true,
          scope: 'shared',
          kind: 'basic',
          asked: true,
        },
      ],
      summary: '',
    })
  )
  assert.equal((await learn('s4', '记住：我住在杭州', { asked: true })).changes.length, 1)
  assert.deepEqual(texts(), ['用户住在杭州'])
  requests.length = 0
})

test('failed extractions surface the kind of failure and change nothing', async (t) => {
  quiet(t)
  const before = state().items
  const kindOf = async () => {
    try {
      await learn('s5', '今天好累')
    } catch (error) {
      return error instanceof UnreadableExtraction
        ? failureKind('unreadable')
        : failureKind(classifyApiError(error))
    }
    return 'ok'
  }
  replies.push(failure(400, 'content_filtered'))
  assert.equal(await kindOf(), 'rejected')
  replies.push(failure(503, 'busy'))
  assert.equal(await kindOf(), 'busy')
  replies.push(failure(429, 'quota_exceeded'))
  assert.equal(await kindOf(), 'quota')
  replies.push(failure(503, 'daily_capacity'))
  assert.equal(await kindOf(), 'quota')
  replies.push(failure(403, 'key_disabled'))
  assert.equal(await kindOf(), 'key')
  // 读不出来：重试一次，仍然读不出来才算失败
  replies.push(answer('我想想……'), answer('{"ops":'))
  requests.length = 0
  assert.equal(await kindOf(), 'flaky')
  assert.equal(requests.length, 2)
  assert.equal(state().items, before)
  requests.length = 0
})

/** 直接摆好记忆：几条讲同一件事的，标为有变化 */
const lay = (items: MemoryItem[]) =>
  memory.useMemory.setState({
    items,
    dirty: [...new Set(items.map((item) => item.scope))],
    archive: [],
    tidyRetry: {},
    tidiedAt: undefined,
    backup: undefined,
  })
const entry = (
  id: string,
  text: string,
  scope: string,
  extra: Partial<MemoryItem> = {}
): MemoryItem => ({
  id,
  text,
  scope,
  origin: 'auto',
  status: 'active',
  createdAt: NOW - DAY + Number(id.replace(/\D/g, '') || 0),
  updatedAt: NOW - DAY,
  ...extra,
})

test('tidying goes scope by scope: a busy service on one does not stop the other', async (t) => {
  quiet(t)
  lay([
    entry('a1', '用户养了一只猫', SHARED),
    entry('a2', '用户家里有只猫', SHARED),
    entry('b1', '用户喜欢听鲸喜唱歌', 'jingxi'),
    entry('b2', '用户爱听鲸喜唱歌', 'jingxi'),
  ])
  replies.push(
    failure(503, 'busy'),
    answer({ merge: [{ from: [1, 2], text: '用户喜欢听鲸喜唱歌' }] })
  )
  // 服务忙：抛出，下次启动再试
  await assert.rejects(memory.runDailyTidy(dayOf(NOW), new AbortController().signal))
  const [shared, own] = requests.splice(0)
  for (const request of [shared, own]) {
    assert.equal(request.max_tokens, TIDY_MAX_TOKENS)
    assert.deepEqual(request.chat_template_kwargs, { enable_thinking: true })
    assert.equal(request.temperature, 0.2)
  }
  assert.deepEqual(texts(SHARED), ['用户养了一只猫', '用户家里有只猫'])
  assert.deepEqual(texts('jingxi'), ['用户喜欢听鲸喜唱歌'])
  // 有范围没整理成：今天还不算整理过；服务忙不记作失败
  assert.equal(state().tidiedAt, undefined)
  assert.deepEqual(state().dirty, [SHARED])
  assert.deepEqual(state().tidyRetry, {})
})

test('a scope whose tidy is refused waits a while, and is held to its cap by code meanwhile', async (t) => {
  quiet(t)
  const today = dayOf(NOW)
  lay(
    Array.from({ length: SHARED_CAP + 3 }, (_, i) =>
      entry(`c${i}`, `用户的第 ${i} 件事`, SHARED, { updatedAt: NOW - DAY + i })
    )
  )
  replies.push(failure(400, 'content_filtered'))
  await memory.runDailyTidy(today, new AbortController().signal)
  assert.equal(requests.splice(0).length, 1)
  assert.deepEqual(state().tidyRetry, { [SHARED]: { failures: 1, until: addDays(today, 1) } })
  // 超出上限的部分按最后更新从旧到新移走，进「移走的」，可以放回
  assert.equal(texts(SHARED).length, SHARED_CAP)
  assert.deepEqual(
    state().archive.map((archived) => [archived.item.id, archived.reason, archived.at]),
    [
      ['c0', 'cap', NOW],
      ['c1', 'cap', NOW],
      ['c2', 'cap', NOW],
    ]
  )
  assert.equal(state().tidiedAt, undefined)
  // 同一天再跑：不再为它发请求
  await memory.runDailyTidy(today, new AbortController().signal)
  assert.equal(requests.length, 0)
  // 用户点了「整理」：照样整理；模型照抄了示例，整份作废，一条不少
  const example =
    '{"merge":[{"from":["编号","编号"],"text":"…","kind":"类别"}],"update":[{"id":"编号","text":"…","kind":"类别","date":"YYYY-MM-DD","status":"unsure"}],"drop":[{"id":"编号","why":"…"}],"ask":[{"id":"编号","text":"…"}]}'
  replies.push(answer(example))
  const kept = state().items
  assert.equal(await memory.tidyMemory({ force: true }), 'failed')
  assert.equal(requests.splice(0).length, 1)
  assert.equal(state().items, kept)
  assert.deepEqual(state().tidyRetry, { [SHARED]: { failures: 2, until: addDays(today, 2) } })
  // 放回一条
  assert.equal(memory.restoreArchived('c1'), null)
  assert.ok(texts(SHARED).includes('用户的第 1 件事'))
  assert.deepEqual(
    state().archive.map((archived) => archived.item.id),
    ['c0', 'c2']
  )
  // 清空记忆：「移走的」也清掉，所有对话的摘要作废
  forgotSummaries.length = 0
  memory.clearMemory()
  assert.deepEqual(state().archive, [])
  assert.deepEqual(forgotSummaries, ['all'])
  await memory.flushMemory()
  assert.doesNotMatch(disk.json ?? '', /archive/)
})

test('a tidy result is dropped when the scope changed while the model was thinking', async (t) => {
  quiet(t, NOW + 3 * DAY)
  lay([entry('d1', '用户怕黑', 'jingxi'), entry('d2', '用户晚上怕黑', 'jingxi')])
  replies.push(() => {
    // 用户在整理的时候又写了一条
    assert.equal(memory.addMemory('用户周末去爬山', 'jingxi'), null)
    return answer({ merge: [{ from: [1, 2], text: '用户晚上怕黑' }] })
  })
  assert.equal(await memory.tidyMemory({ force: true }), 'failed')
  requests.length = 0
  assert.deepEqual(texts('jingxi'), ['用户怕黑', '用户晚上怕黑', '用户周末去爬山'])
  assert.deepEqual(state().archive, [])
  // 不算模型的错：不记失败，下次照常整理
  assert.deepEqual(state().tidyRetry, {})
})

test('a tidy during which the user deleted a memory leaves no undo that could bring it back', async (t) => {
  quiet(t, NOW + 4 * DAY)
  lay([
    entry('e1', '用户住在杭州', SHARED),
    entry('e2', '用户养了一只猫', SHARED),
    entry('f1', '用户怕黑', 'jingxi'),
  ])
  memory.useMemory.setState({ forgotten: [] })
  replies.push(answer({ update: [{ id: '1', kind: 'basic' }] }), () => {
    // 第二个范围还在等模型时，用户在记忆页删掉了一条
    assert.equal(memory.removeMemory('e1')?.text, '用户住在杭州')
    return answer({ merge: [], update: [], drop: [], ask: [] })
  })
  assert.equal(await memory.tidyMemory({ force: true }), 'tidied')
  requests.length = 0
  assert.equal(state().backup, undefined)
  memory.restoreMemoryBackup()
  assert.deepEqual(texts(SHARED), ['用户养了一只猫'])
  memory.useMemory.setState({ forgotten: [] })
  forgotSummaries.length = 0
})

test('undoing a tidy keeps a memory that was being learned while it ran', async (t) => {
  quiet(t, NOW + 5 * DAY)
  lay([entry('g1', '用户住在杭州', SHARED)])
  let tidy: Promise<unknown> | undefined
  replies.push(
    () => {
      // 提炼的请求还没回来，整理一秒后开始
      t.mock.timers.setTime(NOW + 5 * DAY + 1000)
      tidy = memory.tidyMemory({ force: true, scopes: [SHARED] })
      return answer({
        ops: [{ op: 'add', text: '用户和鲸喜约好周末一起看海', real: false, kind: 'bond' }],
        summary: '',
      })
    },
    answer({ update: [{ id: '1', kind: 'basic' }] })
  )
  await learn('s9', '周末一起看海吧')
  assert.equal(await tidy, 'tidied')
  requests.length = 0
  assert.ok(state().backup)
  memory.restoreMemoryBackup()
  assert.deepEqual(texts(), ['用户住在杭州', '用户和鲸喜约好周末一起看海'])
  assert.equal(state().items.find((item) => item.id === 'g1')?.kind, undefined)
})

test('a scope waiting to retry keeps its own last tidy day, so its past plans are still due', async (t) => {
  quiet(t, NOW + 10 * DAY)
  const today = dayOf(NOW + 10 * DAY)
  lay([
    entry('h1', '用户要参加考研初试', SHARED, { kind: 'plan', date: addDays(today, -2) }),
    entry('i1', '用户怕黑', 'jingxi'),
  ])
  memory.useMemory.setState({
    dirty: ['jingxi'],
    tidiedAt: NOW + 5 * DAY,
    tidyRetry: { [SHARED]: { failures: 2, until: addDays(today, 1), since: dayOf(NOW + 5 * DAY) } },
  })
  replies.push(answer({ merge: [], update: [], drop: [], ask: [] }))
  await memory.tidyMemory()
  // 只整理了另一个范围；全局的整理日照常往前挪
  assert.equal(requests.splice(0).length, 1)
  assert.equal(state().tidiedAt, NOW + 10 * DAY)
  // 两天后退避结束：到期的计划照样整理
  t.mock.timers.setTime(NOW + 12 * DAY)
  replies.push(answer({ update: [{ id: '1', text: '用户参加了考研初试' }] }))
  assert.equal(await memory.tidyMemory(), 'tidied')
  assert.equal(requests.splice(0).length, 1)
  assert.deepEqual(texts(SHARED), ['用户参加了考研初试'])
  assert.deepEqual(state().tidyRetry, {})
  assert.equal(state().tidiedAt, NOW + 12 * DAY)
})
