import type { DesktopBridge, FileRecord, SessionMeta } from '../../../../desktop/bridge.js'
import { imageType } from '../../../utils/imageType.js'
import { toSessionSummary, type Session, type SessionSummary } from '../types.js'
import type { MergeResult, StoredFile } from './types.js'

/**
 * 桌面应用的存储：对话与附件由主进程写成用户数据目录下的普通文件（见 desktop/store.ts），
 * 接口与 IndexedDB 实现一致。
 */
export const createDesktopStorage = ({ store, staging, backgrounds }: DesktopBridge) => {
  // 附件转字节是异步的，统一排队后再发给主进程，保证写入按调用顺序生效。
  let queue: Promise<unknown> = Promise.resolve()
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const result = queue.then(task, task)
    queue = result.catch(() => {})
    return result
  }

  const toMeta = (session: Session): SessionMeta => ({
    ...toSessionSummary(session),
    fileIds: [
      ...new Set(
        session.messages.flatMap((message) =>
          message.role === 'user' ? message.files.map((file) => file.id) : []
        )
      ),
    ],
  })

  const toRecords = (files: StoredFile[]): Promise<FileRecord[]> =>
    Promise.all(
      files.map(async ({ id, blob }) => ({ id, bytes: new Uint8Array(await blob.arrayBuffer()) }))
    )

  /** 原件按纯字节保存；图片类型从文件头识别，其余文件的类型由文件名决定。 */
  const toBlob = (bytes: Uint8Array | undefined) =>
    bytes ? new Blob([bytes as BlobPart], { type: imageType(bytes) }) : undefined

  return {
    loadSessionSummaries: (): Promise<SessionSummary[]> =>
      enqueue(async () => (await store.list()).map(toSessionSummary)),

    loadSession: (id: string): Promise<Session | undefined> =>
      enqueue(async () => {
        const json = await store.load(id)
        return json === undefined ? undefined : (JSON.parse(json) as Session)
      }),

    saveSession: (session: Session, files: StoredFile[] = []): Promise<void> => {
      // 立即取快照：排队期间对象不会再变，但序列化放在调用时更直观。
      const meta = toMeta(session)
      const json = JSON.stringify(session)
      return enqueue(async () => store.save(meta, json, await toRecords(files)))
    },

    renameSession: (id: string, title: string): Promise<void> =>
      enqueue(() => store.rename(id, title)),

    deleteSession: (id: string): Promise<void> => enqueue(() => store.delete(id)),

    loadFile: (id: string): Promise<Blob | undefined> =>
      enqueue(async () => toBlob(await store.getFile(id))),

    saveFile: (id: string, blob: Blob): Promise<void> =>
      enqueue(async () => store.putFiles(await toRecords([{ id, blob }]))),

    removeFiles: (ids: string[]): Promise<void> =>
      enqueue(async () => {
        if (ids.length) {
          await store.removeFiles(ids)
        }
      }),

    clearStaging: (): Promise<void> => enqueue(() => staging.reset()),

    addStagingSessions: (sessions: Session[]): Promise<void> =>
      enqueue(async () => {
        if (sessions.length) {
          await staging.addSessions(
            sessions.map((session) => ({ meta: toMeta(session), json: JSON.stringify(session) }))
          )
        }
      }),

    saveStagingFiles: (files: StoredFile[]): Promise<void> =>
      enqueue(async () => {
        if (files.length) {
          await staging.putFiles(await toRecords(files))
        }
      }),

    updateStagingFileTypes: (
      types: ReadonlyMap<string, string>,
      sessionIds: ReadonlySet<string>
    ): Promise<void> =>
      enqueue(async () => {
        if (sessionIds.size > 0) {
          await staging.patchFileTypes(Object.fromEntries(types), [...sessionIds])
        }
      }),

    commitStaging: (): Promise<MergeResult> => enqueue(() => staging.commit()),

    clearAll: (keepFileIds: string[] = []): Promise<void> =>
      enqueue(() => store.clear(keepFileIds)),

    listBackgrounds: (): Promise<string[]> => backgrounds.list(),

    saveBackground: async (id: string, blob: Blob): Promise<void> =>
      backgrounds.save(id, new Uint8Array(await blob.arrayBuffer())),

    loadBackground: async (id: string): Promise<Blob | undefined> =>
      toBlob(await backgrounds.load(id)),

    deleteBackground: (id: string): Promise<void> => backgrounds.delete(id),
  }
}
