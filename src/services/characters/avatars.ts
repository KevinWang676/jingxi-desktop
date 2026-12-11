import { useEffect, useState } from 'react'
import { createId } from '../../utils/id.js'
import * as db from '../chat/db.js'
import { updateCharacter, useCharacters } from './store.js'

/**
 * 角色头像：图片放在本机文件库（与附件原件同一处），角色档案里只记它的 ID。
 * 选中的图片先居中裁成正方形并缩小再保存：头像只以小圆形显示，不必保留原图。
 */

const AVATAR_SIZE = 384
const MAX_SOURCE_BYTES = 30 * 1024 * 1024

/** 文件库里需要在「删除所有对话」时留下的文件：全部角色的头像 */
export const getAvatarIds = (): string[] =>
  useCharacters
    .getState()
    .characters.flatMap((character) => (character.avatar ? [character.avatar] : []))

const toSquare = async (file: Blob): Promise<Blob> => {
  const bitmap = await createImageBitmap(file)
  try {
    const side = Math.min(bitmap.width, bitmap.height)
    const size = Math.min(AVATAR_SIZE, side)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    const context = canvas.getContext('2d')
    if (!context) {
      throw new Error('Canvas is unavailable')
    }
    context.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      size,
      size
    )
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Cannot encode image'))),
        'image/png'
      )
    )
  } finally {
    bitmap.close()
  }
}

/** 把一张图片存进文件库（裁成正方形并缩小），返回它的 ID；图片无法读取或保存失败时返回 null */
export const storeAvatar = async (file: Blob): Promise<string | null> => {
  if (file.size > MAX_SOURCE_BYTES) {
    return null
  }
  let blob: Blob
  try {
    blob = await toSquare(file)
  } catch {
    return null
  }
  const id = createId().toLowerCase()
  try {
    await db.saveFile(id, blob)
  } catch (error) {
    db.reportStorageError('save avatar')(error)
    return null
  }
  forgetUrl(id)
  return id
}

/** 换头像：保存新图、更新档案，再删掉换下来的旧图。图片无法读取时返回 false，档案不变。 */
export const setAvatar = async (characterId: string, file: File): Promise<boolean> => {
  const id = await storeAvatar(file)
  const previous = useCharacters.getState().characters.find((item) => item.id === characterId)
  if (!id || !previous) {
    if (id) {
      void removeAvatarFile(id)
    }
    return false
  }
  updateCharacter(characterId, { avatar: id }, 'user')
  if (previous.avatar) {
    void removeAvatarFile(previous.avatar)
  }
  return true
}

/** 头像图片的原始数据（PNG）；没有头像或文件已不存在时为 null。导出角色卡时把卡写进这张图 */
export const loadAvatarBytes = async (id: string | null): Promise<Uint8Array | null> => {
  if (!id) {
    return null
  }
  try {
    const blob = await db.loadFile(id)
    return blob ? new Uint8Array(await blob.arrayBuffer()) : null
  } catch {
    return null
  }
}

/** 去掉头像，回到默认的字标 */
export const clearAvatar = (characterId: string) => {
  const previous = useCharacters.getState().characters.find((item) => item.id === characterId)
  if (previous?.avatar) {
    updateCharacter(characterId, { avatar: null }, 'user')
    void removeAvatarFile(previous.avatar)
  }
}

/** 删除不再使用的头像文件（角色被删除、换了头像）；别的角色还在用同一张（复制出来的角色）时保留 */
export const removeAvatarFile = async (id: string) => {
  if (getAvatarIds().includes(id)) {
    return
  }
  const url = urls.get(id)
  forgetUrl(id)
  void url?.then((value) => value && URL.revokeObjectURL(value))
  await db.removeFiles([id]).catch(db.reportStorageError('remove avatar'))
}

/** 头像的显示地址按 ID 缓存：同一张头像在角色栏、标题栏与每条消息上反复出现 */
const urls = new Map<string, Promise<string | undefined>>()
/** 已经读完的头像：新出现的头像组件（滚动时不断进入页面的消息）直接用，不必先画一帧字标再换成图片 */
const resolved = new Map<string, string | undefined>()

/** 先在页面之外把图片解码好再交给界面：换上去的那一帧不卡主线程，也不会先露出半张图 */
const decodeImage = async (url: string) => {
  if (typeof Image === 'undefined') {
    return
  }
  const image = new Image()
  image.decoding = 'async'
  image.src = url
  try {
    await image.decode()
  } catch {
    // 解不出来的图片仍交给 <img> 自己处理
  }
}

const forgetUrl = (id: string) => {
  urls.delete(id)
  resolved.delete(id)
}

const loadUrl = (id: string) => {
  let task = urls.get(id)
  if (!task) {
    const loading = db
      .loadFile(id)
      .then(
        async (blob) => {
          if (!blob) {
            return undefined
          }
          const url = URL.createObjectURL(blob)
          await decodeImage(url)
          return url
        },
        () => undefined
      )
      .then((url) => {
        // 读取期间头像被换掉或删除时，不把旧结果记进缓存
        if (urls.get(id) === loading) {
          resolved.set(id, url)
        }
        return url
      })
    task = loading
    urls.set(id, task)
  }
  return task
}

/** 头像图片的地址；没有头像、还在读取或文件已不存在时为 undefined（界面显示字标） */
export const useAvatarUrl = (id: string | null): string | undefined => {
  const [state, setState] = useState<{ id: string; url?: string } | null>(null)
  const ready = id !== null && resolved.has(id)
  useEffect(() => {
    if (!id || ready) {
      return
    }
    let active = true
    void loadUrl(id).then((url) => {
      if (active) {
        setState({ id, url })
      }
    })
    return () => {
      active = false
    }
  }, [id, ready])
  if (!id) {
    return undefined
  }
  return ready ? resolved.get(id) : state?.id === id ? state.url : undefined
}
