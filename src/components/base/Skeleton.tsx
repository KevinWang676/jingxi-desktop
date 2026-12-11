import clsx from 'clsx'
import type { CSSProperties } from 'react'

/**
 * 加载占位：用内容的大致形状代替转圈。读屏只听到一次「加载中」（由外层的 role=status 提供），占位块本身不出声。
 */
export const Skeleton = ({
  width,
  height = 14,
  radius,
  className,
  style,
}: {
  width?: number | string
  height?: number | string
  radius?: number | string
  className?: string
  style?: CSSProperties
}) => (
  <span
    aria-hidden
    className={clsx('jx-skeleton', className)}
    style={{ width, height, ...(radius === undefined ? {} : { borderRadius: radius }), ...style }}
  />
)
