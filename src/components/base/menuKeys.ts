import { useEffect, useRef, type RefObject } from 'react'

const ITEM_SELECTOR = '[role="menuitem"], [role="option"]'

/** 菜单里下一个要聚焦的项：方向键循环，Home / End 到两端。纯计算，便于测试。 */
export const nextMenuIndex = (key: string, current: number, count: number): number | null => {
  if (count <= 0) {
    return null
  }
  switch (key) {
    case 'ArrowDown':
      return current < 0 ? 0 : (current + 1) % count
    case 'ArrowUp':
      return current < 0 ? count - 1 : (current - 1 + count) % count
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return null
  }
}

/**
 * 菜单与下拉列表的键盘操作：打开后焦点落在已选项（没有则是第一项），上下键移动，回车或空格选中，
 * Tab 关闭；关闭时把焦点还给打开它的元素。菜单项需要 tabIndex={-1}。
 */
export const useMenuKeys = (
  open: boolean,
  menuRef: RefObject<HTMLElement | null>,
  onClose: () => void
) => {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) {
      return
    }
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const items = () =>
      Array.from(menuRef.current?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? [])
    // 等浮层定位完成再聚焦，避免页面跟着滚动
    const frame = requestAnimationFrame(() => {
      const list = items()
      const selected = list.find((item) => item.getAttribute('aria-selected') === 'true')
      ;(selected ?? list[0])?.focus({ preventScroll: true })
    })
    const onKeyDown = (event: KeyboardEvent) => {
      const menu = menuRef.current
      if (!menu) {
        return
      }
      const list = items()
      const current = list.indexOf(document.activeElement as HTMLElement)
      if (event.key === 'Tab') {
        onCloseRef.current()
        return
      }
      if ((event.key === 'Enter' || event.key === ' ') && current >= 0) {
        event.preventDefault()
        list[current]?.click()
        return
      }
      const next = nextMenuIndex(event.key, current, list.length)
      if (next !== null) {
        event.preventDefault()
        list[next]?.focus({ preventScroll: false })
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('keydown', onKeyDown)
      // 焦点还在菜单里（或已随菜单消失）时还给触发元素；用户点了别处就不抢焦点
      const active = document.activeElement
      if (
        opener?.isConnected &&
        (active === document.body || active === null || !active.isConnected)
      ) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [open, menuRef])
}
