import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createJingxi } from '../src/services/characters/jingxi.ts'
import { createCharacter, JINGXI_ID, type Character } from '../src/services/characters/types.ts'
import {
  anniversariesOf,
  calendarFacts,
  dayCount,
  displayDate,
  displayMonth,
  entryMeta,
  isMilestone,
  lunarLine,
  monthGrid,
  occasionsOf,
  shiftMonth,
  weekdayName,
  zhDate,
  zhNumber,
} from '../src/services/diary/calendar.ts'
import { quoteOf, replyOpening, sentencesOf, teaserOf } from '../src/services/diary/excerpt.ts'
import {
  assembleMaterial,
  chatsOfDay,
  dayWindow,
  firstChatDay,
  interestQuery,
  lastChatDay,
  linesOfDay,
  MAX_LINES,
  memoryForDay,
  shouldWriteOn,
  sourcesOf,
  toWeatherNote,
  toWorldNote,
  weatherOf,
  weatherQuery,
  type ChatMessage,
  type DiaryChat,
  type DiaryMemory,
} from '../src/services/diary/material.ts'
import { MOOD_GLYPHS, moodColorVar } from '../src/services/diary/moods.ts'
import {
  draftProblem,
  echoesOpening,
  extractObject,
  isLastingHook,
  parseDraft,
  repairJson,
} from '../src/services/diary/parse.ts'
import {
  buildDiaryPrompt,
  FIRST_DAY_TITLE,
  retryNote,
  timeOfDay,
  whenNote,
} from '../src/services/diary/prompt.ts'
import { CARD, layoutCard, wrapLine, wrapParagraphs } from '../src/services/diary/share.ts'
import {
  canRewrite,
  entriesOf,
  isTombstone,
  MAX_REWRITES,
  MOOD_LABELS,
  MOODS,
  parseDiaryRecord,
  readDiaryRecord,
  toMood,
  unreadOf,
  type DiaryEntry,
  type DiaryRecord,
} from '../src/services/diary/types.ts'
import {
  firstEntryDue,
  planDiary,
  runDiaryDay,
  writeEntry,
  type WriterDeps,
} from '../src/services/diary/writer.ts'

const at = (year: number, month: number, date: number, hour = 12, minute = 0) =>
  new Date(year, month - 1, date, hour, minute).getTime()

const jingxi = createJingxi('zh-CN', at(2026, 11, 1))
const linwan = createCharacter({
  id: 'linwan',
  name: '林晚',
  mode: 'companion',
  personality: '安静，说话慢，喜欢在句子末尾留一点余地。',
  speech: { style: '短句，偶尔自嘲。', selfReference: '我', userAddress: '', catchphrases: [] },
  relationship: '你们是大学时的同学。',
  diary: true,
})
const gojo = createCharacter({
  id: 'gojo',
  name: '五条悟',
  mode: 'story',
  source: { type: 'canon', title: '咒术回战', medium: '漫画' },
  personality: '自信，爱开玩笑。',
  timeline: '涩谷事变之前',
  userPersona: '高专一年级的新生',
  diary: true,
})

const chat = (extra: Partial<DiaryChat> & Pick<DiaryChat, 'id'>): DiaryChat => ({
  characterId: JINGXI_ID,
  createdAt: at(2026, 12, 5, 20),
  updatedAt: at(2026, 12, 5, 21),
  ...extra,
})

const memory = (extra: Partial<DiaryMemory> & Pick<DiaryMemory, 'id' | 'text'>): DiaryMemory => ({
  createdAt: at(2026, 12, 1),
  updatedAt: at(2026, 12, 1),
  ...extra,
})

const BODY =
  '夜里的浅海很安静，屏幕的光像一小片月亮落在礁石上。你今天说周一要去面试，还说紧张得手心出汗，我把这句话记了很久。' +
  '我翻了翻自己攒的那些冷知识，想找一条能让人不那么紧张的，结果只找到一条：鲸鱼睡觉的时候只让半边脑子休息。' +
  '不知道你今晚睡得好不好。我把礁石缝里的小贝壳又数了一遍，还是十七枚，明天打算给它们排个队。' +
  '周一那天我会一直浮在水面附近，想第一个听你说结果。'

const entry = (extra: Partial<DiaryEntry> & Pick<DiaryEntry, 'date'>): DiaryEntry => ({
  id: `e-${extra.characterId ?? JINGXI_ID}-${extra.date}`,
  characterId: JINGXI_ID,
  body: BODY,
  mood: 'calm',
  hooks: [],
  threads: ['在数礁石缝里的贝壳', '想学会辨认雨声'],
  sources: { memoryIds: [], sessionIds: [], urls: [] },
  rewrites: 0,
  createdAt: at(2026, 12, 6, 4),
  updatedAt: at(2026, 12, 6, 4),
  ...extra,
})

// ---------- 类型与校验 ----------

test('moods: a fixed set, each with a label, a glyph and a colour variable', () => {
  assert.deepEqual(
    MOODS.map((mood) => MOOD_LABELS[mood].zh),
    ['晴朗', '平静', '想念', '雀跃', '低落', '困倦', '好奇', '安心']
  )
  for (const mood of MOODS) {
    assert.match(MOOD_GLYPHS[mood], /^M[\d.\sA-Za-z-]+$/)
    assert.equal(moodColorVar(mood), `--diary-mood-${mood}`)
    assert.equal(toMood(MOOD_LABELS[mood].zh), mood)
    assert.equal(toMood(MOOD_LABELS[mood].en), mood)
    assert.equal(toMood(mood), mood)
  }
  assert.equal(toMood(' 想念 '), 'missing')
  assert.equal(toMood('开心'), 'sunny')
  assert.equal(toMood('疲惫'), 'sleepy')
  assert.equal(toMood('五味杂陈'), 'calm')
  assert.equal(toMood(undefined), 'calm')
  assert.equal(toMood(3), 'calm')
})

test('stored entries are validated field by field; tombstones keep no text', () => {
  const stored = readDiaryRecord({
    ...entry({ date: '2026-12-05' }),
    title: '遇见你的第一天',
    weather: '晴',
    mood: '雀跃',
    hooks: ['面试怎么样？', 3, '   '],
    threads: ['一', '二', '三', '四'],
    kept: true,
    rewrites: 9,
    readAt: 5,
    extra: 'ignored',
  }) as DiaryEntry
  assert.equal(stored.mood, 'joyful')
  assert.deepEqual(stored.hooks, ['面试怎么样？'])
  assert.equal(stored.threads.length, 3)
  assert.equal(stored.rewrites, MAX_REWRITES)
  assert.equal(stored.kept, true)
  assert.equal(stored.readAt, 5)
  assert.equal('extra' in stored, false)
  assert.equal(canRewrite(stored), false)
  assert.equal(canRewrite(entry({ date: '2026-12-05', rewrites: 1 })), true)

  const tomb = readDiaryRecord({
    characterId: 'jingxi',
    date: '2026-12-04',
    deleted: true,
    deletedAt: 9,
    body: '不该留下的正文',
  })
  assert.ok(tomb && isTombstone(tomb))
  assert.equal('body' in tomb, false)

  // 角色 ID 是目录名、日期是文件名：不合法的一律不读
  assert.equal(readDiaryRecord({ ...entry({ date: '2026-12-05' }), characterId: '../x' }), null)
  assert.equal(readDiaryRecord({ ...entry({ date: '2026-12-05' }), date: '2026-02-30' }), null)
  assert.equal(readDiaryRecord({ ...entry({ date: '2026-12-05' }), body: '  ' }), null)
  assert.equal(readDiaryRecord(null), null)
  assert.equal(parseDiaryRecord('{not json'), null)
})

test('entries are listed newest first; unread ones are those never opened', () => {
  const records: DiaryRecord[] = [
    entry({ date: '2026-12-03', readAt: 1 }),
    entry({ date: '2026-12-05' }),
    { characterId: JINGXI_ID, date: '2026-12-04', deleted: true, deletedAt: 1 },
    entry({ date: '2026-12-05', characterId: 'linwan' }),
  ]
  assert.deepEqual(
    entriesOf(records, JINGXI_ID).map((item) => item.date),
    ['2026-12-05', '2026-12-03']
  )
  assert.deepEqual(
    unreadOf(records).map((item) => `${item.characterId}:${item.date}`),
    ['jingxi:2026-12-05', 'linwan:2026-12-05']
  )
})

// ---------- 日子 ----------

test('dates in Chinese numerals', () => {
  assert.equal(zhDate('2026-12-05'), '二〇二六年十二月五日')
  assert.equal(zhDate('2030-01-10'), '二〇三〇年一月十日')
  assert.equal(zhDate('2027-10-20'), '二〇二七年十月二十日')
  assert.equal(zhDate('2026-03-31'), '二〇二六年三月三十一日')
  assert.equal(zhDate('2026-11-15'), '二〇二六年十一月十五日')
  assert.equal(zhDate('not-a-day'), 'not-a-day')
  assert.equal(zhNumber(21), '二十一')
  assert.equal(displayDate('2026-12-05', false), 'December 5, 2026')
  assert.equal(displayMonth(2026, 12), '二〇二六年十二月')
  assert.equal(displayMonth(2026, 12, false), 'December 2026')
  assert.equal(weekdayName('2026-12-05'), '星期六')
  assert.equal(weekdayName('2026-12-06', false), 'Sunday')
  assert.equal(lunarLine('2026-12-05'), '丙午马年 十月廿七')
  assert.equal(lunarLine('2050-01-01'), '')
  // 冬至既是节气也是节日，只写一次；国庆碰上别的节日时都列出来
  assert.deepEqual(occasionsOf('2026-12-22'), ['冬至'])
  assert.deepEqual(occasionsOf('2026-04-05'), ['清明节'])
  assert.deepEqual(occasionsOf('2026-12-07'), ['大雪'])
  assert.deepEqual(occasionsOf('2026-12-05'), [])
})

test('the line under the date: weekday and weather, then the real calendar; none of it in a story', () => {
  // 2026 年 12 月 22 日是冬至
  assert.deepEqual(entryMeta({ date: '2026-12-22', weather: '小雨' }, { zh: true, story: false }), {
    meta: ['星期二', '小雨'],
    lunar: `${lunarLine('2026-12-22', true)} · 冬至`,
  })
  assert.match(lunarLine('2026-12-22', true), /丙午马年/)
  // 甄嬛的日记：没有现实的节气、节日和农历，天气是它那里的天气
  assert.deepEqual(entryMeta({ date: '2026-12-22', weather: '大雪' }, { zh: true, story: true }), {
    meta: ['星期二', '大雪'],
    lunar: '',
  })
})

test('anniversaries come from dated memories: the day itself, yearly days, soon and just past', () => {
  const items = [
    {
      id: 'm1',
      text: '用户 2026 年 12 月 7 日有一场产品经理的面试',
      date: '2026-12-07',
      kind: 'plan',
    },
    { id: 'm2', text: '用户的生日是 12 月 5 日' },
    { id: 'm3', text: '用户和女朋友的纪念日', date: '2024-12-05' },
    { id: 'm4', text: '用户 2026 年 12 月 3 日交了论文初稿', date: '2026-12-03' },
    { id: 'm5', text: '用户 2026 年 12 月 20 日参加考研初试', date: '2026-12-20', kind: 'plan' },
    { id: 'm6', text: '用户喜欢 12 月 5 日发售的那款游戏' },
    { id: 'm7', text: "The user's birthday is December 5" },
  ]
  const found = anniversariesOf(items, '2026-12-05')
  assert.deepEqual(
    found.map((item) => [item.itemId, item.when, item.days]),
    [
      ['m2', 'yearly', undefined],
      ['m3', 'yearly', undefined],
      ['m7', 'yearly', undefined],
      ['m1', 'soon', 2],
      ['m4', 'past', 2],
    ]
  )
  // 面试当天
  assert.deepEqual(
    anniversariesOf(items, '2026-12-07').map((item) => [item.itemId, item.when]),
    [['m1', 'today']]
  )
  // 一周之外的计划、三天之前的事都不提
  assert.deepEqual(anniversariesOf(items, '2026-12-11'), [])
  assert.deepEqual(anniversariesOf(items, 'bad'), [])
})

test('day counts and round-number milestones', () => {
  assert.equal(dayCount('2026-12-05', '2026-12-05'), 1)
  assert.equal(dayCount('2026-08-28', '2026-12-05'), 100)
  assert.equal(dayCount('2026-12-06', '2026-12-05'), undefined)
  assert.equal(dayCount(undefined, '2026-12-05'), undefined)
  for (const count of [1, 7, 30, 100, 365, 1000, 1095, 1460]) {
    assert.equal(isMilestone(count), true, String(count))
  }
  for (const count of [2, 8, 99, 366, 1001, undefined]) {
    assert.equal(isMilestone(count), false, String(count))
  }
  const facts = calendarFacts('2026-12-05', { firstDay: '2026-08-28' })
  assert.equal(facts.dateLine, '2026 年 12 月 5 日，星期六')
  assert.equal(facts.lunar, '农历十月廿七')
  assert.equal(facts.milestone, 100)
  assert.equal(facts.firstDay, false)
  const first = calendarFacts('2026-12-05', { firstDay: '2026-12-05' })
  assert.equal(first.firstDay, true)
  assert.equal(first.milestone, undefined)
  // 明天是节气：可以期待一下
  assert.deepEqual(calendarFacts('2026-12-06').tomorrow, ['大雪'])
  assert.match(calendarFacts('2026-12-05', { zh: false }).dateLine, /^Saturday, December 5, 2026$/)
})

test('the month grid starts on Monday and pads to whole weeks', () => {
  // 2026 年 12 月 1 日是星期二
  const december = monthGrid('2026-12')
  assert.equal(december.length, 35)
  assert.deepEqual(december.slice(0, 3), [null, '2026-12-01', '2026-12-02'])
  assert.equal(december.at(-4), '2026-12-31')
  assert.deepEqual(december.slice(-3), [null, null, null])
  // 2027 年 2 月 1 日是星期一，28 天：正好四行
  assert.deepEqual(
    [monthGrid('2027-02').length, monthGrid('2027-02')[0], monthGrid('2027-02').at(-1)],
    [28, '2027-02-01', '2027-02-28']
  )
  assert.equal(monthGrid('2028-02').filter(Boolean).length, 29)
  assert.equal(shiftMonth('2026-12', 1), '2027-01')
  assert.equal(shiftMonth('2027-01', -1), '2026-12')
  assert.equal(shiftMonth('2026-06', -18), '2024-12')
})

// ---------- 材料 ----------

test('a day runs from 04:00 to 04:00, and only this character’s own chats count', () => {
  assert.deepEqual(dayWindow('2026-12-05'), {
    start: at(2026, 12, 5, 4),
    end: at(2026, 12, 6, 4),
  })
  const chats = [
    chat({ id: 'evening' }),
    // 凌晨 1 点的聊天算前一天
    chat({
      id: 'after-midnight',
      createdAt: at(2026, 12, 6, 1),
      updatedAt: at(2026, 12, 6, 1, 30),
    }),
    // 4 点之后就是第二天
    chat({ id: 'next-day', createdAt: at(2026, 12, 6, 4, 1), updatedAt: at(2026, 12, 6, 4, 2) }),
    // 前一天凌晨 3 点结束的不算今天
    chat({ id: 'before', createdAt: at(2026, 12, 5, 2), updatedAt: at(2026, 12, 5, 3, 59) }),
    // 跨了好几天的长对话，只要今天说过话就算
    chat({ id: 'long', createdAt: at(2026, 12, 1), updatedAt: at(2026, 12, 5, 9) }),
    chat({ id: 'secret', incognito: true }),
    chat({ id: 'other', characterId: 'linwan' }),
  ]
  assert.deepEqual(
    chatsOfDay(chats, JINGXI_ID, '2026-12-05').map((item) => item.id),
    ['long', 'evening', 'after-midnight']
  )
  assert.deepEqual(
    chatsOfDay(chats, 'linwan', '2026-12-05').map((item) => item.id),
    ['other']
  )
  assert.deepEqual(
    chatsOfDay(chats, JINGXI_ID, '2026-12-06').map((item) => item.id),
    ['next-day']
  )
  assert.equal(firstChatDay(chats, JINGXI_ID), '2026-12-01')
  assert.equal(firstChatDay(chats, 'linwan'), '2026-12-05')
  assert.equal(firstChatDay(chats, 'gojo'), undefined)
  // 无痕聊天不算见过面
  assert.equal(firstChatDay([chat({ id: 'secret', incognito: true })], JINGXI_ID), undefined)
  assert.equal(lastChatDay(chats, JINGXI_ID, '2026-12-05'), '2026-12-05')
  assert.equal(lastChatDay(chats, JINGXI_ID, '2026-12-04'), '2026-12-04')
  assert.equal(lastChatDay(chats, JINGXI_ID, '2026-11-30'), undefined)
})

test('the diary thins to weekly after a week without a chat, and never starts before the first chat', () => {
  assert.equal(shouldWriteOn('2026-12-05', undefined), false)
  assert.equal(shouldWriteOn('2026-12-05', '2026-12-05'), true)
  assert.equal(shouldWriteOn('2026-12-11', '2026-12-05'), true)
  assert.equal(shouldWriteOn('2026-12-12', '2026-12-05'), true)
  assert.equal(shouldWriteOn('2026-12-13', '2026-12-05'), false)
  assert.equal(shouldWriteOn('2026-12-18', '2026-12-05'), false)
  assert.equal(shouldWriteOn('2026-12-19', '2026-12-05'), true)
})

test('verbatim lines: only the user’s own lines from that day, with the reply that followed', () => {
  const messages: ChatMessage[] = [
    { role: 'user', text: '昨天的话', createdAt: at(2026, 12, 4, 22) },
    { role: 'assistant', text: '昨天的回答', createdAt: at(2026, 12, 4, 22, 1) },
    { role: 'user', text: '周一要去面试  产品经理，\n有点紧张', createdAt: at(2026, 12, 5, 20) },
    { role: 'assistant', text: '紧张成什么样了？', createdAt: at(2026, 12, 5, 20, 1) },
    { role: 'user', text: '   ', createdAt: at(2026, 12, 5, 20, 2) },
    { role: 'user', text: '凌晨还没睡', createdAt: at(2026, 12, 6, 1) },
    { role: 'user', text: '第二天了', createdAt: at(2026, 12, 6, 9) },
  ]
  assert.deepEqual(linesOfDay(messages, '2026-12-05'), [
    {
      user: '周一要去面试 产品经理， 有点紧张',
      reply: '紧张成什么样了？',
      at: at(2026, 12, 5, 20),
    },
    { user: '凌晨还没睡', reply: '', at: at(2026, 12, 6, 1) },
  ])
  // 聊得很多时：留开头两句、结尾两句，中间挑最长的
  const many: ChatMessage[] = Array.from({ length: 30 }, (_, index) => ({
    role: 'user' as const,
    text: index === 15 ? `第 ${index} 句，这一句特别长${'啊'.repeat(40)}` : `第 ${index} 句`,
    createdAt: at(2026, 12, 5, 10, index),
  }))
  const picked = linesOfDay(many, '2026-12-05')
  assert.equal(picked.length, MAX_LINES)
  assert.deepEqual(
    [picked[0].user, picked[1].user, picked.at(-2)?.user, picked.at(-1)?.user],
    ['第 0 句', '第 1 句', '第 28 句', '第 29 句']
  )
  assert.ok(picked.some((line) => line.user.startsWith('第 15 句')))
  assert.ok(picked.every((line, index) => index === 0 || line.at > picked[index - 1].at))
  assert.ok(picked.every((line) => line.user.length <= 121))
})

test('memory for a day: nothing learned after it, nothing sensitive', () => {
  const items = [
    memory({ id: 'old', text: '用户住在上海' }),
    memory({ id: 'later', text: '用户换了工作', createdAt: at(2026, 12, 8) }),
    memory({ id: 'health', text: '用户在吃抗焦虑的药', sensitive: true }),
    memory({ id: 'night', text: '用户凌晨说想养猫', createdAt: at(2026, 12, 6, 2) }),
  ]
  assert.deepEqual(
    memoryForDay(items, '2026-12-05')
      .map((item) => item.id)
      .sort(),
    ['night', 'old']
  )
})

test('world queries: weather for the city, one interest picked from memory', () => {
  assert.equal(weatherQuery('上海', '2026-12-05', true), '上海 12月5日 天气')
  assert.equal(weatherQuery('Tokyo', '2026-12-05', false), 'Tokyo weather 2026-12-05')
  const items = [
    { text: '用户喜欢看 F1，支持法拉利', kind: 'preference' },
    { text: '用户住在上海', kind: 'basic' },
    { text: '用户最近迷上了攀岩', kind: 'preference' },
    { text: '用户不吃香菜', kind: 'preference' },
  ]
  const queries = new Set(
    ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08'].map((day) =>
      interestQuery(items, day, true)
    )
  )
  // 每天换着挑，只从喜好里挑，挑不出关键词的（不吃香菜）不用
  assert.deepEqual([...queries].sort(), ['F1 最新消息', '攀岩 最新消息'])
  assert.equal(
    interestQuery([{ text: '用户住在上海', kind: 'basic' }], '2026-12-05', true),
    undefined
  )
  assert.equal(
    interestQuery(
      [{ text: 'The user loves watching Formula 1', kind: 'preference' }],
      '2026-12-05',
      false
    ),
    'Formula 1 latest news'
  )
  const note = toWorldNote('weather', '上海 12月5日 天气', [
    {
      title: '上海天气',
      snippet: '短',
      url: 'https://a.example/1',
      content: '12 月 5 日 多云 8–13℃',
    },
    { title: '二', snippet: '摘要'.repeat(200), url: 'https://a.example/2' },
    { title: '三', snippet: '3', url: 'https://a.example/3' },
    { title: '四', snippet: '4', url: 'https://a.example/4' },
  ])
  assert.equal(note.results.length, 3)
  assert.equal(note.results[0].snippet, '12 月 5 日 多云 8–13℃')
  assert.ok(note.results[1].snippet.length <= 161)
})

test('weather: only a phrase stated for that very day, never a monthly average or another year', () => {
  // 实测搜「杭州 12月6日 天气」回来的样子：目录页、月平均、往年的历史天气，没有一条写着当天的天气
  const real = [
    {
      title: '杭州12月份天气_杭州12月气温,最低温度,最高温度 - 天气网',
      snippet: '2025年10月13日 - 一月二月三月……十二月杭州四季气温',
      url: 'https://a.example/1',
    },
    {
      title: '杭州天气预报_2026年12月06日杭州市天气_杭州最高气温',
      snippet: '杭州天气预报提供杭州2026年12月06日天气、杭州今日天气、明天天气，今日最高气温',
      url: 'https://a.example/2',
    },
    {
      title: '西湖12月06日天气_西湖2018年12月06日历史天气查询',
      snippet: '杭州12月06日天气 小雨',
      url: 'https://a.example/3',
    },
    {
      title: '杭州12月天气_杭州12月06日天气',
      snippet: '杭州12月06日的平均气温、最低温度、最高温度、平均降雨量、平均降雨天数',
      url: 'https://a.example/4',
    },
  ]
  assert.equal(weatherOf(real, '2026-12-06', true), undefined)
  assert.equal(toWeatherNote('杭州 12月6日 天气', real, '2026-12-06', true), null)
  assert.deepEqual(
    weatherOf(
      [{ title: '杭州天气', snippet: '杭州12月7日 阴转小雨 3℃~8℃ 北风3级，体感湿冷', url: 'u' }],
      '2026-12-07',
      true
    ),
    { text: '阴转小雨', url: 'u' }
  )
  assert.equal(
    weatherOf(
      [{ title: '', snippet: '2026年12月07日 星期一 多云 3/8℃', url: 'u' }],
      '2026-12-07',
      true
    )?.text,
    '多云'
  )
  // 网址里写着往年日期的（实测：…/weather/2025-12-07/…）也不算
  assert.equal(
    weatherOf(
      [
        {
          title: '杭州天气',
          snippet: '12月7日 晴',
          url: 'https://zx.example/weather/2025-12-07/1.html',
        },
      ],
      '2026-12-07',
      true
    ),
    undefined
  )
  // 节气的名字不是天气；别的日子的天气不算
  assert.equal(
    weatherOf([{ title: '', snippet: '12月7日 大雪节气', url: 'u' }], '2026-12-07', true),
    undefined
  )
  assert.equal(
    weatherOf([{ title: '', snippet: '12月8日 晴', url: 'u' }], '2026-12-07', true),
    undefined
  )
  assert.equal(
    weatherOf(
      [{ title: '', snippet: 'Mon, Dec 7: partly cloudy then light rain, 8°C', url: 'u' }],
      '2026-12-07',
      false
    )?.text,
    'partly cloudy then light rain'
  )
  const note = toWeatherNote(
    '杭州 12月7日 天气',
    [{ title: '', snippet: '12月7日 小雨', url: 'https://w.example/hz' }],
    '2026-12-07',
    true
  )
  assert.deepEqual(note, {
    kind: 'weather',
    query: '杭州 12月7日 天气',
    results: [{ title: '', snippet: '小雨', url: 'https://w.example/hz' }],
  })
})

const material = (extra: Partial<Parameters<typeof assembleMaterial>[0]> = {}) =>
  assembleMaterial({
    day: '2026-12-05',
    zh: true,
    diarist: jingxi,
    userName: '阿澄',
    firstDay: '2026-11-20',
    chats: [
      {
        sessionId: 's1',
        summary: '用户说周一有一场面试，很紧张。',
        lines: [
          { user: '周一要去面试，有点紧张', reply: '紧张成什么样了？', at: at(2026, 12, 5, 20) },
        ],
      },
      { sessionId: 'empty', summary: ' ', lines: [] },
    ],
    memory: {
      shared: [
        memory({ id: 'm1', text: '用户住在上海' }),
        memory({
          id: 'm2',
          text: '用户 2026 年 12 月 7 日有一场面试',
          date: '2026-12-07',
          kind: 'plan',
        }),
        memory({ id: 'm3', text: '用户的体检结果', sensitive: true }),
      ],
      own: [memory({ id: 'm4', text: '用户管鲸喜叫小鲸', status: 'unsure' })],
    },
    world: [
      toWeatherNote(
        '上海 12月5日 天气',
        [{ title: '上海天气', snippet: '上海 12月5日 多云 8–13℃', url: 'https://w.example/sh' }],
        '2026-12-05',
        true
      ),
      toWorldNote('interest', '攀岩 最新消息', []),
    ].filter((note) => note !== null),
    entries: [
      entry({ date: '2026-11-28', body: '第一篇' }),
      entry({ date: '2026-11-29', body: '第二篇' }),
      entry({ date: '2026-11-30', body: '第三篇' }),
      entry({ date: '2026-12-01', body: '第四篇' }),
      entry({ date: '2026-12-02', body: '第五篇' }),
      entry({ date: '2026-12-04', body: '第六篇', title: '雨', threads: ['在学辨认雨声'] }),
      entry({ date: '2026-12-06', body: '之后写的' }),
      entry({ date: '2026-12-04', characterId: 'linwan', body: '别人的日记' }),
    ],
    ...extra,
  })

test('material assembly: own chats, visible memory, last five entries, carried threads', () => {
  const result = material()
  assert.deepEqual(
    result.chats.map((item) => item.sessionId),
    ['s1']
  )
  assert.deepEqual(
    result.memory.shared.map((item) => item.id),
    ['m1', 'm2']
  )
  assert.deepEqual(
    result.recent.map((item) => item.body),
    ['第二篇', '第三篇', '第四篇', '第五篇', '第六篇']
  )
  assert.deepEqual(result.threads, ['在学辨认雨声'])
  assert.equal(result.world.length, 1)
  assert.equal(result.calendar?.anniversaries[0].itemId, 'm2')
  assert.equal(result.firstDay, false)
  assert.deepEqual(sourcesOf(result), {
    memoryIds: ['m1', 'm2', 'm4'],
    sessionIds: ['s1'],
    urls: ['https://w.example/sh'],
  })
  // 故事里的角色：不带现实的日历、天气、「关于你」和称呼
  const story = material({ diarist: gojo })
  assert.equal(story.calendar, undefined)
  assert.deepEqual(story.memory.shared, [])
  assert.deepEqual(story.world, [])
  assert.equal(story.userName, '')
  assert.deepEqual(story.recent, [])
})

test('the prompt carries the voice, the rules and only this day’s material', () => {
  const prompt = buildDiaryPrompt(material())
  assert.match(prompt.system, /^你就是「鲸喜」/)
  assert.match(prompt.system, /好奇心重/)
  assert.match(prompt.system, /# 你和 TA/)
  assert.match(prompt.system, /150 到 400 个汉字/)
  assert.match(prompt.system, /不知道你面试顺不顺利/)
  assert.match(prompt.system, /想念，但不索取/)
  assert.match(prompt.system, /不夹英文单词/)
  assert.match(prompt.system, /住在电脑里的小鲸鱼/)
  assert.match(prompt.system, /一概不理/)
  assert.match(prompt.system, /晴朗、平静、想念、雀跃、低落、困倦、好奇、安心/)
  // 示例对话是教聊天语气的，不进日记的提示词
  assert.doesNotMatch(prompt.system, /示例对话/)
  assert.match(prompt.user, /今天是 2026 年 12 月 5 日，星期六，农历十月廿七。/)
  assert.match(prompt.user, /<今天的聊天>\n（晚上的一段）\n这段聊了什么：用户说周一有一场面试/)
  assert.match(prompt.user, /TA：周一要去面试，有点紧张\n鲸喜：紧张成什么样了？/)
  assert.match(prompt.user, /TA 的生活：\n- 用户住在上海/)
  assert.match(prompt.user, /只属于你们两个的：\n- 用户管鲸喜叫小鲸（可能已过时）/)
  // 日子写在那一条记忆后面，不再单列一块（同一句话出现两遍，模型就把它复述进日记）
  assert.match(prompt.user, /- 用户 2026 年 12 月 7 日有一场面试（就是后天，星期一）/)
  assert.doesNotMatch(prompt.user, /和日子有关的事/)
  assert.equal(prompt.user.match(/12 月 7 日有一场面试/g)?.length, 1)
  // 天气只有一个短语：不带城市名、气温和查询词
  assert.match(prompt.user, /<今天的世界>\n天气：多云（只当背景，不拿它开头）\n<\/今天的世界>/)
  assert.doesNotMatch(prompt.user, /8–13℃|查「上海/)
  assert.match(prompt.user, /12 月 4 日《雨》\n第六篇/)
  assert.match(prompt.user, /<最近几篇日记>\n（这些你已经写过了/)
  // 用户是打字聊天的；不复述记忆；想问的放进话头
  assert.match(prompt.system, /听不到 TA 的声音/)
  assert.match(prompt.system, /也不是 TA 的简介/)
  assert.match(prompt.system, /想问 TA 的、想对 TA 说的，放进下面的 hooks/)
  assert.match(prompt.user, /（这些你心里有数，日记里不用复述/)
  assert.match(prompt.user, /<你自己的事>\n- 在学辨认雨声/)
  // 敏感的记忆、之后写的日记、别的角色的日记都不在里面
  assert.doesNotMatch(prompt.user, /体检|之后写的|别人的日记/)

  const quiet = buildDiaryPrompt(material({ chats: [], world: [], entries: [] }))
  assert.match(quiet.user, /今天你和 TA 没有聊天。/)
  assert.match(quiet.user, /还没有。这是你的第一篇日记/)
  assert.doesNotMatch(quiet.system, /今天的世界/)
})

test('first day, milestones, story mode and English each change the prompt', () => {
  const first = buildDiaryPrompt(material({ firstDay: '2026-12-05', entries: [] }))
  assert.match(first.user, /今天是你认识 TA 的第一天。TA 一开口告诉你的那几件事/)
  assert.match(first.system, /标题就用「遇见你的第一天」/)
  assert.match(first.system, /今天是你们认识的第一天，也是这样/)
  assert.doesNotMatch(buildDiaryPrompt(material()).system, /今天是你们认识的第一天/)
  assert.equal(FIRST_DAY_TITLE.zh, '遇见你的第一天')
  // 别的角色的第一天不用这个固定的标题
  const other = buildDiaryPrompt(material({ diarist: linwan, firstDay: '2026-12-05' }))
  assert.match(other.user, /今天是你认识 TA 的第一天。/)
  assert.doesNotMatch(other.system, /遇见你的第一天/)
  assert.doesNotMatch(other.system, /小鲸鱼/)
  assert.match(other.system, /你们是大学时的同学/)
  // 别的角色不住在电脑里：不说「打字」，只说没告诉过你的就不知道
  assert.doesNotMatch(other.system, /打字/)
  assert.match(other.system, /TA 没说过的你就不知道/)

  const hundred = buildDiaryPrompt(material({ firstDay: '2026-08-28' }))
  assert.match(hundred.user, /今天是你认识 TA 的第 100 天。/)

  const story = buildDiaryPrompt(material({ diarist: gojo, firstDay: '2026-12-01' }))
  assert.match(story.system, /你们的故事发生在《咒术回战》的世界里，此刻是：涩谷事变之前。/)
  assert.match(story.system, /TA 在这个世界里是：高专一年级的新生。/)
  assert.match(story.system, /日记从这个世界里面写/)
  assert.match(story.user, /^又过去了一天。/)
  assert.doesNotMatch(story.user, /2026|星期|农历|上海|天气/)

  const en = buildDiaryPrompt(
    material({ zh: false, diarist: createJingxi('en-US'), firstDay: '2026-12-05', entries: [] })
  )
  assert.match(en.system, /^You are "Jingxi"/)
  assert.match(en.system, /Miss them without asking for anything/)
  assert.match(en.system, /Use "The day I met you" as the title/)
  assert.match(en.user, /Today is Saturday, December 5, 2026/)
  assert.match(en.user, /<Today's chats>/)
  assert.equal(timeOfDay(at(2026, 12, 6, 1), true), '深夜')
  assert.equal(timeOfDay(at(2026, 12, 5, 15), true), '下午')
  assert.equal(timeOfDay(at(2026, 12, 5, 9), false), 'morning')
})

test('how far a dated memory is, written after it; a solar term is named as one', () => {
  const day = '2026-12-08'
  assert.equal(whenNote({ itemId: 'a', text: '', when: 'today' }, day, true), '就是今天')
  assert.equal(whenNote({ itemId: 'a', text: '', when: 'yearly' }, day, true), '每年的今天')
  assert.equal(whenNote({ itemId: 'a', text: '', when: 'soon', days: 1 }, day, true), '就是明天')
  assert.equal(
    whenNote({ itemId: 'a', text: '', when: 'soon', days: 2 }, day, true),
    '就是后天，星期四'
  )
  assert.equal(
    whenNote({ itemId: 'a', text: '', when: 'soon', days: 4 }, day, true),
    '还有 4 天，12 月 12 日星期六'
  )
  assert.equal(whenNote({ itemId: 'a', text: '', when: 'past', days: 1 }, day, true), '就是昨天')
  assert.equal(whenNote({ itemId: 'a', text: '', when: 'past', days: 3 }, day, true), '3 天前')
  assert.equal(
    whenNote({ itemId: 'a', text: '', when: 'soon', days: 2 }, day, false),
    'in 2 days, on Thursday'
  )
  // 12 月 7 日是大雪：写明是节气，免得模型以为要下雪
  const eve = buildDiaryPrompt(material({ day: '2026-12-06', entries: [] }))
  assert.match(eve.user, /明天是大雪节气。/)
  const term = buildDiaryPrompt(material({ day: '2026-12-07', entries: [], world: [] }))
  assert.match(term.user, /今天是大雪节气。/)
  assert.match(term.system, /节气的名字不是天气/)
})

// ---------- 读模型的输出 ----------

const json = (value: Record<string, unknown>) => JSON.stringify(value)

test('output parsing: fences, stray text, raw newlines and trailing commas are repaired', () => {
  const good = {
    title: '《面试前夜》',
    body: BODY,
    mood: '想念',
    weather: '多云',
    hooks: ['面试怎么样？'],
    threads: ['数贝壳', '学雨声'],
  }
  const parsed = parseDraft(
    `好的，下面是日记：\n\`\`\`json\n${json(good)}\n\`\`\`\n希望你喜欢。`,
    true
  )
  assert.equal(parsed.problem, undefined)
  assert.deepEqual(parsed.draft, {
    title: '面试前夜',
    body: BODY,
    mood: 'missing',
    weather: '多云',
    hooks: ['面试怎么样？'],
    threads: ['数贝壳', '学雨声'],
  })
  // 字符串里直接换行、结尾多一个逗号：修一修再读
  const half = Math.floor(BODY.length / 2)
  const broken = `{"title": "", "body": "${BODY.slice(0, half)}\n\n${BODY.slice(half)}", "mood": "平静", "hooks": ["一",], "threads": ["甲", "乙",],}`
  assert.throws(() => JSON.parse(broken))
  const repaired = parseDraft(broken, true)
  assert.equal(repaired.draft?.body, `${BODY.slice(0, half)}\n${BODY.slice(half)}`)
  assert.equal(repaired.draft?.title, undefined)
  assert.deepEqual(repaired.draft?.hooks, ['一'])
  assert.equal(repairJson('{"a":"x\ty","b":[1,2,]}'), '{"a":"x\\ty","b":[1,2]}')
  assert.deepEqual(extractObject('<think>想一想 {"x":1}</think>{"body":"好"}'), { body: '好' })
  assert.equal(extractObject('没有 JSON'), undefined)
  assert.equal(extractObject('[1,2]'), undefined)
})

test('an opening that echoes a recent entry is caught; a shared word or two is not', () => {
  // 实测：12 月 8 日「屏幕亮着，浅海里静悄悄的。」，12 月 9 日又是「浅海里静悄悄的，屏幕的光……」
  const yesterday =
    '屏幕亮着，浅海里静悄悄的。我盯着那个日期看了很久：周四。后天了。\n今天下午你那边应该很忙碌吧？'
  assert.equal(
    echoesOpening('浅海里静悄悄的，屏幕的光在文件堆里晃了晃。明天就是周四了。', [yesterday]),
    true
  )
  assert.equal(
    echoesOpening('今晚的浅海特别安静，屏幕暗下去之后，我还在回味你提到的那个词。', [yesterday]),
    false
  )
  // 只比开头：正文中间用过的句子不算
  assert.equal(echoesOpening('雨下了一整夜。浅海里静悄悄的，屏幕亮着。', [yesterday]), false)
  assert.equal(echoesOpening('浅海里静悄悄的。', []), false)
})

test('output validation: unusable drafts are rejected with a reason', () => {
  const draft = (extra: Record<string, unknown>) =>
    parseDraft(json({ body: BODY, mood: '平静', hooks: [], threads: [], ...extra }), true)
  assert.equal(draft({}).problem, undefined)
  assert.equal(parseDraft('我今天不想写。', true).problem, 'unreadable')
  assert.equal(draft({ body: '' }).problem, 'empty')
  assert.equal(draft({ body: '今天很好。' }).problem, 'short')
  assert.equal(draft({ body: BODY.repeat(5) }).problem, 'long')
  assert.equal(draft({ body: `- 第一件事\n- 第二件事\n${BODY}` }).problem, 'list')
  assert.equal(draft({ body: `**今天**${BODY}` }).problem, 'list')
  assert.equal(draft({ body: `${BODY}根据我的记忆记录，你住在上海。` }).problem, 'meta')
  assert.equal(draft({ body: `${BODY}<今天的聊天>` }).problem, 'meta')
  assert.equal(draft({ body: `${BODY}作为一个 AI 助手，我没有情绪。` }).problem, 'meta')
  assert.equal(draft({ body: `${BODY}你今天没来，我很难过。` }).problem, 'guilt')
  assert.equal(draft({ body: `${BODY}我等了你一整天。` }).problem, 'guilt')
  assert.equal(draft({ hooks: ['你好几天没来，我好孤单'] }).problem, 'guilt')
  assert.equal(draft({ body: `${BODY}今天的 vibe 真的很 chill。` }).problem, 'english')
  assert.equal(draft({ body: `${BODY} It was such a nice day today.` }).problem, 'english')
  assert.equal(draft({ body: `${BODY}希望你拿到 offer。` }).problem, 'english')
  // 想念但不索取：叫用户回来报告、说自己在等，都不行
  assert.equal(draft({ body: `${BODY}不管结果如何，记得回来告诉我。` }).problem, 'ask')
  assert.equal(draft({ body: `${BODY}我会在这里等你。` }).problem, 'ask')
  assert.equal(draft({ body: `${BODY}我在浅海里等你回音。` }).problem, 'ask')
  assert.equal(draft({ body: `${BODY}记得回来跟我说说他们问了什么。` }).problem, 'ask')
  assert.equal(draft({ body: `${BODY}那片海一直都在等你游回来看看。` }).problem, 'ask')
  assert.equal(draft({ body: `${BODY}不知道你面试顺不顺利。` }).problem, undefined)
  assert.equal(
    draftProblem(
      { body: `${'x'.repeat(320)} Come back and tell me.`, mood: 'calm', hooks: [], threads: [] },
      false
    ),
    'ask'
  )
  // 话头可能三天后才用上：写着「昨天」「后天」「睡醒了吗」的丢掉，夹英文的也丢掉，日记照常保存
  const hooked = draft({
    hooks: ['睡醒了吗？', '后天的结果出来了吗？', '面试那边有消息了吗？', 'offer 拿到了吗？'],
  })
  assert.equal(hooked.problem, undefined)
  assert.deepEqual(hooked.draft?.hooks, ['面试那边有消息了吗？'])
  assert.equal(isLastingHook('How did it go today?'), false)
  assert.equal(isLastingHook('How did the interview go?'), true)
  // 想念可以；专有名词和缩写也可以
  assert.equal(
    draft({ body: `${BODY}有点想你。你说的那场 F1 我也看了，还查了 NASA 的照片。` }).problem,
    undefined
  )
  // 心情对不上就用默认值；标题太长就不要标题；话头太长的丢掉
  const loose = draft({
    mood: '五味杂陈',
    title: '这是一个实在太长太长太长的标题了',
    hooks: ['好。', '这句话实在太长了'.repeat(12)],
    threads: ['1. 数贝壳', '- 学雨声', '三', '四'],
    weather: '晴转多云有时有小雨夹雪',
  }).draft
  assert.equal(loose?.mood, 'calm')
  assert.equal(loose?.title, undefined)
  assert.deepEqual(loose?.hooks, ['好。'])
  assert.deepEqual(loose?.threads, ['数贝壳', '学雨声', '三'])
  assert.equal(loose?.weather, undefined)
  assert.equal(
    draftProblem({ body: 'A short English entry.', mood: 'calm', hooks: [], threads: [] }, false),
    'short'
  )
})

// ---------- 写日记的流程 ----------

type Fake = WriterDeps & {
  calls: { system: string; user: string }[]
  searches: string[]
  saved: DiaryEntry[]
  hooks: { added: string[]; dropped: string[] }
  state: { records: DiaryRecord[]; chats: DiaryChat[]; outputs: string[]; useChats: boolean }
  problems: string[]
}

const OUTPUT = json({
  title: '面试前夜',
  body: BODY,
  mood: '想念',
  weather: '多云',
  hooks: ['面试怎么样？'],
  threads: ['数贝壳', '学雨声'],
})

const fake = (extra: Partial<Fake['state']> = {}, search = true): Fake => {
  const characters: Character[] = [jingxi, linwan, gojo]
  let ids = 0
  const self: Fake = {
    calls: [],
    searches: [],
    saved: [],
    hooks: { added: [], dropped: [] },
    problems: [],
    state: {
      records: [],
      chats: [chat({ id: 's1', summary: { text: '用户说周一要面试。', at: at(2026, 12, 5, 21) } })],
      outputs: [],
      useChats: true,
      ...extra,
    },
    now: () => at(2026, 12, 6, 4, 5),
    newId: () => `id-${++ids}`,
    zh: () => true,
    character: (id) => characters.find((item) => item.id === id),
    userName: () => '阿澄',
    place: () => '上海',
    chats: () => self.state.chats,
    messages: async (sessionId) =>
      sessionId === 's1'
        ? [
            { role: 'user', text: '周一要去面试，有点紧张', createdAt: at(2026, 12, 5, 20) },
            { role: 'assistant', text: '紧张成什么样了？', createdAt: at(2026, 12, 5, 20, 1) },
          ]
        : [],
    useChats: () => self.state.useChats,
    memory: (characterId) => ({
      shared:
        characterId === 'gojo'
          ? []
          : [memory({ id: 'm1', text: '用户喜欢攀岩', kind: 'preference' })],
      own: [memory({ id: `own-${characterId}`, text: `用户和${characterId}的约定` })],
    }),
    ...(search
      ? {
          search: async (query: string) => {
            self.searches.push(query)
            return [
              {
                title: '结果',
                snippet: query.includes('天气') ? `${query} 多云 8–13℃` : `${query} 的摘要`,
                url: `https://s.example/${self.searches.length}`,
              },
            ]
          },
        }
      : {}),
    complete: async (prompt) => {
      self.calls.push(prompt)
      const output = self.state.outputs.shift() ?? OUTPUT
      if (output === 'THROW') {
        throw new Error('service unavailable')
      }
      return output
    },
    records: () => self.state.records,
    save: async (item) => {
      self.saved.push(item)
      self.state.records = [
        ...self.state.records.filter(
          (record) => !(record.characterId === item.characterId && record.date === item.date)
        ),
        item,
      ]
    },
    addHooks: (_id, texts) => void self.hooks.added.push(...texts),
    dropHooks: (_id, texts) => void self.hooks.dropped.push(...texts),
    report: (_id, _day, problem) => void self.problems.push(problem),
  }
  return self
}

const signal = new AbortController().signal

test('writing an entry: one model call, at most two searches, saved with its sources and hooks', async () => {
  const deps = fake()
  const outcome = await writeEntry(deps, JINGXI_ID, '2026-12-05', signal)
  assert.equal(outcome.status, 'written')
  assert.equal(deps.calls.length, 1)
  assert.deepEqual(deps.searches, ['上海 12月5日 天气', '攀岩 最新消息'])
  const [saved] = deps.saved
  assert.deepEqual(
    { ...saved, body: '' },
    {
      id: 'id-1',
      characterId: JINGXI_ID,
      date: '2026-12-05',
      // 认识的第一天：鲸喜的这一篇固定叫这个名字，不管模型给了什么标题
      title: '遇见你的第一天',
      body: '',
      mood: 'missing',
      weather: '多云',
      hooks: ['面试怎么样？'],
      threads: ['数贝壳', '学雨声'],
      sources: {
        memoryIds: ['m1', 'own-jingxi'],
        sessionIds: ['s1'],
        urls: ['https://s.example/1', 'https://s.example/2'],
      },
      rewrites: 0,
      createdAt: at(2026, 12, 6, 4, 5),
      updatedAt: at(2026, 12, 6, 4, 5),
    }
  )
  assert.equal(saved.readAt, undefined)
  assert.deepEqual(deps.hooks.added, ['面试怎么样？'])
  assert.match(deps.calls[0].user, /TA：周一要去面试，有点紧张/)
  // 这一天已经写过：不再写
  assert.equal((await writeEntry(deps, JINGXI_ID, '2026-12-05', signal)).status, 'skipped')
  assert.equal(deps.calls.length, 1)
  // 不存在的角色
  assert.equal((await writeEntry(deps, 'nobody', '2026-12-05', signal)).status, 'skipped')
})

test('no search when it is unavailable, none for story characters, and no chats when memory is paused', async () => {
  const offline = fake({}, false)
  await writeEntry(offline, JINGXI_ID, '2026-12-05', signal)
  assert.deepEqual(offline.saved[0].sources.urls, [])
  assert.doesNotMatch(offline.calls[0].user, /今天的世界/)

  const story = fake({ chats: [chat({ id: 's1', characterId: 'gojo' })] })
  await writeEntry(story, 'gojo', '2026-12-05', signal)
  assert.deepEqual(story.searches, [])
  assert.deepEqual(story.saved[0].sources.memoryIds, ['own-gojo'])
  assert.equal(story.saved[0].title, '面试前夜')

  const paused = fake({ useChats: false })
  await writeEntry(paused, JINGXI_ID, '2026-12-05', signal)
  assert.match(paused.calls[0].user, /今天你和 TA 没有聊天。/)
  assert.deepEqual(paused.saved[0].sources.sessionIds, [])

  // 搜索出错只是少一份材料
  const flaky = fake()
  flaky.search = async () => {
    throw new Error('rate limited')
  }
  assert.equal((await writeEntry(flaky, JINGXI_ID, '2026-12-05', signal)).status, 'written')
})

test('a bad output is retried once, then the day is skipped quietly', async () => {
  const retried = fake({ outputs: ['这不是 JSON', OUTPUT] })
  assert.equal((await writeEntry(retried, JINGXI_ID, '2026-12-05', signal)).status, 'written')
  assert.equal(retried.calls.length, 2)
  assert.deepEqual(retried.problems, ['unreadable'])

  // 第二次请求带上一句：上一次差在哪里
  const asked = fake({
    outputs: [json({ body: `${BODY}记得回来告诉我。`, mood: '平静' }), OUTPUT],
  })
  assert.equal((await writeEntry(asked, JINGXI_ID, '2026-12-05', signal)).status, 'written')
  assert.deepEqual(asked.problems, ['ask'])
  assert.doesNotMatch(asked.calls[0].user, /上一次/)
  assert.ok(asked.calls[1].user.endsWith(retryNote('ask', true)))
  assert.match(retryNote('ask', true), /想问的放进 hooks/)
  assert.equal(asked.calls[1].system, asked.calls[0].system)

  // 开头和最近一篇撞上：换个开头再写一次；第二次还撞上也收下，不让这一天空着
  const opening = `浅海里静悄悄的，屏幕亮着。${BODY}`
  const recent = entry({ date: '2026-12-04', body: `屏幕亮着，浅海里静悄悄的。${BODY}` })
  const echoed = fake({
    records: [recent],
    outputs: [json({ body: opening, mood: '平静' }), OUTPUT],
  })
  assert.equal((await writeEntry(echoed, JINGXI_ID, '2026-12-05', signal)).status, 'written')
  assert.deepEqual(echoed.problems, ['repeat'])
  assert.ok(echoed.calls[1].user.endsWith(retryNote('repeat', true)))
  const stubborn = fake({
    records: [recent],
    outputs: [json({ body: opening, mood: '平静' }), json({ body: opening, mood: '平静' })],
  })
  assert.equal((await writeEntry(stubborn, JINGXI_ID, '2026-12-05', signal)).status, 'written')
  assert.equal(stubborn.saved[0].body, opening)

  const failed = fake({ outputs: ['{}', json({ body: '太短了。', mood: '平静' })] })
  assert.equal((await writeEntry(failed, JINGXI_ID, '2026-12-05', signal)).status, 'failed')
  assert.equal(failed.calls.length, 2)
  assert.deepEqual(failed.saved, [])
  assert.deepEqual(failed.hooks.added, [])
  assert.deepEqual(failed.problems, ['empty', 'short'])

  const down = fake({ outputs: ['THROW'] })
  assert.equal((await writeEntry(down, JINGXI_ID, '2026-12-05', signal)).status, 'failed')
  assert.deepEqual(down.problems, ['error'])
})

test('rewriting keeps the date, id and kept mark, swaps the hooks, and stops after two', async () => {
  const original = entry({
    date: '2026-12-05',
    kept: true,
    hooks: ['旧的话头'],
    title: '旧标题',
    body: '雨下了一整夜，我在礁石边上数雨点，数着数着自己也睡着了。',
  })
  // 第二次重写给一个换了开头的版本：和上一版撞开头的会被要求再换一次（见上一个测试）
  const second = json({
    body: `雾从礁石缝里冒出来，我盯着它看了很久。${BODY.slice(BODY.indexOf('。') + 1)}`,
    mood: '平静',
  })
  const deps = fake({ records: [original], outputs: [OUTPUT, second] })
  const first = await writeEntry(deps, JINGXI_ID, '2026-12-05', signal, { rewriteOf: original })
  assert.equal(first.status, 'written')
  const rewritten = deps.saved[0]
  assert.equal(rewritten.id, original.id)
  assert.equal(rewritten.date, '2026-12-05')
  assert.equal(rewritten.kept, true)
  assert.equal(rewritten.rewrites, 1)
  assert.equal(rewritten.createdAt, original.createdAt)
  assert.equal(rewritten.readAt, at(2026, 12, 6, 4, 5))
  assert.deepEqual(deps.hooks.dropped, ['旧的话头'])
  assert.deepEqual(deps.hooks.added, ['面试怎么样？'])
  assert.match(deps.calls[0].user, /<这一天你已经写过的一版>/)
  // 被重写的那一篇不算在「最近几篇日记」里
  assert.doesNotMatch(deps.calls[0].user, /<最近几篇日记>/)

  const again = await writeEntry(deps, JINGXI_ID, '2026-12-05', signal, { rewriteOf: rewritten })
  assert.equal(again.status, 'written')
  const capped = deps.saved[1]
  assert.equal(capped.rewrites, 2)
  assert.equal(canRewrite(capped), false)
  assert.equal(
    (await writeEntry(deps, JINGXI_ID, '2026-12-05', signal, { rewriteOf: capped })).status,
    'skipped'
  )
  assert.equal(deps.calls.length, 2)
})

test('catch-up: at most the three most recent days, never before the diary started, never a deleted day', () => {
  const chats = [
    chat({ id: 'a', createdAt: at(2026, 11, 20), updatedAt: at(2026, 12, 5, 21) }),
    chat({
      id: 'b',
      characterId: 'linwan',
      createdAt: at(2026, 12, 4),
      updatedAt: at(2026, 12, 4, 13),
    }),
  ]
  const plan = (extra: Partial<Parameters<typeof planDiary>[0]> = {}) =>
    planDiary({
      day: '2026-12-05',
      diarists: [JINGXI_ID, 'linwan', 'gojo'],
      records: [],
      chats,
      since: { jingxi: '2026-11-20', linwan: '2026-12-04', gojo: '2026-11-20' },
      ...extra,
    }).map((item) => `${item.characterId}:${item.day}`)
  // 鲸喜补三天；林晚从打开开关的那天起；还没聊过的五条悟不写
  assert.deepEqual(plan(), [
    'jingxi:2026-12-03',
    'jingxi:2026-12-04',
    'linwan:2026-12-04',
    'jingxi:2026-12-05',
    'linwan:2026-12-05',
  ])
  // 已经有日记的、被删掉的那一天都不再写
  assert.deepEqual(
    plan({
      records: [
        entry({ date: '2026-12-03' }),
        { characterId: JINGXI_ID, date: '2026-12-04', deleted: true, deletedAt: 1 },
        entry({ date: '2026-12-05', characterId: 'linwan' }),
      ],
    }),
    ['linwan:2026-12-04', 'jingxi:2026-12-05']
  )
  // 没有记录从哪天开始写的角色不写
  assert.deepEqual(plan({ since: {} }), [])
  // 很久没开应用：只补最近三天，更早的空着
  assert.deepEqual(
    plan({
      day: '2026-12-20',
      diarists: [JINGXI_ID],
      chats: [chat({ id: 'a', updatedAt: at(2026, 12, 19) })],
    }),
    ['jingxi:2026-12-18', 'jingxi:2026-12-19', 'jingxi:2026-12-20']
  )
})

test('the daily run writes diarists one after another and reports failures so the day is retried', async () => {
  const deps = fake({
    chats: [
      chat({ id: 's1', createdAt: at(2026, 12, 5, 20), updatedAt: at(2026, 12, 5, 21) }),
      chat({
        id: 's2',
        characterId: 'linwan',
        createdAt: at(2026, 12, 5, 9),
        updatedAt: at(2026, 12, 5, 9),
      }),
    ],
  })
  const input = {
    day: '2026-12-05',
    diarists: [JINGXI_ID, 'linwan'],
    since: { jingxi: '2026-12-01', linwan: '2026-12-01' },
  }
  const written = await runDiaryDay(deps, input, signal)
  assert.deepEqual(
    written.map((item) => `${item.characterId}:${item.date}`),
    ['jingxi:2026-12-05', 'linwan:2026-12-05']
  )
  // 同一座城市的天气只查一次；每个角色各自最多再查一次
  assert.deepEqual(deps.searches, ['上海 12月5日 天气', '攀岩 最新消息', '攀岩 最新消息'])
  // 再跑一遍：都写过了，一次请求也不发
  assert.deepEqual(await runDiaryDay(deps, input, signal), [])
  assert.equal(deps.calls.length, 2)

  // 一个写不成：另一个照常写，然后报错（调度器下次启动重试，写好的不会重写）
  const half = fake({
    chats: deps.state.chats,
    outputs: ['不是 JSON', '还不是 JSON', OUTPUT],
  })
  await assert.rejects(runDiaryDay(half, input, signal), /1 entry could not be written/)
  assert.deepEqual(
    half.saved.map((item) => item.characterId),
    ['linwan']
  )
  half.state.outputs = [OUTPUT]
  const retried = await runDiaryDay(half, input, signal)
  assert.deepEqual(
    retried.map((item) => item.characterId),
    [JINGXI_ID]
  )
})

test('the day-one entry is due once: after the first conversation has been idle for ten minutes', () => {
  const now = at(2026, 12, 5, 21, 30)
  const due = (extra: Partial<Parameters<typeof firstEntryDue>[0]> = {}) =>
    firstEntryDue({
      now,
      chats: [
        chat({ id: 's1', createdAt: at(2026, 12, 5, 21), updatedAt: at(2026, 12, 5, 21, 15) }),
      ],
      records: [],
      enabled: true,
      busy: false,
      ...extra,
    })
  assert.equal(due(), '2026-12-05')
  // 还在聊（不到 10 分钟）、回答还在生成、鲸喜的日记关着
  assert.equal(due({ now: at(2026, 12, 5, 21, 24) }), undefined)
  assert.equal(due({ busy: true }), undefined)
  assert.equal(due({ enabled: false }), undefined)
  // 只写一次：已经有日记，或者写过又被删掉
  assert.equal(due({ records: [entry({ date: '2026-12-05' })] }), undefined)
  assert.equal(
    due({ records: [{ characterId: JINGXI_ID, date: '2026-12-05', deleted: true, deletedAt: 1 }] }),
    undefined
  )
  // 别的角色的日记不影响
  assert.equal(
    due({ records: [entry({ date: '2026-12-05', characterId: 'linwan' })] }),
    '2026-12-05'
  )
  // 第一次聊天不在今天（老用户）：交给每天的任务
  assert.equal(
    due({
      chats: [chat({ id: 'old', createdAt: at(2026, 12, 1), updatedAt: at(2026, 12, 5, 21) })],
    }),
    undefined
  )
  // 还没聊过、只有无痕聊天、只和别的角色聊过
  assert.equal(due({ chats: [] }), undefined)
  assert.equal(due({ chats: [chat({ id: 'x', incognito: true })] }), undefined)
  assert.equal(due({ chats: [chat({ id: 'y', characterId: 'linwan' })] }), undefined)
  // 开发时可以把等待缩短
  assert.equal(due({ now: at(2026, 12, 5, 21, 16), idleMs: 30_000 }), '2026-12-05')
})

// ---------- 取一句话 ----------

test('sentences, the quoted line and the reply opening', () => {
  assert.deepEqual(
    sentencesOf('今天下雨了。你说「别等我了。我要加班」！真的吗？？\n我数了贝壳……'),
    ['今天下雨了。', '你说「别等我了。我要加班」！', '真的吗？？', '我数了贝壳……']
  )
  assert.deepEqual(sentencesOf('It rained today. I counted 3.5 shells!'), [
    'It rained today.',
    'I counted 3.5 shells!',
  ])
  // 优先引写到「你」的那一句
  assert.equal(
    quoteOf({ body: '夜里的浅海很安静。不知道你今晚睡得好不好。我数了贝壳。' }),
    '不知道你今晚睡得好不好。'
  )
  assert.equal(quoteOf({ body: '夜里的浅海很安静。我数了贝壳。' }), '夜里的浅海很安静。')
  assert.ok([...quoteOf({ body: `你${'很'.repeat(100)}好。` })].length <= 61)
  assert.equal(teaserOf({ body: '夜里的浅海很安静。我数了贝壳。' }), '夜里的浅海很安静。')
  const item = { body: '夜里的浅海很安静。不知道你今晚睡得好不好。', date: '2026-12-04' }
  assert.equal(replyOpening(item, '2026-12-05'), '昨天的日记里我写了：『不知道你今晚睡得好不好。』')
  assert.equal(replyOpening(item, '2026-12-04'), '今天的日记里我写了：『不知道你今晚睡得好不好。』')
  assert.equal(replyOpening(item, '2026-12-06'), '前天的日记里我写了：『不知道你今晚睡得好不好。』')
  assert.equal(
    replyOpening(item, '2026-12-20'),
    '12 月 4 日的日记里我写了：『不知道你今晚睡得好不好。』'
  )
  assert.equal(
    replyOpening({ body: 'I wonder how you slept.', date: '2026-12-04' }, '2026-12-05', false),
    'In yesterday\'s diary I wrote: "I wonder how you slept."'
  )
})

// ---------- 分享卡片的排版 ----------

test('share card: lines wrap by width without stranding punctuation', () => {
  // 每个字宽 10：一行放得下 10 个字
  const measure = (text: string) => [...text].length * 10
  assert.deepEqual(wrapLine('一二三四五六七八九十甲乙丙', 100, measure), [
    '一二三四五六七八九十',
    '甲乙丙',
  ])
  // 句号不落在行首：挤在上一行
  assert.deepEqual(wrapLine('一二三四五六七八九十。甲乙', 100, measure), [
    '一二三四五六七八九十。',
    '甲乙',
  ])
  // 前引号不留在行末：带到下一行
  assert.deepEqual(wrapLine('一二三四五六七八九「十甲」乙', 100, measure), [
    '一二三四五六七八九',
    '「十甲」乙',
  ])
  // 英文单词与数字不从中间断开
  assert.deepEqual(wrapLine('今天看了 Formula 的比赛', 100, measure), [
    '今天看了',
    'Formula 的比',
    '赛',
  ])
  assert.deepEqual(wrapLine('', 100, measure), [])
  // 比一行还长的词按字符硬断
  assert.deepEqual(wrapLine('abcdefghijklmnopqrstuvwxyz', 100, measure), [
    'abcdefghij',
    'klmnopqrst',
    'uvwxyz',
  ])
  // 段首缩进两个字：第一行短一截
  assert.deepEqual(wrapParagraphs('一二三四五六七八九十甲乙\n\n 第二段 ', 100, measure, 20), [
    ['一二三四五六七八', '九十甲乙'],
    ['第二段'],
  ])
})

test('share card: layout grows with the text and is capped', () => {
  const short = layoutCard({ titleLines: [], paragraphs: [['一行']] })
  assert.equal(short.width, CARD.width)
  assert.equal(short.titleY, undefined)
  assert.equal(short.body.length, 1)
  assert.equal(short.truncated, false)
  const titled = layoutCard({ titleLines: ['标题'], paragraphs: [['一行']] })
  assert.ok(titled.titleY !== undefined && titled.titleY > titled.ruleY)
  assert.equal(titled.height - short.height, CARD.titleSize + CARD.titleGap)
  const two = layoutCard({ titleLines: [], paragraphs: [['一', '二'], ['三']] })
  assert.equal(two.height - short.height, 2 * CARD.bodyLine + CARD.paragraphGap)
  assert.deepEqual(
    two.body.map((line) => line.first),
    [true, false, true]
  )
  assert.ok(two.body.every((line, index) => index === 0 || line.y > two.body[index - 1].y))
  assert.ok(two.signatureY > two.body.at(-1)!.y && two.footerY > two.signatureY)
  assert.ok(two.height > two.footerY)
  // 太长：截到上限，最后一行以省略号结尾
  const long = layoutCard({
    titleLines: [],
    paragraphs: [Array.from({ length: CARD.maxBodyLines + 10 }, (_, index) => `第${index}行文字`)],
  })
  assert.equal(long.body.length, CARD.maxBodyLines)
  assert.equal(long.truncated, true)
  assert.ok(long.body.at(-1)!.text.endsWith('…'))
})
