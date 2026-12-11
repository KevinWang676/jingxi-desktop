import { addDays, isDay } from '../daily/days.js'
import {
  capOf,
  evictOverCap,
  extractJson,
  fingerprint,
  formatDay,
  isKind,
  isMeaningful,
  isPastPlan,
  isProtected,
  isRecord,
  isStaleStatus,
  MAX_HISTORY,
  mergeSources,
  normalizeText,
  settled,
  SHARED,
  toIndex,
  type ArchivedItem,
  type Lang,
  type MemoryItem,
  type TidyRetry,
} from './core.js'
import { dayLine } from './extract.js'
import { KIND_LABELS } from './prompt.js'

/**
 * 每天一次的整理：把一个范围里的记忆交给模型归置——合并重复、了结矛盾、让时间往前走、分类、控制条数，
 * 顺带挑出值得角色问一句的事。模型只写出要改的地方（合并、改写、移走），没有提到的条目原样留下：
 * 模型漏写几条、照抄了示例，记忆都不会因此消失（早先让模型把每条都重新输出一遍，漏掉的就算删除）。
 * 输出要过 applyTidy 这一关：编号对不上、句子凭空变长的，整份作废；一次移走的条目超过两成（为了压回上限的除外），
 * 也整份作废。移走的条目进「移走的」（见 core.ts 的 ArchivedItem），可以放回；用户亲手写下或明确要求记住的条目原样保留。
 * 一次只整理一个范围（「关于你」，或某一个角色名下的），所以整理不可能把内容从一个范围带到另一个范围。
 */

/** 计划过去多少天之内还值得问一句「后来怎么样」 */
const FOLLOW_UP_DAYS = 7
const MAX_ASK_CHARS = 80
/** 合并后的句子比原条目加起来还长出这么多，就不是在归置了 */
const GROWTH_ALLOWANCE = 30
/** 一次整理最多移走（删掉或并掉）的未锁定条目的比例；为了压回上限而移走的另算 */
const MAX_REMOVED_SHARE = 0.2
/** 条目很少时按比例算出的名额太小：至少允许移走这么多条 */
const MIN_REMOVED = 2
/**
 * 整理的输出上限（token），只为挡住失控的输出。整理开着思考（服务端把思考限制在约 2,000），
 * 只写要改的条目，正常不到 2,000；迁移来的旧记忆第一次整理、几十条一起分类时多一些。
 */
export const TIDY_MAX_TOKENS = 8192

export type TidyAsk = {
  /** 这句话问的是哪条记忆（整理之后的条目 ID） */
  itemId: string
  text: string
  /** plan：计划的日子到了或刚过；unsure：这条记忆待确认 */
  reason: 'plan' | 'unsure'
}

/**
 * 这个范围今天需不需要整理：上次整理之后有过变化，条数超过上限，
 * 有计划的日子在上次整理之后过去了（要改写成过去时，并且值得问一句），
 * 或者有近况在上次整理之后变旧了（「最近在学吉他」一个月没再提起，多半已经不是「最近」）。
 */
export const needsTidy = (
  items: MemoryItem[],
  options: { scope: string; dirty: boolean; today: string; tidiedDay?: string }
): boolean => {
  if (items.length === 0) {
    return false
  }
  if (options.dirty || items.length > capOf(options.scope)) {
    return true
  }
  const { today, tidiedDay } = options
  // 只看上次整理之后才到点的：整理过、模型决定留着的，不会天天再触发
  const newly = (check: (item: MemoryItem, day: string) => boolean) =>
    items.some((item) => check(item, today) && (tidiedDay === undefined || !check(item, tidiedDay)))
  return newly(isPastPlan) || newly(isStaleStatus)
}

/**
 * 一个范围的整理失败之后，什么时候再自动整理它。只用于重来多半还是一样的失败（被内容审核拦下、输出不可用、
 * 改动太多被拒）：第一次失败第二天照常再试，之后隔 2、4、7 天，不必每次启动、每天都花一次请求。
 * 连不上、服务忙之类的不记在这里，下次照常重试。
 */
export const tidyRetryAfter = (previous: TidyRetry | undefined, today: string): TidyRetry => {
  const failures = (previous?.failures ?? 0) + 1
  return { failures, until: addDays(today, Math.min(7, 2 ** (failures - 1))) }
}

/** 这个范围此刻可以自动整理（不在失败后的等待期里） */
export const canTidyNow = (retry: TidyRetry | undefined, today: string) =>
  retry === undefined || retry.until <= today

/**
 * 整理的规则：所有范围、所有日子都一样，放在提示词最前面，服务端可以复用前缀缓存。
 * 会变的部分（今天的日期、哪个范围、条数上限）在 TIDY_TAIL 里，接在最后。
 * 示例里的编号写成「编号」、句子写成「…」：模型照抄时编号对不上、句子不成句，整份结果作废，不会被当真执行。
 */
const TIDY_RULES: Record<Lang, string> = {
  zh: `你负责整理一位 AI 聊天伙伴关于用户的长期记忆。这是每天一次的整理：只做归并和更新，绝不添加原条目里没有的内容。

你会看到一组记忆条目。每条开头是编号，方括号里依次是：记录日期、类别（还没有的写“未分类”）、发生的日子（有的话）、以及标记（待确认、锁定、敏感、旧近况）。

只写出需要改动的条目，没有提到的条目一律原样保留。大多数条目不需要任何改动。

可以做的改动：
1. 合并（merge）：讲同一件事的几条合成一句更完整的话，保留所有具体的细节（名字、日期、数字、喜好、约定），from 填这几条的编号。重复的内容一律用合并，不要用删除。
2. 了结矛盾：两条互相矛盾、较新的一条是明确的更正（“搬到了”“换了”“不再”）时，把两条合并成新的说法；看不出谁对，两条都留下，用 update 给较旧的那条写上 "status":"unsure"。
3. 让时间往前走：类别是 plan、发生的日子早于今天的条目，用 update 改写成过去时并写出完整的日期（“用户 12 月 20 日要参加考研初试”改成“用户 2026 年 12 月 20 日参加了考研初试”），kind 改为 people。标着“旧近况”的条目是很久以前说的近况：用 update 改写成带上当时时间的说法（“用户最近在学吉他”改成“用户 2026 年 10 月时在学吉他”），kind 改为 people；拿不准现在还是不是这样时，也可以只标为待确认。
4. 分类：未分类的条目用 update 填上 kind：basic 基本情况 / preference 喜好 / people 人与事 / plan 近况与计划 / manner 相处方式 / bond 约定与回忆 / story 故事进展。
5. 移走（drop）：只移走两种条目：过了日子就没有意义的琐事，以及超出条数上限时最不重要、最旧的条目。没有超出上限时，不要为了精简而移走。
6. 值得问一句的事（ask）：发生的日子是今天或刚过去几天的计划（“考得怎么样？”），以及标着待确认的条目（“你现在还在杭州吗？”），各写一句简短自然的问话，id 填那一条的编号。标着敏感的条目不要问。

规矩：
- 标着“锁定”的条目是用户亲手写下或明确要求记住的：不改写、不移走，也不要并进别的条目；未分类的可以补上 kind。
- 不要添加任何原条目里没有的事实，不要概括成空泛的话。
- 每条以“用户”为主语，不超过 120 字，沿用原条目的语言。
- 每个编号只出现在一处改动里。

只输出一个 JSON 对象，不要输出其他文字。格式如下：“编号”换成条目开头的数字，“…”换成真实的句子，“类别”换成上面的英文类别名：
{"merge":[{"from":["编号","编号"],"text":"…","kind":"类别"}],"update":[{"id":"编号","text":"…","kind":"类别","date":"YYYY-MM-DD","status":"unsure"}],"drop":[{"id":"编号","why":"…"}],"ask":[{"id":"编号","text":"…"}]}
update 里只写要改的字段，只补类别时不必写 text；date 只有计划和事件才填；status 只在要标为待确认时填。没有要改的，就输出 {"merge":[],"update":[],"drop":[],"ask":[]}。`,
  en: `You tidy the long-term memory an AI companion keeps about its user. This is the once-a-day pass: reorganise and update only, and never add anything that is not in the original entries.

You will see a list of memory entries. Each entry starts with its number, followed in brackets by: the date it was recorded, its kind ("unclassified" if it has none), the day it happens (if any), and marks (unsure, locked, sensitive, stale).

Write out only the entries that need a change. Every entry you do not mention is kept exactly as it is. Most entries need no change at all.

Changes you can make:
1. Merge (merge): combine entries about the same thing into one fuller sentence, keeping every concrete detail (names, dates, numbers, preferences, agreements); list their numbers in from. Always merge duplicates; never drop them.
2. Resolve conflicts: when two entries conflict and the later one is a clear correction ("moved to", "switched", "no longer"), merge the two into the new wording; when it is unclear which is right, keep both and give the earlier one "status":"unsure" with update.
3. Move time forward: rewrite an entry of kind plan whose day is before today in the past tense with the full date, using update ("The user will sit the exam on Dec 20" becomes "The user sat the exam on December 20, 2026"), and change its kind to people. An entry marked "stale" is something the user said was going on a long time ago: rewrite it with the time it was true ("The user is learning the guitar lately" becomes "In October 2026 the user was learning the guitar") and change its kind to people; if you cannot tell whether it still holds, you may just mark it unsure.
4. Classify: give every unclassified entry a kind with update: basic / preference / people (people and events) / plan (recent and planned) / manner (how they like to be treated) / bond (promises and shared moments) / story (story progress).
5. Remove (drop): remove only two sorts of entries: trivia that no longer matters once its day has passed, and the least important, oldest entries when there are more than the limit. When the list is within the limit, do not remove anything just to make it shorter.
6. Things worth asking about (ask): for a plan whose day is today or just passed ("How did the exam go?") and for every entry marked unsure ("Are you still in Hangzhou?"), write one short natural question, with id set to that entry's number. Never ask about entries marked sensitive.

Rules:
- Entries marked "locked" were written by the user or explicitly requested: do not rewrite, remove or merge them into other entries; you may add a kind if they have none.
- Never add a fact that is not in the original entries, and do not generalise into vague statements.
- Each entry has "The user" as the subject, at most 60 words, in the language of the original entries.
- Use each number in at most one change.

Output a single JSON object and nothing else. The shape is below: replace "N" with the entry numbers, "…" with real sentences, and "KIND" with one of the kinds above:
{"merge":[{"from":["N","N"],"text":"…","kind":"KIND"}],"update":[{"id":"N","text":"…","kind":"KIND","date":"YYYY-MM-DD","status":"unsure"}],"drop":[{"id":"N","why":"…"}],"ask":[{"id":"N","text":"…"}]}
In update, include only the fields that change; leave out text when only adding a kind. date only for plans and events; status only when marking an entry unsure. When nothing needs to change, output {"merge":[],"update":[],"drop":[],"ask":[]}.`,
}

const TIDY_TAIL: Record<Lang, (today: string, what: string, count: number, cap: number) => string> =
  {
    zh: (today, what, count, cap) =>
      `今天是 ${today}。下面是${what}，现在 ${count} 条，上限 ${cap} 条。`,
    en: (today, what, count, cap) =>
      `Today is ${today}. Below are ${what}: ${count} entries now, at most ${cap}.`,
  }

export type TidyTarget = {
  /** SHARED，或某个角色的 ID */
  scope: string
  /** 角色的名字；整理「关于你」时不需要 */
  name?: string
}

/** today 是今天的日期（按 4 点的日界），与每日整理、计划是否过去的判断一致 */
export const buildTidyPrompt = (
  items: MemoryItem[],
  target: TidyTarget,
  lang: Lang,
  today: string
): { system: string; user: string } => {
  const zh = lang === 'zh'
  const what =
    target.scope === SHARED
      ? zh
        ? '所有角色都知道的、用户现实生活里的情况'
        : "the facts of the user's real life that every character knows"
      : zh
        ? `只属于用户和「${target.name ?? ''}」之间的记忆`
        : `the memories that belong only to the user and ${target.name ?? 'this character'}`
  const sep = zh ? '｜' : ' | '
  const list = items
    .map((item, index) => {
      const tags = [
        formatDay(item.updatedAt),
        item.kind ? `${item.kind} ${KIND_LABELS[lang][item.kind]}` : zh ? '未分类' : 'unclassified',
        ...(item.date ? [zh ? `发生在 ${item.date}` : `happens ${item.date}`] : []),
        ...(item.status === 'unsure' ? [zh ? '待确认' : 'unsure'] : []),
        ...(isProtected(item) ? [zh ? '锁定' : 'locked'] : []),
        ...(item.sensitive ? [zh ? '敏感' : 'sensitive'] : []),
        ...(isStaleStatus(item, today) ? [zh ? '旧近况' : 'stale'] : []),
      ]
      return `${index + 1}. [${tags.join(sep)}] ${item.text}`
    })
    .join('\n')
  return {
    system: `${TIDY_RULES[lang]}\n\n${TIDY_TAIL[lang](dayLine(today, lang), what, items.length, capOf(target.scope))}`,
    user: list,
  }
}

export type TidyContext = {
  scope: string
  now: number
  /** 今天的日期（按 4 点的日界） */
  today: string
  createId: () => string
  /**
   * 旧版本迁移来的条目：它的出处是否全部来自同一个角色的对话，是的话返回那个角色的 ID。
   * 属于一段关系的旧条目据此从「关于你」收回到角色名下——范围只收窄、不放宽，而且只在迁移后的第一次整理时做。
   */
  ownerOf?: (item: MemoryItem) => string | undefined
}

export type TidyResult = {
  /** 这个范围整理后的条目（其中从「关于你」收回到角色名下的，scope 已经改好） */
  items: MemoryItem[]
  /** 这次移走的条目：模型认为可以淘汰的，和为了压回上限由代码淘汰的 */
  archived: ArchivedItem[]
  asks: TidyAsk[]
  /** 条目是否有实质变化（没有变化就不必留备份） */
  changed: boolean
}

const sameItem = (a: MemoryItem, b: MemoryItem) =>
  a.id === b.id &&
  a.text === b.text &&
  a.scope === b.scope &&
  a.kind === b.kind &&
  a.date === b.date &&
  a.status === b.status &&
  a.migrated === b.migrated

const LISTS = ['merge', 'update', 'drop', 'ask'] as const

/**
 * 解析并校验整理结果，返回这个范围整理后的条目、移走的条目与值得问的事；结果不可信时返回 null，保持原样
 * （宁可不整理，也不接受来历不明的改写）。校验的内容：
 * - 每处改动的编号都存在；句子去掉标点后不是空的；合并、改写后的句子不比原条目加起来长出太多。
 * - 没有提到的条目原样保留；一条原条目只听第一处提到它的改动。
 * - 锁定的条目（用户亲手写下或要求记住的）原样保留，只能补上类别：改写、移走、并进别的条目的，一律不算数。
 * - 一次移走（删掉或并掉）的未锁定条目不超过两成，为了压回上限的部分另算；超过就整份作废。
 * - 敏感标记只增不减；出处取原条目的并集；被改写的条目把旧的说法留进 history。
 * - 条数仍超过上限时，由代码从价值最低的、没有锁定的条目开始淘汰（见 core.ts 的 evictOverCap）。
 */
export const applyTidy = (
  items: MemoryItem[],
  output: string,
  ctx: TidyContext
): TidyResult | null => {
  const body = extractJson(output)
  // 什么都没写的 {} 当作「没有要改的」：它删不掉任何东西。其余不含这几个列表的 JSON 多半答非所问，整份作废
  if (
    !isRecord(body) ||
    (Object.keys(body).length > 0 && !LISTS.some((key) => Array.isArray(body[key]))) ||
    LISTS.some((key) => body[key] !== undefined && !Array.isArray(body[key]))
  ) {
    return null
  }
  const list = (key: (typeof LISTS)[number]): unknown[] => {
    const value = body[key]
    return Array.isArray(value) ? value : []
  }
  const count = items.length
  /** 已经有了着落的原条目（被合并、改写或移走） */
  const handled = new Set<number>()
  /** 原条目的下标 → 它落在了哪一条整理后的条目里 */
  const placedIn = new Map<number, string>()
  const usedIds = new Set<string>()
  const result: MemoryItem[] = []
  const archived: ArchivedItem[] = []

  const place = (indexes: number[], item: MemoryItem) => {
    indexes.forEach((index) => {
      handled.add(index)
      placedIn.set(index, item.id)
    })
    usedIds.add(item.id)
    result.push(item)
  }

  /** 把几条原条目合成（或把一条改写成）text；句子凭空变长时返回 false，整份结果作废 */
  const combine = (indexes: number[], text: string, raw: Record<string, unknown>): boolean => {
    const print = fingerprint(text)
    // 锁定的条目只能原样留下：句子和它一字不差时，同一处提到的未锁定条目并进它
    const identity = indexes.find(
      (index) => isProtected(items[index]) && fingerprint(items[index].text) === print
    )
    if (identity !== undefined) {
      const source = items[identity]
      place(
        indexes.filter((index) => index === identity || !isProtected(items[index])),
        {
          ...settled(source),
          ...(source.kind === undefined && isKind(raw.kind) ? { kind: raw.kind } : {}),
        }
      )
      return true
    }
    // 其余情况：锁定的条目不参与（原样留下），剩下的才合成这一句
    const left = indexes.filter((index) => !isProtected(items[index]))
    if (left.length === 0) {
      return true
    }
    const sources = left.map((index) => items[index])
    if (text.length > sources.reduce((sum, item) => sum + item.text.length, 0) + GROWTH_ALLOWANCE) {
      return false
    }
    const single = sources.length === 1 ? sources[0] : undefined
    const history = [
      ...sources.flatMap((item) => item.history ?? []),
      ...sources
        .filter((item) => fingerprint(item.text) !== print)
        .map((item) => ({ text: item.text, at: item.updatedAt })),
    ]
      .sort((a, b) => a.at - b.at)
      .slice(-MAX_HISTORY)
    const kind = isKind(raw.kind) ? raw.kind : sources.find((item) => item.kind)?.kind
    const date = isDay(raw.date) ? raw.date : sources.find((item) => item.date)?.date
    const origins = mergeSources(...sources.map((item) => item.sources))
    // 旧版本留下的、属于一段关系的条目：收回到那个角色名下
    const migrated = sources.every((item) => item.migrated === true)
    const owners =
      migrated && ctx.scope === SHARED ? sources.map((item) => ctx.ownerOf?.(item)) : []
    const owner =
      (kind === 'bond' || kind === 'story') &&
      owners.length > 0 &&
      owners[0] !== undefined &&
      owners.every((value) => value === owners[0])
        ? owners[0]
        : undefined
    place(left, {
      // 由同一条改写而来的沿用原 ID，回答里记录的修改仍能对上；合并而成的是新的一条
      id: single && !usedIds.has(single.id) ? single.id : ctx.createId(),
      text,
      createdAt: Math.min(...sources.map((item) => item.createdAt)),
      updatedAt: Math.max(...sources.map((item) => item.updatedAt)),
      scope: owner ?? ctx.scope,
      ...(kind ? { kind } : {}),
      ...(date ? { date } : {}),
      origin: 'auto',
      ...(sources.some((item) => item.sensitive) ? { sensitive: true } : {}),
      status:
        raw.status === 'unsure' || sources.every((item) => item.status === 'unsure')
          ? 'unsure'
          : 'active',
      ...(history.length > 0 ? { history } : {}),
      ...(origins ? { sources: origins } : {}),
    })
    return true
  }

  for (const raw of list('merge')) {
    if (!isRecord(raw)) {
      return null
    }
    const indexes = (Array.isArray(raw.from) ? raw.from : []).map((value) => toIndex(value, count))
    const text = normalizeText(raw.text)
    // 来历不明（没有依据、编号不存在）或照抄了示例：整份结果作废
    if (indexes.length === 0 || indexes.some((index) => index === null) || !isMeaningful(text)) {
      return null
    }
    const fresh = [...new Set(indexes as number[])].filter((index) => !handled.has(index))
    if (fresh.length > 0 && !combine(fresh, text, raw)) {
      return null
    }
  }

  for (const raw of list('update')) {
    if (!isRecord(raw)) {
      return null
    }
    const index = toIndex(raw.id, count)
    if (index === null) {
      return null
    }
    if (handled.has(index)) {
      continue
    }
    const source = items[index]
    if (isProtected(source)) {
      // 锁定的条目只能补上类别
      if (source.kind === undefined && isKind(raw.kind)) {
        place([index], { ...settled(source), kind: raw.kind })
      }
      continue
    }
    // 只改类别、日期或标记时可以不写 text；照抄示例的「…」也当作没写
    const given = normalizeText(raw.text)
    if (!combine([index], isMeaningful(given) ? given : source.text, raw)) {
      return null
    }
  }

  for (const raw of list('drop')) {
    const index = toIndex(isRecord(raw) ? raw.id : raw, count)
    if (index === null) {
      return null
    }
    if (handled.has(index) || isProtected(items[index])) {
      continue
    }
    handled.add(index)
    const why = isRecord(raw) ? normalizeText(raw.why) : ''
    archived.push({
      item: items[index],
      at: ctx.now,
      reason: 'tidy',
      ...(isMeaningful(why) ? { why } : {}),
    })
  }

  // 没有提到的条目原样留下（整理过一次，「旧版本迁移来」的标记就去掉）
  items.forEach((item, index) => {
    if (!handled.has(index)) {
      place([index], settled(item))
    }
  })

  // 一次移走太多：多半是模型糊涂了，整份不要。压回上限需要移走的部分另算
  const unlocked = items.filter((item) => !isProtected(item)).length
  const removed = unlocked - result.filter((item) => !isProtected(item)).length
  const allowance =
    Math.max(MIN_REMOVED, Math.floor(unlocked * MAX_REMOVED_SHARE)) +
    Math.max(0, count - capOf(ctx.scope))
  if (removed > allowance) {
    return null
  }

  // 条数仍超过上限：由代码淘汰价值最低的（收回到角色名下的不占这个范围的名额）
  const { kept, evicted } = evictOverCap(result, ctx.scope, ctx.today)
  archived.push(...evicted.map((item): ArchivedItem => ({ item, at: ctx.now, reason: 'cap' })))
  const tidied = [...kept].sort((a, b) => a.createdAt - b.createdAt)

  const byId = new Map(tidied.map((item) => [item.id, item]))
  const asks: TidyAsk[] = []
  const asked = new Set<string>()
  for (const raw of list('ask')) {
    if (!isRecord(raw)) {
      continue
    }
    const index = toIndex(raw.id ?? raw.from, count)
    const text = normalizeText(raw.text).slice(0, MAX_ASK_CHARS)
    const itemId = index === null ? undefined : placedIn.get(index)
    const source = index === null ? undefined : items[index]
    const current = itemId === undefined ? undefined : byId.get(itemId)
    // 敏感的事用户没提就不主动提起：话头也一样
    if (!isMeaningful(text) || !source || !current || current.sensitive || asked.has(current.id)) {
      continue
    }
    // 只有确实到了日子的计划、确实待确认的条目才值得问：模型说了不算
    const reason =
      current.status === 'unsure' || source.status === 'unsure'
        ? 'unsure'
        : source.date !== undefined &&
            source.date <= ctx.today &&
            source.date >= addDays(ctx.today, -FOLLOW_UP_DAYS)
          ? 'plan'
          : undefined
    if (reason) {
      asked.add(current.id)
      asks.push({ itemId: current.id, text, reason })
    }
  }

  const before = new Map(items.map((item) => [item.id, item]))
  const changed =
    tidied.length !== items.length ||
    tidied.some((item) => {
      const old = before.get(item.id)
      return !old || !sameItem(item, old)
    })
  return { items: tidied, archived, asks, changed }
}
