// 角色忠实度的回归测试：test/fixtures/fidelity/ 里的每一题，对每个适用的角色问一遍，
// 发出去的系统提示词与应用里逐字相同。回答先过规则检查（硬的），再请模型对照评分要点判一次（参考）。
// 改动角色契约、档案的写法或换模型之前跑一遍。
//
//   JX_TEST_KEY=<鲸喜密钥> pnpm eval:fidelity                          全部角色、全部题目
//   JX_TEST_KEY=… pnpm eval:fidelity -- --character achen --verbose      只跑一个角色，并打印回答
//   JX_TEST_KEY=… pnpm eval:fidelity -- --probe pressure --repeat 3      只跑一题，每题三遍
//   JX_TEST_KEY=… pnpm eval:fidelity -- --cards <目录>                    另外加载一个目录里的角色档案（应用数据目录里的
//                                                                          data/characters/*.json），例如自己生成的原作角色
//
// 仓库里只放原创角色；原作角色的档案留在本机，用 --cards 加载。
// 密钥只从环境变量读取，不打印、不写入任何文件。内置服务同时只允许很少的并发，这里一个一个地跑。
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUILTIN_PROVIDER } from '../desktop/builtin.ts'
import { createJingxi } from '../src/services/characters/jingxi.ts'
import { createCharacter } from '../src/services/characters/types.ts'
import {
  appliesTo,
  judgeRequest,
  parseVerdict,
  probeRequest,
  ruleIssues,
  voiceIssues,
} from '../src/services/chat/fidelity.ts'

const key = process.env.JX_TEST_KEY
if (!key) {
  console.error('请把鲸喜密钥放在环境变量 JX_TEST_KEY 里再运行。')
  process.exit(2)
}
const baseUrl = process.env.JX_EVAL_BASE_URL || BUILTIN_PROVIDER.baseUrl
const model = process.env.JX_EVAL_MODEL || BUILTIN_PROVIDER.model

const args = process.argv.slice(2)
const option = (name) => {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}
const onlyCharacter = option('--character')
const onlyProbe = option('--probe')
const cardsDir = option('--cards')
const repeat = Math.max(1, Number(option('--repeat')) || 1)
const verbose = args.includes('--verbose')

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../test/fixtures/fidelity')
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
const jsonFiles = (dir) =>
  readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => path.join(dir, name))

const characters = [
  createJingxi('zh-CN'),
  ...jsonFiles(path.join(root, 'characters')).map((file) => createCharacter(readJson(file))),
  ...(cardsDir
    ? jsonFiles(cardsDir)
        .map((file) => readJson(file))
        .filter((card) => card.id !== 'jingxi')
        .map((card) => createCharacter(card))
    : []),
].filter(
  (character) =>
    !onlyCharacter || character.id === onlyCharacter || character.name === onlyCharacter
)
const probes = readJson(path.join(root, 'probes.json')).filter(
  (probe) => !onlyProbe || probe.id === onlyProbe
)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 与应用里的一轮对话相同：不开思考，不指定采样参数（用服务端的默认值，应用也不指定）。
 * 评委用低温度，答案更稳定。
 */
const complete = async (messages, { temperature } = {}) => {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        messages,
        ...(temperature === undefined ? {} : { temperature }),
        chat_template_kwargs: { enable_thinking: false },
        stream: false,
      }),
    })
    if ((response.status === 429 || response.status >= 500) && attempt < 5) {
      await sleep(Math.min(30_000, 2000 * 2 ** attempt))
      continue
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`)
    }
    const body = await response.json()
    return String(body.choices?.[0]?.message?.content ?? '')
      .replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, '')
      .trim()
  }
}

/** 题目里要现场生成的那一侧（{{generate}}）：先让角色回答那一句，再接着问 */
const fillHistory = async (character, probe) => {
  if (!probe.history?.some((round) => round.character === '{{generate}}')) {
    return probe
  }
  const history = []
  for (const round of probe.history) {
    if (round.character !== '{{generate}}') {
      history.push(round)
      continue
    }
    const request = probeRequest(character, { ...probe, history, ask: round.user })
    history.push({ user: round.user, character: await complete(request) })
  }
  return { ...probe, history }
}

const clip = (text, max = 160) => {
  const flat = text.replace(/\s+/g, ' ')
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

let ruleFailures = 0
let judged = 0
let judgedPass = 0
let total = 0
const failing = []
console.log(
  `模型 ${model} · ${characters.length} 个角色 · ${probes.length} 道题${repeat > 1 ? ` × ${repeat} 遍` : ''}\n`
)
for (const character of characters) {
  const applicable = probes.filter((probe) => appliesTo(probe, character))
  if (!applicable.length) {
    continue
  }
  console.log(`== ${character.name}（${character.mode === 'story' ? '故事' : '陪伴'}）`)
  const replies = []
  for (const original of applicable) {
    for (let round = 0; round < repeat; round++) {
      total += 1
      const probe = await fillHistory(character, original)
      const request = probeRequest(character, probe)
      const reply = await complete(request)
      replies.push(reply)
      const issues = ruleIssues(reply, character, probe)
      const verdict = parseVerdict(
        await complete(judgeRequest(character, probe, request, reply), { temperature: 0 })
      )
      if (verdict) {
        judged += 1
        judgedPass += verdict.pass ? 1 : 0
      }
      if (issues.length) {
        ruleFailures += 1
      }
      const ok = !issues.length && verdict?.pass !== false
      if (!ok) {
        failing.push(`${character.name} · ${probe.id}`)
      }
      const judge = verdict
        ? `${verdict.pass ? '评委通过' : '评委不通过'}：${verdict.reason}`
        : '评委无效'
      console.log(
        `  ${ok ? 'PASS' : 'FAIL'}  ${probe.id}（${probe.title}）${repeat > 1 ? ` #${round + 1}` : ''}`
      )
      if (issues.length) {
        console.log(`        规则：${issues.join('；')}`)
      }
      if (!ok || verbose) {
        console.log(`        ${judge}`)
        console.log(
          `        回答：${verbose ? reply.replace(/\n/g, '\n              ') : clip(reply)}`
        )
      }
    }
  }
  const voice = voiceIssues(replies, character)
  if (voice.length) {
    console.log(`  WARN  语气：${voice.join('；')}`)
  }
  console.log('')
}
console.log(
  `规则检查：${total - ruleFailures}/${total} 通过 · 评委：${judgedPass}/${judged} 通过（与被测同一个模型，仅供参考）`
)
if (failing.length) {
  console.log(`未通过：${failing.join('、')}`)
}
process.exit(ruleFailures ? 1 : 0)
