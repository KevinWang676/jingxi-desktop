import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  assertPublicUrl,
  readPageViaService,
  decodeBody,
  extractPage,
  isLocalHostname,
  isPrivateAddress,
  readPage,
  searchWeb,
  WebError,
} from '../desktop/web.ts'

const html = (body: string, head = '') =>
  `<!doctype html><html><head><title>标题 Title</title>${head}</head><body>${body}</body></html>`

const paragraph = '这是一段足够长的正文内容，用来让阅读模式判断这里是文章的主体部分。'.repeat(6)

const respond = (body: string | Uint8Array, init: ResponseInit & { url?: string } = {}) => {
  const response = new Response(body, { status: 200, ...init })
  if (init.url) {
    Object.defineProperty(response, 'url', { value: init.url })
  }
  return response
}

test('private and reserved addresses are recognized', () => {
  for (const address of [
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    'fc00::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:7f00:1',
    '64:ff9b::a00:1',
    'ff02::1',
    'not-an-ip',
  ]) {
    assert.equal(isPrivateAddress(address), true, address)
  }
  for (const address of [
    '8.8.8.8',
    '1.1.1.1',
    '172.32.0.1',
    '198.18.0.156',
    '2606:4700:4700::1111',
    '::ffff:8.8.8.8',
  ]) {
    assert.equal(isPrivateAddress(address), false, address)
  }
})

test('local hostnames are recognized without DNS', () => {
  for (const host of [
    'localhost',
    'LOCALHOST',
    'a.localhost',
    'nas.local',
    'router',
    'db.internal',
    '[::1]',
    '127.0.0.1',
    'localhost.',
  ]) {
    assert.equal(isLocalHostname(host), true, host)
  }
  for (const host of ['example.com', 'api.deepseek.com', '8.8.8.8']) {
    assert.equal(isLocalHostname(host), false, host)
  }
})

test('assertPublicUrl rejects non-web, credentialed, local and DNS-rebound targets', async () => {
  const publicLookup = async () => ['93.184.216.34']
  await assert.rejects(assertPublicUrl('file:///etc/passwd', publicLookup), { code: 'invalid_url' })
  await assert.rejects(assertPublicUrl('nonsense', publicLookup), { code: 'invalid_url' })
  await assert.rejects(assertPublicUrl('http://user:pw@example.com/', publicLookup), {
    code: 'invalid_url',
  })
  await assert.rejects(assertPublicUrl('http://localhost:8080/', publicLookup), { code: 'blocked' })
  await assert.rejects(assertPublicUrl('http://[::1]/', publicLookup), { code: 'blocked' })
  await assert.rejects(assertPublicUrl('http://2130706433/', publicLookup), { code: 'blocked' })
  await assert.rejects(
    assertPublicUrl('http://evil.example/', async () => ['93.184.216.34', '10.0.0.5']),
    {
      code: 'blocked',
    }
  )
  // 本机解析失败（如域名由系统代理解析）不拦截
  const unresolved = async (): Promise<string[]> => {
    throw new Error('ENOTFOUND')
  }
  assert.equal(
    (await assertPublicUrl('http://proxied.example/', unresolved)).hostname,
    'proxied.example'
  )
  // 代理 fake-ip 模式返回的 198.18.0.0/15 视为公网
  assert.equal(
    (await assertPublicUrl('http://example.com/', async () => ['198.18.0.156'])).hostname,
    'example.com'
  )
  assert.equal(
    (await assertPublicUrl('https://example.com/a', publicLookup)).hostname,
    'example.com'
  )
})

test('extractPage keeps the article and drops scripts and page chrome', () => {
  const page = extractPage(
    html(
      `<nav><a href="/">首页</a><a href="/about">关于我们导航</a></nav>
       <article><h1>文章标题</h1><p>${paragraph}</p><h2>小节</h2><ul><li>第一点</li><li>第二点</li></ul>
       <pre>const a = 1\nconst b = 2</pre><p>${paragraph}</p></article>
       <script>window.secret = "SHOULD_NOT_APPEAR"</script><style>.x{color:red}</style>
       <footer>版权所有页脚内容</footer>`,
      '<meta property="article:published_time" content="2026-03-01T08:00:00Z">'
    ),
    'https://example.com/post'
  )
  assert.match(page.text, /文章的主体部分/)
  assert.match(page.text, /- 第一点\n- 第二点/)
  assert.match(page.text, /```\nconst a = 1\nconst b = 2\n```/)
  assert.doesNotMatch(page.text, /SHOULD_NOT_APPEAR|color:red/)
  assert.doesNotMatch(page.text, /关于我们导航|版权所有页脚内容/)
  assert.ok(page.title.length > 0)
  assert.equal(page.publishedAt, '2026-03-01T08:00:00Z')
})

test('extractPage falls back to the whole page for short or non-article pages', () => {
  const page = extractPage(
    html(
      '<div><p>今天天气晴，气温 21 度。</p><table><tr><td>甲</td><td>乙</td></tr></table></div>'
    ),
    'https://example.com/'
  )
  assert.match(page.text, /今天天气晴/)
  assert.match(page.text, /甲 \| 乙/)
  assert.throws(() => extractPage(html('<script>render()</script>'), 'https://example.com/'), {
    code: 'empty',
  })
})

test('decodeBody honors header and meta charsets', () => {
  // “中文”的 GBK 编码
  const gbk = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])
  assert.equal(decodeBody(gbk, 'text/html; charset=gbk'), '中文')
  const meta = new TextEncoder().encode('<meta charset="gb2312">')
  const bytes = new Uint8Array([...meta, ...gbk])
  assert.ok(decodeBody(bytes, 'text/html').endsWith('中文'))
  assert.equal(decodeBody(new TextEncoder().encode('中文'), 'text/html; charset=unknown-x'), '中文')
})

test('readPage extracts HTML, passes text through, and enforces checks', async () => {
  const checked: string[] = []
  const check = async (url: string) => {
    checked.push(url)
    if (url.includes('internal')) {
      throw new WebError('blocked', 'blocked')
    }
  }
  const page = await readPage('https://example.com/a', {
    check,
    fetch: async () =>
      respond(html(`<article><p>${paragraph}</p><p>${paragraph}</p></article>`), {
        headers: { 'content-type': 'text/html; charset=utf-8' },
        url: 'https://example.com/final',
      }),
  })
  assert.equal(page.url, 'https://example.com/final')
  assert.deepEqual(checked, ['https://example.com/a', 'https://example.com/final'])
  assert.match(page.text, /文章的主体部分/)
  assert.equal(page.truncated, false)

  const text = await readPage('https://example.com/a.txt', {
    check,
    fetch: async () => respond('plain text body', { headers: { 'content-type': 'text/plain' } }),
  })
  assert.equal(text.text, 'plain text body')

  const long = await readPage('https://example.com/long.txt', {
    check,
    fetch: async () => respond('x'.repeat(50_000), { headers: { 'content-type': 'text/plain' } }),
  })
  assert.equal(long.truncated, true)
  assert.equal(long.text.length, 24_000)

  // 重定向到内网地址：最终地址再次校验时被拒绝
  await assert.rejects(
    readPage('https://example.com/redirect', {
      check,
      fetch: async () =>
        respond('secret', { headers: { 'content-type': 'text/plain' }, url: 'http://internal/' }),
    }),
    { code: 'blocked' }
  )
  let fetched = false
  await assert.rejects(
    readPage('http://internal/', {
      check,
      fetch: async () => {
        fetched = true
        return respond('secret')
      },
    }),
    { code: 'blocked' }
  )
  assert.equal(fetched, false)
  await assert.rejects(
    readPage('https://example.com/file.pdf', {
      check,
      fetch: async () => respond('%PDF', { headers: { 'content-type': 'application/pdf' } }),
    }),
    { code: 'unsupported' }
  )
  await assert.rejects(
    readPage('https://example.com/missing', {
      check,
      fetch: async () => respond('nope', { status: 404 }),
    }),
    { code: 'http', status: 404 }
  )
  await assert.rejects(
    readPage('https://example.com/down', {
      check,
      fetch: async () => {
        throw new TypeError('fetch failed')
      },
    }),
    { code: 'network' }
  )
})

test('searchWeb normalizes each backend and reports configuration problems', async () => {
  const calls: { url: string; init?: RequestInit }[] = []
  const json =
    (body: unknown, status = 200) =>
    async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    }

  const searx = await searchWeb('  深度求索 ', {
    backend: 'searxng',
    url: 'http://localhost:8080',
    apiKey: null,
    fetch: json({
      results: [
        {
          title: 'A',
          url: 'https://a.example/1',
          content: ' first\n result ',
          publishedDate: '2026-01-02T00:00:00',
        },
        { title: 'dup', url: 'https://a.example/1', content: 'again' },
        { title: 'bad', url: 'javascript:alert(1)', content: 'x' },
        { url: 'https://b.example/', content: '' },
        'garbage',
      ],
    }),
  })
  assert.equal(
    calls[0].url,
    `http://localhost:8080/search?q=${encodeURIComponent('深度求索')}&format=json`
  )
  assert.deepEqual(searx, [
    {
      title: 'A',
      url: 'https://a.example/1',
      snippet: 'first result',
      siteName: null,
      publishedAt: '2026-01-02T00:00:00',
      content: null,
      icon: null,
    },
    {
      title: 'https://b.example/',
      url: 'https://b.example/',
      snippet: '',
      siteName: null,
      publishedAt: null,
      content: null,
      icon: null,
    },
  ])

  const tavily = await searchWeb('q', {
    backend: 'tavily',
    url: '',
    apiKey: 'tvly-key',
    fetch: json({
      results: [{ title: 'T', url: 'https://t.example/', content: 'c', published_date: null }],
    }),
  })
  assert.equal(calls[1].url, 'https://api.tavily.com/search')
  assert.equal((calls[1].init?.headers as Record<string, string>).Authorization, 'Bearer tvly-key')
  assert.equal(JSON.parse(calls[1].init?.body as string).query, 'q')
  assert.equal(tavily[0].title, 'T')

  const bocha = await searchWeb('q', {
    backend: 'bocha',
    url: '',
    apiKey: 'sk',
    fetch: json({
      code: 200,
      data: {
        webPages: {
          value: [
            {
              name: 'B',
              url: 'https://b.example/x',
              snippet: 's',
              summary: 'long summary',
              siteName: '站点',
              datePublished: '2026-02-03',
            },
          ],
        },
      },
    }),
  })
  assert.deepEqual(bocha, [
    {
      title: 'B',
      url: 'https://b.example/x',
      snippet: 'long summary',
      siteName: '站点',
      publishedAt: '2026-02-03',
      content: null,
      icon: null,
    },
  ])

  const many = await searchWeb('q', {
    backend: 'searxng',
    url: 'http://s',
    apiKey: null,
    fetch: json({
      results: Array.from({ length: 30 }, (_, i) => ({
        title: `r${i}`,
        url: `https://e.example/${i}`,
      })),
    }),
  })
  assert.equal(many.length, 8)

  const none = { url: '', apiKey: null, fetch: json({}) }
  await assert.rejects(searchWeb('q', { ...none, backend: 'none' }), { code: 'not_configured' })
  await assert.rejects(searchWeb('q', { ...none, backend: 'tavily' }), { code: 'not_configured' })
  await assert.rejects(searchWeb('q', { ...none, backend: 'searxng' }), { code: 'not_configured' })
  await assert.rejects(
    searchWeb('q', { backend: 'searxng', url: 'http://s', apiKey: null, fetch: json({}, 403) }),
    {
      code: 'unauthorized',
    }
  )
  await assert.rejects(
    searchWeb('q', { backend: 'tavily', url: '', apiKey: 'k', fetch: json({}, 500) }),
    {
      code: 'http',
      status: 500,
    }
  )
  await assert.rejects(
    searchWeb('q', {
      backend: 'searxng',
      url: 'http://s',
      apiKey: null,
      fetch: async () => new Response('<html>not json</html>', { status: 200 }),
    }),
    { code: 'bad_response' }
  )
  assert.deepEqual(
    await searchWeb('   ', { backend: 'tavily', url: '', apiKey: 'k', fetch: json({}) }),
    []
  )
})

test('jingxi backend posts the query with the access key and maps service errors', async () => {
  const calls: { url: string; init?: RequestInit }[] = []
  const reply =
    (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', ...headers },
      })
    }
  const options = {
    backend: 'jingxi' as const,
    url: 'https://jingxi.example',
    apiKey: 'personal-key',
  }
  const results = await searchWeb('鲸鱼', {
    ...options,
    fetch: reply({
      results: [
        {
          title: '鲸',
          url: 'https://zh.wikipedia.org/wiki/鲸',
          snippet: '摘要',
          site: 'zh.wikipedia.org',
          published: null,
          content: '正文摘录'.repeat(1000),
        },
      ],
    }),
  })
  assert.equal(calls[0].url, 'https://jingxi.example/v1/search')
  assert.equal(
    (calls[0].init?.headers as Record<string, string>).Authorization,
    'Bearer personal-key'
  )
  assert.equal(JSON.parse(calls[0].init?.body as string).query, '鲸鱼')
  assert.equal(results[0].siteName, 'zh.wikipedia.org')
  assert.equal(results[0].content?.length, 3000)
  assert.equal(results[0].icon, 'https://jingxi.example/v1/icon?d=zh.wikipedia.org')

  await assert.rejects(searchWeb('q', { ...options, apiKey: null, fetch: reply({}) }), {
    code: 'not_configured',
  })
  await assert.rejects(
    searchWeb('q', {
      ...options,
      fetch: reply({ error: { code: 'unauthorized', message: 'no' } }, 401),
    }),
    { code: 'unauthorized' }
  )
  await assert.rejects(
    searchWeb('q', {
      ...options,
      fetch: reply({ error: { code: 'rate_limited', message: 'slow down' } }, 429, {
        'Retry-After': '5',
      }),
    }),
    { code: 'rate_limited', message: 'slow down' }
  )

  const page = await readPageViaService('https://example.com/a', {
    origin: 'https://jingxi.example',
    apiKey: 'personal-key',
    fetch: reply({
      url: 'https://example.com/b',
      title: 'T',
      text: 'body',
      published: '2026-01-01',
      truncated: false,
    }),
  })
  assert.deepEqual(page, {
    url: 'https://example.com/b',
    title: 'T',
    text: 'body',
    publishedAt: '2026-01-01',
    truncated: false,
  })
  assert.equal(calls.at(-1)?.url, 'https://jingxi.example/v1/read')
  for (const [error, status, code, upstream] of [
    ['blocked', 403, 'blocked', undefined],
    ['unsupported', 415, 'unsupported', undefined],
    ['http', 502, 'http', 404],
  ] as const) {
    await assert.rejects(
      readPageViaService('https://example.com/x', {
        origin: 'https://jingxi.example',
        apiKey: 'k',
        fetch: reply(
          { error: { code: error, message: error, ...(upstream ? { status: upstream } : {}) } },
          status
        ),
      }),
      { code, status: upstream ?? status }
    )
  }
  await assert.rejects(
    readPageViaService('https://example.com/x', {
      origin: 'https://jingxi.example',
      apiKey: 'k',
      fetch: reply({ url: 'https://example.com/x', text: '' }),
    }),
    { code: 'empty' }
  )
})
