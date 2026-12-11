import clsx from 'clsx'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useDismiss, VIEWPORT_PADDING } from './anchored.js'
import type { MenuOption } from './Menu.js'
import { useMenuKeys } from './menuKeys.js'
import styles from './Menu.module.css'

/** 右键菜单：出现在指针位置，放不下时向视口内收；点外部或 Esc 关闭。样式与点击展开的 Menu 相同。 */
export const ContextMenu = ({
  point,
  options,
  onClose,
}: {
  /** 指针在视口中的位置 */
  point: { x: number; y: number }
  options: MenuOption[]
  onClose: () => void
}) => {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
  useDismiss(true, [ref], onClose)
  useMenuKeys(true, ref, onClose)

  useLayoutEffect(() => {
    const menu = ref.current
    if (menu) {
      const { width, height } = menu.getBoundingClientRect()
      setPosition({
        left: Math.max(
          VIEWPORT_PADDING,
          Math.min(point.x, window.innerWidth - width - VIEWPORT_PADDING)
        ),
        top: Math.max(
          VIEWPORT_PADDING,
          Math.min(point.y, window.innerHeight - height - VIEWPORT_PADDING)
        ),
      })
    }
  }, [point.x, point.y])

  return createPortal(
    <div
      ref={ref}
      className={styles.menu}
      style={position ?? { top: 0, left: 0, visibility: 'hidden' }}
      role="menu"
      onContextMenu={(event) => event.preventDefault()}
    >
      {options.map((option) => (
        <div
          key={option.key}
          role="menuitem"
          tabIndex={-1}
          className={clsx(styles.option, option.danger && styles.danger)}
          onClick={() => {
            onClose()
            option.onSelect()
          }}
        >
          <span className={styles.icon}>{option.icon}</span>
          {option.label}
        </div>
      ))}
    </div>,
    document.body
  )
}
