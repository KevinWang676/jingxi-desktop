import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  activeHooks,
  HOOK_TTL,
  mergeHooks,
  pruneHooks,
  readHooks,
  type Hook,
} from '../src/services/companion/hooks.ts'
import { CHARACTER_CAP, SHARED, type MemoryItem } from '../src/services/memory/core.ts'
import {
  applyTidy,
  buildTidyPrompt,
  canTidyNow,
  needsTidy,
  tidyRetryAfter,
  type TidyContext,
} from '../src/services/memory/tidy.ts'

const T0 = new Date(2026, 10, 1, 12).getTime()
const NOW = new Date(2026, 11, 21, 4, 30).getTime()

const item = (id: string, text: string, extra: Partial<MemoryItem> = {}): MemoryItem => ({
  id,
  text,
  createdAt: T0,
  updatedAt: T0,
  scope: SHARED,
  origin: 'auto',
  status: 'active',
  ...extra,
})

const ctx = (extra: Partial<TidyContext> = {}): TidyContext => {
  let next = 0
  return { scope: SHARED, now: NOW, today: '2026-12-21', createId: () => `new-${++next}`, ...extra }
}

/** 模型的整理输出：只写要改的地方 */
const out = (body: Record<string, unknown>) => JSON.stringify(body)
const NOTHING = out({ merge: [], update: [], drop: [], ask: [] })

/** 十条普通的、互不相干的记忆 */
const ten = () =>
  Array.from({ length: 10 }, (_, i) =>
    item(`i${i}`, `用户的第 ${i} 件事`, { createdAt: i, updatedAt: i, kind: 'people' })
  )

/** 提示词里给模型看的示例 JSON（照抄它的模型不能改动任何东西） */
const exampleOf = (system: string) => system.split('\n').find((line) => line.startsWith('{"merge"'))

test('tidy merges duplicates, keeps provenance, history and the union of sources', () => {
  const items = [
    item('a', '用户喜欢猫', { createdAt: 1_000, updatedAt: 1_000, sources: ['s1'] }),
    item('b', '用户养了一只叫年糕的猫', { createdAt: 3_000, updatedAt: 3_000, sources: ['s2'] }),
    item('c', '用户住在上海', { createdAt: 2_000, updatedAt: 2_000, kind: 'basic' }),
  ]
  const result = applyTidy(
    items,
    out({
      merge: [{ from: [1, 2], text: '用户喜欢猫，养了一只叫年糕的猫', kind: 'people' }],
      update: [{ id: 3, kind: 'basic' }],
    }),
    ctx()
  )
  assert.ok(result)
  assert.equal(result.changed, true)
  assert.deepEqual(result.items, [
    {
      id: 'new-1',
      text: '用户喜欢猫，养了一只叫年糕的猫',
      createdAt: 1_000,
      updatedAt: 3_000,
      scope: SHARED,
      kind: 'people',
      origin: 'auto',
      status: 'active',
      history: [
        { text: '用户喜欢猫', at: 1_000 },
        { text: '用户养了一只叫年糕的猫', at: 3_000 },
      ],
      sources: ['s1', 's2'],
    },
    // 内容没变的条目沿用原 ID
    items[2],
  ])
  // 合并不是删除：不进「移走的」
  assert.deepEqual(result.archived, [])
  // 什么都没改：不算有变化（不必留备份）
  const same = applyTidy([items[2]], NOTHING, ctx())
  assert.equal(same?.changed, false)
  assert.deepEqual(same?.items, [items[2]])
})

test('entries the model does not mention are kept, so a lazy or copying model loses nothing', () => {
  const items = ten()
  // 只改了一条：其余九条原样留下
  const one = applyTidy(
    items,
    out({ update: [{ id: 4, text: '用户的第 3 件事，后来办成了' }] }),
    ctx()
  )
  assert.equal(one?.items.length, 10)
  assert.equal(one?.items[3].text, '用户的第 3 件事，后来办成了')
  assert.deepEqual(one?.items[3].history, [{ text: '用户的第 3 件事', at: 3 }])
  assert.deepEqual(
    one?.items.filter((entry) => entry.id !== 'i3'),
    items.filter((entry) => entry.id !== 'i3')
  )
  // 照抄提示词里的示例：编号对不上，整份不要，一条也不动
  for (const lang of ['zh', 'en'] as const) {
    const example = exampleOf(buildTidyPrompt(items, { scope: SHARED }, lang, '2026-12-21').system)
    assert.ok(example, lang)
    assert.equal(applyTidy(items, example, ctx()), null)
  }
  // 什么都不需要改
  assert.deepEqual(applyTidy(items, NOTHING, ctx())?.items, items)
  // 只补类别时可以不写 text；照抄「…」也当作没写
  const kinds = applyTidy(
    [item('a', '用户住在上海'), item('b', '用户喜欢猫')],
    out({
      update: [
        { id: 1, kind: 'basic' },
        { id: 2, text: '…', kind: 'preference' },
      ],
    }),
    ctx()
  )
  assert.deepEqual(
    kinds?.items.map((entry) => [entry.text, entry.kind, entry.history]),
    [
      ['用户住在上海', 'basic', undefined],
      ['用户喜欢猫', 'preference', undefined],
    ]
  )
})

test('an untraceable or reckless result is discarded as a whole', () => {
  const items = [item('a', '用户喜欢猫'), item('b', '用户住在上海')]
  const good = { from: [1, 2], text: '用户喜欢猫，住在上海' }
  // 没有依据、编号不存在、不是 JSON、旧格式、合并成「…」、凭空变长：一律不接受
  for (const output of [
    out({ merge: [good, { text: '用户是宇航员', from: [] }] }),
    out({ merge: [{ text: '用户是宇航员' }] }),
    out({ merge: [{ text: '编号越界', from: [1, 7] }] }),
    out({ update: [{ id: 9, text: '编号越界' }] }),
    out({ drop: [{ id: 0 }] }),
    out({ merge: [good, 'junk'] }),
    out({ merge: [{ from: [1, 2], text: '…' }] }),
    out({ merge: 'nonsense' }),
    out({ items: [{ text: '用户喜欢猫', from: [1] }] }),
    '整理完成！',
    out({
      update: [{ id: 1, text: `用户喜欢猫，${'还有很多原条目里没有的细节'.repeat(6)}` }],
    }),
  ]) {
    assert.equal(applyTidy(items, output, ctx()), null, output)
  }
  // 什么都没写的 {} 是「没有要改的」：原样保留，不算失败
  const nothing = applyTidy(items, out({}), ctx())
  assert.equal(nothing?.changed, false)
  assert.deepEqual(
    nothing?.items.map((entry) => entry.text),
    ['用户喜欢猫', '用户住在上海']
  )
  // 一次最多移走两成（条目很少时至少两条）：十条里移走两条可以，三条不行
  const many = ten()
  const dropped = applyTidy(many, out({ drop: [{ id: 1 }, { id: 2, why: '过时了' }] }), ctx())
  assert.equal(dropped?.items.length, 8)
  assert.deepEqual(
    dropped?.archived.map((entry) => [entry.item.id, entry.reason, entry.why, entry.at]),
    [
      ['i0', 'tidy', undefined, NOW],
      ['i1', 'tidy', '过时了', NOW],
    ]
  )
  assert.equal(applyTidy(many, out({ drop: [{ id: 1 }, { id: 2 }, { id: 3 }] }), ctx()), null)
  // 合并掉的也算移走：合三为一，再删一条，就超了
  assert.equal(
    applyTidy(
      many,
      out({ merge: [{ from: [1, 2, 3], text: '用户的第 0、1、2 件事' }], drop: [{ id: 4 }] }),
      ctx()
    ),
    null
  )
  // 一次全删光（照着旧格式只输出一条的模型就是这样）：不接受
  assert.equal(applyTidy(many, out({ drop: many.map((_, i) => ({ id: i + 1 })) }), ctx()), null)
  // 超出上限时，为了压回上限移走的另算
  const crowded = Array.from({ length: CHARACTER_CAP + 5 }, (_, i) =>
    item(`c${i}`, `故事里的第 ${i} 件事`, { scope: 'gojo', createdAt: i, updatedAt: i })
  )
  const trimmed = applyTidy(
    crowded,
    out({ drop: Array.from({ length: 12 }, (_, i) => ({ id: i + 1 })) }),
    ctx({ scope: 'gojo' })
  )
  assert.equal(trimmed?.items.length, CHARACTER_CAP + 5 - 12)
})

test('tidy never rewrites, merges away or drops what the user wrote or asked for', () => {
  const items = [
    item('u', '用户在北京的银行工作', { origin: 'user', createdAt: 1 }),
    item('k', '用户的生日是 3 月 14 日', { origin: 'asked', createdAt: 2, migrated: true }),
    item('x', '用户在银行上班', { createdAt: 3 }),
    item('y', '用户生日在三月', { createdAt: 4 }),
    item('z', '用户喜欢爬山', { createdAt: 5 }),
  ]
  const result = applyTidy(
    items,
    out({
      // 把用户写的条目并进别的句子：用户写的原样留下，这句改写作为其余条目的结果
      merge: [{ from: [1, 3], text: '用户在北京一家银行做柜员', kind: 'basic' }],
      // 改写、移走用户要求记住的条目：不算数
      update: [
        { id: 2, text: '用户生日是三月' },
        { id: 5, kind: 'preference' },
      ],
      drop: [{ id: 2 }],
    }),
    ctx()
  )
  assert.ok(result)
  assert.deepEqual(
    result.items.map((entry) => [entry.id, entry.text, entry.origin]),
    [
      ['u', '用户在北京的银行工作', 'user'],
      ['k', '用户的生日是 3 月 14 日', 'asked'],
      ['x', '用户在北京一家银行做柜员', 'auto'],
      ['y', '用户生日在三月', 'auto'],
      ['z', '用户喜欢爬山', 'auto'],
    ]
  )
  assert.deepEqual(result.archived, [])
  // 整理过之后，「旧版本迁移来」的标记去掉
  assert.equal(result.items[1].migrated, undefined)
  // 和锁定条目一字不差的合并：只补上类别，其余不变；重复的条目并进它
  const kept = applyTidy(
    [...items.slice(0, 2), item('d', '用户在北京的银行工作。', { createdAt: 9 })],
    out({
      merge: [{ from: [1, 3], text: '用户在北京的银行工作', kind: 'basic', status: 'unsure' }],
      update: [{ id: 2, kind: 'basic' }],
    }),
    ctx()
  )
  assert.deepEqual(
    kept?.items.map((entry) => [entry.id, entry.kind, entry.status, entry.origin]),
    [
      ['u', 'basic', 'active', 'user'],
      ['k', 'basic', 'active', 'asked'],
    ]
  )
  // 只由锁定条目合成的句子：整句不算，两条原样留下
  const only = applyTidy(
    items.slice(0, 2),
    out({ merge: [{ from: [1, 2], text: '用户在银行工作，生日是 3 月 14 日' }] }),
    ctx()
  )
  assert.deepEqual(
    only?.items.map((entry) => entry.text),
    ['用户在北京的银行工作', '用户的生日是 3 月 14 日']
  )
})

test('a plan whose day has passed is rolled into the past tense and raises a follow-up', () => {
  const plan = item('p', '用户 12 月 20 日要参加考研初试', {
    kind: 'plan',
    date: '2026-12-20',
    sources: ['chat-1'],
  })
  const old = item('o', '用户 11 月 2 日要去体检', { kind: 'plan', date: '2026-11-02' })
  const city = item('c', '用户住在杭州', { kind: 'basic', status: 'unsure' })
  const food = item('f', '用户喜欢吃面', { kind: 'preference' })
  const health = item('h', '用户最近失眠', { kind: 'people', status: 'unsure', sensitive: true })
  // 日子过了：需要整理；没到日子、也没有别的变化：不需要
  const options = { scope: SHARED, dirty: false, tidiedDay: '2026-12-20' }
  assert.equal(needsTidy([plan], { ...options, today: '2026-12-21' }), true)
  assert.equal(needsTidy([plan], { ...options, today: '2026-12-20' }), false)
  // 上次整理时就已经过去的计划不会天天触发整理
  assert.equal(needsTidy([old], { ...options, today: '2026-12-21' }), false)
  assert.equal(needsTidy([old], { ...options, today: '2026-12-21', dirty: true }), true)
  assert.equal(needsTidy([old], { ...options, today: '2026-12-21', tidiedDay: undefined }), true)
  assert.equal(needsTidy([], { ...options, today: '2026-12-21', dirty: true }), false)
  const crowded = Array.from({ length: CHARACTER_CAP + 1 }, (_, i) => item(`i${i}`, `事 ${i}`))
  assert.equal(needsTidy(crowded, { ...options, scope: 'gojo', today: '2026-12-21' }), true)

  const result = applyTidy(
    [plan, old, city, food, health],
    out({
      update: [
        {
          id: 1,
          text: '用户 2026 年 12 月 20 日参加了考研初试',
          kind: 'people',
          date: '2026-12-20',
        },
      ],
      drop: [{ id: 2, why: '体检的日子早就过了' }],
      ask: [
        { id: 1, text: '考得怎么样？' },
        { id: 3, text: '你现在还在杭州吗？' },
        // 既不是到期的计划也不是待确认的条目：模型说了不算
        { id: 4, text: '你还喜欢吃面吗？' },
        // 敏感的事不主动问
        { id: 5, text: '最近睡得好吗？' },
        { id: 9, text: '编号不存在' },
        { id: 1, text: '同一条不问两遍' },
        { id: 3, text: '…' },
      ],
    }),
    ctx()
  )
  assert.ok(result)
  const rolled = result.items.find((entry) => entry.id === 'p')
  assert.deepEqual(rolled, {
    id: 'p',
    text: '用户 2026 年 12 月 20 日参加了考研初试',
    createdAt: T0,
    updatedAt: T0,
    scope: SHARED,
    kind: 'people',
    date: '2026-12-20',
    origin: 'auto',
    status: 'active',
    history: [{ text: '用户 12 月 20 日要参加考研初试', at: T0 }],
    sources: ['chat-1'],
  })
  // 过期的琐事被移走，进「移走的」；待确认的条目保持待确认
  assert.equal(
    result.items.some((entry) => entry.id === 'o'),
    false
  )
  assert.deepEqual(
    result.archived.map((entry) => [entry.item, entry.reason, entry.why]),
    [[old, 'tidy', '体检的日子早就过了']]
  )
  assert.equal(result.items.find((entry) => entry.id === 'c')?.status, 'unsure')
  assert.deepEqual(result.asks, [
    { itemId: 'p', text: '考得怎么样？', reason: 'plan' },
    { itemId: 'c', text: '你现在还在杭州吗？', reason: 'unsure' },
  ])
  // 很久以前的计划不再追问；旧格式的 from 也认
  const stale = applyTidy([old, food], out({ ask: [{ from: 1, text: '体检结果怎么样？' }] }), ctx())
  assert.deepEqual(stale?.asks, [])
})

test('a status line that has not come up for a month is aged once, like a plan whose day passed', () => {
  const guitar = item('g', '用户最近在学吉他', {
    kind: 'plan',
    updatedAt: new Date(2026, 10, 10, 20).getTime(),
  })
  const options = { scope: SHARED, dirty: false }
  // 11 月 10 日说的：12 月 10 日起算旧，在那之后的第一次整理处理它
  assert.equal(
    needsTidy([guitar], { ...options, today: '2026-12-09', tidiedDay: '2026-12-08' }),
    false
  )
  assert.equal(
    needsTidy([guitar], { ...options, today: '2026-12-10', tidiedDay: '2026-12-09' }),
    true
  )
  // 整理过、模型决定留着：不会天天再触发
  assert.equal(
    needsTidy([guitar], { ...options, today: '2026-12-21', tidiedDay: '2026-12-10' }),
    false
  )
  // 有日子的计划、别的类别不算近况
  assert.equal(
    needsTidy([{ ...guitar, kind: 'preference' }], {
      ...options,
      today: '2026-12-21',
      tidiedDay: '2026-12-01',
    }),
    false
  )
  // 提示词里给它标上「旧近况」，模型照规则改写成过去的事
  const prompt = buildTidyPrompt([guitar], { scope: SHARED }, 'zh', '2026-12-21')
  assert.match(prompt.user, /^1\. \[2026-11-10｜plan 近况与计划｜旧近况\] 用户最近在学吉他$/)
  assert.match(prompt.system, /旧近况[\s\S]*当时时间/)
  assert.match(buildTidyPrompt([guitar], { scope: SHARED }, 'en', '2026-12-21').user, /\| stale\]/)
  const aged = applyTidy(
    [guitar],
    out({ update: [{ id: 1, text: '用户 2026 年 11 月时在学吉他', kind: 'people' }] }),
    ctx()
  )
  assert.deepEqual(
    aged?.items.map((entry) => [entry.text, entry.kind, entry.updatedAt]),
    [['用户 2026 年 11 月时在学吉他', 'people', guitar.updatedAt]]
  )
})

test('tidy resolves conflicts: a clear correction wins, an unclear one stays unsure', () => {
  const items = [
    item('a', '用户住在杭州', { createdAt: 1, updatedAt: 1, status: 'unsure' }),
    item('b', '用户 2026 年 11 月搬到了成都', { createdAt: 2, updatedAt: 2 }),
    item('c', '用户不吃辣', { createdAt: 3, updatedAt: 3 }),
    item('d', '用户最近常吃火锅', { createdAt: 4, updatedAt: 4, sensitive: true }),
  ]
  const result = applyTidy(
    items,
    out({
      merge: [{ from: [1, 2], text: '用户住在成都（2026 年 11 月从杭州搬来）', kind: 'basic' }],
      update: [
        { id: 3, kind: 'preference', status: 'unsure' },
        { id: 4, kind: 'preference' },
      ],
    }),
    ctx()
  )
  assert.ok(result)
  const [moved, spicy, hotpot] = result.items
  // 较新的更正为准：合并后的条目恢复为有效，旧的说法留档
  assert.equal(moved.status, 'active')
  assert.deepEqual(
    moved.history?.map((entry) => entry.text),
    ['用户住在杭州', '用户 2026 年 11 月搬到了成都']
  )
  // 看不出谁对：两条都留下，较旧的那条待确认
  assert.equal(spicy.status, 'unsure')
  assert.equal(spicy.id, 'c')
  // 敏感标记只增不减
  assert.equal(hotpot.sensitive, true)
})

test('caps are enforced in code when the model leaves too many items, and the evicted are archived', () => {
  const items = Array.from({ length: CHARACTER_CAP + 5 }, (_, i) =>
    item(`i${i}`, `故事里的第 ${i} 件事`, {
      scope: 'gojo',
      createdAt: i,
      updatedAt: i,
      ...(i < 3 ? { origin: 'user' as const } : {}),
    })
  )
  const result = applyTidy(
    items,
    out({ update: items.map((_, i) => ({ id: i + 1, kind: 'story' })) }),
    ctx({ scope: 'gojo' })
  )
  assert.equal(result?.items.length, CHARACTER_CAP)
  // 从最旧的、没有锁定的开始淘汰；用户写下的不淘汰
  assert.deepEqual(
    result?.items.slice(0, 4).map((entry) => entry.id),
    ['i0', 'i1', 'i2', 'i8']
  )
  assert.deepEqual(
    result?.archived.map((entry) => [entry.item.id, entry.reason]),
    ['i3', 'i4', 'i5', 'i6', 'i7'].map((id) => [id, 'cap'])
  )
})

test('only migrated relationship items from a single character are narrowed, and scope never widens', () => {
  const ownerOf = (entry: MemoryItem) =>
    entry.sources?.every((id) => id.startsWith('gojo')) ? 'gojo' : undefined
  const items = [
    item('a', '用户和五条悟约好周末去吃甜品', {
      migrated: true,
      sources: ['gojo-1'],
      createdAt: 1,
    }),
    item('b', '用户叫小宁', { migrated: true, sources: ['gojo-1'], createdAt: 2 }),
    item('c', '用户和鲸喜约好每天说晚安', {
      migrated: true,
      sources: ['gojo-1', 'jx-1'],
      createdAt: 3,
    }),
    // 不是迁移来的条目：即使是约定，也不由整理挪动
    item('d', '用户答应下次带猫的照片来', { sources: ['gojo-2'], createdAt: 4 }),
  ]
  const result = applyTidy(
    items,
    out({
      update: [
        { id: 1, kind: 'bond' },
        { id: 2, kind: 'basic' },
        { id: 3, kind: 'bond' },
        { id: 4, kind: 'bond' },
      ],
    }),
    ctx({ ownerOf })
  )
  assert.deepEqual(
    result?.items.map((entry) => [entry.id, entry.scope, entry.migrated]),
    [
      ['a', 'gojo', undefined],
      ['b', SHARED, undefined],
      ['c', SHARED, undefined],
      ['d', SHARED, undefined],
    ]
  )
  // 整理角色名下的记忆时，结果只会留在那个角色名下
  const own = [
    item('s', '用户在故事里叫阿澈', { scope: 'gojo', migrated: true, sources: ['gojo-1'] }),
  ]
  const kept = applyTidy(own, out({ update: [{ id: 1, kind: 'basic' }] }), {
    ...ctx({ scope: 'gojo' }),
    ownerOf: () => SHARED,
  })
  assert.equal(kept?.items[0].scope, 'gojo')
})

test('the tidy prompt keeps its rules as a stable prefix and states the date, the cap and the marks last', () => {
  const items = [
    item('a', '用户 12 月 20 日要参加考研初试', { kind: 'plan', date: '2026-12-20' }),
    item('b', '用户的生日是 3 月 14 日', { origin: 'asked', status: 'unsure', sensitive: true }),
  ]
  const shared = buildTidyPrompt(items, { scope: SHARED }, 'zh', '2026-12-21')
  assert.match(
    shared.system,
    /今天是 2026-12-21（周一）。下面是所有角色都知道的、用户现实生活里的情况，现在 2 条，上限 60 条。$/
  )
  for (const rule of [
    '没有提到的条目一律原样保留',
    '1. 合并',
    '2. 了结矛盾',
    '3. 让时间往前走',
    '4. 分类',
    '5. 移走',
    '6. 值得问一句的事',
    '标着敏感的条目不要问',
    '锁定',
    '不要添加任何原条目里没有的事实',
  ]) {
    assert.ok(shared.system.includes(rule), rule)
  }
  assert.equal(
    shared.user,
    '1. [2026-11-01｜plan 近况与计划｜发生在 2026-12-20] 用户 12 月 20 日要参加考研初试\n' +
      '2. [2026-11-01｜未分类｜待确认｜锁定｜敏感] 用户的生日是 3 月 14 日'
  )
  // 规则部分与范围、日期无关：换一个范围、换一天，前面逐字相同，服务端可以复用缓存
  const own = buildTidyPrompt(items, { scope: 'gojo', name: '五条悟' }, 'zh', '2026-12-22')
  const rules = (system: string) => system.slice(0, system.lastIndexOf('今天是'))
  assert.equal(rules(own.system), rules(shared.system))
  assert.match(own.system, /只属于用户和「五条悟」之间的记忆，现在 2 条，上限 40 条。$/)
  const en = buildTidyPrompt(items, { scope: 'gojo', name: '五条悟' }, 'en', '2026-12-21')
  assert.match(en.system, /belong only to the user and 五条悟: 2 entries now, at most 40\.$/)
  assert.match(en.user, /unclassified \| unsure \| locked \| sensitive/)
})

test('a scope whose tidy keeps failing is retried after growing pauses', () => {
  const first = tidyRetryAfter(undefined, '2026-12-21')
  assert.deepEqual(first, { failures: 1, until: '2026-12-22' })
  assert.equal(canTidyNow(first, '2026-12-21'), false)
  assert.equal(canTidyNow(first, '2026-12-22'), true)
  assert.equal(canTidyNow(undefined, '2026-12-21'), true)
  const second = tidyRetryAfter(first, '2026-12-22')
  assert.deepEqual(second, { failures: 2, until: '2026-12-24' })
  assert.equal(tidyRetryAfter(second, '2026-12-24').until, '2026-12-28')
  assert.equal(
    tidyRetryAfter({ failures: 9, until: '2026-12-28' }, '2026-12-28').until,
    '2027-01-04'
  )
})

// ---------- 话头 ----------

test('follow-ups are stored once per memory, expire after three days and can be consumed', () => {
  let next = 0
  const newId = () => `h${++next}`
  const t0 = 1_000_000
  const first = mergeHooks(
    [],
    [
      { characterId: 'jingxi', text: '  考得怎么样？ ', reason: 'plan', itemId: 'p' },
      { characterId: 'jingxi', text: '你现在还在杭州吗？', reason: 'unsure', itemId: 'c' },
      { characterId: 'gojo', text: '周末的甜品还去吗？', reason: 'plan', itemId: 'g' },
      { characterId: 'jingxi', text: '', reason: 'plan', itemId: 'e' },
    ],
    t0,
    newId
  )
  assert.equal(first.added.length, 3)
  assert.deepEqual(first.hooks[0], {
    id: 'h1',
    characterId: 'jingxi',
    text: '考得怎么样？',
    reason: 'plan',
    itemId: 'p',
    createdAt: t0,
    expiresAt: t0 + HOOK_TTL,
  })
  assert.deepEqual(
    activeHooks(first.hooks, 'jingxi', t0 + 1).map((hook) => hook.itemId),
    ['p', 'c']
  )
  assert.equal(activeHooks(first.hooks, 'gojo', t0 + 1).length, 1)
  // 第二天整理又挑出同一件事：不重复提
  const second = mergeHooks(
    first.hooks,
    [
      { characterId: 'jingxi', text: '考试怎么样了？', reason: 'plan', itemId: 'p' },
      { characterId: 'jingxi', text: '日记里想到的一句话', reason: 'diary' },
      { characterId: 'jingxi', text: '日记里想到的一句话', reason: 'diary' },
    ],
    t0 + 86_400_000,
    newId
  )
  assert.deepEqual(
    second.added.map((hook) => hook.reason),
    ['diary']
  )
  // 用过的不再出现；用过之后同一件事也不会再被提起
  const used = second.hooks.map(
    (hook): Hook => (hook.itemId === 'p' ? { ...hook, consumedAt: t0 + 100 } : hook)
  )
  assert.equal(
    activeHooks(used, 'jingxi', t0 + 200).some((hook) => hook.itemId === 'p'),
    false
  )
  assert.equal(
    mergeHooks(
      used,
      [{ characterId: 'jingxi', text: '考得怎么样？', reason: 'plan', itemId: 'p' }],
      t0 + 300,
      newId
    ).added.length,
    0
  )
  // 三天后过期
  assert.equal(activeHooks(first.hooks, 'jingxi', t0 + HOOK_TTL).length, 0)
  assert.equal(activeHooks(first.hooks, 'jingxi', t0 + HOOK_TTL - 1).length, 2)
  // 过期的留档一个月后清掉，之后同一件事可以再提
  assert.equal(pruneHooks(first.hooks, t0 + HOOK_TTL + 29 * 86_400_000).length, 3)
  assert.equal(pruneHooks(first.hooks, t0 + HOOK_TTL + 31 * 86_400_000).length, 0)
  // 每个角色最多留五条等着用的，旧的作废
  const many = mergeHooks(
    [],
    Array.from({ length: 8 }, (_, i) => ({
      characterId: 'jingxi',
      text: `第 ${i} 件事`,
      reason: 'diary',
    })),
    t0,
    newId
  )
  assert.equal(activeHooks(many.hooks, 'jingxi', t0 + 1).length, 5)
  // 读取时丢掉结构不对的记录
  assert.deepEqual(readHooks([first.hooks[0], { id: 'x' }, null, 'junk']), [first.hooks[0]])
  assert.deepEqual(readHooks('nonsense'), [])
})
