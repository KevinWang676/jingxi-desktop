import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { Compiler } from '@rspack/core'

/**
 * 第三方许可证：打包进应用的每个依赖（只算真正进了产物的，构建工具不算）的名称、版本、许可证与许可证全文，
 * 写成产物目录下的 licenses/THIRD_PARTY_NOTICES.txt，随安装包分发（MIT、ISC、Apache 等许可证都要求附上声明）。
 * 依赖从这次构建读过的文件里找：路径落在 node_modules 某个包目录下的，就算这个包。
 */
export class ThirdPartyNotices {
  constructor(private readonly file = 'licenses/THIRD_PARTY_NOTICES.txt') {}

  apply(compiler: Compiler) {
    const { Compilation, sources } = compiler.webpack
    compiler.hooks.thisCompilation.tap('ThirdPartyNotices', (compilation) => {
      compilation.hooks.processAssets.tap(
        { name: 'ThirdPartyNotices', stage: Compilation.PROCESS_ASSETS_STAGE_REPORT },
        () => {
          const dirs = new Map<string, string>()
          for (const file of compilation.fileDependencies) {
            const dir = packageDir(file)
            if (dir) {
              dirs.set(dir, dir)
            }
          }
          compilation.emitAsset(this.file, new sources.RawSource(render([...dirs.values()])))
        }
      )
    })
  }
}

/** 文件所在的包目录：…/node_modules/<名称> 或 …/node_modules/@<作用域>/<名称> */
const packageDir = (file: string): string | null => {
  const parts = file.split(path.sep)
  const index = parts.lastIndexOf('node_modules')
  if (index < 0 || index + 1 >= parts.length) {
    return null
  }
  const scoped = parts[index + 1].startsWith('@')
  const end = index + (scoped ? 3 : 2)
  return end <= parts.length ? parts.slice(0, end).join(path.sep) : null
}

const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\.(md|txt|markdown))?$/i

const render = (dirs: string[]): string => {
  const entries = dirs
    .map((dir) => {
      try {
        const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
          name?: string
          version?: string
          license?: string | { type?: string }
          private?: boolean
        }
        if (!pkg.name || pkg.private) {
          return null
        }
        const license =
          typeof pkg.license === 'string' ? pkg.license : (pkg.license?.type ?? 'UNKNOWN')
        const texts = existsSync(dir)
          ? readdirSync(dir)
              .filter((name) => LICENSE_FILE.test(name))
              .sort()
              .map((name) => readFileSync(path.join(dir, name), 'utf8').trim())
          : []
        return { name: pkg.name, version: pkg.version ?? '', license, texts }
      } catch {
        return null
      }
    })
    .filter((entry) => entry !== null)
    .sort((a, b) => a.name.localeCompare(b.name))
  const seen = new Set<string>()
  const unique = entries.filter((entry) => {
    const id = `${entry.name}@${entry.version}`
    return seen.has(id) ? false : (seen.add(id), true)
  })
  const header = `鲸喜日记 bundles the following third-party software.\n本应用包含以下第三方软件，它们各自的许可证如下。\n`
  return [
    header,
    ...unique.map(
      (entry) =>
        `${'='.repeat(72)}\n${entry.name} ${entry.version}\nLicense: ${entry.license}\n${'-'.repeat(72)}\n${
          entry.texts.join('\n\n') ||
          `(No license file in the package; declared license: ${entry.license})`
        }\n`
    ),
  ].join('\n')
}
