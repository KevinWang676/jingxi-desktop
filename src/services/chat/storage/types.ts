/**
 * 本机文件库里的一个文件：附件原件按附件的本地 id 存储，所有引用同一 id 的消息共用一份，
 * 用于缩略图、打开查看与发送；角色头像也放在这里，不属于任何对话。
 */
export type StoredFile = {
  id: string
  blob: Blob
}

/** 历史导入的合并结果：新增、以较新版本更新、本机已是最新而跳过的对话数 */
export type MergeResult = { added: number; updated: number; skipped: number }
