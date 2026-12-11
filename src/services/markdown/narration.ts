import type { Node as MdAstNode, Nodes, Parent, Root, Text } from 'mdast'

/**
 * 旁白：角色把动作、神态、心理与环境写在括号里（见提示词里的「写法」）。
 * 这里把正文里的括号段落标成单独的节点，界面用楷体和次要的颜色显示，对白与旁白一眼分开。
 *
 * 在语法树上做，而不是对原文做替换：代码块、行内代码与链接里的括号天然不受影响。
 * - 全角括号（…）：一律视为旁白。
 * - 半角括号 (…)：只有出现在一句话的开头或结尾才算——句中的 f(x)、Python (3.12) 不是旁白。
 */

/** 正文里的一段旁白，value 含两端的括号 */
export interface NarrationNode extends MdAstNode {
  type: 'narration'
  value: string
}

declare module 'mdast' {
  interface RootContentMap {
    narration: NarrationNode
  }

  interface PhrasingContentMap {
    narration: NarrationNode
  }
}

/** 一句话结束的地方：句读、引号、另一段旁白的右括号，以及行首 */
const SENTENCE_END = /[。！？!?…~～，,；;：:"”’」』）)\n]$/
const SENTENCE_START = /^[。！？!?…~～，,；;"“‘「『（(\n]/

const PAIRS: Record<string, string> = { '（': '）', '(': ')' }

/** 从 open 位置的左括号找到配对的右括号（同一种括号可以嵌套）；找不到时返回 -1 */
const findClose = (text: string, open: number): number => {
  const left = text[open]
  const right = PAIRS[left]
  let depth = 0
  for (let index = open; index < text.length; index++) {
    if (text[index] === left) {
      depth += 1
    } else if (text[index] === right) {
      depth -= 1
      if (depth === 0) {
        return index
      }
    }
  }
  return -1
}

export type NarrationEdges = {
  /** 这段文字的开头就是一行的开头（前面没有紧挨着的行内代码、加粗等） */
  start?: boolean
  /** 这段文字的结尾就是一行的结尾 */
  end?: boolean
  /**
   * 这段文字在段落末尾：回答还在流式输出时，只写了左半边的全角括号先按旁白显示，
   * 等右括号到了也不会忽然变样。
   */
  openEnded?: boolean
}

/** 把一段文字切成正文与旁白。edges 说明这段文字的两端是不是一行的两端，缺省都是。 */
export const splitNarration = (
  text: string,
  { start = true, end = true, openEnded = false }: NarrationEdges = {}
): { narration: boolean; value: string }[] => {
  const parts: { narration: boolean; value: string }[] = []
  let plain = ''
  const push = (narration: boolean, value: string) => {
    if (value) {
      parts.push({ narration, value })
    }
  }
  for (let index = 0; index < text.length; ) {
    const char = text[index]
    if (!(char in PAIRS)) {
      plain += char
      index += 1
      continue
    }
    let close = findClose(text, index)
    if (close === -1 && char === '（' && openEnded) {
      close = text.length - 1
    }
    const before = text.slice(0, index).trimEnd()
    const after = close === -1 ? '' : text.slice(close + 1).trimStart()
    const atBoundary =
      (before === '' ? start : SENTENCE_END.test(before)) ||
      // 紧跟着前一个字的换行也算行首
      /\n\s*$/.test(text.slice(0, index)) ||
      (after === '' ? end : SENTENCE_START.test(after)) ||
      /^\s*\n/.test(text.slice(close + 1))
    // 空括号、以及句中的半角括号，照原样留在正文里
    if (close === -1 || close === index + 1 || (char === '(' && !atBoundary)) {
      plain += char
      index += 1
      continue
    }
    push(false, plain)
    plain = ''
    push(true, text.slice(index, close + 1))
    index = close + 1
  }
  push(false, plain)
  return parts
}

/** 这些节点里的文字不找旁白：链接的文字、标题、表格 */
const SKIP = new Set(['link', 'linkReference', 'heading', 'table'])

/**
 * 把语法树里的旁白标出来（原地修改）。只处理段落、强调等容器里的文字节点；
 * 代码块与行内代码不是文字节点，链接、标题与表格整个跳过。
 */
export const markNarration = (ast: Root): Root => {
  const visit = (node: Nodes, lastInBlock: boolean) => {
    if (!('children' in node) || SKIP.has(node.type)) {
      return
    }
    const parent = node as Parent
    const children: Nodes[] = []
    parent.children.forEach((child, index) => {
      const last = index === parent.children.length - 1
      if (child.type !== 'text') {
        visit(child, last)
        children.push(child)
        return
      }
      // 文字的一端紧挨着行内代码、加粗等节点时，那一端不是句子的边界（如 `f`(x)）
      const previous = parent.children[index - 1]?.type
      const next = parent.children[index + 1]?.type
      const edges = {
        start: previous === undefined || previous === 'break',
        end: next === undefined || next === 'break',
        // 只有段落的最后一段文字才可能是「还没写完的旁白」
        openEnded: last && lastInBlock && parent.type === 'paragraph',
      }
      for (const part of splitNarration((child as Text).value, edges)) {
        children.push(
          part.narration
            ? ({ type: 'narration', value: part.value } satisfies NarrationNode)
            : ({ type: 'text', value: part.value } satisfies Text)
        )
      }
    })
    parent.children = children as Parent['children']
  }
  visit(ast, true)
  return ast
}
