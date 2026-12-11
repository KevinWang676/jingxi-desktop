import clsx from 'clsx'
import type { ReactNode } from 'react'
import { IconCheckOutline16 } from './icons.js'
import styles from './Checkbox.module.css'

/** 复选框：整行可点，原生 input 负责键盘与读屏 */
export const Checkbox = ({
  checked,
  onChange,
  children,
  disabled = false,
  className,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  children: ReactNode
  disabled?: boolean
  className?: string
}) => (
  <label className={clsx(styles.row, disabled && styles.disabled, className)}>
    <input
      type="checkbox"
      className={styles.input}
      checked={checked}
      disabled={disabled}
      onChange={(event) => onChange(event.target.checked)}
    />
    <span className={clsx(styles.box, checked && styles.checked)} aria-hidden>
      {checked ? <IconCheckOutline16 /> : null}
    </span>
    <span className={styles.label}>{children}</span>
  </label>
)
