// 记忆的状态模块在界面进程里运行：这里给它一个最小的环境（没有桌面桥接，localStorage 放在内存里）
const storage = new Map<string, string>()
Object.assign(globalThis, {
  window: {},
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
import { test } from 'node:test'

const { useCharacters } = await import('../src/services/characters/store.ts')
const { createCharacter } = await import('../src/services/characters/types.ts')
const { listHooks, consumeHook, addHooks } = await import('../src/services/companion/hooks.ts')
const memory = await import('../src/services/memory/store.ts')
const { SHARED } = await import('../src/services/memory/core.ts')
const { useSettings, setMemoryShare, setMemoryEnabled, setMemoryAuto } =
  await import('../src/services/settings.ts')

const NOW = new Date(2026, 11, 5, 12).getTime()
const MINUTE = 60_000

useSettings.setState({ locale: 'zh-CN' })
useCharacters.setState((state) => ({
  ready: true,
  characters: [
    ...state.characters,
    createCharacter({ id: 'linwan', name: '林晚', mode: 'companion' }),
    createCharacter({
      id: 'gojo',
      name: '五条悟',
      mode: 'story',
      source: { type: 'canon', title: '咒术回战', medium: '漫画' },
    }),
  ],
}))

/** 对话那边的情况：每个角色最近聊过什么，哪段对话是无痕的 */
const chats = {
  recent: {
    jingxi: [{ text: '用户说了面试的事。', at: NOW - 24 * 60 * MINUTE }],
    linwan: [{ text: '用户和林晚聊了土木。', at: NOW - 3 * 24 * 60 * MINUTE }],
    gojo: [],
  } as Record<string, { text: string; at: number }[]>,
  incognito: new Set<string>(),
}
memory.provideChats({
  recentChats: (characterId) => chats.recent[characterId] ?? [],
  isIncognito: (sessionId) => chats.incognito.has(sessionId),
  characterOf: () => undefined,
  titleOf: () => undefined,
})

const idOf = (text: string) =>
  memory.useMemory.getState().items.find((item) => item.text === text)?.id as string

test('manual edits: the user writes, rewrites, moves and confirms memories', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW })
  await memory.initMemory()
  assert.equal(memory.addMemory('用户叫小宁'), null)
  assert.equal(memory.addMemory('用户叫小宁'), 'memoryDuplicate')
  assert.equal(memory.addMemory('  '), 'memoryEmpty')
  // 同一句话可以分别记在不同的范围里
  assert.equal(memory.addMemory('用户想被叫作宁宁', 'linwan'), null)
  assert.equal(memory.addMemory('用户在故事里是转校生', 'gojo'), null)
  assert.equal(memory.addMemory('用户确诊了哮喘', 'jingxi'), null)
  const { items } = memory.useMemory.getState()
  assert.deepEqual(
    items.map((item) => [item.scope, item.origin, item.status]),
    [
      [SHARED, 'user', 'active'],
      ['linwan', 'user', 'active'],
      ['gojo', 'user', 'active'],
      ['jingxi', 'user', 'active'],
    ]
  )
  // 变过的范围记下来，留给每天的整理
  assert.deepEqual([...memory.useMemory.getState().dirty].sort(), [
    'gojo',
    'jingxi',
    'linwan',
    SHARED,
  ])
  // 改写：旧的说法留档
  t.mock.timers.tick(1000)
  assert.equal(memory.editMemory(idOf('用户叫小宁'), '用户叫小宁，大家也叫她宁宁'), null)
  const edited = memory.useMemory.getState().items[0]
  assert.deepEqual(edited.history, [{ text: '用户叫小宁', at: NOW }])
  assert.equal(edited.updatedAt, NOW + 1000)
  // 只有用户能把一条记忆挪到「所有角色都知道」，或收回到某个角色名下
  assert.equal(memory.moveMemory(idOf('用户想被叫作宁宁'), SHARED), null)
  assert.equal(memory.useMemory.getState().items[1].scope, SHARED)
  assert.equal(memory.moveMemory(idOf('用户想被叫作宁宁'), 'linwan'), null)
  assert.equal(memory.useMemory.getState().items[1].scope, 'linwan')
})

test('each character reads what it may: shared, its own, and its recent chats', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW })
  await memory.initMemory()
  const jingxi = memory.getMemoryPrompt(undefined, 'jingxi')
  assert.match(jingxi, /## 关于用户[\s\S]*用户叫小宁/)
  assert.match(jingxi, /## 我们之间[\s\S]*用户确诊了哮喘/)
  assert.match(jingxi, /## 最近聊过[\s\S]*- 昨天：用户说了面试的事。/)
  assert.doesNotMatch(jingxi, /想被叫作宁宁|转校生|土木/)
  // 另一个「来到你的世界」的角色：知道「关于你」，不知道对鲸喜说的心事
  const linwan = memory.getMemoryPrompt(undefined, 'linwan')
  assert.match(linwan, /用户叫小宁/)
  assert.match(linwan, /用户想被叫作宁宁/)
  assert.match(linwan, /- 三天前：用户和林晚聊了土木。/)
  assert.doesNotMatch(linwan, /哮喘|转校生|面试/)
  // 故事里的角色被隔离：只有它自己名下的
  const gojo = memory.getMemoryPrompt(undefined, 'gojo')
  assert.match(gojo, /用户在故事里是转校生/)
  assert.doesNotMatch(gojo, /关于用户|小宁|哮喘/)
  // 关闭共享：鲸喜以外的角色不再读「关于你」，自己名下的照常
  setMemoryShare(false)
  const sealed = memory.getMemoryPrompt(undefined, 'linwan')
  assert.doesNotMatch(sealed, /关于用户|用户叫小宁/)
  assert.match(sealed, /用户想被叫作宁宁/)
  assert.match(memory.getMemoryPrompt(undefined, 'jingxi'), /## 关于用户[\s\S]*用户叫小宁/)
  setMemoryShare(true)
  // 自动记忆关着、记忆关着
  setMemoryAuto(false)
  assert.match(memory.getMemoryPrompt(undefined, 'jingxi'), /自动记忆已被用户关闭/)
  assert.equal(memory.isAutoMemoryOn(), false)
  setMemoryAuto(true)
  setMemoryEnabled(false)
  assert.equal(memory.getMemoryPrompt(undefined, 'jingxi'), '')
  setMemoryEnabled(true)
  // 无痕聊天照常读取，只是说明这段对话不会被记住
  chats.incognito.add('private-chat')
  const incognito = memory.getMemoryPrompt('private-chat', 'jingxi')
  assert.match(incognito, /无痕聊天，不会留下任何记忆/)
  assert.match(incognito, /用户叫小宁/)
})

test('a chat keeps a byte-identical snapshot, with relative dates frozen, until it goes idle or memory is edited', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW })
  await memory.initMemory()
  const first = memory.getMemoryPrompt('chat-1', 'jingxi')
  assert.match(first, /- 昨天：用户说了面试的事。/)
  // 别的对话里又聊了、摘要变了，这段对话一直在继续：两天里每 20 分钟发一条，前缀始终逐字相同
  chats.recent.jingxi = [...chats.recent.jingxi, { text: '用户刚刚聊了新工作。', at: NOW + MINUTE }]
  for (let minutes = 20; minutes <= 48 * 60; minutes += 20) {
    t.mock.timers.setTime(NOW + minutes * MINUTE)
    assert.equal(memory.getMemoryPrompt('chat-1', 'jingxi'), first)
  }
  // 同一时刻新开的对话拿到的是最新的：日期按现在算
  const fresh = memory.getMemoryPrompt('chat-2', 'jingxi')
  assert.match(fresh, /- 三天前：用户说了面试的事。\n- 前天：用户刚刚聊了新工作。/)
  // 停了半小时以上再回来：换用最新的记忆
  t.mock.timers.setTime(NOW + 48 * 60 * MINUTE + 31 * MINUTE)
  const later = memory.getMemoryPrompt('chat-1', 'jingxi')
  assert.notEqual(later, first)
  assert.match(later, /- 三天前：用户说了面试的事。/)
  // 用户亲手改了记忆：所有对话立即生效
  assert.equal(memory.addMemory('用户养了一只叫年糕的猫'), null)
  const edited = memory.getMemoryPrompt('chat-1', 'jingxi')
  assert.match(edited, /年糕/)
  assert.equal(memory.getMemoryPrompt('chat-1', 'jingxi'), edited)
  // 对话整理了前情提要时主动丢弃快照
  memory.refreshMemorySnapshot('chat-1')
  assert.equal(memory.getMemoryPrompt('chat-1', 'jingxi'), edited)
  // 换了角色或开关，快照也随之更换
  assert.notEqual(memory.getMemoryPrompt('chat-1', 'linwan'), edited)
})

test("unsure items are confirmed by the user; clearing works per scope; undo restores a reply's changes", async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW })
  await memory.initMemory()
  const cat = memory.useMemory.getState().items.find((item) => item.text.includes('年糕'))
  assert.ok(cat)
  memory.useMemory.setState((state) => ({
    items: state.items.map((item) => (item.id === cat.id ? { ...item, status: 'unsure' } : item)),
  }))
  assert.match(memory.getMemoryPrompt(undefined, 'jingxi'), /年糕的猫（可能已过时）/)
  // 「还是这样」
  memory.confirmMemory(cat.id)
  assert.equal(
    memory.useMemory.getState().items.find((item) => item.id === cat.id)?.status,
    'active'
  )
  // 撤销一条回答带来的修改
  memory.undoMemoryChanges([{ op: 'add', id: cat.id, text: cat.text, scope: SHARED }])
  assert.equal(
    memory.useMemory.getState().items.some((item) => item.id === cat.id),
    false
  )
  assert.deepEqual(memory.liveChanges([{ op: 'add', id: cat.id, text: cat.text }]), [])
  // 清空一个范围不影响别的范围
  memory.clearMemory('linwan')
  assert.deepEqual(
    [...new Set(memory.useMemory.getState().items.map((item) => item.scope))].sort(),
    ['gojo', 'jingxi', SHARED]
  )
  // 导出：每个范围各一节
  const exported = memory.exportMemory()
  assert.match(exported, /## 关于你（所有角色都知道）[\s\S]*## 只有五条悟知道/)
  assert.match(exported, /## 只有(鲸喜|Jingxi)知道\n\n### 未分类\n- 用户确诊了哮喘/)
  memory.clearMemory()
  assert.deepEqual(memory.useMemory.getState().items, [])
})

test('the hook store lists, consumes and expires follow-ups per character', () => {
  const t0 = NOW
  const added = addHooks(
    [
      { characterId: 'jingxi', text: '考得怎么样？', reason: 'plan', itemId: 'p' },
      { characterId: 'linwan', text: '图画完了吗？', reason: 'diary' },
    ],
    t0
  )
  assert.equal(added.length, 2)
  assert.deepEqual(
    listHooks('jingxi', t0 + 1).map((hook) => hook.text),
    ['考得怎么样？']
  )
  // 保存在本机
  assert.match(storage.get('jingxi:hooks') ?? '', /考得怎么样/)
  consumeHook(added[0].id, t0 + 2)
  assert.deepEqual(listHooks('jingxi', t0 + 3), [])
  assert.equal(listHooks('linwan', t0 + 3).length, 1)
  // 三天后过期
  assert.equal(listHooks('linwan', t0 + 3 * 24 * 60 * MINUTE).length, 0)
})
