import { create } from 'zustand'
import type { TranslationMessage } from '../../i18n/index.js'
import { createId } from '../../utils/id.js'
import { isPicture, resolveMimeType, validateLocalFiles } from '../attachments.js'
import type { FileAttachment } from './types.js'

export type DraftAttachment = {
  /** 本地标识，也是本机原件的 key */
  id: string
  file: File
  isImage: boolean
}

type Draft = { text: string; attachments: DraftAttachment[] }

export const EMPTY_DRAFT: Draft = { text: '', attachments: [] }

/**
 * 草稿只保存在本次运行的内存中，独立于会话详情缓存。
 * 键是对话的 ID；还没开始的新对话按角色各存一份（见 draftKeyOf），给一个角色打到一半的话不会出现在另一个角色的新对话里。
 */
export const useDrafts = create<{ drafts: Map<string, Draft> }>(() => ({
  drafts: new Map(),
}))

/** 某个角色的新对话草稿的键；与对话 ID（UUID）不会重合 */
export const newChatDraftKey = (characterId: string): string => `new:${characterId}`

/** 草稿的键：已有对话用对话 ID，新对话（sessionId 为 null）用所属角色的新对话键 */
export const draftKeyOf = (sessionId: string | null, characterId: string): string =>
  sessionId ?? newChatDraftKey(characterId)

export const getDraft = (key: string): Draft => useDrafts.getState().drafts.get(key) ?? EMPTY_DRAFT

const updateDraft = (key: string, update: (draft: Draft) => Draft) =>
  useDrafts.setState((state) => {
    const draft = update(state.drafts.get(key) ?? EMPTY_DRAFT)
    const drafts = new Map(state.drafts)
    if (draft.text || draft.attachments.length > 0) {
      drafts.set(key, draft)
    } else {
      drafts.delete(key)
    }
    return { drafts }
  })

export const setDraftText = (key: string, text: string) =>
  updateDraft(key, (draft) => ({ ...draft, text }))

/**
 * 整批校验通过后才加入草稿：图片需要当前模型支持看图，其余须是文本类文件。
 * 附件不上传，发送时连同消息一起交给模型。
 */
export const addDraftFiles = async (
  key: string,
  files: File[],
  vision: boolean
): Promise<TranslationMessage | null> => {
  if (files.length === 0) {
    return null
  }
  const error = await validateLocalFiles(files, getDraft(key).attachments.length, vision)
  if (error) {
    return error
  }
  const added = files.map(
    (file): DraftAttachment => ({ id: createId(), file, isImage: isPicture(file) })
  )
  updateDraft(key, (draft) => ({ ...draft, attachments: [...draft.attachments, ...added] }))
  return null
}

/** 发送按钮和实际提交共用规则：有文字或附件。 */
export const prepareDraftMessage = (draft: Draft) => {
  const text = draft.text.trim()
  if (!text && draft.attachments.length === 0) {
    return null
  }
  const files: (FileAttachment & { blob: Blob })[] = draft.attachments.map((attachment) => ({
    id: attachment.id,
    name: attachment.file.name,
    size: attachment.file.size,
    isImage: attachment.isImage,
    mimeType: resolveMimeType(attachment.file),
    blob: attachment.file,
  }))
  return { text, files }
}

export const removeDraftAttachment = (key: string, attachmentId: string) =>
  updateDraft(key, (draft) => ({
    ...draft,
    attachments: draft.attachments.filter((item) => item.id !== attachmentId),
  }))

/** 发送成功后原件已交给会话。 */
export const clearSentDraft = (key: string) => {
  updateDraft(key, () => EMPTY_DRAFT)
}

/** 删除会话、删除角色或替换历史成功后，释放尚未发送的草稿。 */
export const clearDraft = (key: string) => {
  updateDraft(key, () => EMPTY_DRAFT)
}

export const clearAllDrafts = () => {
  useDrafts.setState({ drafts: new Map() })
}
