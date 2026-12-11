import type { DesktopBridge } from '../../desktop/bridge.js'

declare global {
  interface Window {
    desktop?: DesktopBridge
  }
}

/** 桌面应用的原生能力；在浏览器中运行（开发调试）时为 undefined。 */
export const desktop: DesktopBridge | undefined = window.desktop
