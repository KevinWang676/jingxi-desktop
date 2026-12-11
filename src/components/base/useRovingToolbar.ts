import { useCallback, useRef } from 'react'

const ITEMS = 'button, a[href]'

const enabled = (item: HTMLElement) => !(item as HTMLButtonElement).disabled

/**
 * 一排图标按钮作为一个工具栏（WAI-ARIA toolbar）：Tab 只停在其中一个上，左右方向键在它们之间移动，
 * Home / End 到两端。做法是「流动的 tabindex」：当前那一个 tabindex=0，其余为 -1；
 * 记住上次停在哪一个，Tab 回来还是它。按钮的增减、停用由 MutationObserver 跟上，组件不必另外通知。
 */
const attach = (root: HTMLElement) => {
  let current: HTMLElement | null = null
  const all = () => Array.from(root.querySelectorAll<HTMLElement>(ITEMS))
  const sync = () => {
    const items = all()
    const usable = items.filter(enabled)
    if (!current || !usable.includes(current)) {
      current = usable[0] ?? null
    }
    for (const item of items) {
      const value = item === current ? '0' : '-1'
      if (item.getAttribute('tabindex') !== value) {
        item.setAttribute('tabindex', value)
      }
    }
  }
  const onFocusIn = (event: FocusEvent) => {
    const item =
      event.target instanceof HTMLElement ? event.target.closest<HTMLElement>(ITEMS) : null
    if (item && root.contains(item) && item !== current) {
      current = item
      sync()
    }
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) {
      return
    }
    const usable = all().filter(enabled)
    const index = current ? usable.indexOf(current) : -1
    const next =
      event.key === 'ArrowRight'
        ? usable[(index + 1) % usable.length]
        : event.key === 'ArrowLeft'
          ? usable[(index - 1 + usable.length) % usable.length]
          : event.key === 'Home'
            ? usable[0]
            : event.key === 'End'
              ? usable.at(-1)
              : undefined
    if (next) {
      event.preventDefault()
      current = next
      sync()
      next.focus()
    }
  }
  sync()
  // 只看按钮的增减与停用；这里自己改的 tabindex 不在观察之列，不会反复触发
  const observer = new MutationObserver(sync)
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['disabled'],
  })
  root.addEventListener('focusin', onFocusIn)
  root.addEventListener('keydown', onKeyDown)
  return () => {
    observer.disconnect()
    root.removeEventListener('focusin', onFocusIn)
    root.removeEventListener('keydown', onKeyDown)
  }
}

/** 返回一个 ref 回调，挂在工具栏的容器上（容器之后才出现、或换了一个，也照样接上） */
export const useRovingToolbar = () => {
  const detach = useRef<(() => void) | null>(null)
  return useCallback((root: HTMLElement | null) => {
    detach.current?.()
    detach.current = root ? attach(root) : null
  }, [])
}
