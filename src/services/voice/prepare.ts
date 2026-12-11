import type { Nodes } from 'mdast'
import { stripCitationMarks } from '../chat/reply.js'
import { toMdAst } from '../markdown/parse.js'

/**
 * 从回答的正文（Markdown）得到要读出来的文字，并切成一段一段交给声音服务。只做纯计算，没有模型调用。
 *
 * 1. 去掉不该读的：括号里的旁白（与界面上标成旁白的完全一致，见 markdown/narration.ts；角色打开
 *    「括号里的内容也读出来」时去掉括号、保留文字）、*星号里的动作*、引用角标、网址、代码、表格、
 *    Markdown 记号、表情符号，以及思考与工具调用的标签。
 * 2. 按 。！？!?… 与换行分句，再并成每段不超过 36 字的小段。同一对引号里的句子尽量放在同一段。
 *    一句话放不下时先在从句的标点（，、；：—）处切，其次空格，实在没有才在字与字之间硬切——
 *    硬切不会把数字与西文单词切开（3.14、1,000、iPhone15）。没有可读内容的段（只剩标点）不会出现。
 * 3. 段要短：声音服务合成一段的时间大致和它的长度成正比（实测每个字约 0.6–0.9 秒），而且同一把密钥
 *    同一时间只合成一段。36 字约半分钟，排队与请求的超时都在可控范围内；再长的段容易等到超时。
 * 4. 开头的段更短：第一段越短，声音来得越早。第一段只取够读的最少内容（一句，或一句长话开头的从句），
 *    开头两段都不超过 25 字，之后才放开到 36 字。
 *
 * 回答还在流式输出时用同一套规则逐步取出已经写完的句子（nextSpeechChunks）。
 */

export const CHUNK_MAX = 36
/** 开头两段的上限 */
export const FIRST_CHUNK_MAX = 25
/** 第一段至少这么多字：再短的一截（「嗯。」）读出来只有一瞬，后面紧跟着又是等待 */
export const FIRST_CHUNK_MIN = 6

export type SpeechOptions = {
  /** 角色的「括号里的内容也读出来」 */
  readNarration?: boolean
}

/** 被去掉的内容留下的停顿位：两边都是字时换成逗号，挨着标点或行首行尾时直接去掉 */
const PAUSE = '\uE000'

const TERMINATORS = '。！？!?…'
const CLOSERS = '」』”’"\'）)】》〉'
const CLAUSE_MARKS = '，、；：,;:—'
/** 停顿位挨着这些字符时不必再补逗号 */
const PAUSE_NEIGHBOUR = /[\s。！？!?…，、；：,;:.~～—\-「」『』“”‘’"'（）()《》【】]/
const CJK = /[\u3040-\u30FF\u3400-\u9FFF\uF900-\uFAFF]/
const SPEECH = /[\p{L}\p{N}]/u

const URL = /(?:https?:\/\/|www\.)[^\s\uE000<>"'\u3000-\u303F\u4E00-\u9FFF\uFF00-\uFFEF]+/gi
/** 表情符号（含旗帜） */
const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/gu
/** 表情的修饰与看不见的字符：肤色、变体选择符、键帽、零宽字符、旗帜的标签字符 */
const EMOJI_MODIFIERS =
  /\p{Emoji_Modifier}|\u{FE0E}|\u{FE0F}|\u{20E3}|\u{200B}|\u{200C}|\u{200D}|\u{FEFF}|[\u{E0020}-\u{E007F}]/gu

/** 正文里的思考与工具调用标签（多见于本地模型）；没有闭合的一直去到结尾 */
const TAGGED_BLOCK =
  /<(think|thinking|tool_call|tool_calls|tool_response|tool_result|function_call|search)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi

const count = (text: string) => Array.from(text).length

const hasSpeech = (text: string) => SPEECH.test(text)

/** 块级容器：子节点各占一行 */
const BLOCK_CONTAINERS = new Set(['root', 'blockquote', 'list', 'listItem'])
/** 自成一行的块：段落与标题 */
const LINE_BLOCKS = new Set(['paragraph', 'heading'])

/** 语法树里要读的文字：块与块之间换行，去掉的内容留下停顿位 */
const render = (node: Nodes, readNarration: boolean): string => {
  switch (node.type) {
    case 'text':
      return node.value
    case 'narration': {
      if (!readNarration) {
        return PAUSE
      }
      // 读旁白时去掉括号（嵌套的也去掉），自成一句
      const inner = node.value.replace(/[（）()]/g, ' ').trim()
      return inner ? `\n${inner}\n` : PAUSE
    }
    // *星号里的动作*：与括号旁白一样不读；**加粗**是说话时的重音，照常读
    case 'emphasis':
    case 'inlineCode':
    case 'inlineMath':
    case 'image':
      return PAUSE
    case 'break':
      return '\n'
    case 'html':
      return /^<br\s*\/?>$/i.test(node.value.trim()) ? '\n' : ''
    default: {
      // 代码块、公式、分隔线等没有子节点的块，以及整张表格，都不读
      if (!('children' in node) || node.type === 'table') {
        return ''
      }
      const parts = (node.children as Nodes[]).map((child) => render(child, readNarration))
      if (BLOCK_CONTAINERS.has(node.type)) {
        return `\n${parts.join('\n')}\n`
      }
      // 加粗、删除线、链接等行内容器不换行
      return LINE_BLOCKS.has(node.type) ? `\n${parts.join('')}\n` : parts.join('')
    }
  }
}

/** 去掉网址、表情与残留的 Markdown 记号，处理停顿位，整理空白；每行是一句或几句话 */
const tidy = (text: string): string =>
  text
    .replace(URL, '')
    .replace(/‼/g, '！！')
    .replace(/⁉/g, '！？')
    .replace(EMOJI, '')
    .replace(EMOJI_MODIFIERS, '')
    // 没有成对、因而留在正文里的记号
    .replace(/[*`~\\]/g, '')
    .replace(/(?<![A-Za-z0-9])_+|_+(?![A-Za-z0-9])/g, '')
    .replace(/^[ \t]*(?:#{1,6}|>+)[ \t]*/gm, '')
    .replace(/\|/g, ' ')
    .replace(/[ \t\u00A0\u3000]+/g, ' ')
    .replace(/ ?\uE000[ \uE000]*/g, (match, offset: number, whole: string) => {
      const before = whole[offset - 1] ?? '\n'
      const after = whole[offset + match.length] ?? '\n'
      if (PAUSE_NEIGHBOUR.test(before) || PAUSE_NEIGHBOUR.test(after)) {
        return match.includes(' ') && before !== '\n' && after !== '\n' ? ' ' : ''
      }
      return CJK.test(before) ? '，' : ', '
    })
    // 去掉内容后，标点前面可能多出一个空格
    .replace(/ +(?=[。！？…，、；：」』”’）])/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')

const BRACKETS: Record<string, string> = { '（': '）', '(': ')' }

/**
 * 回答还没写完时，结尾处有些内容的含义还没定：只写了左半边的括号（写完才知道是不是旁白）、
 * 落单的星号与反引号、写到一半的引用角标与标签、还没等到分隔行的表格。
 * 从最后一个段落里第一处这样的地方截断，后面的等写完再说——宁可晚一点读，也不把旁白读出来。
 */
const cutUnsettled = (source: string): string => {
  const blockStart = source.lastIndexOf('\n\n') + 1
  const tail = source.slice(blockStart)
  let cut = tail.length
  for (let index = 0; index < cut; index++) {
    const right = BRACKETS[tail[index]]
    if (!right) {
      continue
    }
    let depth = 0
    let close = -1
    for (let scan = index; scan < tail.length; scan++) {
      if (tail[scan] === tail[index]) {
        depth += 1
      } else if (tail[scan] === right && --depth === 0) {
        close = scan
        break
      }
    }
    if (close === -1) {
      cut = index
      break
    }
    index = close
  }
  const settle = (pattern: RegExp) => {
    const match = pattern.exec(tail.slice(0, cut))
    if (match) {
      cut = match.index
    }
  }
  for (const mark of ['*', '`']) {
    const head = tail.slice(0, cut)
    if ((head.split(mark).length - 1) % 2 === 1) {
      cut = head.lastIndexOf(mark)
    }
  }
  settle(/\[(?:c(?:i(?:t(?:a(?:t(?:i(?:o(?:n(?::[^\]\n]{0,24})?)?)?)?)?)?)?)?)?$/)
  settle(/<[a-z/!][^>\n]{0,24}$/i)
  settle(/^[ \t]*\|/m)
  return source.slice(0, blockStart + cut)
}

/**
 * 正文里要读出来的文字：每行一句或几句，不含旁白、代码、网址、表情与 Markdown 记号。
 * streaming 为 true 时正文还没写完，结尾处含义未定的部分先不算（见 cutUnsettled）。
 */
export const toSpeakable = (
  markdown: string,
  { readNarration = false, streaming = false }: SpeechOptions & { streaming?: boolean } = {}
): string => {
  const cleaned = stripCitationMarks(markdown.replace(/\r\n?/g, '\n').replace(TAGGED_BLOCK, ''))
  const source = streaming ? cutUnsettled(cleaned) : cleaned
  if (!source.trim()) {
    return ''
  }
  // 与界面渲染回答时同一套解析与旁白识别：界面上标成旁白的，正是这里不读的
  const ast = toMdAst(source, { sources: undefined, disableLink: true, narration: true })
  return tidy(render(ast, readNarration))
}

/**
 * 一小截文字：一句话，或没有句读的一行。
 * end：mark 以句读结束；line 以换行结束；open 是正文末尾还没写完的半句（只在流式输出时出现）。
 * glued：它和下一截在同一对引号里，尽量不在这里分段；流式输出时等引号关上再交出。
 * joint：它是一句超长的话被硬切出来的前半截，后面紧跟着同一句话的下一截，同样尽量不在这里分段。
 */
type Atom = { text: string; end: 'mark' | 'line' | 'open'; glued: boolean; joint?: boolean }

const isTerminator = (chars: string[], index: number, atOpenEnd: boolean) => {
  const char = chars[index]
  if (TERMINATORS.includes(char)) {
    return true
  }
  // 英文句点：后面是空格才算一句结束（3.14、e.g 不算）；正文还在写时，结尾的句点先不算
  if (char !== '.') {
    return false
  }
  const next = chars[index + 1]
  return next === undefined ? !atOpenEnd : next === ' ' || CLOSERS.includes(next)
}

const toAtoms = (speakable: string, open: boolean): Atom[] => {
  const atoms: Atom[] = []
  const lines = speakable.split('\n')
  lines.forEach((line, lineIndex) => {
    const lastLine = lineIndex === lines.length - 1
    const chars = Array.from(line)
    let start = 0
    for (let index = 0; index < chars.length; ) {
      if (!isTerminator(chars, index, open && lastLine)) {
        index += 1
        continue
      }
      // 连续的句读（？！、……）与紧跟的右引号、右括号都算在这一句里
      let end = index + 1
      while (end < chars.length && (TERMINATORS.includes(chars[end]) || chars[end] === '.')) {
        end += 1
      }
      while (end < chars.length && CLOSERS.includes(chars[end])) {
        end += 1
      }
      while (end < chars.length && chars[end] === ' ') {
        end += 1
      }
      atoms.push({ text: chars.slice(start, end).join(''), end: 'mark', glued: false })
      start = end
      index = end
    }
    if (start < chars.length) {
      atoms.push({
        text: chars.slice(start).join(''),
        end: open && lastLine ? 'open' : 'line',
        glued: false,
      })
    }
  })
  return atoms
}

const QUOTES: Record<string, string> = { '「': '」', '『': '』', '“': '”' }
const QUOTE_CLOSERS = new Set(Object.values(QUOTES))

/**
 * 标出落在同一对引号里的相邻句子。没有配对的左引号：正文写完了就不当引号；
 * 还在写时先当作引号没关（open），等右引号出现或这一段放不下为止。
 */
const glueQuotes = (atoms: Atom[], open: boolean): Atom[] => {
  const stack: { close: string; atom: number }[] = []
  const glue = (from: number, to: number) => {
    for (let index = from; index < to; index++) {
      atoms[index].glued = true
    }
  }
  atoms.forEach((atom, index) => {
    for (const char of atom.text) {
      if (QUOTES[char]) {
        stack.push({ close: QUOTES[char], atom: index })
      } else if (QUOTE_CLOSERS.has(char)) {
        const match = stack.findLastIndex((item) => item.close === char)
        if (match !== -1) {
          glue(stack[match].atom, index)
          stack.length = match
        }
      }
    }
  })
  if (open && stack.length > 0) {
    glue(stack[0].atom, atoms.length)
  }
  return atoms
}

/** 切出来的一截至少这么多字：再短的一截单独请求一次不划算 */
const MIN_PIECE = 6
/** 西文字母与数字：硬切时不从它们中间切开 */
const WORD = /[\p{N}A-Za-z\u00C0-\u024F]/u
/** 夹在两个字母或数字中间时属于同一个词：3.14、1,000、12:30、don't、COVID-19 */
const INNER = /[.,:'’-]/
/** 紧跟前一个字、不能放在一段开头的标点 */
const LEADS = /[，。、；：！？…,.;:!?」』”’）)】》〉%％~～]/
/** 跟着后一个字、不能留在一段末尾的标点 */
const TRAILS = /[「『“‘（(【《〈]/

/**
 * 能不能在 chars[index] 前面切开：不切开数字与西文单词，不把标点和它跟着的字分开。
 * 要看切点前后各两个字，所以还在写的半句只在后面至少还有两个字时才判断（见 splitLong）。
 */
const canCut = (chars: string[], index: number): boolean => {
  const before = chars[index - 1]
  const after = chars[index]
  if (before === undefined || after === undefined || LEADS.test(after) || TRAILS.test(before)) {
    return false
  }
  if (WORD.test(before) && WORD.test(after)) {
    return false
  }
  // 3.|14、1,|000：切点挨着夹在数字中间的标点
  if (INNER.test(before) && WORD.test(after) && WORD.test(chars[index - 2] ?? '')) {
    return false
  }
  return true
}

const clauseEnds = (chars: string[], index: number) =>
  CLAUSE_MARKS.includes(chars[index - 1]) && !CLAUSE_MARKS.includes(chars[index] ?? '')

const spaceEnds = (chars: string[], index: number) => chars[index - 1] === ' '

/**
 * 一句话放不下、要切出不超过 max 字的前半时切在哪里（切在 chars[cut] 前面）：
 * 从句的标点后面最好，其次空格，最后才在字与字之间硬切（canCut）。前半不少于 6 个字；
 * whole（这句话已经写完）时后半也不少于 6 个字，硬切时切在平均分开的位置，免得最后剩下一小截。
 * 整句是一个切不开的长词（极少见）时只能在 max 处切。
 */
const findCut = (chars: string[], max: number, whole: boolean): number => {
  const tailFits = (index: number) => !whole || chars.length - index >= MIN_PIECE
  for (const natural of [clauseEnds, spaceEnds]) {
    for (let index = max; index >= MIN_PIECE; index--) {
      if (natural(chars, index) && tailFits(index) && canCut(chars, index)) {
        return index
      }
    }
  }
  const target = whole ? Math.ceil(chars.length / Math.ceil(chars.length / max)) : max
  const order = [
    ...Array.from({ length: target - MIN_PIECE + 1 }, (_, step) => target - step),
    ...Array.from({ length: max - target }, (_, step) => target + 1 + step),
    ...Array.from({ length: MIN_PIECE - 1 }, (_, step) => MIN_PIECE - 1 - step),
  ]
  return order.find((index) => index >= 1 && canCut(chars, index)) ?? max
}

/**
 * 一句话超过上限时切成几截。whole 为 false 是正文末尾还没写完的半句：后面可能还有字，
 * 至少多出两个字（看得清切点两边）才切，这样切点不会随着后面的字改变。
 */
const splitLong = (text: string, max: number, whole: boolean): string[] => {
  const chars = Array.from(text)
  const pieces: string[] = []
  while (chars.length > max + (whole ? 0 : 1)) {
    pieces.push(chars.splice(0, findCut(chars, max, whole)).join(''))
  }
  if (chars.length > 0) {
    pieces.push(chars.join(''))
  }
  return pieces
}

/** 一截超过 max 字时切下的前半（规则同 findCut）；不必切时返回 null */
const headOf = (text: string, max: number, whole: boolean): string | null => {
  const chars = Array.from(text)
  if (chars.length <= max + (whole ? 0 : 1)) {
    return null
  }
  return chars.slice(0, findCut(chars, max, whole)).join('')
}

/**
 * 一句话开头的从句：最短的、不少于 min 字且不超过 max 字的那一个（后面还要有话可读）。
 * 找不到合适的从句时返回 null。
 */
const clauseHead = (text: string, min: number, max: number): string | null => {
  const chars = Array.from(text)
  for (let index = Math.max(1, min); index <= Math.min(max, chars.length - 1); index++) {
    if (
      clauseEnds(chars, index) &&
      canCut(chars, index) &&
      hasSpeech(chars.slice(index).join(''))
    ) {
      const head = chars.slice(0, index).join('')
      if (hasSpeech(head)) {
        return head
      }
    }
  }
  return null
}

/** 这一截和下一截之间不是分段的好地方 */
const isBound = (atom: Atom) => atom.glued || atom.joint === true

/** 占用的字数：以换行结束的一截并入一段时可能补一个逗号，留出余量 */
const sizeOf = (atom: Atom) => count(atom.text) + (atom.end === 'line' ? 2 : 0)

/**
 * 第一段：只取够读的最少内容，让声音尽早开始。
 * - 遇到比较长的一句（超过 12 字），只取它开头的从句——这一句还没写完也可以。
 * - 否则一句一句地取，凑够 6 个字、且不在引号中间就停；一对引号里的话放得下（25 字以内）就带完整。
 *   正文已经写完、后面只剩不到 6 个字时一并带上。
 * - 第一句超过 25 字又没有合适的从句：在空格处或字与字之间切出不超过 25 字的开头（见 findCut）。
 * 返回要交出的几截、用掉了几截，以及被切开的那一截剩下的后半；现在还不能交（太短、引号没关、
 * 半句没写完，而正文还在写）时返回 null。
 */
const takeOpening = (
  atoms: Atom[],
  final: boolean
): { group: Atom[]; used: number; rest: Atom | null } | null => {
  const group: Atom[] = []
  let chars = 0
  let total = 0
  for (let index = 0; index < atoms.length; index++) {
    const atom = atoms[index]
    const room = FIRST_CHUNK_MAX - total
    const split = (head: string) => ({
      group: [...group, { text: head, end: 'mark' as const, glued: false }],
      used: index,
      rest: { ...atom, text: atom.text.slice(head.length) },
    })
    if (count(atom.text) > FIRST_CHUNK_MIN * 2) {
      const head = clauseHead(atom.text, Math.max(2, FIRST_CHUNK_MIN - chars), room)
      if (head) {
        return split(head)
      }
    }
    if (group.length === 0) {
      const head = headOf(atom.text, FIRST_CHUNK_MAX, atom.end !== 'open')
      if (head) {
        return split(head)
      }
    }
    if (atom.end === 'open') {
      break
    }
    // 放不下了：已经取的这些就是第一段
    if (group.length > 0 && sizeOf(atom) > room) {
      return { group, used: index, rest: null }
    }
    group.push(atom)
    chars += count(atom.text.trim())
    total += sizeOf(atom)
    if (chars >= FIRST_CHUNK_MIN && !atom.glued) {
      // 正文已经写完、后面只剩一点零头（不到 6 个字）且放得下：一并带上，不为它单独请求一次
      const tail = atoms.slice(index + 1)
      const tailSize = tail.reduce((sum, item) => sum + sizeOf(item), 0)
      const tailChars = tail.reduce((sum, item) => sum + count(item.text.trim()), 0)
      return final && tailChars < FIRST_CHUNK_MIN && total + tailSize <= FIRST_CHUNK_MAX
        ? { group: [...group, ...tail], used: atoms.length, rest: null }
        : { group, used: index + 1, rest: null }
    }
  }
  return final && group.length > 0 ? { group, used: group.length, rest: null } : null
}

/** 把几截并成一段：一行结束处没有标点的补一个逗号，读起来有停顿 */
const joinAtoms = (atoms: Atom[]): string => {
  let text = ''
  atoms.forEach((atom, index) => {
    text += atom.text
    if (index < atoms.length - 1 && atom.end === 'line') {
      text = text.trimEnd()
      const last = text.at(-1) ?? ''
      if (!PAUSE_NEIGHBOUR.test(last)) {
        text += CJK.test(last) ? '，' : ', '
      }
    }
  })
  return text.replace(/\s+/g, ' ').trim()
}

/** 已经交给声音服务的进度：consumed 是可读文字里已经用掉的字符数，chunks 是已经交出的段数 */
export type SpeechProgress = { consumed: number; chunks: number }

export const SPEECH_START: SpeechProgress = { consumed: 0, chunks: 0 }

/**
 * 从目前为止的正文里，取出新写完、可以交给声音服务的小段。
 * - final：正文已经写完，剩下的全部交出。
 * - eager：此刻没有在合成的段，写完一句就交一句；否则最后一段先攒着，凑满 36 字或正文写完再交
 *   （同一时间只合成一段，攒成整段更省）。第一段总是尽早交出（见 takeOpening）。
 * 返回新的小段与更新后的进度；同样的正文与进度总是得到同样的结果。
 */
export const nextSpeechChunks = (
  markdown: string,
  progress: SpeechProgress,
  {
    readNarration = false,
    final = false,
    eager = false,
  }: SpeechOptions & {
    final?: boolean
    eager?: boolean
  } = {}
): { chunks: string[]; progress: SpeechProgress } => {
  const speakable = toSpeakable(markdown, { readNarration, streaming: !final })
  const pending: Atom[] = []
  let offset = 0
  for (const atom of glueQuotes(toAtoms(speakable, !final), !final)) {
    const end = offset + atom.text.length
    if (end > progress.consumed) {
      // 上一次只交出了这一截的前半（第一段在从句处切开）时，接着读后半
      const text =
        offset >= progress.consumed ? atom.text : atom.text.slice(progress.consumed - offset)
      const pieces = splitLong(text, CHUNK_MAX, atom.end !== 'open')
      pieces.forEach((piece, index) =>
        pending.push(
          index < pieces.length - 1
            ? { text: piece, end: 'mark', glued: atom.glued, joint: true }
            : { ...atom, text: piece }
        )
      )
    }
    offset = end
  }

  const chunks: string[] = []
  let { consumed, chunks: emitted } = progress
  const emit = (text: string, length: number) => {
    consumed += length
    if (hasSpeech(text)) {
      chunks.push(text)
      emitted += 1
    }
  }
  const complete = pending.findIndex((atom) => atom.end === 'open')
  let ready = complete === -1 ? pending.length : complete
  const lengthOf = (group: Atom[]) => group.reduce((sum, atom) => sum + atom.text.length, 0)
  let index = 0
  for (;;) {
    if (emitted === 0) {
      const opening = index < pending.length ? takeOpening(pending.slice(index), final) : null
      if (!opening) {
        break
      }
      emit(joinAtoms(opening.group), lengthOf(opening.group))
      index += opening.used
      if (opening.rest) {
        pending[index] = opening.rest
      }
      continue
    }
    if (index >= ready) {
      break
    }
    const limit = emitted < 2 ? FIRST_CHUNK_MAX : CHUNK_MAX
    // 第二段也要短：这一截放不下时先切出前半，后半留到下一段
    const head = emitted < 2 ? headOf(pending[index].text, limit, true) : null
    if (head) {
      const atom = pending[index]
      pending.splice(
        index,
        1,
        { text: head, end: 'mark', glued: atom.glued, joint: true },
        { ...atom, text: atom.text.slice(head.length) }
      )
      ready += 1
    }
    let taken = 1
    let total = sizeOf(pending[index])
    while (index + taken < ready && total + sizeOf(pending[index + taken]) <= limit) {
      total += sizeOf(pending[index + taken])
      taken += 1
    }
    if (index + taken === ready && !final) {
      // 这一段后面还可能接着写：有空位才现在交出；引号还没关时再等等
      if (!eager || pending[index + taken - 1].glued) {
        break
      }
    } else if (index + taken < ready && isBound(pending[index + taken - 1])) {
      // 断在引号（或一句话）中间：往前找一个更好的句子边界，找不到才在这里断
      for (let shorter = taken - 1; shorter >= 1; shorter--) {
        if (!isBound(pending[index + shorter - 1])) {
          taken = shorter
          break
        }
      }
    }
    const group = pending.slice(index, index + taken)
    emit(joinAtoms(group), lengthOf(group))
    index += taken
  }
  return { chunks, progress: { consumed, chunks: emitted } }
}

/** 一条写完的回答要读的全部小段；没有可读内容时为空数组（界面据此隐藏朗读按钮） */
export const prepareSpeech = (markdown: string, options: SpeechOptions = {}): string[] =>
  nextSpeechChunks(markdown, SPEECH_START, { ...options, final: true }).chunks

/**
 * 试听用：只取开头的一两句（不超过 max 字），并成一段——试听只向声音服务请求一次，
 * 不必把整段话都合成一遍。没有可读内容时为空数组。
 */
export const previewChunks = (text: string, max = 40): string[] => {
  const picked: string[] = []
  let total = 0
  for (const chunk of prepareSpeech(text)) {
    if (picked.length > 0 && total + count(chunk) > max) {
      break
    }
    picked.push(chunk)
    total += count(chunk)
  }
  return picked.length > 0 ? [picked.join('')] : []
}
