import { displayDate, entryMeta } from '../../services/diary/calendar.js'
import { MOOD_GLYPHS, moodColorVar } from '../../services/diary/moods.js'
import { CARD, layoutCard, wrapLine, wrapParagraphs } from '../../services/diary/share.js'
import { MOOD_LABELS, type DiaryEntry } from '../../services/diary/types.js'

/**
 * 把一篇日记画成一张图片（PNG）。在页面进程里用画布画，不依赖任何库；字体、纸色与墨色都取自日记页，
 * 所以卡片和页面上看到的是同一种样子。排版的计算在 services/diary/share.ts。
 * 卡片上只有这一篇日记本身：日期、心情、标题、正文、署名，以及小鲸鱼标志和「AI 生成」的标记。
 */

/** 与旁白、日记正文同一组楷体（theme.css 的 --jx-font-kai，含随应用附带的霞鹜文楷） */
const KAI =
  "'LXGW WenKai', 'LXGW WenKai Screen', 'Kaiti SC', 'STKaiti', 'KaiTi', 'KaiTi_GB2312', 'Songti SC', serif"
const SANS =
  "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei UI', 'Microsoft YaHei', sans-serif"

/**
 * 卡片的纸与墨：固定用日记页浅色的那一组（theme.css 的 --jx-page 与 --jx-page-ink），
 * 不随界面的深浅色变化——同一篇日记无论什么时候分享，都是同一张纸。
 */
const PAPER = {
  paper: '#f6f1e7',
  ink: '#1f2430',
  soft: '#535a67',
  rule: 'rgba(31, 36, 48, 0.09)',
  ruleStrong: 'rgba(31, 36, 48, 0.15)',
}

/** 鲸鱼标志的图形，与 AppLogo 相同（1024 画布上的坐标） */
const WHALE =
  'M792 560 C792 668 694 738 560 738 C450 738 370 706 318 648 C278 602 258 540 252 478 C212 476 178 456 160 420 C198 412 230 422 254 436 C258 402 282 370 318 350 C320 392 308 430 294 462 C296 498 318 520 346 520 C384 520 404 452 452 408 C492 372 538 358 586 358 C706 358 792 448 792 560 Z'
const STAR_BIG =
  'M600 178 C608 232 624 248 678 256 C624 264 608 280 600 334 C592 280 576 264 522 256 C576 248 592 232 600 178 Z'
const STAR_SMALL =
  'M698 142 C702 166 709 173 733 177 C709 181 702 188 698 212 C694 188 687 181 663 177 C687 173 694 166 698 142 Z'

const drawWhaleMark = (ctx: CanvasRenderingContext2D, x: number, y: number, size: number) => {
  const scale = size / 824
  ctx.save()
  ctx.translate(x - 100 * scale, y - 100 * scale)
  ctx.scale(scale, scale)
  const gradient = ctx.createLinearGradient(224, 100, 800, 924)
  gradient.addColorStop(0, '#4E8FFF')
  gradient.addColorStop(0.55, '#3B5BF5')
  gradient.addColorStop(1, '#4A3BD6')
  ctx.fillStyle = gradient
  ctx.beginPath()
  ctx.roundRect(100, 100, 824, 824, 186)
  ctx.fill()
  ctx.translate(28, 56)
  ctx.fillStyle = '#ffffff'
  ctx.fill(new Path2D(WHALE))
  ctx.fillStyle = '#24308C'
  ctx.beginPath()
  ctx.arc(668, 512, 25, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = '#24308C'
  ctx.lineWidth = 13
  ctx.lineCap = 'round'
  ctx.stroke(new Path2D('M700 586 C720 604 750 604 770 584'))
  ctx.fillStyle = '#FFD25E'
  ctx.fill(new Path2D(STAR_BIG))
  ctx.fillStyle = '#FFE7A3'
  ctx.fill(new Path2D(STAR_SMALL))
  ctx.restore()
}

/**
 * 心情的颜色从页面上取（日记那一页纸挂着 .jx-light，取到的是纸上那一组）：
 * 变量的值可能是别的变量，所以借一个临时元素让浏览器算出来。纸与墨是上面的固定值。
 */
const readColors = (root: HTMLElement, moodVar: string) => {
  const probe = document.createElement('span')
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none'
  root.append(probe)
  const read = (value: string, fallback: string) => {
    probe.style.color = ''
    probe.style.color = value
    return probe.style.color ? getComputedStyle(probe).color : fallback
  }
  const colors = { ...PAPER, mood: read(`var(${moodVar})`, '#3f7fa8') }
  probe.remove()
  return colors
}

export type ShareCardLabels = {
  /** 「—— 鲸喜」 */
  signature: string
  /** 「鲸喜日记」 */
  brand: string
  /** 「AI 生成」 */
  aiMark: string
}

export const renderShareCard = async (
  entry: DiaryEntry,
  options: {
    root: HTMLElement
    zh: boolean
    labels: ShareCardLabels
    /** 故事里的角色：不印现实的节气、节日和农历（见 entryMeta） */
    story?: boolean
  }
): Promise<Blob> => {
  const { root, zh, labels, story = false } = options
  // 楷体如果是网页字体，等它就绪再量字宽；没有这款字体时浏览器按回退顺序选用，同样能画
  await Promise.all([
    document.fonts.load(`${CARD.bodySize}px ${KAI}`, entry.body.slice(0, 40)).catch(() => []),
    document.fonts.ready,
  ])
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('Canvas is unavailable')
  }
  const fonts = {
    // 楷体没有粗体：日期与标题只放大，不加粗
    date: `${CARD.dateSize}px ${KAI}`,
    meta: `${CARD.metaSize}px ${SANS}`,
    title: `${CARD.titleSize}px ${KAI}`,
    body: `${CARD.bodySize}px ${KAI}`,
    signature: `${CARD.signatureSize}px ${KAI}`,
    brand: `500 26px ${SANS}`,
    ai: `22px ${SANS}`,
  }
  const inner = CARD.width - CARD.padding * 2
  const measureWith = (font: string) => (text: string) => {
    ctx.font = font
    return ctx.measureText(text).width
  }
  const indent = CARD.bodySize * 2
  const layout = layoutCard({
    titleLines: entry.title ? wrapLine(entry.title, inner, measureWith(fonts.title)) : [],
    paragraphs: wrapParagraphs(entry.body, inner, measureWith(fonts.body), indent),
  })
  // 设置画布尺寸会清空画布与状态：先定尺寸再画
  canvas.width = layout.width
  canvas.height = layout.height
  const colors = readColors(root, moodColorVar(entry.mood))
  const left = CARD.padding
  const right = CARD.width - CARD.padding

  ctx.fillStyle = colors.paper
  ctx.fillRect(0, 0, layout.width, layout.height)
  // 左缘一道淡淡的装订线，和日记页上的那一页一样
  ctx.fillStyle = colors.rule
  ctx.fillRect(34, 0, 2, layout.height)

  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  ctx.fillStyle = colors.ink
  ctx.font = fonts.date
  ctx.fillText(displayDate(entry.date, zh), left, layout.dateY)

  // 心情：右上角，图形在前、名字在后，和日记页上的排法一样（≈ 平静）
  const glyph = 46
  const moodLabel = MOOD_LABELS[entry.mood][zh ? 'zh' : 'en']
  ctx.font = fonts.meta
  const labelWidth = ctx.measureText(moodLabel).width
  ctx.save()
  ctx.translate(right - labelWidth - 14 - glyph, layout.dateY - glyph + 6)
  ctx.scale(glyph / 24, glyph / 24)
  ctx.strokeStyle = colors.mood
  ctx.lineWidth = 1.6
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.stroke(new Path2D(MOOD_GLYPHS[entry.mood]))
  ctx.restore()
  ctx.font = fonts.meta
  ctx.fillStyle = colors.soft
  ctx.textAlign = 'right'
  ctx.fillText(moodLabel, right, layout.dateY - 8)

  ctx.textAlign = 'left'
  const { meta: parts, lunar } = entryMeta(entry, { zh, story })
  const meta = [...parts, lunar].filter(Boolean).join(' · ')
  ctx.fillText(meta, left, layout.metaY)

  ctx.strokeStyle = colors.ruleStrong
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(left, layout.ruleY)
  ctx.lineTo(right, layout.ruleY)
  ctx.stroke()

  // 正文每一行下面一道格线，像本子上的横格（与页面上的格线同色）
  const ruleBelow = Math.round((CARD.bodyLine - CARD.bodySize) / 2) + 6
  ctx.fillStyle = colors.rule
  for (const line of layout.body) {
    ctx.fillRect(left, line.y + ruleBelow, right - left, 2)
  }

  ctx.fillStyle = colors.ink
  if (layout.titleY !== undefined) {
    ctx.font = fonts.title
    layout.titleLines.forEach((line, index) =>
      ctx.fillText(line, left, (layout.titleY as number) + index * CARD.titleLine)
    )
  }
  ctx.font = fonts.body
  for (const line of layout.body) {
    ctx.fillText(line.text, left + (line.first ? indent : 0), line.y)
  }

  ctx.font = fonts.signature
  ctx.fillStyle = colors.soft
  ctx.textAlign = 'right'
  ctx.fillText(labels.signature, right, layout.signatureY)

  // 页脚：小鲸鱼标志与产品名在左，「AI 生成」的标记在右
  drawWhaleMark(ctx, left, layout.footerY, CARD.footerHeight)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.font = fonts.brand
  ctx.fillStyle = colors.soft
  ctx.fillText(
    labels.brand,
    left + CARD.footerHeight + 18,
    layout.footerY + CARD.footerHeight / 2 + 1
  )
  ctx.font = fonts.ai
  const markWidth = ctx.measureText(labels.aiMark).width + 36
  const markHeight = 40
  const markY = layout.footerY + (CARD.footerHeight - markHeight) / 2
  ctx.strokeStyle = colors.soft
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.roundRect(right - markWidth, markY, markWidth, markHeight, markHeight / 2)
  ctx.stroke()
  ctx.textAlign = 'center'
  ctx.fillText(labels.aiMark, right - markWidth / 2, markY + markHeight / 2 + 1)

  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Cannot encode image'))),
      'image/png'
    )
  )
}
