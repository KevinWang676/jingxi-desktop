/**
 * 一次朗读的队列：把小段文字按顺序合成、按顺序播放。只管调度与状态，不碰 Web Audio 和网络——
 * 合成与播放都从外面传进来（见 player.ts），所以可以用假的合成器测试。
 *
 * - 合成：一段一段来，同一时间只有一段在路上——前一段回来了才请求下一段。声音服务所有人一共只能同时
 *   合成两句，鲸喜的入口让每把密钥同时只合成一句，一个人同时发两段只会让第二段排队或被拒。
 *   已经备好却还没播的文字不超过 lookahead 个字；暂停时不再往前合成，用户停下时不至于白白合成一长串。
 * - 播放：前一段交给播放端之后，下一段一备好就接在后面，段与段之间没有空隙。
 * - 状态：preparing（还没有声音可播）→ playing ⇄ paused → done；出错为 error，被停止为 stopped。
 */

export type SpeechState = 'preparing' | 'playing' | 'paused' | 'done' | 'error' | 'stopped'

/** 播放端。真实的实现在 output.ts；测试里换成假的 */
export type SpeechSink<Audio> = {
  decode(bytes: Uint8Array): Promise<Audio>
  /** 接在已经排好的音频后面播放；返回的 Promise 在这一段播完（或被 stop）时完成 */
  enqueue(audio: Audio): Promise<void>
  pause(): void
  resume(): void
  stop(): void
}

export type Synthesize = (text: string, signal: AbortSignal) => Promise<Uint8Array>

type Item<Audio> = {
  text: string
  /** waiting 还没开始合成；loading 合成或解码中；ready 备好了；queued 已交给播放端；played 播完了 */
  status: 'waiting' | 'loading' | 'ready' | 'queued' | 'played'
  audio?: Audio
}

export type SpeechQueueOptions<Audio> = {
  synthesize: Synthesize
  sink: SpeechSink<Audio>
  onState?: (state: SpeechState) => void
  /** 某一段合成失败（重试之后仍然失败）时调用一次；它之前的段照常播完，之后的不再合成 */
  onError?: (error: unknown) => void
  /** 第一段声音交给播放端时调用（用来统计从开始到出声的时间） */
  onFirstAudio?: () => void
  /** 合成回来的音频解码失败时调用：缓存里的这份坏了，删掉它，下次重新合成 */
  discard?: (text: string) => void
  lookahead?: number
}

export class SpeechQueue<Audio = unknown> {
  private readonly options: SpeechQueueOptions<Audio>
  private readonly items: Item<Audio>[] = []
  private readonly abort = new AbortController()
  /** 下一段要交给播放端的位置 */
  private cursor = 0
  /** 出错的那一段的位置；它和它之后的都不再处理 */
  private failedAt: number | undefined
  private ended = false
  private paused = false
  private spoke = false
  private current: SpeechState = 'preparing'

  constructor(options: SpeechQueueOptions<Audio>) {
    this.options = options
  }

  get state(): SpeechState {
    return this.current
  }

  /** 还没开始合成的段数：自动朗读据此判断此刻是不是空着（见 prepare.ts 的 eager） */
  get waiting(): number {
    return this.items.filter((item) => item.status === 'waiting').length
  }

  /** 正在合成的段数 */
  get loading(): number {
    return this.items.filter((item) => item.status === 'loading').length
  }

  private get finished() {
    return this.current === 'done' || this.current === 'error' || this.current === 'stopped'
  }

  /** 追加要读的小段；回答还在流式输出时可以多次调用 */
  append(chunks: string[]): void {
    if (this.finished || this.ended) {
      return
    }
    for (const text of chunks) {
      if (text.trim()) {
        this.items.push({ text, status: 'waiting' })
      }
    }
    this.pump()
  }

  /** 不会再有新的小段：已有的全部播完后进入 done */
  end(): void {
    if (!this.finished) {
      this.ended = true
      this.pump()
    }
  }

  pause(): void {
    if (!this.finished && !this.paused) {
      this.paused = true
      this.options.sink.pause()
      this.update()
    }
  }

  resume(): void {
    if (!this.finished && this.paused) {
      this.paused = false
      this.options.sink.resume()
      // 暂停时停下的合成接着做
      this.pump()
    }
  }

  /** 停止：中止还在路上的合成，停掉正在播的声音 */
  stop(): void {
    if (!this.finished) {
      this.settle('stopped')
    }
  }

  private settle(state: Extract<SpeechState, 'done' | 'error' | 'stopped'>) {
    this.abort.abort()
    this.options.sink.stop()
    this.set(state)
  }

  private set(state: SpeechState) {
    if (state !== this.current) {
      this.current = state
      this.options.onState?.(state)
    }
  }

  /** 最后一段可以处理的位置之后（出错时到出错的那一段为止） */
  private get limit() {
    return this.failedAt ?? this.items.length
  }

  private pump() {
    if (this.finished) {
      return
    }
    const { lookahead = 240 } = this.options
    // 1. 按顺序开始合成：同一时间只有一段在路上，备而未播的文字不超过 lookahead；暂停时不往前合成
    const items = this.items.slice(0, this.limit)
    const next = items.findIndex((item) => item.status === 'waiting')
    const buffered = items
      .filter((item) => item.status === 'ready' || item.status === 'queued')
      .reduce((sum, item) => sum + item.text.length, 0)
    if (
      !this.paused &&
      next !== -1 &&
      !items.some((item) => item.status === 'loading') &&
      (buffered === 0 || buffered + items[next].text.length <= lookahead)
    ) {
      void this.load(items[next], next)
    }
    // 2. 按顺序交给播放端：前面的都交出去了，这一段也备好了，就接在后面
    while (this.cursor < this.limit && this.items[this.cursor].status === 'ready') {
      const item = this.items[this.cursor]
      this.cursor += 1
      item.status = 'queued'
      if (!this.spoke) {
        this.spoke = true
        this.options.onFirstAudio?.()
      }
      const audio = item.audio as Audio
      item.audio = undefined
      void this.options.sink.enqueue(audio).then(() => {
        item.status = 'played'
        this.pump()
      })
    }
    this.update()
  }

  private async load(item: Item<Audio>, index: number) {
    item.status = 'loading'
    try {
      const bytes = await this.options.synthesize(item.text, this.abort.signal)
      if (this.finished) {
        return
      }
      const audio = await this.options.sink.decode(bytes).catch((error: unknown) => {
        if (!this.finished) {
          this.options.discard?.(item.text)
        }
        throw error
      })
      if (this.finished) {
        return
      }
      item.audio = audio
      item.status = 'ready'
    } catch (error) {
      if (this.finished || this.abort.signal.aborted) {
        return
      }
      // 这一段读不出来：它之前的照常播完，之后的不再合成（多半也会失败，不白白占用声音服务）
      if (this.failedAt === undefined) {
        this.failedAt = index
        this.options.onError?.(error)
      }
    }
    this.pump()
  }

  private update() {
    if (this.finished) {
      return
    }
    const playing = this.items.some((item) => item.status === 'queued')
    if (!playing && this.failedAt !== undefined && this.cursor >= this.failedAt) {
      this.settle('error')
    } else if (!playing && this.ended && this.cursor >= this.items.length) {
      this.settle('done')
    } else {
      this.set(this.paused ? 'paused' : playing ? 'playing' : 'preparing')
    }
  }
}
