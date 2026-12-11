// 记忆提炼的回归测试：把 test/fixtures/memory-cases/ 里的每段对话，用应用里同一份提示词发给真实的模型，
// 再用同一套代码（解析、范围规则、判定）核对结果，逐个打印通过与否。改动提炼提示词或换模型之前跑一遍。
//
//   JX_TEST_KEY=<鲸喜密钥> pnpm eval:memory                  全部用例
//   JX_TEST_KEY=… pnpm eval:memory -- --case 05 --verbose     只跑名字里含 05 的用例，并打印模型输出
//   JX_TEST_KEY=… pnpm eval:memory -- --repeat 3              每个用例跑三遍（看稳定性）
//
// 密钥只从环境变量读取，不打印、不写入任何文件。内置服务同时只允许很少的并发，这里一个一个地跑。
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUILTIN_PROVIDER } from '../desktop/builtin.ts'
import { caseInput, checkCase, runCase } from '../src/services/memory/cases.ts'
import { buildExtractionPrompt, EXTRACTION_MAX_TOKENS } from '../src/services/memory/extract.ts'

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
const filter = option('--case')
const repeat = Math.max(1, Number(option('--repeat')) || 1)
const verbose = args.includes('--verbose')

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../test/fixtures/memory-cases')
const cases = readdirSync(dir)
  .filter((name) => name.endsWith('.json'))
  .sort()
  .map((name) => JSON.parse(readFileSync(path.join(dir, name), 'utf8')))
  .filter((test) => !filter || test.id.includes(filter))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 与应用里的 completeText 发出的请求相同：不开思考，温度 0.3，同样的输出上限 */
const complete = async (prompt) => {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
        temperature: 0.3,
        max_tokens: EXTRACTION_MAX_TOKENS,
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
    return String(body.choices?.[0]?.message?.content ?? '').replace(
      /^\s*<think>[\s\S]*?<\/think>\s*/i,
      ''
    )
  }
}

let passed = 0
let total = 0
const failing = []
console.log(`模型 ${model} · ${cases.length} 个用例${repeat > 1 ? ` × ${repeat} 遍` : ''}\n`)
for (const test of cases) {
  const prompt = buildExtractionPrompt(caseInput(test))
  for (let round = 0; round < repeat; round++) {
    total += 1
    let result
    let output = ''
    try {
      output = await complete(prompt)
      // 与应用一致：输出无法解析时重试一次
      let outcome = runCase(test, output)
      if (outcome.unreadable) {
        output = await complete(prompt)
        outcome = runCase(test, output)
      }
      result = checkCase(test, outcome)
    } catch (error) {
      result = { pass: false, failures: [`请求失败：${error.message}`] }
    }
    if (result.pass) {
      passed += 1
    } else {
      failing.push(test.id)
    }
    console.log(`${result.pass ? 'PASS' : 'FAIL'}  ${test.id}  ${test.title}`)
    for (const failure of result.failures) {
      console.log(`      - ${failure}`)
    }
    if (verbose || !result.pass) {
      console.log(`      输出：${output.replace(/\s+/g, ' ').slice(0, 900)}`)
    }
  }
}
console.log(`\n通过 ${passed}/${total}`)
if (failing.length > 0) {
  console.log(`未通过：${[...new Set(failing)].join('、')}`)
}
process.exit(passed === total ? 0 : 1)
