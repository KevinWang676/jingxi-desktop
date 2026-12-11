/**
 * 从模型输出里读出 JSON 对象。内置模型的 JSON 输出没有语法约束，实际会遇到：
 * 前后的说明文字与代码块围栏、字符串里没转义的引号与换行、结尾多余的逗号、写到一半被截断。
 * 这里逐个字符扫描第一个对象，边扫边修；顶层字段写完一个就能取出一个——
 * 流式生成时，档案据此一段段地出现在界面上。
 */

export type JsonScan = {
  /** 已经完整写出的顶层字段，按出现的顺序 */
  fields: Record<string, unknown>
  /** 对象是否已经配平闭合；为 false 表示输出还没写完，或被截断 */
  complete: boolean
}

const isSpace = (char: string) => char === ' ' || char === '\n' || char === '\r' || char === '\t'

const ESCAPES: Record<string, string> = { '\n': '\\n', '\r': '\\r', '\t': '\\t' }

/** 值可以由这些字符开头：字符串、对象、数组、数字、true / false / null */
const VALUE_START = /["{[\-\dtfn]/

/**
 * 扫描输出里的第一个 JSON 对象。final 为 false 表示输出还在继续（流式）：
 * 结尾处还无法判断的内容先不算，等后面的字到了再说。找不到对象时返回 null。
 */
export const scanJson = (output: string, final = true): JsonScan | null => {
  const text = output.replace(/^\s*<think>[\s\S]*?<\/think>/i, '')
  const start = text.indexOf('{')
  if (start === -1) {
    return null
  }
  const fields: Record<string, unknown> = {}
  /** 外层到内层的容器；第一个是要读的对象本身 */
  const stack: string[] = ['{']
  /** 当前顶层成员已经整理好的文字：冒号之前是键，之后是值 */
  let buffer = ''
  let key: string | null = null
  let inString = false
  /** 正在读的字符串是不是对象的键 */
  let stringIsKey = false
  /** 字符串之外，上一个有意义的字符 */
  let previous = '{'

  const flush = () => {
    const raw = buffer.trim()
    if (key !== null && raw) {
      try {
        fields[key] = JSON.parse(raw)
      } catch {
        // 这个字段修不好就丢掉，其余字段照常使用
      }
    }
    buffer = ''
    key = null
  }

  /** 从 index 起跳过空白后的第一个字符的位置；到头了返回 -1 */
  const skip = (index: number) => {
    let at = index
    while (at < text.length && isSpace(text[at])) {
      at += 1
    }
    return at < text.length ? at : -1
  }

  /**
   * 字符串里遇到的引号是不是它的结尾：模型常在字符串里直接写引号而不转义。
   * 键的结尾后面是冒号；值的结尾后面是逗号（逗号之后是下一个键或下一个值）或右括号。
   * 返回 null 表示输出还没写到能判断的地方。
   */
  const closesString = (index: number): boolean | null => {
    const next = skip(index + 1)
    if (next === -1) {
      return final ? true : null
    }
    const char = text[next]
    if (stringIsKey) {
      return char === ':'
    }
    if (char === '}' || char === ']') {
      return true
    }
    if (char !== ',') {
      return false
    }
    const after = skip(next + 1)
    if (after === -1) {
      return final ? true : null
    }
    return stack.at(-1) === '{' ? text[after] === '"' : VALUE_START.test(text[after])
  }

  for (let index = start + 1; index < text.length; index++) {
    const char = text[index]
    if (inString) {
      if (char === '\\') {
        if (index + 1 >= text.length) {
          break
        }
        buffer += char + text[index + 1]
        index += 1
      } else if (char === '"') {
        const closes = closesString(index)
        if (closes === null) {
          break
        }
        if (closes) {
          inString = false
          buffer += char
          previous = '"'
        } else {
          buffer += '\\"'
        }
      } else if (char < ' ') {
        buffer += ESCAPES[char] ?? ''
      } else {
        buffer += char
      }
      continue
    }
    if (isSpace(char)) {
      continue
    }
    if (char === '"') {
      inString = true
      stringIsKey = stack.at(-1) === '{' && (previous === '{' || previous === ',')
      buffer += char
      continue
    }
    if (char === '{' || char === '[') {
      stack.push(char)
      buffer += char
    } else if (char === '}' || char === ']') {
      // 结尾多余的逗号
      buffer = buffer.replace(/,$/, '')
      stack.pop()
      if (stack.length === 0) {
        flush()
        return { fields, complete: true }
      }
      buffer += char
    } else if (char === ',' && stack.length === 1) {
      flush()
    } else if (char === ':' && stack.length === 1 && key === null) {
      try {
        const parsed: unknown = JSON.parse(buffer.trim())
        key = typeof parsed === 'string' ? parsed : null
      } catch {
        key = null
      }
      buffer = ''
    } else {
      buffer += char
    }
    previous = char
  }
  return { fields, complete: false }
}

/**
 * 取出模型输出里的第一个 JSON 对象。输出被截断时返回已经写完的字段（由调用方判断够不够用）；
 * 没有对象，或一个字段都读不出来时返回 null。
 */
export const extractJsonObject = (output: string): Record<string, unknown> | null => {
  const scan = scanJson(output, true)
  return scan && (scan.complete || Object.keys(scan.fields).length > 0) ? scan.fields : null
}

/**
 * 按预期的字段名把模型的输出读成对象。先照常扫描；预期的字段没有读到时，再到原文里找「"字段名":」从那里单独读一次——
 * 模型多写了一个右括号、或某个字符串里的引号把后面的内容吞了进去时，后面的字段因此还能救回来。
 * 一个字段都读不出来时返回 null。
 */
export const extractFields = (
  output: string,
  keys: readonly string[]
): Record<string, unknown> | null => {
  const text = output.replace(/^\s*<think>[\s\S]*?<\/think>/i, '')
  const fields: Record<string, unknown> = { ...scanJson(text, true)?.fields }
  for (const key of keys) {
    if (fields[key] !== undefined) {
      continue
    }
    // 取第一次出现的地方：同名的键可能在后面的嵌套对象里再次出现
    const at = text.search(new RegExp(`"${key}"\\s*:`))
    const value = at === -1 ? undefined : scanJson(`{${text.slice(at)}`, true)?.fields[key]
    if (value !== undefined) {
      fields[key] = value
    }
  }
  return Object.keys(fields).length > 0 ? fields : null
}
