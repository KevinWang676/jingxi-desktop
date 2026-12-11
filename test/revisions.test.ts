import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyPatch, restoreRevision } from '../src/services/characters/core.js'
import { listRevisions, revisionFields } from '../src/services/characters/revisions.js'
import { createCharacter } from '../src/services/characters/types.js'

test('a revision lists its fields in the order the card shows them', () => {
  const fields = revisionFields({
    at: 1,
    fields: { greeting: 'hi', mode: 'story', personality: 'x', name: 'A', userNotes: '' },
  })
  assert.deepEqual(fields, ['name', 'userNotes', 'personality', 'greeting', 'mode'])
})

test('fields the app maintains itself are not listed, unknown fields go last', () => {
  const fields = revisionFields({
    at: 1,
    fields: { updatedAt: 5, origin: {}, somethingNew: 1, tagline: 't' },
  })
  assert.deepEqual(fields, ['tagline', 'somethingNew'])
})

test('the history keeps each entry pointing at its place in the revisions', () => {
  const entries = listRevisions({
    revisions: [
      { at: 30, fields: { personality: 'old' } },
      { at: 20, fields: { updatedAt: 1 } },
      { at: 10, fields: { greeting: 'old', tagline: 'old' } },
    ],
  })
  assert.deepEqual(entries, [
    { index: 0, at: 30, fields: ['personality'] },
    { index: 2, at: 10, fields: ['tagline', 'greeting'] },
  ])
})

test('restoring an entry from the list puts those fields back', () => {
  const base = createCharacter(
    { id: 'c1', name: '阿澈', personality: '温和', greeting: '你好' },
    1000
  )
  assert.ok(base)
  const first = applyPatch(base, { personality: '毒舌' }, 'user', 2000).character
  // 相隔够久，不与上一次合并
  const second = applyPatch(first, { greeting: '又来了？' }, 'user', 2000 + 3_600_000).character
  const entries = listRevisions(second)
  assert.deepEqual(
    entries.map((entry) => entry.fields),
    [['greeting'], ['personality']]
  )
  const older = entries[1]
  assert.ok(older)
  const { character, changed } = restoreRevision(second, older.index, 2000 + 7_200_000)
  assert.deepEqual(changed, ['personality'])
  assert.equal(character.personality, '温和')
  assert.equal(character.greeting, '又来了？')
  // 恢复本身也记一笔，可以再撤回
  assert.deepEqual(listRevisions(character)[0]?.fields, ['personality'])
})
