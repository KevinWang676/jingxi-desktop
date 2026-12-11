import { JX_KEY_PATTERN } from './builtin.js'

/**
 * jingxi:// 链接。目前只有一种：jingxi://key/<密钥>，官网「在鲸喜中打开」用它把密钥交给已安装的应用。
 * 只做解析；收到后由界面显示掩码并征得用户同意才保存。
 */

export const DEEP_LINK_SCHEME = 'jingxi'

/** 从链接里取出密钥；不是 jingxi://key/… 或密钥格式不对时返回 null */
export const parseKeyLink = (value: unknown): string | null => {
  if (typeof value !== 'string' || value.length > 200) {
    return null
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== `${DEEP_LINK_SCHEME}:` || url.hostname !== 'key') {
    return null
  }
  const key = url.pathname.replace(/^\/+|\/+$/g, '')
  return JX_KEY_PATTERN.test(key) ? key : null
}

/** Windows 与 Linux 上链接作为命令行参数传入：取其中第一个有效的密钥链接 */
export const findKeyLink = (argv: readonly unknown[]): string | null => {
  for (const arg of argv) {
    const key = parseKeyLink(arg)
    if (key) {
      return key
    }
  }
  return null
}
