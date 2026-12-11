import { promises as dns } from 'node:dns'
import { existsSync, promises as fs, readFileSync, renameSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  nativeTheme,
  net,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron'
import type { Appearance, DesktopCommand, NetHead, NetRequest, WebResult } from './bridge.js'
import { DailyState } from './daily.js'
import { DiaryStore } from './diary.js'
import {
  BUILTIN_API_ORIGIN,
  BUILTIN_PROVIDER,
  BUILTIN_SECRET,
  BUILTIN_VOICE_URL,
  JX_KEY_PATTERN,
} from './builtin.js'
import { ConfigStore, normalizeBaseUrl, type SearchConfig } from './config.js'
import { DEEP_LINK_SCHEME, findKeyLink, parseKeyLink } from './deeplink.js'
import { originOf, resolveSearch, resolveTarget } from './pinning.js'
import {
  deleteVoice,
  evictSpeech,
  SpeechCache,
  synthesizeSpeech,
  VoiceStore,
  type VoiceResult,
} from './voice.js'
import {
  assertPublicUrl,
  readPage,
  readPageViaService,
  searchWeb,
  WebError,
  type PageResult,
} from './web.js'
import {
  BackgroundStore,
  CharacterStore,
  ChatStore,
  writeAtomic,
  type FileRecord,
  type SessionMeta,
} from './store.js'

const isMac = process.platform === 'darwin'
const isWindows = process.platform === 'win32'
/** 开发时加载 rspack 开发服务器；发布版本只加载随应用打包的页面。 */
const devUrl = app.isPackaged ? undefined : process.env.DESKTOP_DEV_URL
const APP_URL = 'app://chat/'
const startUrl = devUrl ?? `${APP_URL}index.html`
const rendererDir = path.join(__dirname, '../dist')

/** 产品名：窗口标题、菜单与「关于」里显示的名字 */
const PRODUCT_NAME = '鲸喜日记'
const PRODUCT_NAME_EN = 'Jingxi Diary'

// 应用的内部名称固定为「鲸喜」，不随产品名改变：macOS 上加密密钥用的钥匙串条目以它命名
// （「鲸喜 Safe Storage」），跟着产品名改掉的话，已保存的密钥就再也解不开了。显示用的名字见 PRODUCT_NAME。
app.setName('鲸喜')

// 开发与测试时可以把数据放到别处，不碰本机真实的数据目录；发布版本不读取该变量。
const devUserData = app.isPackaged ? undefined : process.env.JINGXI_USER_DATA

// 数据目录与显示名称解耦：固定为 JingXi，以后改名或换图标，都不会让已有对话「消失」。
// 早期版本名为 DeepSeek Chat，数据在 DeepSeekChat 目录：首次启动时整体移到新目录（同一磁盘内的改名，不复制）。
if (devUserData) {
  app.setPath('userData', path.resolve(devUserData))
} else if (!app.commandLine.hasSwitch('user-data-dir')) {
  const appData = app.getPath('appData')
  const current = path.join(appData, 'JingXi')
  const legacy = path.join(appData, 'DeepSeekChat')
  if (!existsSync(current) && existsSync(legacy)) {
    try {
      renameSync(legacy, current)
    } catch {
      // 移动失败时继续使用旧目录，数据不受影响。
    }
  }
  app.setPath('userData', existsSync(current) || !existsSync(legacy) ? current : legacy)
}
const userData = app.getPath('userData')
const dataDir = path.join(userData, 'data')
const store = new ChatStore(dataDir)
const backgrounds = new BackgroundStore(path.join(dataDir, 'backgrounds'))
const characters = new CharacterStore(path.join(dataDir, 'characters'))
const voices = new VoiceStore(path.join(dataDir, 'voices'))
/** 合成过的句子缓存在数据目录之外：随时可以清空，不属于用户的数据 */
const speechCache = new SpeechCache(path.join(userData, 'cache', 'tts'))
/** 随应用附带的声音：安装包里在 resources/voices，开发时在 build/voices；没有这个目录时什么也不做 */
const bundledVoices = voices
  .importBundled(
    app.isPackaged
      ? path.join(process.resourcesPath, 'voices')
      : path.join(__dirname, '../build/voices')
  )
  .catch(() => [])
const stagingDir = path.join(dataDir, '.import')
const daily = new DailyState(dataDir)
const diary = new DiaryStore(path.join(dataDir, 'diary'))
/** 开发与测试时缩短「对话停下来多久后提炼记忆」的等待（毫秒）；发布版本不读取该变量 */
const devMemoryIdle = app.isPackaged ? Number.NaN : Number(process.env.JINGXI_MEMORY_IDLE_MS)
/**
 * 开发与测试时缩短日记与关怀提醒的等待（毫秒），并打开界面上的调试入口；发布版本不读取这些变量。
 * JINGXI_DIARY_FIRST_IDLE_MS：第一次聊天停下来多久后写第一篇日记；JINGXI_BREAK_AFTER_MS：连续聊多久后提醒休息；
 * JINGXI_DIARY_TOOLS=1：挂出 window.__jingxiDiary（指定日期写一篇等）。
 */
const devDiary = (() => {
  if (app.isPackaged) {
    return undefined
  }
  const positive = (value: string | undefined) => {
    const number = Number(value)
    return Number.isFinite(number) && number > 0 ? number : undefined
  }
  const firstIdleMs = positive(process.env.JINGXI_DIARY_FIRST_IDLE_MS)
  const breakAfterMs = positive(process.env.JINGXI_BREAK_AFTER_MS)
  const tools = process.env.JINGXI_DIARY_TOOLS === '1'
  return firstIdleMs !== undefined || breakAfterMs !== undefined || tools
    ? {
        ...(firstIdleMs === undefined ? {} : { firstIdleMs }),
        ...(breakAfterMs === undefined ? {} : { breakAfterMs }),
        ...(tools ? { tools } : {}),
      }
    : undefined
})()
let staging: ChatStore | null = null

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
])

// ---------- 模型服务配置与密钥：密钥用系统钥匙串加密后保存 ----------

/** 鲸喜接口的地址；开发与测试时可用环境变量指向本机的模拟服务，发布版本固定 */
const builtinOrigin =
  (!app.isPackaged && originOf(process.env.JINGXI_API_ORIGIN)) || BUILTIN_API_ORIGIN
const builtinBaseUrl =
  builtinOrigin === BUILTIN_API_ORIGIN ? BUILTIN_PROVIDER.baseUrl : `${builtinOrigin}/v1`
const voiceUrl =
  builtinOrigin === BUILTIN_API_ORIGIN ? BUILTIN_VOICE_URL : `${builtinOrigin}/v1/tts`

const config = new ConfigStore(
  userData,
  {
    // Linux 没有钥匙串时 Electron 退回 basic_text（只是混淆，不是加密）：按不可用处理
    available: () =>
      safeStorage.isEncryptionAvailable() &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
    encrypt: (value) => safeStorage.encryptString(value),
    decrypt: (value) => safeStorage.decryptString(value),
  },
  writeAtomic,
  builtinOrigin
)

// ---------- 窗口 ----------

type WindowState = { x?: number; y?: number; width: number; height: number; maximized: boolean }

const windowStateFile = path.join(userData, 'window-state.json')
const DEFAULT_STATE: WindowState = { width: 1180, height: 800, maximized: false }

const readWindowState = (): WindowState => {
  try {
    const saved = JSON.parse(readFileSync(windowStateFile, 'utf8')) as WindowState
    if (!Number.isFinite(saved.width) || !Number.isFinite(saved.height)) {
      return DEFAULT_STATE
    }
    const state = { ...DEFAULT_STATE, ...saved }
    const { x, y } = state
    // 上次所在的显示器已断开时回到默认位置，避免窗口落在屏幕外。
    const visible =
      x !== undefined &&
      y !== undefined &&
      screen.getAllDisplays().some(({ workArea }) => {
        return (
          x < workArea.x + workArea.width - 80 &&
          x + state.width > workArea.x + 80 &&
          y >= workArea.y - 8 &&
          y < workArea.y + workArea.height - 80
        )
      })
    return visible ? state : { ...state, x: undefined, y: undefined }
  } catch {
    return DEFAULT_STATE
  }
}

let mainWindow: BrowserWindow | null = null
/** 用户已要求退出应用（而不只是关闭窗口） */
let quitting = false

// ---------- jingxi:// 链接：官网把密钥交给已安装的应用 ----------

/** 收到但还没交给界面的密钥：界面加载完成并订阅后才发过去，由它显示掩码、征得同意后保存 */
let pendingKeyLink: string | null = null
/** 当前窗口的界面是否已订阅链接事件 */
let linkReady = false

const flushKeyLink = () => {
  const contents = mainWindow?.webContents
  if (pendingKeyLink && linkReady && contents && !contents.isDestroyed()) {
    contents.send('app:key-link', pendingKeyLink)
    pendingKeyLink = null
  }
}

const focusWindow = () => {
  if (!app.isReady()) {
    return
  }
  const win = mainWindow ?? createWindow()
  if (win.isMinimized()) {
    win.restore()
  }
  win.show()
  win.focus()
}

/** 格式不对的链接直接忽略；有效的把窗口带到前台，再请用户确认 */
const receiveKeyLink = (key: string | null) => {
  if (!key) {
    return
  }
  pendingKeyLink = key
  focusWindow()
  flushKeyLink()
}
/**
 * 上次的主题偏好：界面把设置存在自己的 localStorage 里，主进程启动时读不到。
 * 这里另记一份，窗口一创建就用对的底色，手动选了浅色或深色的用户不会先看到一下系统的颜色。
 */
const appearanceFile = path.join(userData, 'appearance.json')
const readSavedPreference = (): Appearance['preference'] => {
  try {
    const saved = (JSON.parse(readFileSync(appearanceFile, 'utf8')) as { preference?: unknown })
      .preference
    return saved === 'light' || saved === 'dark' ? saved : 'system'
  } catch {
    return 'system'
  }
}
const savedPreference = readSavedPreference()
if (savedPreference !== 'system') {
  nativeTheme.themeSource = savedPreference
}

let appearance: Appearance = {
  theme:
    savedPreference === 'system'
      ? nativeTheme.shouldUseDarkColors
        ? 'dark'
        : 'light'
      : savedPreference,
  preference: savedPreference,
  locale: app.getLocale().toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US',
}

/** 窗口底色与界面的页面底色一致（theme.css 的 --jx-bg）：界面画出来之前不闪白 */
const windowBackground = (theme: Appearance['theme']) => (theme === 'dark' ? '#0e1424' : '#ffffff')

const overlayFor = (theme: Appearance['theme']) => ({
  // 透明底色：窗口按钮直接叠在页面（及聊天背景）之上。
  color: '#00000000',
  symbolColor: theme === 'dark' ? '#e8ebf4' : '#1f2430',
  height: 40,
})

const isTrustedUrl = (url: string | undefined) =>
  url !== undefined &&
  (devUrl ? new URL(url).origin === new URL(devUrl).origin : url.startsWith(APP_URL))

const isWebUrl = (url: string) => {
  try {
    return ['http:', 'https:', 'mailto:'].includes(new URL(url).protocol)
  } catch {
    return false
  }
}

const createWindow = () => {
  const state = readWindowState()
  const win = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: 400,
    minHeight: 560,
    title: PRODUCT_NAME,
    show: false,
    backgroundColor: windowBackground(appearance.theme),
    ...(isMac
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 12, y: 21 } }
      : isWindows
        ? { titleBarStyle: 'hidden' as const, titleBarOverlay: overlayFor(appearance.theme) }
        : { autoHideMenuBar: true }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  })
  mainWindow = win
  // 新窗口的界面还没加载：等它订阅后再转交尚未处理的密钥链接
  linkReady = false
  if (state.maximized) {
    win.maximize()
  }
  win.once('ready-to-show', () => win.show())

  let saveTimer: NodeJS.Timeout | null = null
  const saveState = () => {
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) {
      return
    }
    const next: WindowState = { ...win.getNormalBounds(), maximized: win.isMaximized() }
    void writeAtomic(windowStateFile, JSON.stringify(next)).catch(() => {})
  }
  const scheduleSave = () => {
    if (saveTimer) {
      clearTimeout(saveTimer)
    }
    saveTimer = setTimeout(saveState, 500)
  }
  win.on('resize', scheduleSave)
  win.on('move', scheduleSave)
  win.on('maximize', scheduleSave)
  win.on('unmaximize', scheduleSave)
  for (const [event, value] of [
    ['enter-full-screen', true],
    ['leave-full-screen', false],
  ] as const) {
    win.on(event as 'enter-full-screen', () => win.webContents.send('window:fullscreen', value))
  }

  // 关闭前让界面把尚未落盘的内容（如生成到一半的回答）保存完；界面无响应时超时后照常关闭。
  let readyToClose = false
  win.on('close', (event) => {
    if (saveTimer) {
      clearTimeout(saveTimer)
    }
    saveState()
    const contents = win.webContents
    if (readyToClose || contents.isCrashed() || contents.isLoadingMainFrame()) {
      return
    }
    event.preventDefault()
    const finish = () => {
      if (readyToClose) {
        return
      }
      readyToClose = true
      clearTimeout(timeout)
      ipcMain.off('app:close-ready', onReady)
      // 界面已确认对话写完；这里再把列表缓存落盘，然后真正关闭窗口。
      void store
        .flush()
        .catch(() => {})
        .finally(() => {
          if (!win.isDestroyed()) {
            win.close()
          }
        })
    }
    const onReady = (ready: IpcMainEvent) => {
      if (ready.sender === contents) {
        finish()
      }
    }
    const timeout = setTimeout(finish, 3000)
    ipcMain.on('app:close-ready', onReady)
    contents.send('app:before-close')
  })
  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null
    }
    // 退出过程被上面的保存等待打断过，窗口关掉后接着退出。
    if (quitting) {
      app.quit()
    }
  })

  guardContents(win.webContents)
  void win.loadURL(startUrl)
  return win
}

/** 主窗口只显示应用自身的页面；网页链接交给系统浏览器，本地附件预览开在独立的受限窗口。 */
const guardContents = (contents: WebContents) => {
  contents.on('will-navigate', (event, url) => {
    if (!isTrustedUrl(url)) {
      event.preventDefault()
      if (isWebUrl(url)) {
        void shell.openExternal(url)
      }
    }
  })
  contents.setWindowOpenHandler(({ url }) => {
    if (isWebUrl(url)) {
      void shell.openExternal(url)
      return { action: 'deny' }
    }
    // 已发送的图片与 PDF 以 blob: 地址打开查看。
    if (url.startsWith('blob:') && isTrustedUrl(url.slice('blob:'.length))) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 960,
          height: 760,
          autoHideMenuBar: true,
          backgroundColor: windowBackground(appearance.theme),
          titleBarStyle: 'default',
          titleBarOverlay: false,
          webPreferences: { sandbox: true, contextIsolation: true, plugins: true },
        },
      }
    }
    return { action: 'deny' }
  })
  contents.on('did-create-window', (child) => {
    child.webContents.on('will-navigate', (event) => event.preventDefault())
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  })
  contents.on('context-menu', (_event, params) => {
    const zh = appearance.locale === 'zh-CN'
    const items: MenuItemConstructorOptions[] = []
    for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
      items.push({ label: suggestion, click: () => contents.replaceMisspelling(suggestion) })
    }
    if (items.length > 0) {
      items.push({ type: 'separator' })
    }
    if (params.linkURL && isWebUrl(params.linkURL)) {
      items.push(
        {
          label: zh ? '在浏览器中打开链接' : 'Open Link in Browser',
          click: () => void shell.openExternal(params.linkURL),
        },
        {
          label: zh ? '复制链接地址' : 'Copy Link Address',
          click: () => clipboard.writeText(params.linkURL),
        },
        { type: 'separator' }
      )
    }
    if (params.mediaType === 'image') {
      items.push(
        {
          label: zh ? '复制图片' : 'Copy Image',
          click: () => contents.copyImageAt(params.x, params.y),
        },
        { type: 'separator' }
      )
    }
    if (params.isEditable) {
      items.push(
        { label: zh ? '撤销' : 'Undo', role: 'undo', enabled: params.editFlags.canUndo },
        { label: zh ? '重做' : 'Redo', role: 'redo', enabled: params.editFlags.canRedo },
        { type: 'separator' },
        { label: zh ? '剪切' : 'Cut', role: 'cut', enabled: params.editFlags.canCut },
        { label: zh ? '复制' : 'Copy', role: 'copy', enabled: params.editFlags.canCopy },
        { label: zh ? '粘贴' : 'Paste', role: 'paste', enabled: params.editFlags.canPaste },
        { label: zh ? '全选' : 'Select All', role: 'selectAll' }
      )
    } else if (params.selectionText.trim()) {
      items.push(
        { label: zh ? '复制' : 'Copy', role: 'copy' },
        { label: zh ? '全选' : 'Select All', role: 'selectAll' }
      )
    }
    while (items.at(-1)?.type === 'separator') {
      items.pop()
    }
    if (items.length > 0) {
      Menu.buildFromTemplate(items).popup()
    }
  })
}

const sendCommand = (command: DesktopCommand) => {
  const win = mainWindow ?? createWindow()
  if (win.isMinimized()) {
    win.restore()
  }
  win.show()
  if (win.webContents.isLoadingMainFrame()) {
    win.webContents.once('did-finish-load', () => win.webContents.send('app:command', command))
  } else {
    win.webContents.send('app:command', command)
  }
}

const buildMenu = () => {
  const zh = appearance.locale === 'zh-CN'
  const name = zh ? PRODUCT_NAME : PRODUCT_NAME_EN
  const settings: MenuItemConstructorOptions = {
    label: zh ? '设置…' : 'Settings…',
    accelerator: 'CmdOrCtrl+,',
    click: () => sendCommand('settings'),
  }
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: name,
            submenu: [
              { label: zh ? `关于 ${name}` : `About ${name}`, role: 'about' },
              { type: 'separator' },
              settings,
              { type: 'separator' },
              { label: zh ? '服务' : 'Services', role: 'services' },
              { type: 'separator' },
              { label: zh ? `隐藏 ${name}` : `Hide ${name}`, role: 'hide' },
              { label: zh ? '隐藏其他' : 'Hide Others', role: 'hideOthers' },
              { label: zh ? '全部显示' : 'Show All', role: 'unhide' },
              { type: 'separator' },
              { label: zh ? `退出 ${name}` : `Quit ${name}`, role: 'quit' },
            ] as MenuItemConstructorOptions[],
          },
        ]
      : []),
    {
      label: zh ? '文件' : 'File',
      submenu: [
        {
          label: zh ? '开启新对话' : 'New Chat',
          accelerator: 'CmdOrCtrl+N',
          click: () => sendCommand('new-chat'),
        },
        ...(isMac
          ? [
              { type: 'separator' as const },
              { label: zh ? '关闭窗口' : 'Close Window', role: 'close' as const },
            ]
          : [
              settings,
              { type: 'separator' as const },
              { label: zh ? '退出' : 'Quit', role: 'quit' as const },
            ]),
      ],
    },
    {
      label: zh ? '编辑' : 'Edit',
      submenu: [
        { label: zh ? '撤销' : 'Undo', role: 'undo' },
        { label: zh ? '重做' : 'Redo', role: 'redo' },
        { type: 'separator' },
        { label: zh ? '剪切' : 'Cut', role: 'cut' },
        { label: zh ? '复制' : 'Copy', role: 'copy' },
        { label: zh ? '粘贴' : 'Paste', role: 'paste' },
        { label: zh ? '全选' : 'Select All', role: 'selectAll' },
      ],
    },
    {
      label: zh ? '显示' : 'View',
      submenu: [
        {
          label: zh ? '快速切换…' : 'Quick Switcher…',
          accelerator: 'CmdOrCtrl+K',
          click: () => sendCommand('quick-switcher'),
        },
        {
          label: zh ? '角色档案' : 'Character Profile',
          accelerator: 'CmdOrCtrl+I',
          click: () => sendCommand('profile'),
        },
        { type: 'separator' },
        { label: zh ? '实际大小' : 'Actual Size', role: 'resetZoom' },
        { label: zh ? '放大' : 'Zoom In', role: 'zoomIn' },
        { label: zh ? '缩小' : 'Zoom Out', role: 'zoomOut' },
        { type: 'separator' },
        { label: zh ? '切换全屏' : 'Toggle Full Screen', role: 'togglefullscreen' },
        ...(app.isPackaged
          ? []
          : [
              { type: 'separator' as const },
              { role: 'reload' as const },
              { role: 'toggleDevTools' as const },
            ]),
      ],
    },
    {
      label: zh ? '窗口' : 'Window',
      submenu: [
        { label: zh ? '最小化' : 'Minimize', role: 'minimize' },
        { label: zh ? '缩放' : 'Zoom', role: 'zoom' },
        ...(isMac
          ? [
              { type: 'separator' as const },
              { label: zh ? '前置全部窗口' : 'Bring All to Front', role: 'front' as const },
            ]
          : []),
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// ---------- IPC ----------

const assertTrusted = (event: IpcMainInvokeEvent | IpcMainEvent) => {
  if (event.sender !== mainWindow?.webContents || !isTrustedUrl(event.senderFrame?.url)) {
    throw new Error('Untrusted IPC sender')
  }
}

// IPC 参数来自界面进程，这里只按通道声明的类型转发给存储层。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const handle = (channel: string, handler: (...args: any[]) => unknown) =>
  ipcMain.handle(channel, (event, ...args: unknown[]) => {
    assertTrusted(event)
    return handler(...args)
  })

const getStaging = () => (staging ??= new ChatStore(stagingDir))

const registerIpc = () => {
  ipcMain.on('app:boot', (event) => {
    assertTrusted(event)
    event.returnValue = {
      dataPath: dataDir,
      ...(Number.isFinite(devMemoryIdle) && devMemoryIdle > 0
        ? { memoryIdleMs: devMemoryIdle }
        : {}),
      ...(devDiary ? { devDiary } : {}),
      fullscreen: mainWindow?.isFullScreen() ?? false,
      config: config.getConfig(),
      secrets: config.secretNames(),
    }
  })
  ipcMain.on('app:appearance', (event, next: Appearance) => {
    assertTrusted(event)
    const localeChanged = next.locale !== appearance.locale
    const preferenceChanged = next.preference !== appearance.preference
    appearance = {
      theme: next.theme === 'dark' ? 'dark' : 'light',
      preference: ['light', 'dark', 'system'].includes(next.preference)
        ? next.preference
        : 'system',
      locale: next.locale === 'en-US' ? 'en-US' : 'zh-CN',
    }
    nativeTheme.themeSource = appearance.preference
    if (preferenceChanged) {
      void writeAtomic(appearanceFile, JSON.stringify({ preference: appearance.preference })).catch(
        () => {}
      )
    }
    if (isWindows) {
      mainWindow?.setTitleBarOverlay(overlayFor(appearance.theme))
    }
    mainWindow?.setBackgroundColor(windowBackground(appearance.theme))
    if (localeChanged) {
      buildMenu()
    }
  })
  handle('config:set', (value: unknown) => config.setConfig(value))
  handle('secret:set', (name: unknown, value: unknown) => config.setSecret(name, value))
  handle('secret:names', () => config.secretNames())
  // 首次启动页打开时询问：剪贴板里恰好是一把鲸喜密钥才返回它，其他内容一概不读给界面
  handle('key:clipboard', async () => {
    const text = (await clipboard.readText()).trim()
    return JX_KEY_PATTERN.test(text) ? text : null
  })
  // 「粘贴」按钮：只交出像 API 密钥的内容（密钥常用的字母、数字与 - _ . ~ + / = ，不含其他符号），
  // 不把任意剪贴板内容（例如复制过的密码）读给界面；一秒内最多读一次
  let pastedAt = 0
  handle('key:paste', async () => {
    const now = Date.now()
    if (now - pastedAt < 1000) {
      return null
    }
    pastedAt = now
    const text = (await clipboard.readText()).trim()
    return /^[A-Za-z0-9._~+/=-]{16,200}$/.test(text) ? text : null
  })
  ipcMain.on('key:link-ready', (event) => {
    assertTrusted(event)
    linkReady = true
    flushKeyLink()
  })
  registerNetwork()
  handle('memory:load', async () => {
    try {
      return await fs.readFile(memoryFile, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined
      }
      throw error
    }
  })
  handle('memory:save', async (json: unknown) => {
    if (typeof json !== 'string' || json.length > 4 * 1024 * 1024) {
      throw new Error('Invalid memory document')
    }
    await fs.mkdir(dataDir, { recursive: true })
    await writeAtomic(memoryFile, json)
  })
  handle('memory:set-aside', async (stamp: unknown) => {
    // 时间戳由界面给出，只接受数字和连字符：不能借它把文件挪到数据目录以外
    if (typeof stamp !== 'string' || !/^[\d-]{1,32}$/.test(stamp)) {
      throw new Error('Invalid stamp')
    }
    await fs.rename(memoryFile, path.join(dataDir, `memory.corrupt-${stamp}.json`))
  })
  handle('daily:load', () => daily.load())
  handle('daily:acquire', (taskId: string, day: string) => daily.acquire(taskId, day))
  handle('daily:release', (taskId: string, day: string, done: boolean) =>
    daily.release(taskId, day, done === true)
  )
  handle('diary:list', (characterId?: string, month?: string) => diary.list(characterId, month))
  handle('diary:load', (characterId: string, date: string) => diary.load(characterId, date))
  handle('diary:save', (characterId: string, date: string, json: string) =>
    diary.save(characterId, date, json)
  )
  handle('diary:delete', (characterId: string, date: string) => diary.delete(characterId, date))
  handle('diary:delete-all', (characterId: string) => diary.deleteAll(characterId))
  handle('app:reveal-data', async () => {
    await fs.mkdir(dataDir, { recursive: true })
    await shell.openPath(dataDir)
  })

  handle('store:list', () => store.list())
  handle('store:load', (id: string) => store.load(id))
  handle('store:save', (meta: SessionMeta, json: string, files: FileRecord[]) =>
    store.save(meta, json, files)
  )
  handle('store:rename', (id: string, title: string) => store.rename(id, title))
  handle('store:delete', (id: string) => store.delete(id))
  handle('store:put-files', (files: FileRecord[]) => store.putFiles(files))
  handle('store:get-file', (id: string) => store.getFile(id))
  handle('store:remove-files', (ids: string[]) => store.removeFiles(Array.isArray(ids) ? ids : []))
  handle('store:clear', (keepFileIds?: string[]) =>
    store.clear(Array.isArray(keepFileIds) ? keepFileIds : [])
  )

  handle('characters:list', () => characters.list())
  handle('characters:load', (id: string) => characters.load(id))
  handle('characters:save', (id: string, json: string) => characters.save(id, json))
  handle('characters:delete', (id: string) => characters.delete(id))

  handle('staging:reset', async () => {
    await getStaging().destroy()
    staging = null
  })
  handle('staging:add-sessions', async (items: { meta: SessionMeta; json: string }[]) => {
    for (const { meta, json } of items) {
      await getStaging().save(meta, json)
    }
  })
  handle('staging:put-files', (files: FileRecord[]) => getStaging().putFiles(files))
  handle('staging:patch-file-types', (types: Record<string, string>, ids: string[]) =>
    getStaging().patchFileTypes(types, ids)
  )
  handle('staging:commit', async () => {
    const current = getStaging()
    const result = await store.mergeFrom(current)
    await store.flush()
    await current.destroy()
    staging = null
    return result
  })

  handle('backgrounds:list', () => backgrounds.list())
  handle('backgrounds:save', (id: string, bytes: Uint8Array) => backgrounds.save(id, bytes))
  handle('backgrounds:load', (id: string) => backgrounds.load(id))
  handle('backgrounds:delete', (id: string) => backgrounds.delete(id))

  // 声音库：列表等附带的声音放进来之后再读，第一次打开就能看到
  handle('voice:list', async () => {
    await bundledVoices
    return voices.list()
  })
  handle('voice:save', (meta: unknown, clip?: Uint8Array) => voices.save(meta, clip))
  handle('voice:clip', (id: string) => voices.loadClip(id))
  // 删除声音时一并删掉它读过的句子；朗读缓存可以在设置里查看大小、清空
  handle('voice:delete', (id: string) => deleteVoice(id, { store: voices, cache: speechCache }))
  handle('voice:evict', (request: unknown) =>
    evictSpeech(request, { store: voices, cache: speechCache })
  )
  handle('voice:cache-size', () => speechCache.size())
  handle('voice:clear-cache', () => speechCache.clear())
}

// ---------- 网络：模型服务请求、联网搜索与网页阅读 ----------

const memoryFile = path.join(dataDir, 'memory.json')
/** 进行中的请求，按界面生成的 ID 登记，供停止生成时中止 */
const activeRequests = new Map<string, AbortController>()
/** 本地模型首次加载可能很慢，响应头最多等这么久 */
const HEAD_TIMEOUT = 5 * 60_000

/** 开发与测试时允许阅读指定的本机地址（host:port，逗号分隔）；发布版本不读取该变量。 */
const allowedLocalHosts = new Set(
  app.isPackaged ? [] : (process.env.DESKTOP_ALLOW_LOCAL_FETCH ?? '').split(',').filter(Boolean)
)

const lookup = async (hostname: string) =>
  (await dns.lookup(hostname, { all: true, verbatim: true })).map((item) => item.address)

/**
 * 网页阅读会话里的地址检查用 Chromium 自己的解析器：检查与随后的连接共用同一份 DNS 缓存，
 * 恶意域名不能「检查时解析到公网、连接时改指内网」（DNS 重绑定）。
 */
const readerLookup = async (hostname: string) => {
  try {
    const resolved = await getReaderSession().resolveHost(hostname)
    return resolved.endpoints.map((item) => item.address)
  } catch {
    return lookup(hostname)
  }
}

const checkPageUrl = async (value: string, resolve: typeof lookup = lookup) => {
  try {
    if (allowedLocalHosts.has(new URL(value).host)) {
      return
    }
  } catch {
    // 交给下面统一报错
  }
  await assertPublicUrl(value, resolve)
}

/**
 * 网页阅读用独立的内存会话：不带任何 Cookie、不落盘缓存，
 * 并在每一次请求（含重定向的每一跳）发出前检查目标不是本机或内网地址。
 */
const getReaderSession = (() => {
  let reader: Electron.Session | undefined
  return () => {
    if (!reader) {
      reader = session.fromPartition('reader', { cache: false })
      reader.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
      reader.webRequest.onBeforeRequest((details, callback) => {
        checkPageUrl(details.url, readerLookup).then(
          () => callback({}),
          () => callback({ cancel: true })
        )
      })
    }
    return reader
  }
})()

const toWebResult = async <T>(id: unknown, run: (signal: AbortSignal) => Promise<T>) => {
  const controller = new AbortController()
  const key = typeof id === 'string' ? id : ''
  if (key) {
    activeRequests.set(key, controller)
  }
  try {
    return { ok: true, value: await run(controller.signal) } satisfies WebResult<T>
  } catch (error) {
    return {
      ok: false,
      code: controller.signal.aborted
        ? 'aborted'
        : error instanceof WebError
          ? error.code
          : 'network',
      message: error instanceof Error ? error.message : String(error),
      status: error instanceof WebError ? error.status : undefined,
    } satisfies WebResult<T>
  } finally {
    if (activeRequests.get(key) === controller) {
      activeRequests.delete(key)
    }
  }
}

/** 已保存的密钥只发往它所属的主机（见 pinning.ts）；界面给出的地址不能把它带到别处 */
const targetDeps = {
  builtinBaseUrl,
  builtinOrigin,
  getProvider: (id: string) => config.getProvider(id),
  secretFor: (name: string, url: string) => config.secretFor(name, url),
  normalizeBaseUrl,
}

const registerNetwork = () => {
  ipcMain.on('net:abort', (event, id: unknown) => {
    assertTrusted(event)
    if (typeof id === 'string') {
      activeRequests.get(id)?.abort()
    }
  })

  /**
   * 向模型服务发请求并把响应体逐块转发给界面。请求由主进程发出：
   * Key 不经过界面进程，也不受本地模型服务（Ollama、vLLM 等）跨域限制的影响。
   */
  handle('net:request', async (id: string, spec: NetRequest): Promise<NetHead> => {
    const contents = mainWindow?.webContents
    const target = resolveTarget(spec?.provider, targetDeps)
    if (typeof id !== 'string' || !contents || !target) {
      return { error: 'Model service is not configured' }
    }
    if (spec.path !== 'chat/completions' && spec.path !== 'models' && spec.path !== 'key') {
      return { error: 'Unsupported request' }
    }
    // 密钥状态（GET /v1/key）只有鲸喜的接口提供
    if (spec.path === 'key' && target.baseUrl !== builtinBaseUrl) {
      return { error: 'Unsupported request' }
    }
    const post = spec.path === 'chat/completions'
    const controller = new AbortController()
    activeRequests.set(id, controller)
    const release = () => {
      if (activeRequests.get(id) === controller) {
        activeRequests.delete(id)
      }
    }
    const timer = setTimeout(() => controller.abort(), HEAD_TIMEOUT)
    let response: Response
    try {
      response = await net.fetch(`${target.baseUrl}/${spec.path}`, {
        method: post ? 'POST' : 'GET',
        headers: {
          Accept: post ? 'text/event-stream, application/json' : 'application/json',
          ...(post ? { 'Content-Type': 'application/json' } : {}),
          ...(target.apiKey ? { Authorization: `Bearer ${target.apiKey}` } : {}),
        },
        body: post && typeof spec.body === 'string' ? spec.body : undefined,
        signal: controller.signal,
        credentials: 'omit',
        // 鲸喜密钥只发往鲸喜的接口：不跟随任何重定向
        ...(target.baseUrl === builtinBaseUrl ? { redirect: 'error' as const } : {}),
      })
    } catch (error) {
      release()
      return { error: error instanceof Error ? error.message : String(error) }
    } finally {
      clearTimeout(timer)
    }
    const send = (channel: string, ...args: unknown[]) => {
      if (!contents.isDestroyed()) {
        contents.send(channel, id, ...args)
      }
    }
    void (async () => {
      let failure: string | undefined
      try {
        const reader = response.body?.getReader()
        while (reader) {
          const { done, value } = await reader.read()
          if (done) {
            break
          }
          send('net:chunk', value)
        }
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error)
      } finally {
        release()
        send('net:end', failure)
      }
    })()
    const retryAfter = Number(response.headers.get('retry-after'))
    return {
      status: response.status,
      statusText: response.statusText,
      contentType: response.headers.get('content-type') ?? '',
      ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfter } : {}),
    }
  })

  handle(
    'web:search',
    (id: unknown, query: unknown, override?: Partial<SearchConfig> & { apiKey?: string }) =>
      toWebResult(id, (signal) => {
        // 设置页「测试」时用尚未保存的配置；没有重新输入 Key 时沿用已保存的（仅当目标仍是它所属的主机）。
        const target = resolveSearch(config.getConfig().search, override, targetDeps)
        return searchWeb(typeof query === 'string' ? query : '', {
          ...target,
          // 带密钥的搜索接口不跟随重定向：密钥只发往它所属的地址（自建的 SearXNG 不带密钥，照常跟随）
          fetch: (url, init) =>
            net.fetch(url, {
              ...init,
              credentials: 'omit',
              ...(target.backend === 'searxng' ? {} : { redirect: 'error' as const }),
            }),
          signal,
        })
      })
  )

  /**
   * 合成一句话的音频。参考录音与鲸喜密钥都在主进程：界面只给出声音 ID、文字与语速，
   * 密钥经 secretFor 取出，只会发往鲸喜的接口地址。可用 net:abort 中止。
   */
  handle('voice:synthesize', async (id: unknown, request: unknown): Promise<VoiceResult> => {
    const controller = new AbortController()
    const key = typeof id === 'string' ? id : ''
    if (key) {
      activeRequests.set(key, controller)
    }
    try {
      return await synthesizeSpeech(
        request,
        {
          store: voices,
          cache: speechCache,
          url: voiceUrl,
          getKey: () => config.secretFor(BUILTIN_SECRET, voiceUrl),
          fetch: (url, init) => net.fetch(url, { ...init, credentials: 'omit', redirect: 'error' }),
        },
        controller.signal
      )
    } finally {
      if (activeRequests.get(key) === controller) {
        activeRequests.delete(key)
      }
    }
  })

  /**
   * 阅读网页：使用鲸喜搜索时先交给搜索服务（海外服务器，能打开更多网站）；
   * 服务读不到（网站拒绝、超时、服务不可用）再在本机读取。指向内网的地址两边都会拒绝。
   */
  handle('web:read', (id: unknown, url: unknown) =>
    toWebResult(id, async (signal): Promise<PageResult> => {
      const target = typeof url === 'string' ? url.trim() : ''
      const readLocally = () =>
        readPage(target, {
          fetch: (page, init) => getReaderSession().fetch(page, init),
          check: (page) => checkPageUrl(page, readerLookup),
          signal,
        })
      const apiKey = config.secretFor(BUILTIN_SECRET, builtinOrigin)
      if (config.getConfig().search.backend !== 'jingxi' || !apiKey) {
        return readLocally()
      }
      try {
        return await readPageViaService(target, {
          origin: builtinOrigin,
          apiKey,
          fetch: (page, init) =>
            net.fetch(page, { ...init, credentials: 'omit', redirect: 'error' }),
          signal,
        })
      } catch (error) {
        if (
          signal.aborted ||
          (error instanceof WebError &&
            ['invalid_url', 'blocked', 'unsupported', 'empty'].includes(error.code))
        ) {
          throw error
        }
        return readLocally()
      }
    })
  )
}

// ---------- 启动 ----------

const serveRenderer = () => {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url)
    const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html'
    const file = path.resolve(rendererDir, relative)
    if (url.host !== 'chat' || !file.startsWith(rendererDir + path.sep)) {
      return new Response(null, { status: 404 })
    }
    try {
      const response = await net.fetch(pathToFileURL(file).toString())
      const headers = new Headers(response.headers)
      headers.set('X-Content-Type-Options', 'nosniff')
      return new Response(response.body, { status: response.status, headers })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
}

/** 只放行复制用的剪贴板写入，其余权限（摄像头、麦克风、定位、通知等）一律拒绝。 */
const restrictPermissions = () => {
  const allowed = new Set(['clipboard-sanitized-write'])
  session.defaultSession.setPermissionCheckHandler(
    (contents, permission, origin) =>
      contents === mainWindow?.webContents && allowed.has(permission) && isTrustedUrl(`${origin}/`)
  )
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => {
    callback(contents === mainWindow?.webContents && allowed.has(permission))
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  // 应用只开一个：再次启动（包括 Windows 与 Linux 上点开 jingxi:// 链接）时回到已有的窗口。
  app.on('second-instance', (_event, argv) => {
    focusWindow()
    receiveKeyLink(findKeyLink(argv))
  })
  // macOS 通过 open-url 送来链接，可能早于应用就绪：先记下，窗口加载完再处理。
  app.on('open-url', (event, url) => {
    event.preventDefault()
    receiveKeyLink(parseKeyLink(url))
  })
  // 开发时不注册：否则本机所有 jingxi:// 链接都会指向 node_modules 里的 Electron。
  if (app.isPackaged) {
    app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME)
  }
  // Windows 与 Linux 上冷启动时，链接在自己的命令行参数里。
  pendingKeyLink = findKeyLink(process.argv)

  void app.whenReady().then(() => {
    if (!devUrl) {
      serveRenderer()
    }
    restrictPermissions()
    registerIpc()
    app.setAboutPanelOptions({
      applicationName: PRODUCT_NAME,
      applicationVersion: app.getVersion(),
      copyright: 'MIT License · jingxiriji.com',
    })
    buildMenu()
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow()
      }
    })
  })

  app.on('web-contents-created', (_event, contents) => {
    // 不使用 <webview>，一律禁止挂载。
    contents.on('will-attach-webview', (event) => event.preventDefault())
  })

  app.on('before-quit', () => {
    quitting = true
  })

  app.on('window-all-closed', () => {
    if (!isMac) {
      app.quit()
    }
  })
}
