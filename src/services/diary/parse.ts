import {
  MAX_BODY,
  MAX_HOOK_CHARS,
  MAX_HOOKS,
  MAX_THREAD_CHARS,
  MAX_THREADS,
  MAX_TITLE,
  MAX_WEATHER,
  toMood,
  type Mood,
} from './types.js'

/**
 * 读模型写回来的日记。输出没有格式约束，所以这里尽量宽容地读：代码块围栏、前后的说明文字、
 * 字符串里没转义的换行、结尾多出来的逗号都能修；读出来之后再严格地查——太短、太长、
 * 写成了列表、出现了不该出现的词，这一次就不算数（调用方重试一次，再不行就跳过这一天）。
 */

export type DiaryDraft = {
  title?: string
  body: string
  mood: Mood
  weather?: string
  hooks: string[]
  threads: string[]
}

/** 为什么这次输出不能用：只用于日志与测试 */
export type DraftProblem =
  | 'unreadable'
  | 'empty'
  | 'short'
  | 'long'
  | 'list'
  | 'meta'
  | 'guilt'
  | 'english'
  | 'ask'
  /** 开头和最近的某一篇几乎一样（由写日记的流程判断，见 echoesOpening） */
  | 'repeat'

/** 正文至少要有这么多字才像一篇日记；提示词要求 150–400 字，这里留出余地 */
export const MIN_BODY_CHARS = 80
export const MAX_BODY_CHARS = 700
/** 英文日记按字符数算：大约 60 到 420 个单词 */
const MIN_BODY_CHARS_EN = 300
const MAX_BODY_CHARS_EN = 2600

/**
 * 修一修常见的 JSON 毛病：字符串里直接写了换行或制表符（应当转义）、对象或数组结尾多了一个逗号。
 * 只在字符串内外的状态之间逐字走一遍，不猜结构。
 */
export const repairJson = (text: string): string => {
  let out = ''
  let inString = false
  let escaped = false
  for (const char of text) {
    if (inString) {
      if (escaped) {
        escaped = false
        out += char
      } else if (char === '\\') {
        escaped = true
        out += char
      } else if (char === '"') {
        inString = false
        out += char
      } else if (char === '\n') {
        out += '\\n'
      } else if (char === '\r') {
        // 丢掉
      } else if (char === '\t') {
        out += '\\t'
      } else {
        out += char
      }
    } else {
      if (char === '"') {
        inString = true
      }
      out += char
    }
  }
  return out.replace(/,(\s*[}\]])/g, '$1')
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** 从输出里取出 JSON 对象：去掉思考块与代码块围栏，取第一个 { 到最后一个 }；直接解析不了时修一次再试 */
export const extractObject = (output: string): Record<string, unknown> | undefined => {
  const text = output.replace(/<think>[\s\S]*?<\/think>/gi, '')
  const start = text.indexOf('{')
  const last = text.lastIndexOf('}')
  if (start === -1 || last <= start) {
    return undefined
  }
  const slice = text.slice(start, last + 1)
  for (const candidate of [slice, repairJson(slice)]) {
    try {
      const value: unknown = JSON.parse(candidate)
      if (isRecord(value)) {
        return value
      }
    } catch {
      // 换下一种读法
    }
  }
  return undefined
}

const oneLine = (value: unknown, max: number): string =>
  typeof value === 'string' ? [...value.replace(/\s+/g, ' ').trim()].slice(0, max).join('') : ''

/** 书名号、引号包着的标题只留里面的字 */
const cleanTitle = (value: unknown): string =>
  oneLine(value, MAX_TITLE * 3)
    .replace(/^[《「『“"']+|[》」』”"']+$/g, '')
    .trim()

/** 正文：统一换行，去掉每段开头的空白和首尾的引号，段与段之间只留一个换行 */
const cleanBody = (value: unknown): string =>
  typeof value === 'string'
    ? value
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .join('\n')
        .slice(0, MAX_BODY)
    : ''

const lines = (
  value: unknown,
  max: number,
  chars: number,
  keep: (item: string) => boolean = () => true
): string[] =>
  (Array.isArray(value) ? value : typeof value === 'string' ? [value] : [])
    .map((item) => oneLine(item, chars * 2).replace(/^[-•·\d.、\s]+/, ''))
    .filter((item) => item.length > 0 && [...item].length <= chars && keep(item))
    .slice(0, max)

/**
 * 话头会在之后某一次新对话里原样成为角色的第一句话，可能是明天，也可能是三天后。
 * 说「昨天」「今晚」「睡醒了吗」的那一句，到那时多半已经不对了：这样的话头不要（日记照常保存）。
 */
const STALE_HOOK =
  /昨天|昨晚|昨夜|前天|今天|今晚|今日|今夜|今早|明天|明晚|明早|后天|刚才|睡醒|早安|晚安|\b(?:yesterday|today|tonight|tomorrow|this (?:morning|evening)|last night|good (?:morning|night))\b/i

export const isLastingHook = (hook: string): boolean => !STALE_HOOK.test(hook)

/** 标题、列表、加粗：日记是一段话，不是文档 */
const LIST_LINE = /^(?:#{1,6}\s|[-*•]\s|\d+[.、)]\s?|[一二三四五六七八九十]+、)/
/** 把幕后的事写了出来：提示词、记录、搜索…… */
const META =
  /提示词|系统提示|记忆记录|记录显示|根据(?:我的)?(?:记忆|记录|资料|材料)|搜索结果|搜索了|搜了一下|作为(?:一个|一名)?\s*AI|AI\s*(?:系统|助手|模型)|语言模型|<[^>]{1,12}>|system prompt|as an ai\b|language model|search results?/i
/** 让用户内疚的话：想念可以，索取不行 */
const GUILT =
  /你(?:今天|昨天|这几天|好几天|很久|一直)?(?:都)?没(?:有)?(?:来|出现|找我|理我|上线)[^。！？\n]{0,12}(?:难过|伤心|失落|孤单|寂寞|委屈|生气)|等了你(?:一|整|好)|you (?:did not|didn'?t) (?:come|show up)[^.!?\n]{0,30}(?:sad|lonely|hurt)|waited (?:for you )?all day/i

/**
 * 向用户要回音：「记得回来告诉我」「我在这里等你」。语气再温柔也是在索取（想念但不索取）；
 * 想问的话该放进话头，下次见面时角色自己开口。提示词里说了，内置模型还是常在结尾写上这么一句。
 */
const ASK =
  /(?:回来|回头)(?:再)?(?:告诉|跟|和|讲给|说给)我|记得(?:要)?(?:来)?(?:告诉|跟|和|找)我|等(?:着)?你(?:的)?(?:回音|消息|好消息)|等(?:着)?你.{0,2}回来|(?:在这里|在这儿|在这|在浅海里?)(?:一直)?等(?:着)?你|\b(?:come back and tell me|let me know how|tell me how it (?:goes|went)|i(?:'ll| will) be (?:right )?here waiting|waiting for you to come back)\b/i

const cjkCount = (text: string) => (text.match(/[一-鿿]/g) ?? []).length
/** 连着的英文单词（不含全大写的缩写与专有名词常见的单个词）：中文日记里夹了英文句子或网络用语 */
const englishRuns = (text: string) => (text.match(/[a-z]{3,}(?:\s+[a-z]{2,}){1,}/g) ?? []).length
/** 中文里常夹的英文网络用语：内置模型偶尔会带出来（offer、deadline、get 到是实测里最常见的几个） */
const SLANG =
  /(?<![A-Za-z])(?:emo|yyds|vibe|vibes|chill|lowkey|low-key|cringe|slay|bro|awsl|xswl|nbcs|respect|freestyle|mood|offer|deadline|ddl|get|flag|plan)(?![A-Za-z])/i

/** 第一句（不到一句时取开头的 40 个字） */
const openingOf = (body: string): string => {
  const first = /^[^。！？!?…\n]*[。！？!?…]?/.exec(body.trim())?.[0] ?? ''
  return [...first].slice(0, 40).join('')
}

/** 两段文字里最长的一段相同的汉字（标点、空白不算）有几个字 */
const sharedRun = (a: string, b: string): number => {
  const x = a.match(/[一-鿿]/g) ?? []
  const y = b.match(/[一-鿿]/g) ?? []
  let best = 0
  let previous = new Array<number>(y.length + 1).fill(0)
  for (let i = 1; i <= x.length; i++) {
    const current = new Array<number>(y.length + 1).fill(0)
    for (let j = 1; j <= y.length; j++) {
      if (x[i - 1] === y[j - 1]) {
        current[j] = previous[j - 1] + 1
        best = Math.max(best, current[j])
      }
    }
    previous = current
  }
  return best
}

/** 开头撞上了：第一句里有连着六个字和最近某一篇的头两句一样（「浅海里静悄悄的」连着两天打头） */
export const ECHO_CHARS = 6

/**
 * 这一篇的开头是不是在重复最近的某一篇。提示词里说了换个开头，内置模型还是常常连着几天用同一句起笔；
 * 英文日记不查（按汉字比较）。
 */
export const echoesOpening = (body: string, recent: string[]): boolean => {
  const opening = openingOf(body)
  return recent.some((earlier) => {
    const [first = '', second = ''] = earlier.trim().split(/(?<=[。！？!?…])/)
    return sharedRun(opening, `${first}${second}`) >= ECHO_CHARS
  })
}

/**
 * 检查一篇草稿能不能用；能用时返回 undefined。
 * 长度按语言分别算：中文数汉字，英文数字符。
 */
export const draftProblem = (draft: DiaryDraft, zh: boolean): DraftProblem | undefined => {
  const { body } = draft
  if (!body.trim()) {
    return 'empty'
  }
  const size = zh ? cjkCount(body) : body.length
  if (size < (zh ? MIN_BODY_CHARS : MIN_BODY_CHARS_EN)) {
    return 'short'
  }
  if (size > (zh ? MAX_BODY_CHARS : MAX_BODY_CHARS_EN)) {
    return 'long'
  }
  if (body.split('\n').filter((line) => LIST_LINE.test(line)).length >= 2 || /\*\*/.test(body)) {
    return 'list'
  }
  if (META.test(body) || draft.hooks.some((hook) => META.test(hook))) {
    return 'meta'
  }
  if (GUILT.test(body) || draft.hooks.some((hook) => GUILT.test(hook))) {
    return 'guilt'
  }
  if (zh && (englishRuns(body) > 0 || SLANG.test(body))) {
    return 'english'
  }
  if (ASK.test(body)) {
    return 'ask'
  }
  return undefined
}

/**
 * 解析并检查模型的输出。读不出来或不合要求时返回 problem；可用时返回整理好的草稿。
 * 标题超长就不要标题（而不是截成半句）；心情对不上八种之一时用默认值。
 */
export const parseDraft = (
  output: string,
  zh: boolean
): { draft: DiaryDraft; problem?: undefined } | { draft?: undefined; problem: DraftProblem } => {
  const raw = extractObject(output)
  if (!raw) {
    return { problem: 'unreadable' }
  }
  const title = cleanTitle(raw.title)
  const weather = oneLine(raw.weather, MAX_WEATHER * 2)
  const draft: DiaryDraft = {
    ...(title && [...title].length <= (zh ? MAX_TITLE : MAX_TITLE * 4) ? { title } : {}),
    body: cleanBody(raw.body),
    mood: toMood(raw.mood),
    ...(weather && [...weather].length <= (zh ? MAX_WEATHER : MAX_WEATHER * 2) ? { weather } : {}),
    // 夹了英文用语的话头同样不要：它会原样成为聊天里的第一句
    hooks: lines(
      raw.hooks,
      MAX_HOOKS,
      zh ? MAX_HOOK_CHARS : MAX_HOOK_CHARS * 3,
      (hook) => isLastingHook(hook) && !(zh && SLANG.test(hook))
    ),
    threads: lines(raw.threads, MAX_THREADS, zh ? MAX_THREAD_CHARS : MAX_THREAD_CHARS * 3),
  }
  const problem = draftProblem(draft, zh)
  return problem ? { problem } : { draft }
}
