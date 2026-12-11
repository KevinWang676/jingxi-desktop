import type { AppConfig, ProviderConfig, SearchBackend, SearchConfig } from './config.js'
import type { FileRecord, MergeResult, SessionMeta } from './store.js'
import type { VoiceFailure, VoiceMeta, VoiceRequest, VoiceResult } from './voice.js'
import type { PageResult, SearchResult, WebErrorCode } from './web.js'

export type { FileRecord, MergeResult, SessionMeta }
export type { VoiceFailure, VoiceMeta, VoiceRequest, VoiceResult }
export type { AppConfig, ProviderConfig, SearchBackend, SearchConfig, PageResult, SearchResult }

/**
 * 请求的目标：已保存的模型服务 ID（鲸喜为 jingxi）；设置页里尚未保存的草稿
 * （keyOf 表示沿用该服务已保存的 Key，仅当草稿地址与保存时的地址是同一主机）；或待验证的鲸喜密钥。
 */
export type NetTarget =
  | string
  | { baseUrl: string; apiKey?: string; keyOf?: string }
  | { builtinKey: string }

export type NetRequest = {
  provider: NetTarget
  /** key：鲸喜密钥的状态与当日用量（GET /v1/key），只有鲸喜的接口提供 */
  path: 'chat/completions' | 'models' | 'key'
  /** chat/completions 的 JSON 请求体 */
  body?: string
}

/** 响应头；请求没有到达服务端时只有 error */
export type NetHead =
  | {
      status: number
      statusText: string
      contentType: string
      /** 429 / 503 时服务端建议的等待秒数 */
      retryAfter?: number
      error?: undefined
    }
  | { error: string }

export type WebResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: WebErrorCode | 'aborted'; message: string; status?: number }

export type DesktopCommand = 'new-chat' | 'settings' | 'profile' | 'quick-switcher'

export type Appearance = {
  theme: 'light' | 'dark'
  preference: 'light' | 'dark' | 'system'
  locale: 'zh-CN' | 'en-US'
}

/** 预加载脚本暴露给界面的全部能力（window.desktop）；界面进程没有 Node 与文件系统权限。 */
export type DesktopBridge = {
  platform: NodeJS.Platform
  /** 对话数据所在目录，仅用于展示 */
  dataPath: string
  /** 仅开发与测试：对话停下来多久后提炼记忆（毫秒），缺省为正式的 3 分钟 */
  memoryIdleMs?: number
  /**
   * 仅开发与测试：日记与关怀提醒的几个时间。firstIdleMs 是第一次聊天停下来多久后写「遇见你的第一天」（正式为 10 分钟）；
   * breakAfterMs 是连续聊多久后提醒休息（正式为 2 小时）；tools 为 true 时界面上挂出调试用的 window.__jingxiDiary。
   */
  devDiary?: { firstIdleMs?: number; breakAfterMs?: number; tools?: boolean }
  /** 自定义模型服务与联网搜索的配置；保存后返回校验过的结果 */
  initialConfig: AppConfig
  setConfig(config: AppConfig): Promise<AppConfig>
  /** 启动时已保存密钥的名称（jingxi、provider:<id>、search）；密钥本身只在主进程使用 */
  initialSecrets: string[]
  setSecret(name: string, value: string | null): Promise<void>
  /** 此刻已保存密钥的名称：服务换了主机后，它原来的密钥会被清除，保存配置后用它刷新 */
  secretNames(): Promise<string[]>
  /** 鲸喜密钥的获取方式 */
  key: {
    /** 剪贴板里恰好是一把鲸喜密钥（jx- 开头）时返回它，否则为 null；其他内容不会读给界面 */
    fromClipboard(): Promise<string | null>
    /** 「粘贴」按钮：剪贴板里是一段像密钥的文字时返回它，否则为 null */
    paste(): Promise<string | null>
    /** 收到 jingxi://key/<密钥> 链接时调用；界面显示掩码并征得同意后才保存 */
    onLink(listener: (key: string) => void): void
  }
  /** 经主进程访问模型服务：响应体分块回调，结束时回调 onEnd（出错时带错误信息） */
  net: {
    request(
      id: string,
      spec: NetRequest,
      onChunk: (chunk: Uint8Array) => void,
      onEnd: (error?: string) => void
    ): Promise<NetHead>
    /** 中止模型请求、搜索或网页阅读 */
    abort(id: string): void
  }
  /** 在本机完成的联网搜索与网页阅读 */
  web: {
    search(
      id: string,
      query: string,
      override?: Partial<SearchConfig> & { apiKey?: string }
    ): Promise<WebResult<SearchResult[]>>
    read(id: string, url: string): Promise<WebResult<PageResult>>
  }
  /** 长期记忆文档（JSON 文本），保存在数据目录的 memory.json */
  memory: {
    load(): Promise<string | undefined>
    save(json: string): Promise<void>
    /** memory.json 读不出来时把它改名挪到一边（memory.corrupt-<stamp>.json），之后的保存不会覆盖它 */
    setAside(stamp: string): Promise<void>
  }
  /** 每日任务（整理记忆、写日记）的完成记录与执行权，见 desktop/daily.ts */
  daily: {
    load(): Promise<Record<string, string>>
    acquire(taskId: string, day: string): Promise<'run' | 'done' | 'busy'>
    release(taskId: string, day: string, done: boolean): Promise<void>
  }
  /**
   * 日记：每个角色一个目录、每天一个 JSON 文件，保存在数据目录的 diary/。
   * list 不带参数时列出所有角色的；带 month（YYYY-MM）时只列那一个月的。
   */
  diary: {
    list(characterId?: string, month?: string): Promise<string[]>
    load(characterId: string, date: string): Promise<string | undefined>
    save(characterId: string, date: string, json: string): Promise<void>
    delete(characterId: string, date: string): Promise<void>
    /** 删除一个角色的全部日记 */
    deleteAll(characterId: string): Promise<void>
  }
  store: {
    list(): Promise<SessionMeta[]>
    load(id: string): Promise<string | undefined>
    save(meta: SessionMeta, json: string, files: FileRecord[]): Promise<void>
    rename(id: string, title: string): Promise<void>
    delete(id: string): Promise<void>
    putFiles(files: FileRecord[]): Promise<void>
    getFile(id: string): Promise<Uint8Array | undefined>
    /** 删除不属于任何对话的文件（如换下来的头像） */
    removeFiles(ids: string[]): Promise<void>
    /** 清空全部对话与附件；keepFileIds 是要留下的文件（角色头像） */
    clear(keepFileIds?: string[]): Promise<void>
  }
  /** 角色档案（JSON 文本），每个角色一个文件，保存在数据目录的 characters/ */
  characters: {
    list(): Promise<string[]>
    load(id: string): Promise<string | undefined>
    save(id: string, json: string): Promise<void>
    delete(id: string): Promise<void>
  }
  /** 历史导入的暂存区：全部校验通过后一次合并进正式数据 */
  staging: {
    reset(): Promise<void>
    addSessions(items: { meta: SessionMeta; json: string }[]): Promise<void>
    putFiles(files: FileRecord[]): Promise<void>
    patchFileTypes(types: Record<string, string>, sessionIds: string[]): Promise<void>
    commit(): Promise<MergeResult>
  }
  backgrounds: {
    list(): Promise<string[]>
    save(id: string, bytes: Uint8Array): Promise<void>
    load(id: string): Promise<Uint8Array | undefined>
    delete(id: string): Promise<void>
  }
  /**
   * 声音：声音库（参考录音保存在数据目录的 voices/）与朗读用的合成。
   * 合成由主进程凭鲸喜密钥请求，结果缓存在本机；界面拿到的是一句话的 mp3。
   */
  voice: {
    list(): Promise<VoiceMeta[]>
    /** 新增或修改一个声音；带 clip（处理好的 WAV）时写入参考录音，不带时只改名称、文字与语速 */
    save(
      meta: Pick<VoiceMeta, 'id' | 'name' | 'transcript' | 'speed'>,
      clip?: Uint8Array
    ): Promise<VoiceMeta>
    loadClip(id: string): Promise<Uint8Array | undefined>
    /** 删除一个声音，连同它读过的句子的缓存 */
    delete(id: string): Promise<void>
    /** id 由界面生成，用来中止这次合成 */
    synthesize(id: string, request: VoiceRequest): Promise<VoiceResult>
    abort(id: string): void
    /** 这句话的音频放不出来：删掉它的缓存，下次重新合成 */
    evict(request: VoiceRequest): Promise<void>
    /** 朗读缓存占用的字节数 */
    cacheSize(): Promise<number>
    clearCache(): Promise<void>
  }
  /** 同步原生界面（窗口按钮、菜单、右键菜单）的深浅色与语言 */
  setAppearance(appearance: Appearance): void
  /** 在文件管理器中打开数据目录 */
  revealData(): Promise<void>
  onCommand(listener: (command: DesktopCommand) => void): void
  onFullscreen(listener: (fullscreen: boolean) => void): void
  /** 关闭窗口前，主进程等待该回调完成（保存未落盘的内容）后再销毁窗口 */
  onBeforeClose(listener: () => Promise<void>): void
}
