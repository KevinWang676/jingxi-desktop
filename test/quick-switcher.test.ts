import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  fold,
  highlight,
  makeSnippet,
  matchScore,
  messageText,
  moveSelection,
  parseQuery,
  QUICK_LIMITS,
  searchCharacters,
  searchChats,
  searchMessages,
  toMessageEntries,
  type MessageResult,
} from '../src/services/chat/quickSearch.js'
import { createMessageSearcher } from '../src/services/chat/quickSearchRunner.js'
import type { AssistantMessage, Session, SessionSummary } from '../src/services/chat/types.js'

const characters = [
  { id: 'jingxi', name: '鲸喜', aliases: [], tagline: '住在你电脑里的小鲸鱼' },
  { id: 'gojo', name: '五条悟', aliases: ['Gojo Satoru', '最强'], tagline: '当代最强的咒术师' },
  { id: 'sakura', name: '木之本樱', aliases: ['小樱', 'Sakura'], tagline: '库洛牌的主人' },
  { id: 'wu', name: '吴悟', aliases: [], tagline: '' },
]

const summary = (id: string, title: string, updatedAt: number, characterId = 'jingxi') =>
  ({ id, title, createdAt: updatedAt, updatedAt, characterId }) satisfies SessionSummary

const reply = (id: string, text: string, createdAt: number): AssistantMessage => ({
  id,
  role: 'assistant',
  createdAt,
  model: null,
  prefix: true,
  status: 'done',
  blocks: [
    { type: 'thinking', thinking: '思考里提到了秘密暗号' },
    { type: 'text', text },
  ],
})

const linear = (id: string, title: string, lines: string[], at = 1000): Session => ({
  id,
  title,
  createdAt: at,
  updatedAt: at + lines.length,
  messages: lines.map((text, index) =>
    index % 2 === 0
      ? { id: `${id}-m${index}`, role: 'user', content: text, files: [], createdAt: at + index }
      : reply(`${id}-m${index}`, text, at + index)
  ),
})

const text = (parts: { text: string }[] | null) => parts?.map((part) => part.text).join('') ?? null
const hits = (parts: { text: string; hit: boolean }[] | null) =>
  parts?.filter((part) => part.hit).map((part) => part.text) ?? []

test('queries are folded: case, full-width forms and extra spaces do not matter', () => {
  assert.deepEqual(parseQuery('  ＧＯＪＯ　Satoru '), ['gojo', 'satoru'])
  assert.deepEqual(parseQuery('喜久福 喜久福'), ['喜久福'])
  assert.deepEqual(parseQuery('   '), [])
  const { folded, map } = fold('Ａb㎏')
  assert.equal(folded, 'abkg')
  // 「㎏」折成两个字符，都指回原文里的同一个位置；末尾是哨兵
  assert.deepEqual(map, [0, 1, 2, 2, 3])
})

test('match score: exact beats prefix beats substring, every term must appear', () => {
  const exact = matchScore('五条悟', ['五条悟'])
  const prefix = matchScore('五条悟', ['五条'])
  const inside = matchScore('五条悟', ['条悟'])
  assert.ok(exact > prefix && prefix > inside && inside > 0)
  assert.equal(matchScore('五条悟', ['五条', '樱']), 0)
  assert.ok(matchScore('Gojo Satoru', ['satoru', 'gojo']) > 0)
  assert.equal(matchScore('', ['a']), 0)
  assert.equal(matchScore('abc', []), 0)
  // 中文按连续的字匹配，不做拼音
  assert.equal(matchScore('五条悟', ['wutiao']), 0)
})

test('characters: name outranks alias outranks tagline; ties keep rail order', () => {
  assert.deepEqual(
    searchCharacters(characters, parseQuery('悟')).map((item) => item.characterId),
    ['gojo', 'wu']
  )
  assert.deepEqual(
    searchCharacters(characters, parseQuery('最强')).map((item) => item.characterId),
    ['gojo']
  )
  assert.deepEqual(
    searchCharacters(characters, parseQuery('ｓａｋｕｒａ')).map((item) => item.title),
    ['木之本樱']
  )
  // 名字里的命中排在「一句话介绍」里的命中之前
  assert.deepEqual(
    searchCharacters(characters, parseQuery('鲸')).map((item) => item.characterId),
    ['jingxi']
  )
  assert.deepEqual(searchCharacters(characters, parseQuery('不存在')), [])
})

test('characters: an empty query lists everyone, capped', () => {
  assert.equal(searchCharacters(characters, []).length, 4)
  assert.equal(searchCharacters(characters, [], 2).length, 2)
  const many = Array.from({ length: 30 }, (_, index) => ({
    id: `c${index}`,
    name: `角色${index}`,
    aliases: [],
    tagline: '',
  }))
  assert.equal(searchCharacters(many, parseQuery('角色')).length, QUICK_LIMITS.characters)
})

test('chats: matched by title, better match first, then newest; untitled chats never match', () => {
  const sessions = [
    summary('a', '周末去看海的计划', 300),
    summary('b', '看海', 100),
    summary('c', '去年看海的照片', 400),
    summary('d', '', 500),
  ]
  assert.deepEqual(
    searchChats(sessions, parseQuery('看海')).map((item) => item.sessionId),
    ['b', 'c', 'a']
  )
  assert.deepEqual(searchChats(sessions, parseQuery('新对话')), [])
})

test('chats: an empty query lists the most recent ones, capped', () => {
  const sessions = Array.from({ length: 20 }, (_, index) =>
    summary(`s${index}`, `对话${index}`, index)
  )
  const recent = searchChats(sessions, [])
  assert.equal(recent.length, QUICK_LIMITS.recentChats)
  assert.equal(recent[0]?.sessionId, 's19')
  assert.equal(searchChats(sessions, parseQuery('对话')).length, QUICK_LIMITS.chats)
})

test('snippets centre on the first hit, mark every hit and add ellipses where text was cut', () => {
  const long = `${'前'.repeat(40)}今天买了喜久福，毛豆生奶油味的喜久福最好吃${'后'.repeat(80)}`
  const parts = makeSnippet(long, ['喜久福'])
  assert.deepEqual(hits(parts), ['喜久福', '喜久福'])
  const whole = text(parts) ?? ''
  assert.ok(whole.startsWith('…') && whole.endsWith('…'))
  assert.ok(whole.length < 70)
  // 短文字原样返回，不加省略号
  assert.equal(text(makeSnippet('喜久福好吃', ['喜久福'])), '喜久福好吃')
  assert.deepEqual(makeSnippet('喜久福好吃', ['喜久福'])?.[0], { text: '喜久福', hit: true })
})

test('snippets fold case and width but show the original text; newlines become spaces', () => {
  const parts = makeSnippet('第一行\nＨello　World', parseQuery('hello world'))
  assert.deepEqual(hits(parts), ['Ｈello', 'World'])
  assert.equal(text(parts), '第一行 Ｈello World')
  assert.equal(makeSnippet('只有 hello', parseQuery('hello world')), null)
  assert.equal(makeSnippet('anything', []), null)
})

test('snippets never split an emoji in half', () => {
  const parts = makeSnippet(`${'😀'.repeat(20)}汤圆${'😀'.repeat(40)}`, ['汤圆'])
  for (const part of parts ?? []) {
    assert.ok(!/[\ud800-\udbff]$/.test(part.text.replace(/…$/, '')), part.text)
    assert.ok(!/^[\udc00-\udfff]/.test(part.text.replace(/^…/, '')), part.text)
  }
})

test('highlight marks hits in a title without cutting it', () => {
  assert.deepEqual(highlight('喜久福和甜食', ['喜久福']), [
    { text: '喜久福', hit: true },
    { text: '和甜食', hit: false },
  ])
  assert.deepEqual(highlight('Gojo Satoru', parseQuery('SATORU')), [
    { text: 'Gojo ', hit: false },
    { text: 'Satoru', hit: true },
  ])
  assert.deepEqual(highlight('没有命中', ['樱']), [{ text: '没有命中', hit: false }])
  assert.deepEqual(highlight('标题', []), [{ text: '标题', hit: false }])
})

test('only what the user sees of a message is searchable', () => {
  assert.equal(
    messageText({ id: 'u', role: 'user', content: '你好', files: [], createdAt: 1 }),
    '你好'
  )
  const answer = reply('a', '正文[citation:3]在这里', 2)
  assert.equal(messageText(answer), '正文在这里')
  assert.ok(!messageText(answer).includes('秘密暗号'))
  const template: AssistantMessage = {
    ...answer,
    blocks: [{ type: 'text', text: '服务端提示', isTemplate: true }],
  }
  assert.equal(messageText(template), '')
})

test('message search follows the visible branch only, newest first, capped per chat', () => {
  const session = linear('s', '流水账', ['汤圆一', '汤圆二', '汤圆三', '汤圆四', '别的'])
  const entries = toMessageEntries(session)
  assert.equal(entries[0]?.text, '别的')
  const found = searchMessages(session, entries, ['汤圆'])
  assert.equal(found.length, QUICK_LIMITS.messagesPerChat)
  assert.deepEqual(
    found.map((item) => item.messageId),
    ['s-m3', 's-m2', 's-m1']
  )
  assert.equal(found[0]?.role, 'assistant')
  assert.equal(found[0]?.chatTitle, '流水账')
  assert.deepEqual(searchMessages(session, entries, []), [])

  // 分支：只有当前选中的那一支被搜到
  const branched: Session = {
    id: 'b',
    title: '',
    createdAt: 1,
    updatedAt: 2,
    rootMessageId: 'q',
    messages: [
      {
        id: 'q',
        role: 'user',
        content: '问题',
        files: [],
        createdAt: 1,
        parentId: null,
        selectedChildId: 'a2',
      },
      { ...reply('a1', '旧版本里有汤圆', 2), parentId: 'q' },
      { ...reply('a2', '新版本里没有', 3), parentId: 'q' },
    ],
  }
  assert.deepEqual(searchMessages(branched, toMessageEntries(branched), ['汤圆']), [])
})

test('arrow keys move the selection and wrap; other keys are left alone', () => {
  assert.equal(moveSelection('ArrowDown', 0, 3), 1)
  assert.equal(moveSelection('ArrowDown', 2, 3), 0)
  assert.equal(moveSelection('ArrowUp', 0, 3), 2)
  assert.equal(moveSelection('ArrowDown', -1, 3), 0)
  assert.equal(moveSelection('ArrowUp', -1, 3), 2)
  assert.equal(moveSelection('Home', 2, 3), 0)
  assert.equal(moveSelection('End', 0, 3), 2)
  assert.equal(moveSelection('ArrowDown', 0, 0), -1)
  assert.equal(moveSelection('Enter', 0, 3), null)
  assert.equal(moveSelection('a', 0, 3), null)
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

test('the message searcher reads chats newest first, streams results and stops at the cap', async () => {
  const sessions = Array.from({ length: 12 }, (_, index) =>
    linear(`s${index}`, `对话${index}`, ['汤圆 a', '汤圆 b', '汤圆 c', '汤圆 d'], 1000 - index)
  )
  const loaded: string[] = []
  const searcher = createMessageSearcher((id) => {
    loaded.push(id)
    return sessions.find((session) => session.id === id)
  })
  const updates: { count: number; done: boolean }[] = []
  let final: MessageResult[] = []
  searcher.search(['汤圆'], sessions, (results, done) => {
    updates.push({ count: results.length, done })
    final = results
  })
  await settle()
  assert.equal(final.length, QUICK_LIMITS.messages)
  assert.equal(updates.at(-1)?.done, true)
  assert.ok(updates.length > 2, 'results arrive chat by chat')
  // 每段对话 3 条，凑够 20 条只需读 7 段，后面的不再读
  assert.deepEqual(loaded, ['s0', 's1', 's2', 's3', 's4', 's5', 's6'])
  assert.equal(final[0]?.sessionId, 's0')
})

test('the message searcher reuses extracted text until a chat changes, and drops it on dispose', async () => {
  const session = linear('s', '对话', ['汤圆', '芝麻'])
  let loads = 0
  const searcher = createMessageSearcher(() => {
    loads += 1
    return session
  })
  const run = async (terms: string[], sessions: SessionSummary[]) => {
    let found: MessageResult[] = []
    searcher.search(terms, sessions, (results) => (found = results))
    await settle()
    return found
  }
  assert.equal((await run(['汤圆'], [session])).length, 1)
  assert.equal((await run(['芝麻'], [session])).length, 1)
  assert.equal(loads, 1)
  await run(['芝麻'], [{ ...session, updatedAt: session.updatedAt + 1 }])
  assert.equal(loads, 2)
  searcher.dispose()
  await run(['芝麻'], [{ ...session, updatedAt: session.updatedAt + 1 }])
  assert.equal(loads, 3)
})

test('a newer search cancels the one in flight; unreadable chats are skipped', async () => {
  const sessions = [
    linear('a', 'A', ['汤圆']),
    linear('b', 'B', ['汤圆']),
    linear('c', 'C', ['芝麻']),
  ]
  const searcher = createMessageSearcher(async (id) => {
    await new Promise((resolve) => setTimeout(resolve, 5))
    if (id === 'b') {
      throw new Error('unreadable')
    }
    return sessions.find((session) => session.id === id)
  })
  const first: boolean[] = []
  let second: MessageResult[] = []
  searcher.search(['汤圆'], sessions, (_results, done) => first.push(done))
  searcher.search(['芝麻'], sessions, (results) => (second = results))
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.deepEqual(first, [], 'the cancelled search never reports')
  assert.deepEqual(
    second.map((item) => item.sessionId),
    ['c']
  )
  // 没有输入：立刻以空结果结束
  let empty: { results: MessageResult[]; done: boolean } | undefined
  searcher.search([], sessions, (results, done) => (empty = { results, done }))
  assert.deepEqual(empty, { results: [], done: true })
})
