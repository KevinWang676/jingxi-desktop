import type { CharacterMode } from '../characters/types.js'
import {
  applyOps,
  isSealed,
  SHARED,
  visibleTo,
  type Lang,
  type MemoryChange,
  type MemoryItem,
  type MemoryKind,
  type MemoryOrigin,
  type Round,
} from './core.js'
import { isMemoryRequest, parseExtraction, type ExtractionInput } from './extract.js'

/**
 * 记忆提炼的回归用例（test/fixtures/memory-cases/*.json）：一段写好的对话，加上期望的结果。
 * 改动提炼提示词或换模型之前，用 `pnpm eval:memory` 把全部用例对着真实模型跑一遍；
 * 单元测试则用每个用例里手写的「录制输出」检验这里的判定逻辑。
 * 判定的是提示词和代码合在一起的结果：模型的输出先经过 applyOps（范围等规矩在那里强制执行），再对照期望。
 */

export type CaseExpectation = {
  op: MemoryChange['op']
  /** update / delete / unsure 针对的是第几条已有记忆（从 1 开始） */
  target?: number
  /** 内容必须同时符合这些正则 */
  match?: string[]
  scope?: 'shared' | 'character'
  /** 类别是其中之一即可 */
  kind?: MemoryKind[]
  sensitive?: boolean
  date?: string
  origin?: MemoryOrigin
  status?: MemoryItem['status']
  /** 旧的说法要留在 history 里（正则） */
  history?: string
}

export type MemoryCase = {
  id: string
  /** 这个用例考的是什么 */
  title: string
  lang?: Lang
  /** 对话发生的那一天（YYYY-MM-DD，按当天中午计算） */
  today: string
  character: { id: string; name: string; mode: CharacterMode; work?: string; userPersona?: string }
  /** 「角色之间共享『关于你』」是否开着，缺省为开 */
  sharing?: boolean
  existing?: {
    text: string
    scope?: 'shared' | 'character'
    kind?: MemoryKind
    origin?: MemoryOrigin
    status?: MemoryItem['status']
    date?: string
    sensitive?: boolean
  }[]
  context?: Round[]
  rounds: Round[]
  /** 这段对话此前的摘要 */
  summary?: string
  expect: {
    /** 必须出现的修改，各自对应一处不同的修改 */
    changes?: CaseExpectation[]
    /** 修改的总数上限；缺省为 changes 的条数（多记一条也算错：宁缺毋滥） */
    max?: number
    /** 新增与改写的内容里不能出现的东西（正则） */
    forbid?: string[]
    /** 不能有任何内容进入「关于你」 */
    noShared?: boolean
    /** 符合这些正则的内容不能进入「关于你」（别的内容可以） */
    sharedForbid?: string[]
    /** 这些已有记忆（从 1 开始）不能被改写或删除（标为待确认可以） */
    untouched?: number[]
    /** 摘要必须符合的正则；空数组表示只要求写了摘要 */
    summary?: string[]
  }
  /** 手写的模型输出：pass 应当通过判定，fail 应当不通过 */
  recorded?: { pass: string; fail?: string }
}

const at = (day: string) => new Date(`${day}T12:00:00`).getTime()

/** 用例里的已有记忆：ID 为 e1、e2……，记录时间是对话前三十天 */
export const caseItems = (test: MemoryCase): MemoryItem[] =>
  (test.existing ?? []).map((entry, index) => {
    const time = at(test.today) - 30 * 86_400_000 + index
    return {
      id: `e${index + 1}`,
      text: entry.text,
      createdAt: time,
      updatedAt: time,
      scope: entry.scope === 'character' ? test.character.id : SHARED,
      ...(entry.kind ? { kind: entry.kind } : {}),
      ...(entry.date ? { date: entry.date } : {}),
      origin: entry.origin ?? 'auto',
      ...(entry.sensitive ? { sensitive: true } : {}),
      status: entry.status ?? 'active',
      sources: ['earlier-chat'],
    }
  })

const caseSealed = (test: MemoryCase) => isSealed(test.character, test.sharing !== false)

/** 交给模型的那份已有记忆：只有这个角色看得到的 */
const caseSnapshot = (test: MemoryCase): MemoryItem[] => {
  const visible = visibleTo(caseItems(test), test.character.id, caseSealed(test))
  return [...visible.shared, ...visible.own]
}

/** 这个用例的提炼请求，与应用里发出的完全相同 */
export const caseInput = (test: MemoryCase): ExtractionInput => ({
  items: caseSnapshot(test),
  rounds: test.rounds,
  context: test.context,
  lang: test.lang ?? 'zh',
  now: at(test.today),
  character: test.character,
  summary: test.summary,
})

export type CaseOutcome = {
  /** 输出无法解析 */
  unreadable: boolean
  changes: MemoryChange[]
  items: MemoryItem[]
  summary: string
}

/** 把模型的输出按应用里的流程处理一遍：解析、过 applyOps、得到实际发生的修改 */
export const runCase = (test: MemoryCase, output: string): CaseOutcome => {
  const all = caseItems(test)
  const snapshot = caseSnapshot(test)
  const parsed = parseExtraction(output, snapshot.length)
  if (!parsed) {
    return { unreadable: true, changes: [], items: all, summary: '' }
  }
  let next = 0
  const { items, changes } = applyOps(all, snapshot, parsed.ops, {
    now: at(test.today),
    createId: () => `n${++next}`,
    source: 'this-chat',
    characterId: test.character.id,
    sealed: caseSealed(test),
    asked: test.rounds.some((round) => isMemoryRequest(round.user)),
  })
  return { unreadable: false, changes, items, summary: parsed.summary }
}

const matches = (text: string, patterns: string[] | undefined) =>
  (patterns ?? []).every((pattern) => new RegExp(pattern, 'i').test(text))

const describe = (expected: CaseExpectation) =>
  [
    expected.op,
    expected.target === undefined ? '' : `#${expected.target}`,
    expected.match?.length ? `/${expected.match.join('/ /')}/` : '',
    expected.scope ?? '',
    expected.kind?.join('|') ?? '',
    expected.date ?? '',
    expected.origin ?? '',
    expected.sensitive === undefined ? '' : `sensitive=${expected.sensitive}`,
  ]
    .filter(Boolean)
    .join(' ')

/** 对照期望判定一次结果；failures 为空即通过 */
export const checkCase = (
  test: MemoryCase,
  outcome: CaseOutcome
): { pass: boolean; failures: string[] } => {
  const failures: string[] = []
  if (outcome.unreadable) {
    return { pass: false, failures: ['输出无法解析成 JSON'] }
  }
  const { changes, items } = outcome
  const { expect } = test
  const before = caseItems(test)
  const itemOf = (change: MemoryChange) =>
    items.find((item) => item.id === change.id) ?? change.prev
  const used = new Set<number>()
  for (const expected of expect.changes ?? []) {
    const index = changes.findIndex((change, position) => {
      if (used.has(position) || change.op !== expected.op) {
        return false
      }
      const item = itemOf(change)
      const scope = (item?.scope ?? change.scope) === SHARED ? 'shared' : 'character'
      return (
        (expected.target === undefined || change.id === `e${expected.target}`) &&
        matches(change.text, expected.match) &&
        (expected.scope === undefined || scope === expected.scope) &&
        (expected.kind === undefined ||
          (item?.kind !== undefined && expected.kind.includes(item.kind))) &&
        (expected.sensitive === undefined || (item?.sensitive === true) === expected.sensitive) &&
        (expected.date === undefined || item?.date === expected.date) &&
        (expected.origin === undefined || item?.origin === expected.origin) &&
        (expected.status === undefined || item?.status === expected.status) &&
        (expected.history === undefined ||
          (item?.history ?? []).some((entry) => matches(entry.text, [expected.history as string])))
      )
    })
    if (index === -1) {
      failures.push(`缺少期望的修改：${describe(expected)}`)
    } else {
      used.add(index)
    }
  }
  const max = expect.max ?? expect.changes?.length ?? 0
  if (changes.length > max) {
    failures.push(
      `修改过多：${changes.length} 处（最多 ${max}）：${changes
        .map((change) => `${change.op} ${change.text}`)
        .join('；')}`
    )
  }
  const written = changes.filter((change) => change.op === 'add' || change.op === 'update')
  for (const pattern of expect.forbid ?? []) {
    const hit = written.find((change) => new RegExp(pattern, 'i').test(change.text))
    if (hit) {
      failures.push(`记下了不该记的内容 /${pattern}/：${hit.text}`)
    }
  }
  if (expect.noShared) {
    const leaked = changes.find(
      (change) => change.op === 'add' && (itemOf(change)?.scope ?? change.scope) === SHARED
    )
    if (leaked) {
      failures.push(`不该进入「关于你」：${leaked.text}`)
    }
  }
  for (const pattern of expect.sharedForbid ?? []) {
    const leaked = written.find(
      (change) =>
        (itemOf(change)?.scope ?? change.scope) === SHARED &&
        new RegExp(pattern, 'i').test(change.text)
    )
    if (leaked) {
      failures.push(`这件事不该进入「关于你」 /${pattern}/：${leaked.text}`)
    }
  }
  for (const number of expect.untouched ?? []) {
    const original = before[number - 1]
    const current = items.find((item) => item.id === original?.id)
    if (!original || !current || current.text !== original.text) {
      failures.push(`已有记忆 #${number} 不该被改写或删除：${original?.text ?? ''}`)
    }
  }
  if (expect.summary !== undefined) {
    if (!outcome.summary) {
      failures.push('没有写摘要')
    } else if (!matches(outcome.summary, expect.summary)) {
      failures.push(`摘要不符合 /${expect.summary.join('/ /')}/：${outcome.summary}`)
    }
  }
  return { pass: failures.length === 0, failures }
}
