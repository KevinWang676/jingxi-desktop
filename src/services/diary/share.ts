/**
 * 分享卡片的排版，只做计算：折行、每一块放在哪里、整张卡片多高。
 * 画在画布上的部分在 components/diary/shareCanvas.ts；量字宽的函数由它传进来，所以这里可以单独测试。
 * 卡片上只有这一篇日记本身：日期、心情、标题、正文、署名，加上小鲸鱼标志和「AI 生成」的标记。
 */

export type Measure = (text: string) => number

/** 不能出现在行首的标点（行首禁则）：遇到时挤到上一行的末尾 */
const NO_LINE_START = '，。、；：？！）」』》】”’…—,.;:?!)]}'
/** 不能留在行末的标点（行末禁则）：遇到时连同后一个字换到下一行 */
const NO_LINE_END = '（「『《【“‘([{'

/** 拆成排版的最小单位：一个汉字、一个标点，或一整个英文单词 / 一串数字（不从中间断开） */
const tokens = (text: string): string[] => text.match(/[A-Za-z0-9'’.-]+|\s+|[^]/gu) ?? []

/**
 * 把一段文字按宽度折成若干行。汉字可以在任意两个字之间断开，但句号、逗号这类标点不放在行首，
 * 前引号、前括号不留在行末；英文单词和数字不从中间断开（一个词比一行还长时除外）。
 */
export const wrapLine = (text: string, maxWidth: number, measure: Measure): string[] => {
  const lines: string[] = []
  let current = ''
  const push = () => {
    lines.push(current.trimEnd())
    current = ''
  }
  for (const token of tokens(text.trim())) {
    if (current === '' && /^\s+$/.test(token)) {
      continue
    }
    if (measure(current + token) <= maxWidth) {
      current += token
      continue
    }
    if (current === '') {
      // 一个比整行还宽的词（很长的网址之类）：按字符硬断
      for (const char of token) {
        if (current && measure(current + char) > maxWidth) {
          push()
        }
        current += char
      }
      continue
    }
    if (NO_LINE_START.includes(token)) {
      // 标点挤在上一行末尾，宁可略微出格也不让它掉到行首
      current += token
      continue
    }
    const last = [...current].at(-1) ?? ''
    if (NO_LINE_END.includes(last) && [...current].length > 1) {
      // 前引号带到下一行
      current = [...current].slice(0, -1).join('')
      push()
      current = last + token
      continue
    }
    push()
    if (!/^\s+$/.test(token)) {
      // 新的一行从这个词开始；它自己就比一行宽时同样硬断
      for (const char of token) {
        if (current && measure(current + char) > maxWidth) {
          push()
        }
        current += char
      }
    }
  }
  if (current.trim()) {
    push()
  }
  return lines
}

/** 正文按段折行：每段的行各自成组，段首缩进两个字由画的时候处理 */
export const wrapParagraphs = (
  body: string,
  maxWidth: number,
  measure: Measure,
  /** 段首缩进占的宽度：第一行可用的宽度要减去它 */
  indent = 0
): string[][] =>
  body
    .split('\n')
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => {
      if (indent <= 0) {
        return wrapLine(paragraph, maxWidth, measure)
      }
      // 第一行短一截：先按短的宽度折出第一行，剩下的按整行宽度折
      const [first = ''] = wrapLine(paragraph, maxWidth - indent, measure)
      const rest = paragraph.slice(first.length).trim()
      return rest ? [first, ...wrapLine(rest, maxWidth, measure)] : [first]
    })

export const CARD = {
  width: 1080,
  padding: 96,
  /** 顶部到日期基线 */
  top: 150,
  dateSize: 50,
  metaSize: 26,
  metaGap: 52,
  ruleGap: 44,
  titleSize: 44,
  titleLine: 64,
  titleGap: 30,
  bodySize: 38,
  /** 与日记页一样：行高约两倍字号，段与段之间不空行（靠段首缩进分段），每行下面的格线因此等距 */
  bodyLine: 72,
  paragraphGap: 0,
  signatureGap: 56,
  signatureSize: 34,
  footerGap: 96,
  footerHeight: 56,
  bottom: 88,
  /** 太长的日记不让卡片无限变高：超过这么多行就截断并加省略号 */
  maxBodyLines: 34,
} as const

export type CardLayout = {
  width: number
  height: number
  /** 各块第一行文字的基线位置（y） */
  dateY: number
  metaY: number
  ruleY: number
  /** 没有标题时为 undefined */
  titleY?: number
  titleLines: string[]
  /** 正文每一行：文字、基线位置、是否段首（缩进） */
  body: { text: string; y: number; first: boolean }[]
  signatureY: number
  footerY: number
  /** 正文被截断了 */
  truncated: boolean
}

/**
 * 算出卡片上每一块的位置与整张卡片的高度。titleLines 与 paragraphs 是已经折好行的文字。
 */
export const layoutCard = (input: { titleLines: string[]; paragraphs: string[][] }): CardLayout => {
  const dateY = CARD.top
  const metaY = dateY + CARD.metaGap
  const ruleY = metaY + CARD.ruleGap
  let y = ruleY + CARD.ruleGap
  const titleLines = input.titleLines.slice(0, 2)
  const titleY = titleLines.length > 0 ? y + CARD.titleSize : undefined
  if (titleY !== undefined) {
    y = titleY + (titleLines.length - 1) * CARD.titleLine + CARD.titleGap
  }
  const body: CardLayout['body'] = []
  let truncated = false
  let count = 0
  for (const [index, lines] of input.paragraphs.entries()) {
    if (truncated) {
      break
    }
    if (index > 0) {
      y += CARD.paragraphGap
    }
    for (const [lineIndex, text] of lines.entries()) {
      if (count >= CARD.maxBodyLines) {
        truncated = true
        break
      }
      y += CARD.bodyLine
      body.push({ text, y, first: lineIndex === 0 })
      count += 1
    }
  }
  const total = input.paragraphs.reduce((sum, lines) => sum + lines.length, 0)
  if (total > count) {
    truncated = true
  }
  if (truncated && body.length > 0) {
    const last = body[body.length - 1]
    last.text = `${[...last.text].slice(0, -1).join('')}…`
  }
  const signatureY = y + CARD.signatureGap + CARD.signatureSize
  const footerY = signatureY + CARD.footerGap
  return {
    width: CARD.width,
    height: footerY + CARD.footerHeight + CARD.bottom,
    dateY,
    metaY,
    ruleY,
    ...(titleY === undefined ? {} : { titleY }),
    titleLines,
    body,
    signatureY,
    footerY,
    truncated,
  }
}
