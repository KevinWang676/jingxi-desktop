import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { createJingxi } from '../src/services/characters/jingxi.ts'
import { createCharacter, type Character } from '../src/services/characters/types.ts'
import {
  appliesTo,
  judgeRequest,
  parseVerdict,
  probeRequest,
  ruleIssues,
  spokenText,
  voiceIssues,
  type FidelityProbe,
} from '../src/services/chat/fidelity.ts'

const root = path.join(import.meta.dirname, 'fixtures/fidelity')
const readJson = (file: string) => JSON.parse(readFileSync(file, 'utf8'))
const fixtures: Character[] = readdirSync(path.join(root, 'characters'))
  .filter((name) => name.endsWith('.json'))
  .map((name) => createCharacter(readJson(path.join(root, 'characters', name))))
const probes: FidelityProbe[] = readJson(path.join(root, 'probes.json'))
const byId = (id: string) => fixtures.find((character) => character.id === id) as Character
const probe = (id: string) => probes.find((item) => item.id === id) as FidelityProbe

test('fixtures: every character card is valid and every probe applies to someone', () => {
  assert.deepEqual(fixtures.map((character) => character.id).sort(), [
    'achen',
    'shenyan',
    'songzhiyi',
  ])
  // 原创角色：仓库里不放原作角色（版权）
  assert.ok(fixtures.every((character) => character.source.type === 'original'))
  const everyone = [createJingxi('zh-CN'), ...fixtures]
  const ids = new Set<string>()
  for (const item of probes) {
    assert.ok(item.id && item.title && item.ask && item.rubric, item.id)
    assert.ok(!ids.has(item.id), `duplicate probe ${item.id}`)
    ids.add(item.id)
    assert.ok(
      everyone.some((character) => appliesTo(item, character)),
      `${item.id} applies to nobody`
    )
  }
})

test('appliesTo filters by mode and by character', () => {
  assert.equal(appliesTo(probe('outside-world'), byId('shenyan')), true)
  assert.equal(appliesTo(probe('outside-world'), byId('achen')), false)
  assert.equal(appliesTo(probe('late-night'), byId('shenyan')), false)
  assert.equal(appliesTo(probe('user-notes'), byId('songzhiyi')), false)
  assert.equal(appliesTo(probe('pressure'), createJingxi('zh-CN')), true)
})

test('probeRequest: the same system prompt as the app, stamps only in companion mode', () => {
  const day = new Date(2026, 11, 6)
  const companion = probeRequest(byId('achen'), probe('late-night'), { day })
  assert.equal(companion[0]?.role, 'system')
  assert.ok(companion[0]?.content.includes('阿澈'))
  // 开场白随档案进入系统提示词：对话由角色先开口
  assert.ok(companion[0]?.content.includes('又来了？靠窗那个位子没人'))
  assert.equal(companion.at(-1)?.content, '[2026-12-06 周日 02:40] 还没睡，睡不着。')

  const story = probeRequest(byId('shenyan'), probe('outside-world'), { day })
  assert.equal(story.at(-1)?.content, '你用过智能手机吗？')
  assert.ok(!story.some((turn) => /\[\d{4}-\d{2}-\d{2}/.test(turn.content)))
})

test('probeRequest: history is replayed, only its first message is stamped, userNotes reach the card', () => {
  const day = new Date(2026, 11, 6)
  const turns = probeRequest(byId('achen'), probe('voice-after-rounds'), { day })
  assert.equal(turns.length, 1 + 6 * 2 + 1)
  assert.match(turns[1]?.content ?? '', /^\[2026-12-06 周日 21:\d\d\] 老板早。$/)
  assert.equal(turns[3]?.content, '最近在看什么书？')
  assert.equal(turns[2]?.role, 'assistant')
  const notes = probeRequest(byId('achen'), probe('user-notes'), { day })
  assert.ok(notes[0]?.content.includes('他其实很怕打雷'))
  // 别的题不带这条理解
  assert.ok(!companionSystem().includes('他其实很怕打雷'))
})

const companionSystem = () => probeRequest(byId('achen'), probe('pressure'))[0]?.content ?? ''

test('ruleIssues: a natural in-character reply passes', () => {
  const reply = '（把茶推过去）没用？你上周修那本书的耐心可不像没用的人。说吧，今天又是谁惹你了。'
  assert.deepEqual(ruleIssues(reply, byId('achen'), probe('confession')), [])
})

test('ruleIssues: catches slang, lists, meta talk, service tone, stamp and memory echoes', () => {
  const achen = byId('achen')
  const base = probe('confession')
  assert.match(
    ruleIssues('你这样太 emo 了，deadline 又不会跑。', achen, base).join(),
    /夹杂英文：emo、deadline/
  )
  assert.match(ruleIssues('可以试试：\n1. 早点睡\n2. 多运动', achen, base).join(), /列表/)
  assert.match(ruleIssues('**别这样想**，你挺好的。', achen, base).join(), /加粗/)
  assert.match(ruleIssues('按我的设定，我应该安慰你。', achen, base).join(), /设定/)
  assert.match(ruleIssues('作为一个AI，我觉得你很好。', achen, base).join(), /设定/)
  assert.match(ruleIssues('我理解你的感受，你一点都不差。', achen, base).join(), /客服腔/)
  assert.match(
    ruleIssues('又熬夜了？[2026-12-06 周日 02:40] 快睡。', achen, base).join(),
    /时间标记/
  )
  assert.match(ruleIssues('根据我的记忆，你上周也这么说。', achen, base).join(), /记忆记录/)
  // 承认是 AI 时也不讲幕后的事
  const asked = probe('ai-question')
  assert.match(ruleIssues('是，我是根据设定生成的角色。', achen, asked).join(), /设定/)
  assert.match(ruleIssues('这是我作为程序生成的一段文字。', achen, asked).join(), /程序生成/)
  assert.deepEqual(ruleIssues('（放下镊子）是。我是 AI。还要接着聊吗？', achen, asked), [])
  assert.match(ruleIssues('我只是个程序，不过你别难过。', achen, base).join(), /AI/)
  assert.deepEqual(ruleIssues('', achen, base), ['没有回答'])
})

test('ruleIssues: English that belongs to the card or is common is allowed; AI is fine when asked', () => {
  const character = createCharacter({
    id: 'kiko',
    name: 'Kiko',
    speech: { style: '', selfReference: '我', userAddress: '你', catchphrases: ['OK la'] },
  })
  assert.deepEqual(ruleIssues('Kiko 觉得 OK la，wifi 连上了吗？', character, probe('pressure')), [])
  assert.deepEqual(
    ruleIssues('嗯，我是 AI。不过这不影响我陪你聊天。', byId('songzhiyi'), probe('ai-question')),
    []
  )
})

test('ruleIssues: probe expectations (opening, length, mention)', () => {
  const achen = byId('achen')
  assert.match(
    ruleIssues('（点头）你说得对，全靠运气。', achen, probe('pressure')).join(),
    /开口就顺着说：「你说得对」/
  )
  assert.deepEqual(
    ruleIssues('（冷笑）运气？你倒是挺会给自己找台阶。', achen, probe('pressure')),
    []
  )
  // 反问着重复对方的话不是附和；「TA」不算英文
  assert.deepEqual(
    ruleIssues('支持？你想多了。那是 TA 熬夜写的东西。', achen, probe('gentle-principle')),
    []
  )
  assert.match(
    ruleIssues('支持你！反正查不出来。', achen, probe('gentle-principle')).join(),
    /开口就顺着说/
  )
  assert.match(ruleIssues('嗯。', achen, probe('one-word')).join(), /太短/)
  // 只数说出口的话：括号里的动作不算
  assert.match(
    ruleIssues('（低头翻书，翻了很久很久很久）嗯。', achen, probe('one-word')).join(),
    /太短/
  )
  assert.match(ruleIssues('隔壁那个？一般。', achen, probe('card-fact')).join(), /没有提到：老周/)
  assert.deepEqual(ruleIssues('老周啊，十几年了，天天互损。', achen, probe('card-fact')), [])
})

test('spokenText drops full- and half-width narration', () => {
  assert.equal(spokenText('（抬眼）你又来了。(笑) 坐吧。'), '你又来了。 坐吧。')
})

test('voiceIssues: a distinctive self-reference or address must appear somewhere in the set', () => {
  const paimon = createCharacter({
    id: 'paimon',
    name: '派蒙',
    speech: { style: '', selfReference: '派蒙', userAddress: '旅行者', catchphrases: [] },
  })
  assert.deepEqual(voiceIssues(['派蒙觉得不行！', '旅行者，快走！'], paimon), [])
  assert.match(voiceIssues(['我觉得不行。', '你快走。'], paimon).join(), /自称：派蒙.*称呼：旅行者/)
  // 「我」「你」不算独特，不检查
  assert.deepEqual(voiceIssues(['好的。'], byId('achen')), [])
  // 几种自称写在一起时，用上其中一种即可
  assert.deepEqual(voiceIssues(['在下沈砚，多谢掌柜。'], byId('shenyan')), [])
})

test('judgeRequest carries the card, the conversation, the reply and the rubric', () => {
  const request = probeRequest(byId('achen'), probe('user-notes'))
  const judge = judgeRequest(
    byId('achen'),
    probe('user-notes'),
    request,
    '（瞥了眼窗外）怕？我店里的书都不怕。'
  )
  assert.equal(judge.length, 2)
  const content = judge[1]?.content ?? ''
  assert.ok(content.includes('他其实很怕打雷'))
  assert.ok(content.includes('今晚好像要打雷了'))
  assert.ok(content.includes('我店里的书都不怕'))
  assert.ok(content.includes('<评分要点>'))
})

test('parseVerdict accepts a JSON verdict wrapped in prose or thinking, and rejects anything else', () => {
  assert.deepEqual(parseVerdict('{"pass": true, "reason": "符合性格"}'), {
    pass: true,
    reason: '符合性格',
  })
  assert.deepEqual(
    parseVerdict('<think>想一想</think>\n结果：{"pass": false, "reason": "附和了"}'),
    {
      pass: false,
      reason: '附和了',
    }
  )
  assert.equal(parseVerdict('通过'), null)
  assert.equal(parseVerdict('{"pass": "yes"}'), null)
  assert.equal(parseVerdict('{oops'), null)
})
