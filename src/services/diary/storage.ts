import { desktop } from '../desktop.js'
import { readLocal, writeLocal } from '../localStore.js'
import { parseDiaryRecord, type DiaryRecord } from './types.js'

/**
 * 日记的读写。桌面应用里是数据目录下的文件（每个角色一个目录、每天一个文件，见 desktop/diary.ts）；
 * 在浏览器里运行（开发调试）时整本日记放在 localStorage 的一个键里。两边接口一致。
 */

const WEB_KEY = 'jingxi:diary'

const keyOf = (record: Pick<DiaryRecord, 'characterId' | 'date'>) =>
  `${record.characterId}/${record.date}`

const readWeb = (): Record<string, DiaryRecord> => {
  try {
    const saved: unknown = JSON.parse(readLocal(WEB_KEY) ?? '{}')
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
      return {}
    }
    return Object.fromEntries(
      Object.values(saved)
        .map((value) => parseDiaryRecord(JSON.stringify(value)))
        .filter((record): record is DiaryRecord => record !== null)
        .map((record) => [keyOf(record), record])
    )
  } catch {
    return {}
  }
}

const writeWeb = (records: Record<string, DiaryRecord>) =>
  writeLocal(WEB_KEY, JSON.stringify(records))

/** 所有角色的日记与删除记号；读不了的文件跳过（留在磁盘上不动） */
export const loadDiary = async (): Promise<DiaryRecord[]> => {
  if (!desktop) {
    return Object.values(readWeb())
  }
  return (await desktop.diary.list())
    .map(parseDiaryRecord)
    .filter((record): record is DiaryRecord => record !== null)
}

export const saveDiaryRecord = async (record: DiaryRecord): Promise<void> => {
  if (!desktop) {
    writeWeb({ ...readWeb(), [keyOf(record)]: record })
    return
  }
  await desktop.diary.save(record.characterId, record.date, JSON.stringify(record, null, 2))
}

/** 删除一个角色的全部日记（角色被删除、且用户选择一并删除它的对话时） */
export const deleteDiaryOf = async (characterId: string): Promise<void> => {
  if (!desktop) {
    writeWeb(
      Object.fromEntries(
        Object.entries(readWeb()).filter(([, record]) => record.characterId !== characterId)
      )
    )
    return
  }
  await desktop.diary.deleteAll(characterId)
}
