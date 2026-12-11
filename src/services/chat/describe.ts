import { isTranslationKey, translate } from '../../i18n/index.js'
import { classifyStatus } from '../api/errors.js'
import { formatResetTime } from '../api/key.js'
import { useKeyStatus } from '../keyStatus.js'
import { getProvider, isBuiltin } from '../providers.js'
import { useSettings } from '../settings.js'
import type { AssistantMessage } from './types.js'

export type Notice = {
  text: string
  /** 模板答复使用正文样式；其余统一为红色错误提示。 */
  presentation?: 'response'
  /**
   * 提示后面跟的操作：apiKey 打开「密钥与服务」换一把密钥；website 去官网查看密钥的状态；
   * retry 重新生成这条回答。
   */
  action?: 'apiKey' | 'website' | 'retry'
}

const getTemplateText = (reply: AssistantMessage) =>
  reply.blocks
    .map((block) => (block.type === 'text' && block.isTemplate ? block.text : ''))
    .join('')

/** 回复出错或未正常结束时展示的提示 */
export const describeReply = (reply: AssistantMessage): Notice | null => {
  if (reply.status === 'error' && reply.error) {
    const { kind, status, code, localMessage } = reply.error
    // 导入的历史可能来自不同版本；不识别的文案沿用保存时的原文。
    const message =
      localMessage && isTranslationKey(localMessage.key)
        ? translate(localMessage.key, localMessage.params)
        : reply.error.message
    const builtin = isBuiltin(getProvider(reply.provider))
    if (kind === 'network' || code === 'edge_blocked') {
      return { text: translate(builtin ? 'builtinUnreachable' : 'providerUnreachable') }
    }
    if (kind === 'interrupted') {
      return { text: translate('replyInterrupted') }
    }
    switch (classifyStatus(status, code)) {
      case 'unauthorized':
        return {
          text: translate(builtin ? 'replyInvalidAccessKey' : 'replyInvalidApiKey'),
          action: 'apiKey',
        }
      case 'keyDisabled':
        return { text: translate('replyKeyDisabled'), action: 'website' }
      case 'quotaExceeded':
        return {
          text: translate('replyQuotaExceeded', {
            time: formatResetTime(
              useKeyStatus.getState().info?.resetAt ?? null,
              Date.now(),
              useSettings.getState().locale === 'zh-CN'
            ),
          }),
        }
      case 'insufficientBalance':
        return { text: message || translate('replyInsufficientBalance') }
      case 'contentFiltered':
        return { text: translate('replyContentFiltered'), action: 'retry' }
      case 'dailyCapacity':
        return {
          text: translate('replyDailyCapacity', {
            time: formatResetTime(
              useKeyStatus.getState().info?.resetAt ?? null,
              Date.now(),
              useSettings.getState().locale === 'zh-CN'
            ),
          }),
        }
      case 'rateLimited':
        return { text: translate('replyRateLimited'), action: 'retry' }
      case 'serverBusy':
        return {
          text: translate(builtin ? 'replyBuiltinBusy' : 'completionServerBusyToast'),
          action: 'retry',
        }
      default:
        return message ? { text: message } : null
    }
  }
  const template = getTemplateText(reply)
  // 归档不带结构化错误，错误文案保存在模板中，仍按错误提示展示。
  if (reply.status === 'error' && template) {
    return { text: template }
  }
  if (reply.stopReason === 'refusal') {
    // 导入的拒绝回复优先展示归档中的模板，普通正文仍不可展示。
    return { text: template || translate('replyRefused'), presentation: 'response' }
  }
  if (template) {
    return { text: template, presentation: 'response' }
  }
  return null
}
