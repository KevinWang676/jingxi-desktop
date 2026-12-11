/** 声音相关的图标：与 base/icons.tsx 同样的 16px 线性风格，颜色跟随文字 */

const outline = {
  stroke: 'currentColor',
  strokeWidth: 1.3,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const

const Speaker = () => (
  <path
    d="M2.2 6.3h1.9l3-2.5c.4-.3 1-.1 1 .5v7.4c0 .6-.6.8-1 .5l-3-2.5H2.2a.7.7 0 0 1-.7-.7V7c0-.4.3-.7.7-.7Z"
    {...outline}
  />
)

/** 喇叭：朗读、自动朗读已打开 */
export const IconSpeakerOutline16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <Speaker />
    <path d="M10.6 6.1a2.7 2.7 0 0 1 0 3.8M12.4 4.3a5.2 5.2 0 0 1 0 7.4" {...outline} />
  </svg>
)

/** 喇叭带斜线：自动朗读已关闭 */
export const IconSpeakerOffOutline16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <Speaker />
    <path d="m10.8 6.2 3.6 3.6M14.4 6.2l-3.6 3.6" {...outline} />
  </svg>
)

/** 麦克风：上传录音 */
export const IconMicOutline16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="5.7" y="1.7" width="4.6" height="7.6" rx="2.3" {...outline} />
    <path d="M3.4 7.4a4.6 4.6 0 0 0 9.2 0M8 12v2.3M5.8 14.3h4.4" {...outline} />
  </svg>
)
