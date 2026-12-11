import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FRESH_MS, splitFresh, trackFresh } from '../src/services/markdown/fresh.js'

test('text appended at the end becomes a fresh segment', () => {
  const segments = trackFresh('你好', '你好，今天', [], 1000)
  assert.deepEqual(segments, [{ start: 2, at: 1000 }])
  assert.deepEqual(splitFresh('你好，今天', segments), [
    { text: '你好', start: 0, fresh: false },
    { text: '，今天', start: 2, fresh: true },
  ])
})

test('a brand new piece of text is fresh from its first character', () => {
  const segments = trackFresh('', '（笑', [], 5)
  assert.deepEqual(splitFresh('（笑', segments), [{ text: '（笑', start: 0, fresh: true }])
})

test('segments still fading keep their own span; finished ones merge back', () => {
  let segments = trackFresh('', 'ab', [], 0)
  segments = trackFresh('ab', 'abcd', segments, 100)
  segments = trackFresh('abcd', 'abcdef', segments, 200)
  assert.deepEqual(
    splitFresh('abcdef', segments).map((piece) => [piece.text, piece.fresh]),
    [
      ['ab', true],
      ['cd', true],
      ['ef', true],
    ]
  )
  // 第一段的淡入已经结束：并回稳定的部分
  segments = trackFresh('abcdef', 'abcdefgh', segments, FRESH_MS + 50)
  assert.deepEqual(
    splitFresh('abcdefgh', segments).map((piece) => [piece.text, piece.fresh]),
    [
      ['ab', false],
      ['cd', true],
      ['ef', true],
      ['gh', true],
    ]
  )
})

test('rewritten text does not fade', () => {
  assert.deepEqual(trackFresh('你好', '您好呀', [{ start: 1, at: 0 }], 10), [])
  assert.deepEqual(splitFresh('您好呀', []), [{ text: '您好呀', start: 0, fresh: false }])
})

test('an unchanged render keeps the running segments', () => {
  const segments = trackFresh('ab', 'ab', [{ start: 1, at: 0 }], 10)
  assert.deepEqual(segments, [{ start: 1, at: 0 }])
})

test('very fast updates keep only the latest few segments', () => {
  let segments = trackFresh('', 'a', [], 0)
  let text = 'a'
  for (let index = 1; index <= 10; index += 1) {
    const next = text + 'x'
    segments = trackFresh(text, next, segments, index)
    text = next
  }
  assert.equal(segments.length, 6)
  assert.equal(splitFresh(text, segments)[0]?.fresh, false)
})
