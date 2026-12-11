import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  anchorCorrection,
  buildOffsets,
  calibration,
  coversViewport,
  estimateRowHeight,
  indexAtOffset,
  needsImmediateRender,
  nextRange,
  pickAnchors,
  rangeAround,
  rangeForViewport,
  resizeShift,
  shapeOfText,
  showsLatestButton,
  spacerHeights,
  tailRange,
  totalHeight,
  unionRange,
} from '../src/components/messages/windowing.js'
import { findMemorySource, versionsToReveal } from '../src/services/chat/branches.js'
import type { Message, Session } from '../src/services/chat/types.js'
import type { MemoryChange } from '../src/services/memory/core.js'

/** 1000 行，每行 100px */
const uniform = buildOffsets(new Array<number>(1000).fill(100))
/** 高度不一的 6 行：顶部位置 0, 50, 250, 280, 680, 700，总高 1000 */
const mixed = buildOffsets([50, 200, 30, 400, 20, 300])

test('offsets accumulate row heights', () => {
  assert.deepEqual([...mixed], [0, 50, 250, 280, 680, 700, 1000])
  assert.equal(totalHeight(mixed), 1000)
  assert.equal(totalHeight(buildOffsets([])), 0)
  // 负数或缺失的高度按 0 计，不会让后面的行倒退
  assert.deepEqual([...buildOffsets([10, -5, 20])], [0, 10, 10, 30])
})

test('a position maps to the row that contains it', () => {
  assert.equal(indexAtOffset(mixed, 0), 0)
  assert.equal(indexAtOffset(mixed, 49.9), 0)
  assert.equal(indexAtOffset(mixed, 50), 1)
  assert.equal(indexAtOffset(mixed, 279), 2)
  assert.equal(indexAtOffset(mixed, 280), 3)
  assert.equal(indexAtOffset(mixed, 999), 5)
  // 列表之外：夹到两端
  assert.equal(indexAtOffset(mixed, -500), 0)
  assert.equal(indexAtOffset(mixed, 5000), 5)
  assert.equal(indexAtOffset(buildOffsets([]), 10), 0)
})

test('the rendered range is the viewport plus overscan on both sides', () => {
  // 视口 5000–5800，上下各多 1000：行 40（4000–4100）到行 68（6800–6900）
  assert.deepEqual(rangeForViewport(uniform, 5000, 5800, 1000), { start: 40, end: 69 })
  // 没有余量时只有与视口相交的行
  assert.deepEqual(rangeForViewport(uniform, 5000, 5800, 0), { start: 50, end: 59 })
  // 顶部与底部不越界
  assert.deepEqual(rangeForViewport(uniform, 0, 800, 1000), { start: 0, end: 19 })
  assert.deepEqual(rangeForViewport(uniform, 99_200, 100_000, 1000), { start: 982, end: 1000 })
  // 高度不一：视口 260–300 落在第 2、3 行
  assert.deepEqual(rangeForViewport(mixed, 260, 300, 0), { start: 2, end: 4 })
  assert.deepEqual(rangeForViewport(buildOffsets([]), 0, 800, 1000), { start: 0, end: 0 })
  // 视口滚出了内容（估算偏大时会出现）：仍至少渲染一行
  assert.deepEqual(rangeForViewport(mixed, 5000, 5800, 0), { start: 5, end: 6 })
})

test('the bounded range stays small however long the chat is', () => {
  const huge = buildOffsets(new Array<number>(100_000).fill(120))
  const range = rangeForViewport(huge, 6_000_000, 6_000_900, 1000)
  assert.ok(range.end - range.start < 30, `rendered ${range.end - range.start} rows`)
})

test('the window is kept while it still covers the viewport with a margin', () => {
  const current = { start: 40, end: 69 } // 4000–6900
  assert.equal(coversViewport(uniform, current, 5000, 5800, 400), true)
  assert.equal(nextRange(uniform, current, 5000, 5800), current)
  // 小幅滚动：仍在余量之内，窗口对象原样返回，不触发更新
  assert.equal(nextRange(uniform, current, 4500, 5300), current)
  assert.equal(nextRange(uniform, current, 5600, 6400), current)
  // 视口离窗口上缘不足 400：重新计算
  assert.equal(coversViewport(uniform, current, 4300, 5100, 400), false)
  assert.deepEqual(nextRange(uniform, current, 4300, 5100), { start: 33, end: 62 })
  // 一下子滚得很远（拖动滚动条）：窗口整个换掉
  assert.deepEqual(nextRange(uniform, current, 50_000, 50_800), { start: 490, end: 519 })
})

test('the ends of the list are not gaps', () => {
  // 在最顶上：上方没有内容可渲染，窗口从第 0 行开始就算盖住
  assert.equal(coversViewport(uniform, { start: 0, end: 19 }, 0, 800, 400), true)
  assert.equal(nextRange(uniform, { start: 0, end: 19 }, 0, 800).start, 0)
  // 在最底下
  const tail = tailRange(uniform, 800, 1000)
  assert.deepEqual(tail, { start: 982, end: 1000 })
  assert.equal(coversViewport(uniform, tail, 99_200, 100_000, 400), true)
  // 窗口越界（消息被删掉了）不算盖住
  assert.equal(coversViewport(mixed, { start: 3, end: 9 }, 300, 700, 0), false)
  assert.equal(coversViewport(buildOffsets([]), { start: 0, end: 0 }, 0, 800), true)
})

test('opening a chat renders the last rows', () => {
  assert.deepEqual(tailRange(mixed, 300, 0), { start: 5, end: 6 })
  assert.deepEqual(tailRange(mixed, 300, 100), { start: 3, end: 6 })
  // 内容不满一屏：全部渲染
  assert.deepEqual(tailRange(mixed, 5000, 1000), { start: 0, end: 6 })
  assert.deepEqual(tailRange(buildOffsets([]), 800), { start: 0, end: 0 })
})

test('spacers stand in for the rows outside the window', () => {
  assert.deepEqual(spacerHeights(mixed, { start: 2, end: 4 }), { top: 250, bottom: 320 })
  assert.deepEqual(spacerHeights(mixed, { start: 0, end: 6 }), { top: 0, bottom: 0 })
  assert.deepEqual(spacerHeights(uniform, { start: 40, end: 69 }), { top: 4000, bottom: 93_100 })
  // 占位加上窗口里的行，总高度不变
  const range = { start: 1, end: 5 }
  const { top, bottom } = spacerHeights(mixed, range)
  assert.equal(top + (mixed[range.end]! - mixed[range.start]!) + bottom, totalHeight(mixed))
  // 越界的窗口按列表长度截断
  assert.deepEqual(spacerHeights(mixed, { start: 4, end: 99 }), { top: 680, bottom: 0 })
})

test('a row being edited or selected stays mounted until it is too far away', () => {
  const current = { start: 40, end: 69 }
  // 第 30 行有输入焦点：窗口向上延伸到它
  assert.deepEqual(nextRange(uniform, current, 5000, 5800, { start: 30, end: 31 }), {
    start: 30,
    end: 69,
  })
  // 已经包含钉住的行、又盖得住视口：不变
  const pinnedWindow = { start: 30, end: 69 }
  assert.equal(nextRange(uniform, pinnedWindow, 5000, 5800, { start: 30, end: 31 }), pinnedWindow)
  // 滚到很远：不再迁就，窗口回到视口附近
  assert.deepEqual(nextRange(uniform, pinnedWindow, 60_000, 60_800, { start: 30, end: 31 }), {
    start: 590,
    end: 619,
  })
  // 焦点离开之后，撑大的窗口收回来
  const stretched = { start: 30, end: 260 }
  assert.deepEqual(nextRange(uniform, stretched, 20_000, 20_800, null), { start: 190, end: 219 })
  assert.deepEqual(unionRange({ start: 5, end: 9 }, { start: 1, end: 2 }), { start: 1, end: 9 })
  assert.deepEqual(unionRange({ start: 5, end: 9 }, null), { start: 5, end: 9 })
})

test('jumping to a message renders the rows around it', () => {
  const { range, viewTop } = rangeAround(uniform, 500, 900, 1000)
  // 目标行（50000–50100）在视口上方三分之一处
  assert.equal(viewTop, 50_000 - 300)
  assert.ok(range.start <= 500 && range.end > 500)
  assert.deepEqual(range, { start: 487, end: 517 })
  // 第一条与最后一条：不滚出列表
  assert.equal(rangeAround(uniform, 0, 900).viewTop, 0)
  assert.equal(rangeAround(uniform, 0, 900).range.start, 0)
  const last = rangeAround(uniform, 999, 900)
  assert.equal(last.viewTop, 100_000 - 900)
  assert.equal(last.range.end, 1000)
  // 越界的下标夹到两端
  assert.equal(rangeAround(uniform, 5000, 900).range.end, 1000)
  // 一行比视口还高：它仍然在窗口里
  const tall = buildOffsets([100, 5000, 100])
  assert.ok(rangeAround(tall, 1, 600, 0).range.start <= 1)
})

test('the scroll position follows the anchor row', () => {
  const rows = [
    { id: 'a', top: -300, bottom: -120 },
    { id: 'b', top: -120, bottom: 40 },
    { id: 'c', top: 40, bottom: 200 },
    { id: 'd', top: 200, bottom: 900 },
    { id: 'e', top: 900, bottom: 1000 },
  ]
  // 锚点是露在视口（高 800）里的行，从上往下最多几行；视口下面的行不算
  assert.deepEqual(pickAnchors(rows, 800), [
    { id: 'b', top: -120 },
    { id: 'c', top: 40 },
    { id: 'd', top: 200 },
  ])
  assert.deepEqual(pickAnchors(rows, 800, 1), [{ id: 'b', top: -120 }])
  assert.deepEqual(pickAnchors(rows.slice(0, 1), 800), [])
  assert.deepEqual(pickAnchors([], 800), [])
  const at = (tops: Record<string, number>) => (id: string) => tops[id]
  const anchors = pickAnchors(rows, 800)
  // 上方的行从估算的 100px 换成真实的 160px：锚点被推下去 60px，滚动位置跟着加 60
  assert.equal(anchorCorrection(anchors, at({ b: -60, c: 100 })), 60)
  // 上方的行比估算的矮：往回补
  assert.equal(anchorCorrection(anchors, at({ b: -150 })), -30)
  assert.equal(anchorCorrection(anchors, at({ b: -120 })), 0)
  // 没有锚点、锚点行都已不在页面里：不动
  assert.equal(anchorCorrection([], at({ b: 10 })), 0)
  assert.equal(anchorCorrection(anchors, at({})), 0)
  assert.equal(anchorCorrection(anchors, at({ b: Number.NaN })), 0)
})

test('deleting the first visible row keeps the next one in place', () => {
  // 视口里的第一行（这一轮的提问）被删掉了：用下一行当锚点，它被删除挤上来 160px，滚动位置往回补 160
  const anchors = pickAnchors(
    [
      { id: 'question', top: -40, bottom: 120 },
      { id: 'answer', top: 120, bottom: 500 },
      { id: 'next', top: 500, bottom: 700 },
    ],
    800
  )
  assert.equal(
    anchorCorrection(anchors, (id) => (id === 'next' ? 340 : undefined)),
    -160
  )
})

test('a jump past the rendered rows does not pull the view back to them', () => {
  // 按 Home 跳到了顶部：页面里的行都在视口下方很远处，不该拿它们当锚点把视口拉回去
  const rows = [
    { id: 'x', top: 250_000, bottom: 250_300 },
    { id: 'y', top: 250_300, bottom: 250_900 },
  ]
  assert.deepEqual(pickAnchors(rows, 800), [])
  // 拖动滚动条到了窗口下方：同样
  assert.deepEqual(pickAnchors([{ id: 'x', top: -90_000, bottom: -89_500 }], 800), [])
})

test('rows that grow above the viewport push the scroll position, not the content', () => {
  // 视口顶部在 100：上方两行变高，跨着视口顶部的一行也变高，视口里与下方的行变高不算
  const rows = [
    { previous: 200, height: 260, top: -400 },
    { previous: 300, height: 290, top: -150 },
    { previous: 120, height: 180, top: 40 },
    { previous: 100, height: 300, top: 120 },
    { previous: 100, height: 400, top: 900 },
  ]
  assert.equal(resizeShift(rows, 100), 60 - 10 + 60)
  // 新出现的行（没有上次的高度）与没变的行不算
  assert.equal(resizeShift([{ previous: undefined, height: 500, top: -900 }], 100), 0)
  assert.equal(resizeShift([{ previous: 300, height: 300.3, top: -900 }], 100), 0)
  assert.equal(resizeShift([], 100), 0)
})

test('a window that does not even cover the viewport is replaced in the same frame', () => {
  const current = { start: 40, end: 69 } // 4000–6900
  // 只是余量不够：照常排队更新
  assert.equal(needsImmediateRender(uniform, current, 4300, 5100), false)
  assert.equal(needsImmediateRender(uniform, current, 6000, 6800), false)
  // 视口露出了窗口之外：当场换
  assert.equal(needsImmediateRender(uniform, current, 3900, 4700), true)
  assert.equal(needsImmediateRender(uniform, current, 6500, 7300), true)
  // Home：从底部一下到了顶部
  assert.equal(needsImmediateRender(uniform, { start: 980, end: 1000 }, 0, 800), true)
  assert.equal(needsImmediateRender(uniform, { start: 0, end: 19 }, 0, 800), false)
})

test('the jump-to-latest button shows only well away from the bottom', () => {
  assert.equal(showsLatestButton(0, 800), false)
  assert.equal(showsLatestButton(150, 800), false)
  assert.equal(showsLatestButton(400, 800), false)
  assert.equal(showsLatestButton(401, 800), true)
  // 矮的视口：至少 200px
  assert.equal(showsLatestButton(190, 300), false)
  assert.equal(showsLatestButton(260, 300), true)
})

test('row heights are estimated from the amount of text', () => {
  const short = shapeOfText('assistant', '我在。不用说话。')
  const long = shapeOfText('assistant', '讲完了。'.repeat(200))
  assert.deepEqual(short, {
    role: 'assistant',
    chars: 8,
    breaks: 0,
    codeLines: 0,
    codeBlocks: 0,
    files: 0,
    dividers: 0,
  })
  assert.ok(estimateRowHeight(long, 680) > estimateRowHeight(short, 680) * 3)
  // 栏越窄，同样的文字越高
  assert.ok(estimateRowHeight(long, 360) > estimateRowHeight(long, 680))
  // 换行、代码块、附件、分隔线都会增高
  const paragraphs = shapeOfText('assistant', '一\n\n二\n\n三')
  assert.equal(paragraphs.breaks, 4)
  assert.ok(estimateRowHeight(paragraphs, 680) > estimateRowHeight(short, 680))
  const code = shapeOfText('assistant', '看这里：\n```ts\nconst a = 1\nconst b = 2\n```\n就这样。')
  assert.equal(code.codeBlocks, 1)
  assert.equal(code.codeLines, 3)
  assert.ok(!('const a' in code) && code.chars < 12)
  assert.ok(estimateRowHeight(code, 680) > estimateRowHeight(short, 680) + 64)
  // 还在流式输出、没闭合的代码块也算
  assert.equal(shapeOfText('assistant', '```js\nlet x').codeBlocks, 1)
  const withFile = shapeOfText('user', '看看这个', 2, 1)
  assert.ok(
    estimateRowHeight(withFile, 680) > estimateRowHeight(shapeOfText('user', '看看这个'), 680)
  )
  // 校准系数整体缩放，结果有下限
  assert.ok(estimateRowHeight(long, 680, 1.5) > estimateRowHeight(long, 680))
  assert.ok(estimateRowHeight(short, 680, 0.01) >= 40)
})

test('estimates are calibrated against measured rows', () => {
  // 样本太少不校准
  assert.equal(calibration(300, 200, 3), 1)
  assert.equal(calibration(0, 0, 0), 1)
  assert.equal(calibration(1300, 1000, 10), 1.3)
  // 系数限制在 0.5–2
  assert.equal(calibration(9000, 1000, 10), 2)
  assert.equal(calibration(100, 1000, 10), 0.5)
})

// ---------- 跳到别的回答版本里的消息 ----------

const user = (id: string, parentId: string | null, selectedChildId?: string): Message => ({
  id,
  role: 'user',
  content: id,
  files: [],
  createdAt: 0,
  parentId,
  selectedChildId,
})
const reply = (id: string, parentId: string, selectedChildId?: string): Message => ({
  id,
  role: 'assistant',
  createdAt: 0,
  model: null,
  prefix: true,
  status: 'done',
  blocks: [{ type: 'text', text: id }],
  parentId,
  selectedChildId,
})

test('revealing a message on another branch selects each version on the way down', () => {
  // u1 → a1（选中）→ u2 → a2
  //    ↘ a1b → u2b → a2b（a2b 还有另一个版本 a2c，选中的是 a2b）
  const session: Session = {
    id: 's',
    title: '',
    createdAt: 0,
    updatedAt: 0,
    rootMessageId: 'u1',
    messages: [
      user('u1', null, 'a1'),
      reply('a1', 'u1', 'u2'),
      reply('a1b', 'u1', 'u2b'),
      user('u2', 'a1', 'a2'),
      reply('a2', 'u2'),
      user('u2b', 'a1b', 'a2b'),
      reply('a2b', 'u2b'),
      reply('a2c', 'u2b'),
    ],
  }
  // 已在当前路径上：不用切换
  assert.deepEqual(versionsToReveal(session, 'a2'), [])
  assert.deepEqual(versionsToReveal(session, 'u1'), [])
  // 在另一条分支深处：自上而下依次切换
  assert.deepEqual(versionsToReveal(session, 'a2c'), ['a1b', 'u2b', 'a2c'])
  assert.deepEqual(versionsToReveal(session, 'a1b'), ['a1b'])
  // 不存在的消息
  assert.equal(versionsToReveal(session, 'nope'), null)
  // 线性的旧对话（没有分支信息）
  const linear: Session = {
    id: 'l',
    title: '',
    createdAt: 0,
    updatedAt: 0,
    messages: [user('u1', null), reply('a1', 'u1')],
  }
  delete linear.rootMessageId
  assert.deepEqual(versionsToReveal(linear, 'a1'), [])
  assert.equal(versionsToReveal(linear, 'nope'), null)
})

test('a memory source link lands on the reply that learned it', () => {
  const learned = (
    id: string,
    parentId: string,
    memory: MemoryChange[],
    selectedChildId?: string
  ): Message => ({ ...reply(id, parentId, selectedChildId), memory })
  // u1 → a1（记下了 m1）→ u2 → a2（改写了 m1）；a2 的另一个版本 a2b 记下了 m2
  const session: Session = {
    id: 's',
    title: '',
    createdAt: 0,
    updatedAt: 0,
    rootMessageId: 'u1',
    messages: [
      user('u1', null, 'a1'),
      learned('a1', 'u1', [{ op: 'add', id: 'm1', text: '喜欢雨天' }], 'u2'),
      user('u2', 'a1', 'a2'),
      learned('a2', 'u2', [{ op: 'update', id: 'm1', text: '喜欢下雨的晚上', before: '喜欢雨天' }]),
      learned('a2b', 'u2', [{ op: 'add', id: 'm2', text: '养了一只猫' }]),
    ],
  }
  // 最后一次改写它的回答
  assert.equal(findMemorySource(session, 'm1'), 'a2')
  // 只在另一个回答版本里：照样找到（跳转时再切过去）
  assert.equal(findMemorySource(session, 'm2'), 'a2b')
  assert.equal(findMemorySource(session, 'nope'), null)
  // 撤销了的修改不算
  const undone: Session = {
    ...session,
    messages: session.messages.map((message) =>
      message.id === 'a2' && message.role === 'assistant'
        ? { ...message, memoryUndone: true }
        : message
    ),
  }
  assert.equal(findMemorySource(undone, 'm1'), 'a1')
  // 删除不算出处
  const deleted: Session = {
    ...session,
    rootMessageId: 'u1',
    messages: [
      user('u1', null, 'a1'),
      learned('a1', 'u1', [{ op: 'delete', id: 'm1', text: '喜欢雨天' }]),
    ],
  }
  assert.equal(findMemorySource(deleted, 'm1'), null)
})
