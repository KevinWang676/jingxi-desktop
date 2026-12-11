import { useSettings } from '../services/settings.js'
import { en } from './en.js'
import { zh } from './zh.js'

export type TranslationKey = keyof typeof zh
export type TranslationParams = Record<string, string | number>
export type TranslationMessage = { key: TranslationKey; params?: TranslationParams }
/** 带文字链接的提示：link 跟在正文后，在新窗口打开；type 为 error 时前面带错误图标 */
export type LinkedMessage = TranslationMessage & {
  type?: 'error'
  link?: { key: TranslationKey; href: string }
}

export const isTranslationKey = (key: unknown): key is TranslationKey =>
  typeof key === 'string' && Object.hasOwn(zh, key)

const HAN = /[\u3400-\u9fff]/
const LATIN = /[A-Za-z0-9]/

/**
 * 把参数填进文案。中文里，填进来的英文或数字紧挨着汉字时两边各留一个空格
 * （「正在读 baike.example.com…」「给 Paimon 发消息」），和手写的文案（「今天 120 次」）一个排法；
 * 挨着标点、或本来就是汉字开头结尾的，不加。
 */
export const fillTemplate = (
  template: string,
  params: TranslationParams | undefined,
  zh: boolean
) =>
  template.replace(/\{(\w+)\}/g, (placeholder: string, name: string, offset: number) => {
    const value = params?.[name]
    if (typeof value !== 'string' && typeof value !== 'number') {
      return placeholder
    }
    const text = String(value)
    if (!zh || !text) {
      return text
    }
    const before = HAN.test(template[offset - 1] ?? '') && LATIN.test(text[0] ?? '') ? ' ' : ''
    const after =
      HAN.test(template[offset + placeholder.length] ?? '') && LATIN.test(text.at(-1) ?? '')
        ? ' '
        : ''
    return before + text + after
  })

const createTranslate =
  (messages: Record<TranslationKey, string>, zh: boolean) =>
  (key: TranslationKey, params?: TranslationParams): string =>
    fillTemplate(messages[key], params, zh)

const translators = {
  'zh-CN': createTranslate(zh, true),
  'en-US': createTranslate(en, false),
}

/** 组件订阅语言变化；普通函数在调用时读取当前语言。 */
export const useTranslate = () => useSettings((state) => translators[state.locale])

export const translate = (key: TranslationKey, params?: TranslationParams): string =>
  translators[useSettings.getState().locale](key, params)
