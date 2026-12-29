import type { Terrain } from '../terrain/Terrain'
import type { Command } from '../state/history'
import { allNeutral, colorRows, colorWidth } from '../terrain/vertexColors'
import { BlockSnapshot, type SnapRect } from './blockSnapshot'
import { brushDist } from './brush'
import { brushWeight } from './falloff'

/** Colours a side of the blocks a stroke saves. */
const BLOCK = 32

/** What a stroke needs of the terrain. */
export type ColorGround = Pick<Terrain, 'size' | 'cellSize' | 'colors' | 'tileMask' | 'ensureColors' | 'setColors' | 'touchColors' | 'colorOff'>

/**
 * Records and lays a stroke of the Vertex Colors tool. `blend` moves a vertex's colour part of the way
 * to another; the way it has come is kept in fractions while the stroke runs, since a soft brush moves it
 * less than one of the 255 steps a frame, which would round away. `finish` keeps, for undo, the colours
 * that differ (BlockSnapshot.diff). A map that had none of its own keeps neutral ones on undo, not none: a
 * publish in between laid the stroke's colours along the edges of the tiles beside the region too, and only
 * a map that sends its colours takes them off there again.
 */
export class ColorStroke {
	private readonly had: boolean
	private readonly before: BlockSnapshot<Uint8Array>
	private readonly width: number
	private readonly rows: number
	private rect: SnapRect | null = null
	/** The exact channels of the blocks the stroke has reached, three a colour, by block. */
	private exact = new Map<number, Float32Array>()
	private lastKey = -1
	private lastBlock: Float32Array | null = null

	constructor(
		private readonly ground: ColorGround,
		private readonly label: string,
	) {
		this.had = ground.colors !== null
		this.width = colorWidth(ground.size)
		this.rows = colorRows(ground.size)
		this.before = new BlockSnapshot(ground.ensureColors(), this.width, this.rows, 4, BLOCK)
	}

	/** Saves the colours of a rect of the lattice (inclusive) about to be written. */
	reserve(r: SnapRect) {
		this.before.reserve(r)
	}

	/** Moves the colour at column `x`, row `row` the fraction `amount` (0 to 1) of the way to (r, g, b), in a rect already reserved. */
	blend(x: number, row: number, r: number, g: number, b: number, amount: number) {
		const bx = Math.floor(x / BLOCK)
		const bz = Math.floor(row / BLOCK)
		const key = bz * Math.ceil(this.width / BLOCK) + bx
		const colors = this.ground.colors!
		if (key !== this.lastKey) {
			this.lastKey = key
			this.lastBlock = this.exact.get(key) ?? null
			if (!this.lastBlock) {
				const e = (this.lastBlock = new Float32Array(BLOCK * BLOCK * 3))
				for (let z = 0; z < BLOCK && bz * BLOCK + z < this.rows; z++) {
					for (let i = 0; i < BLOCK && bx * BLOCK + i < this.width; i++) {
						const from = ((bz * BLOCK + z) * this.width + bx * BLOCK + i) * 4
						const to = (z * BLOCK + i) * 3
						e[to] = colors[from]
						e[to + 1] = colors[from + 1]
						e[to + 2] = colors[from + 2]
					}
				}
				this.exact.set(key, e)
			}
		}
		const e = this.lastBlock!
		const i = ((row - bz * BLOCK) * BLOCK + x - bx * BLOCK) * 3
		e[i] += (r - e[i]) * amount
		e[i + 1] += (g - e[i + 1]) * amount
		e[i + 2] += (b - e[i + 2]) * amount
		const o = (row * this.width + x) * 4
		colors[o] = Math.round(e[i])
		colors[o + 1] = Math.round(e[i + 1])
		colors[o + 2] = Math.round(e[i + 2])
	}

	/** A rect of the lattice (inclusive) whose colours were written: drawn from the next frame, and kept for the undo step. */
	touch(r: SnapRect) {
		const c = this.rect
		if (!c) this.rect = { ...r }
		else {
			c.x0 = Math.min(c.x0, r.x0)
			c.z0 = Math.min(c.z0, r.z0)
			c.x1 = Math.max(c.x1, r.x1)
			c.z1 = Math.max(c.z1, r.z1)
		}
		this.ground.touchColors(r)
	}

	finish(): Command | null {
		const g = this.ground
		const patch = this.rect ? this.before.diff(this.rect) : null
		this.before.clear()
		this.exact.clear()
		this.lastBlock = null
		const rect = patch?.rect
		if (!patch || !rect) {
			// Nothing changed: a map that had no colours of its own still has none, but for what another member of a shared session painted meanwhile.
			if (!this.had && g.colors && allNeutral(g.colors)) g.setColors(null)
			return null
		}
		const apply = (undo: boolean) => {
			const colors = g.ensureColors()
			patch.apply(colors, undo)
			g.touchColors(rect)
		}
		return { label: this.label, bytes: patch.bytes, undo: () => apply(true), redo: () => apply(false) }
	}
}

/**
 * Calls `fn` for every vertex, corners and cell middles alike, under the brush at world (cx, cz): its
 * place in the lattice, its offset from the brush's centre and its brush weight. The stroke saves them
 * first. Vertices of tiles the map leaves out are passed over. Returns the lattice's rect the brush
 * reached, or null off the map.
 */
export function forEachColorVertex(ground: ColorGround, cx: number, cz: number, radius: number, falloff: number, stroke: ColorStroke, fn: (x: number, row: number, w: number, dx: number, dz: number) => void): SnapRect | null {
	const cs = ground.cellSize
	const half = cs / 2
	const r = {
		x0: Math.max(0, Math.floor((cx - radius) / cs - 0.5)),
		z0: Math.max(0, Math.ceil((cz - radius) / half)),
		x1: Math.min(ground.size, Math.floor((cx + radius) / cs)),
		z1: Math.min(2 * ground.size, Math.floor((cz + radius) / half)),
	}
	if (r.x1 < r.x0 || r.z1 < r.z0) return null
	stroke.reserve(r)
	for (let row = r.z0; row <= r.z1; row++) {
		const odd = row & 1
		const dz = row * half - cz
		for (let x = r.x0; x <= r.x1; x++) {
			if (odd && x === ground.size) continue
			const dx = (x + odd * 0.5) * cs - cx
			const w = brushWeight(brushDist(dx, dz, radius), falloff)
			if (w <= 0 || (ground.tileMask && ground.colorOff(x, row))) continue
			fn(x, row, w, dx, dz)
		}
	}
	return r
}
