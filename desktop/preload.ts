import { contextBridge, ipcRenderer } from 'electron'
import type { AppConfig, Appearance, DesktopBridge, DesktopCommand } from './bridge.js'

const invoke =
  (channel: string) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke(channel, ...args)

const boot = ipcRenderer.sendSync('app:boot') as {
  dataPath: string
  memoryIdleMs?: number
  devDiary?: DesktopBridge['devDiary']
  fullscreen: boolean
  config: AppConfig
  secrets: string[]
}

/** 进行中的模型请求：主进程按请求 ID 推送响应体分块与结束事件 */
const streams = new Map<
  string,
  { onChunk: (chunk: Uint8Array) => void; onEnd: (error?: string) => void }
>()
ipcRenderer.on('net:chunk', (_event, id: string, chunk: Uint8Array) => {
  streams.get(id)?.onChunk(chunk)
})
ipcRenderer.on('net:end', (_event, id: string, error?: string) => {
  const stream = streams.get(id)
  streams.delete(id)
  stream?.onEnd(error)
})

let fullscreen = boot.fullscreen
let fullscreenListener: ((value: boolean) => void) | undefined
ipcRenderer.on('window:fullscreen', (_event, value: boolean) => {
  fullscreen = value
  fullscreenListener?.(value)
})

let beforeClose: (() => Promise<void>) | undefined
ipcRenderer.on('app:before-close', () => {
  void (async () => {
    try {
      await beforeClose?.()
    } finally {
      ipcRenderer.send('app:close-ready')
    }
  })()
})

const bridge: DesktopBridge = {
  platform: process.platform,
  dataPath: boot.dataPath,
  memoryIdleMs: boot.memoryIdleMs,
  devDiary: boot.devDiary,
  initialConfig: boot.config,
  setConfig: invoke('config:set') as DesktopBridge['setConfig'],
  initialSecrets: boot.secrets,
  setSecret: invoke('secret:set') as DesktopBridge['setSecret'],
  secretNames: invoke('secret:names') as DesktopBridge['secretNames'],
  key: {
    fromClipboard: invoke('key:clipboard') as DesktopBridge['key']['fromClipboard'],
    paste: invoke('key:paste') as DesktopBridge['key']['paste'],
    onLink: (listener) => {
      ipcRenderer.removeAllListeners('app:key-link')
      ipcRenderer.on('app:key-link', (_event, key: string) => listener(key))
      // 告诉主进程界面已经准备好：启动时就带着的链接此刻才会送达
      ipcRenderer.send('key:link-ready')
    },
  },
  net: {
    request: async (id, spec, onChunk, onEnd) => {
      streams.set(id, { onChunk, onEnd })
      try {
        const head = (await ipcRenderer.invoke('net:request', id, spec)) as Awaited<
          ReturnType<DesktopBridge['net']['request']>
        >
        if (head.error !== undefined) {
          streams.delete(id)
        }
        return head
      } catch (error) {
        streams.delete(id)
        throw error
      }
    },
    abort: (id) => ipcRenderer.send('net:abort', id),
  },
  web: {
    search: invoke('web:search'),
    read: invoke('web:read'),
  } as DesktopBridge['web'],
  memory: {
    load: invoke('memory:load'),
    save: invoke('memory:save'),
    setAside: invoke('memory:set-aside'),
  } as DesktopBridge['memory'],
  daily: {
    load: invoke('daily:load'),
    acquire: invoke('daily:acquire'),
    release: invoke('daily:release'),
  } as DesktopBridge['daily'],
  diary: {
    list: invoke('diary:list'),
    load: invoke('diary:load'),
    save: invoke('diary:save'),
    delete: invoke('diary:delete'),
    deleteAll: invoke('diary:delete-all'),
  } as DesktopBridge['diary'],
  store: {
    list: invoke('store:list'),
    load: invoke('store:load'),
    save: invoke('store:save'),
    rename: invoke('store:rename'),
    delete: invoke('store:delete'),
    putFiles: invoke('store:put-files'),
    getFile: invoke('store:get-file'),
    removeFiles: invoke('store:remove-files'),
    clear: invoke('store:clear'),
  } as DesktopBridge['store'],
  characters: {
    list: invoke('characters:list'),
    load: invoke('characters:load'),
    save: invoke('characters:save'),
    delete: invoke('characters:delete'),
  } as DesktopBridge['characters'],
  staging: {
    reset: invoke('staging:reset'),
    addSessions: invoke('staging:add-sessions'),
    putFiles: invoke('staging:put-files'),
    patchFileTypes: invoke('staging:patch-file-types'),
    commit: invoke('staging:commit'),
  } as DesktopBridge['staging'],
  backgrounds: {
    list: invoke('backgrounds:list'),
    save: invoke('backgrounds:save'),
    load: invoke('backgrounds:load'),
    delete: invoke('backgrounds:delete'),
  } as DesktopBridge['backgrounds'],
  voice: {
    list: invoke('voice:list'),
    save: invoke('voice:save'),
    loadClip: invoke('voice:clip'),
    delete: invoke('voice:delete'),
    synthesize: invoke('voice:synthesize'),
    evict: invoke('voice:evict'),
    cacheSize: invoke('voice:cache-size'),
    clearCache: invoke('voice:clear-cache'),
    // 与模型请求共用中止通道：主进程按请求 ID 登记
    abort: (id: string) => ipcRenderer.send('net:abort', id),
  } as DesktopBridge['voice'],
  setAppearance: (appearance: Appearance) => ipcRenderer.send('app:appearance', appearance),
  revealData: invoke('app:reveal-data') as DesktopBridge['revealData'],
  onCommand: (listener) => {
    ipcRenderer.on('app:command', (_event, command: DesktopCommand) => listener(command))
  },
  onFullscreen: (listener) => {
    fullscreenListener = listener
    listener(fullscreen)
  },
  onBeforeClose: (listener) => {
    beforeClose = listener
  },
}

contextBridge.exposeInMainWorld('desktop', bridge)
