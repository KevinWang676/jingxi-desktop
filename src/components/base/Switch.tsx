import clsx from 'clsx'
import styles from './Switch.module.css'

/** 开关：role=switch，空格或回车切换 */
export const Switch = ({
  checked,
  onChange,
  ariaLabel,
  disabled = false,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  ariaLabel: string
  disabled?: boolean
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    disabled={disabled}
    className={clsx(styles.switch, checked && styles.checked)}
    onClick={() => onChange(!checked)}
  >
    <span className={styles.thumb} />
  </button>
)
