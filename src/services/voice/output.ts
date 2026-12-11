import type { SpeechSink } from './queue.js'

/**
 * 播放端：用 Web Audio 把一段段 mp3 解码后首尾相接地排在同一条时间线上，段与段之间没有空隙。
 * 暂停是把时间线停住（已经排好的照旧），停止则全部清掉。每次朗读用一个新的 AudioContext，
 * 结束时关闭：不读的时候不占着系统的音频设备。
 */
export const createAudioSink = (): SpeechSink<AudioBuffer> => {
  let context: AudioContext | undefined
  let closed = false
  /** 时间线上下一段开始的时刻 */
  let nextTime = 0
  const playing = new Map<AudioBufferSourceNode, () => void>()

  const getContext = () => (context ??= new AudioContext({ latencyHint: 'playback' }))

  return {
    // decodeAudioData 会接管传入的缓冲区，这里给它一份拷贝
    decode: (bytes) =>
      closed
        ? Promise.reject(new Error('Playback has stopped'))
        : getContext().decodeAudioData(bytes.slice().buffer),
    enqueue: (buffer) =>
      new Promise<void>((resolve) => {
        if (closed) {
          resolve()
          return
        }
        const audio = getContext()
        const source = audio.createBufferSource()
        source.buffer = buffer
        source.connect(audio.destination)
        // 稍稍留一点提前量，第一段不会因为调度来不及而丢掉开头
        const start = Math.max(audio.currentTime + 0.04, nextTime)
        nextTime = start + buffer.duration
        const finish = () => {
          if (playing.delete(source)) {
            source.disconnect()
            resolve()
          }
        }
        playing.set(source, finish)
        source.onended = finish
        source.start(start)
      }),
    // 刚暂停或继续就被停止时，这两个 Promise 会因为上下文已关闭而失败，不必理会
    pause: () => void context?.suspend().catch(() => {}),
    resume: () => void context?.resume().catch(() => {}),
    stop: () => {
      closed = true
      for (const [source, finish] of [...playing]) {
        source.onended = null
        try {
          source.stop()
        } catch {
          // 还没开始播的节点
        }
        finish()
      }
      void context?.close().catch(() => {})
      context = undefined
    },
  }
}
