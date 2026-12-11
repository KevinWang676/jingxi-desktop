import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { BUILTIN_API_ORIGIN, BUILTIN_PROVIDER, maskKey } from '../desktop/builtin.ts'
import { ConfigStore, normalizeBaseUrl, type AppConfig, type Cipher } from '../desktop/config.ts'
import { findKeyLink, parseKeyLink } from '../desktop/deeplink.ts'
import { checkKeyFormat } from '../src/components/onboarding/keyFormat.ts'
import {
  expectedOrigin,
  isPinnedTo,
  originOf,
  resolveSearch,
  resolveTarget,
  type TargetDeps,
} from '../desktop/pinning.ts'

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'chat-pin-'))

const cipher: Cipher = {
  available: () => true,
  encrypt: (value) => Buffer.from(`enc:${value}`),
  decrypt: (value) => value.toString().slice(4),
}

const provider = (id: string, baseUrl: string) => ({
  id,
  name: id,
  baseUrl,
  model: 'm',
  reasoningModel: '',
  vision: false,
})

const config = (extra: Partial<AppConfig> = {}): AppConfig => ({
  providers: [provider('p-1', 'https://api.example.com/v1')],
  search: { backend: 'searxng', url: 'https://search.example.org' },
  ...extra,
})

const KEY = `jx-${'a3F9'.repeat(10)}`

test('originOf accepts only http(s) addresses', () => {
  assert.equal(originOf('https://api.example.com/v1/chat'), 'https://api.example.com')
  assert.equal(originOf('http://localhost:11434/v1'), 'http://localhost:11434')
  assert.equal(originOf('ftp://example.com'), null)
  assert.equal(originOf('not a url'), null)
  assert.equal(originOf(undefined), null)
})

test('each secret belongs to exactly one origin under the saved config', () => {
  const saved = config()
  assert.equal(expectedOrigin('jingxi', saved, BUILTIN_API_ORIGIN), BUILTIN_API_ORIGIN)
  assert.equal(expectedOrigin('provider:p-1', saved, BUILTIN_API_ORIGIN), 'https://api.example.com')
  assert.equal(expectedOrigin('provider:gone', saved, BUILTIN_API_ORIGIN), null)
  assert.equal(expectedOrigin('search', saved, BUILTIN_API_ORIGIN), 'https://search.example.org')
  assert.equal(
    expectedOrigin('search', config({ search: { backend: 'tavily', url: '' } }), ''),
    'https://api.tavily.com'
  )
  assert.equal(
    expectedOrigin('search', config({ search: { backend: 'bocha', url: '' } }), ''),
    'https://api.bochaai.com'
  )
  // 鲸喜搜索用的是鲸喜密钥，不是 search 这一把
  assert.equal(
    expectedOrigin('search', config({ search: { backend: 'jingxi', url: '' } }), ''),
    null
  )

  assert.equal(isPinnedTo('https://api.example.com', 'https://api.example.com/v1/models'), true)
  assert.equal(isPinnedTo('https://api.example.com', 'https://api.example.com.evil.net/v1'), false)
  assert.equal(isPinnedTo('https://api.example.com', 'http://api.example.com/v1'), false)
  assert.equal(isPinnedTo('https://api.example.com', 'https://api.example.com:8443/v1'), false)
  assert.equal(isPinnedTo(null, 'https://api.example.com/v1'), false)
  assert.equal(isPinnedTo('', 'https://api.example.com/v1'), false)
})

/** 一个只认「保存时所属的源」的密钥库 */
const deps = (): TargetDeps & { builtinOrigin: string } => {
  const pins: Record<string, [string, string]> = {
    jingxi: [BUILTIN_API_ORIGIN, 'jx-saved'],
    'provider:p-1': ['https://api.example.com', 'sk-saved'],
    search: ['https://search.example.org', 'search-saved'],
  }
  return {
    builtinBaseUrl: BUILTIN_PROVIDER.baseUrl,
    builtinOrigin: BUILTIN_API_ORIGIN,
    getProvider: (id) => config().providers.find((item) => item.id === id),
    secretFor: (name, url) => (pins[name] && isPinnedTo(pins[name][0], url) ? pins[name][1] : null),
    normalizeBaseUrl,
  }
}

test('a saved secret never travels to a base URL the page supplies', () => {
  // 已保存的服务：地址与密钥都取自配置
  assert.deepEqual(resolveTarget('jingxi', deps()), {
    baseUrl: `${BUILTIN_API_ORIGIN}/v1`,
    apiKey: 'jx-saved',
  })
  assert.deepEqual(resolveTarget('p-1', deps()), {
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-saved',
  })
  assert.equal(resolveTarget('p-unknown', deps()), null)

  // 攻击：草稿地址指向别处，却要求沿用已保存的 Key
  assert.deepEqual(
    resolveTarget({ baseUrl: 'https://evil.example.net/v1', keyOf: 'p-1' }, deps()),
    {
      baseUrl: 'https://evil.example.net/v1',
      apiKey: null,
    }
  )
  // 同一主机的不同路径仍可沿用（用户只是改了路径）
  assert.deepEqual(
    resolveTarget({ baseUrl: 'https://api.example.com/v2/', keyOf: 'p-1' }, deps()),
    {
      baseUrl: 'https://api.example.com/v2',
      apiKey: 'sk-saved',
    }
  )
  // 鲸喜密钥不能借 keyOf 取出，也不能发往别的地址
  assert.equal(
    resolveTarget({ baseUrl: 'https://evil.example.net/v1', keyOf: 'jingxi' }, deps())?.apiKey,
    null
  )
  assert.equal(
    resolveTarget({ baseUrl: `${BUILTIN_API_ORIGIN}/v1`, keyOf: 'jingxi' }, deps())?.apiKey,
    null
  )

  // 用户刚输入、尚未保存的密钥可以用于「测试连接」
  assert.deepEqual(
    resolveTarget({ baseUrl: 'https://new.example.com/v1', apiKey: ' sk-typed ' }, deps()),
    { baseUrl: 'https://new.example.com/v1', apiKey: 'sk-typed' }
  )
  // 明确给了空的 Key：不带密钥，也不回退到已保存的
  assert.equal(
    resolveTarget({ baseUrl: 'https://api.example.com/v1', apiKey: '', keyOf: 'p-1' }, deps())
      ?.apiKey,
    null
  )
  // 待验证的鲸喜密钥只发往鲸喜的地址
  assert.deepEqual(resolveTarget({ builtinKey: ' jx-new ' }, deps()), {
    baseUrl: `${BUILTIN_API_ORIGIN}/v1`,
    apiKey: 'jx-new',
  })
  assert.equal(resolveTarget({ builtinKey: '' }, deps()), null)
  assert.equal(resolveTarget({ baseUrl: 'javascript:alert(1)' }, deps()), null)
  assert.equal(resolveTarget(null, deps()), null)
  assert.equal(resolveTarget(undefined, deps()), null)
})

test('search secrets stay with the search backend they were saved for', () => {
  const saved = config().search
  assert.deepEqual(resolveSearch(saved, undefined, deps()), {
    backend: 'searxng',
    url: 'https://search.example.org',
    apiKey: 'search-saved',
  })
  // 攻击：测试用的配置把地址换到别处，想带走已保存的搜索 Key
  assert.deepEqual(
    resolveSearch(saved, { backend: 'searxng', url: 'https://evil.example.net' }, deps()),
    { backend: 'searxng', url: 'https://evil.example.net', apiKey: null }
  )
  // 换成固定地址的第三方后端：已保存的 Key 属于 SearXNG，不会发给它
  assert.equal(resolveSearch(saved, { backend: 'tavily' }, deps()).apiKey, null)
  // 亲手输入的 Key 可以用于测试
  assert.equal(
    resolveSearch(saved, { backend: 'tavily', apiKey: 'tvly-typed' }, deps()).apiKey,
    'tvly-typed'
  )
  // 鲸喜搜索用鲸喜密钥，只发往鲸喜的地址
  assert.deepEqual(
    resolveSearch(saved, { backend: 'jingxi', url: 'https://evil.example.net' }, deps()),
    {
      backend: 'jingxi',
      url: BUILTIN_API_ORIGIN,
      apiKey: 'jx-saved',
    }
  )
  assert.deepEqual(resolveSearch(saved, { backend: 'bogus' }, deps()), {
    backend: 'none',
    url: '',
    apiKey: null,
  })
})

test('ConfigStore pins secrets to the host they were saved for', async () => {
  const dir = await tmp()
  const store = new ConfigStore(dir, cipher)
  await store.setConfig(config())
  await store.setSecret('provider:p-1', 'sk-one')
  await store.setSecret('search', 'search-key')
  await store.setSecret('jingxi', KEY)

  assert.equal(
    store.secretFor('provider:p-1', 'https://api.example.com/v1/chat/completions'),
    'sk-one'
  )
  assert.equal(store.secretFor('provider:p-1', 'https://evil.example.net/v1'), null)
  assert.equal(store.secretFor('search', 'https://search.example.org/search'), 'search-key')
  assert.equal(store.secretFor('search', 'https://api.tavily.com/search'), null)
  assert.equal(store.secretFor('jingxi', `${BUILTIN_API_ORIGIN}/v1/key`), KEY)
  assert.equal(store.secretFor('jingxi', 'https://other.example.com/v1'), null)
  assert.equal(store.secretFor('provider:none', 'https://api.example.com/v1'), null)

  // 绑定随密钥一起落盘，重新打开后仍然有效
  const reopened = new ConfigStore(dir, cipher)
  assert.equal(reopened.secretFor('provider:p-1', 'https://api.example.com/v1'), 'sk-one')
  assert.equal(reopened.secretFor('provider:p-1', 'https://evil.example.net/v1'), null)

  // 攻击：界面把服务的地址改到别的主机——原来的密钥随之清除，而不是跟过去
  await reopened.setConfig(config({ providers: [provider('p-1', 'https://evil.example.net/v1')] }))
  assert.equal(reopened.secretFor('provider:p-1', 'https://evil.example.net/v1'), null)
  assert.equal(reopened.getSecret('provider:p-1'), null)
  assert.deepEqual(reopened.secretNames().sort(), ['jingxi', 'search'])
  // 同一主机内改路径不影响
  await reopened.setConfig(config({ providers: [provider('p-1', 'https://evil.example.net/v2')] }))
  await reopened.setSecret('provider:p-1', 'sk-two')
  await reopened.setConfig(config({ providers: [provider('p-1', 'https://evil.example.net/v3')] }))
  assert.equal(reopened.secretFor('provider:p-1', 'https://evil.example.net/v3'), 'sk-two')
  // 搜索后端换了：原来的搜索 Key 清除
  await reopened.setConfig(config({ search: { backend: 'tavily', url: '' } }))
  assert.equal(reopened.getSecret('search'), null)
})

test('secrets saved by an older version are pinned to the config found at first load', async () => {
  const dir = await tmp()
  await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify(config()))
  await fs.writeFile(
    path.join(dir, 'secrets.json'),
    JSON.stringify({
      encrypted: true,
      keys: {
        'provider:p-1': cipher.encrypt('sk-legacy').toString('base64'),
        jingxi: cipher.encrypt('office-key').toString('base64'),
      },
    })
  )
  const store = new ConfigStore(dir, cipher)
  assert.equal(store.secretFor('provider:p-1', 'https://api.example.com/v1'), 'sk-legacy')
  assert.equal(store.secretFor('provider:p-1', 'https://evil.example.net/v1'), null)
  // 旧的管理员密钥同样只发往鲸喜现在的地址
  assert.equal(store.secretFor('jingxi', `${BUILTIN_API_ORIGIN}/v1`), 'office-key')
  // 开发时指向本机模拟服务：密钥跟着配置的鲸喜地址走，不会发往正式地址以外的任何别处
  const local = new ConfigStore(dir, cipher, undefined, 'http://127.0.0.1:9999')
  assert.equal(local.secretFor('jingxi', 'http://127.0.0.1:9999/v1/key'), 'office-key')
  assert.equal(local.secretFor('jingxi', `${BUILTIN_API_ORIGIN}/v1`), null)
})

test('jingxi:// key links are parsed strictly and keys are masked for display', () => {
  assert.equal(parseKeyLink(`jingxi://key/${KEY}`), KEY)
  assert.equal(parseKeyLink(`jingxi://key/${KEY}/`), KEY)
  assert.equal(parseKeyLink(`jingxi://key/${KEY}x`), null)
  assert.equal(parseKeyLink('jingxi://key/jx-short'), null)
  assert.equal(parseKeyLink(`jingxi://other/${KEY}`), null)
  assert.equal(parseKeyLink(`https://key/${KEY}`), null)
  assert.equal(parseKeyLink(`jingxi://key/${KEY}?next=https://evil.example.net`), KEY)
  assert.equal(parseKeyLink(42), null)
  assert.equal(parseKeyLink(`jingxi://key/${'a'.repeat(400)}`), null)
  assert.equal(findKeyLink(['/path/to/app', '--flag', `jingxi://key/${KEY}`]), KEY)
  assert.equal(findKeyLink(['/path/to/app', '.']), null)
  assert.equal(maskKey(KEY), 'jx-a3F9…a3F9')
  assert.equal(maskKey(KEY).includes(KEY.slice(8, 30)), false)
  assert.equal(maskKey('short'), 'sho…')
})

test('keys that are clearly not keys are caught before a round trip to the server', () => {
  const good = 'jx-' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0'
  assert.equal(checkKeyFormat(good), null)
  assert.equal(checkKeyFormat(`  ${good}\n`), null)
  // 更早由管理员发放的密钥格式不同，照常送去验证
  assert.equal(checkKeyFormat('sk-admin-2f9c81d0e4b7'), null)
  assert.equal(checkKeyFormat('A1b2C3d4E5f6G7h8I9j0'), null)
  // 明显不对的：网址、带空格或中文、太短
  assert.equal(checkKeyFormat('https://jingxi.example.com/key'), 'keyFormatNotJx')
  assert.equal(checkKeyFormat('www.example.com'), 'keyFormatNotJx')
  assert.equal(checkKeyFormat('my key is here'), 'keyFormatNotJx')
  assert.equal(checkKeyFormat('鲸喜密钥'), 'keyFormatNotJx')
  assert.equal(checkKeyFormat('abc123'), 'keyFormatNotJx')
  // jx- 开头却对不上：没复制完整，或多带了字
  assert.equal(checkKeyFormat(good.slice(0, 30)), 'keyFormatIncomplete')
  assert.equal(checkKeyFormat(`${good}x`), 'keyFormatIncomplete')
  assert.equal(checkKeyFormat(''), null)
})
