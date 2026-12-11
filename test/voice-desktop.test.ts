import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  buildMultipart,
  deleteVoice,
  evictSpeech,
  looksLikeMp3,
  normalizeSpeed,
  pickEvictions,
  readVoiceMeta,
  readWavInfo,
  requestSpeech,
  SpeechCache,
  speechCacheKey,
  speechTimeout,
  synthesizeSpeech,
  VoiceError,
  VoiceStore,
  type CacheEntry,
  type VoiceResult,
} from '../desktop/voice.ts'
import { encodeWav } from '../src/services/voice/clip.ts'

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'voice-'))

/** 一段 seconds 秒的 16 kHz WAV；seed 让不同的录音内容不同 */
const wav = (seconds = 1, seed = 1) =>
  encodeWav(
    Float32Array.from(
      { length: Math.round(seconds * 16000) },
      (_, index) => Math.sin(index * 0.05 * seed) / 2
    ),
    16000
  )

const exists = (file: string) =>
  fs.stat(file).then(
    () => true,
    () => false
  )

const failureOf = (result: VoiceResult) => (result.ok ? null : result.error)

test('readVoiceMeta repairs untrusted voice records', () => {
  assert.equal(readVoiceMeta(null), null)
  assert.equal(readVoiceMeta({ id: '../x', name: 'a' }), null)
  assert.equal(readVoiceMeta({ id: 'Upper', name: 'a' }), null)
  assert.equal(readVoiceMeta({ id: 'con', name: 'a' }), null)
  assert.deepEqual(
    readVoiceMeta(
      {
        id: 'v1',
        name: `  温柔的\n女声  ${'很长'.repeat(40)}`,
        transcript: 123,
        speed: 9,
        durationMs: 2000.4,
        createdAt: 5,
        updatedAt: 3,
        builtin: 'yes',
        extra: true,
      },
      100
    ),
    {
      id: 'v1',
      name: `温柔的 女声 ${'很长'.repeat(40)}`.slice(0, 40),
      transcript: '',
      speed: 2,
      durationMs: 2000,
      createdAt: 5,
      updatedAt: 5,
    }
  )
  assert.equal(readVoiceMeta({ id: 'v1', builtin: true }, 7)?.builtin, true)
  assert.equal(normalizeSpeed(0.1), 0.5)
  assert.equal(normalizeSpeed(1.0449), 1.04)
  assert.equal(normalizeSpeed('fast'), 1)
  assert.equal(normalizeSpeed(Number.NaN), 1)
})

test('readWavInfo reads PCM headers and rejects everything else', () => {
  assert.deepEqual(readWavInfo(wav(2)), {
    sampleRate: 16000,
    channels: 1,
    bitsPerSample: 16,
    durationMs: 2000,
  })
  assert.equal(readWavInfo(new Uint8Array(10)), null)
  assert.equal(
    readWavInfo(new TextEncoder().encode('ID3 this is an mp3, not a wav'.repeat(4))),
    null
  )
  // data 块之前有别的块（如 LIST）也能读
  const base = wav(1)
  const extra = new Uint8Array(base.length + 12)
  extra.set(base.subarray(0, 36), 0)
  extra.set(new TextEncoder().encode('LIST'), 36)
  new DataView(extra.buffer).setUint32(40, 4, true)
  extra.set(base.subarray(36), 48)
  assert.equal(readWavInfo(extra)?.durationMs, 1000)
  // 截断的文件按实际长度算
  assert.equal(readWavInfo(base.subarray(0, 44 + 16000))?.durationMs, 500)
})

test('voice store saves, lists, updates and deletes voices', async () => {
  const dir = await tmp()
  const store = new VoiceStore(dir)
  assert.deepEqual(await store.list(), [])

  const saved = await store.save(
    { id: 'v1', name: '温柔的女声', transcript: '你好呀', speed: 1.1, durationMs: 999999 },
    wav(2),
    1000
  )
  // 时长以录音本身为准，不信界面传来的数字
  assert.deepEqual(saved, {
    id: 'v1',
    name: '温柔的女声',
    transcript: '你好呀',
    speed: 1.1,
    durationMs: 2000,
    createdAt: 1000,
    updatedAt: 1000,
  })
  assert.deepEqual(await store.list(), [saved])
  assert.deepEqual(await store.get('v1'), saved)
  assert.deepEqual(Buffer.from((await store.loadClip('v1'))!), Buffer.from(wav(2)))
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'v1.json'), 'utf8')), saved)

  // 只改名称与文字：录音不动，创建时间不变
  const renamed = await store.save(
    { id: 'v1', name: '新名字', transcript: '', speed: 0.9 },
    undefined,
    2000
  )
  assert.deepEqual(renamed, {
    ...saved,
    name: '新名字',
    transcript: '',
    speed: 0.9,
    updatedAt: 2000,
  })
  assert.deepEqual(Buffer.from((await store.loadClip('v1'))!), Buffer.from(wav(2)))

  // 换一段录音
  const replaced = await store.save({ id: 'v1', name: '新名字' }, wav(3, 2), 3000)
  assert.equal(replaced.durationMs, 3000)
  assert.equal(replaced.createdAt, 1000)

  await store.save({ id: 'v2', name: '另一个' }, wav(1), 500)
  assert.deepEqual(
    (await store.list()).map((voice) => voice.id),
    ['v2', 'v1']
  )

  await store.delete('v1')
  assert.deepEqual(
    (await store.list()).map((voice) => voice.id),
    ['v2']
  )
  assert.equal(await store.get('v1'), null)
  assert.equal(await store.loadClip('v1'), undefined)
  assert.equal(await exists(path.join(dir, 'v1.wav')), false)
  // 删除不存在的声音不报错
  await store.delete('v1')
})

test('voice store rejects unsafe ids and invalid clips', async () => {
  const dir = await tmp()
  const store = new VoiceStore(dir)
  for (const id of ['../escape', 'a/b', 'UPPER', '', 'nul', 'a'.repeat(65), 42]) {
    await assert.rejects(store.save({ id, name: 'x' }, wav()), /Invalid voice/)
    await assert.rejects(async () => store.loadClip(id as string), /Invalid voice id/)
    await assert.rejects(async () => store.delete(id as string), /Invalid voice id/)
  }
  // 不是 WAV 的内容、空录音、过大的录音
  await assert.rejects(
    store.save({ id: 'v1', name: 'x' }, new TextEncoder().encode('not audio')),
    /clip/
  )
  await assert.rejects(
    store.save({ id: 'v1', name: 'x' }, encodeWav(new Float32Array(0), 16000)),
    /clip/
  )
  await assert.rejects(
    store.save({ id: 'v1', name: 'x' }, new Uint8Array(10 * 1024 * 1024 + 1)),
    /clip/
  )
  // 没有录音就不能只存信息
  await assert.rejects(store.save({ id: 'v1', name: 'x' }), /missing/)
  assert.deepEqual(await fs.readdir(dir).catch(() => []), [])
  // 名字为空时用 ID 顶上，列表里不会出现没有名字的声音
  assert.equal((await store.save({ id: 'v1', name: '  ' }, wav())).name, 'v1')
})

test('voice store lists only complete voices and clears interrupted writes', async () => {
  const dir = await tmp()
  const store = new VoiceStore(dir)
  await store.save({ id: 'ok', name: '完整的' }, wav())
  // 只有信息没有录音、只有录音没有信息、内容损坏、ID 与文件名不符、写到一半的临时文件
  await fs.writeFile(path.join(dir, 'no-clip.json'), JSON.stringify({ id: 'no-clip', name: 'x' }))
  await fs.writeFile(path.join(dir, 'no-meta.wav'), wav())
  await fs.writeFile(path.join(dir, 'broken.json'), '{not json')
  await fs.writeFile(path.join(dir, 'broken.wav'), wav())
  await fs.writeFile(path.join(dir, 'other.json'), JSON.stringify({ id: 'ok', name: '冒名' }))
  await fs.writeFile(path.join(dir, 'other.wav'), wav())
  await fs.writeFile(path.join(dir, 'ok.json.tmp-0123456789ab'), 'partial')
  assert.deepEqual(
    (await store.list()).map((voice) => voice.id),
    ['ok']
  )
  assert.equal(await exists(path.join(dir, 'ok.json.tmp-0123456789ab')), false)
  // 读不了的文件留在磁盘上不动
  assert.equal(await exists(path.join(dir, 'broken.json')), true)
})

test('bundled voices are imported once as read-only and refreshed when newer', async () => {
  const dir = await tmp()
  const bundled = await tmp()
  const store = new VoiceStore(dir)
  // 没有附带声音的目录：什么也不做
  assert.deepEqual(await store.importBundled(path.join(bundled, 'missing')), [])

  await fs.writeFile(
    path.join(bundled, 'jingxi.json'),
    JSON.stringify({ id: 'ignored', name: '鲸喜', transcript: '你好', speed: 1, builtin: false })
  )
  await fs.writeFile(path.join(bundled, 'jingxi.wav'), wav(2))
  // 不成对的、文件名不合法的都跳过
  await fs.writeFile(path.join(bundled, 'lonely.json'), JSON.stringify({ name: 'x' }))
  await fs.writeFile(path.join(bundled, 'Bad Name.json'), JSON.stringify({ name: 'x' }))
  await fs.writeFile(path.join(bundled, 'Bad Name.wav'), wav())
  await fs.writeFile(path.join(bundled, 'fake.json'), JSON.stringify({ name: 'x' }))
  await fs.writeFile(path.join(bundled, 'fake.wav'), 'not a wav')

  assert.deepEqual(await store.importBundled(bundled, 500), ['jingxi'])
  const [voice] = await store.list()
  assert.deepEqual(voice, {
    id: 'jingxi',
    name: '鲸喜',
    transcript: '你好',
    speed: 1,
    durationMs: 2000,
    createdAt: 500,
    updatedAt: 500,
    builtin: true,
  })
  // 再次启动：已经有了，不重复导入
  assert.deepEqual(await store.importBundled(bundled, 600), [])

  // 只读：不能改、不能删
  await assert.rejects(store.save({ id: 'jingxi', name: '改名' }), /read-only/)
  await assert.rejects(store.save({ id: 'jingxi', name: '改名' }, wav(1)), /read-only/)
  await assert.rejects(store.delete('jingxi'), /read-only/)
  assert.equal((await store.get('jingxi'))?.name, '鲸喜')
  assert.equal(readWavInfo((await store.loadClip('jingxi'))!)?.durationMs, 2000)

  // 应用升级后附带的内容变了（换了录音，或改了文字）：覆盖，添加时间不变
  await fs.writeFile(path.join(bundled, 'jingxi.wav'), wav(3, 2))
  assert.deepEqual(await store.importBundled(bundled, 900), ['jingxi'])
  assert.equal((await store.get('jingxi'))?.durationMs, 3000)
  await fs.writeFile(
    path.join(bundled, 'jingxi.json'),
    JSON.stringify({ name: '鲸喜', transcript: '新的一句' })
  )
  assert.deepEqual(await store.importBundled(bundled, 950), ['jingxi'])
  assert.deepEqual(await store.get('jingxi'), {
    id: 'jingxi',
    name: '鲸喜',
    transcript: '新的一句',
    speed: 1,
    durationMs: 3000,
    createdAt: 500,
    updatedAt: 950,
    builtin: true,
  })
  assert.deepEqual(await store.importBundled(bundled, 990), [])

  // 附带的排在用户添加的前面
  await store.save({ id: 'mine', name: '我的' }, wav(), 1)
  assert.deepEqual(
    (await store.list()).map((item) => item.id),
    ['jingxi', 'mine']
  )
})

test('cache key depends on the clip, its transcript, the speed and the text', () => {
  const base = { clipHash: 'a'.repeat(64), transcript: '你好', speed: 1, text: '今天天气真好。' }
  const key = speechCacheKey(base)
  // 以录音哈希的前 16 位开头：删除声音时据此找出它读过的句子
  assert.match(key, /^a{16}-[a-f0-9]{64}$/)
  assert.equal(speechCacheKey({ ...base }), key)
  // 语速按两位小数算：1 与 1.004 是同一个
  assert.equal(speechCacheKey({ ...base, speed: 1.004 }), key)
  const others = [
    { ...base, clipHash: 'b'.repeat(64) },
    { ...base, transcript: '' },
    { ...base, speed: 1.05 },
    { ...base, text: '今天天气真好！' },
    // 字段之间不会串：文字挪到另一个字段里不是同一个键
    { ...base, transcript: '你好今天', text: '天气真好。' },
  ]
  const keys = new Set([key, ...others.map(speechCacheKey)])
  assert.equal(keys.size, others.length + 1)
})

test('pickEvictions drops the least recently used entries above the limit', () => {
  const entry = (name: string, size: number, mtimeMs: number): CacheEntry => ({
    name,
    size,
    mtimeMs,
  })
  const entries = [entry('new', 40, 300), entry('old', 30, 100), entry('mid', 30, 200)]
  // 没超出上限：什么也不删
  assert.deepEqual(pickEvictions(entries, 100), [])
  assert.deepEqual(pickEvictions([], 100), [])
  // 超出：从最久没用的删起，删到九成以下
  assert.deepEqual(pickEvictions(entries, 99), ['old'])
  assert.deepEqual(pickEvictions(entries, 60), ['old', 'mid'])
  // 可以指定删到多少为止
  assert.deepEqual(pickEvictions(entries, 99, 99), ['old'])
  assert.deepEqual(pickEvictions(entries, 99, 40), ['old', 'mid'])
  assert.deepEqual(pickEvictions(entries, 99, 0), ['old', 'mid', 'new'])
  // 单个文件就超出上限：也只能删掉
  assert.deepEqual(pickEvictions([entry('huge', 500, 1)], 100), ['huge'])
  // 时间相同按名字，结果稳定；不改动传入的数组
  const tied = [entry('b', 60, 1), entry('a', 60, 1)]
  assert.deepEqual(pickEvictions(tied, 100), ['a'])
  assert.deepEqual(
    tied.map((item) => item.name),
    ['b', 'a']
  )
  // 500 MB 的上限：10000 个 60 KB 的文件删到 450 MB 以下
  const many = Array.from({ length: 10000 }, (_, index) => entry(`f${index}`, 60_000, index))
  const evicted = pickEvictions(many, 500 * 1024 * 1024)
  assert.equal(evicted[0], 'f0')
  assert.ok((10000 - evicted.length) * 60_000 <= 0.9 * 500 * 1024 * 1024)
  assert.ok((10000 - evicted.length + 1) * 60_000 > 0.9 * 500 * 1024 * 1024)
})

test('speech cache stores, returns and evicts by last use', async () => {
  const dir = await tmp()
  const cache = new SpeechCache(dir, 250)
  const key = (char: string) => `${'0'.repeat(16)}-${char.repeat(64)}`
  const bytes = (size: number, fill: number) => new Uint8Array(size).fill(fill)
  const read = (value: Uint8Array | undefined) => (value ? [...value] : null)
  assert.equal(await cache.get(key('a')), undefined)
  await cache.put(key('a'), bytes(100, 1))
  await cache.put(key('b'), bytes(100, 2))
  assert.deepEqual(read(await cache.get(key('a'))), [...bytes(100, 1)])
  // a 最早写入；把它的时间拨旧、b 更旧，再读一次 a（读到的会更新时间）
  const past = new Date(Date.now() - 60_000)
  await fs.utimes(path.join(dir, `${key('a')}.mp3`), past, past)
  const older = new Date(Date.now() - 120_000)
  await fs.utimes(path.join(dir, `${key('b')}.mp3`), older, older)
  // 超出上限：删掉最久没用的 b，留下 a 与新写入的 c
  await cache.put(key('c'), bytes(100, 3))
  assert.equal(await cache.get(key('b')), undefined)
  assert.deepEqual(read(await cache.get(key('a'))), [...bytes(100, 1)])
  assert.deepEqual(read(await cache.get(key('c'))), [...bytes(100, 3)])
  // 不合法的键不会变成路径
  await assert.rejects(cache.get('../../etc/passwd'), /Invalid cache key/)
  await assert.rejects(cache.get('a'.repeat(64)), /Invalid cache key/)
  await cache.put('../../x', bytes(1, 1))
  assert.deepEqual((await fs.readdir(dir)).sort(), [`${key('a')}.mp3`, `${key('c')}.mp3`])
})

test('speech cache reports its size, forgets one voice, evicts one entry and clears', async () => {
  const dir = await tmp()
  const cache = new SpeechCache(dir)
  const mine = 'a'.repeat(64)
  const other = 'b'.repeat(64)
  const key = (clip: string, char: string) => `${clip.slice(0, 16)}-${char.repeat(64)}`
  // 旧版本的缓存文件（没有录音标记）与中断的写入：查看大小时顺手删掉
  await fs.writeFile(path.join(dir, `${'9'.repeat(64)}.mp3`), new Uint8Array(500))
  await fs.writeFile(path.join(dir, `${key(mine, 'c')}.mp3.tmp-0123456789ab`), new Uint8Array(7))
  assert.equal(await cache.size(), 0)
  assert.deepEqual(await fs.readdir(dir), [])

  await cache.put(key(mine, 'c'), new Uint8Array(10))
  await cache.put(key(mine, 'd'), new Uint8Array(20))
  await cache.put(key(other, 'c'), new Uint8Array(40))
  assert.equal(await cache.size(), 70)

  // 删除一个声音：只删用它的录音读过的句子
  await cache.forgetClip(mine)
  assert.equal(await cache.get(key(mine, 'c')), undefined)
  assert.equal(await cache.get(key(mine, 'd')), undefined)
  assert.ok(await cache.get(key(other, 'c')))
  assert.equal(await cache.size(), 40)

  // 放不出来的一句：单独删掉；删不存在的也不出错
  await cache.delete(key(other, 'c'))
  await cache.delete(key(other, 'e'))
  assert.equal(await cache.get(key(other, 'c')), undefined)
  assert.equal(await cache.size(), 0)

  // 清空：之后照常写入，大小重新累计
  await cache.put(key(mine, 'f'), new Uint8Array(5))
  await cache.put(key(other, 'f'), new Uint8Array(6))
  await cache.clear()
  assert.equal(await cache.size(), 0)
  assert.deepEqual(await fs.readdir(dir), [])
  await cache.put(key(mine, '7'), new Uint8Array(3))
  assert.equal(await cache.size(), 3)
  // 目录还不存在时大小为 0，清空也不出错
  const empty = new SpeechCache(path.join(await tmp(), 'missing'))
  assert.equal(await empty.size(), 0)
  await empty.clear()
})

test('looksLikeMp3 accepts ID3 tags and MPEG frames only', () => {
  assert.ok(looksLikeMp3(Uint8Array.from([0x49, 0x44, 0x33, 4, 0])))
  assert.ok(looksLikeMp3(Uint8Array.from([0xff, 0xfb, 0x90, 0x64])))
  assert.ok(!looksLikeMp3(Uint8Array.from([0xff, 0xfb])))
  assert.ok(!looksLikeMp3(new TextEncoder().encode('<html>')))
  assert.ok(!looksLikeMp3(new TextEncoder().encode('RIFF....WAVE')))
})

test('buildMultipart encodes text fields and the clip', () => {
  const clip = Uint8Array.from([0, 255, 13, 10, 45, 45])
  const { body, contentType } = buildMultipart(
    { tts_text: '你好，世界', speed: '1.00' },
    { field: 'prompt_audio', name: 'voice.wav', type: 'audio/wav', bytes: clip },
    'XBOUNDARY'
  )
  assert.equal(contentType, 'multipart/form-data; boundary=XBOUNDARY')
  const text = Buffer.from(body).toString('latin1')
  const utf8 = Buffer.from(body).toString('utf8')
  assert.ok(utf8.includes('name="tts_text"\r\n\r\n你好，世界\r\n'))
  assert.ok(utf8.includes('name="speed"\r\n\r\n1.00\r\n'))
  assert.ok(
    text.includes(
      'name="prompt_audio"; filename="voice.wav"\r\nContent-Type: audio/wav\r\n\r\n' +
        Buffer.from(clip).toString('latin1') +
        '\r\n--XBOUNDARY--\r\n'
    )
  )
  assert.ok(text.startsWith('--XBOUNDARY\r\n'))
  // 不指定时每次用新的随机分隔符
  const one = buildMultipart({}, { field: 'f', name: 'n', type: 't', bytes: clip })
  const two = buildMultipart({}, { field: 'f', name: 'n', type: 't', bytes: clip })
  assert.notEqual(one.contentType, two.contentType)
})

/** 一个假的声音接口：记录收到的请求，按给定的函数应答 */
const fakeService = (respond: (call: number) => Response | Promise<Response>) => {
  const calls: { url: string; init: RequestInit }[] = []
  return {
    calls,
    fetch: async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return respond(calls.length)
    },
  }
}

const audio = () =>
  new Response(Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0]), {
    status: 200,
    headers: { 'content-type': 'audio/mpeg' },
  })

const errorResponse = (status: number, code: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error: { code, message: `${code} message` } }), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })

test('requestSpeech posts the clip, text and key to the voice endpoint', async () => {
  const service = fakeService(audio)
  const bytes = await requestSpeech({
    url: 'https://voice.test/v1/tts',
    apiKey: 'jx-secret',
    clip: wav(1),
    transcript: '录音里的话',
    text: '今天天气真好。',
    speed: 1.1,
    fetch: service.fetch,
  })
  assert.deepEqual([...bytes], [0x49, 0x44, 0x33, 4, 0, 0])
  assert.equal(service.calls.length, 1)
  const { url, init } = service.calls[0]
  assert.equal(url, 'https://voice.test/v1/tts')
  assert.equal(init.method, 'POST')
  const headers = init.headers as Record<string, string>
  assert.equal(headers.Authorization, 'Bearer jx-secret')
  assert.match(headers['Content-Type'], /^multipart\/form-data; boundary=/)
  const body = Buffer.from(init.body as Uint8Array).toString('utf8')
  assert.ok(body.includes('name="tts_text"\r\n\r\n今天天气真好。'))
  assert.ok(body.includes('name="prompt_text"\r\n\r\n录音里的话'))
  assert.ok(body.includes('name="speed"\r\n\r\n1.10'))
  assert.ok(body.includes('name="response_format"\r\n\r\nmp3'))
  assert.ok(body.includes('name="prompt_audio"; filename="voice.wav"'))

  // 没有填录音里的话时不带 prompt_text
  const plain = fakeService(audio)
  await requestSpeech({
    url: 'https://voice.test/v1/tts',
    apiKey: 'k',
    clip: wav(1),
    transcript: '',
    text: '好。',
    speed: 1,
    fetch: plain.fetch,
  })
  assert.ok(
    !Buffer.from(plain.calls[0].init.body as Uint8Array)
      .toString('utf8')
      .includes('prompt_text')
  )
})

test('requestSpeech maps service errors to structured failures', async () => {
  const request = (respond: () => Response | Promise<Response>, timeout?: number) =>
    requestSpeech({
      url: 'https://voice.test/v1/tts',
      apiKey: 'k',
      clip: wav(1),
      transcript: '',
      text: '好。',
      speed: 1,
      fetch: fakeService(respond).fetch,
      timeout,
    }).then(
      () => null,
      (error: unknown) => (error instanceof VoiceError ? error.failure : { thrown: String(error) })
    )
  assert.deepEqual(await request(() => errorResponse(400, 'invalid_request')), {
    kind: 'http',
    status: 400,
    code: 'invalid_request',
    message: 'invalid_request message',
  })
  for (const [status, code] of [
    [401, 'unauthorized'],
    [403, 'key_disabled'],
    [503, 'daily_capacity'],
    [413, 'request_too_large'],
    [422, 'voice_failed'],
    [429, 'quota_exceeded'],
    [502, 'voice_unavailable'],
    [504, 'voice_unavailable'],
  ] as const) {
    assert.deepEqual(await request(() => errorResponse(status, code)), {
      kind: 'http',
      status,
      code,
      message: `${code} message`,
    })
  }
  // 429 / 503 带上服务端建议的等待时间
  assert.deepEqual(await request(() => errorResponse(503, 'busy', { 'retry-after': '3' })), {
    kind: 'http',
    status: 503,
    code: 'busy',
    message: 'busy message',
    retryAfter: 3,
  })
  assert.equal(
    (await request(() => errorResponse(429, 'rate_limited', { 'retry-after': '7' })))?.retryAfter,
    7
  )
  // 不是 JSON 的错误页：只有状态码
  assert.deepEqual(await request(() => new Response('<html>Bad Gateway</html>', { status: 502 })), {
    kind: 'http',
    status: 502,
    code: undefined,
    message: 'HTTP 502',
  })
  // 401 / 403 却没有错误代码：被 Cloudflare 或代理拦下，不是密钥的问题
  for (const status of [401, 403]) {
    assert.equal(
      (await request(() => new Response('<html>Attention Required</html>', { status })))?.code,
      'edge_blocked'
    )
  }
  // 200 却不是音频
  assert.equal((await request(() => new Response('', { status: 200 })))?.kind, 'protocol')
  assert.equal(
    (
      await request(
        () =>
          new Response('{"ok":true}', {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
      )
    )?.kind,
    'protocol'
  )
  // 请求没有到达
  assert.deepEqual(
    await request(() => {
      throw new Error('net::ERR_INTERNET_DISCONNECTED')
    }),
    { kind: 'network', message: 'net::ERR_INTERNET_DISCONNECTED' }
  )
})

test('the timeout grows with the length of the text', () => {
  // 25 秒排队 + 每字 1.2 秒 + 10 秒余量；按字（不是 UTF-16 码元）算
  assert.equal(speechTimeout('好。'), 25_000 + 2 * 1_200 + 10_000)
  assert.equal(speechTimeout('字'.repeat(36)), 78_200)
  assert.equal(speechTimeout('𠮷'.repeat(10)), 47_000)
  // 一段 78 字的话：原来固定的 60 秒一定等不到，现在留够了合成的时间（每字最多 0.9 秒）
  assert.ok(speechTimeout('字'.repeat(78)) > 7_000 + 78 * 900 + 25_000)
})

test('requestSpeech times out and can be aborted', async () => {
  const hang = (_url: string, init: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
    })
  const base = {
    url: 'https://voice.test/v1/tts',
    apiKey: 'k',
    clip: wav(1),
    transcript: '',
    text: '好。',
    speed: 1,
    fetch: hang,
  }
  await assert.rejects(requestSpeech({ ...base, timeout: 20 }), (error: unknown) => {
    assert.ok(error instanceof VoiceError)
    assert.deepEqual(error.failure, {
      kind: 'network',
      code: 'timeout',
      message: 'The voice service timed out',
    })
    return true
  })
  // 被界面中止：抛出的不是 VoiceError，调用方据此区分
  const controller = new AbortController()
  const pending = requestSpeech({ ...base, signal: controller.signal })
  controller.abort()
  await assert.rejects(pending, (error: unknown) => !(error instanceof VoiceError))
  const already = new AbortController()
  already.abort()
  await assert.rejects(
    requestSpeech({ ...base, signal: already.signal }),
    (error: unknown) => !(error instanceof VoiceError)
  )
})

const setup = async () => {
  const store = new VoiceStore(await tmp())
  const cache = new SpeechCache(await tmp())
  await store.save({ id: 'v1', name: '声音', transcript: '你好' }, wav(1))
  return { store, cache }
}

test('synthesizeSpeech caches results: a replay makes no network call', async () => {
  const { store, cache } = await setup()
  const service = fakeService(audio)
  const deps = {
    store,
    cache,
    url: 'https://voice.test/v1/tts',
    getKey: () => 'jx-secret',
    fetch: service.fetch,
  }
  const first = await synthesizeSpeech({ voiceId: 'v1', text: '今天天气真好。', speed: 1 }, deps)
  assert.ok(first.ok && !first.cached)
  // 缓存写入不挡住返回：等它落盘（缓存的操作排成一队）
  await cache.size()
  const again = await synthesizeSpeech({ voiceId: 'v1', text: '今天天气真好。', speed: 1 }, deps)
  assert.ok(again.ok && again.cached)
  assert.deepEqual(again.ok && [...again.bytes], [0x49, 0x44, 0x33, 4, 0, 0])
  assert.equal(service.calls.length, 1)

  // 文字、语速不同，或换了录音、改了录音里的话：都要重新合成
  await synthesizeSpeech({ voiceId: 'v1', text: '今天天气真好！', speed: 1 }, deps)
  await synthesizeSpeech({ voiceId: 'v1', text: '今天天气真好。', speed: 1.1 }, deps)
  assert.equal(service.calls.length, 3)
  await store.save({ id: 'v1', name: '声音', transcript: '改过的话' })
  await synthesizeSpeech({ voiceId: 'v1', text: '今天天气真好。', speed: 1 }, deps)
  assert.equal(service.calls.length, 4)
  await store.save({ id: 'v1', name: '声音', transcript: '改过的话' }, wav(1, 3))
  await synthesizeSpeech({ voiceId: 'v1', text: '今天天气真好。', speed: 1 }, deps)
  assert.equal(service.calls.length, 5)

  // 命中缓存时连密钥都不需要
  await cache.size()
  const offline = await synthesizeSpeech(
    { voiceId: 'v1', text: '今天天气真好。', speed: 1 },
    { ...deps, getKey: () => null }
  )
  assert.ok(offline.ok && offline.cached)
})

test('synthesizeSpeech validates the request and reports failures without throwing', async () => {
  const { store, cache } = await setup()
  const service = fakeService(() => errorResponse(429, 'quota_exceeded'))
  const deps = {
    store,
    cache,
    url: 'https://voice.test/v1/tts',
    getKey: () => 'jx-secret' as string | null,
    fetch: service.fetch,
  }
  const invalid = [
    null,
    {},
    { voiceId: '../x', text: '好。', speed: 1 },
    { voiceId: 'v1', text: '   ', speed: 1 },
    { voiceId: 'v1', text: 42, speed: 1 },
    { voiceId: 'v1', text: '字'.repeat(601), speed: 1 },
  ]
  for (const input of invalid) {
    assert.equal(failureOf(await synthesizeSpeech(input, deps))?.code, 'invalid_request')
  }
  assert.equal(
    failureOf(await synthesizeSpeech({ voiceId: 'gone', text: '好。', speed: 1 }, deps))?.code,
    'voice_missing'
  )
  assert.equal(service.calls.length, 0)

  // 没有密钥：按 401 处理，不发请求
  assert.deepEqual(
    failureOf(
      await synthesizeSpeech(
        { voiceId: 'v1', text: '好。', speed: 1 },
        { ...deps, getKey: () => null }
      )
    ),
    { kind: 'http', status: 401, code: 'unauthorized', message: 'No key' }
  )
  assert.equal(service.calls.length, 0)

  // 服务端的错误原样带回，失败的结果不进缓存
  const failed = await synthesizeSpeech({ voiceId: 'v1', text: '好。', speed: 1 }, deps)
  assert.deepEqual(failureOf(failed), {
    kind: 'http',
    status: 429,
    code: 'quota_exceeded',
    message: 'quota_exceeded message',
  })
  await synthesizeSpeech({ voiceId: 'v1', text: '好。', speed: 1 }, deps)
  assert.equal(service.calls.length, 2)

  // 语速超出范围时收进范围再请求
  const ok = fakeService(audio)
  await synthesizeSpeech({ voiceId: 'v1', text: '好。', speed: 9 }, { ...deps, fetch: ok.fetch })
  assert.ok(
    Buffer.from(ok.calls[0].init.body as Uint8Array)
      .toString('utf8')
      .includes('\r\n\r\n2.00\r\n')
  )

  // 中止：结果标明 aborted
  const controller = new AbortController()
  const hanging = synthesizeSpeech(
    { voiceId: 'v1', text: '另一句。', speed: 1 },
    {
      ...deps,
      fetch: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    },
    controller.signal
  )
  setTimeout(() => controller.abort(), 10)
  const aborted = await hanging
  assert.ok(!aborted.ok && aborted.aborted === true)
})

test('audio that is not mp3 is returned but never cached', async () => {
  const { store, cache } = await setup()
  const service = fakeService(
    () =>
      new Response(Uint8Array.from([1, 2, 3, 4, 5]), {
        status: 200,
        headers: { 'content-type': 'audio/mpeg' },
      })
  )
  const deps = {
    store,
    cache,
    url: 'https://voice.test/v1/tts',
    getKey: () => 'jx-secret',
    fetch: service.fetch,
  }
  const request = { voiceId: 'v1', text: '好。', speed: 1 }
  assert.ok((await synthesizeSpeech(request, deps)).ok)
  await cache.size()
  assert.ok((await synthesizeSpeech(request, deps)).ok)
  assert.equal(service.calls.length, 2)
  assert.equal(await cache.size(), 0)
})

test('evictSpeech drops the cached audio of one request', async () => {
  const { store, cache } = await setup()
  const service = fakeService(audio)
  const deps = {
    store,
    cache,
    url: 'https://voice.test/v1/tts',
    getKey: () => 'jx-secret',
    fetch: service.fetch,
  }
  const request = { voiceId: 'v1', text: '好。', speed: 1 }
  const other = { voiceId: 'v1', text: '再见。', speed: 1 }
  await synthesizeSpeech(request, deps)
  await synthesizeSpeech(other, deps)
  await cache.size()
  // 解码失败的那一句下次重新合成，别的句子照旧命中缓存
  await evictSpeech(request, { store, cache })
  assert.ok((await synthesizeSpeech(other, deps)).ok)
  assert.equal(service.calls.length, 2)
  const again = await synthesizeSpeech(request, deps)
  assert.ok(again.ok && !again.cached)
  assert.equal(service.calls.length, 3)
  // 不合法的请求与不存在的声音：什么也不做
  await evictSpeech({ voiceId: '../x', text: '好。' }, { store, cache })
  await evictSpeech({ voiceId: 'gone', text: '好。' }, { store, cache })
})

test('deleting a voice also deletes the sentences it has read', async () => {
  const { store, cache } = await setup()
  await store.save({ id: 'v2', name: '另一个', transcript: '' }, wav(1, 5))
  const service = fakeService(audio)
  const deps = {
    store,
    cache,
    url: 'https://voice.test/v1/tts',
    getKey: () => 'jx-secret',
    fetch: service.fetch,
  }
  await synthesizeSpeech({ voiceId: 'v1', text: '好。', speed: 1 }, deps)
  await synthesizeSpeech({ voiceId: 'v1', text: '再见。', speed: 1.1 }, deps)
  await synthesizeSpeech({ voiceId: 'v2', text: '好。', speed: 1 }, deps)
  await cache.size()
  assert.equal(await cache.size(), 18)
  await deleteVoice('v1', { store, cache })
  assert.equal(await store.get('v1'), null)
  // 只剩另一个声音读过的那一句
  assert.equal(await cache.size(), 6)
  const kept = await synthesizeSpeech({ voiceId: 'v2', text: '好。', speed: 1 }, deps)
  assert.ok(kept.ok && kept.cached)
  // 附带的声音不能删除：缓存也不动
  const builtin = {
    loadClip: async () => wav(1, 5),
    delete: async () => {
      throw new Error('Built-in voices are read-only')
    },
  }
  await assert.rejects(deleteVoice('v2', { store: builtin, cache }), /read-only/)
  assert.equal(await cache.size(), 6)
})
