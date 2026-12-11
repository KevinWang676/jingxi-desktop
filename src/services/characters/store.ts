import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { readLocal, writeLocal } from '../localStore.js'
import { clearLegacyPersona, readLegacyPersona, useSettings, type Locale } from '../settings.js'
import { getAutoplayDefault } from '../voice/defaults.js'
import {
  applyLegacyPersona,
  applyPatch,
  duplicateOf,
  refreshBuiltin,
  relocalizeBuiltin,
  restoreField as restoreFieldOf,
  restoreRevision as restoreRevisionOf,
  setChatBackground as setChatBackgroundOf,
  toCharacterFile,
  type CharacterPatch,
} from './core.js'
import { BUILTIN_FIELDS, createJingxi, JINGXI_REV } from './jingxi.js'
import { deleteCharacterFile, loadCharacterFiles, saveCharacterFile } from './storage.js'
import {
  createCharacter,
  JINGXI_ID,
  LIMITS,
  normalizeCharacter,
  type Character,
  type FieldOrigin,
} from './types.js'

export type { Character, CharacterPatch }
export { JINGXI_ID }

/**
 * 角色：一组角色档案，加上当前选中的角色。档案保存在本机（见 storage.ts），启动时全部读入。
 * 鲸喜是应用自带的角色，始终存在、排在最前、不能删除。
 */
type CharacterState = {
  ready: boolean
  /** 按创建时间排列；界面上的顺序（鲸喜在前、最近聊过的在前）由角色栏决定 */
  characters: Character[]
  /** 当前选中的角色：边栏列出它的对话，新对话也和它聊 */
  selectedId: string
  /** 最近一次保存失败：内存中的修改仍然有效，下次修改时会再次写入 */
  saveFailed: boolean
}

const SELECTED_KEY = 'jingxi:character'

const locale = (): Locale => useSettings.getState().locale

export const useCharacters = create<CharacterState>(() => ({
  ready: false,
  // 档案读入之前先用内置卡：界面与提示词从第一刻起就有一个完整的鲸喜
  characters: [createJingxi(locale())],
  selectedId: readLocal(SELECTED_KEY) || JINGXI_ID,
  saveFailed: false,
}))

const { getState: get, setState: set } = useCharacters

/** 按 ID 取角色；没有记录或已不存在的都回到鲸喜 */
export const getCharacter = (id?: string): Character => {
  const { characters } = get()
  return (
    characters.find((item) => item.id === id) ??
    characters.find((item) => item.id === JINGXI_ID) ??
    createJingxi(locale())
  )
}

export const hasCharacter = (id: string) => get().characters.some((item) => item.id === id)

export const getSelectedCharacter = (): Character => getCharacter(get().selectedId)

/** 组件里订阅某个角色（缺省为当前选中的）；角色被删除后回到鲸喜 */
export const useCharacter = (id?: string): Character =>
  useCharacters((state) => {
    const target = id ?? state.selectedId
    return (
      state.characters.find((item) => item.id === target) ??
      state.characters.find((item) => item.id === JINGXI_ID) ??
      state.characters[0]
    )
  })

// ---------- 订阅：别的模块据此联动，角色模块自己不依赖对话、记忆与日记 ----------

type DeleteOptions = { deleteChats?: boolean }
type DeletedListener = (character: Character, options: DeleteOptions) => void
type EditedListener = (character: Character, changed: string[]) => void

const deletedListeners = new Set<DeletedListener>()
const editedListeners = new Set<EditedListener>()

/** 角色被删除后调用：对话模块据此删除或移交它的对话；记忆与日记之后也在这里清理 */
export const onCharacterDeleted = (listener: DeletedListener) => {
  deletedListeners.add(listener)
  return () => {
    deletedListeners.delete(listener)
  }
}

/** 角色档案被修改（用户编辑、模型改写、恢复）后调用，changed 是变化的顶层字段 */
export const onCharacterEdited = (listener: EditedListener) => {
  editedListeners.add(listener)
  return () => {
    editedListeners.delete(listener)
  }
}

// ---------- 读写 ----------

let saveQueue: Promise<void> = Promise.resolve()

/** 按顺序写盘：同一个角色的后一次保存总在前一次之后 */
const persist = (character: Character) => {
  const json = JSON.stringify(character)
  saveQueue = saveQueue
    .then(async () => {
      await saveCharacterFile(character.id, json)
      set({ saveFailed: false })
    })
    .catch((error: unknown) => {
      set({ saveFailed: true })
      // eslint-disable-next-line no-console
      console.error('[characters] save failed', error)
    })
  return saveQueue
}

/** 关闭窗口前等角色档案写完 */
export const flushCharacters = () => saveQueue

const replace = (character: Character) =>
  set((state) => ({
    characters: state.characters.some((item) => item.id === character.id)
      ? state.characters.map((item) => (item.id === character.id ? character : item))
      : [...state.characters, character],
  }))

/** 鲸喜的档案：没有就新建；内置卡升级、界面语言变化、旧版设置都在这里并入 */
const prepareJingxi = (stored: Character | undefined): { card: Character; dirty: boolean } => {
  const current = createJingxi(locale())
  const other = createJingxi(locale() === 'zh-CN' ? 'en-US' : 'zh-CN')
  let card = stored ?? current
  card = refreshBuiltin(card, current, BUILTIN_FIELDS, JINGXI_REV)
  card = relocalizeBuiltin(card, other, current, BUILTIN_FIELDS)
  card = applyLegacyPersona(card, readLegacyPersona())
  return { card, dirty: card !== stored }
}

let initTask: Promise<void> | undefined

export const initCharacters = (): Promise<void> =>
  (initTask ??= loadCharacterFiles()
    .then(async (files) => {
      const loaded = new Map<string, Character>()
      for (const json of files) {
        try {
          const character = normalizeCharacter(JSON.parse(json))
          if (character) {
            loaded.set(character.id, character)
          }
        } catch {
          // 无法解析的文件留在磁盘上不动，也不进入列表
        }
      }
      const { card, dirty } = prepareJingxi(loaded.get(JINGXI_ID))
      loaded.set(JINGXI_ID, card)
      const characters = [...loaded.values()].sort((a, b) => a.createdAt - b.createdAt)
      set((state) => ({
        ready: true,
        characters,
        selectedId: loaded.has(state.selectedId) ? state.selectedId : JINGXI_ID,
      }))
      if (dirty) {
        await persist(card)
      }
      // 旧设置已经写进档案并保存成功，才清掉旧键；失败时下次启动再迁移一次（结果相同）
      if (!get().saveFailed) {
        clearLegacyPersona()
      }
    })
    .catch((error: unknown) => {
      initTask = undefined
      // eslint-disable-next-line no-console
      console.error('[characters] load failed', error)
    }))

// 切换界面语言：鲸喜档案里没改过的内容跟着换成对应语言
useSettings.subscribe((state, previous) => {
  if (state.locale === previous.locale || !get().ready) {
    return
  }
  const stored = getCharacter(JINGXI_ID)
  const next = relocalizeBuiltin(
    stored,
    createJingxi(previous.locale),
    createJingxi(state.locale),
    BUILTIN_FIELDS
  )
  if (next !== stored) {
    replace(next)
    void persist(next)
  }
})

export const selectCharacter = (id: string) => {
  const selectedId = hasCharacter(id) ? id : JINGXI_ID
  writeLocal(SELECTED_KEY, selectedId)
  set({ selectedId })
}

/** 新建角色并保存；名字为空时返回 null。新角色的 ID 是 UUID。 */
export const addCharacter = (
  partial: Partial<Character> & Pick<Character, 'name'>
): Character | null => {
  if (!partial.name.trim()) {
    return null
  }
  const created = createCharacter({ ...partial, id: createId().toLowerCase() })
  // 「收到回复时自动朗读」取设置里的默认值；调用方明确给了声音设置时以它为准
  const character = partial.voice
    ? created
    : { ...created, voice: { ...created.voice, autoplay: getAutoplayDefault() } }
  replace(character)
  void persist(character)
  return character
}

/**
 * 修改角色档案。by 说明是谁改的：用户亲手编辑为 user，模型生成或改写为 ai；
 * 变化的字段记下来历，旧值存入修订记录（见 core.ts 的 applyPatch）。返回修改后的角色。
 */
export const updateCharacter = (
  id: string,
  patch: CharacterPatch,
  by: Extract<FieldOrigin, 'user' | 'ai'>
): Character | undefined => {
  const current = get().characters.find((item) => item.id === id)
  if (!current) {
    return undefined
  }
  const { character, changed } = applyPatch(current, patch, by)
  if (changed.length > 0) {
    replace(character)
    void persist(character)
    editedListeners.forEach((listener) => listener(character, changed))
  }
  return character
}

/**
 * 按一个纯函数修改角色档案（重新查资料后采纳的字段、关掉「未经资料核实」的提示等 applyPatch 表达不了的改动）。
 * 函数返回新的档案与变化的字段；返回原对象表示没有变化。
 */
export const transformCharacter = (
  id: string,
  transform: (current: Character) => { character: Character; changed: string[] }
): Character | undefined => {
  const current = get().characters.find((item) => item.id === id)
  if (!current) {
    return undefined
  }
  const { character, changed } = transform(current)
  if (character !== current) {
    replace(character)
    void persist(character)
    if (changed.length > 0) {
      editedListeners.forEach((listener) => listener(character, changed))
    }
  }
  return character
}

/** 设定或取消角色的默认聊天背景（backgroundId 为 null 是取消）：之后和它的对话没有单独指定背景时用这一张 */
export const setCharacterChatBackground = (id: string, backgroundId: string | null) => {
  transformCharacter(id, (current) => ({
    character: setChatBackgroundOf(current, backgroundId),
    changed: [],
  }))
}

/** 一张背景从图库里删除后：把它设为默认的角色都回到没有默认背景 */
export const forgetChatBackground = (backgroundId: string) => {
  for (const character of get().characters) {
    if (character.chatBackground === backgroundId) {
      setCharacterChatBackground(character.id, null)
    }
  }
}

/** 恢复原样：某个字段回到最早留存的旧值 */
export const restoreField = (id: string, field: string) => {
  const current = get().characters.find((item) => item.id === id)
  const character = current && restoreFieldOf(current, field)
  if (character && character !== current) {
    replace(character)
    void persist(character)
    editedListeners.forEach((listener) => listener(character, [field]))
  }
}

/** 撤回修订记录里的第 index 次修改（0 为最近一次） */
export const restoreRevision = (id: string, index: number) => {
  const current = get().characters.find((item) => item.id === id)
  if (!current) {
    return
  }
  const { character, changed } = restoreRevisionOf(current, index)
  if (changed.length > 0) {
    replace(character)
    void persist(character)
    editedListeners.forEach((listener) => listener(character, changed))
  }
}

/** 复制角色：名字加上后缀，其余照原样；返回新角色 */
export const duplicateCharacter = (id: string, suffix: string): Character | null => {
  const source = get().characters.find((item) => item.id === id)
  const copy =
    source &&
    duplicateOf(source, createId().toLowerCase(), `${source.name}${suffix}`.slice(0, LIMITS.name))
  if (!copy) {
    return null
  }
  replace(copy)
  void persist(copy)
  return copy
}

/**
 * 删除角色（鲸喜不能删除）。档案文件删除成功后通知订阅者：deleteChats 为 true 时对话模块一并删除它的对话，
 * 否则这些对话归到鲸喜名下。返回是否已删除。
 */
export const deleteCharacter = async (
  id: string,
  options: DeleteOptions = {}
): Promise<boolean> => {
  const character = get().characters.find((item) => item.id === id)
  if (!character || character.builtin || id === JINGXI_ID) {
    return false
  }
  try {
    // 排在尚未完成的保存之后，避免删除之后又被写回来
    await saveQueue
    await deleteCharacterFile(id)
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('[characters] delete failed', error)
    return false
  }
  set((state) => ({
    characters: state.characters.filter((item) => item.id !== id),
    selectedId: state.selectedId === id ? JINGXI_ID : state.selectedId,
  }))
  if (get().selectedId === JINGXI_ID) {
    writeLocal(SELECTED_KEY, JINGXI_ID)
  }
  deletedListeners.forEach((listener) => listener(character, options))
  return true
}

/** 导出为角色文件：文件名与 JSON 内容 */
export const exportCharacter = (id: string): { name: string; json: string } | null => {
  const character = get().characters.find((item) => item.id === id)
  if (!character) {
    return null
  }
  const safe = character.name.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) || 'character'
  return { name: `${safe}.jingxi.json`, json: toCharacterFile(character) }
}
