import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { openDiaryPage, useDiaryPage } from './diaryPageState.js'
import { IconDiaryOutline16 } from './icons.js'
import { useUnreadDiary } from './useDiaryView.js'
import styles from './DiaryNavButton.module.css'

/**
 * 边栏底部的「日记」入口。有没读过的日记时，图标右上角亮一颗金色的小圆点。
 * 按钮的样子由边栏决定（三个 class 从边栏传进来），这里只管图标、圆点和点开之后的事。
 */
export const DiaryNavButton = ({
  className,
  iconClassName,
  labelClassName,
  onOpen,
}: {
  className?: string
  iconClassName?: string
  labelClassName?: string
  /** 打开之后（移动端据此收起抽屉） */
  onOpen?: () => void
}) => {
  const t = useTranslate()
  const unread = useUnreadDiary() !== undefined
  // 日记页开着时，和选中的对话一样标出来
  const open = useDiaryPage((state) => state.open)
  return (
    <button
      type="button"
      className={className}
      aria-current={open ? 'page' : undefined}
      data-diary-unread={unread || undefined}
      onClick={() => {
        openDiaryPage()
        onOpen?.()
      }}
    >
      <span className={clsx(iconClassName, styles.icon)}>
        <IconDiaryOutline16 />
        {unread ? (
          <span className={styles.dot} role="status" aria-label={t('diaryUnread')} />
        ) : null}
      </span>
      <span className={labelClassName}>{t('diaryTitle')}</span>
    </button>
  )
}
