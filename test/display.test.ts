import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Parent, Root } from 'mdast'
import { readSessionFile } from '../src/services/chat/history/schema.ts'
import { toLocalSession } from '../src/services/chat/history/toLocal.ts'
import { displayAnswer } from '../src/services/chat/reply.ts'
import {
  formatDividerTime,
  needsTimeDivider,
  TIME_DIVIDER_GAP,
} from '../src/services/chat/timeline.ts'
import { splitNarration } from '../src/services/markdown/narration.ts'
import { toMdAst } from '../src/services/markdown/parse.ts'
import { fillTemplate } from '../src/i18n/index.ts'
import { formatCount, formatDay, splitClauses } from '../src/utils/format.ts'

const parts = (text: string, edges?: Parameters<typeof splitNarration>[1]) =>
  splitNarration(text, edges).map((part) => (part.narration ? `<${part.value}>` : part.value))

test('full-width brackets are narration anywhere; nesting and empties are handled', () => {
  assert.deepEqual(parts('（抬头看了你一眼）来了？'), ['<（抬头看了你一眼）>', '来了？'])
  assert.deepEqual(parts('好啊（笑）那就走吧（伸手）'), [
    '好啊',
    '<（笑）>',
    '那就走吧',
    '<（伸手）>',
  ])
  assert.deepEqual(parts('（他笑了（很轻）一下）嗯。'), ['<（他笑了（很轻）一下）>', '嗯。'])
  assert.deepEqual(parts('没有括号的一句话'), ['没有括号的一句话'])
  assert.deepEqual(parts('空的（）不算'), ['空的（）不算'])
  // 没有写完的全角括号：在段落末尾时先按旁白显示（流式输出），否则照原样
  assert.deepEqual(parts('走吧（回头看'), ['走吧（回头看'])
  assert.deepEqual(parts('走吧（回头看', { openEnded: true }), ['走吧', '<（回头看>'])
})

test('half-width brackets count only at the start or end of a sentence', () => {
  assert.deepEqual(parts('(叹气) 行吧。'), ['<(叹气)>', ' 行吧。'])
  assert.deepEqual(parts('你来了。(抬头) 坐。'), ['你来了。', '<(抬头)>', ' 坐。'])
  assert.deepEqual(parts('坐吧 (指了指椅子)'), ['坐吧 ', '<(指了指椅子)>'])
  assert.deepEqual(parts('第一行\n(换了个姿势)继续说'), ['第一行\n', '<(换了个姿势)>', '继续说'])
  // 句中的半角括号不是旁白
  assert.deepEqual(parts('调用 f(x) 得到结果'), ['调用 f(x) 得到结果'])
  assert.deepEqual(parts('I use Python (3.12) daily'), ['I use Python (3.12) daily'])
  // 没写完的半角括号不处理
  assert.deepEqual(parts('看这个 (还没完', { openEnded: true }), ['看这个 (还没完'])
  // 文字的一端紧挨着行内代码等节点时，那一端不是句子的边界
  assert.deepEqual(parts('(x) 即可', { start: false }), ['(x) 即可'])
  assert.deepEqual(parts('见下文 (注)', { end: false }), ['见下文 (注)'])
})

/** 语法树里所有节点的类型与文字，便于断言 */
const flatten = (root: Root): string[] => {
  const out: string[] = []
  const visit = (node: Parent | Parent['children'][number]) => {
    if ('value' in node && typeof node.value === 'string') {
      out.push(`${node.type}:${node.value}`)
    }
    if ('children' in node) {
      node.children.forEach(visit)
    }
  }
  visit(root)
  return out
}

test('the narration transform never touches code, links, or headings', () => {
  const ast = toMdAst(
    [
      '（推门进来）你好。看 `f（x）` 和 [（链接）](https://example.com)。',
      '',
      '```js',
      'call（1） // （注释）',
      '```',
      '',
      '# 标题（不动）',
      '',
      '**（低声）** 别出声。调用 `g`(y) 即可 (回头)',
    ].join('\n'),
    { sources: undefined, disableLink: false, narration: true }
  )
  assert.deepEqual(flatten(ast), [
    'narration:（推门进来）',
    'text:你好。看 ',
    'inlineCode:f（x）',
    'text: 和 ',
    'text:（链接）',
    'text:。',
    'code:call（1） // （注释）',
    'text:标题（不动）',
    // 加粗里的旁白照样标出
    'narration:（低声）',
    'text: 别出声。调用 ',
    'inlineCode:g',
    'text:(y) 即可 ',
    'narration:(回头)',
  ])
  // 流式输出到一半：段落末尾没写完的旁白先按旁白显示
  const streaming = toMdAst('好。（慢慢转过身', {
    sources: undefined,
    disableLink: false,
    narration: true,
  })
  assert.deepEqual(flatten(streaming), ['text:好。', 'narration:（慢慢转过身'])
  // 不要求标旁白时原样返回（思考过程、用户设置里的说明等）
  const plain = toMdAst('（推门进来）你好。', { sources: undefined, disableLink: false })
  assert.deepEqual(flatten(plain), ['text:（推门进来）你好。'])
})

test('time dividers appear between messages more than an hour apart', () => {
  const base = new Date(2026, 11, 5, 21, 0).getTime()
  assert.equal(needsTimeDivider(undefined, base), false)
  assert.equal(needsTimeDivider(base, base + TIME_DIVIDER_GAP), false)
  assert.equal(needsTimeDivider(base, base + TIME_DIVIDER_GAP + 1), true)
  assert.equal(needsTimeDivider(base, base + 5 * 60_000), false)
  assert.equal(needsTimeDivider(base, Number.NaN), false)

  const now = new Date(2026, 11, 5, 22, 30).getTime()
  assert.equal(formatDividerTime(new Date(2026, 11, 5, 9, 5).getTime(), now, true), '09:05')
  assert.equal(formatDividerTime(new Date(2026, 11, 4, 23, 40).getTime(), now, true), '昨天 23:40')
  assert.equal(
    formatDividerTime(new Date(2026, 11, 4, 23, 40).getTime(), now, false),
    'Yesterday 23:40'
  )
  // 「昨天」按日历日算：零点刚过时，两小时前也是昨天
  const afterMidnight = new Date(2026, 11, 6, 0, 30).getTime()
  assert.equal(
    formatDividerTime(new Date(2026, 11, 5, 22, 30).getTime(), afterMidnight, true),
    '昨天 22:30'
  )
  assert.equal(formatDividerTime(new Date(2026, 10, 3, 8, 0).getTime(), now, true), '11月3日 08:00')
  assert.equal(formatDividerTime(new Date(2026, 10, 3, 8, 0).getTime(), now, false), 'Nov 3, 08:00')
  assert.equal(
    formatDividerTime(new Date(2025, 0, 9, 8, 0).getTime(), now, true),
    '2025年1月9日 08:00'
  )
  assert.equal(
    formatDividerTime(new Date(2025, 0, 9, 8, 0).getTime(), now, false),
    'Jan 9, 2025, 08:00'
  )
})

test('story replies are shown and copied without citation marks', () => {
  const answer = {
    markdown: '那是在涩谷[citation:2]。（顿了顿）[citation:1][citation:3]',
    text: '那是在涩谷[citation:2]。',
  }
  assert.deepEqual(displayAnswer(answer, { citations: false }), {
    markdown: '那是在涩谷。（顿了顿）',
    text: '那是在涩谷。',
  })
  // 陪伴模式保留角标（由渲染器换成来源徽标）
  assert.equal(displayAnswer(answer, {}), answer)
  assert.equal(displayAnswer(answer, { citations: true }), answer)
})

test('backups carry the character of a chat; older archives still import', () => {
  // 归档里的一个会话文件（chat_sessions/<id>.json），带鲸喜日记的三个扩展字段
  const file = {
    id: 's-1',
    title: '走廊',
    pinned: false,
    current_message_id: 2,
    inserted_at: '2026-12-04T10:00:00.000Z',
    updated_at: '2026-12-04T11:00:00.000Z',
    character_id: 'c-gojo',
    greeting: '（摘下眼罩）哟，新面孔。',
    incognito: true,
    messages: [
      {
        id: 1,
        parent_id: null,
        role: 'USER',
        status: 'FINISHED',
        thinking_enabled: false,
        search_enabled: false,
        accumulated_token_usage: 0,
        inserted_at: '2026-12-04T10:00:00.000Z',
        fragments: [{ type: 'REQUEST', content: '老师好' }],
      },
      {
        id: 2,
        parent_id: 1,
        role: 'ASSISTANT',
        status: 'FINISHED',
        thinking_enabled: false,
        search_enabled: false,
        accumulated_token_usage: 12,
        inserted_at: '2026-12-04T10:01:00.000Z',
        fragments: [{ type: 'RESPONSE', content: '哟。' }],
      },
    ],
  }
  const restored = toLocalSession(readSessionFile(file)).session
  assert.equal(restored.characterId, 'c-gojo')
  assert.equal(restored.greeting, '（摘下眼罩）哟，新面孔。')
  assert.equal(restored.incognito, true)
  assert.equal(restored.messages.length, 2)

  // 旧版备份与 DeepSeek 的导出没有这些字段：照常导入，对话归内置角色（不写 characterId）
  const legacy: Record<string, unknown> = { ...file }
  delete legacy.character_id
  delete legacy.greeting
  delete legacy.incognito
  const old = toLocalSession(readSessionFile(legacy)).session
  assert.equal('characterId' in old, false)
  assert.equal('greeting' in old, false)
  assert.equal('incognito' in old, false)
  assert.equal(old.messages.length, 2)
  // 类型不对的扩展字段略过，不让整个归档导入失败
  const odd = toLocalSession(
    readSessionFile({ ...legacy, character_id: '../etc', greeting: 7, incognito: 'yes' })
  ).session
  assert.equal('characterId' in odd, false)
  assert.equal('greeting' in odd, false)
  assert.equal('incognito' in odd, false)
})

test('counts are grouped by thousands in both languages', () => {
  assert.equal(formatCount(20000), '20,000')
  assert.equal(formatCount(120), '120')
  assert.equal(formatCount(1234567), '1,234,567')
})

test('dates shown to people read as today, yesterday, or a month and day', () => {
  const now = new Date(2026, 11, 11, 9, 30).getTime()
  assert.equal(formatDay(new Date(2026, 11, 11, 0, 5), true, now), '今天')
  assert.equal(formatDay(new Date(2026, 11, 10, 23, 59), true, now), '昨天')
  assert.equal(formatDay(new Date(2026, 10, 3), true, now), '11 月 3 日')
  assert.equal(formatDay(new Date(2025, 11, 11), true, now), '2025 年 12 月 11 日')
  assert.equal(formatDay(new Date(2026, 11, 11), false, now), 'today')
  assert.equal(formatDay(new Date(2026, 11, 10), false, now), 'yesterday')
  assert.equal(formatDay(new Date(2026, 10, 3), false, now), 'Nov 3')
  assert.equal(formatDay(new Date(2025, 11, 11), false, now), 'Dec 11, 2025')
  assert.equal(formatDay('not a date', true, now), null)
})

test('big greetings break only after punctuation, never inside a word', () => {
  assert.deepEqual(splitClauses('你好，我是鲸喜，一只住在你电脑里的小鲸鱼。我该怎么称呼你？'), [
    '你好，',
    '我是鲸喜，',
    '一只住在你电脑里的小鲸鱼。',
    '我该怎么称呼你？',
  ])
  // 后引号、后括号和连在一起的标点跟着前一句走
  assert.deepEqual(splitClauses('他说：「走吧。」然后笑了……真的？！'), [
    '他说：',
    '「走吧。」',
    '然后笑了……',
    '真的？！',
  ])
  assert.deepEqual(splitClauses('晚上好'), ['晚上好'])
  assert.deepEqual(splitClauses('Good evening, Ning. How was your day?'), [
    'Good evening, Ning. How was your day?',
  ])
  assert.deepEqual(splitClauses(''), [])
})

test('Latin words and numbers filled into Chinese copy get a space on each side', () => {
  assert.equal(
    fillTemplate('正在读{site}…', { site: 'baike.example.com' }, true),
    '正在读 baike.example.com…'
  )
  assert.equal(fillTemplate('正在读{site}…', { site: '萌娘百科' }, true), '正在读萌娘百科…')
  assert.equal(fillTemplate('给{name}发消息', { name: 'Paimon' }, true), '给 Paimon 发消息')
  assert.equal(fillTemplate('早上好{name}。', { name: '，Ning' }, true), '早上好，Ning。')
  assert.equal(
    fillTemplate('今天 {used} / {limit} 次', { used: 3, limit: '20,000' }, true),
    '今天 3 / 20,000 次'
  )
  assert.equal(
    fillTemplate('Reading {site}…', { site: 'baike.example.com' }, false),
    'Reading baike.example.com…'
  )
  assert.equal(fillTemplate('{missing}的日记', {}, true), '{missing}的日记')
})
