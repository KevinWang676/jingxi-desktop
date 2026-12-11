import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  CHUNK_MAX,
  FIRST_CHUNK_MAX,
  FIRST_CHUNK_MIN,
  nextSpeechChunks,
  prepareSpeech,
  previewChunks,
  SPEECH_START,
  toSpeakable,
  type SpeechProgress,
} from '../src/services/voice/prepare.ts'

const count = (text: string) => Array.from(text).length

/** 把正文一点点喂进去，模拟流式输出；返回每一步交出的小段与全部小段 */
const stream = (
  pieces: string[],
  options: { readNarration?: boolean; eager?: boolean | ((step: number) => boolean) } = {}
) => {
  let text = ''
  let progress: SpeechProgress = SPEECH_START
  const steps: string[][] = []
  pieces.forEach((piece, step) => {
    text += piece
    const eager = typeof options.eager === 'function' ? options.eager(step) : options.eager
    const result = nextSpeechChunks(text, progress, {
      readNarration: options.readNarration,
      eager: eager ?? true,
    })
    progress = result.progress
    steps.push(result.chunks)
  })
  const last = nextSpeechChunks(text, progress, {
    readNarration: options.readNarration,
    final: true,
  })
  steps.push(last.chunks)
  return { steps, all: steps.flat(), text }
}

test('narration in brackets is skipped, exactly as it is styled on screen', () => {
  assert.deepEqual(prepareSpeech('（抬头看了你一眼）来了？'), ['来了？'])
  // 句中去掉旁白的地方留一个停顿
  assert.deepEqual(prepareSpeech('好啊（笑）那就走吧（伸手）'), ['好啊，那就走吧'])
  // 嵌套的括号整段去掉
  assert.deepEqual(prepareSpeech('（他笑了（很轻）一下）嗯。'), ['嗯。'])
  // 半角括号：句首句尾才是旁白，句中的 f(x) 照常读
  assert.deepEqual(prepareSpeech('你来了。(抬头) 坐。'), ['你来了。 坐。'])
  assert.equal(toSpeakable('调用 f(x) 得到结果。'), '调用 f(x) 得到结果。')
  // 没写完的全角括号在段落末尾按旁白处理（与界面一致）
  assert.deepEqual(prepareSpeech('走吧（回头看'), ['走吧'])
})

test('a reply with nothing speakable yields no chunks', () => {
  assert.deepEqual(prepareSpeech('（只是看着你，没有说话）'), [])
  assert.deepEqual(prepareSpeech('*轻轻点头*'), [])
  assert.deepEqual(prepareSpeech('……'), [])
  assert.deepEqual(prepareSpeech('😊👍'), [])
  assert.deepEqual(prepareSpeech('```js\nconsole.log(1)\n```'), [])
  assert.deepEqual(prepareSpeech(''), [])
  assert.deepEqual(prepareSpeech('   \n\n  '), [])
  assert.deepEqual(prepareSpeech('[citation:1][citation:2]'), [])
})

test('readNarration keeps the bracketed text without the brackets', () => {
  assert.deepEqual(prepareSpeech('好啊（笑）那就走吧（伸手）', { readNarration: true }), [
    '好啊，笑，那就走吧，伸手',
  ])
  assert.deepEqual(prepareSpeech('（他笑了（很轻）一下）嗯。', { readNarration: true }), [
    '他笑了 很轻 一下，嗯。',
  ])
  assert.deepEqual(prepareSpeech('（只是看着你，没有说话）', { readNarration: true }), [
    '只是看着你，没有说话',
  ])
  // 星号里的动作不是括号旁白，开关不影响它
  assert.deepEqual(prepareSpeech('*叹气* 好吧。', { readNarration: true }), ['好吧。'])
})

test('asterisk actions, citations, urls, code and markdown symbols are dropped', () => {
  assert.deepEqual(prepareSpeech('*轻轻叹气* 你啊……**真的**让人放心不下。'), [
    '你啊……真的让人放心不下。',
  ])
  assert.deepEqual(prepareSpeech('明天有雨[citation:1]，记得带伞[citation:12]。[citation:无]'), [
    '明天有雨，记得带伞。',
  ])
  assert.deepEqual(prepareSpeech('看这里 https://example.com/a_b?x=1 就知道了。'), [
    '看这里 就知道了。',
  ])
  assert.deepEqual(prepareSpeech('官网是 www.example.com。'), ['官网是。'])
  assert.deepEqual(prepareSpeech('点[这个链接](https://example.com)看看。'), ['点这个链接看看。'])
  assert.deepEqual(prepareSpeech('运行 `npm i` 即可。'), ['运行，即可。'])
  assert.deepEqual(prepareSpeech('先装依赖：\n\n```bash\nnpm install\n```\n\n然后就能用了。'), [
    '先装依赖：然后就能用了。',
  ])
  assert.deepEqual(prepareSpeech('# 小标题\n\n~~不要~~ 要这个 __重点__。'), [
    '小标题，不要 要这个 重点。',
  ])
  assert.deepEqual(prepareSpeech('> 引用的一句话。'), ['引用的一句话。'])
  // 公式不读
  assert.deepEqual(prepareSpeech('答案是 $x^2$ 没错。'), ['答案是，没错。'])
})

test('tables, emoji, thinking and tool blocks are dropped', () => {
  assert.deepEqual(
    prepareSpeech('对比如下：\n\n| 名称 | 价格 |\n| --- | --- |\n| 苹果 | 3 |\n\n就这些。'),
    ['对比如下：就这些。']
  )
  assert.deepEqual(prepareSpeech('完成啦🎉👍🏻！太好了 ❤️'), ['完成啦！太好了'])
  assert.deepEqual(prepareSpeech('🇨🇳 你好 1️⃣'), ['你好 1'])
  assert.deepEqual(prepareSpeech('<think>我想想怎么回答</think>好的，没问题。'), ['好的，没问题。'])
  assert.deepEqual(prepareSpeech('<think>还没想完'), [])
  assert.deepEqual(prepareSpeech('<tool_call>{"name":"search"}</tool_call>查到了，是周五。'), [
    '查到了，是周五。',
  ])
})

test('lists and headings become sentences with a pause between lines', () => {
  assert.deepEqual(prepareSpeech('要买的东西：\n\n- 苹果\n- 香蕉\n- 牛奶'), [
    '要买的东西：',
    '苹果，香蕉，牛奶',
  ])
  assert.deepEqual(prepareSpeech('第一行\n第二行。\nHello\nworld'), [
    '第一行，第二行。',
    'Hello, world',
  ])
})

test('sentences split on Chinese and Western punctuation and group under the limits', () => {
  const text =
    '今天真冷。你穿够了吗？别感冒了！我给你带了热茶……趁热喝吧。' +
    '对了，昨天你说想看的那本书，我在图书馆找到了，就放在你桌上，记得去拿。' +
    '还有，周末的约定别忘了，我们说好要一起去看海的，这次可不许再放我鸽子。'
  const chunks = prepareSpeech(text)
  assert.equal(chunks.join(''), text)
  // 开头两段短（声音来得早），之后放开到 36 字
  assert.deepEqual(chunks, [
    '今天真冷。你穿够了吗？',
    '别感冒了！我给你带了热茶……趁热喝吧。',
    '对了，昨天你说想看的那本书，我在图书馆找到了，就放在你桌上，记得去拿。',
    '还有，周末的约定别忘了，我们说好要一起去看海的，这次可不许再放我鸽子。',
  ])
  assert.ok(count(chunks[0]) <= FIRST_CHUNK_MAX && count(chunks[1]) <= FIRST_CHUNK_MAX)
  for (const chunk of chunks) {
    assert.ok(count(chunk) <= CHUNK_MAX, chunk)
    assert.match(chunk, /[。！？…]$/)
  }
  // 连续的句读与紧跟的引号留在同一句
  assert.deepEqual(prepareSpeech('真的？！太好了……'), ['真的？！太好了……'])
  // 英文句点后面是空格才算一句结束，小数点不算
  assert.deepEqual(prepareSpeech('Hello there. How are you? Version 3.14 is out!'), [
    'Hello there.',
    'How are you?',
    'Version 3.14 is out!',
  ])
})

test('the first chunk is the shortest natural opening, so that sound starts early', () => {
  // 第一句比较长：先读开头的从句（不少于 6 个字）；第二段同样不超过 25 字，在从句处断开
  assert.deepEqual(
    prepareSpeech('今天天气真好，我们出去走走吧，去公园或者河边都可以，你觉得怎么样呢？我都行。'),
    ['今天天气真好，', '我们出去走走吧，去公园或者河边都可以，', '你觉得怎么样呢？我都行。']
  )
  assert.equal(
    prepareSpeech('今天有点安静，屏幕亮着的时候我就浮上来看看。没什么特别的事。')[0],
    '今天有点安静，'
  )
  // 开头的从句太短（不到 6 个字）时往后取一个
  assert.equal(
    prepareSpeech('好的好的，没问题，那我们明天早上八点在学校门口见面吧。')[0],
    '好的好的，没问题，'
  )
  // 没有合适的从句（都不到 6 个字）：整句读
  assert.equal(
    prepareSpeech('嗯，好的，那我们明天早上八点在学校门口见面吧。')[0],
    '嗯，好的，那我们明天早上八点在学校门口见面吧。'
  )
  // 开头几句都很短：凑够 6 个字就交出，不必攒满 25 字
  const chunks = prepareSpeech(
    '嗯。好。我知道了。那我们明天早上八点在学校门口见面，不见不散，记得带上你的相机。'
  )
  assert.equal(chunks[0], '嗯。好。我知道了。')
  // 短句后面跟着长句：短句带上长句开头的从句
  assert.equal(
    prepareSpeech('嗯。今天有点安静，屏幕亮着的时候我就浮上来看看。')[0],
    '嗯。今天有点安静，'
  )
  // 不长的一句（12 字以内）整句读，不切
  assert.deepEqual(prepareSpeech('好的，没问题。我这就去办。'), ['好的，没问题。', '我这就去办。'])
  // 第一句没有任何标点可切时：也不超过 25 字，平均切开，后半与下一句并成第二段
  const long = '这是一句没有任何标点符号但是又特别特别长的开头用来看看会发生什么事情'
  assert.deepEqual(prepareSpeech(`${long}。后面还有一句。`), [
    '这是一句没有任何标点符号但是又特别特',
    '别长的开头用来看看会发生什么事情。后面还有一句。',
  ])
  // 后面只剩一点零头时一并带上，不为两三个字单独请求一次
  assert.deepEqual(prepareSpeech('我知道了，谢谢你。好。'), ['我知道了，谢谢你。好。'])
  assert.deepEqual(prepareSpeech('嗯。'), ['嗯。'])
  for (const text of ['今天真冷。你穿够了吗？别感冒了！', '「你来了。」她说。然后转身走了。']) {
    assert.ok(count(prepareSpeech(text)[0]) <= FIRST_CHUNK_MAX)
  }
})

test('the first two segments never exceed 25 characters, even without clause marks', () => {
  // 37 字、没有从句标点的中文开头；75 字的英文开头
  const chinese =
    '我今天在回家的路上看到一只特别可爱的小猫咪它一直跟着我走了好远好远的路。然后我就把它带回家了。'
  const english =
    'I saw the cutest little cat on my way home today and it followed me for blocks. So I took it home.'
  for (const text of [chinese, english]) {
    const chunks = prepareSpeech(text)
    assert.ok(count(chunks[0]) <= FIRST_CHUNK_MAX, chunks[0])
    assert.ok(count(chunks[1]) <= FIRST_CHUNK_MAX, chunks[1])
    assert.ok(count(chunks[0]) >= FIRST_CHUNK_MIN, chunks[0])
    for (const chunk of chunks) {
      assert.ok(count(chunk) <= CHUNK_MAX, chunk)
    }
    assert.equal(chunks.join('').replace(/\s/g, ''), text.replace(/\s/g, ''))
  }
  // 英文在空格处切开
  assert.equal(prepareSpeech(english)[0], 'I saw the cutest little')
  // 流式输出时也一样：还没写完的长句先切出开头（不超过 25 字）
  const { steps, all } = stream([chinese.slice(0, 30), chinese.slice(30)])
  assert.equal(steps[0].length, 1)
  assert.ok(count(steps[0][0]) <= FIRST_CHUNK_MAX)
  assert.ok(count(all[1]) <= FIRST_CHUNK_MAX)
  // 一条常见长度（约 200 字）的回答：每段都不超过 36 字
  const reply =
    '（抬头看了你一眼）来了？今天怎么这么晚，我等你好久了。先进来吧，外面冷。她让开门口，转身往里走。' +
    '桌上有热茶，是你喜欢的那种，我特意早上去楼下那家店买的，老板还多送了一包饼干给我。' +
    '要加糖吗？不加也行，反正你总说太甜了对牙齿不好，可是每次又偷偷多放半勺，我都看见了哦。'
  const segments = prepareSpeech(reply)
  assert.deepEqual(segments.map(count), [11, 16, 12, 28, 18, 31, 7])
})

test('a very long sentence without punctuation is split evenly under the limit', () => {
  // 平均切开，不会最后剩下一小截；开头两段不超过 25 字
  const chunks = prepareSpeech('啊'.repeat(200))
  assert.deepEqual(chunks.map(count), [17, 17, 34, 33, 33, 33, 33])
  // 有从句标点时在标点处切，而不是硬切
  const clause = `${'好'.repeat(20)}，${'的'.repeat(20)}，${'是'.repeat(30)}。`
  assert.deepEqual(prepareSpeech(clause), [
    `${'好'.repeat(20)}，`,
    `${'的'.repeat(20)}，`,
    `${'是'.repeat(30)}。`,
  ])
  // 代理对（扩展区汉字）不会被切成两半
  const rare = '𠮷'.repeat(100)
  const pieces = prepareSpeech(rare)
  assert.deepEqual(pieces.map(count), [17, 17, 33, 33])
  assert.equal(pieces.join(''), rare)
})

test('segments never cut a number or a western word in half', () => {
  const samples = [
    '我昨天买了一台iPhone15，花了5,999.99元，比去年的价格便宜了大约百分之十二点五左右，真的很划算呢你觉得呢我觉得还可以吧。',
    '会议改到了明天下午12:30开始请大家提前十分钟到会议室准备好材料和电脑以及投影仪的转接头3.1415926535897932是圆周率。',
    'Once upon a time there was a little girl who lived in a village near the forest, and she didn’t like the dark at all.',
    '我们的版本号是v2.10.3这个版本修复了COVID-19相关的统计错误还有百分之50%的性能提升以及更多的小问题都一并处理掉了。',
  ]
  const WORD = /[\p{N}A-Za-z]/u
  for (const text of samples) {
    const chunks = prepareSpeech(text)
    assert.equal(chunks.join('').replace(/\s/g, ''), text.replace(/\s/g, ''), text)
    let seam = 0
    chunks.forEach((chunk, index) => {
      assert.ok(count(chunk) <= (index < 2 ? FIRST_CHUNK_MAX : CHUNK_MAX), chunk)
      seam = text.indexOf(chunk, seam) + chunk.length
      const next = chunks[index + 1]
      if (next) {
        // 交界处在原文里不是同一个词的两半（中间没有空格的两个字母或数字），也不是 3.|14 这样的数字中间
        assert.ok(!(WORD.test(text[seam - 1]) && WORD.test(text[seam])), `${chunk} | ${next}`)
        assert.ok(!(/\d[.,:]$/.test(chunk) && /^\d/.test(next)), `${chunk} | ${next}`)
        // 标点不会落在下一段开头
        assert.doesNotMatch(next, /^[，。、；：！？…,.;:!?%」』”’）)]/u, next)
      }
    })
  }
  // 数字与单词在两段的交界处保持完整
  assert.deepEqual(prepareSpeech(samples[0]).slice(0, 2), [
    '我昨天买了一台iPhone15，',
    '花了5,999.99元，',
  ])
})

test('sentences inside one pair of quotes stay together when they fit', () => {
  // 第一段：够读了也不停在引号中间，放得下就把这对引号里的话带完整
  assert.deepEqual(
    prepareSpeech('「你来了吗？我等你好久了。」她说。然后转身走了，头也不回地消失在走廊的尽头。'),
    ['「你来了吗？我等你好久了。」', '她说。然后转身走了，头也不回地消失在走廊的尽头。']
  )
  // 之后的段：宁可短一点，也在引号外面断开；引号本身放不下一段时在里面的句子边界断开
  const lead = '他沉默了很久，才慢慢抬起头来，看着窗外已经暗下来的天色，轻声开口。'
  const quote = '“我其实一直都知道。只是不想承认罢了。毕竟承认了，就再也回不去了。'
  const quoteEnd = '你明白这种感觉吗？我想你是明白的。”'
  assert.ok(count(lead) + count(quote) > CHUNK_MAX)
  assert.deepEqual(prepareSpeech(`我都知道了。好。${lead}${quote}${quoteEnd}`), [
    '我都知道了。',
    '好。',
    lead,
    quote,
    quoteEnd,
  ])
  // 放得下时自然并在一段里，引号同样是完整的
  assert.deepEqual(prepareSpeech('我都知道了。他轻声开口。“我知道。只是不想承认。”'), [
    '我都知道了。',
    '他轻声开口。“我知道。只是不想承认。”',
  ])
  // 引号本身比一段还长：只能在里面的句子边界断开
  const huge = `「${'这是很长的一句话，说也说不完。'.repeat(8)}」`
  for (const chunk of prepareSpeech(huge)) {
    assert.ok(count(chunk) <= CHUNK_MAX)
  }
  assert.equal(prepareSpeech(huge).join(''), huge)
  // 没有配对的左引号不算引号
  assert.deepEqual(prepareSpeech('他说“好。然后就走了。'), ['他说“好。然后就走了。'])
})

test('no chunk is empty or punctuation only', () => {
  const samples = [
    '……\n\n。。。\n\n你好。\n\n！！！',
    '「……」\n嗯。',
    '（笑）……（沉默）好。',
    '- \n- 苹果\n- ',
  ]
  for (const sample of samples) {
    const chunks = prepareSpeech(sample)
    assert.ok(chunks.length > 0, sample)
    for (const chunk of chunks) {
      assert.match(chunk, /[\p{L}\p{N}]/u, `${sample} → ${chunk}`)
      assert.equal(chunk, chunk.trim())
    }
  }
})

test('previewChunks takes only the opening of a long line', () => {
  const line = '我会一直在这里等你。无论多久都可以。' + '因为这是我们的约定。'.repeat(20)
  // 并成一段：试听只请求一次
  assert.deepEqual(previewChunks(line, 40), [
    '我会一直在这里等你。无论多久都可以。因为这是我们的约定。',
  ])
  assert.deepEqual(previewChunks(line, 20), ['我会一直在这里等你。'])
  assert.deepEqual(previewChunks('你好，我是鲸喜，一只住在你电脑里的小鲸鱼。我该怎么称呼你？'), [
    '你好，我是鲸喜，一只住在你电脑里的小鲸鱼。我该怎么称呼你？',
  ])
  assert.deepEqual(previewChunks('（沉默）'), [])
})

test('streaming: sentences are handed over as soon as they are complete', () => {
  const { steps } = stream(['我来', '晚了一点。今天', '怎么样？', '我等你好久', '了。'])
  assert.deepEqual(steps, [[], ['我来晚了一点。'], ['今天怎么样？'], [], ['我等你好久了。'], []])
  // 第一句太短（不到 6 个字）：等下一句一起交
  assert.deepEqual(stream(['嗯。', '好。', '我知道了。', '明天见。']).steps, [
    [],
    [],
    ['嗯。好。我知道了。'],
    ['明天见。'],
    [],
  ])
  // 正文到此为止：再短也交出
  assert.deepEqual(stream(['嗯。']).steps, [[], ['嗯。']])
})

test('streaming and one-shot preparation speak the same words', () => {
  const text =
    '（抬头看了你一眼）来了？今天怎么这么晚，我等你好久了。*叹气* 「先进来吧。外面冷。」' +
    '她让开门口，转身往里走。\n\n桌上有热茶[citation:1]，是你喜欢的那种。要加糖吗？（歪头）不加也行。'
  const pieces = text.match(/[\s\S]{1,3}/g) ?? []
  const strip = (chunks: string[]) => chunks.join('').replace(/[\s，,]/g, '')
  for (const readNarration of [false, true]) {
    const whole = prepareSpeech(text, { readNarration })
    assert.equal(strip(stream(pieces, { readNarration }).all), strip(whole))
    assert.equal(strip(stream(pieces, { readNarration, eager: false }).all), strip(whole))
    // 每个字符单独到达
    assert.equal(strip(stream(Array.from(text), { readNarration }).all), strip(whole))
  }
})

test('streaming never speaks narration, code or citations that are still being written', () => {
  const cases: [string[], RegExp][] = [
    [['你好。（抬', '头看了一眼）', '坐吧。'], /抬|头看/],
    [['你好。(叹', '气) 行吧。'], /叹|气/],
    [['好的。*轻轻', '点头* 走吧。'], /轻轻|点头/],
    [['用 `npm', ' install` 就行。好了。'], /npm|install/],
    [['明天有雨。[cita', 'tion:3] 带伞。'], /cita|tion|3/],
    [['想好了。<thi', 'nk>其实没有</think>就这样。'], /thi|其实/],
    [['如下。\n\n| 名称 | 价格 |\n', '| --- | --- |\n| 苹果 | 3 |\n\n完。'], /名称|价格|苹果/],
  ]
  for (const [pieces, forbidden] of cases) {
    const { all } = stream(pieces)
    assert.ok(all.length > 0, pieces.join(''))
    for (const chunk of all) {
      assert.doesNotMatch(chunk, forbidden, `${pieces.join('|')} → ${chunk}`)
    }
  }
})

test('streaming waits for an open quote to close, but not forever', () => {
  // 引号没关：先不交，关了再一起交
  const { steps } = stream(['我都知道了。', '「你来了。', '我等你好久了。', '」她说。'])
  assert.deepEqual(steps, [['我都知道了。'], [], [], ['「你来了。我等你好久了。」她说。'], []])
  // 第一段也一样：放得下就等引号关上
  assert.deepEqual(stream(['「你来了吗？', '我等你好久了。', '」她说。']).steps, [
    [],
    [],
    ['「你来了吗？我等你好久了。」', '她说。'],
    [],
  ])
  // 引号里的话放不下一段了：不再等
  const long = stream([
    '我都知道了。「',
    ...Array.from({ length: 12 }, () => '这是很长的一句话，说也说不完。'),
  ])
  assert.ok(long.steps.slice(0, -1).flat().length >= 2)
  const opening = stream([
    '「',
    ...Array.from({ length: 6 }, () => '这是很长的一句话，说也说不完。'),
  ])
  assert.ok(opening.steps.slice(0, 3).flat().length >= 1)
})

test('streaming batches sentences when the voice service has no free slot', () => {
  const sentences = [
    '我都知道了。',
    '明天见。',
    '路上小心。',
    '到了给我发消息。',
    '我会等你的消息的。',
    '别忘了。',
  ]
  // 一直有空位：写完一句交一句
  assert.deepEqual(stream(sentences, { eager: true }).steps, [
    ...sentences.map((text) => [text]),
    [],
  ])
  // 第一句之后没有空位：第二段攒到 25 字交出，其余攒着，正文写完时一起交
  assert.deepEqual(stream(sentences, { eager: (step) => step === 0 }).steps, [
    ['我都知道了。'],
    [],
    [],
    [],
    ['明天见。路上小心。到了给我发消息。'],
    [],
    ['我会等你的消息的。别忘了。'],
  ])
  // 攒满一段（36 字）就交，不等正文写完
  const many = Array.from({ length: 12 }, (_, index) => `这是第${index + 1}句话，内容不长不短。`)
  const batched = stream(many, { eager: (step) => step === 0 })
  assert.ok(batched.steps.slice(1, -1).flat().length >= 1)
  for (const chunk of batched.all) {
    assert.ok(count(chunk) <= CHUNK_MAX)
  }
})

test('streaming hands over the opening clause of a long first sentence early', () => {
  const { steps } = stream([
    '今天天气真好，',
    '我们出去走走吧，去公园',
    '或者河边都可以，你觉得怎么样呢',
    '？我都行。',
  ])
  // 第一句还没写完，但看得出不短了（超过 12 字）：开头的从句先读
  assert.deepEqual(steps.slice(0, 2), [[], ['今天天气真好，']])
  assert.equal(
    steps.flat().join(''),
    '今天天气真好，我们出去走走吧，去公园或者河边都可以，你觉得怎么样呢？我都行。'
  )
})

test('streaming a long unpunctuated run emits full pieces as they fill', () => {
  const { steps, all } = stream(['啊'.repeat(100), '啊'.repeat(100)])
  // 开头两段不超过 25 字；还没写完的最后一截先留着
  assert.deepEqual(steps[0].map(count), [18, 18, 36])
  assert.deepEqual(all.map(count), [18, 18, 36, 36, 36, 36, 20])
})

test('the same text and progress always give the same result', () => {
  const text = '你来了。今天怎么这么晚？我等'
  const first = nextSpeechChunks(text, SPEECH_START, { eager: true })
  const again = nextSpeechChunks(text, SPEECH_START, { eager: true })
  assert.deepEqual(first, again)
  // 已经交出的不会再交
  assert.deepEqual(nextSpeechChunks(text, first.progress, { eager: true }).chunks, [])
  assert.deepEqual(nextSpeechChunks(text, first.progress, { final: true }).chunks, ['我等'])
})
