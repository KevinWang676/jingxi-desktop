const pad = (value: number, length = 2): string => String(value).padStart(length, '0')

const toDate = (value: string | number | Date): Date | null => {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

export const formatDate = (
  value: string | number | Date,
  separator: '/' | '-' = '-'
): string | null => {
  const date = toDate(value)
  if (!date) {
    return null
  }
  return [pad(date.getFullYear(), 4), pad(date.getMonth() + 1), pad(date.getDate())].join(separator)
}

export const monthKey = (value: string | number | Date): string | null => {
  const date = toDate(value)
  return date ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}` : null
}

/** 计数用千分位：20000 写成 20,000（中英文界面都用逗号分组） */
export const formatCount = (value: number): string => value.toLocaleString('en-US')

/**
 * 给人看的日期（不是文件名里的那种）：今天、昨天；今年的写「12 月 11 日」，更早的带上年份。
 * 英文界面写作 today、yesterday、Dec 11、Dec 11, 2025（用在句子中间，小写）。
 */
export const formatDay = (
  value: string | number | Date,
  zh: boolean,
  now: number = Date.now()
): string | null => {
  const date = toDate(value)
  if (!date) {
    return null
  }
  const day = new Date(date).setHours(0, 0, 0, 0)
  const today = new Date(now).setHours(0, 0, 0, 0)
  const days = Math.round((today - day) / 86_400_000)
  if (days === 0) {
    return zh ? '今天' : 'today'
  }
  if (days === 1) {
    return zh ? '昨天' : 'yesterday'
  }
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  if (zh) {
    const monthDay = `${date.getMonth() + 1} 月 ${date.getDate()} 日`
    return sameYear ? monthDay : `${date.getFullYear()} 年 ${monthDay}`
  }
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  })
}

/** 一个小句在这里结束：全角的逗号、句号、问号等（连同紧跟的后引号、后括号）之后，且后面不再是标点 */
const CLAUSE_END = /(?<=[，。！？；：、…][」』”’）》】]*)(?![」』”’）》】，。！？；：、…])/u
const HAN = /[\u3400-\u9fff]/u

/**
 * 把一句中文按小句切开，供大号的问候语逐句排版：折行只落在标点后面，不会把「电脑」拆在两行。
 * 不含汉字的文字原样返回一段（英文本来就在空格处折行）。
 */
export const splitClauses = (text: string): string[] =>
  HAN.test(text) ? text.split(CLAUSE_END).filter(Boolean) : text ? [text] : []
