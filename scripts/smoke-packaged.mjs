// 安装包的冒烟测试：用一个临时数据目录启动打包好的应用，确认首次启动页正常显示、
// 界面进程里没有未捕获的错误、拿不到 Node，并截一张图。不碰本机真实的数据目录。
// 用法：node scripts/smoke-packaged.mjs <应用的可执行文件> [截图.png]
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const [executable, screenshot = 'smoke.png'] = process.argv.slice(2)
if (!executable || !existsSync(executable)) {
  console.error('用法：node scripts/smoke-packaged.mjs <应用的可执行文件> [截图.png]')
  process.exit(2)
}

const port = 9400 + Math.floor(Math.random() * 400)
const dataDir = mkdtempSync(path.join(tmpdir(), 'jingxi-smoke-'))
const app = spawn(executable, [`--user-data-dir=${dataDir}`, `--remote-debugging-port=${port}`], {
  stdio: ['ignore', 'pipe', 'pipe'],
})
let log = ''
app.stdout.on('data', (chunk) => (log += chunk))
app.stderr.on('data', (chunk) => (log += chunk))
let exitCode = null
app.on('exit', (code) => (exitCode = code ?? -1))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const deadline = Date.now() + 120_000

const until = async (what, check) => {
  while (Date.now() < deadline) {
    if (exitCode !== null) {
      throw new Error(`应用提前退出（${exitCode}），等待的是：${what}`)
    }
    const value = await check().catch(() => undefined)
    if (value) {
      return value
    }
    await sleep(500)
  }
  throw new Error(`超时：${what}`)
}

const connect = async (url) => {
  const socket = new WebSocket(url)
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = () => reject(new Error('连不上调试端口'))
  })
  let nextId = 0
  const pending = new Map()
  const events = []
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    const waiter = message.id === undefined ? undefined : pending.get(message.id)
    if (waiter) {
      pending.delete(message.id)
      message.error
        ? waiter.reject(new Error(message.error.message))
        : waiter.resolve(message.result)
    } else {
      events.push(message)
    }
  }
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++nextId
      pending.set(id, { resolve, reject })
      socket.send(JSON.stringify({ id, method, params }))
    })
  return { send, events, close: () => socket.close() }
}

const evaluate = async (page, expression) => {
  const { result, exceptionDetails } = await page.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
  })
  if (exceptionDetails) {
    throw new Error(exceptionDetails.text)
  }
  return result.value
}

const stop = async () => {
  if (exitCode === null) {
    if (process.platform === 'win32') {
      try {
        execFileSync('taskkill', ['/pid', String(app.pid), '/T', '/F'], { stdio: 'ignore' })
      } catch {
        // 已经退出
      }
    } else {
      app.kill('SIGTERM')
    }
    for (let i = 0; i < 20 && exitCode === null; i++) {
      await sleep(250)
    }
  }
  for (let i = 0; i < 10; i++) {
    try {
      rmSync(dataDir, { recursive: true, force: true })
      return
    } catch {
      // Windows 上文件可能还被占用一会儿
      await sleep(500)
    }
  }
}

const problems = []
try {
  const target = await until('应用窗口', async () => {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    return list.find((item) => item.type === 'page' && item.url.startsWith('app://'))
  })
  const page = await connect(target.webSocketDebuggerUrl)
  await page.send('Runtime.enable')
  await page.send('Log.enable')
  await page.send('Page.enable')
  // 从头加载一次，好收集加载过程中的每一个错误
  await page.send('Page.reload', { ignoreCache: true })
  await sleep(1000)
  await until('首次启动页', () =>
    evaluate(
      page,
      `Boolean(document.querySelector('input:not([type=file])') && document.body.innerText.trim().length > 0)`
    )
  )
  await sleep(1500)

  const state = await evaluate(
    page,
    `({
      text: document.body.innerText.slice(0, 200),
      node: typeof process !== 'undefined' || typeof require !== 'undefined',
      bridge: typeof window.desktop === 'object',
      lang: document.documentElement.lang,
    })`
  )
  console.log('首次启动页：', JSON.stringify(state))
  if (state.node) {
    problems.push('界面进程能访问 Node')
  }
  if (!state.bridge) {
    problems.push('没有 window.desktop 桥接接口')
  }
  console.log('临时数据目录：', readdirSync(dataDir).join(', '))
  if (!existsSync(path.join(dataDir, 'data'))) {
    problems.push('应用没有使用 --user-data-dir 指定的临时目录')
  }
  for (const event of page.events) {
    if (event.method === 'Runtime.exceptionThrown') {
      const details = event.params.exceptionDetails
      problems.push(`未捕获的错误：${details.exception?.description ?? details.text}`)
    }
    if (event.method === 'Runtime.consoleAPICalled' && event.params.type === 'error') {
      problems.push(
        `console.error：${event.params.args.map((arg) => arg.value ?? arg.description).join(' ')}`
      )
    }
    if (event.method === 'Log.entryAdded' && event.params.entry.level === 'error') {
      problems.push(`错误日志：${event.params.entry.text} ${event.params.entry.url ?? ''}`)
    }
  }

  const { data } = await page.send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(screenshot, Buffer.from(data, 'base64'))
  console.log(`截图：${screenshot}`)
  page.close()
} catch (error) {
  problems.push(error instanceof Error ? error.message : String(error))
} finally {
  await stop()
}

if (problems.length > 0) {
  console.error('冒烟测试没通过：')
  for (const problem of problems) {
    console.error(`- ${problem}`)
  }
  if (log.trim()) {
    console.error('应用输出：\n' + log.slice(-4000))
  }
  process.exit(1)
}
console.log('冒烟测试通过')
