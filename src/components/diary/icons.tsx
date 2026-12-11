/** 日记页自己用的几个图标：线条画，颜色跟随文字 */

const stroke = {
  stroke: 'currentColor',
  strokeWidth: 1.35,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const

/** 一本带书签的本子：边栏里「日记」的入口 */
export const IconDiaryOutline16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M4.2 2.2H11.4C12.06 2.2 12.6 2.74 12.6 3.4V12.6C12.6 13.26 12.06 13.8 11.4 13.8H4.2C3.76 13.8 3.4 13.44 3.4 13V3C3.4 2.56 3.76 2.2 4.2 2.2Z"
      {...stroke}
    />
    <path d="M5.9 2.4V13.6" {...stroke} />
    <path d="M8.3 5.6H10.4M8.3 8H10.4" {...stroke} />
  </svg>
)

export const IconChevronLeft14 = () => (
  <svg width={14} height={14} viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M8.6 3L4.9 7L8.6 11" {...stroke} />
  </svg>
)

export const IconChevronRight14 = () => (
  <svg width={14} height={14} viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M5.4 3L9.1 7L5.4 11" {...stroke} />
  </svg>
)
