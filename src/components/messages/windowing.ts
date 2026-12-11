/**
 * 消息列表的窗口化：只把视口附近的消息放进页面，其余的用上下两块占位撑出高度。
 * 这里只做纯计算（哪些行该渲染、占位多高、高度怎么估），不碰 DOM；滚动、测量与锚定在 MessageList.tsx。
 *
 * 行高各不相同：渲染过的行用量到的高度，没渲染过的按文字量估算。估得不准没关系：
 * 列表每次更新前后都以视口里的第一行为锚点校正滚动位置（见 anchorCorrection），看的内容不会跳。
 */

/** 渲染的行：下标区间 [start, end) */
export type RowRange = { start: number; end: number }

/** 视口上下各多渲染这么多像素：快速滚动时，新的行在进入视口之前就已经在页面里 */
export const OVERSCAN = 1000
/** 视口离已渲染区域的边缘不足这么多像素时才重新计算窗口，避免每滚一点就改一次 */
export const RECOMPUTE_MARGIN = 400

/**
 * 各行顶部的位置：offsets[i] 是第 i 行的顶，offsets[n] 是总高度。
 * 一千多行每次重算也只是微秒级，不必维护增量结构。
 */
export const buildOffsets = (heights: ArrayLike<number>): Float64Array => {
  const offsets = new Float64Array(heights.length + 1)
  for (let index = 0; index < heights.length; index += 1) {
    offsets[index + 1] = (offsets[index] ?? 0) + Math.max(0, heights[index] ?? 0)
  }
  return offsets
}

export const totalHeight = (offsets: Float64Array): number => offsets[offsets.length - 1] ?? 0

/** 位置 y 落在哪一行（二分查找）；在所有行之上返回 0，之下返回最后一行 */
export const indexAtOffset = (offsets: Float64Array, y: number): number => {
  const count = offsets.length - 1
  if (count <= 0) {
    return 0
  }
  let low = 0
  let high = count - 1
  while (low < high) {
    const middle = (low + high) >> 1
    if ((offsets[middle + 1] ?? 0) <= y) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  return low
}

const clampRange = (range: RowRange, count: number): RowRange => {
  const start = Math.max(0, Math.min(range.start, Math.max(0, count - 1)))
  const end = Math.max(Math.min(count, range.end), Math.min(count, start + 1))
  return { start, end }
}

/** 视口 [viewTop, viewBottom]（相对第一行顶部）加上上下的余量，对应要渲染的行 */
export const rangeForViewport = (
  offsets: Float64Array,
  viewTop: number,
  viewBottom: number,
  overscan = OVERSCAN
): RowRange => {
  const count = offsets.length - 1
  if (count <= 0) {
    return { start: 0, end: 0 }
  }
  return clampRange(
    {
      start: indexAtOffset(offsets, viewTop - overscan),
      end: indexAtOffset(offsets, viewBottom + overscan) + 1,
    },
    count
  )
}

/** 已渲染的行是否还盖得住视口（含 margin 的余量）；列表两端之外没有内容，不算缺口 */
export const coversViewport = (
  offsets: Float64Array,
  range: RowRange,
  viewTop: number,
  viewBottom: number,
  margin = RECOMPUTE_MARGIN
): boolean => {
  const count = offsets.length - 1
  if (count <= 0) {
    return true
  }
  if (range.start >= range.end || range.end > count) {
    return false
  }
  const total = totalHeight(offsets)
  const needTop = Math.max(0, Math.min(viewTop - margin, total))
  const needBottom = Math.max(0, Math.min(viewBottom + margin, total))
  return (offsets[range.start] ?? 0) <= needTop && (offsets[range.end] ?? 0) >= needBottom
}

/** 两个区间的并集（中间有空隙时一并包含）：用于把正在编辑、选中文字的行留在页面里 */
export const unionRange = (a: RowRange, b: RowRange | null): RowRange =>
  b === null || b.start >= b.end
    ? a
    : a.start >= a.end
      ? b
      : { start: Math.min(a.start, b.start), end: Math.max(a.end, b.end) }

/** 为了留住钉住的行，窗口最多放大到这么多行；再远就放手，照常回收 */
export const MAX_PINNED_ROWS = 240

/**
 * 滚动之后的窗口：现有窗口还盖得住视口就原样返回（同一个对象，调用方据此跳过更新），
 * 否则按视口重新计算。pinned 是应当留在页面里的行（正在输入、或被选中文字）：窗口会连同它一起渲染，
 * 除非因此要渲染的行超过 maxPinnedRows。
 */
export const nextRange = (
  offsets: Float64Array,
  current: RowRange,
  viewTop: number,
  viewBottom: number,
  pinned: RowRange | null = null,
  overscan = OVERSCAN,
  margin = RECOMPUTE_MARGIN,
  maxPinnedRows = MAX_PINNED_ROWS
): RowRange => {
  const count = offsets.length - 1
  const needed = rangeForViewport(offsets, viewTop, viewBottom, overscan)
  const withPinned = clampRange(unionRange(needed, pinned), count)
  const keepPinned = pinned !== null && withPinned.end - withPinned.start <= maxPinnedRows
  const pinnedInside = !keepPinned || (pinned.start >= current.start && pinned.end <= current.end)
  // 钉住的行放手之后，窗口不该还撑得那么大
  const limit = keepPinned ? maxPinnedRows : Math.max(48, 3 * (needed.end - needed.start))
  if (
    current.end <= count &&
    pinnedInside &&
    current.end - current.start <= limit &&
    coversViewport(offsets, current, viewTop, viewBottom, margin)
  ) {
    return current
  }
  const next = keepPinned ? withPinned : needed
  return next.start === current.start && next.end === current.end ? current : next
}

/**
 * 新的窗口是否要在这一帧之内换上：已渲染的行连视口本身都盖不住时（拖动滚动条、Home / End、
 * 一下滚得很远），不等下一帧，否则会先露出一帧空白的占位。只是余量不够时照常排队更新。
 */
export const needsImmediateRender = (
  offsets: Float64Array,
  current: RowRange,
  viewTop: number,
  viewBottom: number
): boolean => !coversViewport(offsets, current, viewTop, viewBottom, 0)

/** 离最新的消息有多远时出现「回到最新」：至少半屏，且不少于 200px */
export const showsLatestButton = (distanceFromBottom: number, viewportHeight: number): boolean =>
  distanceFromBottom > Math.max(200, viewportHeight / 2)

/** 刚打开对话、或有新消息时：视口贴着底部 */
export const tailRange = (
  offsets: Float64Array,
  viewportHeight: number,
  overscan = OVERSCAN
): RowRange => {
  const total = totalHeight(offsets)
  return rangeForViewport(offsets, total - viewportHeight, total, overscan)
}

/** 跳到某条消息：让它出现在视口上方约三分之一处，返回要渲染的行与估计的滚动位置（相对第一行顶部） */
export const rangeAround = (
  offsets: Float64Array,
  index: number,
  viewportHeight: number,
  overscan = OVERSCAN
): { range: RowRange; viewTop: number } => {
  const count = offsets.length - 1
  const target = Math.max(0, Math.min(index, count - 1))
  const total = totalHeight(offsets)
  const viewTop = Math.max(
    0,
    Math.min((offsets[target] ?? 0) - viewportHeight / 3, total - viewportHeight)
  )
  const range = rangeForViewport(offsets, viewTop, viewTop + viewportHeight, overscan)
  return { range: unionRange(range, { start: target, end: target + 1 }), viewTop }
}

/** 窗口上方、下方的占位高度 */
export const spacerHeights = (
  offsets: Float64Array,
  range: RowRange
): { top: number; bottom: number } => {
  const count = offsets.length - 1
  const start = Math.max(0, Math.min(range.start, count))
  const end = Math.max(start, Math.min(range.end, count))
  return {
    top: offsets[start] ?? 0,
    bottom: totalHeight(offsets) - (offsets[end] ?? 0),
  }
}

/** 锚点：视口里的一行，以及它的顶部相对视口顶部的位置 */
export type ScrollAnchor = { id: string; top: number }

/** 记下几个锚点：第一行在这次更新里被删掉（删除这一轮、切换版本）时，用下一行 */
export const MAX_ANCHORS = 4

/**
 * 更新前后锚点行移动了多少，滚动位置就补多少：上方的行从估算高度换成真实高度、
 * 上方的图片或代码块撑开，视口里的内容都留在原地。
 * anchors 按从上到下排列，用第一个仍在页面里的；都不在了（切换了版本、被删除）时不校正。
 * topOf 给出一行更新后的顶部（相对视口顶部），不在页面里时为 undefined。
 */
export const anchorCorrection = (
  anchors: readonly ScrollAnchor[],
  topOf: (id: string) => number | undefined
): number => {
  for (const anchor of anchors) {
    const after = topOf(anchor.id)
    if (after !== undefined && Number.isFinite(after)) {
      return after - anchor.top
    }
  }
  return 0
}

/**
 * 页面里的行自己变了高（图片、代码块、消息栏变宽变窄、换了字号）：顶部在视口顶部之上的行变了多少，
 * 滚动位置就补多少，视口里的内容留在原地。跨着视口顶部的那一行也算（它下面的内容不动）。
 * previous 是上次记下的高度（新出现的行没有，不算）；top 是现在的顶部位置，与 viewTop 同一坐标。
 */
export const resizeShift = (
  rows: readonly { previous: number | undefined; height: number; top: number }[],
  viewTop: number
): number => {
  let shift = 0
  for (const row of rows) {
    if (
      row.previous !== undefined &&
      Math.abs(row.previous - row.height) > 0.5 &&
      row.top < viewTop
    ) {
      shift += row.height - row.previous
    }
  }
  return shift
}

/**
 * 从已渲染的行里选锚点：真正露在视口里的行（底边在视口顶部之下、顶边在视口底部之上），最多 max 个。
 * rows 按从上到下排列，top / bottom 相对视口顶部。
 * 视口里一行都没有（拖动滚动条、按 Home 跳到了还没渲染的地方）时返回空：这时用户看到的本来就是
 * 按滚动条位置估出来的内容，不该再按屏幕外的某一行把视口拉回去。
 */
export const pickAnchors = (
  rows: readonly { id: string; top: number; bottom: number }[],
  viewportHeight: number,
  max = MAX_ANCHORS
): ScrollAnchor[] => {
  const anchors: ScrollAnchor[] = []
  for (const row of rows) {
    if (row.top >= viewportHeight || anchors.length >= max) {
      break
    }
    if (row.bottom > 0) {
      anchors.push({ id: row.id, top: row.top })
    }
  }
  return anchors
}

// ---------- 高度估算 ----------

/** 估算一行高度所需的信息 */
export type RowShape = {
  role: 'user' | 'assistant'
  /** 正文的字符数（不含代码块） */
  chars: number
  /** 正文里的换行数 */
  breaks: number
  /** 代码块的总行数 */
  codeLines: number
  /** 代码块的个数 */
  codeBlocks: number
  /** 附件个数 */
  files: number
  /** 这一行上方有时间分隔线、前情提要线，或下方有「角色设定已更新」 */
  dividers: number
}

const FENCE = /```[^\n]*\n([\s\S]*?)(?:```|$)/g

/** 从消息文字得到估算所需的形状 */
export const shapeOfText = (
  role: RowShape['role'],
  text: string,
  files = 0,
  dividers = 0
): RowShape => {
  let codeLines = 0
  let codeBlocks = 0
  const prose = text.replace(FENCE, (_match, body: string) => {
    codeBlocks += 1
    codeLines += body.split('\n').length
    return '\n'
  })
  let breaks = 0
  for (let index = 0; index < prose.length; index += 1) {
    if (prose.charCodeAt(index) === 10) {
      breaks += 1
    }
  }
  return { role, chars: prose.length - breaks, breaks, codeLines, codeBlocks, files, dividers }
}

const LINE_HEIGHT = 26
const CHAR_WIDTH = 15.5

/**
 * 按文字量估一行有多高。width 是消息栏的宽度；scale 是用已量到的行校准出来的系数（见 calibration）。
 * 只求量级正确：真正渲染后会换成量到的高度。
 */
export const estimateRowHeight = (shape: RowShape, width: number, scale = 1): number => {
  const usable = Math.max(160, shape.role === 'user' ? width * 0.7 : width)
  const perLine = Math.max(8, Math.floor(usable / CHAR_WIDTH))
  // 每个换行至少占一行；段落之间的空行已经算在换行数里
  const lines = Math.max(1, Math.ceil(shape.chars / perLine) + shape.breaks)
  const chrome = shape.role === 'user' ? 44 : 88
  const height =
    chrome +
    lines * LINE_HEIGHT +
    shape.codeBlocks * 64 +
    shape.codeLines * 22 +
    shape.files * 64 +
    shape.dividers * 40
  return Math.max(40, Math.round(height * scale))
}

/**
 * 估算的校准系数：已量到的高度之和 ÷ 这些行的估算高度之和。界面的字号、行距、间距变了，
 * 估算会自己跟上。样本太少时不校准，系数限制在合理范围内。
 */
export const calibration = (measuredTotal: number, estimatedTotal: number, samples: number) =>
  samples < 4 || estimatedTotal <= 0 || measuredTotal <= 0
    ? 1
    : Math.max(0.5, Math.min(2, measuredTotal / estimatedTotal))
