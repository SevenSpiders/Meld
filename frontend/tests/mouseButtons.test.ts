// Run with: bun test tests/mouseButtons.test.ts
// Which button of several held together let go: a pointermove says so in `buttons`, since `pointerup`
// comes only with the last one.
import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { letGo } from '../src/lib/engine/mouseButtons.ts'

const ev = (type: string, button: number, buttons: number) => ({ type, button, buttons })

test('a drag goes on while its button is held, whatever else is pressed or let go', () => {
	assert.equal(letGo(ev('pointermove', -1, 1), 0), false)
	assert.equal(letGo(ev('pointermove', 2, 3), 0), false, 'right pressed beside the left')
	assert.equal(letGo(ev('pointermove', 2, 1), 0), false, 'right let go, left still down')
	assert.equal(letGo(ev('pointermove', 0, 3), 2), false, 'left pressed beside the right')
	assert.equal(letGo(ev('pointermove', 0, 6), 1), false, 'middle held as 4, not 2')
})

test('its own button let go in a move ends it, with another button still down', () => {
	assert.equal(letGo(ev('pointermove', 0, 2), 0), true)
	assert.equal(letGo(ev('pointermove', 2, 1), 2), true)
	assert.equal(letGo(ev('pointermove', 1, 2), 1), true)
})

test('the last button up, a cancel, and a release that was never heard of end it', () => {
	assert.equal(letGo(ev('pointerup', 0, 0), 0), true)
	assert.equal(letGo(ev('pointerup', 2, 0), 0), true, 'the right was the last one up')
	assert.equal(letGo(ev('pointercancel', 0, 0), 2), true)
	assert.equal(letGo(ev('pointermove', -1, 0), 0), true, 'let go outside the window')
})
