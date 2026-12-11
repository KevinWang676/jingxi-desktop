import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ThinkSplitter, type SplitPart } from '../src/services/api/thinkSplitter.ts'

const run = (chunks: string[]) => {
  const splitter = new ThinkSplitter()
  const parts: SplitPart[] = [
    ...chunks.flatMap((chunk) => splitter.push(chunk)),
    ...splitter.flush(),
  ]
  const join = (type: SplitPart['type']) =>
    parts
      .filter((part) => part.type === type)
      .map((part) => part.text)
      .join('')
  return { thinking: join('thinking'), text: join('text'), parts }
}

test('plain text passes through untouched', () => {
  assert.deepEqual(run(['你好', '，世界']), {
    thinking: '',
    text: '你好，世界',
    parts: run(['你好', '，世界']).parts,
  })
  assert.equal(run(['a < b and <thin air']).text, 'a < b and <thin air')
  assert.equal(run(['中途出现 <think>不算</think>']).text, '中途出现 <think>不算</think>')
})

test('a leading think block is separated, however the stream is chunked', () => {
  const full = '\n<think>\n先想一想\n再回答</think>\n\n答案是 42'
  for (let size = 1; size <= full.length; size++) {
    const chunks = full.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) ?? []
    const result = run(chunks)
    assert.equal(result.thinking, '先想一想\n再回答', `chunk size ${size}`)
    assert.equal(result.text, '答案是 42', `chunk size ${size}`)
  }
})

test('an unterminated think block is still reported as thinking', () => {
  const result = run(['<think>还没想完', '就断了'])
  assert.equal(result.thinking, '还没想完就断了')
  assert.equal(result.text, '')
})

test('whitespace-only and empty streams produce no thinking', () => {
  assert.equal(run(['  ', '\n']).thinking, '')
  assert.deepEqual(run([]).parts, [])
})
