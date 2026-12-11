import { desktop } from '../desktop.js'
import { createDesktopStorage } from './storage/desktop.js'
import * as idb from './storage/idb.js'

export type { MergeResult, StoredFile } from './storage/types.js'

/**
 * 本地存储入口。桌面应用把对话写成用户数据目录下的文件；
 * 在浏览器中运行（开发调试）时使用 IndexedDB。两种实现接口一致。
 */
const storage: ReturnType<typeof createDesktopStorage> = desktop
  ? createDesktopStorage(desktop)
  : idb

export const {
  loadSessionSummaries,
  loadSession,
  saveSession,
  renameSession,
  deleteSession,
  loadFile,
  saveFile,
  removeFiles,
  clearStaging,
  addStagingSessions,
  saveStagingFiles,
  updateStagingFileTypes,
  commitStaging,
  clearAll,
  listBackgrounds,
  saveBackground,
  loadBackground,
  deleteBackground,
} = storage

/** 本地存储失败不打断对话，只在控制台留痕 */
export const reportStorageError = (action: string) => (error: unknown) => {
  // eslint-disable-next-line no-console
  console.error(`[storage] ${action} failed`, error)
}
