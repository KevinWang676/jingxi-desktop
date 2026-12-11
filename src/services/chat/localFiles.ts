import * as db from './db.js'
import type { ChatContentPart } from '../api/openai.js'
import type { FileAttachment } from './types.js'

/**
 * 自定义模型服务没有文件接口：图片转成 data URL 随消息发送，文本类文件直接把内容放进消息。
 * 其他格式（PDF、Office 文档等）需要服务端解析，这里无法处理。
 */

/** 图片长边上限与单个文本文件放入上下文的字符上限 */
const MAX_IMAGE_EDGE = 2048
const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024
export const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024
export const MAX_LOCAL_IMAGE_BYTES = 30 * 1024 * 1024
const MAX_TEXT_CHARS = 120_000

/** 内容里没有 NUL 字节即按文本处理：覆盖代码、Markdown、CSV、JSON 等各种纯文本格式 */
export const isTextBlob = async (blob: Blob): Promise<boolean> => {
  const head = new Uint8Array(await blob.slice(0, 8192).arrayBuffer())
  return !head.includes(0)
}

const toDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error ?? new Error('Cannot read file'))
    reader.readAsDataURL(blob)
  })

const INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

/** 尺寸与体积合适的常见格式原样发送，其余缩小并转成 JPEG（透明区域铺白底） */
const encodeImage = async (blob: Blob): Promise<string> => {
  const bitmap = await createImageBitmap(blob)
  try {
    const longest = Math.max(bitmap.width, bitmap.height)
    if (
      longest <= MAX_IMAGE_EDGE &&
      blob.size <= MAX_INLINE_IMAGE_BYTES &&
      INLINE_TYPES.has(blob.type)
    ) {
      return await toDataUrl(blob)
    }
    const scale = Math.min(1, MAX_IMAGE_EDGE / longest)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) {
      throw new Error('Canvas is unavailable')
    }
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    try {
      return canvas.toDataURL('image/jpeg', 0.9)
    } finally {
      canvas.width = canvas.height = 0
    }
  } finally {
    bitmap.close()
  }
}

/** 同一附件在多轮请求中反复出现，转换结果按附件 ID 缓存（最近使用的若干个） */
const cache = new Map<string, Promise<ChatContentPart | null>>()
const CACHE_LIMIT = 24

const convert = async (file: FileAttachment, vision: boolean): Promise<ChatContentPart | null> => {
  const blob = await db.loadFile(file.id)
  if (!blob) {
    return null
  }
  if (file.isImage) {
    return vision ? { type: 'image_url', image_url: { url: await encodeImage(blob) } } : null
  }
  if (blob.size > MAX_TEXT_FILE_BYTES || !(await isTextBlob(blob))) {
    return null
  }
  const text = await blob.text()
  return {
    type: 'text',
    text: `<file name=${JSON.stringify(file.name)}>\n${text.slice(0, MAX_TEXT_CHARS)}\n</file>`,
  }
}

/** 把附件转成消息内容；读不到原件或格式无法处理时返回 null，该附件不进入请求 */
export const toContentPart = (
  file: FileAttachment,
  vision: boolean
): Promise<ChatContentPart | null> => {
  const key = `${file.id}:${vision}`
  let task = cache.get(key)
  if (task) {
    cache.delete(key)
  } else {
    task = convert(file, vision).catch(() => null)
  }
  cache.set(key, task)
  if (cache.size > CACHE_LIMIT) {
    cache.delete(cache.keys().next().value as string)
  }
  return task
}
