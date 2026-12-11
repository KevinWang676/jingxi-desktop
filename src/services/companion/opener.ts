import type { Hook } from './hooks.js'

/**
 * 新对话由谁先开口、说什么。只做选择（纯计算）：
 * 1. 已经定好的那一句（从日记页「回应这篇」过来，引的是日记里的一句话）；
 * 2. 和这个角色聊过之后，它有等着说的话头（日记里留下的、整理记忆时挑出来的）就由它开口——
 *    一次只用一条，最新的优先；第一次见面时不用话头，那时该说的是档案里的开场白；
 * 3. 都没有，就用调用方给的开场白（没有时为空串，角色等用户先说）。
 * 话头只有在用户真的发出第一条消息时才算用掉，光是看到不算：所以这里把用的是哪一条也交出去。
 * 无痕聊天不用话头：话头是日记与记忆整理留下的，接着它聊下去的内容却不会被记住，话头就白白用掉了。
 */
export const chooseOpener = (input: {
  /** 已经定好的那一句 */
  opening?: string | null
  /** 这个角色此刻可以用的话头，新的在前（见 hooks.ts 的 listHooks） */
  hooks: Pick<Hook, 'id' | 'text'>[]
  /** 之前和这个角色聊过没有 */
  met: boolean
  /** 这是一段无痕聊天 */
  incognito?: boolean
  /** 没有话头时用的开场白 */
  greeting: string
}): { text: string; hookId?: string } => {
  const opening = input.opening?.trim()
  if (opening) {
    return { text: opening }
  }
  const [hook] = input.met && !input.incognito ? input.hooks : []
  return hook ? { text: hook.text, hookId: hook.id } : { text: input.greeting }
}
