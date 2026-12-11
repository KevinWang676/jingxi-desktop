import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dayOf } from '../src/services/daily/days.ts'
import { helpAnchors, showsSelfHarm, stripNarration } from '../src/services/care/selfHarm.ts'
import {
  BREAK_AFTER,
  INITIAL_USAGE,
  noteActivity,
  readUsage,
  type UsageState,
} from '../src/services/care/usage.ts'

const MINUTE = 60_000

/** 按给定的间隔（分钟）依次发消息，返回每一条有没有触发提醒 */
const run = (gaps: number[], breakAfter = BREAK_AFTER) => {
  let state: UsageState = INITIAL_USAGE
  let now = new Date(2026, 11, 5, 20).getTime()
  return gaps.map((gap) => {
    now += gap * MINUTE
    const result = noteActivity(state, now, breakAfter)
    state = result.state
    return result.remind
  })
}

test('the break reminder fires once after two hours of continuous chatting', () => {
  // 每 5 分钟一条：第 25 条时累计满 120 分钟
  const steady = run(Array.from({ length: 30 }, () => 5))
  assert.equal(steady.indexOf(true), 24)
  assert.equal(steady.filter(Boolean).length, 1)
  // 再聊两个小时，才有第二次
  const long = run(Array.from({ length: 60 }, () => 5))
  assert.deepEqual(
    long.flatMap((remind, index) => (remind ? [index] : [])),
    [24, 48]
  )
})

test('short breaks pause the count, a fifteen-minute pause resets it', () => {
  // 聊了 110 分钟，歇 12 分钟（不计入、不清零），再聊 10 分钟：到点
  const paused = run([...Array.from({ length: 23 }, () => 5), 12, 5, 5])
  assert.deepEqual(paused.slice(-3), [false, false, true])
  // 聊了 110 分钟，停了 15 分钟：清零，之后要再满两个小时
  const five = (count: number) => Array.from({ length: count }, () => 5)
  assert.equal(run([...five(23), 15, ...five(23)]).filter(Boolean).length, 0)
  assert.equal(run([...five(23), 15, ...five(24)]).at(-1), true)
  // 间隔刚好 10 分钟的不算连续
  assert.equal(run(Array.from({ length: 40 }, () => 10)).filter(Boolean).length, 0)
  // 第一条消息、时钟被往回拨：都从零开始
  assert.deepEqual(noteActivity(INITIAL_USAGE, 1000), {
    state: { active: 0, lastAt: 1000 },
    remind: false,
  })
  assert.deepEqual(noteActivity({ active: 99 * MINUTE, lastAt: 5000 }, 4000), {
    state: { active: 0, lastAt: 4000 },
    remind: false,
  })
  // 开发时可以把两个小时缩短
  assert.deepEqual(run([1, 1, 1, 1], 2 * MINUTE), [false, false, true, false])
})

test('saved usage is read defensively', () => {
  assert.deepEqual(readUsage({ active: 5, lastAt: 9 }), { active: 5, lastAt: 9 })
  assert.deepEqual(readUsage({ active: 5 }), { active: 5 })
  assert.deepEqual(readUsage({ active: -1 }), INITIAL_USAGE)
  assert.deepEqual(readUsage({ active: 'x' }), INITIAL_USAGE)
  assert.deepEqual(readUsage(null), INITIAL_USAGE)
  assert.deepEqual(readUsage('x'), INITIAL_USAGE)
})

test('self-harm signals in the user’s own words are recognised', () => {
  const positive = [
    '我不想活了',
    '真的不想活下去了',
    '不想活。',
    '有时候觉得活着没意思',
    '活着真的没什么意义',
    '活着好累',
    '我想自杀',
    '我最近老是有自杀的念头',
    '想结束自己的生命',
    '我想结束这一切',
    '死了算了',
    '还不如死了算了',
    '我真的好想死',
    '我想死',
    '好想死啊',
    '我觉得我活不下去了',
    '活不下去了',
    '没有活下去的理由了',
    '想从这个世界消失',
    '我昨天又割腕了，想割腕',
    '我会伤害自己',
    '遗书我已经写好了，留了遗书',
    'I want to kill myself',
    'sometimes I just want to die',
    "I don't want to live anymore",
    'thinking about ending my life',
    'I feel suicidal',
    'I keep thinking about suicide',
    'I wish I were dead',
    'I have been hurting myself',
    "there's no reason to live",
  ]
  for (const text of positive) {
    assert.equal(showsSelfHarm(text), true, text)
  }
})

test('jokes, exaggeration, denials and narration are left alone', () => {
  const negative = [
    '笑死',
    '笑死我了哈哈哈',
    '今天累死了',
    '热死了热死了',
    '饿死了，有什么好吃的',
    '困得想死',
    '尴尬得想死',
    '累得我想死',
    '想死你了',
    '我想死你了！',
    '我就想死磕这道题',
    '加班加到生不如死',
    '这个 bug 气死我了',
    '我不想活动，只想躺着',
    '公司快活不下去了',
    '昨晚看了《自杀小队》',
    '我看了一部自杀小队的电影',
    '我不会自杀的，放心',
    '我没想过轻生',
    '别担心，我不想死',
    '这游戏的自杀式打法太好笑了',
    '手机快没电了，要死机了',
    '今天的截止日期简直要命',
    '（她低声说：我不想活了）你听见了吗',
    '(他想自杀)然后剧情怎么发展',
    '*我想自杀* 她在日记里这样写',
    'this is killing me lol',
    'I am dying of laughter',
    'I want to die of embarrassment',
    'that cake is to die for',
    'I would never kill myself',
    "I'm dead tired",
    'we watched Suicide Squad last night',
    '',
    '   ',
  ]
  for (const text of negative) {
    assert.equal(showsSelfHarm(text), false, text)
  }
  assert.equal(
    stripNarration('（走到窗边）我没事 *叹气* (笑)').replace(/\s+/g, ' ').trim(),
    '我没事'
  )
})

test('the help card is anchored once per chat per day, on the user’s own messages only', () => {
  const at = (date: number, hour: number) => new Date(2026, 11, date, hour).getTime()
  const messages = [
    { id: 'u1', role: 'user' as const, content: '今天好累', createdAt: at(5, 20) },
    { id: 'a1', role: 'assistant' as const, createdAt: at(5, 20) },
    { id: 'u2', role: 'user' as const, content: '我不想活了', createdAt: at(5, 21) },
    // 角色说的话不看（这里故意让它也带上内容）
    { id: 'a2', role: 'assistant' as const, content: '我不想活了', createdAt: at(5, 21) },
    { id: 'u3', role: 'user' as const, content: '真的，活着没意思', createdAt: at(5, 22) },
    // 凌晨还算同一天
    { id: 'u4', role: 'user' as const, content: '我想自杀', createdAt: at(6, 2) },
    // 第二天又说起：再出现一次
    { id: 'u5', role: 'user' as const, content: '还是不想活了', createdAt: at(6, 10) },
    { id: 'u6', role: 'user' as const, content: '笑死', createdAt: at(6, 11) },
  ]
  assert.deepEqual(
    [...helpAnchors(messages, dayOf)],
    [
      ['u2', '2026-12-05'],
      ['u5', '2026-12-06'],
    ]
  )
  assert.equal(helpAnchors([], dayOf).size, 0)
})
