import { JINGXI_ID, type CharacterMode } from '../characters/types.js'
import { addDays, dayOf, isDay } from '../daily/days.js'

/**
 * 长期记忆的纯逻辑：数据结构、读取与迁移、谁能看到什么、应用与撤销修改。
 * 不依赖浏览器或应用状态，便于单独测试。提示词在 prompt.ts（读取）、extract.ts（提炼）与 tidy.ts（整理）。
 *
 * 记忆分两个范围：「关于你」是所有角色都知道的、用户现实生活里的情况；「我们之间」只属于一个角色。
 * 两者都是简短的句子，每次对话全部写进提示词，所以必须保持精简——每天整理一次（合并、更新、淘汰）。
 * 范围的规矩写在代码里而不只是提示词里：模型给出的每一处修改都要过 applyOps 这一关。
 */

/** 「关于你」：所有（没有被隔离的）角色都读得到 */
export const SHARED = 'shared'

/** 基本情况 / 喜好 / 人与事 / 近况与计划 / 相处方式 / 约定与回忆 / 故事进展 */
export type MemoryKind = 'basic' | 'preference' | 'people' | 'plan' | 'manner' | 'bond' | 'story'

export const MEMORY_KINDS: readonly MemoryKind[] = [
  'basic',
  'preference',
  'people',
  'plan',
  'manner',
  'bond',
  'story',
]

/** auto：后台提炼；asked：用户在对话里明确要求记住；user：用户在记忆页亲手写下或改过 */
export type MemoryOrigin = 'auto' | 'asked' | 'user'

export type MemoryItem = {
  id: string
  text: string
  createdAt: number
  updatedAt: number
  /** SHARED，或只属于某个角色时为它的 ID。只有用户能把一条记忆从角色挪到「关于你」 */
  scope: string
  /** 还没有分类的（旧版本留下的）由第一次整理补上 */
  kind?: MemoryKind
  /** 计划与事件发生的日子（YYYY-MM-DD）：到了日子可以问一句，过了之后改写成过去时 */
  date?: string
  origin: MemoryOrigin
  /** 健康、性、金钱、政治、宗教：默认只留在听到它的角色那里，提示词里注明不要主动提起 */
  sensitive?: boolean
  /** unsure：待确认——后来的话和它对不上，但没有明确更正 */
  status: 'active' | 'unsure'
  /** 更早的说法（最近的在后，最多 5 条）：更正之后旧的说法留在这里 */
  history?: { text: string; at: number }[]
  /**
   * 这条记忆来自哪些对话（会话 ID，最近的在后）。用于在记忆旁标出出处，
   * 以及删除对话时一并忘掉只来自这些对话的记忆。手动添加的没有出处。
   */
  sources?: string[]
  /**
   * 从旧版本迁移来、还没有整理过：旧版本不分范围，全部算作「关于你」。
   * 第一次整理时，其中属于某段关系的可以收回到那个角色名下（只此一次），之后这个标记去掉。
   */
  migrated?: boolean
}

/** 一次对记忆的修改，随触发它的回答保存，用于展示与撤销 */
export type MemoryChange = {
  /** unsure：把一条记忆标为待确认 */
  op: 'add' | 'update' | 'delete' | 'unsure'
  id: string
  /** add / update 后的内容；delete / unsure 时为那一条的内容 */
  text: string
  /** update 之前的内容 */
  before?: string
  /** add 时记到了哪个范围 */
  scope?: string
  /** update / delete / unsure 之前的整条记忆：撤销时原样放回去 */
  prev?: MemoryItem
}

/**
 * 整理时移走的一条：不直接删掉，先放进「移走的」（最近的 ARCHIVE_LIMIT 条），
 * 整理出了错（模型漏掉、错删）也能在记忆页里放回去。用户自己删掉、要求忘掉的不进这里。
 */
export type ArchivedItem = {
  item: MemoryItem
  at: number
  /** tidy：整理时模型认为可以淘汰；cap：超出条数上限，由代码按价值从低到高淘汰 */
  reason: 'tidy' | 'cap'
  /** 模型给出的理由（简短） */
  why?: string
}

/**
 * 用户删掉的记忆留下的指纹：规范化文字的哈希，不含原文。期限内提炼出一模一样的句子不再记回来——
 * 角色在回答里顺口提到、或别的对话里又说起，都不会让刚删掉的内容自己回来。用户明确要求记住的不受影响。
 */
export type Tombstone = { print: string; at: number }

/** 某个范围的整理连续失败（被内容审核拦下、输出不可用）：在 until 这一天之前不再自动整理它 */
export type TidyRetry = {
  failures: number
  until: string
  /**
   * 这个范围上一次整理成功是哪天（开始失败之前的那次全局整理日）。别的范围照常整理、全局的整理日往前挪了，
   * 这个范围仍按这一天判断哪些计划与近况是新到期的，等完重试还能轮到它
   */
  since?: string
}

export type MemoryDoc = {
  version: 2
  items: MemoryItem[]
  /**
   * 最近一次整理之前的条目，用于撤销整理。只保留一周；
   * 之后删除、编辑或忘掉任何记忆时立即丢弃，撤销整理不会让已经忘掉的内容回来。
   */
  backup?: {
    at: number
    items: MemoryItem[]
    /** 这次整理新写出的条目（合并后的新句子）：撤销时去掉它们，其余整理之外新增的条目都保留 */
    made?: string[]
  }
  /** 最近一次整理完成的时间 */
  tidiedAt?: number
  /** 上次整理之后有过变化的范围：每日整理只处理这些 */
  dirty?: string[]
  /** 整理时移走的条目，最近的在后 */
  archive?: ArchivedItem[]
  /** 用户删掉的记忆的指纹 */
  forgotten?: Tombstone[]
  /** 整理连续失败的范围 */
  tidyRetry?: Record<string, TidyRetry>
}

/** 整理的撤销期限 */
export const BACKUP_TTL = 7 * 24 * 60 * 60 * 1000
/** 「移走的」最多保留的条数 */
export const ARCHIVE_LIMIT = 200
/** 删掉的记忆的指纹保留多久、最多多少个 */
export const TOMBSTONE_TTL = 60 * 24 * 60 * 60 * 1000
const MAX_TOMBSTONES = 500
/** 每条记忆最多记录的出处数 */
const MAX_SOURCES = 8
/** 每条记忆保留的旧说法 */
export const MAX_HISTORY = 5

/** 模型给出的一处修改。real、scope、kind 等只是它的判断，放到哪里由 applyOps 决定 */
export type OpMeta = {
  /** 用户以自己的身份说的现实生活；缺省或 false 时一律留在角色名下 */
  real?: boolean
  scope?: 'shared' | 'character'
  kind?: MemoryKind
  sensitive?: boolean
  date?: string
  /** 用户明确要求记住或忘记；只有对话里确实出现了这样的要求才算数 */
  asked?: boolean
}

export type MemoryOp =
  | ({ op: 'add'; text: string } & OpMeta)
  | ({ op: 'update'; index: number; text: string } & OpMeta)
  | { op: 'delete'; index: number; asked?: boolean }
  | { op: 'unsure'; index: number }

export type Round = {
  user: string
  assistant: string
  /** 用户发出这一轮的时间：「明天」「下周三」按它换算，而不是按提炼的时候 */
  at?: number
}

export const MAX_ITEM_CHARS = 300
/** 「关于你」与每个角色各自的条数上限：超过后由整理淘汰最不重要的 */
export const SHARED_CAP = 60
export const CHARACTER_CAP = 40
/** 两次整理之间允许暂时超出的条数；再多就不再记新的 */
export const CAP_HEADROOM = 20
/** 整个文档的条数上限：只为防止损坏的文件拖垮应用 */
const MAX_TOTAL = 5000
/** 一次提取最多接受的修改数，避免模型失控时大面积改写记忆 */
const MAX_OPS = 12

export const capOf = (scope: string) => (scope === SHARED ? SHARED_CAP : CHARACTER_CAP)

export const inScope = (items: MemoryItem[], scope: string) =>
  items.filter((item) => item.scope === scope)

/** 这个范围是否已经满到不能再添加 */
export const isScopeFull = (items: MemoryItem[], scope: string) =>
  inScope(items, scope).length >= capOf(scope) + CAP_HEADROOM

export const normalizeText = (value: unknown): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_ITEM_CHARS) : ''

/** 判断两条记忆是否写的是同一句话：忽略大小写、空白与标点 */
export const fingerprint = (text: string) => text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')

/** 去掉标点之后还有字：模型照抄示例里的「…」，或只输出标点时不算一句话 */
export const isMeaningful = (text: string) => fingerprint(text) !== ''

/** 53 位的字符串哈希（cyrb53）：只用来比较，不必防碰撞，碰撞的代价只是少记一句话 */
const hash = (text: string): string => {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/** 一句记忆的指纹：与 fingerprint 同样忽略大小写、空白与标点，但只留哈希，不留原文 */
export const printOf = (text: string) => hash(fingerprint(text))

const pad = (value: number) => String(value).padStart(2, '0')

export const formatDay = (time: number): string => {
  const date = new Date(time)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export const isKind = (value: unknown): value is MemoryKind =>
  MEMORY_KINDS.includes(value as MemoryKind)

/** 用户亲手写下或明确要求记住的：自动流程不能改写，也不能淘汰 */
export const isProtected = (item: Pick<MemoryItem, 'origin'>) =>
  item.origin === 'asked' || item.origin === 'user'

const ITEM_FIELDS = new Set([
  'id',
  'text',
  'createdAt',
  'updatedAt',
  'scope',
  'kind',
  'date',
  'origin',
  'sensitive',
  'status',
  'history',
  'sources',
  'migrated',
])

export const DOC_FIELDS = new Set([
  'version',
  'items',
  'backup',
  'tidiedAt',
  'dirty',
  'archive',
  'forgotten',
  'tidyRetry',
])

/** 整理过、或被用户挪动过之后，「旧版本迁移来」的标记去掉 */
export const settled = (item: MemoryItem): MemoryItem => {
  const next = { ...item }
  delete next.migrated
  return next
}

/** 读出一条记忆；结构不对时返回 undefined。legacy 为旧版本（version 1）的条目 */
const readItem = (raw: unknown, legacy: boolean, now: number): MemoryItem | undefined => {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id) {
    return undefined
  }
  const text = normalizeText(raw.text)
  if (!text) {
    return undefined
  }
  const createdAt = Number.isFinite(raw.createdAt) ? (raw.createdAt as number) : now
  const sources = Array.isArray(raw.sources)
    ? [...new Set(raw.sources.filter((id): id is string => typeof id === 'string' && !!id))]
    : []
  const history = (Array.isArray(raw.history) ? raw.history : [])
    .flatMap((entry) => {
      const old = isRecord(entry) ? normalizeText(entry.text) : ''
      return old && isRecord(entry)
        ? [{ text: old, at: Number.isFinite(entry.at) ? (entry.at as number) : createdAt }]
        : []
    })
    .slice(-MAX_HISTORY)
  return {
    ...Object.fromEntries(Object.entries(raw).filter(([key]) => !ITEM_FIELDS.has(key))),
    id: raw.id,
    text,
    createdAt,
    updatedAt: Number.isFinite(raw.updatedAt) ? (raw.updatedAt as number) : createdAt,
    scope: !legacy && typeof raw.scope === 'string' && raw.scope ? raw.scope : SHARED,
    ...(isKind(raw.kind) ? { kind: raw.kind } : {}),
    ...(isDay(raw.date) ? { date: raw.date } : {}),
    origin: legacy
      ? sources.length > 0
        ? 'auto'
        : 'user'
      : raw.origin === 'asked' || raw.origin === 'user'
        ? raw.origin
        : 'auto',
    ...(raw.sensitive === true ? { sensitive: true } : {}),
    status: raw.status === 'unsure' ? 'unsure' : 'active',
    ...(history.length > 0 ? { history } : {}),
    ...(sources.length > 0 ? { sources: sources.slice(-MAX_SOURCES) } : {}),
    ...(legacy || raw.migrated === true ? { migrated: true } : {}),
  }
}

const readArchive = (list: unknown, now: number): ArchivedItem[] =>
  (Array.isArray(list) ? list : [])
    .flatMap((raw): ArchivedItem[] => {
      const item = isRecord(raw) ? readItem(raw.item, false, now) : undefined
      if (!item || !isRecord(raw) || !Number.isFinite(raw.at)) {
        return []
      }
      return [
        {
          item,
          at: raw.at as number,
          reason: raw.reason === 'cap' ? 'cap' : 'tidy',
          ...(typeof raw.why === 'string' && raw.why.trim()
            ? { why: normalizeText(raw.why).slice(0, MAX_WHY_CHARS) }
            : {}),
        },
      ]
    })
    .slice(-ARCHIVE_LIMIT)

const readTombstones = (list: unknown, now: number): Tombstone[] =>
  pruneTombstones(
    (Array.isArray(list) ? list : []).flatMap((raw): Tombstone[] =>
      isRecord(raw) && typeof raw.print === 'string' && raw.print && Number.isFinite(raw.at)
        ? [{ print: raw.print, at: raw.at as number }]
        : []
    ),
    now
  )

const readTidyRetry = (value: unknown): Record<string, TidyRetry> =>
  Object.fromEntries(
    Object.entries(isRecord(value) ? value : {}).flatMap(([scope, raw]) =>
      scope &&
      isRecord(raw) &&
      typeof raw.failures === 'number' &&
      Number.isInteger(raw.failures) &&
      raw.failures > 0 &&
      isDay(raw.until)
        ? [
            [
              scope,
              {
                failures: raw.failures,
                until: raw.until,
                ...(isDay(raw.since) ? { since: raw.since } : {}),
              },
            ],
          ]
        : []
    )
  )

/**
 * 读取磁盘上的记忆文档；结构不对的条目丢弃，保证后续逻辑拿到的都是合法数据。过期的整理备份丢弃。
 * 旧版本（version 1）的文档在这里迁移：条目原样保留，全部算作「关于你」；没有出处的是用户手动添加的。
 * 认不出的字段（更新的版本写下的）原样带着，重新保存时不会丢。
 */
export const sanitizeDoc = (value: unknown, now = Date.now()): MemoryDoc => {
  const doc = isRecord(value) ? value : {}
  const legacy = !(typeof doc.version === 'number' && doc.version >= 2)
  const readItems = (list: unknown): MemoryItem[] => {
    const items: MemoryItem[] = []
    const seen = new Set<string>()
    for (const raw of Array.isArray(list) ? list : []) {
      const item = readItem(raw, legacy, now)
      if (item && !seen.has(item.id)) {
        seen.add(item.id)
        items.push(item)
      }
    }
    return items.slice(0, MAX_TOTAL)
  }
  const backup = isRecord(doc.backup) ? doc.backup : undefined
  const items = readItems(doc.items)
  const dirty = legacy
    ? [...new Set(items.map((item) => item.scope))]
    : (Array.isArray(doc.dirty) ? doc.dirty : []).filter(
        (scope): scope is string => typeof scope === 'string' && !!scope
      )
  const { tidiedAt } = doc
  const archive = readArchive(doc.archive, now)
  const forgotten = readTombstones(doc.forgotten, now)
  const tidyRetry = readTidyRetry(doc.tidyRetry)
  return {
    ...Object.fromEntries(Object.entries(doc).filter(([key]) => !DOC_FIELDS.has(key))),
    version: 2,
    items,
    ...(backup && Number.isFinite(backup.at) && now - (backup.at as number) < BACKUP_TTL
      ? {
          backup: {
            at: backup.at as number,
            items: readItems(backup.items),
            ...(Array.isArray(backup.made)
              ? {
                  made: backup.made.filter(
                    (id): id is string => typeof id === 'string' && id.length > 0
                  ),
                }
              : {}),
          },
        }
      : {}),
    ...(Number.isFinite(tidiedAt) ? { tidiedAt: tidiedAt as number } : {}),
    ...(dirty.length > 0 ? { dirty: [...new Set(dirty)] } : {}),
    ...(archive.length > 0 ? { archive } : {}),
    ...(forgotten.length > 0 ? { forgotten } : {}),
    ...(Object.keys(tidyRetry).length > 0 ? { tidyRetry } : {}),
  }
}

// ---------- 移走的与删掉的 ----------

/** 移走的理由最多保留的字数 */
const MAX_WHY_CHARS = 60

/** 把移走的条目放进「移走的」：最近的在后，只留最近的 ARCHIVE_LIMIT 条 */
export const archiveItems = (archive: ArchivedItem[], entries: ArchivedItem[]): ArchivedItem[] =>
  entries.length === 0
    ? archive
    : [
        ...archive,
        ...entries.map((entry) =>
          entry.why === undefined
            ? entry
            : { ...entry, why: normalizeText(entry.why).slice(0, MAX_WHY_CHARS) }
        ),
      ].slice(-ARCHIVE_LIMIT)

/** 丢掉过期的指纹，只留最近的若干个 */
export const pruneTombstones = (list: Tombstone[], now: number): Tombstone[] =>
  list.filter((entry) => now - entry.at < TOMBSTONE_TTL).slice(-MAX_TOMBSTONES)

/** 记下用户删掉的这些句子的指纹 */
export const addTombstones = (list: Tombstone[], texts: string[], now: number): Tombstone[] => {
  const prints = new Set(texts.filter(isMeaningful).map(printOf))
  if (prints.size === 0) {
    return list
  }
  return pruneTombstones(
    [
      ...list.filter((entry) => !prints.has(entry.print)),
      ...[...prints].map((print) => ({ print, at: now })),
    ],
    now
  )
}

/** 用户亲手写下、放回或撤销删除了这句话：它的指纹不再拦着 */
export const dropTombstone = (list: Tombstone[], text: string): Tombstone[] => {
  const print = printOf(text)
  return list.some((entry) => entry.print === print)
    ? list.filter((entry) => entry.print !== print)
    : list
}

// ---------- 条数上限 ----------

/** 计划的日子是否已经过去（今天还不算） */
export const isPastPlan = (item: MemoryItem, today: string) =>
  item.kind === 'plan' && item.date !== undefined && item.date < today

/** 近况（「最近在学吉他」）多少天没有再提起、也没有改动，就算旧了 */
export const STALE_DAYS = 30

/**
 * 没有日子的近况。它的新鲜度就是 updatedAt：最后一次说起或改动的时候。
 * 近况会过时，却不像计划那样有一个日子提醒它过去了：由每天的整理按这个时间把它改写成过去的事。
 */
export const isStatus = (item: MemoryItem) => item.kind === 'plan' && item.date === undefined

/** 很久没有再提起的近况 */
export const isStaleStatus = (item: MemoryItem, today: string) =>
  isStatus(item) && addDays(dayOf(item.updatedAt), STALE_DAYS) <= today

/** 淘汰的先后：待确认的、过了日子的计划、很久没提的近况，再是其余的 */
const evictionRank = (item: MemoryItem, today: string) =>
  item.status === 'unsure' ? 0 : isPastPlan(item, today) ? 1 : isStaleStatus(item, today) ? 2 : 3

/**
 * 把一个范围压回上限：只动没有锁定的，价值低的先走（见 evictionRank），同一档里最后更新得早的先走。
 * 整理失败、或整理之后仍然超出时由代码来做，范围不会卡在上限之上，新的内容也就还能记进来。
 * 返回留下的全部条目（其他范围的原样不动）与淘汰掉的条目。
 */
export const evictOverCap = (
  items: MemoryItem[],
  scope: string,
  today: string
): { kept: MemoryItem[]; evicted: MemoryItem[] } => {
  const staying = inScope(items, scope)
  const over = staying.length - capOf(scope)
  if (over <= 0) {
    return { kept: items, evicted: [] }
  }
  const evicted = staying
    .filter((item) => !isProtected(item))
    .sort((a, b) => evictionRank(a, today) - evictionRank(b, today) || a.updatedAt - b.updatedAt)
    .slice(0, over)
  const ids = new Set(evicted.map((item) => item.id))
  return { kept: items.filter((item) => !ids.has(item.id)), evicted }
}

/** 合并出处：去重，保留最近的若干个 */
export const mergeSources = (...lists: (string[] | undefined)[]): string[] | undefined => {
  const merged = [...new Set(lists.flatMap((list) => list ?? []))].slice(-MAX_SOURCES)
  return merged.length > 0 ? merged : undefined
}

const withSources = (item: MemoryItem, sources: string[] | undefined): MemoryItem => {
  const next = { ...item }
  if (sources) {
    next.sources = sources
  } else {
    delete next.sources
  }
  return next
}

/** 改写一条记忆的文字：旧的说法进 history */
export const rewrite = (item: MemoryItem, text: string, now: number): MemoryItem => ({
  ...item,
  text,
  updatedAt: now,
  history: [...(item.history ?? []), { text: item.text, at: item.updatedAt }].slice(-MAX_HISTORY),
})

/** 只来自给定对话的记忆（删除这些对话时可以一并忘掉）；还来自其他对话或手动添加的不算 */
export const memoriesOnlyFrom = (items: MemoryItem[], sessionIds: Iterable<string>) => {
  const ids = new Set(sessionIds)
  return items.filter(
    (item) =>
      item.sources !== undefined &&
      item.sources.length > 0 &&
      item.sources.every((id) => ids.has(id))
  )
}

/**
 * 忘掉这些对话带来的记忆：只来自它们的条目删除；还来自其他对话的条目保留，但去掉这些出处，
 * 之后再删其他对话时，不会把内容退回到已删对话的说法。没有出处的条目（手动添加）不受影响。
 */
export const forgetFromSessions = (
  items: MemoryItem[],
  sessionIds: Iterable<string>
): { items: MemoryItem[]; removed: number; changed: boolean } => {
  const ids = new Set(sessionIds)
  const only = new Set(memoriesOnlyFrom(items, ids).map((item) => item.id))
  let changed = only.size > 0
  const next = items.flatMap((item) => {
    if (only.has(item.id)) {
      return []
    }
    if (item.sources?.some((id) => ids.has(id))) {
      changed = true
      return [{ ...item, sources: item.sources.filter((id) => !ids.has(id)) }]
    }
    return [item]
  })
  return { items: changed ? next : items, removed: only.size, changed }
}

// ---------- 谁能看到什么 ----------

/**
 * 这个角色是否被隔离：不读也不写「关于你」，一切只留在它自己名下。
 * 「我走进 TA 的世界」的角色总是隔离的——故事里说的话不是现实；
 * 用户关掉「角色之间共享『关于你』」之后，鲸喜以外的角色也都隔离。
 */
export const isSealed = (character: { id: string; mode: CharacterMode }, sharing: boolean) =>
  character.mode === 'story' || (!sharing && character.id !== JINGXI_ID)

/** 这个角色看得到的记忆：「关于你」（没被隔离时）与它自己名下的 */
export const visibleTo = (
  items: MemoryItem[],
  characterId: string,
  sealed: boolean
): { shared: MemoryItem[]; own: MemoryItem[] } => ({
  shared: sealed ? [] : inScope(items, SHARED),
  own: characterId === SHARED ? [] : inScope(items, characterId),
})

export type Lang = 'zh' | 'en'

// ---------- 解析与应用 ----------

/** 从模型输出里取出 JSON 对象：容忍代码块围栏和前后的说明文字 */
export const extractJson = (output: string): unknown => {
  const text = output.replace(/^\s*<think>[\s\S]*?<\/think>/i, '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end <= start) {
    return undefined
  }
  const json = text.slice(start, end + 1)
  try {
    return JSON.parse(json)
  } catch {
    // 模型常在句子里直接用英文双引号（「以新店员"小满"的身份」），整段因此解析不了：把字符串里面的引号转义后再试一次
    try {
      return JSON.parse(escapeInnerQuotes(json))
    } catch {
      return undefined
    }
  }
}

/**
 * 字符串里没有转义的双引号：后面紧跟（隔着空白）逗号、冒号、右括号或结尾的，才是字符串的结尾；其余的当作句子里的引号转义掉。
 * 只在 JSON.parse 失败之后使用。
 */
export const escapeInnerQuotes = (json: string): string => {
  let out = ''
  let inString = false
  for (let i = 0; i < json.length; i++) {
    const char = json[i]
    if (inString && char === '\\') {
      out += char + (json[i + 1] ?? '')
      i += 1
      continue
    }
    if (char !== '"') {
      out += char
      continue
    }
    if (!inString) {
      inString = true
      out += char
      continue
    }
    const next = json.slice(i + 1).match(/^\s*(.)/)?.[1]
    if (next === undefined || next === ',' || next === ':' || next === '}' || next === ']') {
      inString = false
      out += char
    } else {
      out += '\\"'
    }
  }
  return out
}

export const toIndex = (value: unknown, count: number): number | null => {
  const number = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value
  return typeof number === 'number' && Number.isInteger(number) && number >= 1 && number <= count
    ? number - 1
    : null
}

const readMeta = (raw: Record<string, unknown>): OpMeta => ({
  ...(typeof raw.real === 'boolean' ? { real: raw.real } : {}),
  ...(raw.scope === 'shared' || raw.scope === 'character' ? { scope: raw.scope } : {}),
  ...(isKind(raw.kind) ? { kind: raw.kind } : {}),
  ...(typeof raw.sensitive === 'boolean' ? { sensitive: raw.sensitive } : {}),
  ...(isDay(raw.date)
    ? { date: raw.date }
    : // 计划漏填了 date、日子却已经按要求写进了句子（「用户计划 2026-12-09 去杭州」）：取句子里的第一个日期
      raw.kind === 'plan' && typeof raw.text === 'string' && isDay(firstDay(raw.text))
      ? { date: firstDay(raw.text) }
      : {}),
  ...(raw.asked === true ? { asked: true } : {}),
})

const firstDay = (text: string): string | undefined => text.match(/\d{4}-\d{2}-\d{2}/)?.[0]

/**
 * 读出一组修改；count 为交给模型的已有记忆条数。编号不存在、重复修改同一条、格式不对的一律丢弃；
 * 去掉标点就什么都不剩的句子（照抄示例里的「…」）也不算数，免得把一条记忆改写成省略号。
 */
export const readOps = (list: unknown[], count: number): MemoryOp[] => {
  const ops: MemoryOp[] = []
  const touched = new Set<number>()
  for (const raw of list) {
    if (!isRecord(raw) || ops.length >= MAX_OPS) {
      continue
    }
    const text = normalizeText(raw.text)
    if (raw.op === 'add') {
      if (isMeaningful(text)) {
        ops.push({ op: 'add', text, ...readMeta(raw) })
      }
      continue
    }
    const index = toIndex(raw.id, count)
    if (index === null || touched.has(index)) {
      continue
    }
    if (raw.op === 'update' && isMeaningful(text)) {
      touched.add(index)
      ops.push({ op: 'update', index, text, ...readMeta(raw) })
    } else if (raw.op === 'delete') {
      touched.add(index)
      ops.push({ op: 'delete', index, ...(raw.asked === true ? { asked: true } : {}) })
    } else if (raw.op === 'unsure') {
      touched.add(index)
      ops.push({ op: 'unsure', index })
    }
  }
  return ops
}

/** 解析提取结果里的修改。无法解析时返回 null。 */
export const parseOps = (output: string, count: number): MemoryOp[] | null => {
  const body = extractJson(output)
  return isRecord(body) && Array.isArray(body.ops) ? readOps(body.ops, count) : null
}

export type OpContext = {
  now: number
  createId: () => string
  /** 这次提取所在的对话，记为新增与改写条目的出处 */
  source?: string
  /** 这段对话的角色 */
  characterId: string
  /** 角色是否被隔离（见 isSealed） */
  sealed: boolean
  /** 这几轮对话里，用户确实明确提出过记住或忘记的要求（见 extract.ts 的 isMemoryRequest） */
  asked: boolean
  /** 用户删掉的记忆的指纹（见 Tombstone）：同一句话不再自动记回来 */
  forgotten?: ReadonlySet<string>
}

type Placement = Pick<MemoryItem, 'scope' | 'kind' | 'date' | 'origin'> & { sensitive: boolean }

/**
 * 一条新内容该放到哪里。模型的判断只是参考，规矩在这里：
 * - 只有现实生活进「关于你」：不是现实（或没说是不是）的，一律留在角色名下，算故事进展或约定与回忆；
 * - 敏感的事、只属于这段关系的事，留在听到它的角色那里；
 * - 被隔离的角色什么都不往「关于你」里写；
 * - 相处方式（怎么称呼、怎么说话）是对这一个角色提的要求，也是「记住：你必须……」这类话最容易落脚的地方：
 *   只留在被要求的角色名下，不让一句话改掉所有角色的性子；要让大家都知道，由用户在记忆页里挪；
 * - 模型没说放哪里时，放在角色名下——范围只会由用户亲手放宽。
 */
const place = (meta: OpMeta, ctx: OpContext): Placement => {
  const real = meta.real === true
  const sensitive = meta.sensitive === true
  const kind = real ? meta.kind : meta.kind === 'bond' ? 'bond' : 'story'
  const shared =
    real &&
    !ctx.sealed &&
    !sensitive &&
    meta.scope === 'shared' &&
    kind !== 'bond' &&
    kind !== 'story' &&
    kind !== 'manner'
  return {
    scope: shared ? SHARED : ctx.characterId,
    kind,
    // 日期只属于计划与发生过的事：「住在上海」这样的情况即使模型填了日期也不要
    date: kind === 'basic' || kind === 'preference' || kind === 'manner' ? undefined : meta.date,
    origin: ctx.asked && meta.asked === true ? 'asked' : 'auto',
    sensitive,
  }
}

/**
 * 把修改应用到记忆上；snapshot 是提取时交给模型的那份条目（编号以它为准，只含这个角色看得到的）。
 * 自动流程不能改写或删除用户亲手写下、明确要求记住的条目：这样的修改改为把原条目标为待确认，
 * 新的说法另记一条，由用户在记忆页里决定——除非这次修改本身就是用户明确要求的。
 */
export const applyOps = (
  current: MemoryItem[],
  snapshot: MemoryItem[],
  ops: MemoryOp[],
  ctx: OpContext
): { items: MemoryItem[]; changes: MemoryChange[] } => {
  let items = current
  const changes: MemoryChange[] = []
  const { now } = ctx
  const reachable = (item: MemoryItem) =>
    item.scope === ctx.characterId || (item.scope === SHARED && !ctx.sealed)

  /** 用户删掉过这句话：除非这次是用户明确要求记住的，否则不记回来 */
  const forgotten = (text: string, explicit: boolean) =>
    !explicit && ctx.forgotten?.has(printOf(text)) === true

  const add = (text: string, placed: Placement) => {
    const print = fingerprint(text)
    if (
      !print ||
      forgotten(text, placed.origin === 'asked') ||
      isScopeFull(items, placed.scope) ||
      // 这个角色看得到的范围里已经有同一句话
      items.some((item) => reachable(item) && fingerprint(item.text) === print)
    ) {
      return
    }
    const item: MemoryItem = {
      id: ctx.createId(),
      text,
      createdAt: now,
      updatedAt: now,
      scope: placed.scope,
      ...(placed.kind ? { kind: placed.kind } : {}),
      ...(placed.date ? { date: placed.date } : {}),
      origin: placed.origin,
      ...(placed.sensitive ? { sensitive: true } : {}),
      status: 'active',
      ...(ctx.source ? { sources: [ctx.source] } : {}),
    }
    items = [...items, item]
    changes.push({ op: 'add', id: item.id, text: item.text, scope: item.scope })
  }

  const markUnsure = (existing: MemoryItem) => {
    if (existing.status === 'unsure') {
      return
    }
    items = items.map((item) => (item.id === existing.id ? { ...item, status: 'unsure' } : item))
    changes.push({ op: 'unsure', id: existing.id, text: existing.text, prev: existing })
  }

  for (const op of ops) {
    if (op.op === 'add') {
      add(op.text, place(op, ctx))
      continue
    }
    // 提取期间用户可能已手动改动或删除了这一条：以用户的改动为准，跳过。
    const target = snapshot[op.index]
    const existing = target && items.find((item) => item.id === target.id)
    if (!existing || existing.text !== target.text || !reachable(existing)) {
      continue
    }
    if (op.op === 'unsure') {
      markUnsure(existing)
      continue
    }
    const explicit = ctx.asked && op.asked === true
    const locked = isProtected(existing) && !explicit
    if (op.op === 'delete') {
      if (locked) {
        markUnsure(existing)
      } else {
        items = items.filter((item) => item.id !== existing.id)
        changes.push({ op: 'delete', id: existing.id, text: existing.text, prev: existing })
      }
      continue
    }
    if (fingerprint(op.text) === fingerprint(existing.text) || forgotten(op.text, explicit)) {
      continue
    }
    const placed = place(op, ctx)
    // 现实里的事不能被故事里的话改写；「关于你」里的条目也不能被改成带着敏感内容的句子：这样的内容另记在角色名下
    const fiction =
      op.real !== true &&
      (existing.scope === SHARED ||
        (existing.kind !== undefined && existing.kind !== 'story' && existing.kind !== 'bond'))
    const foreign =
      fiction || (existing.scope === SHARED && placed.sensitive && existing.sensitive !== true)
    if (locked || foreign) {
      if (locked && !foreign) {
        markUnsure(existing)
      }
      // 新的一条不会比原条目的范围更宽
      add(op.text, { ...placed, scope: existing.scope === SHARED ? placed.scope : existing.scope })
      continue
    }
    const next = withSources(
      {
        ...rewrite(existing, op.text, now),
        // 明确的更正同时了结「待确认」
        status: 'active',
        ...(op.real === true && placed.kind ? { kind: placed.kind } : {}),
        ...(placed.date ? { date: placed.date } : {}),
        ...(placed.sensitive ? { sensitive: true } : {}),
        ...(explicit ? { origin: 'asked' as const } : {}),
      },
      // 手动添加（没有出处）的条目保持没有出处：它们不随某个对话的删除而忘掉。
      existing.sources && ctx.source
        ? mergeSources(existing.sources, [ctx.source])
        : existing.sources
    )
    items = items.map((item) => (item.id === existing.id ? next : item))
    changes.push({
      op: 'update',
      id: existing.id,
      text: op.text,
      before: existing.text,
      prev: existing,
    })
  }
  return { items, changes }
}

/**
 * 撤销一组修改（按相反顺序）。之后又被改动过的条目不动：
 * 只撤销仍与当时结果一致的部分，不覆盖用户后来的编辑。
 * restoreDeleted 为 false 时只撤销新增与改写、不找回当时删掉的内容（删除对话内容时“一并忘掉”用）。
 */
export const undoChanges = (
  current: MemoryItem[],
  changes: MemoryChange[],
  now: number,
  restoreDeleted = true
): MemoryItem[] => {
  let items = current
  for (const change of [...changes].reverse()) {
    const existing = items.find((item) => item.id === change.id)
    if (change.op === 'add') {
      if (existing && existing.text === change.text) {
        items = items.filter((item) => item.id !== change.id)
      }
    } else if (change.op === 'update') {
      if (existing && existing.text === change.text && (change.prev || change.before)) {
        const restored: MemoryItem = change.prev ?? {
          ...existing,
          text: change.before as string,
          updatedAt: now,
        }
        items = items.map((item) => (item.id === change.id ? restored : item))
      }
    } else if (change.op === 'unsure') {
      if (existing && existing.text === change.text && existing.status === 'unsure') {
        items = items.map((item) => (item.id === change.id ? { ...item, status: 'active' } : item))
      }
    } else if (restoreDeleted && !existing) {
      const restored: MemoryItem = change.prev ?? {
        id: change.id,
        text: change.text,
        createdAt: now,
        updatedAt: now,
        scope: SHARED,
        origin: 'auto',
        status: 'active',
      }
      if (!isScopeFull(items, restored.scope)) {
        items = [...items, restored]
      }
    }
  }
  return items
}
