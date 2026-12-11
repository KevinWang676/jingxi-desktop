import { loadAvatarBytes } from '../../services/characters/avatars.js'
import { toCardPng } from '../../services/characters/cardFormats.js'
import { isPng } from '../../services/characters/png.js'
import { exportCharacter, getCharacter, hasCharacter } from '../../services/characters/store.js'
import { useSettings } from '../../services/settings.js'

/** 交给系统的保存流程：与导出历史对话同一条路 */
export const saveBlob = (name: string, blob: Blob) => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** 把文字内容存成文件 */
export const saveTextFile = (name: string, text: string, type = 'application/json') =>
  saveBlob(name, new Blob([text], { type }))

const CARD_SIZE = 512

/** 没有头像的角色：生成一张素色的图，中间是名字的第一个字（与界面上的字标一致） */
const renderMonogram = async (name: string): Promise<Uint8Array> => {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = CARD_SIZE
  const context = canvas.getContext('2d')
  if (!context) {
    throw new Error('Canvas is unavailable')
  }
  context.fillStyle = '#e8ecfb'
  context.fillRect(0, 0, CARD_SIZE, CARD_SIZE)
  context.fillStyle = '#3f55c4'
  context.font = `600 ${Math.round(CARD_SIZE * 0.44)}px system-ui, sans-serif`
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.fillText([...name.trim()][0] ?? '?', CARD_SIZE / 2, CARD_SIZE / 2 + CARD_SIZE * 0.03)
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (result) => (result ? resolve(result) : reject(new Error('Cannot encode image'))),
      'image/png'
    )
  )
  return new Uint8Array(await blob.arrayBuffer())
}

/**
 * 导出为角色卡（PNG）：把 Character Card V2 写进头像图片里，SillyTavern 等工具可以直接导入。
 * 没有头像时用生成的字标图片。角色不存在或图片处理失败时返回 false。
 */
export const downloadCharacterCard = async (id: string): Promise<boolean> => {
  const file = exportCharacter(id)
  if (!file || !hasCharacter(id)) {
    return false
  }
  const character = getCharacter(id)
  try {
    const avatar = await loadAvatarBytes(character.avatar)
    const image = avatar && isPng(avatar) ? avatar : await renderMonogram(character.name)
    const card = toCardPng(character, image, useSettings.getState().locale === 'zh-CN')
    saveBlob(file.name.replace(/\.jingxi\.json$/, '.png'), new Blob([card], { type: 'image/png' }))
    return true
  } catch {
    return false
  }
}
