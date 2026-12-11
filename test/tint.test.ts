import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nextMenuIndex } from '../src/components/base/menuKeys.js'
import { hueFromId, rgbToHsl, tintFromId, tintFromPixels } from '../src/services/characters/tint.js'

const pixels = (...colors: [number, number, number, number][]) =>
  new Uint8ClampedArray(colors.flat())
const repeat = (color: [number, number, number, number], count: number) =>
  Array.from({ length: count }, () => color)
const hueOf = (tint: string | null) => Number(/hsl\((\d+)/.exec(tint ?? '')?.[1])

test('a character id always maps to the same hue', () => {
  const id = '00b73d11-7389-4d1d-9e3a-fcb44a343f2c'
  assert.equal(hueFromId(id), hueFromId(id))
  assert.ok(hueFromId(id) >= 0 && hueFromId(id) < 360)
  assert.notEqual(hueFromId(id), hueFromId('another-character'))
  assert.match(tintFromId(id), /^hsl\(\d+ 58% 56%\)$/)
})

test('rgb converts to hsl', () => {
  assert.deepEqual(rgbToHsl([255, 0, 0]), [0, 1, 0.5])
  const [hue, saturation, lightness] = rgbToHsl([59, 91, 245])
  assert.ok(Math.abs(hue - 230) < 2)
  assert.ok(saturation > 0.85 && lightness > 0.55 && lightness < 0.65)
  assert.deepEqual(rgbToHsl([128, 128, 128]).slice(0, 2), [0, 0])
})

test('the tint follows the dominant colour of the avatar', () => {
  const mostlyRed = pixels(...repeat([220, 40, 40, 255], 30), ...repeat([40, 60, 220, 255], 6))
  const hue = hueOf(tintFromPixels(mostlyRed))
  assert.ok(hue < 12 || hue > 348, `expected a red hue, got ${hue}`)
  // 所有色调同一档饱和度与明度，只有色相不同
  assert.match(tintFromPixels(mostlyRed) ?? '', /^hsl\(\d+ 58% 56%\)$/)
})

test('hues that straddle 0° average on the circle, not through green', () => {
  const reds = pixels(...repeat([230, 30, 60, 255], 10), ...repeat([230, 60, 30, 255], 10))
  const hue = hueOf(tintFromPixels(reds))
  assert.ok(hue < 20 || hue > 340, `expected a red hue, got ${hue}`)
})

test('grey, transparent or near-white avatars have no tint', () => {
  assert.equal(tintFromPixels(pixels(...repeat([128, 128, 128, 255], 40))), null)
  assert.equal(tintFromPixels(pixels(...repeat([250, 250, 252, 255], 40))), null)
  assert.equal(tintFromPixels(pixels(...repeat([220, 40, 40, 0], 40))), null)
  assert.equal(tintFromPixels(pixels()), null)
})

test('arrow keys move through a menu and wrap around', () => {
  assert.equal(nextMenuIndex('ArrowDown', -1, 3), 0)
  assert.equal(nextMenuIndex('ArrowDown', 2, 3), 0)
  assert.equal(nextMenuIndex('ArrowUp', 0, 3), 2)
  assert.equal(nextMenuIndex('ArrowUp', -1, 3), 2)
  assert.equal(nextMenuIndex('Home', 2, 3), 0)
  assert.equal(nextMenuIndex('End', 0, 3), 2)
  assert.equal(nextMenuIndex('a', 0, 3), null)
  assert.equal(nextMenuIndex('ArrowDown', 0, 0), null)
})
