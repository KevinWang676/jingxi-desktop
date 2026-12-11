import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ApiError } from '../src/services/api/client.ts'
import {
  classifyApiError,
  classifyStatus,
  isContentFiltered,
  isOverloaded,
  readErrorCode,
} from '../src/services/api/errors.ts'
import {
  formatResetTime,
  modelUsageRatio,
  parseKeyInfo,
  usageRatio,
} from '../src/services/api/key.ts'

test('edge error codes map to their own conditions', () => {
  assert.equal(classifyStatus(401, 'unauthorized'), 'unauthorized')
  assert.equal(classifyStatus(403, 'key_disabled'), 'keyDisabled')
  assert.equal(classifyStatus(429, 'quota_exceeded'), 'quotaExceeded')
  assert.equal(classifyStatus(429, 'rate_limited'), 'rateLimited')
  assert.equal(classifyStatus(503, 'busy'), 'serverBusy')
  assert.equal(classifyStatus(502, 'model_unavailable'), 'serverBusy')
  assert.equal(classifyStatus(503, 'voice_unavailable'), 'serverBusy')
  // 没有代码（其他模型服务）时按状态码
  assert.equal(classifyStatus(401), 'unauthorized')
  assert.equal(classifyStatus(403), 'unauthorized')
  assert.equal(classifyStatus(402), 'insufficientBalance')
  assert.equal(classifyStatus(413), 'tooLarge')
  assert.equal(classifyStatus(429), 'rateLimited')
  assert.equal(classifyStatus(500), 'serverBusy')
  assert.equal(classifyStatus(400), 'other')
  assert.equal(classifyStatus(undefined), 'other')
  // 不认识的代码不影响按状态码归类
  assert.equal(classifyStatus(429, 'something_new'), 'rateLimited')

  const error = (status: number, code?: string, retryAfter?: number) =>
    new ApiError('http', 'message', status, retryAfter, code)
  assert.equal(classifyApiError(error(429, 'quota_exceeded')), 'quotaExceeded')
  assert.equal(classifyApiError(error(403, 'key_disabled')), 'keyDisabled')
  assert.equal(classifyApiError(new ApiError('network', 'offline')), 'network')
  assert.equal(
    classifyApiError(new ApiError('stream', 'x', undefined, undefined, 'busy')),
    'serverBusy'
  )
  assert.equal(classifyApiError(new Error('boom')), 'other')

  // 限流与满载稍等即可重试；当日额度用完也是 429，但等多久都不会好
  assert.equal(isOverloaded(error(429, 'rate_limited', 3)), true)
  assert.equal(isOverloaded(error(429)), true)
  assert.equal(isOverloaded(error(503, 'busy')), true)
  assert.equal(isOverloaded(error(429, 'quota_exceeded')), false)
  assert.equal(isOverloaded(error(401, 'unauthorized')), false)
  // 全站当日用量到顶：等多久都不会好，不自动重试
  assert.equal(classifyStatus(503, 'daily_capacity'), 'dailyCapacity')
  assert.equal(isOverloaded(error(503, 'daily_capacity')), false)
  // 内容审核：鲸喜接口的代码，以及直接接入的模型服务自己的代码
  assert.equal(classifyStatus(400, 'content_filtered'), 'contentFiltered')
  assert.equal(classifyStatus(400, 'data_inspection_failed'), 'contentFiltered')
  assert.equal(isContentFiltered(error(400, 'content_filtered')), true)
  assert.equal(
    isContentFiltered(new ApiError('stream', 'x', undefined, undefined, 'content_filtered')),
    true
  )
  assert.equal(isContentFiltered(error(400)), false)
  // 鲸喜接口答 401 却没有错误代码（被 Cloudflare 或代理拦下）：按连不上处理，不是密钥的问题
  assert.equal(classifyStatus(401, 'edge_blocked'), 'network')
})

test('readErrorCode takes only string codes from a JSON error body', () => {
  assert.equal(
    readErrorCode('{"error": {"code": "unauthorized", "message": "Invalid access key"}}'),
    'unauthorized'
  )
  assert.equal(readErrorCode('{"error":{"code":429,"message":"slow down"}}'), undefined)
  assert.equal(readErrorCode('{"error":"plain"}'), undefined)
  assert.equal(readErrorCode('{"error":{"code":"<script>"}}'), undefined)
  assert.equal(readErrorCode('<html>502</html>'), undefined)
  assert.equal(readErrorCode(''), undefined)
})

test('parseKeyInfo reads the /v1/key response', () => {
  const info = parseKeyInfo({
    id: 'k_example01',
    kind: 'jx',
    usage: { model: 12, voice_chars: 2500, search: 3 },
    limits: { model: 600, voice_chars: 20000, search: 300 },
    reset_at: '2026-12-06T00:00:00+08:00',
    services: { model: true, voice: false, search: true },
    notice: { id: 'n1', text: '模型将于 12 月 10 日更换', url: 'https://jingxiriji.com/news/1' },
  })
  assert.deepEqual(info, {
    id: 'k_example01',
    kind: 'jx',
    usage: { model: 12, modelTokens: 0, voiceChars: 2500, search: 3 },
    limits: { model: 600, modelTokens: 0, voiceChars: 20000, search: 300 },
    resetAt: Date.parse('2026-12-06T00:00:00+08:00'),
    services: { model: true, voice: false, search: true },
    notice: { id: 'n1', text: '模型将于 12 月 10 日更换', url: 'https://jingxiriji.com/news/1' },
  })
  // 旧版入口没有 token 额度：对话只看请求数
  assert.equal(info && modelUsageRatio(info), 12 / 600)
  // 按 token 计费的入口：取请求数与 token 数中用得更多的那项
  const metered = parseKeyInfo({
    id: 'k_example01',
    usage: { model: 30, model_tokens: 1_500_000 },
    limits: { model: 600, model_tokens: 2_000_000, voice_chars: 20000, search: 300 },
  })
  assert.equal(metered?.usage.modelTokens, 1_500_000)
  assert.equal(metered && modelUsageRatio(metered), 0.75)
  // 管理员发放的旧密钥：不限量，没有通知
  const office = parseKeyInfo({
    id: 'ops-01',
    kind: 'office',
    usage: { model: 1 },
    limits: null,
    notice: null,
  })
  assert.equal(office?.kind, 'office')
  assert.equal(office?.limits, null)
  assert.equal(office?.resetAt, null)
  assert.deepEqual(office?.usage, { model: 1, modelTokens: 0, voiceChars: 0, search: 0 })
  assert.deepEqual(office?.services, { model: true, voice: true, search: true })
  // 通知里的链接只接受 https
  const notice = parseKeyInfo({
    id: 'k',
    usage: {},
    notice: { id: 'n', text: 't', url: 'javascript:alert(1)' },
  })?.notice
  assert.deepEqual(notice, { id: 'n', text: 't', url: '' })
  assert.equal(parseKeyInfo({ error: { code: 'unauthorized' } }), null)
  assert.equal(parseKeyInfo(null), null)
  assert.equal(parseKeyInfo('ok'), null)

  assert.equal(usageRatio(300, 600), 0.5)
  assert.equal(usageRatio(900, 600), 1)
  assert.equal(usageRatio(5, undefined), null)
  assert.equal(usageRatio(5, 0), null)
})

test('formatResetTime tells when the allowance comes back, in local time', () => {
  const now = new Date(2026, 11, 5, 21, 30).getTime()
  const tomorrow = new Date(2026, 11, 6, 0, 0).getTime()
  assert.equal(formatResetTime(tomorrow, now, true), '明天 0 点')
  assert.equal(formatResetTime(tomorrow, now, false), 'tomorrow at midnight')
  // 别的时区里，北京时间 0 点是当地的另一个钟点
  assert.equal(formatResetTime(new Date(2026, 11, 5, 23, 0).getTime(), now, true), '今天 23:00')
  assert.equal(formatResetTime(new Date(2026, 11, 6, 8, 0).getTime(), now, true), '明天 08:00')
  assert.equal(
    formatResetTime(new Date(2026, 11, 8, 0, 0).getTime(), now, true),
    '12 月 8 日 00:00'
  )
  // 没有给出重置时间，或时间已过：按每天 0 点说
  assert.equal(formatResetTime(null, now, true), '明天 0 点')
  assert.equal(formatResetTime(now - 1000, now, true), '明天 0 点')
})
