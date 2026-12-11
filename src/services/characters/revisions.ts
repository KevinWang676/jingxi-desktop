import { isMetaField, type Character } from './types.js'

/**
 * 档案的「修改记录」：每一份修订记着被改动字段此前的值（见 core.ts 的 applyPatch）。
 * 这里只做展示用的纯计算：一次修改动了哪些字段、按什么顺序列出来。
 */

/** 字段在档案里出现的先后：修改记录里按这个顺序列出，读起来和档案页一致 */
const FIELD_ORDER: readonly string[] = [
  'name',
  'tagline',
  'avatar',
  'userNotes',
  'basics',
  'source',
  'aliases',
  'tags',
  'personality',
  'speech',
  'quotes',
  'examples',
  'relationships',
  'background',
  'world',
  'timeline',
  'relationship',
  'userPersona',
  'scene',
  'greeting',
  'altGreetings',
  'storyGreeting',
  'mode',
  'diary',
  'canonCheck',
  'voice',
  'sources',
]

const rank = (field: string) => {
  const index = FIELD_ORDER.indexOf(field)
  return index < 0 ? FIELD_ORDER.length : index
}

/** 一次修改动过的字段（不含应用自己维护的字段），按档案里的顺序排列 */
export const revisionFields = (revision: Character['revisions'][number]): string[] =>
  Object.keys(revision.fields)
    .filter((field) => !isMetaField(field))
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))

export type RevisionEntry = {
  /** 在 character.revisions 里的位置（0 为最近一次），恢复时用 */
  index: number
  at: number
  fields: string[]
}

/** 可以列出来的修改记录：新的在前；只动了应用自己维护的字段的那几份不列 */
export const listRevisions = (character: Pick<Character, 'revisions'>): RevisionEntry[] =>
  character.revisions
    .map((revision, index) => ({ index, at: revision.at, fields: revisionFields(revision) }))
    .filter((entry) => entry.fields.length > 0)
