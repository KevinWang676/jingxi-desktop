import assert from 'node:assert/strict'
import { test } from 'node:test'
import { textSizeAttribute } from '../src/app/textSize.js'
import {
  normalizeTextSize,
  setTextSize,
  TEXT_SIZES,
  useSettings,
} from '../src/services/settings.js'

test('a stored text size is kept only when it is one we know', () => {
  assert.equal(normalizeTextSize('small'), 'small')
  assert.equal(normalizeTextSize('large'), 'large')
  assert.equal(normalizeTextSize('standard'), 'standard')
  // 没存过、被改坏、来自以后的版本：一律按标准
  assert.equal(normalizeTextSize(null), 'standard')
  assert.equal(normalizeTextSize(''), 'standard')
  assert.equal(normalizeTextSize('huge'), 'standard')
  assert.equal(normalizeTextSize(17), 'standard')
})

test('standard size leaves the page untouched; the others set data-text-size', () => {
  assert.equal(textSizeAttribute('standard'), undefined)
  assert.equal(textSizeAttribute('small'), 'small')
  assert.equal(textSizeAttribute('large'), 'large')
  assert.deepEqual(TEXT_SIZES, ['small', 'standard', 'large'])
})

test('the default is standard, and setting a size updates the store', () => {
  assert.equal(useSettings.getState().textSize, 'standard')
  setTextSize('large')
  assert.equal(useSettings.getState().textSize, 'large')
  // 运行时传进来的坏值也收敛到标准
  setTextSize('enormous' as never)
  assert.equal(useSettings.getState().textSize, 'standard')
})
