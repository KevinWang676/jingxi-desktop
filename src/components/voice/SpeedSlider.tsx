import clsx from 'clsx'
import { useState } from 'react'
import { SPEED_MAX, SPEED_MIN, SPEED_STEP } from '../../services/voice/resolve.js'
import { Slider } from '../base/Slider.js'
import styles from './Voice.module.css'

/**
 * 语速滑块（0.8–1.2 倍）。拖动时只更新显示，松手（或用键盘改动后离开）才保存：
 * 角色档案每改一次都会留下修订记录，不必为拖动途中的每一格都记一笔。
 */
export const SpeedSlider = ({
  value,
  label,
  className,
  onCommit,
}: {
  value: number
  label: string
  className?: string
  onCommit: (value: number) => void
}) => {
  const [draft, setDraft] = useState<number | null>(null)
  const shown = draft ?? value
  const commit = () => {
    if (draft !== null && draft !== value) {
      onCommit(draft)
    }
    setDraft(null)
  }
  return (
    <div className={clsx(styles.slider, className)}>
      <Slider
        min={SPEED_MIN}
        max={SPEED_MAX}
        step={SPEED_STEP}
        value={shown}
        aria-label={label}
        aria-valuetext={`${shown.toFixed(2)}×`}
        onChange={(event) => setDraft(Number(event.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <span className={styles.sliderValue}>{shown.toFixed(2)}×</span>
    </div>
  )
}
