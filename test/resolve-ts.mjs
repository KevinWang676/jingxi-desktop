import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const resolve = async (specifier, context, next) => {
  if (
    specifier.startsWith('.') &&
    specifier.endsWith('.js') &&
    context.parentURL?.startsWith('file:')
  ) {
    const candidate = new URL(specifier.replace(/\.js$/, '.ts'), context.parentURL)
    if (existsSync(fileURLToPath(candidate))) {
      return next(candidate.href, context)
    }
  }
  return next(specifier, context)
}
