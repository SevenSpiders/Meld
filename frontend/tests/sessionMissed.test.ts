// Run with: bun test tests/sessionMissed.test.ts
// The last session's tabs that did not open stay in the session, for the next start (io/session.ts).
import './runes.ts'
import { test } from 'bun:test'
import assert from 'node:assert/strict'
import type { SessionTab } from '../src/lib/io/session'

const { withMissed } = await import('../src/lib/io/session.ts')

const view = { target: [0, 0, 0] as [number, number, number], yaw: 0, pitch: 0, distance: 10 }

test('a missed tab is kept behind the open ones, until its map is open again', () => {
	const open: SessionTab[] = [{ map: { file: '/a.wmap' }, view }]
	const missed: SessionTab[] = [
		{ map: { file: '/drive/b.wmap' }, view, misses: 1 },
		{ map: { region: { mapName: 'Northrend', x: 30, y: 21, size: 1 } }, view, misses: 2 },
	]
	assert.deepEqual(withMissed(open, missed), [...open, ...missed])
	assert.deepEqual(withMissed([], missed), missed)
	const reopened: SessionTab[] = [...open, { map: { file: '/drive/b.wmap' }, view }]
	assert.deepEqual(withMissed(reopened, missed), [...reopened, missed[1]])
})
