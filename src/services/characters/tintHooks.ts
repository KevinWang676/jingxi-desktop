import { useEffect, useState, type CSSProperties } from 'react'
import * as db from '../chat/db.js'
import { JINGXI_TINT, tintFromId, tintFromPixels } from './tint.js'
import type { Character } from './types.js'

/** 取色用的缩略尺寸：24×24 足够分出主色，解码与读取都在主路径之外完成 */
const SAMPLE_SIZE = 24

/** 按头像 ID 缓存算出的色调；null 表示头像没有可用的颜色 */
const tints = new Map<string, Promise<string | null>>()

const sampleTint = async (avatarId: string): Promise<string | null> => {
  try {
    const blob = await db.loadFile(avatarId)
    if (!blob) {
      return null
    }
    // 解码时直接缩小：不在主线程上铺开整张图
    const bitmap = await createImageBitmap(blob, {
      resizeWidth: SAMPLE_SIZE,
      resizeHeight: SAMPLE_SIZE,
      resizeQuality: 'low',
    })
    try {
      const canvas = new OffscreenCanvas(SAMPLE_SIZE, SAMPLE_SIZE)
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) {
        return null
      }
      context.drawImage(bitmap, 0, 0)
      return tintFromPixels(context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data)
    } finally {
      bitmap.close()
    }
  } catch {
    return null
  }
}

const loadTint = (avatarId: string) => {
  let task = tints.get(avatarId)
  if (!task) {
    task = sampleTint(avatarId)
    tints.set(avatarId, task)
  }
  return task
}

type TintSource = Pick<Character, 'id' | 'avatar' | 'builtin'>

/**
 * 角色的色调（CSS 颜色）。鲸喜没换头像时是鲸蓝；有头像的角色取自头像，读出来之前先用按 ID 算的颜色，
 * 两者同一档明度与饱和度，换过去时不会跳。
 */
export const useCharacterTint = (character: TintSource): string => {
  const fallback = character.builtin && !character.avatar ? JINGXI_TINT : tintFromId(character.id)
  const [sampled, setSampled] = useState<{ avatar: string; tint: string | null } | null>(null)
  const avatar = character.avatar
  useEffect(() => {
    if (!avatar) {
      return
    }
    let active = true
    void loadTint(avatar).then((tint) => {
      if (active) {
        setSampled({ avatar, tint })
      }
    })
    return () => {
      active = false
    }
  }, [avatar])
  return (avatar && sampled?.avatar === avatar ? sampled.tint : null) ?? fallback
}

/** 把色调交给样式：在元素上设置 --jx-tint，并给它加上 jx-tinted 类，子树里的 --jx-tint-wash 等随之变化 */
export const tintStyle = (tint: string): CSSProperties => ({ '--jx-tint': tint }) as CSSProperties
