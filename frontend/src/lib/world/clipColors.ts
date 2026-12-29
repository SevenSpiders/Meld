// The ground's vertex colours an area copy carries (see clipboard.ts): the piece of the terrain's lattice
// (terrain/vertexColors.ts) over the area, for a w by h cell clip 2h + 1 rows of w + 1 colours of four
// bytes, laid out as a map's are. Kept apart from the clipboard module, which pulls in the terrain
// stroke, so it can be tested on its own under node.
import type { Rect } from '../tools/brush'
import { allNeutral, colorWidth } from '../terrain/vertexColors'

/** Where a paste's colours are saved for undo, moved and reported (a ColorStroke). */
export interface ColorWriter {
	reserve(r: Rect): void
	blend(x: number, row: number, r: number, g: number, b: number, amount: number): void
	touch(r: Rect): void
}

/** The colours over the cell rect (inclusive vertex corners); undefined when the map has none of its own, so a paste leaves the target's alone. */
export function copyColors(terrain: { size: number; colors: Uint8Array | null }, r: Rect): Uint8Array | undefined {
	const src = terrain.colors
	// All neutral is none too: what an undone stroke leaves.
	if (!src || allNeutral(src)) return undefined
	const from = colorWidth(terrain.size) * 4
	const w = (r.x1 - r.x0 + 1) * 4
	const rows = 2 * (r.z1 - r.z0) + 1
	const out = new Uint8Array(w * rows)
	for (let row = 0; row < rows; row++) {
		const at = (2 * r.z0 + row) * from + r.x0 * 4
		out.set(src.subarray(at, at + w), row * w)
	}
	return out
}

/**
 * Lays `colors` (a w by h cell clip's, as copyColors gives them) onto the paste at cell (px, pz) of a
 * ground of `size` cells, clipped to it, through `writer`. `weight` is how far the vertex at (x, z)
 * cells from the clip's corner, a half at a cell's middle, moves to the clip's colour: 0 to 1.
 */
export function pasteColors(size: number, colors: Uint8Array, w: number, h: number, px: number, pz: number, writer: ColorWriter, weight: (x: number, z: number) => number) {
	const r = { x0: Math.max(0, px), z0: Math.max(0, 2 * pz), x1: Math.min(size, px + w), z1: Math.min(2 * size, 2 * (pz + h)) }
	if (r.x1 < r.x0 || r.z1 < r.z0) return
	writer.reserve(r)
	for (let row = r.z0; row <= r.z1; row++) {
		const half = (row & 1) / 2
		for (let x = r.x0; x <= r.x1; x++) {
			// The unused colour that ends a row of middles, the clip's or the map's.
			if (half && (x === px + w || x === size)) continue
			const f = weight(x - px + half, row / 2 - pz)
			if (f <= 0) continue
			const i = ((row - 2 * pz) * (w + 1) + x - px) * 4
			writer.blend(x, row, colors[i], colors[i + 1], colors[i + 2], f)
		}
	}
	writer.touch(r)
}

/** Moves every vertex of a w by h cell clip's colours to the column and row `to` gives, in a clip `width` cells wide. */
function moved(colors: Uint8Array, w: number, h: number, width: number, height: number, to: (x: number, row: number, odd: number) => [number, number]): Uint8Array {
	const out = new Uint8Array((width + 1) * (2 * height + 1) * 4)
	for (let row = 0; row <= 2 * h; row++) {
		const odd = row & 1
		for (let x = 0; x <= w - odd; x++) {
			const [tx, trow] = to(x, row, odd)
			const from = (row * (w + 1) + x) * 4
			out.set(colors.subarray(from, from + 4), (trow * (width + 1) + tx) * 4)
		}
	}
	return out
}

/** A w by h cell clip's colours turned a quarter turn clockwise, as rotateClip turns its heights and cells. */
export function rotateColors(colors: Uint8Array, w: number, h: number): Uint8Array {
	return moved(colors, w, h, h, w, (x, row, odd) => [row >> 1, 2 * (w - x) - odd])
}

/** A w by h cell clip's colours mirrored across its middle, as mirrorClip flips its heights and cells. */
export function mirrorColors(colors: Uint8Array, w: number, h: number, axis: 'x' | 'z'): Uint8Array {
	return moved(colors, w, h, w, h, (x, row, odd) => (axis === 'x' ? [w - odd - x, row] : [x, 2 * h - row]))
}
