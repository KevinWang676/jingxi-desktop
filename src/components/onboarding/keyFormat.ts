import { JX_KEY_PATTERN } from '../../../desktop/builtin.js'

export type KeyFormatProblem = 'keyFormatNotJx' | 'keyFormatIncomplete'

/**
 * 送去验证之前先看一眼格式：明显不是密钥的（网址、一句话、几个字）当场说清楚，不必等服务器回一句「密钥无效」。
 * 只拦明显不对的——更早由管理员发放的密钥格式不同，同样可以使用，所以不是 jx- 开头不算错。
 */
export const checkKeyFormat = (value: string): KeyFormatProblem | null => {
  const key = value.trim()
  if (!key || JX_KEY_PATTERN.test(key)) {
    return null
  }
  // jx- 开头却对不上：多半只复制了一半，或者多带了几个字
  if (key.toLowerCase().startsWith('jx-')) {
    return 'keyFormatIncomplete'
  }
  // 中间有空白或中文、太短、是一个网址：都不可能是密钥
  if (/[^\x21-\x7e]/.test(key) || key.length < 8 || /:\/\/|^www\./i.test(key)) {
    return 'keyFormatNotJx'
  }
  return null
}
