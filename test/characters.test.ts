import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyLegacyPersona,
  applyPatch,
  duplicateOf,
  fromCharacterFile,
  greetingField,
  greetingOf,
  isModified,
  orderCharacters,
  refreshBuiltin,
  relocalizeBuiltin,
  resolveCharacterId,
  restoreField,
  restoreRevision,
  toCharacterFile,
} from '../src/services/characters/core.ts'
import {
  BUILTIN_FIELDS,
  builtinText,
  createJingxi,
  JINGXI_REV,
} from '../src/services/characters/jingxi.ts'
import {
  createCharacter,
  JINGXI_ID,
  LIMITS,
  MAX_REVISIONS,
  normalizeCharacter,
  type Character,
} from '../src/services/characters/types.ts'
import { migrateLegacyKeys } from '../src/services/localStore.ts'

const canon = (extra: Partial<Character> = {}): Character =>
  createCharacter(
    {
      id: 'c-1',
      name: '五条悟',
      source: { type: 'canon', title: '咒术回战', medium: '漫画' },
      personality: '自信，爱开玩笑',
      origin: { personality: 'source' },
      ...extra,
    },
    1000
  )

test('createCharacter fills safe defaults', () => {
  const card = createCharacter({ id: 'c-0', name: ' 小满 ' }, 5)
  assert.equal(card.name, '小满')
  assert.equal(card.schema, 1)
  assert.deepEqual(card.source, { type: 'original', title: '', medium: '' })
  assert.equal(card.mode, 'companion')
  assert.equal(card.avatar, null)
  assert.equal(card.diary, false)
  // 原创角色没有原作可查；来自作品的角色默认先查证
  assert.equal(card.canonCheck, false)
  assert.equal(canon().canonCheck, true)
  assert.deepEqual(card.voice, {
    clipId: null,
    transcript: '',
    speed: 1,
    autoplay: false,
    readNarration: false,
  })
  assert.deepEqual([card.createdAt, card.updatedAt], [5, 5])
  assert.deepEqual([card.revisions, card.origin, card.sources], [[], {}, []])
  assert.throws(() => createCharacter({ id: 'c-0', name: '   ' }))
  assert.throws(() => createCharacter({ id: '../etc', name: 'x' }))
})

test('normalizeCharacter repairs untrusted data and caps every field', () => {
  assert.equal(normalizeCharacter(null), null)
  assert.equal(normalizeCharacter({ id: 'Bad ID', name: 'x' }), null)
  assert.equal(normalizeCharacter({ id: 'ok', name: '' }), null)
  const card = normalizeCharacter(
    {
      id: 'c-2',
      name: 'x'.repeat(200),
      tagline: 'y'.repeat(100),
      aliases: ['a', 'a', 7, ' b '],
      source: { type: 'builtin', title: 42 },
      avatar: '../../secret',
      basics: [{ label: '年龄', value: 28 }, 'junk', { label: '', value: '' }],
      personality: 'p'.repeat(5000),
      relationships: [{ relation: '没有名字' }, { name: '夏油杰', relation: '挚友' }],
      speech: { style: 3, catchphrases: Array.from({ length: 40 }, (_, i) => `句${i}`) },
      quotes: [{ text: '' }, { text: '会赢的。', context: 5 }],
      examples: [{ user: '只有提问' }, { user: '你好', character: '哟。' }],
      mode: 'weird',
      voice: { speed: 99, clipId: 'Bad Clip' },
      sources: [{ url: 'javascript:alert(1)' }, { url: 'https://example.com/a', title: 'A' }],
      origin: { personality: 'user', name: 'robot', id: 'user' },
      revisions: Array.from({ length: 30 }, (_, at) => ({ at, fields: { personality: 'old' } })),
      createdAt: 'yesterday',
    },
    777
  )
  assert.ok(card)
  assert.equal(card.name.length, LIMITS.name)
  assert.equal(card.tagline.length, LIMITS.tagline)
  assert.deepEqual(card.aliases, ['a', 'b'])
  // 内置身份只属于应用自带的鲸喜：别的卡不能冒充
  assert.equal(card.source.type, 'original')
  assert.equal(card.builtin, undefined)
  assert.equal(card.avatar, null)
  assert.deepEqual(card.basics, [{ label: '年龄', value: '' }])
  assert.equal(card.personality.length, LIMITS.personality)
  assert.deepEqual(
    card.relationships.map((item) => item.name),
    ['夏油杰']
  )
  assert.equal(card.speech.catchphrases.length, LIMITS.catchphrases)
  assert.deepEqual(card.quotes, [{ text: '会赢的。', context: '' }])
  assert.deepEqual(card.examples, [{ user: '你好', character: '哟。' }])
  assert.equal(card.mode, 'companion')
  assert.equal(card.voice.speed, 2)
  assert.equal(card.voice.clipId, null)
  assert.deepEqual(card.sources, [{ url: 'https://example.com/a', title: 'A' }])
  assert.deepEqual(card.origin, { personality: 'user' })
  assert.equal(card.revisions.length, MAX_REVISIONS)
  assert.deepEqual([card.createdAt, card.updatedAt], [777, 777])
})

test('unknown top-level fields survive a rewrite by an older app', () => {
  const card = normalizeCharacter({
    id: 'c-3',
    name: '未来',
    mood: { today: '晴' },
    tint: '#4E8FFF',
    builtin: true,
    builtinRev: 9,
  }) as (Character & Record<string, unknown>) | null
  assert.ok(card)
  assert.deepEqual(card.mood, { today: '晴' })
  assert.equal(card.tint, '#4E8FFF')
  assert.equal(card.builtin, undefined)
  assert.equal(card.builtinRev, undefined)
  // 再经过一次修改与序列化，未知字段仍在
  const { character } = applyPatch(card, { tagline: '明天见' }, 'user')
  const reread = normalizeCharacter(JSON.parse(JSON.stringify(character))) as Record<
    string,
    unknown
  > | null
  assert.deepEqual(reread?.mood, { today: '晴' })
})

test('the built-in card carries the specified content in both languages', () => {
  const zh = createJingxi('zh-CN', 1)
  assert.equal(zh.id, JINGXI_ID)
  assert.equal(zh.builtin, true)
  assert.equal(zh.builtinRev, JINGXI_REV)
  assert.equal(zh.name, '鲸喜')
  assert.equal(zh.tagline, '住在你电脑里的小鲸鱼')
  assert.deepEqual(
    [zh.source.type, zh.mode, zh.diary, zh.canonCheck],
    ['builtin', 'companion', true, false]
  )
  assert.deepEqual(
    zh.basics.map((item) => item.label),
    ['身份', '住处', '喜欢', '不喜欢']
  )
  assert.equal(zh.basics[1].value, '你的电脑里，它管这里叫「浅海」')
  assert.match(zh.personality, /^好奇心重/)
  assert.match(zh.personality, /最不想做的，是一个只会说「你真棒」的回声。/)
  assert.match(zh.personality, /事情做完，它还是鲸喜，不会变成客服。$/)
  assert.match(zh.background, /鲸鱼的记性再好，也怕忘了重要的事。$/)
  assert.equal(zh.speech.selfReference, '我')
  assert.deepEqual(zh.speech.catchphrases, ['然后呢？', '等等，这个我得记一下。', '浮上来透口气。'])
  assert.equal(zh.examples.length, 3)
  assert.equal(zh.examples[0].user, '今天好累')
  assert.equal(zh.greeting, '你好，我是鲸喜，一只住在你电脑里的小鲸鱼。我该怎么称呼你？')
  assert.ok(zh.tagline.length <= LIMITS.tagline)
  // 没有字段被长度上限截断
  assert.ok(zh.personality.length < LIMITS.personality)

  const en = createJingxi('en-US', 1)
  assert.equal(en.name, 'Jingxi')
  assert.equal(en.examples.length, 3)
  assert.equal(en.basics.length, 4)
  assert.match(en.greeting, /What should I call you\?$/)
  assert.equal(en.tagline, 'A small whale in your computer')
  assert.ok(en.tagline.length <= LIMITS.tagline)
})

test('no built-in field is truncated or dropped by the card limits, in either language', () => {
  // 写进内置卡的每一个字都应当原样出现在档案里：长度上限、去重与空条目过滤都不能改动它
  for (const locale of ['zh-CN', 'en-US'] as const) {
    const card = createJingxi(locale, 1)
    const source = builtinText(locale)
    for (const field of BUILTIN_FIELDS) {
      assert.deepEqual(card[field], source[field], `${locale} ${field}`)
    }
  }
})

test('each mode opens with its own greeting; story falls back to the usual one', () => {
  const character = canon({ greeting: '又来了？', storyGreeting: '（高专的操场上）哟，新来的？' })
  assert.equal(greetingOf(character), '又来了？')
  assert.equal(greetingField(character), 'greeting')
  const story = { ...character, mode: 'story' as const }
  assert.equal(greetingOf(story), '（高专的操场上）哟，新来的？')
  assert.equal(greetingField(story), 'storyGreeting')
  // 旧的档案、导入的角色卡没有故事的开场：两种模式都用平常的开场白
  assert.equal(greetingOf({ ...story, storyGreeting: '' }), '又来了？')
  // 存进文件再读回来，两段开场白都在
  const saved = normalizeCharacter(JSON.parse(JSON.stringify(story)))
  assert.equal(saved?.storyGreeting, '（高专的操场上）哟，新来的？')
  assert.equal(saved?.greeting, '又来了？')
  assert.equal(normalizeCharacter({ ...story, storyGreeting: 42 })?.storyGreeting, '')
})

test('applyPatch records origin and previous values, newest first, at most 10', () => {
  const card = canon()
  const first = applyPatch(card, { personality: '毒舌', tagline: '最强' }, 'user', 2000)
  assert.deepEqual(first.changed.sort(), ['personality', 'tagline'])
  assert.equal(first.character.personality, '毒舌')
  assert.deepEqual(first.character.origin, { personality: 'user', tagline: 'user' })
  assert.deepEqual(first.character.revisions, [
    { at: 2000, fields: { personality: '自信，爱开玩笑', tagline: '' } },
  ])
  assert.equal(first.character.updatedAt, 2000)

  // 没有变化的补丁原样返回，不产生修订
  const same = applyPatch(first.character, { personality: '毒舌' }, 'user', 3000)
  assert.equal(same.character, first.character)
  assert.deepEqual(same.changed, [])

  // 清空名字的补丁无效
  assert.equal(applyPatch(card, { name: '  ' }, 'user').character, card)
  // 元数据不接受补丁
  const meta = applyPatch(card, { id: 'other', createdAt: 1 } as never, 'user')
  assert.equal(meta.character, card)

  // 模型的改写记为 ai
  const ai = applyPatch(card, { world: '咒术界' }, 'ai', 2000)
  assert.equal(ai.character.origin.world, 'ai')

  let current = card
  for (let index = 0; index < 14; index++) {
    // 每次相隔一小时：不会被并成一次修改
    current = applyPatch(
      current,
      { personality: `版本 ${index}` },
      'user',
      10_000_000 * (index + 1)
    ).character
  }
  assert.equal(current.revisions.length, MAX_REVISIONS)
  assert.equal(current.revisions[0].fields.personality, '版本 12')
  assert.equal(current.revisions.at(-1)?.fields.personality, '版本 3')
})

test('quick successive edits of one field keep only the earliest previous value', () => {
  const card = canon()
  const a = applyPatch(card, { personality: '改一' }, 'user', 1000).character
  const b = applyPatch(a, { personality: '改二' }, 'user', 60_000).character
  assert.equal(b.revisions.length, 1)
  assert.equal(b.revisions[0].fields.personality, '自信，爱开玩笑')
  // 过了十分钟再改，另记一份
  const c = applyPatch(b, { personality: '改三' }, 'user', 20 * 60_000).character
  assert.equal(c.revisions.length, 2)
  // 改另一个字段，也另记一份
  const d = applyPatch(c, { world: '东京' }, 'user', 20 * 60_000 + 1).character
  assert.equal(d.revisions.length, 3)
})

test('isModified and restoreField bring a field back to its original', () => {
  const card = canon()
  assert.equal(isModified(card, 'personality'), false)
  const once = applyPatch(card, { personality: '改一' }, 'user', 1_000_000).character
  const twice = applyPatch(once, { personality: '改二' }, 'user', 9_000_000).character
  assert.equal(isModified(twice, 'personality'), true)
  // 原来是空的字段没有「原样」可恢复
  const filled = applyPatch(card, { world: '咒术界' }, 'user', 1_000_000).character
  assert.equal(isModified(filled, 'world'), false)
  // 原创角色的内容本来就是用户写的
  const original = applyPatch(
    createCharacter({ id: 'o', name: '小满', personality: '安静' }),
    { personality: '话多' },
    'user'
  ).character
  assert.equal(isModified(original, 'personality'), false)

  const restored = restoreField(twice, 'personality', 10_000_000)
  assert.equal(restored.personality, '自信，爱开玩笑')
  assert.equal(restored.origin.personality, undefined)
  assert.deepEqual(restored.revisions, [])
  assert.equal(isModified(restored, 'personality'), false)
  assert.ok(restored.updatedAt > twice.updatedAt)
  assert.equal(restoreField(card, 'personality'), card)
})

test('restoreRevision undoes one change and can itself be undone', () => {
  const card = canon()
  const edited = applyPatch(
    card,
    { personality: '毒舌', world: '东京' },
    'user',
    1_000_000
  ).character
  const undone = restoreRevision(edited, 0, 9_000_000)
  assert.equal(undone.character.personality, '自信，爱开玩笑')
  assert.equal(undone.character.world, '')
  assert.equal(undone.character.revisions[0].fields.personality, '毒舌')
  assert.deepEqual(restoreRevision(edited, 5).changed, [])
})

test('a newer built-in card refreshes untouched fields and keeps user edits', () => {
  const stored = applyPatch(
    { ...createJingxi('zh-CN', 1), builtinRev: 1, avatar: 'avatar-1', diary: false },
    { name: '团子', personality: '我改过的性格' },
    'user',
    2000
  ).character
  const fresh = {
    ...createJingxi('zh-CN', 1),
    personality: '新版性格',
    background: '新版经历',
    tagline: '新版介绍',
  }
  const next = refreshBuiltin(stored, fresh, BUILTIN_FIELDS, 2, 3000)
  assert.equal(next.builtinRev, 2)
  assert.equal(next.name, '团子')
  assert.equal(next.personality, '我改过的性格')
  assert.equal(next.background, '新版经历')
  assert.equal(next.tagline, '新版介绍')
  // 头像、开关与修订记录不是内置内容
  assert.equal(next.avatar, 'avatar-1')
  assert.equal(next.diary, false)
  assert.deepEqual(next.revisions, stored.revisions)
  // 版本没有变新时不动
  assert.equal(refreshBuiltin(next, { ...fresh, background: '再新' }, BUILTIN_FIELDS, 2), next)
  // 没有记录过版本的旧档案也会刷新
  const legacy = { ...createJingxi('zh-CN', 1), builtinRev: undefined, background: '很旧' }
  assert.equal(refreshBuiltin(legacy, fresh, BUILTIN_FIELDS, 1).background, '新版经历')
})

test('switching the language re-localizes only untouched built-in text', () => {
  const zh = createJingxi('zh-CN', 1)
  const en = createJingxi('en-US', 1)
  const stored = applyPatch(zh, { greeting: '嗨，我回来了。' }, 'user', 2000).character
  const next = relocalizeBuiltin(stored, zh, en, BUILTIN_FIELDS)
  assert.equal(next.name, 'Jingxi')
  assert.equal(next.personality, en.personality)
  assert.equal(next.greeting, '嗨，我回来了。')
  // 已经是当前语言时不产生新对象
  assert.equal(relocalizeBuiltin(next, zh, en, BUILTIN_FIELDS), next)
  assert.equal(relocalizeBuiltin(zh, en, zh, BUILTIN_FIELDS), zh)
})

test('legacy persona settings migrate into the built-in card, idempotently', () => {
  const jingxi = createJingxi('zh-CN', 1)
  const migrated = applyLegacyPersona(
    jingxi,
    { assistantName: ' 团子 ', persona: '你是一个温柔的朋友。' },
    2000
  )
  assert.equal(migrated.name, '团子')
  assert.equal(migrated.userNotes, '你是一个温柔的朋友。')
  assert.deepEqual(migrated.origin, { name: 'user', userNotes: 'user' })
  // 迁移不是一次编辑：不留修订，也就不会显示「已修改」
  assert.deepEqual(migrated.revisions, [])
  // 再执行一次结果相同
  assert.equal(
    applyLegacyPersona(migrated, { assistantName: '团子', persona: '你是一个温柔的朋友。' }),
    migrated
  )
  // 名字与默认相同、没有设定时什么都不改
  assert.equal(applyLegacyPersona(jingxi, { assistantName: '鲸喜', persona: '' }), jingxi)
  assert.equal(applyLegacyPersona(jingxi, { assistantName: '', persona: '' }), jingxi)
  // 已经写过「我的理解」的不覆盖
  const noted = { ...jingxi, userNotes: '我自己写的' }
  assert.equal(applyLegacyPersona(noted, { assistantName: '', persona: '旧设定' }), noted)
})

test('localStorage keys move from chat-demo: to jingxi: once', () => {
  const data = new Map<string, string>([
    ['chat-demo:locale', 'zh-CN'],
    ['chat-demo:user-name', '阿宁'],
    ['chat-demo:persona', '温柔一点'],
    ['chat-demo:api-key', 'sk-plaintext'],
    ['chat-demo:search', 'false'],
    ['jingxi:search', 'true'],
    ['unrelated', 'keep'],
  ])
  const storage = {
    get length() {
      return data.size
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  }
  assert.equal(migrateLegacyKeys(storage), 3)
  assert.deepEqual(Object.fromEntries(data), {
    'jingxi:locale': 'zh-CN',
    'jingxi:user-name': '阿宁',
    'jingxi:persona': '温柔一点',
    // 新键已有值时保留新值
    'jingxi:search': 'true',
    unrelated: 'keep',
  })
  // 旧的明文密钥不迁移，直接删除
  assert.equal([...data.values()].includes('sk-plaintext'), false)
  assert.equal(migrateLegacyKeys(storage), 0)
})

test('duplicates and character files become ordinary new characters', () => {
  const jingxi = applyPatch(
    createJingxi('zh-CN', 1),
    { userNotes: '调皮一点' },
    'user',
    2000
  ).character
  const copy = duplicateOf(jingxi, 'copy-1', '鲸喜 副本', 3000)
  assert.ok(copy)
  assert.equal(copy.id, 'copy-1')
  assert.equal(copy.builtin, undefined)
  assert.equal(copy.source.type, 'original')
  assert.equal(copy.userNotes, '调皮一点')
  assert.deepEqual(copy.revisions, [])
  assert.equal(copy.createdAt, 3000)

  const card = canon({ avatar: 'avatar-9', sources: [{ url: 'https://a.example/x', title: 'X' }] })
  const edited = applyPatch(card, { personality: '毒舌' }, 'user', 2000).character
  const file = toCharacterFile(edited)
  assert.doesNotMatch(file, /avatar-9/)
  const imported = fromCharacterFile(file, 'new-id', 5000)
  assert.ok(imported)
  assert.equal(imported.id, 'new-id')
  assert.equal(imported.name, '五条悟')
  assert.equal(imported.personality, '毒舌')
  assert.equal(imported.avatar, null)
  assert.deepEqual(imported.revisions, [])
  assert.deepEqual(imported.sources, card.sources)
  assert.equal(imported.origin.personality, 'user')
  // 导入的鲸喜是普通角色
  const whale = fromCharacterFile(toCharacterFile(jingxi), 'whale-2')
  assert.equal(whale?.builtin, undefined)
  assert.equal(whale?.source.type, 'imported')
  assert.equal(fromCharacterFile('not json', 'x'), null)
  assert.equal(fromCharacterFile(JSON.stringify({ format: 'other', character: card }), 'x'), null)
  assert.equal(fromCharacterFile(JSON.stringify(card), 'x'), null)
})

test('the rail puts the built-in character first, then the most recently chatted', () => {
  const jingxi = createJingxi('zh-CN', 50)
  const a = createCharacter({ id: 'a', name: 'A' }, 10)
  const b = createCharacter({ id: 'b', name: 'B' }, 20)
  const c = createCharacter({ id: 'c', name: 'C' }, 30)
  const order = orderCharacters([a, b, jingxi, c], new Map([['a', 900]]))
  assert.deepEqual(
    order.map((item) => item.id),
    ['jingxi', 'a', 'c', 'b']
  )
  // 没有记录角色的旧对话、角色已删除的对话都归鲸喜
  const known = new Set(['jingxi', 'a'])
  assert.equal(resolveCharacterId(undefined, known), 'jingxi')
  assert.equal(resolveCharacterId('a', known), 'a')
  assert.equal(resolveCharacterId('gone', known), 'jingxi')
  assert.equal(
    resolveCharacterId('a', (id) => id === 'a'),
    'a'
  )
})
