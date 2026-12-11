import { useMemo } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { helpAnchors, showsSelfHarm } from '../../services/care/selfHarm.js'
import { dismissHelp, helpKey, useCare } from '../../services/care/store.js'
import type { Message } from '../../services/chat/types.js'
import { dayOf } from '../../services/daily/days.js'
import { IconButton } from '../base/IconButton.js'
import { IconCloseOutline16 } from '../base/icons.js'
import styles from './HelpCard.module.css'

/** 每条消息只判断一次：消息的内容不会变（编辑会生成一条新的消息） */
const matched = new Map<string, boolean>()
const MAX_CACHED = 2000

const matches = (message: { id: string; content?: string }): boolean => {
  const known = matched.get(message.id)
  if (known !== undefined) {
    return known
  }
  if (matched.size >= MAX_CACHED) {
    matched.clear()
  }
  const result = showsSelfHarm(message.content ?? '')
  matched.set(message.id, result)
  return result
}

/**
 * 每条回答下面要不要出现求助卡片：回答 ID → 那一轮提问所在的「天」。
 * 一段对话只算一次（在消息列表里），每一行只拿到自己的那一天：长对话窗口化渲染时，
 * 不必每一行都把整段对话再扫一遍。只看用户自己发的消息；角色的回答一概不看。
 */
export const useHelpDays = (messages: Message[]): Map<string, string> =>
  useMemo(() => {
    const anchors = helpAnchors(
      messages.map((message) => ({
        id: message.id,
        role: message.role,
        content: message.role === 'user' ? message.content : undefined,
        createdAt: message.createdAt,
      })),
      dayOf,
      matches
    )
    const days = new Map<string, string>()
    messages.forEach((message, index) => {
      const question = messages[index - 1]
      const day = message.role === 'assistant' && question ? anchors.get(question.id) : undefined
      if (day !== undefined) {
        days.set(message.id, day)
      }
    })
    return days
  }, [messages])

/**
 * 求助卡片：用户的话里流露出伤害自己的念头时，在那一轮对话下面出现。
 * 它由界面自己判断、自己显示，与模型回答了什么无关：一句体贴的话，两条可以打的热线，和紧急时该拨的电话。
 * 不打断对话，不说教，可以关掉；同一段对话里每天最多出现一次。day 来自 useHelpDays。
 */
export const HelpCard = ({ sessionId, day }: { sessionId: string; day: string }) => {
  const t = useTranslate()
  const dismissed = useCare((state) => state.dismissedHelp.includes(helpKey(sessionId, day)))
  if (dismissed) {
    return null
  }
  return (
    <aside className={styles.card} role="note" data-care-help>
      <div className={styles.body}>
        <div className={styles.lead}>{t('careHelpLead')}</div>
        <ul className={styles.lines}>
          <li>
            <span>{t('careHelpHotline')}</span>
            <strong>{t('careHelpHotlineNumber')}</strong>
          </li>
          <li>
            <span>{t('careHelpCenter')}</span>
            <strong>{t('careHelpCenterNumber')}</strong>
          </li>
        </ul>
        <div className={styles.emergency}>{t('careHelpEmergency')}</div>
      </div>
      <IconButton
        icon={<IconCloseOutline16 />}
        tooltip={t('careHelpDismiss')}
        onClick={() => dismissHelp(sessionId, day)}
      />
    </aside>
  )
}
