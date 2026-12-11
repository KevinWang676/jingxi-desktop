import { createRoot } from 'react-dom/client'
import { App } from './app/App.js'
import { setupDesktop } from './app/desktop.js'
import { setupTextSize } from './app/textSize.js'
import { setupTheme } from './app/theme.js'
import { ensureKatex } from './services/markdown/katex.js'
import './app/theme.css'
import './app/global.css'
import './components/base/controls.css'

ensureKatex()
// 楷体（旁白、问候语）在第一屏就会用到：现在就开始读，界面画出来时它已经就位，文字不会先宋体后楷体地跳一下
void document.fonts.load('16px "LXGW WenKai"', '你好，我是鲸喜。').catch(() => undefined)
setupTheme()
setupTextSize()
setupDesktop()

createRoot(document.getElementById('root') as HTMLElement).render(<App />)
