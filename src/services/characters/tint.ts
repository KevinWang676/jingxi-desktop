/**
 * 角色的色调：一个很淡的颜色，用在对话标题栏、角色档案面板和没有头像时的字标上，让每个角色有自己的气息。
 * 有头像时取自头像（最有代表性的那一簇颜色），没有头像时按角色 ID 算出一个稳定的色相。
 * 这里只做纯计算；读取头像像素的部分在 tintHooks.ts。
 */

export type Rgb = [number, number, number]

/** 内置角色鲸喜的色调：鲸蓝 */
export const JINGXI_TINT = '#3b5bf5'

/** 字符串的稳定哈希（FNV-1a，32 位） */
const hash = (text: string): number => {
  let value = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index)
    value = Math.imul(value, 0x01000193)
  }
  return value >>> 0
}

/** 由角色 ID 得到 0–359 的色相：同一个角色永远是同一个颜色 */
export const hueFromId = (id: string): number => hash(id) % 360

export const rgbToHsl = ([r, g, b]: Rgb): [number, number, number] => {
  const red = r / 255
  const green = g / 255
  const blue = b / 255
  const max = Math.max(red, green, blue)
  const min = Math.min(red, green, blue)
  const lightness = (max + min) / 2
  const delta = max - min
  if (delta === 0) {
    return [0, 0, lightness]
  }
  const saturation = delta / (1 - Math.abs(2 * lightness - 1))
  let hue: number
  if (max === red) {
    hue = ((green - blue) / delta) % 6
  } else if (max === green) {
    hue = (blue - red) / delta + 2
  } else {
    hue = (red - green) / delta + 4
  }
  return [(hue * 60 + 360) % 360, Math.min(1, saturation), lightness]
}

const formatHsl = (hue: number, saturation: number, lightness: number) =>
  `hsl(${Math.round(hue)} ${Math.round(saturation * 100)}% ${Math.round(lightness * 100)}%)`

/** 色调统一落在同一档饱和度与明度上：只有色相因角色而异，叠在浅色、深色底上都不刺眼 */
const TINT_SATURATION = 0.58
const TINT_LIGHTNESS = 0.56

/** 没有头像的角色：按 ID 取色 */
export const tintFromId = (id: string): string =>
  formatHsl(hueFromId(id), TINT_SATURATION, TINT_LIGHTNESS)

/**
 * 从头像的像素里取色调。data 是 RGBA 排列的像素（缩得很小的头像即可）。
 * 把有颜色的像素按色相分成 12 簇，取分量最重的一簇（饱和度越高分量越重）的平均色相；
 * 几乎没有颜色的头像（黑白、灰度）返回 null，由调用方退回按 ID 取色。
 */
export const tintFromPixels = (data: ArrayLike<number>): string | null => {
  const BUCKETS = 12
  const weights = new Array<number>(BUCKETS).fill(0)
  // 色相是环形的：每簇累加单位向量，最后取向量的方向作为平均色相
  const xs = new Array<number>(BUCKETS).fill(0)
  const ys = new Array<number>(BUCKETS).fill(0)
  let total = 0
  for (let index = 0; index + 3 < data.length; index += 4) {
    const alpha = (data[index + 3] ?? 0) / 255
    if (alpha < 0.5) {
      continue
    }
    const [hue, saturation, lightness] = rgbToHsl([
      data[index] ?? 0,
      data[index + 1] ?? 0,
      data[index + 2] ?? 0,
    ])
    // 太暗、太亮或太灰的像素说明不了什么
    if (saturation < 0.18 || lightness < 0.12 || lightness > 0.92) {
      continue
    }
    const weight = saturation * (1 - Math.abs(2 * lightness - 1))
    const bucket = Math.min(BUCKETS - 1, Math.floor(hue / (360 / BUCKETS)))
    const radians = (hue * Math.PI) / 180
    weights[bucket] = (weights[bucket] ?? 0) + weight
    xs[bucket] = (xs[bucket] ?? 0) + Math.cos(radians) * weight
    ys[bucket] = (ys[bucket] ?? 0) + Math.sin(radians) * weight
    total += weight
  }
  const pixels = Math.floor(data.length / 4)
  // 有颜色的部分不到画面的一小块：当作没有颜色
  if (pixels === 0 || total / pixels < 0.02) {
    return null
  }
  let best = 0
  for (let bucket = 1; bucket < BUCKETS; bucket += 1) {
    if ((weights[bucket] ?? 0) > (weights[best] ?? 0)) {
      best = bucket
    }
  }
  const hue = ((Math.atan2(ys[best] ?? 0, xs[best] ?? 0) * 180) / Math.PI + 360) % 360
  return formatHsl(hue, TINT_SATURATION, TINT_LIGHTNESS)
}
