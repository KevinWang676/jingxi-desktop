const pad = (value: number) => String(value).padStart(2, '0')

/**
 * 附在提问开头的发送时间，如 [2026-12-04 周五 21:35]。
 * 时间写在消息里而不是系统提示词里：系统提示词因此在整个对话中保持不变，服务端可以一直复用前缀缓存。
 */
export const formatStamp = (time: number, zh: boolean) => {
  const date = new Date(time)
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const weekday = zh
    ? `周${'日一二三四五六'[date.getDay()]}`
    : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getDay()]
  return zh ? `[${day} ${weekday} ${clock}]` : `[${weekday}, ${day} ${clock}]`
}

/** 应用附在提问开头的时间标记（中英两种格式，与 formatStamp 对应） */
const STAMP = String.raw`\[(?:\d{4}-\d{2}-\d{2} 周[日一二三四五六]|(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat), \d{4}-\d{2}-\d{2}) \d{2}:\d{2}\]`
/** 方括号里的日期，可带星期或时刻，如 [2026-12-04]、[2026-12-04 周五]、[Fri, 2026-12-04] */
const DATE = String.raw`\[(?:(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat), )?\d{4}-\d{2}-\d{2}(?: 周[日一二三四五六])?(?: \d{2}:\d{2})?\]`
/**
 * 模型偶尔把上下文里的元信息当作出处，像 [citation:N] 那样附在句末：提问开头的时间标记，
 * 或记忆条目前的记录日期（如「…面试就在眼前了吧？[2026-12-04] 我记得…」）。
 * 时间标记在任何位置都去掉；其余方括号里的日期（可带星期或时刻）只在紧跟汉字或句读之后（引用角标的位置）去掉，
 * 行首的日期（如日记格式）与代码里的日期保留。
 */
const ECHO = new RegExp(
  String.raw`${STAMP}[ \t]*|(?<=[\p{Script=Han}。！？；，、…）」』”!?.;,])${DATE}[ \t]*`,
  'gu'
)
/** 结尾可能是时间标记（还没写完，或刚写完、后面的空格还没到）：先扣住，等后面的字到了再判断 */
const PENDING = /\[[\d\-A-Za-z周日一二三四五六 ,:]{0,24}\]?[ \t]*$/

/** 去掉回答里照抄的时间标记与记录日期；before 是这段文字之前紧挨着的一个字，用来判断日期是否在句中 */
export const stripStampEchoes = (text: string, before = '') => {
  const lead = before === '[' ? '' : before
  return (lead + text).replace(ECHO, '').slice(lead.length)
}

/** 流式正文的过滤器：push 返回可以显示的部分，可能是标记开头的结尾先扣住；结束时 flush 取出剩余部分 */
export const createEchoFilter = () => {
  let held = ''
  let last = ''
  const out = (text: string) => {
    const clean = stripStampEchoes(text, last)
    if (clean) {
      last = clean.at(-1) ?? last
    }
    return clean
  }
  return {
    push(text: string): string {
      const joined = held + text
      const cut = joined.search(PENDING)
      held = cut === -1 ? '' : joined.slice(cut)
      return out(cut === -1 ? joined : joined.slice(0, cut))
    },
    flush(): string {
      const rest = held
      held = ''
      return out(rest)
    },
  }
}
