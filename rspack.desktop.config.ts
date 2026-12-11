import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@rspack/cli'
import type { Configuration } from '@rspack/core'
import { ThirdPartyNotices } from './scripts/third-party-notices.ts'

const root = path.dirname(fileURLToPath(import.meta.url))
const dev = process.env.NODE_ENV !== 'production'

/** Electron 主进程与预加载脚本：各自打包成单个 CommonJS 文件，运行时不依赖 node_modules。 */
const createConfig = (name: 'main' | 'preload'): Configuration => ({
  name,
  mode: dev ? 'development' : 'production',
  target: name === 'main' ? 'electron-main' : 'electron-preload',
  entry: { [name]: `./desktop/${name}.ts` },
  output: {
    path: path.resolve(root, 'dist-desktop'),
    filename: '[name].cjs',
    library: { type: 'commonjs2' },
    // 两个入口共用输出目录，各自只清理自己的产物
    clean: false,
  },
  devtool: false,
  optimization: { minimize: false },
  // 保留 Node 的 __dirname：主进程按自身位置定位页面与预加载脚本。
  node: { __dirname: false, __filename: false },
  resolve: {
    extensions: ['.ts', '.js'],
    extensionAlias: { '.js': ['.ts', '.js'] },
    // linkedom 可选依赖的原生 canvas：正文提取用不到，缺失时它会退回内置的空实现。
    alias: { canvas: false },
  },
  module: {
    rules: [
      {
        test: /\.ts$/,
        exclude: /[\\/]node_modules[\\/]/,
        loader: 'builtin:swc-loader',
        options: { jsc: { parser: { syntax: 'typescript' }, target: 'es2022' } },
        type: 'javascript/auto',
      },
    ],
  },
  performance: { hints: false },
  // 主进程打包进来的依赖（网页正文提取等）的许可证全文；预加载脚本不含第三方代码
  plugins: name === 'main' ? [new ThirdPartyNotices('licenses/THIRD_PARTY_NOTICES-main.txt')] : [],
})

// eslint-disable-next-line import/no-default-export
export default defineConfig([createConfig('main'), createConfig('preload')])
