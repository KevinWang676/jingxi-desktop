import { desktop } from '../desktop.js'
import { readLocal, writeLocal } from '../localStore.js'

/**
 * 角色档案的存放：桌面应用里每个角色一个 JSON 文件（数据目录的 characters/<id>.json，由主进程原子写入）；
 * 在浏览器中运行（开发调试）时放在 localStorage。两边都按 JSON 原文读写，校验在 types.ts。
 */

const WEB_KEY = 'jingxi:characters'

const readWeb = (): Record<string, string> => {
  try {
    const saved: unknown = JSON.parse(readLocal(WEB_KEY) ?? '{}')
    return saved !== null && typeof saved === 'object' && !Array.isArray(saved)
      ? Object.fromEntries(
          Object.entries(saved).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string'
          )
        )
      : {}
  } catch {
    return {}
  }
}

/** 全部角色文件的原文 */
export const loadCharacterFiles = async (): Promise<string[]> =>
  desktop ? desktop.characters.list() : Object.values(readWeb())

export const saveCharacterFile = async (id: string, json: string): Promise<void> => {
  if (desktop) {
    await desktop.characters.save(id, json)
  } else {
    writeLocal(WEB_KEY, JSON.stringify({ ...readWeb(), [id]: json }))
  }
}

export const deleteCharacterFile = async (id: string): Promise<void> => {
  if (desktop) {
    await desktop.characters.delete(id)
  } else {
    writeLocal(
      WEB_KEY,
      JSON.stringify(Object.fromEntries(Object.entries(readWeb()).filter(([key]) => key !== id)))
    )
  }
}
