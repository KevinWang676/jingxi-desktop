import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readWavInfo } from '../desktop/voice.ts'
import {
  checkClipFile,
  CLIP_LIMITS,
  ClipError,
  encodeWav,
  mixToMono,
  normalizePeak,
  pickWindow,
  processClip,
  resample,
  trimSilence,
} from '../src/services/voice/clip.ts'

const RATE = 48000

/** 一段正弦波（代替说话声） */
const tone = (seconds: number, frequency = 220, amplitude = 0.5, rate = RATE) =>
  Float32Array.from(
    { length: Math.round(seconds * rate) },
    (_, index) => amplitude * Math.sin((2 * Math.PI * frequency * index) / rate)
  )

const silence = (seconds: number, rate = RATE) => new Float32Array(Math.round(seconds * rate))

const concat = (...parts: Float32Array[]) => {
  const result = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}

const rms = (samples: Float32Array) =>
  Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / (samples.length || 1))

const seconds = (samples: Float32Array, rate = RATE) => samples.length / rate

const reason = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    return error instanceof ClipError ? error.reason : String(error)
  }
  return null
}

test('mixToMono averages the channels', () => {
  const left = Float32Array.from([1, 0.5, -1, 0])
  const right = Float32Array.from([0, 0.5, 1, 0.5])
  assert.deepEqual([...mixToMono([left, right])], [0.5, 0.5, 0, 0.25])
  assert.equal(mixToMono([left]), left)
  assert.equal(mixToMono([]).length, 0)
  // 长度不一时取短的
  assert.equal(mixToMono([left, right.subarray(0, 2)]).length, 2)
})

test('trimSilence removes leading and trailing silence but keeps a little padding', () => {
  const clip = concat(silence(1.5), tone(2), silence(0.8))
  const trimmed = trimSilence(clip, RATE)
  // 2 秒的声音，首尾各留约 0.12 秒
  assert.ok(Math.abs(seconds(trimmed) - 2.24) < 0.03, String(seconds(trimmed)))
  // 开头的留白是静音，随后就是声音
  assert.ok(rms(trimmed.subarray(0, RATE * 0.1)) < 1e-4)
  assert.ok(rms(trimmed.subarray(RATE * 0.2, RATE * 0.4)) > 0.3)
  // 首尾没有静音的不动
  assert.equal(trimSilence(tone(1), RATE).length, tone(1).length)
})

test('trimSilence treats faint noise as silence and keeps pauses inside speech', () => {
  const noise = (length: number) =>
    Float32Array.from({ length }, (_, index) => 0.0008 * Math.sin(index * 12.9898))
  const clip = concat(noise(RATE), tone(1), silence(0.5), tone(1), noise(RATE))
  const trimmed = trimSilence(clip, RATE)
  // 中间半秒的停顿保留：1 + 0.5 + 1 秒，加首尾留白
  assert.ok(Math.abs(seconds(trimmed) - 2.74) < 0.03, String(seconds(trimmed)))
  // 整段都没有声音：返回空
  assert.equal(trimSilence(silence(2), RATE).length, 0)
  assert.equal(trimSilence(noise(RATE), RATE).length, 0)
  assert.equal(trimSilence(new Float32Array(0), RATE).length, 0)
})

test('pickWindow keeps the stretch with the most speech energy', () => {
  // 20 秒：前 4 秒很轻，中间 15 秒响，最后 1 秒很轻
  const clip = concat(tone(4, 220, 0.02), tone(15, 220, 0.5), tone(1, 220, 0.02))
  const picked = pickWindow(clip, RATE, 15)
  assert.equal(picked.length, 15 * RATE)
  assert.ok(Math.abs(picked.byteOffset / 4 / RATE - 4) < 0.06, String(picked.byteOffset / 4 / RATE))
  assert.ok(rms(picked) > 0.34)
  // 不比窗口长的原样返回
  const short = tone(3)
  assert.equal(pickWindow(short, RATE, 15), short)
  // 响的部分在开头
  const early = concat(tone(15, 220, 0.5), tone(5, 220, 0.02))
  assert.equal(pickWindow(early, RATE, 15).byteOffset, early.byteOffset)
  // 响的部分在结尾：窗口不越界
  const late = concat(tone(6, 220, 0.02), tone(15, 220, 0.5))
  const tail = pickWindow(late, RATE, 15)
  assert.equal(tail.length, 15 * RATE)
  assert.ok(Math.abs(tail.byteOffset / 4 / RATE - 6) < 0.06)
  // 处处一样响时留靠前的
  const even = tone(20)
  assert.equal(pickWindow(even, RATE, 15).byteOffset, even.byteOffset)
})

test('resample keeps pitch and level, and removes what the new rate cannot carry', () => {
  const source = tone(1, 440, 0.5)
  const down = resample(source, RATE, 16000)
  assert.equal(down.length, 16000)
  // 中段的音量不变（两端受窗口影响，不计）
  const middle = down.subarray(2000, 14000)
  assert.ok(Math.abs(rms(middle) - 0.5 / Math.SQRT2) < 0.005, String(rms(middle)))
  // 音高不变：一秒 440 个周期，过零 880 次
  let crossings = 0
  for (let index = 1; index < down.length; index++) {
    if (down[index - 1] < 0 !== down[index] < 0) {
      crossings += 1
    }
  }
  assert.ok(Math.abs(crossings - 880) <= 2, String(crossings))
  // 10 kHz 的声音在 16 kHz 下表示不了：被滤掉，而不是折回来变成杂音
  const high = resample(tone(1, 10000, 0.5), RATE, 16000)
  assert.ok(rms(high.subarray(2000, 14000)) < 0.01, String(rms(high.subarray(2000, 14000))))
  // 3 kHz（人声的重要频段）保留
  const voice = resample(tone(1, 3000, 0.5), RATE, 16000)
  assert.ok(Math.abs(rms(voice.subarray(2000, 14000)) - 0.5 / Math.SQRT2) < 0.01)
})

test('resample handles other rates, equal rates and empty input', () => {
  assert.equal(resample(tone(1, 440, 0.5, 44100), 44100, 16000).length, 16000)
  // 升采样
  const up = resample(tone(0.5, 440, 0.5, 8000), 8000, 16000)
  assert.equal(up.length, 8000)
  assert.ok(Math.abs(rms(up.subarray(1000, 7000)) - 0.5 / Math.SQRT2) < 0.01)
  const same = tone(0.1)
  const copy = resample(same, RATE, RATE)
  assert.deepEqual(copy, same)
  assert.notEqual(copy, same)
  assert.equal(resample(new Float32Array(0), RATE, 16000).length, 0)
  // 直流分量不变
  const flat = resample(new Float32Array(4800).fill(0.25), RATE, 16000)
  assert.ok(Math.abs(flat[800] - 0.25) < 1e-4)
})

test('normalizePeak lifts quiet recordings and leaves loud ones alone', () => {
  const quiet = normalizePeak(tone(0.1, 220, 0.2))
  assert.ok(Math.abs(Math.max(...quiet) - 0.89) < 0.01)
  const loud = tone(0.1, 220, 0.8)
  assert.equal(normalizePeak(loud), loud)
  // 最多放大 8 倍
  assert.ok(Math.abs(Math.max(...normalizePeak(tone(0.1, 220, 0.01))) - 0.08) < 0.002)
  const empty = silence(0.1)
  assert.equal(normalizePeak(empty), empty)
})

test('encodeWav writes a 16-bit mono PCM file the main process can read back', () => {
  const samples = Float32Array.from([0, 0.5, -0.5, 1, -1, 2, -2])
  const wav = encodeWav(samples, 16000)
  assert.equal(wav.length, 44 + samples.length * 2)
  assert.equal(new TextDecoder().decode(wav.subarray(0, 4)), 'RIFF')
  assert.equal(new TextDecoder().decode(wav.subarray(8, 16)), 'WAVEfmt ')
  assert.equal(new TextDecoder().decode(wav.subarray(36, 40)), 'data')
  const view = new DataView(wav.buffer)
  assert.equal(view.getUint32(4, true), wav.length - 8)
  assert.equal(view.getUint16(20, true), 1)
  assert.equal(view.getUint16(22, true), 1)
  assert.equal(view.getUint32(24, true), 16000)
  assert.equal(view.getUint32(28, true), 32000)
  assert.equal(view.getUint16(34, true), 16)
  assert.equal(view.getUint32(40, true), samples.length * 2)
  const pcm = Array.from({ length: samples.length }, (_, index) =>
    view.getInt16(44 + index * 2, true)
  )
  // 超出范围的采样被限幅，不会绕回
  assert.deepEqual(pcm, [0, 16384, -16384, 32767, -32768, 32767, -32768])
  assert.deepEqual(readWavInfo(wav), {
    sampleRate: 16000,
    channels: 1,
    bitsPerSample: 16,
    durationMs: 0,
  })
  assert.equal(readWavInfo(encodeWav(new Float32Array(16000), 16000))?.durationMs, 1000)
})

test('processClip turns a stereo recording into a trimmed 16 kHz mono clip', () => {
  const left = concat(silence(1), tone(3, 220, 0.2), silence(1))
  const right = concat(silence(1), tone(3, 220, 0.2), silence(1))
  const { wav, durationMs } = processClip([left, right], RATE)
  const info = readWavInfo(wav)
  assert.equal(info?.sampleRate, CLIP_LIMITS.sampleRate)
  assert.equal(info?.channels, 1)
  assert.equal(info?.bitsPerSample, 16)
  assert.ok(Math.abs(durationMs - 3240) < 40, String(durationMs))
  assert.equal(info?.durationMs, durationMs)
  // 偏轻的录音被放大到接近满幅
  const view = new DataView(wav.buffer)
  let peak = 0
  for (let offset = 44; offset < wav.length; offset += 2) {
    peak = Math.max(peak, Math.abs(view.getInt16(offset, true)))
  }
  assert.ok(peak > 0.85 * 32767 && peak <= 0.9 * 32767, String(peak))
})

test('processClip keeps at most 15 seconds: about 480 KB', () => {
  const clip = concat(tone(8, 220, 0.05), tone(15, 220, 0.5), tone(6, 220, 0.05))
  const { wav, durationMs, kept } = processClip([clip], RATE)
  assert.equal(durationMs, 15000)
  assert.equal(wav.length, 44 + 15 * 16000 * 2)
  assert.ok(wav.length < 500 * 1024)
  // 告诉界面留下的是原录音的哪一段：说话最响的第 8–23 秒
  assert.deepEqual(kept, { fromMs: 8000, toMs: 23000 })
})

test('processClip reports the kept part in the original timing, after leading silence', () => {
  // 开头 2 秒静音被去掉；之后 20 秒里最响的 15 秒从原录音的第 7 秒开始
  const clip = concat(silence(2), tone(5, 220, 0.05), tone(15, 220, 0.5), silence(1))
  const { kept, durationMs } = processClip([clip], RATE)
  assert.equal(durationMs, 15000)
  assert.ok(kept && Math.abs(kept.fromMs - 7000) <= 150, JSON.stringify(kept))
  assert.ok(kept && kept.toMs - kept.fromMs === 15000)
  // 只去掉了首尾静音、没有截短：说的话照样对得上，没有 kept
  assert.equal(processClip([concat(silence(3), tone(14), silence(3))], RATE).kept, undefined)
})

test('processClip rejects recordings that are too short or silent', () => {
  assert.equal(
    reason(() => processClip([silence(5)], RATE)),
    'short'
  )
  assert.equal(
    reason(() => processClip([tone(0.4)], RATE)),
    'short'
  )
  assert.equal(
    reason(() => processClip([concat(silence(3), tone(0.3), silence(3))], RATE)),
    'short'
  )
  assert.equal(
    reason(() => processClip([tone(1.2)], RATE)),
    null
  )
})

test('checkClipFile accepts wav, mp3, m4a and ogg up to 10 MB', () => {
  const file = (name: string, type: string, size = 1000) => ({ name, type, size })
  for (const [name, type] of [
    ['a.wav', 'audio/wav'],
    ['a.WAV', ''],
    ['a.mp3', 'audio/mpeg'],
    ['a.m4a', 'audio/x-m4a'],
    ['a.m4a', 'audio/mp4'],
    ['a.ogg', 'audio/ogg'],
    ['录音', 'audio/mpeg'],
  ]) {
    assert.equal(
      reason(() => checkClipFile(file(name, type))),
      null,
      `${name} ${type}`
    )
  }
  assert.equal(
    reason(() => checkClipFile(file('a.txt', 'text/plain'))),
    'type'
  )
  assert.equal(
    reason(() => checkClipFile(file('a.mp4', 'video/mp4'))),
    'type'
  )
  assert.equal(
    reason(() => checkClipFile(file('a.png', 'image/png'))),
    'type'
  )
  assert.equal(
    reason(() => checkClipFile(file('a.wav', 'audio/wav', 10 * 1024 * 1024))),
    null
  )
  assert.equal(
    reason(() => checkClipFile(file('a.wav', 'audio/wav', 10 * 1024 * 1024 + 1))),
    'size'
  )
  assert.equal(
    reason(() => checkClipFile(file('a.wav', 'audio/wav', 0))),
    'decode'
  )
})
