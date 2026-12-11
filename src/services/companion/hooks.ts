import { createId } from '../../utils/id.js'
import { readLocal, writeLocal } from '../localStore.js'

/**
 * 「话头」：角色下次见到用户时想问、想说的一句话，是角色主动开口的来源。
 * 每天整理记忆时会挑出值得问的事（计划的日子到了、某条记忆待确认）放到这里；之后的日记也往这里放它自己的话头。
 * 用过的话头不再出现，没用上的三天后过期。这里只负责保存与查询，怎么展示由对话那边决定。
 */

export type Hook = {
  id: string
  /** 由哪个角色来问 */
  characterId: string
  /** 一句简短的问话，如「考得怎么样？」 */
  text: string
  /** 为什么问：plan（计划的日子到了）、unsure（记忆待确认）；日记的话头用它自己的理由 */
  reason: string
  /** 相关的那条记忆 */
  itemId?: string
  createdAt: number
  expiresAt: number
  /** 已经用过的时间；用过或过期的话头留档一阵子，只为不再重复提起同一件事 */
  consumedAt?: number
}

export type HookCandidate = Pick<Hook, 'characterId' | 'text' | 'reason' | 'itemId'>

/** 没用上的话头三天后过期 */
export const HOOK_TTL = 3 * 24 * 60 * 60 * 1000
/** 用过或过期的话头再留这么久：这期间同一件事不再提起 */
const HOOK_KEEP = 30 * 24 * 60 * 60 * 1000
/** 每个角色最多留着这么多条等着用的话头，多了说明用户很久没来，旧的没有意义 */
const MAX_ACTIVE = 5
const MAX_TEXT = 120

const isActive = (hook: Hook, now: number) => hook.consumedAt === undefined && hook.expiresAt > now

/** 丢掉留档期已过的话头 */
export const pruneHooks = (hooks: Hook[], now: number): Hook[] =>
  hooks.filter((hook) => Math.max(hook.expiresAt, hook.consumedAt ?? 0) + HOOK_KEEP > now)

/** 某个角色此刻可以用的话头，新的在前 */
export const activeHooks = (hooks: Hook[], characterId: string, now: number): Hook[] =>
  hooks
    .filter((hook) => hook.characterId === characterId && isActive(hook, now))
    .sort((a, b) => b.createdAt - a.createdAt)

/**
 * 加入新的话头。同一条记忆、同一个理由的话头在留档期内只提一次（不管上一次用没用上）；
 * 没有关联记忆的按文字去重。每个角色等着用的话头超过上限时，最旧的作废。
 */
export const mergeHooks = (
  hooks: Hook[],
  candidates: HookCandidate[],
  now: number,
  newId: () => string = createId
): { hooks: Hook[]; added: Hook[] } => {
  let next = pruneHooks(hooks, now)
  const added: Hook[] = []
  for (const candidate of candidates) {
    const text = candidate.text.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT)
    if (!text || !candidate.characterId) {
      continue
    }
    const repeated = next.some(
      (hook) =>
        hook.characterId === candidate.characterId &&
        (candidate.itemId !== undefined
          ? hook.itemId === candidate.itemId && hook.reason === candidate.reason
          : hook.text === text)
    )
    if (repeated) {
      continue
    }
    const hook: Hook = {
      id: newId(),
      characterId: candidate.characterId,
      text,
      reason: candidate.reason,
      ...(candidate.itemId === undefined ? {} : { itemId: candidate.itemId }),
      createdAt: now,
      expiresAt: now + HOOK_TTL,
    }
    next = [...next, hook]
    added.push(hook)
  }
  // 每个角色只留最新的几条等着用，其余标为已用（留档，不再提起）
  const overflow = new Set(
    [...new Set(next.map((hook) => hook.characterId))].flatMap((characterId) =>
      activeHooks(next, characterId, now)
        .slice(MAX_ACTIVE)
        .map((hook) => hook.id)
    )
  )
  return {
    hooks: next.map((hook) => (overflow.has(hook.id) ? { ...hook, consumedAt: now } : hook)),
    added: added.filter((hook) => !overflow.has(hook.id)),
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/** 读取保存的话头；结构不对的丢弃 */
export const readHooks = (value: unknown): Hook[] =>
  (Array.isArray(value) ? value : []).flatMap((raw): Hook[] =>
    isRecord(raw) &&
    typeof raw.id === 'string' &&
    typeof raw.characterId === 'string' &&
    typeof raw.text === 'string' &&
    typeof raw.reason === 'string' &&
    typeof raw.createdAt === 'number' &&
    typeof raw.expiresAt === 'number'
      ? [
          {
            id: raw.id,
            characterId: raw.characterId,
            text: raw.text,
            reason: raw.reason,
            ...(typeof raw.itemId === 'string' ? { itemId: raw.itemId } : {}),
            createdAt: raw.createdAt,
            expiresAt: raw.expiresAt,
            ...(typeof raw.consumedAt === 'number' ? { consumedAt: raw.consumedAt } : {}),
          },
        ]
      : []
  )

// ---------- 保存在本机 ----------

const STORAGE_KEY = 'jingxi:hooks'

let cache: Hook[] | undefined

const load = (): Hook[] => {
  if (cache === undefined) {
    try {
      cache = readHooks(JSON.parse(readLocal(STORAGE_KEY) ?? '[]'))
    } catch {
      cache = []
    }
  }
  return cache
}

const store = (hooks: Hook[]) => {
  cache = hooks
  writeLocal(STORAGE_KEY, JSON.stringify(hooks))
}

/** 这个角色此刻可以用的话头，新的在前 */
export const listHooks = (characterId: string, now = Date.now()): Hook[] =>
  activeHooks(load(), characterId, now)

/** 话头用上了（角色已经拿它开口）：之后不再出现 */
export const consumeHook = (id: string, now = Date.now()) => {
  const hooks = load()
  if (hooks.some((hook) => hook.id === id && hook.consumedAt === undefined)) {
    store(hooks.map((hook) => (hook.id === id ? { ...hook, consumedAt: now } : hook)))
  }
}

/** 加入一批话头（整理记忆、写日记时调用），返回真正加进去的 */
export const addHooks = (candidates: HookCandidate[], now = Date.now()): Hook[] => {
  const result = mergeHooks(load(), candidates, now)
  store(result.hooks)
  return result.added
}

/** 一条记忆被删掉或角色被删除后，相关的话头作废 */
export const dropHooks = (match: (hook: Hook) => boolean) => {
  const hooks = load()
  if (hooks.some(match)) {
    store(hooks.filter((hook) => !match(hook)))
  }
}
