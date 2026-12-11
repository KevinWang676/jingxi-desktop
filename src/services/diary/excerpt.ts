import { daysBetween } from '../daily/days.js'
import type { DiaryEntry } from './types.js'

/**
 * 从一篇日记里取一句话：欢迎页上露出的那一行，以及「回应这篇」时角色引的那一句。只做纯计算。
 */

/** 按句号、问号、感叹号、省略号断句，标点跟着前一句；引号里的句子不拆开 */
export const sentencesOf = (body: string): string[] => {
  const sentences: string[] = []
  let current = ''
  let depth = 0
  const flush = () => {
    const text = current.trim()
    if (text) {
      sentences.push(text)
    }
    current = ''
  }
  const chars = [...body]
  chars.forEach((char, index) => {
    if (char === '\n') {
      flush()
      depth = 0
      return
    }
    current += char
    if ('「『“'.includes(char)) {
      depth += 1
    } else if ('」』”'.includes(char)) {
      depth = Math.max(0, depth - 1)
    }
    const next = chars[index + 1] ?? ''
    // 连着的标点（「？！」「……」）和紧跟的后引号算在同一句里
    const stop = /[。！？!?…]/.test(char) || (char === '.' && (next === '' || /\s/.test(next)))
    if (depth === 0 && stop && !/[。！？!?…」』”]/.test(next)) {
      flush()
    }
  })
  flush()
  return sentences
}

const clip = (text: string, max: number) => {
  const chars = [...text]
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text
}

export const QUOTE_MAX = 60

/**
 * 「回应这篇」时引的那一句：优先挑写到「你」的句子（那是角色想对用户说的话），没有就用第一句。太长的截短。
 */
export const quoteOf = (entry: Pick<DiaryEntry, 'body'>): string => {
  const sentences = sentencesOf(entry.body)
  const fits = (sentence: string) => [...sentence].length >= 6 && [...sentence].length <= QUOTE_MAX
  const pick =
    sentences.find((sentence) => /你|\byou\b/i.test(sentence) && fits(sentence)) ??
    sentences.find(fits) ??
    sentences[0] ??
    entry.body.trim()
  return clip(pick, QUOTE_MAX)
}

/** 欢迎页上的那一行：日记开头的一句，太长的截短 */
export const teaserOf = (entry: Pick<DiaryEntry, 'body'>, max = 46): string =>
  clip(sentencesOf(entry.body)[0] ?? entry.body.trim(), max)

/**
 * 「回应这篇」打开的新对话里，角色先说的那句话：「昨天的日记里我写了：『…』」。
 * today 是此刻所在的那一天（按 4 点的日界），据此说「今天」「昨天」还是具体的日期。
 */
export const replyOpening = (
  entry: Pick<DiaryEntry, 'body' | 'date'>,
  today: string,
  zh = true
): string => {
  const gap = daysBetween(entry.date, today)
  const [, month, date] = entry.date.split('-').map(Number)
  const quote = quoteOf(entry)
  if (zh) {
    const when =
      gap === 0 ? '今天' : gap === 1 ? '昨天' : gap === 2 ? '前天' : `${month} 月 ${date} 日`
    return `${when}的日记里我写了：『${quote}』`
  }
  const when =
    gap === 0 ? "today's diary" : gap === 1 ? "yesterday's diary" : `my diary for ${month}/${date}`
  return `In ${when} I wrote: "${quote}"`
}
