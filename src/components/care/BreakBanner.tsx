import { useTranslate } from '../../i18n/index.js'
import { dismissBreak, useCare } from '../../services/care/store.js'
import { IconButton } from '../base/IconButton.js'
import { IconCloseOutline16 } from '../base/icons.js'
import styles from './BreakBanner.module.css'

/**
 * 连续聊了两个小时之后，对话区顶上出现的一条细长的提示：「已经聊了两个小时了，起来活动一下吧。」
 * 只是提醒：不挡住对话，不计数，点一下就关掉；同一个两小时里只出现一次（计时见 services/care/usage.ts）。
 */
export const BreakBanner = () => {
  const t = useTranslate()
  const due = useCare((state) => state.breakDue)
  if (!due) {
    return null
  }
  return (
    <div className={styles.banner} role="status" data-care-break>
      <span className={styles.text}>{t('careBreak')}</span>
      <IconButton icon={<IconCloseOutline16 />} aria-label={t('close')} onClick={dismissBreak} />
    </div>
  )
}
