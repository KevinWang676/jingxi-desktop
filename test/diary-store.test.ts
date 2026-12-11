// 话头的保存放在 localStorage：这里给它一个放在内存里的
const storage = new Map<string, string>()
Object.assign(globalThis, {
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
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { DIARY_MAX_BYTES, DiaryStore } from '../desktop/diary.ts'

const { addHooks, consumeHook, dropHooks, HOOK_TTL, listHooks } =
  await import('../src/services/companion/hooks.ts')
const { chooseOpener } = await import('../src/services/companion/opener.ts')

const tempDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'jingxi-diary-'))

const record = (characterId: string, date: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ id: `${characterId}-${date}`, characterId, date, body: '正文', ...extra })

test('diary files: one folder per character, one file per day', async () => {
  const root = await tempDir()
  const store = new DiaryStore(root)
  assert.deepEqual(await store.list(), [])
  assert.deepEqual(await store.characters(), [])
  await store.save('jingxi', '2026-12-05', record('jingxi', '2026-12-05'))
  await store.save('jingxi', '2026-11-30', record('jingxi', '2026-11-30'))
  await store.save('linwan', '2026-12-05', record('linwan', '2026-12-05'))
  assert.deepEqual((await fs.readdir(path.join(root, 'jingxi'))).sort(), [
    '2026-11-30.json',
    '2026-12-05.json',
  ])
  assert.deepEqual((await store.characters()).sort(), ['jingxi', 'linwan'])
  const dates = async (...args: [string?, string?]) =>
    (await store.list(...args)).map((json) => {
      const value = JSON.parse(json) as { characterId: string; date: string }
      return `${value.characterId}:${value.date}`
    })
  assert.deepEqual(await dates(), ['jingxi:2026-11-30', 'jingxi:2026-12-05', 'linwan:2026-12-05'])
  assert.deepEqual(await dates('jingxi'), ['jingxi:2026-11-30', 'jingxi:2026-12-05'])
  assert.deepEqual(await dates('jingxi', '2026-12'), ['jingxi:2026-12-05'])
  assert.deepEqual(await dates('nobody'), [])
  assert.equal(await store.load('jingxi', '2026-12-05'), record('jingxi', '2026-12-05'))
  assert.equal(await store.load('jingxi', '2026-12-06'), undefined)
  // 覆盖写（重写、收藏、已读、删除记号）
  await store.save('jingxi', '2026-12-05', record('jingxi', '2026-12-05', { deleted: true }))
  assert.match((await store.load('jingxi', '2026-12-05')) ?? '', /"deleted":true/)
  await store.delete('jingxi', '2026-11-30')
  assert.deepEqual(await dates('jingxi'), ['jingxi:2026-12-05'])
  // 删除角色：整个目录没有了，别的角色不受影响
  await store.deleteAll('jingxi')
  assert.deepEqual(await store.characters(), ['linwan'])
  assert.deepEqual(await dates(), ['linwan:2026-12-05'])
  await store.deleteAll('jingxi')
})

test('diary files: ids and dates are validated, and an entry must match its location', async () => {
  const root = await tempDir()
  const store = new DiaryStore(path.join(root, 'diary'))
  const ok = record('jingxi', '2026-12-05')
  for (const id of ['../evil', 'a/b', '', 'UPPER', 'con', 'x'.repeat(65), 5, null, undefined]) {
    await assert.rejects(store.save(id, '2026-12-05', ok), /character id/, String(id))
    await assert.rejects(store.deleteAll(id), /character id/, String(id))
  }
  for (const date of ['2026-12-5', '2026-02-30', '2026-13-01', '../2026-12-05', '', 20261205]) {
    await assert.rejects(store.save('jingxi', date, ok), /date/, String(date))
    await assert.rejects(store.load('jingxi', date), /date/, String(date))
    await assert.rejects(store.delete('jingxi', date), /date/, String(date))
  }
  await assert.rejects(store.list('jingxi', '2026-1'), /month/)
  await assert.rejects(store.list('../x'), /character id/)
  // 文件里的角色与日期必须和它的位置一致
  await assert.rejects(store.save('linwan', '2026-12-05', ok), /does not match/)
  await assert.rejects(store.save('jingxi', '2026-12-06', ok), /does not match/)
  await assert.rejects(store.save('jingxi', '2026-12-05', '[1]'), /does not match/)
  await assert.rejects(store.save('jingxi', '2026-12-05', '{broken'))
  await assert.rejects(store.save('jingxi', '2026-12-05', 5), /Invalid diary document/)
  await assert.rejects(
    store.save(
      'jingxi',
      '2026-12-05',
      record('jingxi', '2026-12-05', { body: 'x'.repeat(DIARY_MAX_BYTES) })
    ),
    /Invalid diary document/
  )
  // 什么都没有写到目录之外
  assert.deepEqual(await fs.readdir(root), [])
})

test('diary files: writes are atomic and stray files are ignored', async () => {
  const root = await tempDir()
  const store = new DiaryStore(root)
  await store.save('jingxi', '2026-12-05', record('jingxi', '2026-12-05'))
  const dir = path.join(root, 'jingxi')
  // 没有留下临时文件
  assert.deepEqual(await fs.readdir(dir), ['2026-12-05.json'])
  // 上次写入中断留下的临时文件、别的文件、过大的文件：都不进入列表
  await fs.writeFile(path.join(dir, '2026-12-06.json.tmp-0123456789ab'), '{"half":')
  await fs.writeFile(path.join(dir, 'notes.txt'), 'hello')
  await fs.writeFile(path.join(dir, '2026-12-07.json'), 'x'.repeat(DIARY_MAX_BYTES + 1))
  await fs.mkdir(path.join(root, 'Not A Character'))
  await fs.writeFile(path.join(root, 'stray.json'), '{}')
  assert.equal((await store.list()).length, 1)
  assert.deepEqual(await store.characters(), ['jingxi'])
  // 临时文件被顺手清掉，别的文件原样留着
  assert.deepEqual((await fs.readdir(dir)).sort(), [
    '2026-12-05.json',
    '2026-12-07.json',
    'notes.txt',
  ])
})

test('diary hooks: added with a three-day life, deduplicated, dropped when the entry goes', () => {
  const t0 = new Date(2026, 11, 6, 4, 5).getTime()
  const added = addHooks(
    [
      { characterId: 'jingxi', text: '面试怎么样？', reason: 'diary' },
      { characterId: 'jingxi', text: '面试怎么样？', reason: 'diary' },
      { characterId: 'linwan', text: '上次那本书看完了吗', reason: 'diary' },
    ],
    t0
  )
  assert.equal(added.length, 2)
  assert.equal(added[0].expiresAt, t0 + HOOK_TTL)
  assert.equal(HOOK_TTL, 3 * 24 * 60 * 60 * 1000)
  assert.deepEqual(
    listHooks('jingxi', t0 + 1).map((hook) => [hook.text, hook.reason]),
    [['面试怎么样？', 'diary']]
  )
  // 三天后过期
  assert.equal(listHooks('jingxi', t0 + HOOK_TTL - 1).length, 1)
  assert.equal(listHooks('jingxi', t0 + HOOK_TTL).length, 0)
  // 重写或删除日记：它留下的、还没用上的话头收回
  dropHooks((hook) => hook.characterId === 'linwan' && hook.reason === 'diary')
  assert.deepEqual(listHooks('linwan', t0 + 1), [])
})

test('a hook opens the next chat, newest first, and is consumed only by the first send', () => {
  storage.clear()
  const t0 = new Date(2026, 11, 8, 9).getTime()
  // 记忆整理留下的话头（昨天），和日记留下的（今天）走同一条路
  dropHooks(() => true)
  addHooks(
    [{ characterId: 'jingxi', text: '你现在还在杭州吗？', reason: 'unsure', itemId: 'm1' }],
    t0
  )
  addHooks([{ characterId: 'jingxi', text: '面试怎么样？', reason: 'diary' }], t0 + 1000)
  const now = t0 + 2000
  const open = (extra: Partial<Parameters<typeof chooseOpener>[0]> = {}) =>
    chooseOpener({ hooks: listHooks('jingxi', now), met: true, greeting: '', ...extra })
  // 一次只用一条，最新的优先
  const first = open()
  assert.equal(first.text, '面试怎么样？')
  assert.ok(first.hookId)
  // 光是看到新对话页不算用掉：再打开还是这一句
  assert.equal(open().text, '面试怎么样？')
  // 用户发出了第一条消息：这条用掉，下一段新对话轮到另一条
  consumeHook(first.hookId as string, now)
  const second = open()
  assert.equal(second.text, '你现在还在杭州吗？')
  consumeHook(second.hookId as string, now)
  // 都用完了：回到平时的开场白
  assert.deepEqual(open({ greeting: '平时的开场白' }), { text: '平时的开场白' })
  assert.deepEqual(open(), { text: '' })
})

test('the opener: a set line wins, hooks need a previous chat, otherwise the greeting', () => {
  const hooks = [
    { id: 'h2', text: '新的话头' },
    { id: 'h1', text: '旧的话头' },
  ]
  // 从日记页「回应这篇」过来：用定好的那一句，话头留着下次用
  assert.deepEqual(
    chooseOpener({ opening: ' 昨天的日记里我写了：『…』 ', hooks, met: true, greeting: '开场白' }),
    { text: '昨天的日记里我写了：『…』' }
  )
  assert.deepEqual(chooseOpener({ hooks, met: true, greeting: '开场白' }), {
    text: '新的话头',
    hookId: 'h2',
  })
  // 第一次见面：说档案里的开场白，不用话头
  assert.deepEqual(chooseOpener({ hooks, met: false, greeting: '开场白' }), { text: '开场白' })
  // 无痕聊天不用话头（不会被用掉，留到下一段普通对话）
  assert.deepEqual(chooseOpener({ hooks, met: true, incognito: true, greeting: '开场白' }), {
    text: '开场白',
  })
  assert.deepEqual(chooseOpener({ opening: '  ', hooks: [], met: true, greeting: '' }), {
    text: '',
  })
})

test('memory never reads the diary; the diary only reads memory', async () => {
  const services = new URL('../src/services/', import.meta.url)
  const source = async (dir: string) =>
    Promise.all(
      (await fs.readdir(new URL(dir, services)))
        .filter((name) => name.endsWith('.ts'))
        .map(async (name) => ({
          name,
          text: await fs.readFile(new URL(`${dir}${name}`, services), 'utf8'),
        }))
    )
  // 提炼与整理记忆的代码不碰日记：日记里的一句话变不成关于用户的事实
  for (const { name, text } of await source('memory/')) {
    assert.doesNotMatch(text, /from '\.\.\/diary\//, `memory/${name} imports the diary`)
  }
  // 日记从记忆那里只拿读的东西：不写、不改、不删
  const readOnly = new Set(['initMemory', 'isAutoMemoryOn', 'useMemory', 'isSealed', 'visibleTo'])
  let checked = 0
  for (const { name, text } of await source('diary/')) {
    for (const match of text.matchAll(/import \{([^}]*)\} from '\.\.\/memory\/\w+\.js'/g)) {
      const names = match[1]
        .split(',')
        .map((item) => item.trim().replace(/^type\s+/, ''))
        .filter(Boolean)
      for (const item of names) {
        assert.ok(
          readOnly.has(item) || /^[A-Z]/.test(item),
          `diary/${name} takes ${item} from memory`
        )
        checked += 1
      }
    }
  }
  // 确实找到了日记对记忆的引用（正则没有落空）
  assert.ok(checked >= 5)
})
