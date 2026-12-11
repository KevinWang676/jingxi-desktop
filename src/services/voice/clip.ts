/**
 * 参考录音的整理：把用户选的一段录音变成声音服务好用的样子——单声道、去掉首尾的静音、
 * 最长 15 秒（更长时留下说话最多的 15 秒，并告诉界面留下的是哪一段）、16 kHz、16 位 PCM 的 WAV
 * （15 秒约 480 KB）。每一句朗读都要带上这段录音，所以它越小越好。
 *
 * 解码用浏览器的 Web Audio；其余都是对采样数组的纯计算，可以单独测试。
 */

export const CLIP_LIMITS = {
  /** 能选的文件大小上限 */
  maxBytes: 10 * 1024 * 1024,
  /** 能选的录音时长上限（秒） */
  maxSeconds: 30,
  /** 整理后最多留下的时长（秒） */
  keepSeconds: 15,
  /** 去掉静音后至少要有这么长（秒），再短声音服务学不像 */
  minSeconds: 1,
  sampleRate: 16000,
} as const

/** 录音用不了的原因：type 格式不支持；size 文件太大；long 超过 30 秒；decode 读不了；short 太短或几乎没有声音 */
export type ClipProblem = 'type' | 'size' | 'long' | 'decode' | 'short'

export class ClipError extends Error {
  readonly reason: ClipProblem

  constructor(reason: ClipProblem) {
    super(`Voice clip rejected: ${reason}`)
    this.name = 'ClipError'
    this.reason = reason
  }
}

/** 多声道混成单声道：各声道取平均 */
export const mixToMono = (channels: Float32Array[]): Float32Array => {
  if (channels.length === 1) {
    return channels[0]
  }
  const length = Math.min(...channels.map((channel) => channel.length))
  const mono = new Float32Array(channels.length === 0 ? 0 : length)
  for (const channel of channels) {
    for (let index = 0; index < mono.length; index++) {
      mono[index] += channel[index] / channels.length
    }
  }
  return mono
}

/** 每一小段（frame 个采样）的能量：采样平方的平均值 */
const frameEnergies = (samples: Float32Array, frame: number): Float64Array => {
  const energies = new Float64Array(Math.ceil(samples.length / frame))
  for (let index = 0; index < energies.length; index++) {
    const end = Math.min(samples.length, (index + 1) * frame)
    let sum = 0
    for (let position = index * frame; position < end; position++) {
      sum += samples[position] * samples[position]
    }
    energies[index] = sum / (end - index * frame)
  }
  return energies
}

/**
 * 去掉首尾的静音后留下的范围 [start, end)（采样的位置）：以 10 毫秒为一格，比最响的一格低 35 dB
 * （且低于 -50 dBFS）的算静音；首尾各留 120 毫秒，免得把字头字尾切掉。整段都没有声音时 start === end。
 */
export const speechRange = (samples: Float32Array, sampleRate: number): [number, number] => {
  const frame = Math.max(1, Math.round(sampleRate / 100))
  const energies = frameEnergies(samples, frame)
  const peak = energies.reduce((max, energy) => Math.max(max, energy), 0)
  // 能量是振幅的平方：-50 dBFS 对应 1e-5，低 35 dB 对应乘以 10^-3.5
  const threshold = Math.max(1e-5, peak * 10 ** -3.5)
  let first = 0
  while (first < energies.length && energies[first] < threshold) {
    first += 1
  }
  if (first === energies.length) {
    return [0, 0]
  }
  let last = energies.length - 1
  while (energies[last] < threshold) {
    last -= 1
  }
  const pad = Math.round(sampleRate * 0.12)
  return [Math.max(0, first * frame - pad), Math.min(samples.length, (last + 1) * frame + pad)]
}

/** 去掉首尾的静音（见 speechRange）；整段都没有声音时返回空数组 */
export const trimSilence = (samples: Float32Array, sampleRate: number): Float32Array => {
  const [start, end] = speechRange(samples, sampleRate)
  return samples.subarray(start, end)
}

/**
 * 录音比 seconds 长时，说话最多（能量最高）的那一段从哪里开始：以 50 毫秒为一格滑动，
 * 取总能量最大的窗口。不比 seconds 长时为 0。
 */
export const windowStart = (samples: Float32Array, sampleRate: number, seconds: number): number => {
  const size = Math.round(sampleRate * seconds)
  if (samples.length <= size) {
    return 0
  }
  const hop = Math.max(1, Math.round(sampleRate / 20))
  const energies = frameEnergies(samples, hop)
  const span = Math.floor(size / hop)
  let sum = 0
  for (let index = 0; index < span; index++) {
    sum += energies[index]
  }
  let best = sum
  let bestStart = 0
  for (let start = 1; start + span <= energies.length; start++) {
    sum += energies[start + span - 1] - energies[start - 1]
    // 一样多时留靠前的：开头往往是完整的一句
    if (sum > best * (1 + 1e-9)) {
      best = sum
      bestStart = start
    }
  }
  return Math.min(bestStart * hop, samples.length - size)
}

/** 录音比 seconds 长时，留下说话最多的那一段（见 windowStart）；不比 seconds 长时原样返回 */
export const pickWindow = (
  samples: Float32Array,
  sampleRate: number,
  seconds: number
): Float32Array => {
  const size = Math.round(sampleRate * seconds)
  if (samples.length <= size) {
    return samples
  }
  const offset = windowStart(samples, sampleRate, seconds)
  return samples.subarray(offset, offset + size)
}

/**
 * 重采样（加窗 sinc 插值）。降采样时先低通到新采样率的一半，高频不会折回来变成杂音。
 */
export const resample = (samples: Float32Array, from: number, to: number): Float32Array => {
  if (from === to || samples.length === 0) {
    return samples.slice()
  }
  const ratio = to / from
  const output = new Float32Array(Math.round(samples.length * ratio))
  const cutoff = Math.min(1, ratio)
  /** 窗口每侧覆盖 16 个过零点 */
  const width = 16 / cutoff
  for (let index = 0; index < output.length; index++) {
    const center = index / ratio
    const low = Math.max(0, Math.ceil(center - width))
    const high = Math.min(samples.length - 1, Math.floor(center + width))
    let sum = 0
    let weight = 0
    for (let position = low; position <= high; position++) {
      const distance = position - center
      const x = Math.PI * distance * cutoff
      const sinc = x === 0 ? 1 : Math.sin(x) / x
      const kernel = sinc * (0.5 + 0.5 * Math.cos((Math.PI * distance) / width))
      sum += samples[position] * kernel
      weight += kernel
    }
    output[index] = weight === 0 ? 0 : sum / weight
  }
  return output
}

/** 录音偏轻时放大到峰值约 -1 dBFS（最多放大 8 倍，不把底噪放得太响）；已经够响的不动 */
export const normalizePeak = (samples: Float32Array, target = 0.89): Float32Array => {
  let peak = 0
  for (const sample of samples) {
    peak = Math.max(peak, Math.abs(sample))
  }
  if (peak === 0 || peak >= target * 0.7) {
    return samples
  }
  const gain = Math.min(8, target / peak)
  return samples.map((sample) => sample * gain)
}

/** 首尾各做一小段淡入淡出：从长录音中间截出来的片段，两端不会有「咔」的一声 */
const fadeEdges = (samples: Float32Array, sampleRate: number): Float32Array => {
  const length = Math.min(Math.round(sampleRate * 0.01), Math.floor(samples.length / 2))
  const faded = samples.slice()
  for (let index = 0; index < length; index++) {
    const gain = index / length
    faded[index] *= gain
    faded[faded.length - 1 - index] *= gain
  }
  return faded
}

/** 编码成单声道 16 位 PCM 的 WAV 文件 */
export const encodeWav = (samples: Float32Array, sampleRate: number): Uint8Array => {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const tag = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index++) {
      bytes[offset + index] = text.charCodeAt(index)
    }
  }
  tag(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  tag(8, 'WAVE')
  tag(12, 'fmt ')
  view.setUint32(16, 16, true)
  // PCM、单声道
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  tag(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (let index = 0; index < samples.length; index++) {
    const sample = Math.max(-1, Math.min(1, samples[index]))
    view.setInt16(44 + index * 2, Math.round(sample < 0 ? sample * 0x8000 : sample * 0x7fff), true)
  }
  return bytes
}

export type PreparedClip = {
  wav: Uint8Array
  durationMs: number
  /**
   * 去掉首尾静音后仍长于 15 秒、只留下了其中一段时，留下的是原录音的第几毫秒到第几毫秒。
   * 这时整段录音里说的话对不上留下的这段：界面据此提醒用户只写留下的部分（见 VoiceUpload）。
   * 只去掉了首尾的静音时没有这一项：静音里没有话，说的话照样对得上。
   */
  kept?: { fromMs: number; toMs: number }
}

/**
 * 解码之后的全部整理：混成单声道 → 去掉首尾静音 → 留下最好的 15 秒 → 重采样到 16 kHz → 编码。
 * 去掉静音后不足 1 秒时抛出 ClipError('short')。
 */
export const processClip = (channels: Float32Array[], sampleRate: number): PreparedClip => {
  const mono = mixToMono(channels)
  const [start, end] = speechRange(mono, sampleRate)
  if (end - start < sampleRate * CLIP_LIMITS.minSeconds) {
    throw new ClipError('short')
  }
  const trimmed = mono.subarray(start, end)
  const size = Math.round(sampleRate * CLIP_LIMITS.keepSeconds)
  const cut = trimmed.length > size
  const offset = cut ? windowStart(trimmed, sampleRate, CLIP_LIMITS.keepSeconds) : 0
  // 在原采样率上截好再重采样：要算的只有留下来的这一段
  const resampled = resample(
    cut ? fadeEdges(trimmed.subarray(offset, offset + size), sampleRate) : trimmed,
    sampleRate,
    CLIP_LIMITS.sampleRate
  )
  const ms = (position: number) => Math.round((position / sampleRate) * 1000)
  return {
    wav: encodeWav(normalizePeak(resampled), CLIP_LIMITS.sampleRate),
    durationMs: Math.round((resampled.length / CLIP_LIMITS.sampleRate) * 1000),
    ...(cut ? { kept: { fromMs: ms(start + offset), toMs: ms(start + offset + size) } } : {}),
  }
}

const EXTENSIONS = /\.(wav|mp3|m4a|ogg|oga)$/i
const MIME_TYPES =
  /^audio\/(wav|x-wav|wave|vnd\.wave|mpeg|mp3|mp4|x-m4a|m4a|aac|ogg|vorbis|opus)\b/i

/** 文件选择框的 accept */
export const CLIP_ACCEPT =
  '.wav,.mp3,.m4a,.ogg,audio/wav,audio/mpeg,audio/mp4,audio/x-m4a,audio/ogg'

/** 选中的文件能不能当参考录音：只看格式与大小，不读内容 */
export const checkClipFile = (file: { name: string; type: string; size: number }): void => {
  if (!EXTENSIONS.test(file.name) && !MIME_TYPES.test(file.type)) {
    throw new ClipError('type')
  }
  if (file.size > CLIP_LIMITS.maxBytes || file.size === 0) {
    throw new ClipError(file.size === 0 ? 'decode' : 'size')
  }
}

/**
 * 把用户选的录音（wav / mp3 / m4a / ogg，最长 30 秒、最大 10 MB）整理成参考录音。
 * 用不了时抛出 ClipError，reason 说明原因。
 */
export const prepareClip = async (file: File): Promise<PreparedClip> => {
  checkClipFile(file)
  let buffer: AudioBuffer
  try {
    // 离线上下文只用来解码；48 kHz 足够保留人声，之后再由 resample 降到 16 kHz
    const context = new OfflineAudioContext(1, 1, 48000)
    buffer = await context.decodeAudioData(await file.arrayBuffer())
  } catch {
    throw new ClipError('decode')
  }
  if (buffer.duration > CLIP_LIMITS.maxSeconds + 0.5) {
    throw new ClipError('long')
  }
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) =>
    buffer.getChannelData(index)
  )
  return processClip(channels, buffer.sampleRate)
}
