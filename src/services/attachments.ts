import type { TranslationMessage } from '../i18n/index.js'
import { isTextBlob, MAX_LOCAL_IMAGE_BYTES, MAX_TEXT_FILE_BYTES } from './chat/localFiles.js'

/**
 * 附件在本机处理：图片随消息发给模型（模型支持看图时），文本类文件把内容放进消息。
 * 不上传到任何文件服务。
 */

/** 一条消息最多的附件数；与模型服务单次请求的图片上限一致 */
export const MAX_COUNT = 20

/** 文件扩展名（小写，不含点）；没有扩展名时为空 */
export const getFileExt = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/** 位图图片：作为图片发给模型。SVG 是文本，按文本文件处理。 */
export const isPicture = (file: File) => {
  const type = resolveMimeType(file)
  return isImage(type) && type !== 'image/svg+xml'
}

const canDecode = async (file: File) => {
  try {
    const bitmap = await createImageBitmap(file)
    bitmap.close()
    return true
  } catch {
    return false
  }
}

/** 只支持模型能直接读取的内容：图片（需模型支持看图）与文本类文件。任一文件不满足即整批不添加。 */
export const validateLocalFiles = async (
  files: File[],
  currentCount: number,
  vision: boolean
): Promise<TranslationMessage | null> => {
  if (currentCount + files.length > MAX_COUNT) {
    return { key: 'uploadMaxFiles', params: { count: MAX_COUNT } }
  }
  for (const file of files) {
    if (isPicture(file)) {
      if (!vision) {
        return { key: 'uploadImagesUnsupported' }
      }
      if (file.size > MAX_LOCAL_IMAGE_BYTES) {
        return { key: 'uploadMaxMBSize', params: { size: MAX_LOCAL_IMAGE_BYTES / 1024 / 1024 } }
      }
      // 发送前会按需转码；解不开的格式（如部分 HEIC）现在就提示，而不是发送时悄悄丢掉
      if (!(await canDecode(file))) {
        return { key: 'uploadImageUnreadable' }
      }
    } else if (file.size > MAX_TEXT_FILE_BYTES) {
      return { key: 'uploadLocalTextTooLarge', params: { size: MAX_TEXT_FILE_BYTES / 1024 / 1024 } }
    } else if (file.size === 0 || !(await isTextBlob(file).catch(() => false))) {
      return { key: 'uploadLocalUnsupported' }
    }
  }
  return null
}

/** 各扩展名对应的 MIME：部分系统（如 Windows）给不出 file.type，按扩展名补齐 */
const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

const VIEW_MIME_BY_EXT: Record<string, string> = {
  ...MIME_BY_EXT,
  apng: 'image/png',
  jpe: 'image/jpeg',
  jfif: 'image/jpeg',
  pjp: 'image/jpeg',
  pjpeg: 'image/jpeg',
  bmp: 'image/bmp',
  dib: 'image/bmp',
  ico: 'image/x-icon',
  cur: 'image/x-icon',
  avif: 'image/avif',
  avifs: 'image/avif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  heif: 'image/heif',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
}

/** 展示附件时只按后缀确定类型。 */
export const getFileViewType = (name: string) => {
  const ext = getFileExt(name)
  return Object.hasOwn(VIEW_MIME_BY_EXT, ext) ? VIEW_MIME_BY_EXT[ext] : ''
}

/** 取文件的 MIME：优先用浏览器给出的类型，缺失时按扩展名推断 */
export const resolveMimeType = (file: File) => file.type || MIME_BY_EXT[getFileExt(file.name)] || ''

export const isImage = (mimeType: string) => mimeType.startsWith('image/')

/** 文件扩展名（大写），用于卡片元信息 */
export const getExtension = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : ''
}

export const formatSize = (bytes: number) => {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}
