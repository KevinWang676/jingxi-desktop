/** 外壳与对话区新增的图标：16px 画板，1.35px 描边，与 icons.tsx 里手绘的那一组同一种笔触。 */

const Svg = ({ children }: { children: React.ReactNode }) => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    {children}
  </svg>
)

const stroke = {
  stroke: 'currentColor',
  strokeWidth: 1.35,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const

/** 无痕：一只闭着的眼睛 */
export const IconIncognitoOutline16 = () => (
  <Svg>
    <path d="M2 6.6C3.4 8.5 5.5 9.6 8 9.6C10.5 9.6 12.6 8.5 14 6.6" {...stroke} />
    <path d="M4.1 8.5L3 10.3M8 9.7V11.8M11.9 8.5L13 10.3" {...stroke} />
  </Svg>
)

/** 继续写：一支笔尖向右的箭头 */
export const IconContinueOutline16 = () => (
  <Svg>
    <path d="M3 8H12.4M9 4.4L12.6 8L9 11.6" {...stroke} />
  </Svg>
)

/** 向下：回到最新一条 */
export const IconArrowDownOutline16 = () => (
  <Svg>
    <path d="M8 3V12.4M4.4 9L8 12.6L11.6 9" {...stroke} />
  </Svg>
)

/** 记忆：一张折了角的小卡片，上面两行字 */
export const IconMemoryOutline16 = () => (
  <Svg>
    <path
      d="M3.4 2.6H9.6L12.6 5.6V12.2C12.6 12.9 12.1 13.4 11.4 13.4H4.6C3.9 13.4 3.4 12.9 3.4 12.2V2.6Z"
      {...stroke}
    />
    <path d="M9.4 2.8V5.8H12.4M5.8 8.4H10.2M5.8 10.8H8.6" {...stroke} />
  </Svg>
)

/** 搜索：快速切换 */
export const IconFindOutline16 = () => (
  <Svg>
    <circle cx={7.2} cy={7.2} r={4.3} {...stroke} />
    <path d="M10.5 10.5L13.4 13.4" {...stroke} />
  </Svg>
)

/** 离线：断开的云 */
export const IconOfflineOutline16 = () => (
  <Svg>
    <path
      d="M5 12.4H4.6C3.2 12.4 2 11.3 2 9.9C2 8.6 3 7.5 4.3 7.4C4.5 5.5 6.1 4 8 4C8.6 4 9.2 4.1 9.7 4.4M11.5 6C11.6 6.4 11.7 6.9 11.7 7.4C13 7.5 14 8.6 14 9.9C14 11.3 12.8 12.4 11.4 12.4H8.2"
      {...stroke}
    />
    <path d="M3 2.6L13 13.4" {...stroke} />
  </Svg>
)

/** 显示密钥：一只睁开的眼睛 */
export const IconEyeOutline16 = () => (
  <Svg>
    <path
      d="M1.8 8C3.3 5.3 5.4 3.9 8 3.9C10.6 3.9 12.7 5.3 14.2 8C12.7 10.7 10.6 12.1 8 12.1C5.4 12.1 3.3 10.7 1.8 8Z"
      {...stroke}
    />
    <circle cx={8} cy={8} r={2} {...stroke} />
  </Svg>
)

/** 隐藏密钥：睁开的眼睛上一道斜线 */
export const IconEyeOffOutline16 = () => (
  <Svg>
    <path
      d="M1.8 8C3.3 5.3 5.4 3.9 8 3.9C10.6 3.9 12.7 5.3 14.2 8C12.7 10.7 10.6 12.1 8 12.1C5.4 12.1 3.3 10.7 1.8 8Z"
      {...stroke}
    />
    <circle cx={8} cy={8} r={2} {...stroke} />
    <path d="M2.6 13.4L13.4 2.6" {...stroke} />
  </Svg>
)
