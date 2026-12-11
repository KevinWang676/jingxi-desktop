import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { createId } from '../utils/id.js'
import * as db from './chat/db.js'
import { resolveBackgroundId } from './backgroundResolve.js'
import { forgetChatBackground, useCharacters } from './characters/store.js'
import { characterIdOf, useChatStore } from './chat/store.js'
import { setBackground, setBackgroundFrame, useSettings } from './settings.js'

/**
 * 聊天背景图库：图片保存在本机，可设为默认背景，也可单独指定给某个对话。
 * 图库与对话数据分开存放，删除对话或清空历史不会影响背景。
 */
export const useBackgrounds = create<{ ids: string[] }>(() => ({ ids: [] }))

/** 当前画面是否正显示背景图；布局据此切换为适合叠在图片上的样式。 */
export const useWallpaper = create<{ active: boolean }>(() => ({ active: false }))

/** 选择图片时的过滤条件：浏览器能直接解码的位图格式 */
export const BACKGROUND_ACCEPT = 'image/png,image/jpeg,image/webp,image/avif,image/gif,image/bmp'
/** 长边上限：足够铺满 4K 屏幕，同时避免超大原图占用内存、拖慢渲染 */
const MAX_EDGE = 3200
const MAX_BACKGROUNDS = 60

let initTask: Promise<void> | undefined

export const initBackgrounds = (): Promise<void> =>
  (initTask ??= db
    .listBackgrounds()
    .then((ids) => useBackgrounds.setState({ ids }))
    .catch((error: unknown) => {
      initTask = undefined
      db.reportStorageError('list backgrounds')(error)
    }))

/** 解码后按长边上限缩小并重新编码；顺带去掉原图里的拍摄地点等元数据。 */
const prepareImage = async (file: Blob): Promise<Blob> => {
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) {
      throw new Error('Canvas is unavailable')
    }
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Image encoding failed'))),
        'image/webp',
        0.92
      )
    )
  } finally {
    bitmap.close()
  }
}

const urls = new Map<string, Promise<string | null>>()

const loadUrl = (id: string): Promise<string | null> => {
  let url = urls.get(id)
  if (!url) {
    url = db
      .loadBackground(id)
      .then(async (blob) => {
        if (!blob) {
          return null
        }
        const address = URL.createObjectURL(blob)
        // 大图先在页面之外解码好：背景淡入时图已经在了，解码不占用主线程
        const image = new Image()
        image.decoding = 'async'
        image.src = address
        await image.decode().catch(() => {})
        return address
      })
      .catch((error: unknown) => {
        urls.delete(id)
        db.reportStorageError('load background')(error)
        return null
      })
    urls.set(id, url)
  }
  return url
}

export type AddBackgroundError =
  | 'backgroundUnsupported'
  | 'backgroundLimit'
  | 'backgroundSaveFailed'

/** 加入图库并返回新背景的 ID；失败时返回对应提示文案的 key。 */
export const addBackground = async (
  file: File
): Promise<{ id: string } | { error: AddBackgroundError }> => {
  if (useBackgrounds.getState().ids.length >= MAX_BACKGROUNDS) {
    return { error: 'backgroundLimit' }
  }
  let image: Blob
  try {
    image = await prepareImage(file)
  } catch {
    return { error: 'backgroundUnsupported' }
  }
  const id = createId()
  try {
    await db.saveBackground(id, image)
  } catch (error) {
    db.reportStorageError('save background')(error)
    return { error: 'backgroundSaveFailed' }
  }
  urls.set(id, Promise.resolve(URL.createObjectURL(image)))
  useBackgrounds.setState((state) => ({ ids: [id, ...state.ids] }))
  return { id }
}

/** 从图库移除；正在使用它的对话回到默认背景，默认背景（全局的或某个角色的）是它时改为不使用背景。 */
export const removeBackground = async (id: string): Promise<boolean> => {
  try {
    await db.deleteBackground(id)
  } catch (error) {
    db.reportStorageError('delete background')(error)
    return false
  }
  if (useSettings.getState().background === id) {
    setBackground(null)
  }
  setBackgroundFrame(id, null)
  // 把它设为默认背景的角色回到没有默认背景
  forgetChatBackground(id)
  useBackgrounds.setState((state) => ({ ids: state.ids.filter((item) => item !== id) }))
  const url = urls.get(id)
  urls.delete(id)
  void url?.then((value) => {
    if (value) {
      // 留出时间让正在淡出的背景层卸载。
      setTimeout(() => URL.revokeObjectURL(value), 5000)
    }
  })
  return true
}

/** 背景图片的可显示地址；加载中、已删除或读取失败时为 null。 */
export const useBackgroundUrl = (id: string | null): string | null => {
  const [state, setState] = useState<{ id: string; url: string | null } | null>(null)
  useEffect(() => {
    if (id === null) {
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
  }, [id])
  return id !== null && state?.id === id ? state.url : null
}

/**
 * 当前画面应使用的背景 ID：对话单独指定的优先，其次是这个角色的默认背景，最后是全局默认背景
 * （顺序见 backgroundResolve.ts）；指定的图片已从图库删除时顺着往下找。
 * 新对话页用当前选中角色的默认背景。对话或图库还在读取时返回 undefined，画面保持原样。
 */
export const useActiveBackgroundId = (): string | null | undefined => {
  const ids = useBackgrounds((state) => state.ids)
  const fallback = useSettings((state) => state.background)
  const loading = useChatStore(
    (state) => state.activeId !== null && !Object.hasOwn(state.sessionCache, state.activeId)
  )
  const session = useChatStore((state) =>
    state.activeId !== null && Object.hasOwn(state.sessionCache, state.activeId)
      ? state.sessionCache[state.activeId]
      : undefined
  )
  // 对话的角色；新对话页（没有对话）是当前选中的角色
  const characterDefault = useCharacters((state) => {
    const id = session ? characterIdOf(session) : state.selectedId
    return state.characters.find((item) => item.id === id)?.chatBackground
  })
  if (loading) {
    return undefined
  }
  return resolveBackgroundId({
    own: session?.backgroundId,
    characterDefault,
    globalDefault: fallback,
    ids,
  })
}
