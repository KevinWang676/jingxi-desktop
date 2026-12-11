import type { CharacterPatch } from '../core.js'
import { transformCharacter, updateCharacter } from '../store.js'
import type { Character } from '../types.js'
import { applyRefresh, type FieldChange, type RefreshDiff } from './card.js'
import { createLiveDeps } from './live.js'
import { editWithAi, refresh, regenerateGreeting, type ProgressListener } from './pipeline.js'

export { describeBuilderError } from './live.js'

/**
 * 档案面板里的三个工具：让 AI 帮我改、重新查资料、换一句开场白。
 * 模型的提议先交给界面展示，用户采纳了才写进档案；这里把「提议」与「采纳」分成两步。
 */

/** 让 AI 帮我改：取得模型提议的改动 */
export const proposeEdit = (character: Character, instruction: string, signal: AbortSignal) =>
  editWithAi(character, instruction, createLiveDeps(), signal)

/** 采纳其中的几项改动：来历记为 ai，旧值进修订记录，之后可以恢复原样 */
export const acceptEdit = (id: string, changes: FieldChange[]) =>
  updateCharacter(
    id,
    Object.fromEntries(changes.map((change) => [change.field, change.after])) as CharacterPatch,
    'ai'
  )

/** 重新查资料：取得新结果与现有档案的差别 */
export const proposeRefresh = (
  character: Character,
  signal: AbortSignal,
  onProgress: ProgressListener
) => refresh(character, createLiveDeps(), signal, onProgress)

/** 采纳重新查资料的结果里选中的字段；用户亲手改过的字段不会被动到 */
export const acceptRefresh = (id: string, diff: RefreshDiff, accepted: readonly string[]) =>
  transformCharacter(id, (current) => applyRefresh(current, diff, accepted))

/** 关掉「未经资料核实」的提示：用户已经知道了 */
export const dismissUnverified = (id: string) =>
  transformCharacter(id, (current) => {
    if (!current.unverified) {
      return { character: current, changed: [] }
    }
    const next = { ...current }
    delete next.unverified
    return { character: next, changed: [] }
  })

/**
 * 换一句开场白：有备选时轮换到下一段（现在这段排到备选的末尾），不需要请求模型。
 * 没有备选时返回 false，由调用方请模型重写。
 */
export const cycleGreeting = (character: Character): boolean => {
  const [next, ...rest] = character.altGreetings
  if (!next) {
    return false
  }
  updateCharacter(
    character.id,
    {
      greeting: next,
      altGreetings: character.greeting ? [...rest, character.greeting] : rest,
    },
    'user'
  )
  return true
}

/** 请模型按现在的档案重写开场白与备选，直接保存（来历记为 ai，旧的进修订记录） */
export const rewriteGreeting = async (character: Character, signal: AbortSignal) => {
  const greetings = await regenerateGreeting(character, createLiveDeps(), signal)
  updateCharacter(character.id, greetings, 'ai')
}
