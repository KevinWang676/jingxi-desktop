import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  BackgroundStore,
  CharacterStore,
  ChatStore,
  keyOf,
  type SessionMeta,
} from '../desktop/store.ts'

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'chat-store-'))

const session = (id: string, updatedAt: number, fileIds: string[] = [], title = `t-${id}`) => {
  const meta: SessionMeta = { id, title, createdAt: 1, updatedAt, fileIds }
  const json = JSON.stringify({
    id,
    title,
    createdAt: 1,
    updatedAt,
    messages: [
      { id: 'm', role: 'user', content: 'hi', files: fileIds.map((file) => ({ id: file })) },
    ],
  })
  return { meta, json }
}

const bytes = (text: string) => new TextEncoder().encode(text)
const exists = (file: string) =>
  fs.stat(file).then(
    () => true,
    () => false
  )

test('saves, lists and loads sessions with their files', async () => {
  const root = await tmp()
  const store = new ChatStore(root)
  const a = session('a', 10, ['f1'])
  await store.save(a.meta, a.json, [{ id: 'f1', bytes: bytes('image') }])
  assert.deepEqual(await store.list(), [a.meta])
  assert.equal(await store.load('a'), a.json)
  assert.equal(Buffer.from((await store.getFile('f1'))!).toString(), 'image')
  assert.equal(await store.load('missing'), undefined)
  assert.equal(await store.getFile('missing'), undefined)
})

test('a new instance rebuilds the list from session files when the cache is missing or corrupt', async () => {
  const root = await tmp()
  const first = new ChatStore(root)
  const a = session('a', 10)
  const b = session('b', 20, ['f'])
  await first.save(a.meta, a.json)
  await first.save(b.meta, b.json)
  await first.flush()

  await fs.rm(path.join(root, 'index.json'))
  const byId = (list: SessionMeta[]) => [...list].sort((x, y) => x.id.localeCompare(y.id))
  assert.deepEqual(byId(await new ChatStore(root).list()), [a.meta, b.meta])

  await fs.writeFile(path.join(root, 'index.json'), '{not json')
  assert.deepEqual(byId(await new ChatStore(root).list()), [a.meta, b.meta])
})

test('picks up session files changed outside the app and ignores unreadable ones without deleting them', async () => {
  const root = await tmp()
  const first = new ChatStore(root)
  const a = session('a', 10)
  await first.save(a.meta, a.json)
  await first.flush()

  const restored = session('restored', 30)
  await fs.writeFile(path.join(root, 'sessions', 'restored.json'), restored.json)
  const broken = path.join(root, 'sessions', 'broken.json')
  await fs.writeFile(broken, '{"id": "broken"')
  const leftover = path.join(root, 'sessions', 'a.json.tmp-0123456789ab')
  await fs.writeFile(leftover, 'partial')

  const ids = (await new ChatStore(root).list()).map((item) => item.id).sort()
  assert.deepEqual(ids, ['a', 'restored'])
  assert.equal(await exists(broken), true)
  assert.equal(await exists(leftover), false)
})

test('writes are atomic replacements and leave no temporary files', async () => {
  const root = await tmp()
  const store = new ChatStore(root)
  for (let i = 0; i < 20; i += 1) {
    const next = session('a', i)
    void store.save(next.meta, next.json)
  }
  await store.flush()
  assert.equal(JSON.parse((await store.load('a'))!).updatedAt, 19)
  assert.deepEqual(await fs.readdir(path.join(root, 'sessions')), ['a.json'])
})

test('rename updates both the file and the list', async () => {
  const root = await tmp()
  const store = new ChatStore(root)
  const a = session('a', 10)
  await store.save(a.meta, a.json)
  await store.rename('a', '新标题')
  assert.equal((await store.list())[0].title, '新标题')
  assert.equal(JSON.parse((await store.load('a'))!).title, '新标题')
  await store.flush()
  assert.equal((await new ChatStore(root).list())[0].title, '新标题')
})

test('deleting a session removes only files no other session references', async () => {
  const root = await tmp()
  const store = new ChatStore(root)
  const a = session('a', 10, ['shared', 'own'])
  const b = session('b', 10, ['shared'])
  await store.save(a.meta, a.json, [
    { id: 'shared', bytes: bytes('s') },
    { id: 'own', bytes: bytes('o') },
  ])
  await store.save(b.meta, b.json)
  await store.delete('a')
  assert.deepEqual(
    (await store.list()).map((item) => item.id),
    ['b']
  )
  assert.equal(await store.getFile('own'), undefined)
  assert.ok(await store.getFile('shared'))
})

test('unsafe ids are stored under hashed names and never escape the data directory', async () => {
  const root = await tmp()
  const store = new ChatStore(path.join(root, 'data'))
  for (const id of ['../../evil', 'CON', 'Mixed-Case', 'a/b', 'x'.repeat(300), '对话']) {
    assert.match(keyOf(id), /^h-[a-f0-9]{40}$/)
    const item = session(id, 5, [id])
    await store.save(item.meta, item.json, [{ id, bytes: bytes(id) }])
    assert.equal(await store.load(id), item.json)
    assert.equal(Buffer.from((await store.getFile(id))!).toString(), id)
  }
  assert.equal(
    keyOf('3f2c9a1e-0b7d-4c55-9e0a-1234567890ab'),
    '3f2c9a1e-0b7d-4c55-9e0a-1234567890ab'
  )
  assert.deepEqual(await fs.readdir(root), ['data'])
  await store.flush()
  assert.equal((await new ChatStore(path.join(root, 'data')).list()).length, 6)
})

test('merge only adds or updates: local-only chats stay, the newer copy wins, existing files are kept', async () => {
  const root = await tmp()
  const store = new ChatStore(path.join(root, 'data'))
  const staging = new ChatStore(path.join(root, 'data', '.import'))

  const localOnly = session('local-only', 50)
  const localNewer = session('both-local-newer', 90, ['f-keep'], 'local')
  const localOlder = session('both-archive-newer', 10, [], 'local')
  await store.save(localOnly.meta, localOnly.json)
  await store.save(localNewer.meta, localNewer.json, [{ id: 'f-keep', bytes: bytes('local') }])
  await store.save(localOlder.meta, localOlder.json)

  const archiveOlder = session('both-local-newer', 20, ['f-keep'], 'archive')
  const archiveNewer = session('both-archive-newer', 70, ['f-new'], 'archive')
  const archiveOnly = session('archive-only', 5)
  await staging.save(archiveOlder.meta, archiveOlder.json, [
    { id: 'f-keep', bytes: bytes('archive') },
  ])
  await staging.save(archiveNewer.meta, archiveNewer.json, [{ id: 'f-new', bytes: bytes('new') }])
  await staging.save(archiveOnly.meta, archiveOnly.json)

  assert.deepEqual(await store.mergeFrom(staging), { added: 1, updated: 1, skipped: 1 })
  await staging.destroy()

  const titles = Object.fromEntries((await store.list()).map((item) => [item.id, item.title]))
  assert.deepEqual(titles, {
    'local-only': 't-local-only',
    'both-local-newer': 'local',
    'both-archive-newer': 'archive',
    'archive-only': 't-archive-only',
  })
  assert.equal(Buffer.from((await store.getFile('f-keep'))!).toString(), 'local')
  assert.equal(Buffer.from((await store.getFile('f-new'))!).toString(), 'new')
  assert.equal(await exists(path.join(root, 'data', '.import')), false)

  // 合并结果已落盘：重新打开后列表一致
  await store.flush()
  assert.equal((await new ChatStore(path.join(root, 'data')).list()).length, 4)
})

test('patchFileTypes backfills attachment MIME types in staged sessions', async () => {
  const root = await tmp()
  const store = new ChatStore(root)
  const a = session('a', 10, ['img'])
  await store.save(a.meta, a.json)
  await store.patchFileTypes({ img: 'image/png' }, ['a', 'missing'])
  assert.equal(JSON.parse((await store.load('a'))!).messages[0].files[0].mimeType, 'image/png')
})

test('clear removes chats and attachments but not the background library', async () => {
  const root = await tmp()
  const store = new ChatStore(root)
  const backgrounds = new BackgroundStore(path.join(root, 'backgrounds'))
  const a = session('a', 10, ['f'])
  await store.save(a.meta, a.json, [{ id: 'f', bytes: bytes('x') }])
  await backgrounds.save('bg-1', bytes('wallpaper'))
  await store.clear()
  assert.deepEqual(await store.list(), [])
  assert.equal(await store.getFile('f'), undefined)
  assert.deepEqual(await backgrounds.list(), ['bg-1'])
  assert.equal(Buffer.from((await backgrounds.load('bg-1'))!).toString(), 'wallpaper')
  await backgrounds.delete('bg-1')
  assert.deepEqual(await backgrounds.list(), [])
  await assert.rejects(backgrounds.save('../x', bytes('no')))
})

test('saving a session that no longer references an attachment removes the original', async () => {
  const root = await tmp()
  const store = new ChatStore(root)
  const a = session('a', 10, ['f1', 'shared'])
  const b = session('b', 11, ['shared'])
  await store.save(a.meta, a.json, [
    { id: 'f1', bytes: bytes('one') },
    { id: 'shared', bytes: bytes('both') },
  ])
  await store.save(b.meta, b.json)
  // 删除了 a 里引用两个附件的那一轮
  const trimmed = session('a', 12, [])
  await store.save(trimmed.meta, trimmed.json)
  assert.equal(await store.getFile('f1'), undefined)
  // 另一个对话仍在引用的保留
  assert.equal(Buffer.from((await store.getFile('shared'))!).toString(), 'both')
  // 未被任何对话记录过的文件（如草稿附件）不受影响
  await store.putFiles([{ id: 'draft', bytes: bytes('draft') }])
  await store.save(trimmed.meta, trimmed.json)
  assert.ok(await store.getFile('draft'))
})

test('sessions keep their character in the list; old sessions have none', async () => {
  const root = await tmp()
  const store = new ChatStore(root)
  const old = session('old', 10)
  const withCharacter = session('new', 20)
  const meta: SessionMeta = { ...withCharacter.meta, characterId: 'c-1' }
  const json = JSON.stringify({ ...JSON.parse(withCharacter.json), characterId: 'c-1' })
  await store.save(old.meta, old.json)
  await store.save(meta, json)
  const byId = async (target: ChatStore) =>
    Object.fromEntries((await target.list()).map((item) => [item.id, item.characterId]))
  assert.deepEqual(await byId(store), { old: undefined, new: 'c-1' })
  // 重命名不丢角色
  await store.rename('new', '改名')
  assert.deepEqual(await byId(store), { old: undefined, new: 'c-1' })
  await store.flush()
  // 列表缓存与由对话文件重建的结果一致
  assert.deepEqual(await byId(new ChatStore(root)), { old: undefined, new: 'c-1' })
  await fs.rm(path.join(root, 'index.json'))
  assert.deepEqual(await byId(new ChatStore(root)), { old: undefined, new: 'c-1' })
})

test('clearing all chats keeps the files it is told to keep (avatars)', async () => {
  const root = await tmp()
  const store = new ChatStore(root)
  const a = session('a', 10, ['f1'])
  await store.save(a.meta, a.json, [{ id: 'f1', bytes: bytes('attachment') }])
  await store.putFiles([
    { id: 'avatar-1', bytes: bytes('face') },
    { id: 'Avatar Two', bytes: bytes('face 2') },
    { id: 'old-avatar', bytes: bytes('old') },
  ])
  await store.clear(['avatar-1', 'Avatar Two'])
  assert.deepEqual(await store.list(), [])
  assert.equal(await store.getFile('f1'), undefined)
  assert.equal(await store.getFile('old-avatar'), undefined)
  assert.equal(Buffer.from((await store.getFile('avatar-1'))!).toString(), 'face')
  assert.equal(Buffer.from((await store.getFile('Avatar Two'))!).toString(), 'face 2')
  // 不传时与原来一样全部清空
  await store.clear()
  assert.equal(await store.getFile('avatar-1'), undefined)
})

test('removeFiles deletes only files no chat refers to', async () => {
  const root = await tmp()
  const store = new ChatStore(root)
  const a = session('a', 10, ['shared'])
  await store.save(a.meta, a.json, [{ id: 'shared', bytes: bytes('in use') }])
  await store.putFiles([{ id: 'avatar-1', bytes: bytes('face') }])
  await store.removeFiles(['avatar-1', 'shared', 'missing'])
  assert.equal(await store.getFile('avatar-1'), undefined)
  assert.equal(Buffer.from((await store.getFile('shared'))!).toString(), 'in use')
})

test('character files are stored one per character, atomically, with safe ids', async () => {
  const root = await tmp()
  const dir = path.join(root, 'characters')
  const store = new CharacterStore(dir)
  assert.deepEqual(await store.list(), [])
  const card = (id: string, name: string) => JSON.stringify({ id, name })
  await store.save('jingxi', card('jingxi', '鲸喜'))
  await store.save('0f3a-uuid', card('0f3a-uuid', '五条悟'))
  assert.deepEqual((await fs.readdir(dir)).sort(), ['0f3a-uuid.json', 'jingxi.json'])
  assert.equal(await store.load('jingxi'), card('jingxi', '鲸喜'))
  assert.equal(await store.load('missing'), undefined)
  assert.deepEqual(
    (await store.list()).sort(),
    [card('0f3a-uuid', '五条悟'), card('jingxi', '鲸喜')].sort()
  )

  // 覆盖写入后只有新内容，没有残留的临时文件
  await store.save('jingxi', card('jingxi', '团子'))
  assert.equal(await store.load('jingxi'), card('jingxi', '团子'))
  assert.equal(
    (await fs.readdir(dir)).some((name) => name.includes('.tmp-')),
    false
  )

  // ID 同时是文件名：路径穿越、大小写与保留名一律拒绝
  for (const bad of ['../evil', 'a/b', 'UPPER', 'con', '', 'x'.repeat(65)]) {
    await assert.rejects(store.save(bad, card(bad, 'x')), /Invalid character id/)
    await assert.rejects(store.load(bad), /Invalid character id/)
    await assert.rejects(store.delete(bad), /Invalid character id/)
  }
  // 档案里的 ID 必须与文件名一致；内容必须是 JSON 对象，且不过大
  await assert.rejects(store.save('a', card('b', 'x')), /does not match/)
  await assert.rejects(store.save('a', 'not json'))
  await assert.rejects(store.save('a', '[]'), /does not match/)
  await assert.rejects(
    store.save('a', JSON.stringify({ id: 'a', name: 'x'.repeat(CharacterStore.MAX_BYTES) })),
    /Invalid character document/
  )

  // 上次中断留下的临时文件与无关文件不进入列表
  await fs.writeFile(path.join(dir, 'jingxi.json.tmp-0123456789ab'), 'partial')
  await fs.writeFile(path.join(dir, 'notes.txt'), 'x')
  assert.equal((await store.list()).length, 2)
  assert.equal(await exists(path.join(dir, 'jingxi.json.tmp-0123456789ab')), false)

  await store.delete('0f3a-uuid')
  await store.delete('0f3a-uuid')
  assert.deepEqual(await store.list(), [card('jingxi', '团子')])
})

test("the list carries a chat's summary and incognito flag, read back from the session file", async () => {
  const root = await tmp()
  const store = new ChatStore(root)
  const plain = session('plain', 10)
  const summary = { text: '用户聊了搬家的事。', at: 5, upTo: 'm' }
  const body = { ...JSON.parse(plain.json), id: 'noted', summary, incognito: true }
  await store.save(plain.meta, plain.json)
  await store.save({ ...plain.meta, id: 'noted', summary, incognito: true }, JSON.stringify(body))
  await store.flush()
  const byId = async (target: ChatStore) =>
    Object.fromEntries((await target.list()).map((item) => [item.id, item]))
  assert.deepEqual((await byId(store)).noted.summary, summary)
  assert.equal((await byId(store)).noted.incognito, true)
  assert.equal((await byId(store)).plain.summary, undefined)
  assert.equal('incognito' in (await byId(store)).plain, false)
  // 列表缓存丢了：从对话文件里重新读出来
  await fs.rm(path.join(root, 'index.json'))
  const rebuilt = await byId(new ChatStore(root))
  assert.deepEqual(rebuilt.noted.summary, summary)
  assert.equal(rebuilt.noted.incognito, true)
})
