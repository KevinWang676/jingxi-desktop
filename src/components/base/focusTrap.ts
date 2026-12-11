/**
 * 盖在页面上的一层（弹窗、窄窗口里的档案抽屉）：Tab 只在这一层里循环，走不到后面被盖住的页面。
 */

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])'

/** 容器里第一个和最后一个可聚焦的元素（看不见的不算） */
const focusEdges = (root: HTMLElement): [HTMLElement | undefined, HTMLElement | undefined] => {
  const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (item) => item.offsetParent !== null || item === document.activeElement
  )
  return [items[0], items.at(-1)]
}

/**
 * 处理一次 Tab：到了最后一个再按 Tab 回到第一个，反之亦然。
 * 菜单、下拉等浮层挂在容器之外，焦点在它们里面时不干预。
 */
export const keepTabInside = (
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'preventDefault'>,
  root: HTMLElement
) => {
  if (event.key !== 'Tab') {
    return
  }
  const active = document.activeElement
  if (active instanceof HTMLElement && active !== document.body && !root.contains(active)) {
    return
  }
  const [first, last] = focusEdges(root)
  if (!first || !last) {
    event.preventDefault()
    return
  }
  if (event.shiftKey && (active === first || active === root)) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && active === last) {
    event.preventDefault()
    first.focus()
  }
}
