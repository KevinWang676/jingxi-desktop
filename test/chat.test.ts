import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getVisibleMessages, removeExchange } from '../src/services/chat/branches.ts'
import {
  chooseCompactionStart,
  estimateTokens,
  readSummary,
  roundsBetween,
  usableSummary,
  type ContextRound,
} from '../src/services/chat/compaction.ts'
import { continueInstruction, trimRepeatedTail } from '../src/services/chat/continuation.ts'
import { getAnswerText, stripCitationMarks } from '../src/services/chat/reply.ts'
import { buildReplyView, showsThinkingTitle } from '../src/services/chat/view.ts'
import { toMdAst } from '../src/services/markdown/parse.ts'
import { createEchoFilter, formatStamp, stripStampEchoes } from '../src/services/chat/stamp.ts'
import type { AssistantMessage, Message, Session, UserMessage } from '../src/services/chat/types.ts'

const user = (id: string, parentId: string | null, content = id, createdAt = 0): UserMessage => ({
  id,
  role: 'user',
  content,
  files: [],
  createdAt,
  parentId,
})

const reply = (id: string, parentId: string, text = `answer ${id}`): AssistantMessage => ({
  id,
  role: 'assistant',
  createdAt: 0,
  model: null,
  prefix: true,
  status: 'done',
  blocks: [{ type: 'text', text }],
  parentId,
})

/** 按 [父, 子] 关系与选择拼出会话 */
const build = (messages: Message[], select: Record<string, string>, root: string): Session => ({
  id: 's',
  title: 't',
  createdAt: 0,
  updatedAt: 0,
  rootMessageId: root,
  messages: messages.map((message) =>
    select[message.id] ? { ...message, selectedChildId: select[message.id] } : message
  ),
})

const ids = (session: Session) => getVisibleMessages(session).map((message) => message.id)

test('removing an exchange reconnects the conversation after it', () => {
  const session = build(
    [
      user('q1', null),
      reply('a1', 'q1'),
      user('q2', 'a1'),
      reply('a2', 'q2'),
      user('q3', 'a2'),
      reply('a3', 'q3'),
    ],
    { q1: 'a1', a1: 'q2', q2: 'a2', a2: 'q3', q3: 'a3' },
    'q1'
  )
  const middle = removeExchange(session, 'q2')
  assert.ok(middle)
  assert.deepEqual(ids(middle.session), ['q1', 'a1', 'q3', 'a3'])
  assert.deepEqual(middle.removed.map((m) => m.id).sort(), ['a2', 'q2'])

  const first = removeExchange(session, 'q1')
  assert.ok(first)
  assert.deepEqual(ids(first.session), ['q2', 'a2', 'q3', 'a3'])
  assert.equal(first.session.rootMessageId, 'q2')

  const last = removeExchange(session, 'q3')
  assert.ok(last)
  assert.deepEqual(ids(last.session), ['q1', 'a1', 'q2', 'a2'])
  assert.equal(removeExchange(session, 'a1'), null)
  assert.equal(removeExchange(session, 'missing'), null)
})

test('removing an exchange drops every reply version and the branches hanging off them', () => {
  // q2 有两个回答版本 a2（当前）与 a2b；a2b 之后还有一段分支对话
  const session = build(
    [
      user('q1', null),
      reply('a1', 'q1'),
      user('q2', 'a1'),
      reply('a2b', 'q2'),
      user('x', 'a2b'),
      reply('xa', 'x'),
      reply('a2', 'q2'),
      user('q3', 'a2'),
      reply('a3', 'q3'),
    ],
    { q1: 'a1', a1: 'q2', q2: 'a2', a2b: 'x', x: 'xa', a2: 'q3', q3: 'a3' },
    'q1'
  )
  const result = removeExchange(session, 'q2')
  assert.ok(result)
  assert.deepEqual(result.removed.map((m) => m.id).sort(), ['a2', 'a2b', 'q2', 'x', 'xa'])
  assert.deepEqual(ids(result.session), ['q1', 'a1', 'q3', 'a3'])
  assert.equal(result.session.messages.length, 4)
})

test('removing the last exchange falls back to another version of the question', () => {
  const session = build(
    [
      user('q1', null),
      reply('a1', 'q1'),
      user('q2', 'a1'),
      reply('a2', 'q2'),
      user('q2b', 'a1'),
      reply('a2c', 'q2b'),
    ],
    { q1: 'a1', a1: 'q2b', q2: 'a2', q2b: 'a2c' },
    'q1'
  )
  const result = removeExchange(session, 'q2b')
  assert.ok(result)
  assert.deepEqual(ids(result.session), ['q1', 'a1', 'q2', 'a2'])
  const only = removeExchange(build([user('q', null), reply('a', 'q')], { q: 'a' }, 'q'), 'q')
  assert.ok(only)
  assert.equal(only.session.messages.length, 0)
  assert.equal(only.session.rootMessageId, null)
})

test('the answer excludes the preamble written before tool calls', () => {
  const message: AssistantMessage = {
    ...reply('a', 'q'),
    blocks: [
      { type: 'text', text: '我来查一下。' },
      {
        type: 'server_tool_use',
        id: 't',
        name: 'deepseek_web_search',
        input: { action: 'search', queries: ['x'] },
        caller: { type: 'direct' },
        kind: 'deep_search',
      },
      { type: 'thinking', thinking: '……' },
      { type: 'text', text: '上海明天有雨' },
      { type: 'text', text: '，记得带伞。' },
    ],
  }
  assert.equal(getAnswerText(message), '上海明天有雨，记得带伞。')
  assert.equal(getAnswerText(reply('b', 'q', '直接回答')), '直接回答')
})

test('a reply that searched without writing any thinking does not claim it thought', () => {
  const searched: AssistantMessage = {
    ...reply('a', 'q'),
    thinking: true,
    blocks: [
      {
        type: 'server_tool_use',
        id: 't',
        name: 'deepseek_web_search',
        input: { action: 'search', queries: ['北京 人少 散步'] },
        caller: { type: 'direct' },
        kind: 'deep_search',
      },
      { type: 'text', text: '去温榆河公园走走吧。' },
    ],
  }
  const view = buildReplyView(searched, false)
  // 回答出来以后：没有「已思考」标题，只列搜索步骤
  assert.equal(showsThinkingTitle(searched.thinking, view, true), false)
  // 还在等回答时照常显示「正在思考 / 正在搜索」
  assert.equal(showsThinkingTitle(searched.thinking, view, false), true)
  // 真的写了思考：标题照常
  const thought: AssistantMessage = {
    ...searched,
    blocks: [
      { type: 'thinking', thinking: '先查一下', startedAt: 0, endedAt: 2000 },
      ...searched.blocks,
    ],
  }
  assert.equal(showsThinkingTitle(thought.thinking, buildReplyView(thought, false), true), true)
  // 没开深度思考：也不挂标题
  assert.equal(showsThinkingTitle(false, view, true), false)
})

test('time stamps are stable and readable in both languages', () => {
  const time = new Date(2026, 11, 4, 21, 5).getTime()
  assert.equal(formatStamp(time, true), '[2026-12-04 周五 21:05]')
  assert.equal(formatStamp(time, false), '[Fri, 2026-12-04 21:05]')
})

test('token estimates count CJK characters individually', () => {
  assert.equal(estimateTokens('你好世界'), 4)
  assert.equal(estimateTokens('hello world!'), 3)
})

const rounds = (count: number, size: number): ContextRound[] =>
  Array.from({ length: count }, (_, i) => [
    user(`q${i}`, i === 0 ? null : `a${i - 1}`, '字'.repeat(size)),
    reply(`a${i}`, `q${i}`, '答'.repeat(size)),
  ])

test('compaction keeps roughly the most recent 16k tokens', () => {
  // 50 轮，每轮约 1k token（估算），服务端报告 50k
  const list = rounds(50, 500)
  const start = chooseCompactionStart(list, 50_000)
  assert.ok(start)
  const index = list.findIndex(([q]) => q.id === start)
  assert.equal(list.length - index, 16)
  // 太短的对话不整理
  assert.equal(chooseCompactionStart(rounds(4, 50_000), 400_000), null)
  // 至少保留 4 轮，即使每轮都很大
  const big = rounds(10, 30_000)
  const bigStart = chooseCompactionStart(big, 600_000)
  assert.equal(big.length - big.findIndex(([q]) => q.id === bigStart), 4)
})

test('summaries are used only while they start at the current context start', () => {
  const list = rounds(6, 10).flat()
  const session: Session = {
    id: 's',
    title: '',
    createdAt: 0,
    updatedAt: 0,
    messages: list,
    contextStartId: 'q4',
    contextSummary: { startId: 'q4', text: '前情', createdAt: 1 },
  }
  assert.equal(usableSummary(session, list), '前情')
  assert.equal(usableSummary({ ...session, contextStartId: 'q5' }, list), undefined)
  assert.equal(usableSummary(session, list.slice(0, 6)), undefined)
  assert.deepEqual(
    roundsBetween(list, 'q1', 'q4').map(([q]) => q.id),
    ['q1', 'q2', 'q3']
  )
  assert.deepEqual(
    roundsBetween(list, undefined, 'q2').map(([q]) => q.id),
    ['q0', 'q1']
  )
  assert.deepEqual(roundsBetween(list, 'q4', 'q1'), [])
})

test('summary output is cleaned and rejected when empty', () => {
  assert.equal(
    readSummary('<think>想想</think>\n\n用户和我聊了很多关于猫的事，决定周末去领养。'),
    '用户和我聊了很多关于猫的事，决定周末去领养。'
  )
  assert.equal(readSummary('好的'), null)
})

test('continuing drops text the model repeats from the end of the partial answer', () => {
  // 实测 Qwen3.8 说明续写时的输出（前文在句中断开）
  const partial = '那时的海不是蓝的，翻滚着泥沙与枯枝。我害怕那种力量，那是某种'
  assert.equal(
    trimRepeatedTail(partial, '我害怕那种力量，那是某种被压抑了太久的愤怒'),
    '被压抑了太久的愤怒'
  )
  assert.equal(trimRepeatedTail(partial, '某种古老的意志'), '古老的意志')
  assert.equal(
    trimRepeatedTail('翻滚着泥沙与枯枝。', '泥沙与枯枝。那种浑浊的厚重感'),
    '那种浑浊的厚重感'
  )
  // 没有重复、只有一个字或只有标点相同时原样保留
  assert.equal(trimRepeatedTail(partial, '原始的、未被驯服的咆哮。'), '原始的、未被驯服的咆哮。')
  assert.equal(trimRepeatedTail('他说：“好', '好的。”'), '好的。”')
  assert.equal(trimRepeatedTail('第一部分……', '……第二部分'), '……第二部分')
  assert.equal(trimRepeatedTail('Hello wor', 'ld, again'), 'ld, again')
  // 截在词中间、续写把整个词重写一遍：去掉重复的那几个字母后正好接上
  assert.equal(trimRepeatedTail('Hello wor', 'world, again'), 'ld, again')
  assert.equal(trimRepeatedTail('Hello world', ' world, again'), ', again')
})

test('the continue instruction quotes the last characters of the partial answer', () => {
  const text = continueInstruction('第一段。\n\n第二段写到一半，那是某种  ', true)
  assert.match(text, /写到「第二段写到一半，那是某种」时中断了/)
  assert.match(continueInstruction('It was a dark and stormy', false), /cut off at “k and stormy”/)
})

test('time markers and memory dates copied into a reply are removed, also when streamed', () => {
  // 实测 Qwen3.8 的回答（像引用角标那样附在句末）
  const cases: [string, string][] = [
    [
      '阿哲，这么晚了还没睡呀？[2026-12-04 周五 23:40]\n\n听到你说',
      '阿哲，这么晚了还没睡呀？\n\n听到你说',
    ],
    ['还在脑子里转？[2026-12-04 周五 23:40] 这个点还醒着', '还在脑子里转？这个点还醒着'],
    ['面试应该就在眼前了吧？[2026-12-04] 我记得', '面试应该就在眼前了吧？我记得'],
    ['早点休息，[Fri, 2026-12-04 23:40]明天见。', '早点休息，明天见。'],
    [
      '心里肯定不好受吧。[2026-12-04 周五]首先，先深呼吸一下。',
      '心里肯定不好受吧。首先，先深呼吸一下。',
    ],
    // 保留：行首的日期、代码里的日期、引用角标、普通方括号
    ['- [2026-12-04] 完成周报\n[2026-12-05] 开会', '- [2026-12-04] 完成周报\n[2026-12-05] 开会'],
    ['console.log("[2026-12-04] started")', 'console.log("[2026-12-04] started")'],
    [
      '上海明天多云[citation:2]。见[注]与[链接](https://a.b)',
      '上海明天多云[citation:2]。见[注]与[链接](https://a.b)',
    ],
  ]
  for (const [input, expected] of cases) {
    assert.equal(stripStampEchoes(input), expected)
    for (const size of [1, 2, 3, 5, 8]) {
      const filter = createEchoFilter()
      let streamed = ''
      for (let i = 0; i < input.length; i += size) {
        streamed += filter.push(input.slice(i, i + size))
      }
      assert.equal(streamed + filter.flush(), expected, `chunks of ${size}: ${input}`)
    }
  }
})

test('citation marks that point to no real source are not shown or sent back', () => {
  // 实测 Qwen3.8 在没有搜索的回答里把记忆当作出处
  const text =
    '团子今晚有没有陪着你？[citation:无] 面试就在下周[citation:memory]。据报道明天多云[citation:1]，后天有雨[citation:2]。'
  const source = { index: 1, url: 'https://example.com', title: '天气', siteName: '', snippet: '' }
  const ast = toMdAst(text, { sources: [source as never], disableLink: false })
  const flat = JSON.stringify(ast)
  assert.doesNotMatch(flat, /citation:无|citation:memory|citation:2/)
  assert.match(flat, /"type":"citation"/)
  assert.equal(
    stripCitationMarks(text),
    '团子今晚有没有陪着你？ 面试就在下周。据报道明天多云，后天有雨。'
  )
})
