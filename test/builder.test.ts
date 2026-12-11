import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildEditPrompt, buildGreetingPrompt } from '../src/services/chat/prompts/builderEdit.ts'
import { buildIdentifyPrompt } from '../src/services/chat/prompts/builderIdentify.ts'
import {
  buildKnowledgePrompt,
  buildOriginalPrompt,
  buildSynthesizePrompt,
} from '../src/services/chat/prompts/builderSynthesize.ts'
import {
  isAllowed,
  parseCandidates,
  resolveCandidates,
  type Candidate,
} from '../src/services/characters/builder/candidates.ts'
import {
  applyRefresh,
  assembleCard,
  describeValue,
  diffCards,
  DRAFT_ID,
  parseEdit,
  previewCard,
  verifyAddresses,
  verifyPhrases,
  verifyQuotes,
} from '../src/services/characters/builder/card.ts'
import { FOLD_PAIRS, foldedIncludes, foldText } from '../src/services/characters/builder/fold.ts'
import {
  extractFields,
  extractJsonObject,
  scanJson,
} from '../src/services/characters/builder/json.ts'
import {
  BuilderError,
  editWithAi,
  identify,
  refresh,
  regenerateGreeting,
  research,
  synthesize,
  draftOriginal,
  type BuilderDeps,
  type ModelRequest,
  type Progress,
} from '../src/services/characters/builder/pipeline.ts'
import {
  budgetMaterial,
  cleanPageText,
  excerptsOf,
  MATERIAL_BUDGET,
  MAX_READS,
  MAX_SEARCHES,
  pageKey,
  pickPages,
  planQueries,
  rankHits,
  siteOf,
  type Material,
  type SearchHit,
} from '../src/services/characters/builder/sources.ts'
import { applyPatch, isModified, restoreField } from '../src/services/characters/core.ts'
import { createCharacter, type Character } from '../src/services/characters/types.ts'

const NOW = new Date(2026, 11, 5, 10, 0).getTime()

const PAIMON: Candidate = {
  name: '派蒙',
  work: '原神',
  medium: '游戏',
  summary: '旅行者的向导',
  kind: 'fictional',
  originalName: 'Paimon',
}

const hit = (
  title: string,
  url: string,
  snippet = '',
  content: string | null = null
): SearchHit => ({
  title,
  url,
  snippet,
  siteName: null,
  content,
})

// ---------- 读出 JSON ----------

test('scanJson reads a clean object and tolerates fences, prose and think tags', () => {
  assert.deepEqual(scanJson('{"a":1,"b":[1,2,{"c":"d"}],"e":{"f":null},"g":true,"h":-1.5}'), {
    fields: { a: 1, b: [1, 2, { c: 'd' }], e: { f: null }, g: true, h: -1.5 },
    complete: true,
  })
  const messy =
    '<think>先想一想 {"not": "this"}</think>\n好的，下面是结果：\n```json\n{\n  "name": "派蒙",\n  "tags": ["向导", "贪吃"]\n}\n```\n希望对你有帮助！{"ignored": true}'
  assert.deepEqual(extractJsonObject(messy), { name: '派蒙', tags: ['向导', '贪吃'] })
  assert.equal(scanJson('没有任何对象'), null)
  assert.equal(extractJsonObject('{'), null)
  assert.deepEqual(extractJsonObject('{}'), {})
})

test('scanJson repairs unescaped quotes, raw newlines and trailing commas', () => {
  // 字符串里直接写了英文引号：值的结尾后面必须是逗号加下一个键，或右括号
  const quotes = '{"text": "她说"前面的区域，以后再来探索吧"，然后飞走了", "context": "边界"}'
  assert.deepEqual(extractJsonObject(quotes), {
    text: '她说"前面的区域，以后再来探索吧"，然后飞走了',
    context: '边界',
  })
  // 引号后面跟着英文逗号，但逗号后面不是下一个键：仍然算字符串里面
  assert.deepEqual(extractJsonObject('{"a": "say "hi", then leave", "b": 1}'), {
    a: 'say "hi", then leave',
    b: 1,
  })
  assert.deepEqual(extractJsonObject('{"list": ["一句"带引号"的话", "第二句"]}'), {
    list: ['一句"带引号"的话', '第二句'],
  })
  assert.deepEqual(extractJsonObject('{"a": "第一行\n第二行\t缩进", "b": "ok"}'), {
    a: '第一行\n第二行\t缩进',
    b: 'ok',
  })
  assert.deepEqual(extractJsonObject('{"a": [1, 2,], "b": {"c": 1,}, }'), {
    a: [1, 2],
    b: { c: 1 },
  })
  // 已经正确转义的内容保持原样
  assert.deepEqual(extractJsonObject('{"a": "x\\"y\\\\z\\n", "b": "{not: json}"}'), {
    a: 'x"y\\z\n',
    b: '{not: json}',
  })
})

test('scanJson keeps the finished fields of truncated or broken output', () => {
  const truncated =
    '{"tagline": "最好的向导", "basics": [{"label": "身份", "value": "向导"}], "personality": "贪吃、话'
  assert.deepEqual(scanJson(truncated), {
    fields: { tagline: '最好的向导', basics: [{ label: '身份', value: '向导' }] },
    complete: false,
  })
  assert.deepEqual(extractJsonObject(truncated), {
    tagline: '最好的向导',
    basics: [{ label: '身份', value: '向导' }],
  })
  // 某一个字段写坏了：只丢这一个
  assert.deepEqual(extractJsonObject('{"a": 1, "b": [1 2 oops], "c": "ok"}'), { a: 1, c: 'ok' })
})

test('scanJson in streaming mode only yields what is certainly finished', () => {
  const full = '{"tagline": "向导", "tags": ["a", "b"], "personality": "贪吃"}'
  let seen: string[] = []
  for (let length = 1; length <= full.length; length++) {
    const scan = scanJson(full.slice(0, length), false)
    const keys = Object.keys(scan?.fields ?? {})
    // 字段只增不减，且顺序稳定
    assert.deepEqual(keys.slice(0, seen.length), seen)
    seen = keys
  }
  assert.deepEqual(seen, ['tagline', 'tags', 'personality'])
  // 字符串刚写到引号、还看不到后面时不算结束；流结束后才算
  assert.deepEqual(scanJson('{"a": "x"', false)?.fields, {})
  assert.deepEqual(scanJson('{"a": "x",', false)?.fields, {})
  assert.deepEqual(scanJson('{"a": "x", "b', false)?.fields, { a: 'x' })
  assert.equal(scanJson(full, false)?.complete, true)
})

test('extractFields rescues fields that a format slip would have lost', () => {
  const keys = ['tagline', 'speech', 'quotes', 'greeting']
  // 多写了一个右括号：对象提前「结束」，后面的字段照样读得出来
  const stray =
    '{"tagline": "齐天大圣", "speech": {"style": "豪爽"}}, "quotes": [{"text": "俺老孙来也"}], "greeting": "嘿！"}'
  assert.deepEqual(extractJsonObject(stray), { tagline: '齐天大圣', speech: { style: '豪爽' } })
  assert.deepEqual(extractFields(stray, keys), {
    tagline: '齐天大圣',
    speech: { style: '豪爽' },
    quotes: [{ text: '俺老孙来也' }],
    greeting: '嘿！',
  })
  // 字符串里的引号骗过了判断，把后面的内容吞了进去
  const swallowed = '{"tagline": "常说"俺老孙", "呔"这样的话", "quotes": [], "greeting": "嘿！"}'
  assert.equal(extractFields(swallowed, keys)?.greeting, '嘿！')
  assert.deepEqual(extractFields(swallowed, keys)?.quotes, [])
  // 同名的键在嵌套对象里再次出现时，取顶层的那一个
  const nested = '{"quotes": [{"text": "a"}], "evidence": {"quotes": [3]}}'
  assert.deepEqual(extractFields(nested, keys)?.quotes, [{ text: 'a' }])
  assert.equal(extractFields('没有对象', keys), null)
})

// ---------- 候选与真人关口 ----------

test('parseCandidates cleans, dedupes and caps the list', () => {
  const candidates = parseCandidates({
    candidates: [
      {
        name: ' 木之本樱 ',
        work: '《魔卡少女樱》',
        medium: '动画',
        summary: '库洛牌的主人',
        kind: 'fictional',
        originalName: '木之本桜',
      },
      { name: '木之本樱', work: '魔卡少女樱', kind: 'fictional' },
      { name: '春野樱', work: '火影忍者', kind: 'Fictional character', originalName: '春野樱' },
      { name: '', work: '没有名字' },
      'not an object',
      { name: '樱', work: 'A', kind: '在世的真人' },
      { name: '樱', work: 'B', kind: 'historical' },
      { name: '樱', work: 'C', kind: 'something else' },
      { name: '樱', work: 'D' },
    ],
  })
  assert.equal(candidates.length, 5)
  assert.deepEqual(candidates[0], {
    name: '木之本樱',
    work: '魔卡少女樱',
    medium: '动画',
    summary: '库洛牌的主人',
    kind: 'fictional',
    originalName: '木之本桜',
  })
  // 原文名与名字相同时不重复记
  assert.equal(candidates[1].originalName, '')
  assert.deepEqual(
    candidates.map((item) => item.kind),
    ['fictional', 'fictional', 'living', 'historical', 'unknown']
  )
  assert.deepEqual(parseCandidates(null), [])
  assert.deepEqual(parseCandidates({ candidates: 'none' }), [])
})

test('living real people are declined; fiction and history continue', () => {
  const fictional: Candidate = { ...PAIMON }
  const historical: Candidate = { ...PAIMON, name: '李白', work: '', kind: 'historical' }
  const living: Candidate = { ...PAIMON, name: '某位明星', work: '', kind: 'living' }
  const unknown: Candidate = { ...PAIMON, name: '不清楚', kind: 'unknown' }
  assert.equal(isAllowed(living), false)
  assert.ok([fictional, historical, unknown].every(isAllowed))

  assert.deepEqual(resolveCandidates([]), { type: 'none' })
  assert.deepEqual(resolveCandidates([fictional]), { type: 'single', candidate: fictional })
  assert.deepEqual(resolveCandidates([historical]), { type: 'single', candidate: historical })
  assert.deepEqual(resolveCandidates([living]), { type: 'declined', candidate: living })
  assert.deepEqual(resolveCandidates([living, { ...living, name: '另一位' }]), {
    type: 'declined',
    candidate: living,
  })
  assert.deepEqual(resolveCandidates([fictional, historical]), {
    type: 'choose',
    candidates: [fictional, historical],
  })
  // 在世的真人从可选项里去掉
  assert.deepEqual(resolveCandidates([fictional, living, historical]), {
    type: 'choose',
    candidates: [fictional, historical],
  })
  // 第一个候选是真人时不自动继续：让用户确认要的是不是剩下的那个角色
  assert.deepEqual(resolveCandidates([living, fictional]), {
    type: 'choose',
    candidates: [fictional],
  })
})

// ---------- 资料的选择 ----------

test('the fold table is well formed and folds traditional text', () => {
  assert.ok(FOLD_PAIRS.length > 500)
  assert.ok(FOLD_PAIRS.every((pair) => pair.length === 2))
  assert.equal(foldText('「這是應急食品！」 Paimon 说。'), '这是应急食品paimon说')
  assert.equal(foldedIncludes('孫悟空 - 維基百科', '孙悟空'), true)
  assert.equal(foldedIncludes('anything', ''), false)
})

test('sites are recognised and the same page is matched across variants', () => {
  assert.equal(siteOf('https://mzh.moegirl.org.cn/派蒙').label, '萌娘百科')
  assert.equal(siteOf('https://baike.baidu.com/item/x').label, '百度百科')
  assert.equal(siteOf('https://ja.wikipedia.org/wiki/x').label, '维基百科')
  assert.equal(siteOf('https://genshin-impact.fandom.com/zh/wiki/x').label, 'Fandom')
  assert.equal(siteOf('https://bgm.tv/character/1').label, 'Bangumi')
  assert.equal(siteOf('https://wiki.biligame.com/ys/x').label, 'BWIKI')
  assert.equal(siteOf('https://www.example.com/a').label, 'example.com')
  assert.ok(siteOf('https://www.bilibili.com/video/BV1').weight < 0)
  assert.equal(siteOf('not a url').label, '')
  assert.equal(
    pageKey('https://mzh.moegirl.org.cn/%E6%B4%BE%E8%92%99#台词'),
    pageKey('http://zh.moegirl.org.cn/派蒙/')
  )
  // 萌娘百科的镜像域名、index.php 写法与字形变体，都是同一页
  assert.equal(
    pageKey('https://moegirl.uk/index.php?title=%E6%B4%BE%E8%92%99&variant=zh-tw'),
    pageKey('https://mzh.moegirl.tw/派蒙')
  )
  assert.notEqual(
    pageKey('https://zh.moegirl.org.cn/派蒙'),
    pageKey('https://zh.moegirl.org.cn/温迪')
  )
  assert.equal(
    pageKey('https://zh.wikipedia.org/zh-cn/派蒙_(原神)'),
    pageKey('https://zh.wikipedia.org/wiki/派蒙_(原神)')
  )
})

test('ranking puts the preferred wikis about this character first', () => {
  const batches = [
    [
      hit('派蒙 - 维基百科', 'https://zh.wikipedia.org/wiki/派蒙', '派蒙是《地狱辞典》里的恶魔'),
      hit('派蒙怎么获得 - 攻略站', 'https://example.com/guide', '原神派蒙攻略'),
      hit(
        '派蒙 (原神) - 维基百科',
        'https://zh.wikipedia.org/wiki/派蒙_(原神)',
        '派蒙是《原神》的角色'
      ),
      hit('派蒙 - 萌娘百科', 'https://mzh.moegirl.org.cn/派蒙', '原神的看板娘'),
      hit('原神新版本前瞻', 'https://example.com/news', '新地图上线'),
      hit('【原神】派蒙台词合集', 'https://www.bilibili.com/video/BV1', '原神 派蒙 语音'),
    ],
    [
      hit(
        '派蒙 - 萌娘百科',
        'https://zh.moegirl.org.cn/派蒙',
        '原神',
        '派蒙的台词：前面的区域，以后再来探索吧！'
      ),
      hit('派蒙语录 - 原神WIKI', 'https://wiki.biligame.com/ys/派蒙语音', '原神 派蒙 语音文本'),
      hit('ftp', 'ftp://example.com/x', '原神 派蒙'),
    ],
  ]
  const ranked = rankHits(batches, PAIMON)
  assert.deepEqual(
    ranked.map((item) => item.url),
    [
      'https://mzh.moegirl.org.cn/派蒙',
      'https://zh.wikipedia.org/wiki/派蒙_(原神)',
      'https://wiki.biligame.com/ys/派蒙语音',
      'https://zh.wikipedia.org/wiki/派蒙',
      'https://example.com/guide',
      'https://www.bilibili.com/video/BV1',
    ]
  )
  // 同一页被两次搜索找到：只留一条，带上更长的摘录
  assert.equal(ranked[0].site, '萌娘百科')
  assert.equal(ranked[0].content, '派蒙的台词：前面的区域，以后再来探索吧！')
  // 同名但不是这部作品的条目排在后面；标题和摘要里都没有角色名的不算
  assert.ok(!ranked.some((item) => item.url === 'https://example.com/news'))

  const picked = pickPages(ranked)
  assert.ok(!picked.some((item) => item.url.includes('bilibili.com/video')))
  assert.equal(picked[0].url, 'https://mzh.moegirl.org.cn/派蒙')
  // 同一个站最多两页，总数不超过上限
  const many = Array.from({ length: 12 }, (_, index) =>
    hit(`派蒙 ${index}`, `https://zh.wikipedia.org/wiki/派蒙_${index}`, '原神')
  )
  assert.equal(pickPages(rankHits([many], PAIMON)).length, 2)
  const spread = Array.from({ length: 12 }, (_, index) =>
    hit(`派蒙 ${index}`, `https://site${index}.example.com/派蒙`, '原神')
  )
  assert.equal(pickPages(rankHits([spread], PAIMON)).length, MAX_READS)
  // 原文名也算提到了这个角色；繁体的标题与简体的名字对得上
  const other = rankHits(
    [[hit('Paimon | Genshin Wiki', 'https://genshin-impact.fandom.com/wiki/Paimon', '原神')]],
    PAIMON
  )
  assert.equal(other.length, 1)
  assert.equal(
    rankHits([[hit('孫悟空 - 維基百科', 'https://zh.wikipedia.org/wiki/孫悟空', '西遊記')]], {
      name: '孙悟空',
      work: '西游记',
      originalName: '',
    }).length,
    1
  )
})

test('queries cover the planned topics within the search budget', () => {
  const five = planQueries(PAIMON, 5, true)
  assert.deepEqual(
    five.map((item) => item.topic),
    ['profile', 'quotes', 'relations', 'timeline', 'original']
  )
  assert.ok(five.every((item) => item.query.includes('派蒙') || item.query.includes('Paimon')))
  assert.match(five[0].query, /原神 派蒙 .*萌娘百科/)
  assert.match(five[4].query, /^Paimon 原神$/)
  // 「确认是哪一位」用掉一次之后还剩四次：人际关系与剧情并成一次，原文名照查
  assert.deepEqual(
    planQueries(PAIMON, 4, true).map((item) => item.topic),
    ['profile', 'quotes', 'relations', 'original']
  )
  assert.match(planQueries(PAIMON, 4, true)[2].query, /人物关系 经历 剧情/)
  // 没有原文名：四个方面各一次
  const plain = planQueries({ name: '甄嬛', work: '甄嬛传', originalName: '' }, 4, true)
  assert.deepEqual(
    plain.map((item) => item.topic),
    ['profile', 'quotes', 'relations', 'timeline']
  )
  assert.equal(planQueries(PAIMON, 99, true).length, MAX_SEARCHES)
  assert.equal(planQueries(PAIMON, 2, true).length, 2)
  assert.equal(planQueries(PAIMON, 0, true).length, 0)
  assert.match(planQueries(PAIMON, 5, false)[1].query, /quotes/)
})

const material = (id: number, length: number, full = true): Material => ({
  url: `https://example.com/${id}`,
  title: `资料 ${id}`,
  site: 'example.com',
  text: '字'.repeat(length),
  full,
})

test('material is squeezed into the budget, short items kept whole', () => {
  // 都放得下：原样
  const small = [material(1, 1000), material(2, 2000)]
  assert.deepEqual(budgetMaterial(small), small)
  // 短的全文保留，省下的篇幅由长的平分
  const mixed = budgetMaterial([material(1, 24_000), material(2, 500), material(3, 24_000)], 20_000)
  assert.deepEqual(
    mixed.map((item) => item.text.length),
    [9750, 500, 9750]
  )
  assert.deepEqual(
    mixed.map((item) => item.url),
    ['https://example.com/1', 'https://example.com/2', 'https://example.com/3']
  )
  // 不超过总上限
  const large = budgetMaterial(Array.from({ length: 16 }, (_, index) => material(index, 24_000)))
  assert.ok(large.reduce((sum, item) => sum + item.text.length, 0) <= MATERIAL_BUDGET)
  assert.equal(large.length, 16)
  // 空的丢掉；篇幅小到没有意义的也丢掉
  assert.deepEqual(budgetMaterial([{ ...material(1, 0) }, material(2, 10)]), [material(2, 10)])
  assert.equal(budgetMaterial([material(1, 5000), material(2, 5000)], 100).length, 0)
  // 截断时尽量停在句子的结尾
  const sentences = { ...material(1, 0), text: '这是一句话。'.repeat(100) }
  const [cut] = budgetMaterial([sentences], 100)
  assert.ok(cut.text.endsWith('。'))
  assert.ok(cut.text.length <= 100)
})

test('pages that were not read contribute their search excerpts', () => {
  const ranked = rankHits(
    [
      [
        hit(
          '派蒙 - 萌娘百科',
          'https://mzh.moegirl.org.cn/派蒙',
          '原神',
          `派蒙${'摘录'.repeat(60)}`
        ),
        hit(
          '派蒙 (原神) - 维基百科',
          'https://zh.wikipedia.org/wiki/派蒙_(原神)',
          `原神${'摘要'.repeat(60)}`
        ),
        hit('派蒙 - 百度百科', 'https://baike.baidu.com/item/派蒙', '原神 太短'),
      ],
    ],
    PAIMON
  )
  const excerpts = excerptsOf(ranked, new Set(['https://zh.moegirl.org.cn/派蒙']))
  // 已经通读的不重复带；太短的没有信息量
  assert.deepEqual(
    excerpts.map((item) => item.url),
    ['https://zh.wikipedia.org/wiki/派蒙_(原神)']
  )
  assert.equal(excerpts[0].full, false)
})

// ---------- 组装档案 ----------

const PAGES: Material[] = [
  {
    url: 'https://zh.wikipedia.org/wiki/派蒙_(原神)',
    title: '派蒙 (原神)',
    site: '维基百科',
    text: '派蒙在《原神》中擔任嚮導。她常說：「前面的區域，以後再來探索吧！」又自稱最好的夥伴。',
    full: true,
  },
  {
    url: 'https://wiki.biligame.com/ys/派蒙语音',
    title: '派蒙语音',
    site: 'BWIKI',
    text: '闲聊：欸嘿。\n派蒙：才不是应急食品！\n安柏：这是什么？\n派蒙：是旅行者的向导……也是最好的伙伴！',
    full: true,
  },
  {
    url: 'https://example.com/unused',
    title: '没有用到的一页',
    site: 'example.com',
    text: '无关内容。',
    full: true,
  },
]

const OUTPUT = {
  aliases: ['Paimon'],
  tagline: '旅行者最好的向导，也是提瓦特最会吃的小家伙，号称从不迷路的可靠伙伴',
  tags: ['向导'],
  basics: [{ label: '身份', value: '向导' }],
  personality: '贪吃、话多、讲义气。',
  speech: {
    style: '用名字称呼自己。',
    selfReference: '派蒙',
    userAddress: '你',
    catchphrases: ['欸嘿'],
  },
  quotes: [
    { text: '前面的区域，以后再来探索吧！', context: '走到边界时' },
    { text: '派蒙：才不是应急食品！', context: '被安柏问起时' },
    { text: '「是旅行者的向导……也是最好的伙伴！」', context: '自我介绍' },
    { text: '派蒙最喜欢和你一起冒险了，永远不分开哦！', context: '模型自己编的' },
    { text: '', context: '空的' },
  ],
  relationships: [{ name: '旅行者', relation: '同伴', address: '旅行者', attitude: '最信任的人' }],
  background: '',
  world: '提瓦特大陆。',
  timeline: '蒙德篇结束后',
  scene: '风起地的大树下。',
  relationship: '把你当成新的旅伴。',
  examples: [{ user: '饿了吗', character: '派蒙什么时候都能吃！' }],
  greeting: '（绕着你飞了一圈）喂——你就是新来的旅伴？',
  altGreetings: ['派蒙饿了！', '今天去哪儿？'],
  storyGreeting: '（风起地的大树下）旅行者，快看那边！',
  evidence: {
    basics: [1],
    personality: [1, 2, 9],
    speech: ['2'],
    quotes: [3],
    relationships: [],
    world: [1],
    timeline: [],
    scene: [2],
  },
}

test('quotes are kept only when they are verbatim in the sources', () => {
  const checked = verifyQuotes(OUTPUT.quotes, PAGES, '派蒙')
  assert.deepEqual(
    checked.kept.map((item) => item.text),
    // 繁体的资料与简体的摘录对得上；「名字：」前缀与外面的引号去掉
    ['前面的区域，以后再来探索吧！', '才不是应急食品！', '是旅行者的向导……也是最好的伙伴！']
  )
  assert.equal(checked.dropped, 1)
  assert.deepEqual(checked.evidence, [1, 2])
  // 改了一个字的不算原话；名字是台词一部分时不当作前缀去掉
  assert.equal(verifyQuotes([{ text: '前面的地方，以后再来探索吧！' }], PAGES).kept.length, 0)
  assert.deepEqual(
    verifyQuotes([{ text: '派蒙饿了' }], [{ ...PAGES[0], text: '她说：派蒙饿了。' }], '派蒙').kept,
    [{ text: '派蒙饿了', context: '' }]
  )
  // 中间隔着别人的话的几句：每一句都找得到就留下；有一句找不到就丢掉
  assert.equal(verifyQuotes([{ text: '才不是应急食品！是旅行者的向导……' }], PAGES).kept.length, 1)
  assert.equal(
    verifyQuotes([{ text: '才不是应急食品！我是天下第一的向导！' }], PAGES).kept.length,
    0
  )
  assert.deepEqual(verifyQuotes('not a list', PAGES), { kept: [], evidence: [], dropped: 0 })
})

test('catchphrases and forms of address must also appear in the sources', () => {
  // 改了一个字的、整句台词那么长的、资料里没有的都不留
  assert.deepEqual(
    verifyPhrases(
      [
        '欸嘿',
        '前面的区域，以后再说吧',
        '是旅行者的向导……也是最好的伙伴！才不是应急食品！',
        '应急食品',
        7,
      ],
      PAGES
    ),
    ['欸嘿', '应急食品']
  )
  assert.deepEqual(verifyPhrases('x', PAGES), [])
  // 称呼：资料里出现过的留下，没出现过的清空（人还在）
  assert.deepEqual(
    verifyAddresses(
      [
        { name: '旅行者', relation: '同伴', address: '旅行者' },
        { name: '钟离', relation: '客卿', address: '社会废人' },
        { name: '安柏', relation: '朋友' },
      ],
      PAGES
    ),
    [
      { name: '旅行者', relation: '同伴', address: '旅行者' },
      { name: '钟离', relation: '客卿', address: '' },
      { name: '安柏', relation: '朋友' },
    ]
  )
  assert.equal(verifyAddresses('none', PAGES), 'none')
})

test('page text is cleaned of footnote marks before the model reads it', () => {
  assert.equal(
    cleanPageText(
      '派蒙是向导。[13] 她说：「欸嘿」[注 2][编辑]  \n\n\n\n下一段 [1] 开始，[不是角标] 保留。'
    ),
    '派蒙是向导。 她说：「欸嘿」\n\n下一段  开始，[不是角标] 保留。'
  )
})

test('assembleCard marks each field as sourced or AI-completed and keeps only links', () => {
  const assembled = assembleCard(OUTPUT, {
    type: 'canon',
    name: '派蒙',
    work: '原神',
    medium: '游戏',
    material: PAGES,
    now: NOW,
  })
  assert.ok(assembled)
  const { character } = assembled
  assert.equal(character.id, DRAFT_ID)
  assert.equal(character.name, '派蒙')
  assert.deepEqual(character.source, { type: 'canon', title: '原神', medium: '游戏' })
  assert.equal(character.mode, 'companion')
  assert.equal(character.canonCheck, true)
  assert.equal(character.unverified, undefined)
  // 一句话介绍不超过 30 字
  assert.equal([...character.tagline].length, 30)
  assert.equal(character.quotes.length, 3)
  assert.equal(assembled.droppedQuotes, 1)
  assert.equal(assembled.storyGreeting, '（风起地的大树下）旅行者，快看那边！')
  assert.deepEqual(character.origin, {
    name: 'source',
    source: 'source',
    basics: 'source',
    aliases: 'source',
    tags: 'source',
    tagline: 'source',
    personality: 'source',
    speech: 'source',
    // 台词出自哪一页由核对结果决定，不看模型怎么说
    quotes: 'source',
    // 模型没有注明资料的部分是它自己补全的
    relationships: 'ai',
    world: 'source',
    timeline: 'ai',
    scene: 'source',
    // 由模型撰写的部分永远是 AI 补全
    relationship: 'ai',
    examples: 'ai',
    greeting: 'ai',
    altGreetings: 'ai',
  })
  // 只保存用到的页面的链接与它支持的部分；页面的文字不进档案
  assert.deepEqual(character.sources, [
    {
      url: 'https://zh.wikipedia.org/wiki/派蒙_(原神)',
      title: '派蒙 (原神)',
      fields: ['basics', 'personality', 'quotes', 'world'],
    },
    {
      url: 'https://wiki.biligame.com/ys/派蒙语音',
      title: '派蒙语音',
      fields: ['personality', 'speech', 'quotes', 'scene'],
    },
  ])
  assert.ok(!JSON.stringify(character).includes('擔任嚮導'))
})

test('without sources everything is AI-completed and the card is marked unverified', () => {
  const assembled = assembleCard(OUTPUT, {
    type: 'canon',
    name: '派蒙',
    work: '原神',
    material: [],
    now: NOW,
  })
  assert.ok(assembled)
  const { character } = assembled
  assert.equal(character.unverified, true)
  assert.deepEqual(character.sources, [])
  assert.ok(Object.values(character.origin).every((by) => by === 'ai'))
  // 没有资料可以核对：台词照留（档案整体标着未经核实）
  assert.equal(character.quotes.length, 4)

  // 原创角色：不算「未经资料核实」，也不默认查证原作
  const original = assembleCard(OUTPUT, { type: 'original', name: '小满', material: [], now: NOW })
  assert.equal(original?.character.unverified, undefined)
  assert.equal(original?.character.source.type, 'original')
  assert.equal(original?.character.canonCheck, false)
  assert.equal(original?.character.origin.name, undefined)

  // 一项内容都没有：不算一张档案
  assert.equal(assembleCard({}, { type: 'canon', name: '派蒙', material: PAGES, now: NOW }), null)
  assert.equal(
    assembleCard(
      { personality: 42, quotes: 'x' },
      { type: 'canon', name: '派蒙', material: [], now: NOW }
    ),
    null
  )
  // 模型没有给 evidence：通读过的页面都算来源，内容按来自资料算
  const bare = assembleCard(
    { personality: '贪吃。' },
    { type: 'canon', name: '派蒙', material: [PAGES[0], { ...PAGES[1], full: false }], now: NOW }
  )
  assert.equal(bare?.character.origin.personality, 'source')
  assert.deepEqual(bare?.character.sources, [{ url: PAGES[0].url, title: PAGES[0].title }])
})

test('previewCard shows only the fields written so far', () => {
  assert.deepEqual(previewCard({ tagline: '向导', personality: '贪吃', quotes: [] }, '派蒙'), {
    tagline: '向导',
    personality: '贪吃',
  })
  assert.deepEqual(previewCard({ unknown: 1 }, '派蒙'), {})
})

// ---------- 重新查资料与 AI 修改 ----------

const stored = (): Character => {
  const assembled = assembleCard(OUTPUT, {
    type: 'canon',
    name: '派蒙',
    work: '原神',
    medium: '游戏',
    material: PAGES,
    now: NOW,
  })
  assert.ok(assembled)
  return createCharacter({ ...assembled.character, id: 'c-paimon' }, NOW)
}

test('a refresh never touches fields the user edited', () => {
  const base = stored()
  const { character: current } = applyPatch(
    base,
    { personality: '在我眼里，她其实很怕孤单。', world: '我自己写的世界观。' },
    'user',
    NOW + 1000
  )
  const fresh = assembleCard(
    {
      ...OUTPUT,
      personality: '新的性格描述。',
      world: '新的世界观。',
      background: '被旅行者钓起来之后一路同行。',
      timeline: '',
      greeting: '新的开场白。',
      evidence: { ...OUTPUT.evidence, background: [1] },
    },
    {
      type: 'canon',
      name: '派蒙',
      work: '原神',
      medium: '游戏',
      material: [PAGES[0], PAGES[1]],
      now: NOW + 2000,
    }
  )
  assert.ok(fresh)
  const diff = diffCards(current, fresh.character)
  // 用户改过的两项只列在 kept 里；新结果里空着的（timeline）不拿来覆盖；没变的不列
  assert.deepEqual(diff.kept.sort(), ['personality', 'world'])
  assert.deepEqual(
    diff.changes.map((change) => [change.field, change.origin]),
    [
      ['background', 'source'],
      ['greeting', 'ai'],
    ]
  )
  assert.equal(diff.changes[0].before, '')
  assert.equal(diff.changes[0].after, '被旅行者钓起来之后一路同行。')
  assert.equal(diff.researched, true)

  // 只采纳一项
  const { character: next, changed } = applyRefresh(current, diff, ['background'], NOW + 3000)
  // 资料页的列表跟着并入
  assert.deepEqual(changed.sort(), ['background', 'sources'])
  assert.equal(next.background, '被旅行者钓起来之后一路同行。')
  assert.equal(next.origin.background, 'source')
  assert.equal(next.greeting, current.greeting)
  assert.equal(next.personality, '在我眼里，她其实很怕孤单。')
  assert.equal(next.origin.personality, 'user')
  // 旧值进了修订记录，可以撤回
  assert.equal(next.revisions[0].fields.background, '')
  assert.equal(next.origin.sources, undefined)

  // 即使界面把用户改过的字段也传了进来，仍然不动
  const forced = applyRefresh(
    current,
    {
      ...diff,
      changes: [
        ...diff.changes,
        { field: 'personality', before: '', after: '强行覆盖', origin: 'source' },
      ],
    },
    ['personality', 'greeting'],
    NOW + 3000
  )
  assert.equal(forced.character.personality, '在我眼里，她其实很怕孤单。')
  assert.equal(forced.character.greeting, '新的开场白。')
  assert.equal(forced.character.origin.greeting, 'ai')
  // 什么都没采纳：原对象
  assert.equal(applyRefresh(current, diff, [], NOW + 3000).character, current)
})

test('accepting researched fields clears the unverified mark and merges sources', () => {
  const draft = assembleCard(OUTPUT, {
    type: 'canon',
    name: '派蒙',
    work: '原神',
    material: [],
    now: NOW,
  })
  assert.ok(draft)
  const current = createCharacter({ ...draft.character, id: 'c-paimon' }, NOW)
  assert.equal(current.unverified, true)
  const fresh = assembleCard(
    { ...OUTPUT, personality: '查过资料的性格。' },
    {
      type: 'canon',
      name: '派蒙',
      work: '原神',
      material: PAGES,
      now: NOW + 1000,
    }
  )
  assert.ok(fresh)
  const diff = diffCards(current, fresh.character)
  const fields = diff.changes.map((change) => change.field)
  assert.ok(fields.includes('personality'))
  // 没查资料时留下的、核对不过的台词，这次被核对过的替换
  assert.ok(fields.includes('quotes'))
  const { character: next } = applyRefresh(current, diff, fields, NOW + 2000)
  assert.equal(next.unverified, undefined)
  assert.equal(next.origin.personality, 'source')
  assert.equal(next.origin.sources, undefined)
  assert.equal(next.sources.length, 2)
  assert.equal(next.quotes.length, 3)
})

test('AI edits only touch editable fields and can be undone', () => {
  const character = stored()
  const changes = parseEdit(
    {
      changes: {
        personality: '嘴更毒了：贪吃、话多，损起人来一点不留情。',
        speech: { catchphrases: ['欸嘿', '你是不是笨蛋呀'] },
        tagline: character.tagline,
        name: '改名',
        userNotes: '不该动',
        quotes: [{ text: '编的台词', context: '' }],
        greeting: null,
        nonsense: 1,
      },
    },
    character
  )
  assert.deepEqual(changes.map((change) => change.field).sort(), ['personality', 'speech'])
  const speech = changes.find((change) => change.field === 'speech')
  // speech 只给了口头禅：其余沿用
  assert.deepEqual(speech?.after, { ...character.speech, catchphrases: ['欸嘿', '你是不是笨蛋呀'] })
  assert.deepEqual(parseEdit({ changes: {} }, character), [])
  assert.deepEqual(parseEdit({ summary: '没有 changes' }, character), [])
  assert.deepEqual(parseEdit(null, character), [])

  // 采纳后来历记为 ai，字段上可以恢复原样
  const patch = Object.fromEntries(changes.map((change) => [change.field, change.after]))
  const { character: edited } = applyPatch(character, patch, 'ai', NOW + 1000)
  assert.equal(edited.origin.personality, 'ai')
  assert.equal(isModified(edited, 'personality'), true)
  // 模型刚生成、没人动过的字段不算「已修改」
  assert.equal(isModified(edited, 'greeting'), false)
  assert.equal(restoreField(edited, 'personality', NOW + 2000).personality, character.personality)
})

test('describeValue renders every kind of field for the before/after view', () => {
  const character = stored()
  assert.equal(describeValue(character.personality, true), '贪吃、话多、讲义气。')
  assert.equal(describeValue(character.basics, true), '身份：向导')
  assert.equal(describeValue(character.altGreetings, true), '派蒙饿了！\n今天去哪儿？')
  assert.equal(
    describeValue(character.quotes[0], true),
    '「前面的区域，以后再来探索吧！」（走到边界时）'
  )
  assert.equal(describeValue(character.examples, true), '你：饿了吗\nTA：派蒙什么时候都能吃！')
  assert.equal(
    describeValue(character.relationships, true),
    '旅行者（同伴）：称呼对方「旅行者」；最信任的人'
  )
  assert.equal(
    describeValue(character.speech, true),
    '用名字称呼自己。\n自称：派蒙\n称呼你：你\n口头禅：欸嘿'
  )
  assert.equal(describeValue(character.basics, false), '身份: 向导')
  assert.equal(describeValue(undefined, true), '')
})

// ---------- 流程（用假的搜索、网页与模型） ----------

type Fake = {
  deps: BuilderDeps
  searches: string[]
  reads: string[]
  requests: ModelRequest[]
  steps: Progress[]
}

const fake = (options: {
  search?: (query: string) => SearchHit[]
  read?: (url: string) => string
  outputs: (string | Error)[]
  chunked?: boolean
}): Fake => {
  const state: Fake = { searches: [], reads: [], requests: [], steps: [], deps: undefined as never }
  let call = 0
  state.deps = {
    zh: true,
    now: () => NOW,
    say: (key, params) => `${key}${params ? JSON.stringify(params) : ''}`,
    search: async (query) => {
      state.searches.push(query)
      if (!options.search) {
        throw new BuilderError('search_unavailable')
      }
      return options.search(query)
    },
    read: async (url) => {
      state.reads.push(url)
      if (!options.read) {
        throw new Error('cannot read')
      }
      return { url, title: '', text: options.read(url) }
    },
    complete: async (request, _signal, onText) => {
      state.requests.push(request)
      const output = options.outputs[Math.min(call, options.outputs.length - 1)]
      call += 1
      if (output instanceof Error) {
        throw output
      }
      if (options.chunked) {
        for (let length = 40; length < output.length; length += 40) {
          onText?.(output.slice(0, length))
        }
      }
      onText?.(output)
      return output
    },
  }
  return state
}

const signal = () => new AbortController().signal

const wikiHits = (query: string): SearchHit[] => [
  hit('派蒙 (原神) - 维基百科', 'https://zh.wikipedia.org/wiki/派蒙_(原神)', `原神 派蒙 ${query}`),
  hit('派蒙语音 - 原神WIKI', 'https://wiki.biligame.com/ys/派蒙语音', '原神 派蒙 语音'),
  hit(
    '派蒙 - 萌娘百科',
    'https://mzh.moegirl.org.cn/派蒙',
    '原神',
    `派蒙：欸嘿。${'萌娘的摘录'.repeat(30)}`
  ),
]

const readPage = (url: string): string => {
  const page = PAGES.find((item) => item.url === url)
  if (!page) {
    throw new Error('blocked')
  }
  return page.text
}

test('identify searches once, asks the model once, and applies the gate', async () => {
  const candidates = JSON.stringify({
    candidates: [
      {
        name: '木之本樱',
        work: '魔卡少女樱',
        medium: '动画',
        summary: '库洛牌的主人',
        kind: 'fictional',
      },
      { name: '春野樱', work: '火影忍者', medium: '漫画', summary: '医疗忍者', kind: 'fictional' },
    ],
  })
  const run = fake({ search: wikiHits, outputs: [`好的：\n${candidates}`] })
  const result = await identify('  小樱 ', run.deps, signal(), (step) => run.steps.push(step))
  assert.deepEqual(run.searches, ['小樱 角色'])
  assert.equal(run.requests.length, 1)
  assert.equal(run.requests[0].thinking, false)
  assert.match(run.requests[0].system, /2026-12-05/)
  assert.match(run.requests[0].user, /用户输入：小樱/)
  assert.match(run.requests[0].user, /\[1\] 派蒙 \(原神\) - 维基百科 — 维基百科/)
  assert.equal(result.outcome.type, 'choose')
  assert.equal(result.searched, true)
  assert.equal(result.hits.length, 3)
  assert.deepEqual(result.calls, { searches: 1, reads: 0 })
  assert.deepEqual(
    run.steps.map((step) => step.state),
    ['active', 'done']
  )

  // 在世的真人：婉拒
  const living = fake({
    search: () => [],
    outputs: [JSON.stringify({ candidates: [{ name: '某位歌手', work: '', kind: 'living' }] })],
  })
  assert.equal((await identify('某位歌手', living.deps, signal())).outcome.type, 'declined')

  // 搜索用不了：照样请模型判断（真人的关口仍然有效），并注明没有搜索结果
  const offline = fake({
    outputs: [JSON.stringify({ candidates: [{ name: '某位歌手', work: '', kind: 'living' }] })],
  })
  const blind = await identify('某位歌手', offline.deps, signal())
  assert.equal(blind.outcome.type, 'declined')
  assert.equal(blind.searched, false)
  assert.match(offline.requests[0].user, /联网搜索暂时不可用/)

  // 找不到：空列表
  const none = fake({ search: () => [], outputs: ['{"candidates": []}'] })
  assert.deepEqual((await identify('不存在的人', none.deps, signal())).outcome, { type: 'none' })
})

test('unreadable model output is retried once, then reported', async () => {
  const twice = fake({ search: () => [], outputs: ['我不知道', '{"candidates": []}'] })
  assert.deepEqual((await identify('x', twice.deps, signal())).outcome, { type: 'none' })
  assert.equal(twice.requests.length, 2)

  const never = fake({ search: () => [], outputs: ['还是不知道'] })
  const steps: Progress[] = []
  await assert.rejects(
    identify('x', never.deps, signal(), (step) => steps.push(step)),
    (error: unknown) => error instanceof BuilderError && error.code === 'bad_output'
  )
  assert.equal(never.requests.length, 2)
  assert.equal(steps.at(-1)?.state, 'failed')

  // 模型服务本身的错误不重试，原样抛出
  const down = fake({ search: () => [], outputs: [new Error('503')] })
  await assert.rejects(identify('x', down.deps, signal()), /503/)
  assert.equal(down.requests.length, 1)
})

test('research stays within the search and read budget and collects material', async () => {
  const run = fake({ search: wikiHits, read: readPage, outputs: [] })
  const seed = wikiHits('seed')
  const found = await research(PAIMON, run.deps, signal(), (step) => run.steps.push(step), {
    seed,
    searchBudget: MAX_SEARCHES - 1,
  })
  // 「确认是哪一位」用掉一次，这里最多再搜四次；通读不超过六页
  assert.equal(run.searches.length, 4)
  assert.ok(run.reads.length <= MAX_READS)
  assert.deepEqual(found.calls, { searches: 4, reads: run.reads.length })
  assert.deepEqual(run.reads.sort(), [
    'https://mzh.moegirl.org.cn/派蒙',
    'https://wiki.biligame.com/ys/派蒙语音',
    'https://zh.wikipedia.org/wiki/派蒙_(原神)',
  ])
  // 读到的两页是正文；读不了的那一页用搜索摘录补上
  assert.deepEqual(
    found.material.map((item) => [item.site, item.full]),
    [
      ['维基百科', true],
      ['BWIKI', true],
      ['萌娘百科', false],
    ]
  )
  assert.ok(found.material.reduce((sum, item) => sum + item.text.length, 0) <= MATERIAL_BUDGET)
  // 进度：每次搜索、每一页各有开始与结束；读不了的标为失败
  const last = new Map(run.steps.map((step) => [step.id, step.state]))
  assert.equal(last.get('search-profile'), 'done')
  assert.equal(last.get('read-https://mzh.moegirl.org.cn/派蒙'), 'failed')
  assert.match(
    run.steps.find((step) => step.id === 'read-https://zh.wikipedia.org/wiki/派蒙_(原神)')?.text ??
      '',
    /builderStepRead\{"site":"维基百科"\}/
  )

  // 不带 seed：五次搜索全用上
  const full = fake({ search: wikiHits, read: readPage, outputs: [] })
  await research(PAIMON, full.deps, signal())
  assert.equal(full.searches.length, MAX_SEARCHES)
})

test('research reports when search is unavailable or nothing usable was found', async () => {
  const offline = fake({ outputs: [] })
  await assert.rejects(
    research(PAIMON, offline.deps, signal()),
    (error: unknown) => error instanceof BuilderError && error.code === 'search_unavailable'
  )
  // 搜到了，但没有一条说的是这个角色、也没有读到正文
  const empty = fake({
    search: () => [hit('无关的页面', 'https://example.com/x', '别的内容')],
    outputs: [],
  })
  await assert.rejects(
    research(PAIMON, empty.deps, signal()),
    (error: unknown) => error instanceof BuilderError && error.code === 'no_material'
  )
  // 这次搜索都失败了，但之前的搜索结果还在：用它们的摘录继续
  const seeded = fake({ outputs: [] })
  const found = await research(PAIMON, seeded.deps, signal(), () => {}, { seed: wikiHits('seed') })
  assert.deepEqual(
    found.material.map((item) => item.site),
    ['萌娘百科']
  )
  // 取消：不吞掉中止
  const controller = new AbortController()
  controller.abort(new Error('cancelled'))
  await assert.rejects(
    research(PAIMON, fake({ search: wikiHits, outputs: [] }).deps, controller.signal),
    /cancelled/
  )
})

test('synthesize writes the card from the sources and streams it section by section', async () => {
  const output = `\`\`\`json\n${JSON.stringify(OUTPUT, null, 2)}\n\`\`\``
  const run = fake({ outputs: [output], chunked: true })
  const partials: Partial<Character>[] = []
  const assembled = await synthesize(PAIMON, PAGES, run.deps, signal(), {
    onProgress: (step) => run.steps.push(step),
    onPartial: (card) => partials.push(card),
  })
  const [request] = run.requests
  // 不开思考：开了之后模型在思考里打完整份草稿，正文迟迟不出（见 synthesize 的说明）
  assert.equal(request.thinking, false)
  // 资料带着编号交给模型
  assert.match(request.user, /=== \[1\] 派蒙 \(原神\) — 维基百科 ===/)
  assert.match(request.user, /=== \[3\] 没有用到的一页 — example\.com ===/)
  assert.match(request.system, /派蒙（原名 Paimon），出自《原神》（游戏）/)
  assert.equal(assembled.character.quotes.length, 3)
  assert.equal(assembled.character.origin.personality, 'source')
  // 档案一段段出现：先有一句话介绍，后来才有性格、台词与开场白
  assert.ok(partials.length > 3)
  assert.equal(partials[0].personality, undefined)
  assert.ok(partials.some((card) => card.tagline !== undefined && card.personality === undefined))
  assert.ok(partials.at(-1)?.greeting)
  // 写档案的各个阶段依次出现并结束
  const ids = [...new Set(run.steps.map((step) => step.id))]
  assert.deepEqual(ids, [
    'write-think',
    'write-personality',
    'write-speech',
    'write-quotes',
    'write-relations',
    'write-background',
    'write-greeting',
  ])
  assert.ok(ids.every((id) => run.steps.findLast((step) => step.id === id)?.state === 'done'))

  // 没有资料：换成凭自己了解起草的提示词，档案标上未经核实
  const blind = fake({ outputs: [JSON.stringify(OUTPUT)] })
  const draft = await synthesize(PAIMON, [], blind.deps, signal())
  assert.match(blind.requests[0].system, /联网搜索不可用/)
  assert.equal(draft.character.unverified, true)

  // 第一次没写完（开场白还没出来就断了）：重试一次，用写完的那份；两次都没写完，就用写出来的部分
  const { greeting: _greeting, altGreetings: _alt, storyGreeting: _story, ...unfinished } = OUTPUT
  const cut = fake({ outputs: [JSON.stringify(unfinished).slice(0, -1), JSON.stringify(OUTPUT)] })
  assert.equal(
    (await synthesize(PAIMON, PAGES, cut.deps, signal())).character.greeting,
    OUTPUT.greeting
  )
  assert.equal(cut.requests.length, 2)
  const stuck = fake({ outputs: [JSON.stringify(unfinished).slice(0, -1)] })
  const half = await synthesize(PAIMON, PAGES, stuck.deps, signal())
  assert.equal(stuck.requests.length, 2)
  assert.equal(half.character.greeting, '')
  assert.equal(half.character.personality, OUTPUT.personality)

  // 第一次输出没有内容：重试一次
  const retry = fake({ outputs: ['{}', JSON.stringify(OUTPUT)] })
  assert.equal((await synthesize(PAIMON, PAGES, retry.deps, signal())).character.name, '派蒙')
  assert.equal(retry.requests.length, 2)
  const failed = fake({ outputs: ['{"personality": ""}'] })
  const steps: Progress[] = []
  await assert.rejects(
    synthesize(PAIMON, PAGES, failed.deps, signal(), { onProgress: (step) => steps.push(step) }),
    (error: unknown) => error instanceof BuilderError && error.code === 'bad_output'
  )
  assert.equal(steps.at(-1)?.state, 'failed')
})

test('refresh re-researches and proposes a diff without changing the card', async () => {
  const { character: current } = applyPatch(
    stored(),
    { personality: '我自己的理解。' },
    'user',
    NOW + 1
  )
  const run = fake({
    search: wikiHits,
    read: readPage,
    outputs: [
      JSON.stringify({ ...OUTPUT, personality: '新查到的性格。', world: '新查到的世界观。' }),
    ],
  })
  const before = JSON.stringify(current)
  const { diff, calls } = await refresh(current, run.deps, signal())
  assert.equal(JSON.stringify(current), before)
  // 没有「确认是哪一位」这一步：五次搜索都用来查资料；别名里的原文名也用上
  assert.deepEqual(calls, { searches: 5, reads: 3 })
  assert.ok(run.searches.includes('Paimon 原神'))
  assert.deepEqual(diff.kept, ['personality'])
  assert.deepEqual(
    diff.changes.map((change) => change.field),
    ['world']
  )
})

test('original drafts, AI edits and new greetings go through the same checks', async () => {
  const original = fake({ outputs: [JSON.stringify({ ...OUTPUT, quotes: [] })] })
  const draft = await draftOriginal('小满', '住在旧书店楼上的调香师', original.deps, signal())
  assert.equal(draft.character.source.type, 'original')
  assert.ok(Object.values(draft.character.origin).every((by) => by === 'ai'))
  assert.match(original.requests[0].user, /名字：小满\n描述：住在旧书店楼上的调香师/)
  assert.equal(original.requests[0].thinking, false)

  const character = stored()
  const edit = fake({
    outputs: [
      JSON.stringify({ changes: { personality: '更毒舌了。' }, summary: '性格改得更毒舌' }),
    ],
  })
  const proposal = await editWithAi(character, ' 把她写得更毒舌一点 ', edit.deps, signal())
  assert.deepEqual(proposal, {
    changes: [
      { field: 'personality', before: character.personality, after: '更毒舌了。', origin: 'ai' },
    ],
    summary: '性格改得更毒舌',
  })
  assert.match(edit.requests[0].user, /用户的修改要求：把她写得更毒舌一点$/)
  // 档案里不该改的字段不交给模型去改，但名字与「我的理解」会给它看
  assert.match(edit.requests[0].user, /"name": "派蒙"/)

  const greeting = fake({
    outputs: [
      JSON.stringify({
        greeting: '（探头）喂，你在发什么呆？',
        altGreetings: ['饿了！', '（探头）喂，你在发什么呆？'],
      }),
    ],
  })
  assert.deepEqual(await regenerateGreeting(character, greeting.deps, signal()), {
    greeting: '（探头）喂，你在发什么呆？',
    altGreetings: ['饿了！'],
  })
  // 和现在的一样、或者没写出来：重试后报错
  const same = fake({ outputs: [JSON.stringify({ greeting: character.greeting })] })
  await assert.rejects(regenerateGreeting(character, same.deps, signal()), BuilderError)
  assert.equal(same.requests.length, 2)
})

test('a rewritten greeting must differ from the alternatives already on the card', async () => {
  // 复现：现在的开场白是 B，备选里有 A；模型把 A 原样当作新的开场白交回来
  const character = { ...stored(), greeting: '开场白 B', altGreetings: ['开场白 A'] }
  const echo = fake({
    outputs: [
      JSON.stringify({ greeting: '开场白 A', altGreetings: ['新的一段'] }),
      JSON.stringify({ greeting: '全新的开场白', altGreetings: ['新的一段'] }),
    ],
  })
  const result = await regenerateGreeting(character, echo.deps, signal())
  assert.equal(echo.requests.length, 2)
  assert.equal(result.greeting, '全新的开场白')
})

// ---------- 提示词 ----------

test('every builder prompt states the shared rules in both languages', () => {
  const character = stored()
  for (const zh of [true, false]) {
    const prompts = [
      buildIdentifyPrompt('派蒙', [], NOW, zh),
      buildSynthesizePrompt(PAIMON, PAGES, NOW, zh),
      buildKnowledgePrompt(PAIMON, NOW, zh),
      buildOriginalPrompt('小满', '调香师', NOW, zh),
      buildEditPrompt(character, '更毒舌', NOW, zh),
      buildGreetingPrompt(character, NOW, zh),
    ]
    for (const prompt of prompts) {
      // 给出今天的日期；只输出一个 JSON 对象
      assert.match(prompt.system, /2026-12-05/)
      assert.match(
        prompt.system,
        zh ? /只输出一个 JSON 对象/ : /Output a single JSON object and nothing else/
      )
    }
    // 资料与用户写的内容只是数据（没有资料的那一份除外）
    for (const prompt of [prompts[0], prompts[1], prompts[3], prompts[4], prompts[5]]) {
      assert.match(prompt.system, zh ? /只是(数据|素材)/ : /(data|material) only/)
    }
    // 输出语言跟随界面语言
    assert.match(prompts[1].system, zh ? /简体中文/ : /Write everything in English/)
  }
  const synth = buildSynthesizePrompt(PAIMON, PAGES, NOW, true).system
  for (const rule of [
    '只写资料支持的内容',
    '逐字摘录',
    '官方中文版',
    'TA 怎么称呼对方',
    '不超过 30 个字',
    'evidence',
  ]) {
    assert.ok(synth.includes(rule), rule)
  }
  // 历史人物：说明「原作」指什么
  assert.match(
    buildSynthesizePrompt(
      { ...PAIMON, name: '李白', work: '', kind: 'historical' },
      PAGES,
      NOW,
      true
    ).system,
    /TA 是历史人物/
  )
  // 没有资料的那一份不要求 evidence
  assert.ok(!buildKnowledgePrompt(PAIMON, NOW, true).system.includes('evidence'))
  // 故事模式的开场白从场景写起
  assert.match(buildGreetingPrompt({ ...character, mode: 'story' }, NOW, true).system, /故事模式/)
})

test('every builder failure reads as a sentence in the app language, never the raw error', async () => {
  // 这条链路连带引入桌面端的接口，那里在加载时访问 window：先垫一个空的再引入
  ;(globalThis as { window?: unknown }).window ??= {}
  const { ApiError } = await import('../src/services/api/client.ts')
  const { describeBuilderError } = await import('../src/services/characters/builder/live.ts')
  const { useSettings } = await import('../src/services/settings.ts')
  const http = (status: number, code?: string, message = 'upstream said: weird_thing') =>
    new ApiError('http', message, status, undefined, code)
  const failures = [
    http(401, 'unauthorized'),
    http(403, 'key_disabled'),
    http(429, 'quota_exceeded'),
    http(402),
    http(413),
    http(400, 'content_filtered'),
    http(400, 'data_inspection_failed'),
    http(503, 'daily_capacity'),
    http(429, 'rate_limited'),
    http(503, 'busy'),
    http(400, undefined, 'maximum context length is 32768 tokens'),
    http(400, 'weird_thing'),
    new ApiError('network', 'fetch failed'),
    new Error('weird_thing'),
    'weird_thing',
  ]
  for (const locale of ['zh-CN', 'en-US'] as const) {
    useSettings.setState({ locale })
    const texts = failures.map((failure) => describeBuilderError(failure))
    for (const text of texts) {
      assert.ok(text && !/weird_thing|upstream|fetch failed|maximum context/.test(text), text)
      assert.ok(!text.includes('{'), text)
      if (locale === 'zh-CN') {
        assert.match(text, /[\u4e00-\u9fff]/)
      }
    }
    // 内容审核与全站用量到顶各有自己的说法，不落到「出了点问题」
    assert.notEqual(texts[5], describeBuilderError(http(400, 'weird_thing')))
    assert.notEqual(texts[7], describeBuilderError(http(400, 'weird_thing')))
  }
  useSettings.setState({ locale: 'zh-CN' })
})
