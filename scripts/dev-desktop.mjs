// 开发模式：启动页面开发服务器与主进程构建，就绪后打开 Electron 窗口加载 http://localhost:8090。
import { spawn } from 'node:child_process'

const DEV_URL = 'http://localhost:8090'
const bin = (name) => (process.platform === 'win32' ? `${name}.cmd` : name)
const run = (command, args, env = {}) =>
  spawn(bin(command), args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...env },
  })

const children = [run('rspack', ['serve', '-c', 'rspack.config.ts'])]
const stop = () => children.forEach((child) => child.kill())
process.on('SIGINT', stop)
process.on('SIGTERM', stop)

const waitForServer = async () => {
  for (;;) {
    try {
      await fetch(DEV_URL)
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  }
}

const build = run('rspack', ['build', '-c', 'rspack.desktop.config.ts'])
await new Promise((resolve, reject) =>
  build.on('exit', (code) =>
    code === 0 ? resolve() : reject(new Error('Main process build failed'))
  )
)
await waitForServer()
const electron = run('electron', ['.'], { DESKTOP_DEV_URL: DEV_URL })
children.push(electron)
electron.on('exit', () => {
  stop()
  process.exit(0)
})
