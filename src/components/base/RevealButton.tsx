import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { IconEyeOffOutline16, IconEyeOutline16 } from './shellIcons.js'
import styles from './RevealButton.module.css'

/** 密钥输入框里的「显示 / 隐藏」：粘贴之后可以看一眼是不是完整的那一串 */
export const RevealButton = ({
  shown,
  onToggle,
  disabled,
  className,
}: {
  shown: boolean
  onToggle: () => void
  disabled?: boolean
  className?: string
}) => {
  const t = useTranslate()
  return (
    <button
      type="button"
      className={clsx(styles.reveal, className)}
      aria-label={t(shown ? 'keyHide' : 'keyShow')}
      aria-pressed={shown}
      disabled={disabled}
      // 不抢走输入框的焦点：点完还能接着改
      onMouseDown={(event) => event.preventDefault()}
      onClick={onToggle}
    >
      {shown ? <IconEyeOffOutline16 /> : <IconEyeOutline16 />}
    </button>
  )
}
