/**
 * 不少本地模型把思考过程写在正文开头的 <think>…</think> 里。
 * 这里按流式分片把它拆成「思考」与「正文」两路；标签可能被切在两个分片之间。
 */

export type SplitPart = { type: 'text' | 'thinking'; text: string }

const OPEN = '<think>'
const CLOSE = '</think>'

/** text 末尾有多少个字符可能是 tag 的开头 */
const partialTail = (text: string, tag: string) => {
  for (let size = Math.min(text.length, tag.length - 1); size > 0; size--) {
    if (tag.startsWith(text.slice(-size))) {
      return size
    }
  }
  return 0
}

export class ThinkSplitter {
  private state: 'start' | 'thinking' | 'text' = 'start'
  private buffer = ''
  /** 标签之后紧跟的空白不属于内容；空白可能落在后面的分片里，所以记成状态 */
  private trimming = false

  private emit(parts: SplitPart[], type: SplitPart['type'], value: string) {
    const text = this.trimming ? value.trimStart() : value
    if (text) {
      this.trimming = false
      parts.push({ type, text })
    }
  }

  push(chunk: string): SplitPart[] {
    const parts: SplitPart[] = []
    this.buffer += chunk
    if (this.state === 'start') {
      const trimmed = this.buffer.trimStart()
      if (trimmed.startsWith(OPEN)) {
        this.state = 'thinking'
        this.trimming = true
        this.buffer = trimmed.slice(OPEN.length)
      } else if (OPEN.startsWith(trimmed)) {
        // 还不足以判断是不是标签，等下一个分片
        return parts
      } else {
        this.state = 'text'
      }
    }
    if (this.state === 'thinking') {
      const end = this.buffer.indexOf(CLOSE)
      if (end === -1) {
        const keep = partialTail(this.buffer, CLOSE)
        const text = this.buffer.slice(0, this.buffer.length - keep)
        this.buffer = this.buffer.slice(this.buffer.length - keep)
        this.emit(parts, 'thinking', text)
        return parts
      }
      this.emit(parts, 'thinking', this.buffer.slice(0, end))
      this.buffer = this.buffer.slice(end + CLOSE.length)
      this.state = 'text'
      this.trimming = true
    }
    this.emit(parts, 'text', this.buffer)
    this.buffer = ''
    return parts
  }

  /** 流结束：把还没输出的内容按当前状态交出去 */
  flush(): SplitPart[] {
    const parts: SplitPart[] = []
    this.emit(parts, this.state === 'thinking' ? 'thinking' : 'text', this.buffer)
    this.buffer = ''
    return parts
  }
}
