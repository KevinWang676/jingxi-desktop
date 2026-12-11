/**
 * 快捷键的写法随平台而变：macOS 用符号连写（⌘K、⇧⌘N），Windows 与 Linux 用加号连接的键名（Ctrl+K、Ctrl+Shift+N）。
 * 界面上所有提到快捷键的地方都经过这里，Windows 上不会出现 ⌘。
 *
 * 组合键的写法：用加号连接，mod 表示主修饰键（macOS 的 ⌘、其他平台的 Ctrl），
 * 其余可用 shift、alt、ctrl、enter、esc、up、down、left、right、tab、space、backspace，或单个字符。
 */

export type ShortcutPlatform = 'mac' | 'other'

const MAC_KEYS: Record<string, string> = {
  mod: '⌘',
  ctrl: '⌃',
  alt: '⌥',
  shift: '⇧',
  enter: '↵',
  esc: 'Esc',
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
  tab: '⇥',
  space: 'Space',
  backspace: '⌫',
}

const OTHER_KEYS: Record<string, string> = {
  mod: 'Ctrl',
  ctrl: 'Ctrl',
  alt: 'Alt',
  shift: 'Shift',
  enter: 'Enter',
  esc: 'Esc',
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
  tab: 'Tab',
  space: 'Space',
  backspace: 'Backspace',
}

/** macOS 上修饰键的书写顺序（与系统菜单一致）：⌃ ⌥ ⇧ ⌘ */
const MAC_ORDER = ['ctrl', 'alt', 'shift', 'mod']
/** 其他平台：Ctrl Alt Shift */
const OTHER_ORDER = ['mod', 'ctrl', 'alt', 'shift']

/** 按平台写出一个组合键。纯函数，便于测试；界面里用下面的 formatShortcut。 */
export const formatShortcutFor = (combo: string, platform: ShortcutPlatform): string => {
  const parts = combo
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
  const order = platform === 'mac' ? MAC_ORDER : OTHER_ORDER
  const names = platform === 'mac' ? MAC_KEYS : OTHER_KEYS
  const modifiers = parts
    .map((part) => part.toLowerCase())
    .filter((part) => order.includes(part))
    .sort((a, b) => order.indexOf(a) - order.indexOf(b))
  const keys = parts.filter((part) => !order.includes(part.toLowerCase()))
  const label = (part: string) =>
    names[part.toLowerCase()] ?? (part.length === 1 ? part.toUpperCase() : part)
  const all = [...new Set(modifiers)].map(label).concat(keys.map(label))
  // macOS：修饰键符号与单个字符连写（⌘K）；键名是单词时用空格隔开（⌘ Esc）
  if (platform === 'mac') {
    return all.reduce(
      (text, part) => (text && /[A-Za-z]{2,}/.test(part) ? `${text} ${part}` : text + part),
      ''
    )
  }
  return all.join('+')
}

/** 由运行环境判断平台：桌面应用报告的平台优先，其次看浏览器 */
export const detectShortcutPlatform = (
  desktopPlatform: string | undefined,
  navigatorPlatform: string | undefined
): ShortcutPlatform =>
  (desktopPlatform ?? '') === 'darwin' ||
  (desktopPlatform === undefined && /mac|iphone|ipad/i.test(navigatorPlatform ?? ''))
    ? 'mac'
    : 'other'

let cached: ShortcutPlatform | undefined

const currentPlatform = (): ShortcutPlatform => {
  if (cached === undefined) {
    const host = globalThis as {
      desktop?: { platform?: string }
      navigator?: { platform?: string; userAgent?: string }
    }
    cached = detectShortcutPlatform(
      host.desktop?.platform,
      host.navigator?.platform || host.navigator?.userAgent
    )
  }
  return cached
}

/** 当前平台上这个组合键的写法：formatShortcut('mod+K') 在 macOS 是 ⌘K，在 Windows 是 Ctrl+K */
export const formatShortcut = (combo: string): string => formatShortcutFor(combo, currentPlatform())

/** 提示文字后面带上快捷键：「开启新对话 ⌘N」 */
export const withShortcut = (label: string, combo: string): string =>
  `${label}  ${formatShortcut(combo)}`

const ARIA_KEYS: Record<string, string> = {
  ctrl: 'Control',
  alt: 'Alt',
  shift: 'Shift',
  enter: 'Enter',
  esc: 'Escape',
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  tab: 'Tab',
  space: 'Space',
  backspace: 'Backspace',
}

/** aria-keyshortcuts 的写法（给读屏）：mod 在 macOS 是 Meta，其他平台是 Control */
export const ariaShortcutFor = (combo: string, platform: ShortcutPlatform): string =>
  combo
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const key = part.toLowerCase()
      if (key === 'mod') {
        return platform === 'mac' ? 'Meta' : 'Control'
      }
      return ARIA_KEYS[key] ?? (part.length === 1 ? part.toUpperCase() : part)
    })
    .join('+')

export const ariaShortcut = (combo: string): string => ariaShortcutFor(combo, currentPlatform())
