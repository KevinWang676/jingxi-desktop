/**
 * 流式输出时新到的文字淡入：一段文字每次变长，新增的那一截记成一个「新鲜段」，在界面上单独包一层做淡入，
 * 过了淡入时长就并回前面的普通文字。更新来得比淡入快时，几段各自继续自己的淡入，不会被打断。
 * 这里只做纯计算。
 */

/** 淡入时长（毫秒），与 markdown.css 里 .ds-markdown-fresh 的动画一致 */
export const FRESH_MS = 320

/** 最多同时跟踪的新鲜段：再多说明更新极快，最早的几段直接并回正文 */
const MAX_SEGMENTS = 6

export type FreshSegment = {
  /** 这一段在文字里的起始位置 */
  start: number
  /** 这一段出现的时间 */
  at: number
}

/**
 * 文字从 previous 变成 next 后的新鲜段列表。
 * 不是在末尾追加（前面的内容被改写了）时清空：整段直接显示，不做淡入。
 */
export const trackFresh = (
  previous: string,
  next: string,
  segments: readonly FreshSegment[],
  now: number
): FreshSegment[] => {
  if (!next.startsWith(previous)) {
    return []
  }
  const alive = segments.filter(
    (segment) => now - segment.at < FRESH_MS && segment.start < next.length
  )
  if (next.length > previous.length) {
    alive.push({ start: previous.length, at: now })
  }
  return alive.slice(-MAX_SEGMENTS)
}

export type FreshPiece = { text: string; start: number; fresh: boolean }

/** 按新鲜段把文字切开：最前面是已经稳定的部分，之后每个新鲜段一片 */
export const splitFresh = (text: string, segments: readonly FreshSegment[]): FreshPiece[] => {
  const starts = segments
    .map((segment) => segment.start)
    .filter((start) => start >= 0 && start < text.length)
  if (starts.length === 0) {
    return [{ text, start: 0, fresh: false }]
  }
  const pieces: FreshPiece[] = []
  const first = starts[0] ?? 0
  if (first > 0) {
    pieces.push({ text: text.slice(0, first), start: 0, fresh: false })
  }
  starts.forEach((start, index) => {
    const end = starts[index + 1] ?? text.length
    if (end > start) {
      pieces.push({ text: text.slice(start, end), start, fresh: true })
    }
  })
  return pieces
}
