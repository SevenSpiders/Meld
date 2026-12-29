// Run with: bun test tests/clipColors.test.ts
import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { copyColors, mirrorColors, pasteColors, rotateColors } from '../src/lib/world/clipColors.ts'
import { colorRows, colorWidth, neutralColors } from '../src/lib/terrain/vertexColors.ts'

const SIZE = 16

/** A ground whose every used vertex has its own colour. */
function painted(w = SIZE, h = SIZE) {
	const out = new Uint8Array((w + 1) * (2 * h + 1) * 4)
	for (let row = 0; row <= 2 * h; row++) {
		for (let x = 0; x <= w - (row & 1); x++) {
			const i = (row * (w + 1) + x) * 4
			out.set([x + 1, row + 1, 7, 255], i)
		}
	}
	return out
}

/** Writes straight into a lattice of `size` cells, as a ColorStroke's blend of 1 does. */
const writer = (dst: Uint8Array, seen: number[][] = []) => ({
	reserve: (r: { x0: number; z0: number; x1: number; z1: number }) => seen.push([r.x0, r.z0, r.x1, r.z1]),
	touch: () => {},
	blend: (x: number, row: number, r: number, g: number, b: number, a: number) => {
		const i = (row * colorWidth(SIZE) + x) * 4
		;[r, g, b].forEach((v, k) => (dst[i + k] += (v - dst[i + k]) * a))
	},
})

test('an area copy carries its vertex colours, and a paste lays them at the new place', () => {
	const src = painted()
	const clip = copyColors({ size: SIZE, colors: src }, { x0: 2, z0: 3, x1: 5, z1: 5 })!
	assert.equal(clip.length, 4 * 5 * 4)
	assert.deepEqual([...clip.subarray(0, 3)], [3, 7, 7], 'corner (2, 3)')
	assert.deepEqual([...clip.subarray(16, 19)], [3, 8, 7], 'middle of cell (2, 3)')

	const dst = neutralColors(SIZE)
	const seen: number[][] = []
	pasteColors(SIZE, clip, 3, 2, 10, 1, writer(dst, seen), () => 1)
	assert.deepEqual(seen, [[10, 2, 13, 6]])
	const at = (x: number, row: number) => [...dst.subarray((row * colorWidth(SIZE) + x) * 4, (row * colorWidth(SIZE) + x) * 4 + 3)]
	assert.deepEqual(at(10, 2), [3, 7, 7])
	assert.deepEqual(at(10, 3), [3, 8, 7])
	assert.deepEqual(at(13, 6), [6, 11, 7])
	assert.deepEqual(at(13, 3), [127, 127, 127], 'the cell beside the paste keeps its middle')
	assert.deepEqual(at(9, 2), [127, 127, 127])
})

test('a paste over the edge is clipped, and its weight is asked where each vertex is', () => {
	const dst = neutralColors(SIZE)
	const spots: string[] = []
	pasteColors(SIZE, painted(2, 2), 2, 2, SIZE - 1, SIZE - 1, writer(dst), (x, z) => {
		spots.push(`${x},${z}`)
		return 1
	})
	assert.deepEqual(spots, ['0,0', '1,0', '0.5,0.5', '0,1', '1,1'])
	assert.equal(dst.length, colorWidth(SIZE) * colorRows(SIZE) * 4)
})

test('a map without colours copies none', () => {
	assert.equal(copyColors({ size: SIZE, colors: null }, { x0: 0, z0: 0, x1: 2, z1: 2 }), undefined)
})

test('colours turn and mirror with the ground', () => {
	const c = painted(3, 2)
	const r = rotateColors(c, 3, 2)
	assert.equal(r.length, 3 * 7 * 4)
	// As rotateClip: corner (0, 0) lands at (0, 3), the middle of cell (0, 0) at cell (0, 2).
	assert.deepEqual([...r.subarray(6 * 3 * 4, 6 * 3 * 4 + 3)], [1, 1, 7])
	assert.deepEqual([...r.subarray(5 * 3 * 4, 5 * 3 * 4 + 3)], [1, 2, 7])
	let four: Uint8Array = c
	for (const [w, h] of [
		[3, 2],
		[2, 3],
		[3, 2],
		[2, 3],
	])
		four = rotateColors(four, w, h)
	assert.deepEqual(four, c)
	for (const axis of ['x', 'z'] as const) {
		const m = mirrorColors(c, 3, 2, axis)
		assert.notDeepEqual(m, c)
		assert.deepEqual(mirrorColors(m, 3, 2, axis), c)
	}
	assert.deepEqual([...mirrorColors(c, 3, 2, 'x').subarray(0, 3)], [4, 1, 7])
	assert.deepEqual([...mirrorColors(c, 3, 2, 'z').subarray(0, 3)], [1, 5, 7])
})

test('ground whose colours are all neutral copies none, so a paste leaves the colours of the target', () => {
	assert.equal(copyColors({ size: SIZE, colors: neutralColors(SIZE) }, { x0: 2, z0: 3, x1: 5, z1: 5 }), undefined)
})
