// 测试时让 Node 把源码里的 ./x.js 导入解析到同名 .ts 文件（与 rspack 的 extensionAlias 一致）。
import { register } from 'node:module'

register('./resolve-ts.mjs', import.meta.url)
