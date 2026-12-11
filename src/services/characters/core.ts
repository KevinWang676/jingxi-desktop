import {
  isMetaField,
  JINGXI_ID,
  MAX_REVISIONS,
  normalizeCharacter,
  type Character,
  type FieldOrigin,
} from './types.js'

/**
 * 角色档案的修改规则，只做纯计算：改动时记下来历与旧值、恢复、内置卡的刷新、旧设置的迁移、导入导出。
 * 读写文件与界面状态在 store.ts。
 */

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * 新对话开头角色说的话：按此刻的关系模式选。故事模式有自己的开场（从一个场景开始），
 * 没有写过时（旧的档案、导入的角色卡）沿用平常的开场白。
 */
export const greetingOf = (character: Pick<Character, 'mode' | 'greeting' | 'storyGreeting'>) =>
  character.mode === 'story' && character.storyGreeting
    ? character.storyGreeting
    : character.greeting

/** 开场白在档案里存在哪个字段：故事模式改的是故事的开场，平常的开场白不动 */
export const greetingField = (character: Pick<Character, 'mode'>) =>
  character.mode === 'story' ? 'storyGreeting' : 'greeting'

/** 连续修改同一个字段，这么久以内只记一份旧值（最早的那份）：逐字输入不会把修订记录刷满 */
const COALESCE_WINDOW = 10 * 60 * 1000

export type CharacterPatch = Partial<
  Omit<
    Character,
    | 'id'
    | 'schema'
    | 'builtin'
    | 'builtinRev'
    | 'origin'
    | 'revisions'
    | 'createdAt'
    | 'updatedAt'
    | 'chatBackground'
  >
>

/**
 * 修改角色档案：补丁先经过与读盘相同的校验，真正变化的字段才生效。
 * 这些字段记下来历（user 或 ai），改动前的值存入 revisions（新的在前，最多 10 份）。
 * 没有任何变化时返回原对象。
 */
export const applyPatch = (
  character: Character,
  patch: CharacterPatch,
  by: Extract<FieldOrigin, 'user' | 'ai'>,
  now = Date.now()
): { character: Character; changed: string[] } => {
  const candidate = normalizeCharacter({ ...character, ...patch }, now)
  if (!candidate) {
    // 名字被清空等：补丁无效，保持原样
    return { character, changed: [] }
  }
  const before = character as unknown as Record<string, unknown>
  const after = candidate as unknown as Record<string, unknown>
  const changed = Object.keys(patch).filter(
    (field) => !isMetaField(field) && !same(before[field], after[field])
  )
  if (changed.length === 0) {
    return { character, changed }
  }
  const previous = Object.fromEntries(changed.map((field) => [field, before[field]]))
  const latest = character.revisions[0]
  const coalesce =
    latest !== undefined &&
    now - latest.at < COALESCE_WINDOW &&
    changed.every((field) => Object.hasOwn(latest.fields, field)) &&
    changed.every((field) => character.origin[field] === by)
  const next: Character = {
    ...candidate,
    origin: { ...character.origin, ...Object.fromEntries(changed.map((field) => [field, by])) },
    revisions: coalesce
      ? character.revisions
      : [{ at: now, fields: previous }, ...character.revisions].slice(0, MAX_REVISIONS),
    updatedAt: Math.max(now, character.updatedAt + 1),
  }
  return { character: next, changed }
}

const isEmpty = (value: unknown) =>
  value === '' || value === null || value === undefined || (Array.isArray(value) && !value.length)

/** 某个字段最早的一份旧值（最接近原样）；没有修订记录时为 undefined */
const originalOf = (character: Character, field: string): { value: unknown } | undefined => {
  for (let index = character.revisions.length - 1; index >= 0; index--) {
    const { fields } = character.revisions[index]
    if (Object.hasOwn(fields, field)) {
      return { value: fields[field] }
    }
  }
  return undefined
}

/**
 * 字段是否显示「已修改」并可以「恢复原样」：用户亲手改过、或采纳过「让 AI 帮我改」的改动，留有旧值，且旧值不是空的。
 * 原创角色里用户自己写的内容没有「原样」可言；模型刚生成、还没人动过的字段没有旧值，也不算。
 */
export const isModified = (character: Character, field: string): boolean => {
  const by = character.origin[field]
  if ((by !== 'user' && by !== 'ai') || (by === 'user' && character.source.type === 'original')) {
    return false
  }
  const original = originalOf(character, field)
  const current = (character as unknown as Record<string, unknown>)[field]
  return original !== undefined && !isEmpty(original.value) && !same(original.value, current)
}

/**
 * 恢复原样：字段回到最早留存的旧值，来历标记与这个字段的修订记录一并清除
 * （不再算用户改过的内容，内置卡之后的更新可以照常覆盖它）。
 */
export const restoreField = (character: Character, field: string, now = Date.now()): Character => {
  const original = originalOf(character, field)
  if (!original || isMetaField(field)) {
    return character
  }
  const restored = normalizeCharacter({ ...character, [field]: original.value }, now)
  if (!restored) {
    return character
  }
  return {
    ...restored,
    origin: Object.fromEntries(Object.entries(character.origin).filter(([key]) => key !== field)),
    revisions: character.revisions.flatMap((revision) => {
      const fields = Object.fromEntries(
        Object.entries(revision.fields).filter(([key]) => key !== field)
      )
      return Object.keys(fields).length > 0 ? [{ ...revision, fields }] : []
    }),
    updatedAt: Math.max(now, character.updatedAt + 1),
  }
}

/** 撤回某一次修改：把那一份修订里的旧值写回去（这次写回本身也记一份修订，可以再撤回） */
export const restoreRevision = (character: Character, index: number, now = Date.now()) => {
  const revision = character.revisions.at(index)
  if (!revision) {
    return { character, changed: [] as string[] }
  }
  const patch = Object.fromEntries(
    Object.entries(revision.fields).filter(([field]) => !isMetaField(field))
  )
  return applyPatch(character, patch as CharacterPatch, 'user', now)
}

/** 用户或模型动过的字段：内置卡刷新与换语言时都不碰 */
const isOwned = (character: Character, field: string) =>
  character.origin[field] === 'user' || character.origin[field] === 'ai'

/**
 * 内置卡升级：记录的版本比应用自带的旧时，没被动过的内容字段换成新版，用户的修改、头像、声音与开关保持不动。
 * 不算一次修改：不记修订，也不改 updatedAt 之外的任何元数据。
 */
export const refreshBuiltin = (
  stored: Character,
  fresh: Character,
  fields: readonly (keyof Character)[],
  rev: number,
  now = Date.now()
): Character => {
  if ((stored.builtinRev ?? 0) >= rev) {
    return stored
  }
  const next: Record<string, unknown> = { ...stored, builtin: true, builtinRev: rev }
  for (const field of fields) {
    if (!isOwned(stored, field)) {
      next[field] = fresh[field]
    }
  }
  return { ...(next as Character), updatedAt: Math.max(now, stored.updatedAt + 1) }
}

/**
 * 切换界面语言后，内置卡里仍是另一种语言原文的字段换成当前语言；改过的字段不动。
 * 没有可换的内容时返回原对象。
 */
export const relocalizeBuiltin = (
  stored: Character,
  other: Character,
  current: Character,
  fields: readonly (keyof Character)[]
): Character => {
  const next: Record<string, unknown> = { ...stored }
  let changed = false
  for (const field of fields) {
    if (!isOwned(stored, field) && same(stored[field], other[field])) {
      next[field] = current[field]
      changed ||= !same(other[field], current[field])
    }
  }
  return changed ? (next as Character) : stored
}

/**
 * 旧版的全局角色设定并入鲸喜的档案：AI 的名字成为鲸喜的名字（与默认不同才算用户的设定），
 * 「性格与说话方式」成为「我的理解」。重复执行结果相同；已经有「我的理解」时不覆盖。
 */
export const applyLegacyPersona = (
  jingxi: Character,
  legacy: { assistantName: string; persona: string },
  now = Date.now()
): Character => {
  const name = legacy.assistantName.trim()
  const persona = legacy.persona.trim()
  const patch: CharacterPatch = {
    ...(name && name !== jingxi.name ? { name } : {}),
    ...(persona && !jingxi.userNotes ? { userNotes: persona } : {}),
  }
  const { character } = applyPatch(jingxi, patch, 'user', now)
  // 迁移不是一次编辑：没有「旧值」可恢复，不留修订
  return character === jingxi ? jingxi : { ...character, revisions: jingxi.revisions }
}

/**
 * 设定或取消角色的默认聊天背景（backgroundId 为 null 是取消）。这是显示偏好，不是档案内容：
 * 不记来历、不留修订，对话里也不会出现「角色设定已更新」。没有变化时返回原对象。
 */
export const setChatBackground = (
  character: Character,
  backgroundId: string | null,
  now = Date.now()
): Character => {
  if ((character.chatBackground ?? null) === backgroundId) {
    return character
  }
  const next = normalizeCharacter(
    { ...character, chatBackground: backgroundId ?? undefined, updatedAt: now },
    now
  )
  return next ? { ...next, updatedAt: Math.max(now, character.updatedAt + 1) } : character
}

/** 复制角色：新的 ID 与时间，不带修订记录；内置角色的副本是一个普通的原创角色 */
export const duplicateOf = (
  character: Character,
  id: string,
  name: string,
  now = Date.now()
): Character | null =>
  normalizeCharacter(
    {
      ...character,
      id,
      name,
      builtin: undefined,
      builtinRev: undefined,
      source: character.builtin ? { ...character.source, type: 'original' } : character.source,
      revisions: [],
      createdAt: now,
      updatedAt: now,
    },
    now
  )

/** 导出文件的标记：导入时据此认出是鲸喜日记的角色文件 */
export const CHARACTER_FILE_FORMAT = 'jingxi.character'

/**
 * 导出为角色文件（JSON）。不带修订记录；头像、声音样本与默认聊天背景是本机文件库里的 ID，在别的电脑上没有意义，一并去掉。
 */
export const toCharacterFile = (character: Character): string => {
  const card: Record<string, unknown> = {
    ...character,
    avatar: null,
    voice: { ...character.voice, clipId: null },
    revisions: [],
  }
  delete card.builtin
  delete card.builtinRev
  // 默认聊天背景是本机图库里的 ID，同样不带出去
  delete card.chatBackground
  return JSON.stringify({ format: CHARACTER_FILE_FORMAT, version: 1, character: card }, null, 2)
}

/**
 * 读入角色文件，得到一张新的角色卡（新的 ID，不会覆盖已有角色）。不是角色文件或内容不合法时返回 null。
 * 导入的鲸喜是一个普通角色：内置身份只属于应用自带的那一个。
 */
export const fromCharacterFile = (json: string, id: string, now = Date.now()): Character | null => {
  let file: unknown
  try {
    file = JSON.parse(json)
  } catch {
    return null
  }
  const record = file as { format?: unknown; character?: unknown } | null
  if (
    typeof record !== 'object' ||
    record === null ||
    record.format !== CHARACTER_FILE_FORMAT ||
    typeof record.character !== 'object' ||
    record.character === null
  ) {
    return null
  }
  const card = record.character as Record<string, unknown>
  const source = (card.source ?? {}) as Record<string, unknown>
  return normalizeCharacter(
    {
      ...card,
      id,
      avatar: null,
      // 文件里即使带着背景 ID，也是别人电脑上的
      chatBackground: undefined,
      source: { ...source, type: source.type === 'builtin' ? 'imported' : source.type },
      revisions: [],
      createdAt: now,
      updatedAt: now,
    },
    now
  )
}

/**
 * 角色栏的顺序：鲸喜固定在最前，其余按最近一次对话的时间排列，还没聊过的按创建时间。
 * lastChat 是各角色最近一次对话的更新时间。
 */
export const orderCharacters = (
  characters: Character[],
  lastChat: ReadonlyMap<string, number>
): Character[] => {
  const recency = (character: Character) => lastChat.get(character.id) ?? character.createdAt
  return [...characters].sort((a, b) =>
    a.id === JINGXI_ID ? -1 : b.id === JINGXI_ID ? 1 : recency(b) - recency(a)
  )
}

/** 对话所属的角色：没有记录、或角色已不存在（被删除、尚未导入）的都归鲸喜 */
export const resolveCharacterId = (
  characterId: string | undefined,
  known: ReadonlySet<string> | ((id: string) => boolean)
): string => {
  const has = typeof known === 'function' ? known : (id: string) => known.has(id)
  return characterId !== undefined && has(characterId) ? characterId : JINGXI_ID
}
