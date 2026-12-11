import clsx from 'clsx'
import type { CSSProperties, InputHTMLAttributes } from 'react'

/** 滑块：原生 range，已滑过的一段用鲸蓝填充。min / max / value 必填，用来计算填充比例。 */
export const Slider = ({
  min,
  max,
  value,
  className,
  style,
  ...props
}: {
  min: number
  max: number
  value: number
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'min' | 'max' | 'value'>) => (
  <input
    type="range"
    className={clsx('jx-range', className)}
    min={min}
    max={max}
    value={value}
    style={
      {
        '--range-progress': `${max > min ? ((value - min) / (max - min)) * 100 : 0}%`,
        ...style,
      } as CSSProperties
    }
    {...props}
  />
)
