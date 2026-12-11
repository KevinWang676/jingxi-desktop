import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ConfigStore, normalizeBaseUrl, sanitizeConfig, type Cipher } from '../desktop/config.ts'

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'chat-config-'))

/** 可逆的假加密：足以验证密钥不会以明文落盘 */
const cipher = (available = true): Cipher => ({
  available: () => available,
  encrypt: (value) => Buffer.from(`enc:${[...value].reverse().join('')}`),
  decrypt: (value) => {
    const text = value.toString()
    if (!text.startsWith('enc:')) {
      throw new Error('bad ciphertext')
    }
    return [...text.slice(4)].reverse().join('')
  },
})

const provider = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: 'Local',
  baseUrl: 'http://localhost:11434/v1/',
  model: 'qwen3',
  reasoningModel: '',
  vision: false,
  ...extra,
})

test('normalizeBaseUrl trims slashes and a pasted endpoint path', () => {
  assert.equal(normalizeBaseUrl(' https://api.example.com/v1/ '), 'https://api.example.com/v1')
  assert.equal(
    normalizeBaseUrl('https://api.example.com/v1/chat/completions'),
    'https://api.example.com/v1'
  )
  assert.equal(normalizeBaseUrl('http://localhost:11434/v1'), 'http://localhost:11434/v1')
  assert.equal(normalizeBaseUrl('ftp://example.com'), '')
  assert.equal(normalizeBaseUrl('https://user:pw@example.com/v1'), '')
  assert.equal(normalizeBaseUrl('not a url'), '')
  assert.equal(normalizeBaseUrl(undefined), '')
})

test('sanitizeConfig drops invalid entries and normalizes the rest', () => {
  const config = sanitizeConfig({
    providers: [
      provider('p-1'),
      provider('p-1', { name: 'duplicate id' }),
      provider('Bad ID!'),
      provider('p-2', { baseUrl: 'javascript:alert(1)' }),
      provider('p-3', { model: '   ' }),
      provider('p-4', { name: '', vision: 'yes', reasoningModel: 42 }),
      // 内置服务的 ID 不能被自定义服务占用
      provider('jingxi', { name: 'fake builtin' }),
      null,
      'junk',
    ],
    search: { backend: 'searxng', url: 'http://localhost:8080/search' },
  })
  assert.deepEqual(
    config.providers.map((item) => item.id),
    ['p-1', 'p-4']
  )
  assert.equal(config.providers[0].baseUrl, 'http://localhost:11434/v1')
  assert.deepEqual(config.providers[1], {
    id: 'p-4',
    name: 'qwen3',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen3',
    reasoningModel: '',
    vision: false,
  })
  assert.deepEqual(config.search, { backend: 'searxng', url: 'http://localhost:8080' })
  assert.deepEqual(sanitizeConfig({ search: { backend: 'evil', url: 'http://x' } }).search, {
    backend: 'none',
    url: '',
  })
  assert.deepEqual(sanitizeConfig({ search: { backend: 'tavily', url: 'http://x' } }).search, {
    backend: 'tavily',
    url: '',
  })
  // 没有保存过搜索设置：默认鲸喜搜索；明确关闭的保持关闭
  assert.deepEqual(sanitizeConfig(null), { providers: [], search: { backend: 'jingxi', url: '' } })
  assert.deepEqual(sanitizeConfig({ search: { backend: 'none' } }).search, {
    backend: 'none',
    url: '',
  })
  assert.deepEqual(sanitizeConfig({ search: { backend: 'jingxi', url: 'http://x' } }).search, {
    backend: 'jingxi',
    url: '',
  })
})

test('config and secrets persist; secrets are encrypted on disk', async () => {
  const dir = await tmp()
  const store = new ConfigStore(dir, cipher())
  await store.setConfig({ providers: [provider('p-1')], search: { backend: 'tavily', url: '' } })
  await store.setSecret('provider:p-1', ' sk-local-123 ')
  await store.setSecret('search', 'tvly-456')
  await store.setSecret('jingxi', 'sk-jingxi')

  const raw = await fs.readFile(path.join(dir, 'secrets.json'), 'utf8')
  assert.doesNotMatch(raw, /sk-local-123|tvly-456|sk-jingxi/)

  const reopened = new ConfigStore(dir, cipher())
  assert.equal(reopened.getProvider('p-1')?.model, 'qwen3')
  assert.equal(reopened.getSecret('provider:p-1'), 'sk-local-123')
  assert.equal(reopened.getSecret('search'), 'tvly-456')
  assert.equal(reopened.getSecret('jingxi'), 'sk-jingxi')
  assert.deepEqual(reopened.secretNames().sort(), ['jingxi', 'provider:p-1', 'search'])
})

test('removing a provider removes its secret; clearing all secrets removes the file', async () => {
  const dir = await tmp()
  const store = new ConfigStore(dir, cipher())
  await store.setConfig({ providers: [provider('p-1'), provider('p-2')] })
  await store.setSecret('provider:p-1', 'one')
  await store.setSecret('provider:p-2', 'two')
  await store.setConfig({ providers: [provider('p-2')] })
  assert.equal(store.getSecret('provider:p-1'), null)
  assert.equal(new ConfigStore(dir, cipher()).getSecret('provider:p-1'), null)
  assert.equal(new ConfigStore(dir, cipher()).getSecret('provider:p-2'), 'two')
  await store.setSecret('provider:p-2', '')
  await assert.rejects(fs.stat(path.join(dir, 'secrets.json')))
  await assert.rejects(store.setSecret('../../etc/passwd', 'x'), /Invalid secret name/)
  await assert.rejects(store.setSecret('provider:BAD ID', 'x'), /Invalid secret name/)
})

test('old DeepSeek keys are dropped; undecryptable entries and broken files are handled', async () => {
  const dir = await tmp()
  // 早期版本保存的 DeepSeek Key（单独的 apiKey 字段或 deepseek 名称）不再使用
  await fs.writeFile(
    path.join(dir, 'secrets.json'),
    JSON.stringify({
      encrypted: true,
      apiKey: cipher().encrypt('sk-old').toString('base64'),
      keys: { deepseek: cipher().encrypt('sk-old-2').toString('base64') },
    })
  )
  const legacy = new ConfigStore(dir, cipher())
  assert.deepEqual(legacy.secretNames(), [])
  await legacy.setSecret('jingxi', 'k')
  assert.doesNotMatch(await fs.readFile(path.join(dir, 'secrets.json'), 'utf8'), /deepseek|apiKey/)
  await assert.rejects(legacy.setSecret('deepseek', 'x'), /Invalid secret name/)

  await fs.writeFile(
    path.join(dir, 'secrets.json'),
    JSON.stringify({
      encrypted: true,
      keys: {
        search: Buffer.from('garbage').toString('base64'),
        jingxi: cipher().encrypt('ok').toString('base64'),
      },
    })
  )
  const partial = new ConfigStore(dir, cipher())
  assert.equal(partial.getSecret('search'), null)
  assert.equal(partial.getSecret('jingxi'), 'ok')

  await fs.writeFile(path.join(dir, 'secrets.json'), '{not json')
  await fs.writeFile(path.join(dir, 'config.json'), '{not json')
  const broken = new ConfigStore(dir, cipher())
  assert.deepEqual(broken.secretNames(), [])
  assert.deepEqual(broken.getConfig().providers, [])
  assert.equal(broken.getConfig().search.backend, 'jingxi')
})

test('without OS encryption secrets stay in memory and never reach the disk in plain text', async () => {
  const dir = await tmp()
  const store = new ConfigStore(dir, cipher(false))
  await store.setSecret('search', 'plain-key')
  assert.equal(store.getSecret('search'), 'plain-key')
  const file = await fs.readFile(path.join(dir, 'secrets.json'), 'utf8').catch(() => '')
  assert.ok(!file.includes('plain-key'))
  assert.equal(new ConfigStore(dir, cipher(false)).getSecret('search'), null)
})

test('a plain-text secrets file left by an older version is still read, then rewritten encrypted', async () => {
  const dir = await tmp()
  await fs.writeFile(
    path.join(dir, 'secrets.json'),
    JSON.stringify({ encrypted: false, keys: { search: 'old-plain' } })
  )
  const store = new ConfigStore(dir, cipher(true))
  assert.equal(store.getSecret('search'), 'old-plain')
  await store.setSecret('jingxi', 'jx-new')
  const file = await fs.readFile(path.join(dir, 'secrets.json'), 'utf8')
  assert.ok(!file.includes('old-plain') && JSON.parse(file).encrypted === true)
})
