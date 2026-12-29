// Run with: bun test tests/vertexColors.test.ts
// The ground's vertex colours (terrain/vertexColors.ts) and the strokes of the tool that paints them
// (tools/colorStroke.ts).
import { afterEach, describe, expect, test } from 'bun:test'
import { CHUNK_COLOR_BYTES, NEUTRAL, chunkColors, colorFileBytes, colorRows, colorWidth, hexToRgb, nearestColor, neutralColors, packColors, rgbToHex, unpackColors } from '../src/lib/terrain/vertexColors'
import { ColorStroke, forEachColorVertex, type ColorGround } from '../src/lib/tools/colorStroke'
import { imageColor, setBrushImage, setBrushImageRotation } from '../src/lib/tools/brushImage'
import { brushShape } from '../src/lib/tools/falloff'
import type { DirtyRect } from '../src/lib/terrain/dirtyRect'

/** A flat ground of 16 cells a side, two yards each, that keeps what was touched. */
function ground(size = 16) {
	const touched: DirtyRect[] = []
	const g = {
		size,
		cellSize: 2,
		colors: null as Uint8Array | null,
		tileMask: null as Uint8Array | null,
		ensureColors: () => (g.colors ??= neutralColors(size)),
		setColors: (c: Uint8Array | null) => void (g.colors = c),
		touchColors: (r: DirtyRect) => void touched.push({ ...r }),
		colorOff: (x: number, row: number) => x < 4 && row < 8,
	}
	return { g: g as typeof g & ColorGround, touched }
}

const at = (g: { size: number; colors: Uint8Array | null }, x: number, row: number) => [...g.colors!.subarray((row * colorWidth(g.size) + x) * 4, (row * colorWidth(g.size) + x) * 4 + 4)]

/** A stroke of `ticks` frames at (x, z) toward `rgb`. */
function paint(g: ColorGround, x: number, z: number, radius: number, falloff: number, rgb: [number, number, number], amount: number, ticks: number, label = 'Paint') {
	const s = new ColorStroke(g, label)
	for (let i = 0; i < ticks; i++) {
		const r = forEachColorVertex(g, x, z, radius, falloff, s, (vx, row, w) => s.blend(vx, row, ...rgb, amount * w))
		if (r) s.touch(r)
	}
	return s.finish()
}

describe('the lattice', () => {
	test('packs to three bytes a colour and back', () => {
		const c = neutralColors(16)
		expect(c.length).toBe(17 * 33 * 4)
		c.set([1, 2, 3], 5 * 4)
		const rgb = packColors(c)
		expect(rgb.length).toBe(colorFileBytes(16))
		expect([...rgb.subarray(15, 18)]).toEqual([1, 2, 3])
		expect(unpackColors(rgb)).toEqual(c)
	})

	test("a chunk's colours go in the order of the client's height vertices, nine corners and eight middles in turn", () => {
		const size = 16
		const c = neutralColors(size)
		// Each colour names its place: its column, and its row in two parts.
		for (let row = 0; row < colorRows(size); row++) for (let x = 0; x < colorWidth(size); x++) c.set([x, row, 7], (row * colorWidth(size) + x) * 4)
		const out = chunkColors(c, size, 1, 1)
		expect(out.length).toBe(CHUNK_COLOR_BYTES)
		expect(CHUNK_COLOR_BYTES).toBe(145 * 3)
		for (let z = 0; z <= 8; z++) for (let x = 0; x <= 8; x++) expect([...out.subarray((z * 17 + x) * 3, (z * 17 + x) * 3 + 3)]).toEqual([8 + x, 16 + 2 * z, 7])
		for (let z = 0; z < 8; z++) for (let x = 0; x < 8; x++) expect([...out.subarray((z * 17 + 9 + x) * 3, (z * 17 + 9 + x) * 3 + 3)]).toEqual([8 + x, 17 + 2 * z, 7])
	})

	test('the nearest vertex of a point is a corner or a middle', () => {
		expect(nearestColor(16, 3.1, 4.2)).toEqual({ x: 3, row: 8 })
		expect(nearestColor(16, 3.4, 4.6)).toEqual({ x: 3, row: 9 })
		expect(nearestColor(16, 16, 16)).toEqual({ x: 16, row: 32 })
		expect(nearestColor(16, -5, 40)).toEqual({ x: 0, row: 32 })
	})

	test('colours read from and write to the picker, and nonsense is neutral', () => {
		expect(hexToRgb('#0aff80')).toEqual([10, 255, 128])
		expect(rgbToHex(10, 255, 128)).toBe('#0aff80')
		expect(hexToRgb('red')).toEqual([NEUTRAL, NEUTRAL, NEUTRAL])
	})
})

describe('a stroke', () => {
	afterEach(() => (brushShape.square = false))

	test('reaches the corners and the middles under the brush, and nothing past it', () => {
		const { g, touched } = ground()
		// Two yards about corner (8, 8): that corner, its four neighbours on the rim (weight 0) and the four middles.
		paint(g, 16, 16, 2, 0, [255, 0, 0], 1, 1)
		expect(at(g, 8, 16)).toEqual([255, 0, 0, 255])
		for (const [x, row] of [
			[7, 15],
			[8, 15],
			[7, 17],
			[8, 17],
		])
			expect(at(g, x, row)).toEqual([255, 0, 0, 255])
		expect(at(g, 9, 16)).toEqual([NEUTRAL, NEUTRAL, NEUTRAL, 255])
		expect(at(g, 8, 18)).toEqual([NEUTRAL, NEUTRAL, NEUTRAL, 255])
		const painted = packColors(g.colors!).filter((v) => v !== NEUTRAL).length
		expect(painted).toBe(5 * 3)
		const r = touched[0]
		for (const [x, row] of [
			[7, 15],
			[8, 17],
		])
			expect(x >= r.x0 && x <= r.x1 && row >= r.z0 && row <= r.z1).toBe(true)
	})

	test('a weak brush gets to its colour, where whole steps a frame would stop short', () => {
		const { g } = ground()
		paint(g, 16, 16, 4, 0, [130, 120, NEUTRAL], 0.02, 400)
		expect(at(g, 8, 16)).toEqual([130, 120, NEUTRAL, 255])
	})

	test('undo leaves a map without colours neutral ones, which a publish takes off the tiles beside it with, and redo gives the same ones', () => {
		const { g } = ground()
		const cmd = paint(g, 10, 10, 6, 0.5, [10, 20, 30], 0.5, 3)!
		const after = g.colors!.slice()
		expect(cmd.bytes).toBeGreaterThan(0)
		cmd.undo()
		expect(g.colors).toEqual(neutralColors(g.size))
		cmd.redo()
		expect(g.colors).toEqual(after)
	})

	test('undo of a second stroke gives the first back', () => {
		const { g } = ground()
		paint(g, 10, 10, 6, 0.5, [10, 20, 30], 0.5, 3)
		const first = g.colors!.slice()
		const cmd = paint(g, 14, 12, 8, 1, [200, 220, 30], 0.7, 2)!
		expect(g.colors).not.toEqual(first)
		cmd.undo()
		expect(g.colors).toEqual(first)
	})

	test('one that changes nothing makes no step and leaves a map without colours so', () => {
		const { g } = ground()
		expect(paint(g, 10, 10, 6, 0.5, [NEUTRAL, NEUTRAL, NEUTRAL], 1, 3)).toBeNull()
		expect(g.colors).toBeNull()
	})

	test('passes over the vertices of a tile the map leaves out, and over the unused end of the rows of middles', () => {
		const { g } = ground()
		g.tileMask = new Uint8Array([0])
		paint(g, 0, 0, 200, 0, [1, 1, 1], 1, 1)
		expect(at(g, 3, 7)[0]).toBe(NEUTRAL)
		expect(at(g, 4, 7)[0]).toBe(1)
		expect(at(g, 16, 1)[0]).toBe(NEUTRAL)
		expect(at(g, 16, 2)[0]).toBe(1)
		expect(at(g, 16, 32)[0]).toBe(1)
	})
})

test('a brush image gives its own colour and alpha where it lies, turned with the brush, and none past its edge', () => {
	const out = new Float32Array(4)
	expect(imageColor(0, 0, 1, out)).toBe(false)
	const rgba = new Uint8Array([10, 0, 0, 255, 20, 0, 0, 255, 30, 0, 0, 255, 40, 0, 0, 51])
	setBrushImage(new Uint8Array(4), 2, 2, rgba)
	try {
		expect(imageColor(-0.5, -0.5, 1, out)).toBe(true)
		expect(out[0]).toBe(10)
		imageColor(0.5, 0.5, 1, out)
		expect(out[0]).toBe(40)
		expect(out[3]).toBeCloseTo(0.2)
		imageColor(1.5, 0, 1, out)
		expect(out[3]).toBe(0)
		// A quarter turn clockwise brings the image's top left to the top right.
		setBrushImageRotation(90)
		imageColor(0.5, -0.5, 1, out)
		expect(out[0]).toBe(10)
	} finally {
		setBrushImageRotation(0)
		setBrushImage(null)
	}
	expect(imageColor(0, 0, 1, out)).toBe(false)
})
