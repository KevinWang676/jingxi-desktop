import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setRetryWait, useRetryWait } from '../src/services/chat/retryWait.ts'

test('a reply is marked as queued only while it waits to retry', () => {
  const states: boolean[] = []
  const unsubscribe = useRetryWait.subscribe((state) => states.push(state.waiting.has('r1')))
  setRetryWait('r1', true)
  setRetryWait('r1', true) // 重复设置不产生新的状态
  setRetryWait('r2', true)
  setRetryWait('r1', false)
  unsubscribe()
  assert.deepEqual(states, [true, true, false])
  assert.equal(useRetryWait.getState().waiting.has('r2'), true)
  setRetryWait('r2', false)
  assert.equal(useRetryWait.getState().waiting.size, 0)
})
