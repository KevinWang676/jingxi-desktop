import type { CharacterMode } from '../characters/types.js'
import { dayOf, daysBetween } from '../daily/days.js'
import { isStatus, MEMORY_KINDS, type Lang, type MemoryItem, type MemoryKind } from './core.js'

/**
 * 写进系统提示词的记忆段落（第 4 层）：角色看得到的全部记忆，加上怎么用它的六条说明。
 * 不做检索——角色能看到的都在这里，所以每条必须简短。
 *
 * 这段文字按对话取快照（见 store.ts）：一段对话进行期间逐字不变，服务端的前缀缓存才能一直复用。
 * 因此「三天前」这样的说法只在取快照的那一刻计算一次；当前时间不写在这里，而是附在每条提问开头。
 * 条目前面不再写记录日期：内置模型会把它像引用一样抄进回答里。要紧的日期写在句子里。
 * 只有说了有一阵子的近况（「最近在学吉他」）在句末注明是什么时候的情况（「上个月的情况」）：
 * 角色才不会把两个月前的「最近」当成现在。这也是按快照时刻算的，对话进行期间逐字不变。
 */

export type MemoryView = {
  /** 「关于你」里这个角色看得到的；被隔离的角色为空 */
  shared: MemoryItem[]
  /** 只属于这个角色的 */
  own: MemoryItem[]
  /** 和这个角色最近几次聊天的摘要（不含当前这段），at 是那次聊天的时间 */
  recent: { text: string; at: number }[]
}

export type MemoryPromptOptions = {
  lang: Lang
  mode: CharacterMode
  /** 自动记忆是否开着 */
  auto: boolean
  /** 取快照的时刻：相对日期按它计算 */
  now: number
  /** 无痕聊天：照常读取记忆，但这段对话不会被记住 */
  incognito?: boolean
}

export const KIND_LABELS: Record<Lang, Record<MemoryKind, string>> = {
  zh: {
    basic: '基本情况',
    preference: '喜好',
    people: '人与事',
    plan: '近况与计划',
    manner: '相处方式',
    bond: '约定与回忆',
    story: '故事进展',
  },
  en: {
    basic: 'Basics',
    preference: 'Likes and dislikes',
    people: 'People and events',
    plan: 'Recent and planned',
    manner: 'How to treat them',
    bond: 'Promises and shared moments',
    story: 'Story so far',
  },
}

const ZH_DIGITS = ['零', '一', '两', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二']

/**
 * 那次聊天离现在多久，用朋友之间的说法（「昨天」「三天前」「上周」）。按 4 点的日界计算：凌晨的聊天算前一天。
 */
export const relativeDay = (at: number, now: number, lang: Lang): string => {
  const days = Math.max(0, daysBetween(dayOf(at), dayOf(now)))
  const zh = lang === 'zh'
  if (days === 0) {
    return zh ? '今天早些时候' : 'Earlier today'
  }
  if (days === 1) {
    return zh ? '昨天' : 'Yesterday'
  }
  if (days === 2) {
    return zh ? '前天' : '2 days ago'
  }
  if (days < 7) {
    return zh ? `${ZH_DIGITS[days]}天前` : `${days} days ago`
  }
  if (days < 14) {
    return zh ? '上周' : 'Last week'
  }
  if (days < 30) {
    const weeks = Math.floor(days / 7)
    return zh ? `${ZH_DIGITS[weeks]}周前` : `${weeks} weeks ago`
  }
  if (days < 60) {
    return zh ? '上个月' : 'Last month'
  }
  if (days < 365) {
    const months = Math.floor(days / 30)
    return zh ? `${ZH_DIGITS[months]}个月前` : `${months} months ago`
  }
  return zh ? '一年多以前' : 'Over a year ago'
}

/** 近况说了这么多天之后，注明是什么时候的情况 */
const STATUS_NOTE_DAYS = 14

/** 「（上个月的情况）」：近况说了有一阵子时注明；最近说的不注 */
const statusNote = (item: MemoryItem, now: number, lang: Lang): string => {
  if (!isStatus(item) || daysBetween(dayOf(item.updatedAt), dayOf(now)) < STATUS_NOTE_DAYS) {
    return ''
  }
  const when = relativeDay(item.updatedAt, now, lang)
  return lang === 'zh' ? `（${when}的情况）` : ` (as of ${when.toLowerCase()})`
}

/** 按类别分组列出；待确认与敏感的条目各带一个标记，用法写在段落开头的说明里 */
const listByKind = (items: MemoryItem[], lang: Lang, now: number): string => {
  const zh = lang === 'zh'
  // 用户在记忆页里亲手写的条目常常用第一人称（「我喜欢下雨天」）：注明这个“我”是用户，免得角色当成自己
  const firstPerson = (item: MemoryItem) =>
    item.origin === 'user' && (zh ? /我/.test(item.text) : /\b(I|my|me)\b/i.test(item.text))
  const line = (item: MemoryItem) =>
    `- ${item.text}${
      firstPerson(item)
        ? zh
          ? '（用户自己写的，“我”指用户）'
          : ' (written by the user; "I" means the user)'
        : ''
    }${statusNote(item, now, lang)}${item.status === 'unsure' ? (zh ? '（可能已过时）' : ' (may be out of date)') : ''}${
      item.sensitive ? (zh ? '（敏感）' : ' (sensitive)') : ''
    }`
  const groups = MEMORY_KINDS.map((kind) => ({
    label: KIND_LABELS[lang][kind],
    items: items.filter((item) => item.kind === kind),
  }))
  const other = items.filter((item) => item.kind === undefined)
  if (other.length > 0) {
    groups.push({ label: zh ? '其他' : 'Other', items: other })
  }
  const filled = groups.filter((group) => group.items.length > 0)
  // 全都没有分类（刚从旧版本迁移来）时不必写「其他」
  if (filled.length === 1 && other.length > 0) {
    return other.map(line).join('\n')
  }
  return filled
    .map((group) => `${group.label}${zh ? '：' : ':'}\n${group.items.map(line).join('\n')}`)
    .join('\n')
}

const savingNote = ({ lang, auto, incognito }: MemoryPromptOptions): string => {
  const zh = lang === 'zh'
  if (incognito) {
    return zh
      ? '这段对话是无痕聊天，不会留下任何记忆：用户要你记住什么时，如实告诉对方这段对话不会被记住。'
      : 'This is an incognito chat and nothing from it will be remembered: if the user asks you to remember something, tell them honestly that this chat leaves no memory.'
  }
  return auto
    ? zh
      ? '对话里值得记住的新内容之后会自动保存；用户要你记住或忘记某件事时，直接答应即可。'
      : 'New things worth remembering are saved automatically afterwards; when the user asks you to remember or forget something, just agree.'
    : zh
      ? '自动记忆已被用户关闭：用户希望你记住某件事时，请告诉对方可以在「记忆」页里手动添加。'
      : 'The user has turned off automatic memory: if they want you to remember something, tell them they can add it on the Memory page.'
}

const GUIDE: Record<Lang, Record<CharacterMode, string>> = {
  zh: {
    companion: `你有跨对话的长期记忆，下面是你记得的事。怎么用：
1. 像老朋友那样用：相关的时候自然地体现出来。不要逐条复述，不说“根据我的记忆”“记录显示”，也不交代是从哪里、听谁说的。
2. 不必每条回复都用上，大多数回复一条都用不着。
3. 记着的计划或约定，日子到了或刚过去，就在合适的时候问一句后来怎么样，只问一次。
4. 记忆和用户此刻说的不一致时，以用户现在说的为准。
5. 标着「可能已过时」的不要当成确定的事；标着「敏感」的要体贴对待，用户没提就不要主动提起。
6. 用户问你记得什么，就用你自己的口吻如实回答。`,
    story: `下面是你和用户在这个故事里已经一起经历的事，只属于你们。怎么用：
1. 把它当作你自己记得的经过，相关的时候自然地体现出来。不要逐条复述，不提“记忆”“记录”。
2. 不必每条回复都用上。
3. 和用户此刻说的不一致时，以现在说的为准；标着「可能已过时」的不要当成确定的事。
4. 标着「敏感」的要体贴对待，用户没提就不要主动提起。
5. 用户问你记得什么，就用你自己的口吻如实回答。`,
  },
  en: {
    companion: `You have long-term memory across conversations. Below is what you remember. How to use it:
1. Use it the way an old friend would: let it show when relevant. Do not recite it, do not say "according to my memory" or "my records show", and never say where or from whom you learned something.
2. Do not work a memory into every reply. Most replies need none.
3. When a remembered plan or promise has reached its day or just passed it, ask how it went when the moment is right, once.
4. If memory and what the user says now disagree, trust what the user says now.
5. Do not treat items marked "may be out of date" as certain. Be considerate with items marked "sensitive" and do not raise them first.
6. If the user asks what you remember, answer honestly in your own voice.`,
    story: `Below is what you and the user have already been through together in this story. It belongs to the two of you. How to use it:
1. Treat it as what you yourself remember and let it show when relevant. Do not recite it and do not mention "memory" or "records".
2. Do not work it into every reply.
3. If it disagrees with what the user says now, trust what is said now. Do not treat items marked "may be out of date" as certain.
4. Be considerate with items marked "sensitive" and do not raise them first.
5. If the user asks what you remember, answer honestly in your own voice.`,
  },
}

/**
 * 记忆段落：说明 → 「关于用户」→「我们之间」→「最近聊过」，从稳定排到易变。
 * 小标题写给角色看，所以是「关于用户」而不是界面上的「关于你」。
 * 「我走进 TA 的世界」的角色只有它自己名下的记忆与聊天摘要，不带入现实生活。
 */
export const buildMemoryPrompt = (view: MemoryView, options: MemoryPromptOptions): string => {
  const { lang, mode, now } = options
  const zh = lang === 'zh'
  const story = mode === 'story'
  const shared = story ? [] : view.shared
  const title = zh ? '# 记忆' : '# Memory'
  const saving = savingNote(options)
  if (shared.length + view.own.length + view.recent.length === 0) {
    return zh
      ? `${title}\n你有跨对话的长期记忆，目前还没有记录。${saving}`
      : `${title}\nYou have long-term memory across conversations. Nothing is saved yet. ${saving}`
  }
  const recent = [...view.recent]
    .sort((a, b) => a.at - b.at)
    .map((chat) => `- ${relativeDay(chat.at, now, lang)}${zh ? '：' : ': '}${chat.text}`)
    .join('\n')
  const sections = [
    `${title}\n${GUIDE[lang][mode]}\n${saving}`,
    shared.length > 0
      ? `${
          zh ? '## 关于用户\n用户现实生活里的情况。' : "## About the user\nThe user's real life."
        }\n${listByKind(shared, lang, now)}`
      : '',
    view.own.length > 0
      ? `${
          zh
            ? '## 我们之间\n只属于你和用户两个人的事。'
            : '## Between the two of you\nWhat belongs only to you and the user.'
        }\n${listByKind(view.own, lang, now)}`
      : '',
    recent
      ? `${
          zh
            ? '## 最近聊过\n你们前几次聊天的经过，最近的在最后。'
            : '## Recent chats\nWhat your last few chats were about, most recent last.'
        }\n${recent}`
      : '',
  ]
  return sections.filter(Boolean).join('\n\n')
}
