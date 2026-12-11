import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { VoiceMeta, VoiceResult } from '../desktop/voice.ts'
import { ApiError } from '../src/services/api/client.ts'
import { classifyApiError } from '../src/services/api/errors.ts'
import { createCharacter } from '../src/services/characters/types.ts'
import { SpeechQueue, type SpeechSink, type SpeechState } from '../src/services/voice/queue.ts'
import {
  clampSpeed,
  defaultVoiceOf,
  previewLineOf,
  resolveVoice,
} from '../src/services/voice/resolve.ts'
import {
  createBackoff,
  isBusy,
  jitter,
  readVoiceResult,
  retryDelay,
  synthesize,
  voiceProblemOf,
  withRetry,
} from '../src/services/voice/synth.ts'

/** 让已经就绪的 Promise 回调都跑完 */
const settle = async () => {
  for (let round = 0; round < 20; round++) {
    await Promise.resolve()
  }
}

/**
 * 假的合成器与播放端：合成由测试决定何时完成（或失败），播放由测试决定何时播完。
 * 「音频」就是那段文字本身，方便断言顺序。
 */
const harness = (options: { lookahead?: number; undecodable?: string[] } = {}) => {
  const requests = new Map<string, { resolve: () => void; reject: (error: unknown) => void }>()
  const started: string[] = []
  const aborted: string[] = []
  const enqueued: string[] = []
  const finishers: (() => void)[] = []
  const states: SpeechState[] = []
  const errors: unknown[] = []
  const log: string[] = []
  const discarded: string[] = []
  let firstAudio = 0
  const sink: SpeechSink<string> = {
    decode: async (bytes) => {
      const text = new TextDecoder().decode(bytes)
      if (options.undecodable?.includes(text)) {
        throw new Error('EncodingError')
      }
      return text
    },
    enqueue: (audio) =>
      new Promise<void>((resolve) => {
        enqueued.push(audio)
        finishers.push(resolve)
      }),
    pause: () => log.push('pause'),
    resume: () => log.push('resume'),
    stop: () => {
      log.push('stop')
      finishers.splice(0).forEach((finish) => finish())
    },
  }
  const queue = new SpeechQueue<string>({
    synthesize: (text, signal) =>
      new Promise<Uint8Array>((resolve, reject) => {
        started.push(text)
        // 只有还在路上的请求才算被中止
        signal.addEventListener('abort', () => {
          if (requests.delete(text)) {
            aborted.push(text)
            reject(new Error('aborted'))
          }
        })
        requests.set(text, {
          resolve: () => {
            requests.delete(text)
            resolve(new TextEncoder().encode(text))
          },
          reject: (error) => {
            requests.delete(text)
            reject(error)
          },
        })
      }),
    sink,
    onState: (state) => states.push(state),
    onError: (error) => errors.push(error),
    onFirstAudio: () => {
      firstAudio += 1
    },
    discard: (text) => discarded.push(text),
    lookahead: options.lookahead,
  })
  return {
    queue,
    started,
    aborted,
    enqueued,
    states,
    errors,
    log,
    discarded,
    get firstAudio() {
      return firstAudio
    },
    /** 这段文字合成好了 */
    ready: async (text: string) => {
      requests.get(text)?.resolve()
      await settle()
    },
    /** 这段文字合成失败 */
    fail: async (
      text: string,
      error: unknown = new ApiError('http', 'busy', 503, undefined, 'busy')
    ) => {
      requests.get(text)?.reject(error)
      await settle()
    },
    /** 最早排进去的那段音频播完了 */
    played: async () => {
      finishers.shift()?.()
      await settle()
    },
  }
}

test('chunks are synthesized one at a time and played in order without waiting', async () => {
  const h = harness()
  assert.equal(h.queue.state, 'preparing')
  h.queue.append(['一。', '二。', '三。', '四。'])
  h.queue.end()
  // 同一时间只有一段在合成：鲸喜的入口每把密钥同时只合成一句
  assert.deepEqual(h.started, ['一。'])
  assert.equal(h.queue.loading, 1)
  assert.equal(h.queue.waiting, 3)

  // 第一段回来了：开始播，同时才请求第二段
  await h.ready('一。')
  assert.deepEqual(h.enqueued, ['一。'])
  assert.equal(h.queue.state, 'playing')
  assert.equal(h.firstAudio, 1)
  assert.deepEqual(h.started, ['一。', '二。'])

  // 第二段在第一段还没播完时就备好了：接在后面，段与段之间没有空隙
  await h.ready('二。')
  assert.deepEqual(h.enqueued, ['一。', '二。'])
  assert.deepEqual(h.started, ['一。', '二。', '三。'])
  await h.ready('三。')
  await h.ready('四。')
  assert.deepEqual(h.enqueued, ['一。', '二。', '三。', '四。'])
  for (let index = 0; index < 3; index++) {
    await h.played()
    assert.equal(h.queue.state, 'playing')
  }
  await h.played()
  assert.equal(h.queue.state, 'done')
  assert.deepEqual(h.states, ['playing', 'done'])
  assert.equal(h.firstAudio, 1)
  assert.deepEqual(h.errors, [])
  // 结束时关掉播放端
  assert.deepEqual(h.log, ['stop'])
})

test('playback that outruns synthesis goes back to preparing, then resumes', async () => {
  const h = harness()
  h.queue.append(['一。', '二。'])
  h.queue.end()
  await h.ready('一。')
  assert.equal(h.queue.state, 'playing')
  // 第一段播完了，第二段还没合成好
  await h.played()
  assert.equal(h.queue.state, 'preparing')
  await h.ready('二。')
  assert.equal(h.queue.state, 'playing')
  await h.played()
  assert.deepEqual(h.states, ['playing', 'preparing', 'playing', 'done'])
})

test('chunks appended while streaming keep the order; done only after end()', async () => {
  const h = harness()
  h.queue.append(['一。'])
  await h.ready('一。')
  await h.played()
  // 都播完了，但回答还在写：等着，不算结束
  assert.equal(h.queue.state, 'preparing')
  assert.equal(h.queue.waiting, 0)
  assert.equal(h.queue.loading, 0)
  h.queue.append(['二。', '  ', ''])
  assert.deepEqual(h.started, ['一。', '二。'])
  await h.ready('二。')
  assert.equal(h.queue.state, 'playing')
  h.queue.end()
  assert.equal(h.queue.state, 'playing')
  await h.played()
  assert.equal(h.queue.state, 'done')
  // 结束后再追加没有效果
  h.queue.append(['三。'])
  assert.deepEqual(h.started, ['一。', '二。'])
})

test('an empty queue finishes as soon as it is ended', () => {
  const h = harness()
  h.queue.end()
  assert.equal(h.queue.state, 'done')
  assert.deepEqual(h.states, ['done'])
})

test('pause and resume work while preparing and while playing', async () => {
  const h = harness()
  h.queue.append(['一。', '二。', '三。'])
  h.queue.end()
  // 还在准备时暂停：在路上的这段照常合成、照常排进播放端，状态保持暂停
  h.queue.pause()
  assert.equal(h.queue.state, 'paused')
  await h.ready('一。')
  assert.deepEqual(h.enqueued, ['一。'])
  assert.equal(h.queue.state, 'paused')
  // 暂停时不往前合成
  assert.deepEqual(h.started, ['一。'])
  h.queue.resume()
  assert.equal(h.queue.state, 'playing')
  assert.deepEqual(h.started, ['一。', '二。'])
  h.queue.pause()
  h.queue.pause()
  assert.equal(h.queue.state, 'paused')
  await h.ready('二。')
  assert.deepEqual(h.started, ['一。', '二。'])
  h.queue.resume()
  h.queue.resume()
  assert.deepEqual(h.log, ['pause', 'resume', 'pause', 'resume'])
  assert.deepEqual(h.started, ['一。', '二。', '三。'])
  await h.ready('三。')
  await h.played()
  await h.played()
  await h.played()
  assert.equal(h.queue.state, 'done')
  assert.deepEqual(h.states, ['paused', 'playing', 'paused', 'playing', 'done'])
})

test('stop aborts synthesis in flight and silences playback', async () => {
  const h = harness()
  h.queue.append(['一。', '二。', '三。'])
  await h.ready('一。')
  assert.equal(h.queue.state, 'playing')
  h.queue.stop()
  assert.equal(h.queue.state, 'stopped')
  assert.deepEqual(h.aborted, ['二。'])
  assert.ok(h.log.includes('stop'))
  await settle()
  // 停止之后什么都不再发生
  h.queue.append(['四。'])
  h.queue.resume()
  h.queue.pause()
  h.queue.end()
  h.queue.stop()
  await h.ready('二。')
  assert.deepEqual(h.started, ['一。', '二。'])
  assert.deepEqual(h.enqueued, ['一。'])
  assert.equal(h.queue.state, 'stopped')
  assert.deepEqual(h.states, ['playing', 'stopped'])
  assert.deepEqual(h.errors, [])
})

test('a failed chunk ends the reading after what came before it has played', async () => {
  const h = harness()
  h.queue.append(['一。', '二。', '三。', '四。'])
  h.queue.end()
  await h.ready('一。')
  assert.equal(h.queue.state, 'playing')
  const failure = new ApiError('http', 'quota', 429, undefined, 'quota_exceeded')
  await h.fail('二。', failure)
  // 立刻报告一次；已经在播的第一段照常播完
  assert.deepEqual(h.errors, [failure])
  assert.equal(h.queue.state, 'playing')
  // 之后的不再合成
  assert.deepEqual(h.started, ['一。', '二。'])
  assert.deepEqual(h.enqueued, ['一。'])
  await h.played()
  assert.equal(h.queue.state, 'error')
  assert.deepEqual(h.states, ['playing', 'error'])
  assert.deepEqual(h.errors, [failure])
})

test('a failure on the very first chunk goes straight to error', async () => {
  const h = harness()
  h.queue.append(['一。', '二。'])
  h.queue.end()
  await h.fail('一。')
  assert.equal(h.queue.state, 'error')
  assert.equal(h.errors.length, 1)
  assert.equal(h.firstAudio, 0)
  // 第二段从来没有请求过
  assert.deepEqual(h.started, ['一。'])
  assert.deepEqual(h.aborted, [])
})

test('audio that cannot be decoded is discarded from the cache and ends the reading', async () => {
  const h = harness({ undecodable: ['二。'] })
  h.queue.append(['一。', '二。', '三。'])
  h.queue.end()
  await h.ready('一。')
  await h.ready('二。')
  // 这一句的缓存删掉，下次重新合成；它之前的照常播完
  assert.deepEqual(h.discarded, ['二。'])
  assert.equal(h.errors.length, 1)
  assert.deepEqual(h.started, ['一。', '二。'])
  await h.played()
  assert.equal(h.queue.state, 'error')
  // 停止时正在解码的不算坏音频
  const stopped = harness({ undecodable: ['一。'] })
  stopped.queue.append(['一。'])
  stopped.queue.stop()
  await stopped.ready('一。')
  assert.deepEqual(stopped.discarded, [])
})

test('synthesis does not run far ahead of playback', async () => {
  const h = harness({ lookahead: 10 })
  const chunks = ['一二三四。', '五六七八。', '九十百千。', '万亿兆京。']
  h.queue.append(chunks)
  h.queue.end()
  assert.deepEqual(h.started, chunks.slice(0, 1))
  await h.ready(chunks[0])
  await h.ready(chunks[1])
  // 两段都备好并排进了播放端，但还没播完：不再往前合成
  assert.deepEqual(h.enqueued, chunks.slice(0, 2))
  assert.deepEqual(h.started, chunks.slice(0, 2))
  await h.played()
  assert.deepEqual(h.started, chunks.slice(0, 3))
  await h.ready(chunks[2])
  await h.played()
  assert.deepEqual(h.started, chunks)
  // 单独一段就超过预读量时照样合成，不会卡住
  const big = harness({ lookahead: 3 })
  big.queue.append(['很长很长的一段。', '下一段。'])
  assert.deepEqual(big.started, ['很长很长的一段。'])
})

test('retryDelay follows the error table', () => {
  const http = (status: number, code?: string, retryAfter?: number) =>
    new ApiError('http', code ?? String(status), status, retryAfter, code)
  // random 固定为 0.5：不加不减
  const delay = (error: unknown, strikes: number, random = 0.5) =>
    retryDelay(error, strikes, () => random)
  // 服务满载：最多再试 4 次，1、2、4、8 秒；有 Retry-After 时至少等它（服务端要等 30 秒以上就不等了）
  const busy = http(503, 'busy')
  assert.deepEqual(
    [1, 2, 3, 4, 5].map((strikes) => delay(busy, strikes)),
    [1000, 2000, 4000, 8000, null]
  )
  assert.equal(delay(http(503, 'busy', 5), 1), 5000)
  assert.equal(delay(http(503, 'busy', 5), 4), 8000)
  assert.equal(delay(http(503, 'busy', 31), 1), null)
  assert.deepEqual(
    [1, 4, 5].map((strikes) => delay(http(429, 'rate_limited', 2), strikes)),
    [2000, 8000, null]
  )
  // 上下浮动 30%，但不早于 Retry-After
  assert.equal(delay(busy, 2, 0), 1400)
  assert.equal(delay(busy, 2, 1), 2600)
  assert.equal(delay(http(503, 'busy', 5), 1, 0), 5000)
  assert.equal(delay(http(503, 'busy', 5), 1, 1), 6500)
  // 额度用完、全站到顶、密钥问题、被代理拦下、请求或录音本身的问题：不重试
  for (const [status, code] of [
    [429, 'quota_exceeded'],
    [503, 'daily_capacity'],
    [401, 'unauthorized'],
    [403, 'key_disabled'],
    [403, 'edge_blocked'],
    [400, 'invalid_request'],
    [413, 'request_too_large'],
    [422, 'voice_failed'],
    [404, 'voice_missing'],
  ] as const) {
    assert.equal(delay(http(status, code, 5), 1), null, code)
  }
  // 超时：服务端多半还在算，不原样重发
  assert.equal(
    delay(new ApiError('network', 'timed out', undefined, undefined, 'timeout'), 1),
    null
  )
  // 服务不可用、网络错误：再试一次
  assert.deepEqual(
    [1, 2].map((strikes) => delay(http(502, 'voice_unavailable'), strikes)),
    [1500, null]
  )
  assert.deepEqual(
    [1, 2].map((strikes) => delay(http(504), strikes)),
    [1500, null]
  )
  assert.deepEqual(
    [1, 2].map((strikes) => delay(new ApiError('network', 'offline'), strikes)),
    [1500, null]
  )
  // 没有错误代码的 503 / 429（网关的错误页）按满载处理
  assert.equal(delay(http(503), 3), 4000)
  assert.equal(delay(http(429), 5), null)
  assert.equal(delay(http(401), 1), null)
  assert.equal(delay(new ApiError('protocol', 'no audio'), 1), null)
  assert.equal(delay(new Error('boom'), 1), null)
  // jitter 的范围
  for (const random of [0, 0.25, 0.5, 0.75, 1]) {
    const value = jitter(1000, () => random)
    assert.ok(value >= 700 && value <= 1300)
  }
  assert.ok(isBusy(busy) && isBusy(http(503)) && !isBusy(http(429, 'quota_exceeded')))
})

test('withRetry shares one backoff across a reading and reports each wait', async () => {
  const waits: number[] = []
  const options = {
    wait: async (ms: number) => {
      waits.push(ms)
    },
    random: () => 0.5,
  }
  const signal = new AbortController().signal
  // 第三次成功：按 Retry-After 等
  let calls = 0
  const busyThenOk = async () => {
    calls += 1
    if (calls < 3) {
      throw new ApiError('http', 'busy', 503, 2, 'busy')
    }
    return 'audio'
  }
  const notified: number[] = []
  const result = await withRetry(busyThenOk, signal, {
    ...options,
    onWait: (ms) => notified.push(ms),
  })
  assert.equal(result, 'audio')
  assert.equal(calls, 3)
  assert.deepEqual(waits, [2000, 2000])
  assert.deepEqual(notified, [2000, 2000])

  // 一直忙：1 次 + 4 次重试后放弃，抛出最后的错误
  calls = 0
  waits.length = 0
  await assert.rejects(
    withRetry(
      async () => {
        calls += 1
        throw new ApiError('http', 'busy', 503, undefined, 'busy')
      },
      signal,
      options
    ),
    (error: unknown) => error instanceof ApiError && error.code === 'busy'
  )
  assert.equal(calls, 5)
  assert.deepEqual(waits, [1000, 2000, 4000, 8000])

  // 同一次朗读的几段共用退避：上一段刚被拒过两次，这一段再被拒时接着往后退；成功一次就清零
  const backoff = createBackoff()
  waits.length = 0
  let busyLeft = 2
  const flaky = async () => {
    if (busyLeft > 0) {
      busyLeft -= 1
      throw new ApiError('http', 'busy', 503, undefined, 'busy')
    }
    return 'audio'
  }
  await withRetry(flaky, signal, { ...options, backoff })
  assert.equal(backoff.strikes, 0)
  busyLeft = 1
  await withRetry(flaky, signal, { ...options, backoff })
  assert.deepEqual(waits, [1000, 2000, 1000])
  // 连续失败累计到整次朗读的上限：后一段只剩一次机会
  backoff.strikes = 3
  busyLeft = 5
  waits.length = 0
  await assert.rejects(withRetry(flaky, signal, { ...options, backoff }))
  assert.deepEqual(waits, [8000])

  // 不该重试的错误立刻抛出
  calls = 0
  await assert.rejects(
    withRetry(
      async () => {
        calls += 1
        throw new ApiError('http', 'quota', 429, undefined, 'quota_exceeded')
      },
      signal,
      options
    )
  )
  assert.equal(calls, 1)

  // 已经中止时不再重试
  const controller = new AbortController()
  calls = 0
  await assert.rejects(
    withRetry(
      async () => {
        calls += 1
        controller.abort()
        throw new ApiError('http', 'busy', 503, undefined, 'busy')
      },
      controller.signal,
      options
    )
  )
  assert.equal(calls, 1)
})

test('voiceProblemOf picks the copy for each failure', () => {
  const http = (status: number, code?: string) =>
    new ApiError('http', code ?? String(status), status, undefined, code)
  assert.equal(voiceProblemOf(http(429, 'quota_exceeded')), 'quota')
  assert.equal(voiceProblemOf(http(503, 'daily_capacity')), 'capacity')
  assert.equal(voiceProblemOf(http(401, 'unauthorized')), 'key')
  assert.equal(voiceProblemOf(http(403, 'key_disabled')), 'key')
  // 没有错误代码的 401 / 403 是被代理拦下：不是密钥的问题
  assert.equal(voiceProblemOf(http(403, 'edge_blocked')), 'unavailable')
  assert.equal(voiceProblemOf(http(401, 'edge_blocked')), 'unavailable')
  // 只有声音服务用不了这段录音或文字时才建议换录音
  assert.equal(voiceProblemOf(http(422, 'voice_failed')), 'clip')
  assert.equal(voiceProblemOf(http(400, 'invalid_request')), 'failed')
  assert.equal(voiceProblemOf(http(413, 'request_too_large')), 'failed')
  assert.equal(voiceProblemOf(new ApiError('protocol', 'no audio')), 'failed')
  assert.equal(voiceProblemOf(new Error('EncodingError')), 'failed')
  assert.equal(voiceProblemOf(http(404, 'voice_missing')), 'missing')
  for (const error of [
    http(503, 'busy'),
    http(429, 'rate_limited'),
    http(502, 'voice_unavailable'),
    http(503),
    new ApiError('network', 'offline'),
    new ApiError('network', 'timed out', undefined, undefined, 'timeout'),
  ]) {
    assert.equal(voiceProblemOf(error), 'unavailable', error.message)
  }
})

test('readVoiceResult turns failures into the same errors the model path uses', () => {
  assert.deepEqual(
    [...readVoiceResult({ ok: true, bytes: Uint8Array.from([1, 2]), cached: true })],
    [1, 2]
  )
  const conditionOf = (error: Extract<VoiceResult, { ok: false }>['error']) => {
    try {
      readVoiceResult({ ok: false, error })
    } catch (thrown) {
      assert.ok(thrown instanceof ApiError)
      assert.equal(thrown.status, error.status)
      assert.equal(thrown.code, error.code)
      assert.equal(thrown.retryAfter, error.retryAfter)
      return classifyApiError(thrown)
    }
    return null
  }
  const http = (status: number, code?: string, retryAfter?: number) =>
    ({ kind: 'http', message: 'x', status, code, retryAfter }) as const
  assert.equal(conditionOf(http(401, 'unauthorized')), 'unauthorized')
  assert.equal(conditionOf(http(403, 'key_disabled')), 'keyDisabled')
  assert.equal(conditionOf(http(429, 'quota_exceeded')), 'quotaExceeded')
  assert.equal(conditionOf(http(429, 'rate_limited', 5)), 'rateLimited')
  assert.equal(conditionOf(http(503, 'busy', 2)), 'serverBusy')
  assert.equal(conditionOf(http(502, 'voice_unavailable')), 'serverBusy')
  assert.equal(conditionOf(http(504, 'voice_unavailable')), 'serverBusy')
  assert.equal(conditionOf(http(413, 'request_too_large')), 'tooLarge')
  assert.equal(conditionOf(http(400, 'invalid_request')), 'other')
  assert.equal(conditionOf(http(422, 'voice_failed')), 'other')
  assert.equal(conditionOf({ kind: 'network', message: 'offline' }), 'network')
  assert.equal(conditionOf({ kind: 'protocol', message: 'no audio' }), 'other')
})

test('synthesize calls the bridge, retries busy and aborts in the main process', async () => {
  const mp3 = Uint8Array.from([1, 2, 3])
  const calls: string[] = []
  const abortedIds: string[] = []
  let busyTimes = 2
  const bridge = {
    list: async () => [],
    save: async () => {
      throw new Error('unused')
    },
    loadClip: async () => undefined,
    delete: async () => {},
    synthesize: async (id: string): Promise<VoiceResult> => {
      calls.push(id)
      if (busyTimes > 0) {
        busyTimes -= 1
        return { ok: false, error: { kind: 'http', message: 'busy', status: 503, code: 'busy' } }
      }
      return { ok: true, bytes: mp3, cached: false }
    },
    abort: (id: string) => {
      abortedIds.push(id)
    },
  }
  const waits: number[] = []
  const wait = async (ms: number) => {
    waits.push(ms)
  }
  const options = { wait, random: () => 0.5 }
  const request = { voiceId: 'v1', text: '好。', speed: 1 }
  const bytes = await synthesize(bridge, request, new AbortController().signal, options)
  assert.deepEqual(bytes, mp3)
  assert.equal(calls.length, 3)
  // 每次尝试用新的请求 ID
  assert.equal(new Set(calls).size, 3)
  assert.deepEqual(waits, [1000, 2000])

  // 中止：通知主进程中止这次请求，并抛出中止原因
  const controller = new AbortController()
  let release: (result: VoiceResult) => void = () => {}
  const hanging = {
    ...bridge,
    synthesize: (id: string) => {
      calls.push(id)
      return new Promise<VoiceResult>((resolve) => {
        release = resolve
      })
    },
  }
  const pending = synthesize(hanging, request, controller.signal, options)
  await settle()
  controller.abort(new Error('stopped by user'))
  release({ ok: false, aborted: true, error: { kind: 'network', message: 'aborted' } })
  await assert.rejects(pending, /stopped by user/)
  assert.deepEqual(abortedIds, [calls.at(-1)])

  // 在浏览器里运行（没有主进程）：报网络错误
  await assert.rejects(
    synthesize(undefined, request, new AbortController().signal, options),
    (error: unknown) => error instanceof ApiError && error.kind === 'network'
  )
})

const voiceMeta = (id: string, extra: Partial<VoiceMeta> = {}): VoiceMeta => ({
  id,
  name: id,
  transcript: '',
  speed: 1,
  durationMs: 5000,
  createdAt: 1,
  updatedAt: 1,
  ...extra,
})

test('resolveVoice picks the character voice, then the default, then a bundled one', () => {
  const voice = (clipId: string | null, speed = 1) =>
    createCharacter({ id: 'c1', name: '角色', voice: { clipId, speed } as never }).voice
  const library = {
    voices: [voiceMeta('own'), voiceMeta('fallback')],
    defaultId: 'fallback',
    defaultSpeed: 0.9,
  }
  // 角色自己的声音与自己的语速
  assert.deepEqual(resolveVoice(voice('own', 1.15), library), {
    voiceId: 'own',
    speed: 1.15,
    own: true,
  })
  // 没有自己的声音（或它已被删除）：默认声音与默认语速
  const viaDefault = { voiceId: 'fallback', speed: 0.9, own: false }
  assert.deepEqual(resolveVoice(voice(null, 1.2), library), viaDefault)
  assert.deepEqual(resolveVoice(voice('deleted', 1.2), library), viaDefault)
  // 没有设置默认声音：有附带的声音就用第一个附带的，否则没有声音
  assert.equal(resolveVoice(voice(null), { ...library, defaultId: null }), null)
  assert.equal(resolveVoice(voice(null), { ...library, defaultId: 'gone' }), null)
  assert.equal(resolveVoice(voice(null), { voices: [], defaultId: null, defaultSpeed: 1 }), null)
  const bundled = [voiceMeta('mine'), voiceMeta('jingxi', { builtin: true })]
  assert.equal(defaultVoiceOf(bundled, null)?.id, 'jingxi')
  assert.equal(defaultVoiceOf(bundled, 'mine')?.id, 'mine')
  assert.equal(
    resolveVoice(voice(null), { voices: bundled, defaultId: null, defaultSpeed: 1 })?.voiceId,
    'jingxi'
  )
  // 语速收在滑块的范围里
  assert.equal(resolveVoice(voice('own', 2), library)?.speed, 1.2)
  assert.equal(resolveVoice(voice('own', 0.5), library)?.speed, 0.8)
  assert.equal(clampSpeed(Number.NaN), 1)
  assert.equal(clampSpeed(1.0499), 1.05)
})

test('previewLineOf speaks a quote, else the greeting, else a default line', () => {
  const withQuotes = createCharacter({
    id: 'c1',
    name: '角色',
    greeting: '你来了。',
    quotes: [
      { text: '第一句台词。', context: '' },
      { text: '第二句台词。', context: '' },
    ],
  })
  assert.equal(previewLineOf(withQuotes, '默认'), '第一句台词。')
  assert.equal(previewLineOf(withQuotes, '默认', 1), '第二句台词。')
  assert.equal(previewLineOf(withQuotes, '默认', 2), '第一句台词。')
  const greetingOnly = createCharacter({ id: 'c2', name: '角色', greeting: '你来了。' })
  assert.equal(previewLineOf(greetingOnly, '默认', 5), '你来了。')
  assert.equal(previewLineOf(createCharacter({ id: 'c3', name: '角色' }), '默认'), '默认')
  assert.equal(previewLineOf(null, '默认'), '默认')
})
