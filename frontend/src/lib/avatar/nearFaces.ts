// The collision faces around the Character View's avatar: those of every placed model near it, a
// building's with its doodads', in world space, taken from the faces the walkable-ground view reads
// (/wow/collision, `NavPreview.collisions`). Gathered again only once the avatar leaves the middle of
// what it has, or what is placed changes. Also what the camera behind the avatar looks through.
import * as THREE from 'three'
import { getAsset } from '../models/assets'
import { groupMeets, placedBoxes, typeIndex, type PlacedBox, type TypeIndex } from '../world/nav/navGeometry'
import type { LocalFaces } from '../world/nav/navScene'
import type { ObjectLayer, WorldObject } from '../world/ObjectLayer'

/** What it reads of an object layer. */
export type FaceLayer = Pick<ObjectLayer, 'group' | 'objects' | 'shapeVersion' | 'moveSeq' | 'isHidden' | 'matrixOf'>

/** The gathered box's half width and half height, and how far from its middle the avatar goes before the next, in yards. */
const HALF = 6
const HALF_UP = 10
const LEAVE = 3
const LEAVE_UP = 5
/** How far around the avatar objects are listed at a time, more than the camera's reach, in yards. */
const LIST_REACH = 80

/** A placed model whose faces are known: its box, its groups' boxes and its matrix, until it moves. */
interface Placed {
	matrix: THREE.Matrix4
	inverse: THREE.Matrix4
	faces: LocalFaces
	index: TypeIndex
	box: PlacedBox
	groups: Float64Array
	building: boolean
}

export class NearFaces {
	/** The faces found, nine floats each. */
	tris = new Float32Array(9 * 1024)
	count = 0
	/** The liquid surfaces of the buildings around (canals, sewers, a pool), nine floats a triangle. */
	wet = new Float32Array(9 * 64)
	wetCount = 0
	private center = new THREE.Vector3(NaN, NaN, NaN)
	/** What the gather and the placements were made from (`changed`). */
	private gathered: number[] = []
	private known: number[] = []
	private placed = new Map<WorldObject, Placed | null>()
	/** The objects within reach of `listAt` that may meet a box there: a map has thousands, a camera asks every frame. */
	private list: Array<{ layer: FaceLayer; object: WorldObject }> = []
	private listAt = new THREE.Vector3(NaN, NaN, NaN)
	private m = new THREE.Matrix4()
	private v = new THREE.Vector3()
	private lo = new THREE.Vector3()
	private hi = new THREE.Vector3()
	private from = new THREE.Vector3()
	private to = new THREE.Vector3()

	/** `faces` gives a model type's collision faces, null while they load; `settled` counts the loads that ended. */
	constructor(
		private faces: (type: string) => LocalFaces | null,
		private settled: () => number,
		private assetOf: (type: string) => { ready: boolean; bbox: THREE.Box3 } = getAsset,
	) {}

	/** Gathers the faces around (x, y, z) unless those it has still reach far enough on every side. */
	update(layers: readonly (FaceLayer | null)[], x: number, y: number, z: number) {
		const c = this.center
		const same = !this.changed(this.gathered, layers)
		if (same && Math.abs(x - c.x) < LEAVE && Math.abs(z - c.z) < LEAVE && Math.abs(y - c.y) < LEAVE_UP) return
		c.set(x, y, z)
		this.count = this.wetCount = 0
		this.eachNear(layers, x - HALF, y - HALF_UP, z - HALF, x + HALF, y + HALF_UP, z + HALF, (p) => this.take(p))
	}

	/** The highest building liquid over (x, z) that is above `y`, or null. */
	liquidOver(x: number, y: number, z: number): number | null {
		let best: number | null = null
		const t = this.wet
		for (let i = 0, o = 0; i < this.wetCount; i++, o += 9) {
			const det = (t[o + 5] - t[o + 8]) * (t[o] - t[o + 6]) + (t[o + 6] - t[o + 3]) * (t[o + 2] - t[o + 8])
			if (Math.abs(det) < 1e-9) continue
			const l1 = ((t[o + 5] - t[o + 8]) * (x - t[o + 6]) + (t[o + 6] - t[o + 3]) * (z - t[o + 8])) / det
			const l2 = ((t[o + 8] - t[o + 2]) * (x - t[o + 6]) + (t[o] - t[o + 6]) * (z - t[o + 8])) / det
			if (l1 < 0 || l2 < 0 || l1 + l2 > 1) continue
			const s = l1 * t[o + 1] + l2 * t[o + 4] + (1 - l1 - l2) * t[o + 7]
			if (s > y && (best === null || s > best)) best = s
		}
		return best
	}

	/**
	 * How far along from `from` to `to` (0 to 1) a building's first face is met, 1 for none: the camera
	 * keeps in front of walls and ceilings, while trees and fences let it through.
	 */
	cast(layers: readonly (FaceLayer | null)[], from: THREE.Vector3, to: THREE.Vector3): number {
		let best = 1
		const x0 = Math.min(from.x, to.x),
			y0 = Math.min(from.y, to.y),
			z0 = Math.min(from.z, to.z)
		const x1 = Math.max(from.x, to.x),
			y1 = Math.max(from.y, to.y),
			z1 = Math.max(from.z, to.z)
		this.eachNear(layers, x0, y0, z0, x1, y1, z1, (p) => {
			if (!p.building) return
			const a = this.from.copy(from).applyMatrix4(p.inverse)
			const d = this.to.copy(to).applyMatrix4(p.inverse).sub(a)
			const n = p.index.starts.length - 1
			for (let g = 0; g < n; g++) {
				const o = g * 6
				if (!groupMeets(p.groups, g, x0, z0, x1, z1) || p.groups[o + 1] > y1 || p.groups[o + 4] < y0) continue
				best = castFaces(p.faces.tris, p.index.starts[g] * 9, p.index.starts[g + 1] * 9, a, d, best)
			}
		})
		return best
	}

	/** Forgets what it has placed (the map was switched or closed). */
	clear() {
		this.placed.clear()
		this.list.length = 0
		this.count = this.wetCount = 0
		this.gathered.length = this.known.length = 0
		this.center.set(NaN, NaN, NaN)
		this.listAt.set(NaN, NaN, NaN)
	}

	/** Whether what the layers place, or which faces are read, changed since `key` was last asked about. */
	private changed(key: number[], layers: readonly (FaceLayer | null)[]): boolean {
		let change = key.length !== 1 + layers.length * 4
		const put = (i: number, v: number) => {
			if (key[i] !== v) {
				key[i] = v
				change = true
			}
		}
		put(0, this.settled())
		for (let i = 0; i < layers.length; i++) {
			const l = layers[i]
			put(i * 4 + 1, l ? l.group.id : -1)
			put(i * 4 + 2, l ? l.shapeVersion : -1)
			put(i * 4 + 3, l ? l.moveSeq : -1)
			put(i * 4 + 4, l?.group.visible ? 1 : 0)
		}
		return change
	}

	/** Calls `fn` with each shown model whose faces may meet the box. */
	private eachNear(layers: readonly (FaceLayer | null)[], x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, fn: (p: Placed) => void) {
		const mx = (x0 + x1) / 2,
			my = (y0 + y1) / 2,
			mz = (z0 + z1) / 2
		const changed = this.changed(this.known, layers)
		const at = this.listAt
		// Only what is near is worked out again, so a placement anywhere may drop them all.
		if (changed) this.placed.clear()
		if (changed || !(Math.max(Math.abs(mx - at.x), Math.abs(my - at.y), Math.abs(mz - at.z)) + Math.max(x1 - x0, y1 - y0, z1 - z0) / 2 <= LIST_REACH)) {
			at.set(mx, my, mz)
			const r = LIST_REACH
			this.list.length = 0
			for (const layer of layers) {
				if (!layer?.group.visible) continue
				for (const object of layer.objects.values()) if (this.mayMeet(layer, object, mx - r, my - r, mz - r, mx + r, my + r, mz + r)) this.list.push({ layer, object })
			}
		}
		for (const { layer, object } of this.list) {
			let p = this.placed.get(object)
			if (p === undefined) {
				if (!this.mayMeet(layer, object, x0, y0, z0, x1, y1, z1)) continue
				p = this.place(layer, object)
				if (p === undefined) continue
				this.placed.set(object, p)
			}
			if (!p) continue
			const b = p.box
			if (b.max[0] < x0 || b.min[0] > x1 || b.max[1] < y0 || b.min[1] > y1 || b.max[2] < z0 || b.min[2] > z1) continue
			fn(p)
		}
	}

	/** Whether `o`'s model, by its drawn box turned any way, may reach the box: far ones are passed by without their faces. */
	private mayMeet(l: FaceLayer, o: WorldObject, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): boolean {
		if (!o.type.startsWith('m2:') && !o.type.startsWith('wmo:')) return false
		const a = this.assetOf(o.type)
		if (!a.ready || l.isHidden(o.id)) return false
		l.matrixOf(o, this.m)
		const b = a.bbox
		const v = this.v.set(Math.max(Math.abs(b.min.x), Math.abs(b.max.x)), Math.max(Math.abs(b.min.y), Math.abs(b.max.y)), Math.max(Math.abs(b.min.z), Math.abs(b.max.z)))
		const r = v.length() * this.m.getMaxScaleOnAxis() + 1
		const e = this.m.elements
		return e[12] + r >= x0 && e[12] - r <= x1 && e[13] + r >= y0 && e[13] - r <= y1 && e[14] + r >= z0 && e[14] - r <= z1
	}

	/** `o`'s placement; null for a model nothing collides with, undefined while its faces load. */
	private place(l: FaceLayer, o: WorldObject): Placed | null | undefined {
		const faces = this.faces(o.type)
		if (!faces) return undefined
		if (!faces.tris.length && !faces.liquid?.types.length) return null
		const matrix = new THREE.Matrix4()
		l.matrixOf(o, matrix)
		const index = typeIndex(faces.tris, faces.groups, faces.liquid)
		const { box, groups } = placedBoxes(faces.tris, index, matrix.elements, faces.liquid)
		return { matrix, inverse: matrix.clone().invert(), faces, index, box, groups, building: o.type.startsWith('wmo:') }
	}

	/** Adds `p`'s faces that meet the gathered box, moved into the world. */
	private take(p: Placed) {
		const c = this.center
		const { lo, hi } = this
		lo.set(Infinity, Infinity, Infinity)
		hi.set(-Infinity, -Infinity, -Infinity)
		for (let k = 0; k < 8; k++) {
			this.v.set(c.x + (k & 1 ? HALF : -HALF), c.y + (k & 2 ? HALF_UP : -HALF_UP), c.z + (k & 4 ? HALF : -HALF)).applyMatrix4(p.inverse)
			lo.min(this.v)
			hi.max(this.v)
		}
		const src = p.faces.tris
		const m = p.matrix.elements
		const n = p.index.starts.length - 1
		for (let g = 0; g < n; g++) {
			const b = g * 6
			if (!groupMeets(p.groups, g, c.x - HALF, c.z - HALF, c.x + HALF, c.z + HALF) || p.groups[b + 1] > c.y + HALF_UP || p.groups[b + 4] < c.y - HALF_UP) continue
			for (let o = p.index.starts[g] * 9, end = p.index.starts[g + 1] * 9; o < end; o += 9) {
				if (Math.min(src[o], src[o + 3], src[o + 6]) > hi.x || Math.max(src[o], src[o + 3], src[o + 6]) < lo.x) continue
				if (Math.min(src[o + 2], src[o + 5], src[o + 8]) > hi.z || Math.max(src[o + 2], src[o + 5], src[o + 8]) < lo.z) continue
				if (Math.min(src[o + 1], src[o + 4], src[o + 7]) > hi.y || Math.max(src[o + 1], src[o + 4], src[o + 7]) < lo.y) continue
				this.tris = room(this.tris, this.count)
				for (let k = 0; k < 9; k += 3) moveInto(this.tris, this.count * 9 + k, m, src[o + k], src[o + k + 1], src[o + k + 2])
				this.count++
			}
		}
		// A canal's surface may lie far over a diver, so its height doesn't matter here.
		const wet = p.faces.liquid
		if (!wet) return
		const v = wet.verts
		for (let i = 0; i + 3 <= wet.idx.length; i += 3) {
			const a = wet.idx[i] * 3,
				b = wet.idx[i + 1] * 3,
				d = wet.idx[i + 2] * 3
			if (Math.min(v[a], v[b], v[d]) > hi.x || Math.max(v[a], v[b], v[d]) < lo.x) continue
			if (Math.min(v[a + 2], v[b + 2], v[d + 2]) > hi.z || Math.max(v[a + 2], v[b + 2], v[d + 2]) < lo.z) continue
			this.wet = room(this.wet, this.wetCount)
			const w = this.wetCount * 9
			moveInto(this.wet, w, m, v[a], v[a + 1], v[a + 2])
			moveInto(this.wet, w + 3, m, v[b], v[b + 1], v[b + 2])
			moveInto(this.wet, w + 6, m, v[d], v[d + 1], v[d + 2])
			this.wetCount++
		}
	}
}

/** `a`, or a copy twice as long where triangle `count` doesn't fit in it. */
function room(a: Float32Array<ArrayBuffer>, count: number): Float32Array<ArrayBuffer> {
	if ((count + 1) * 9 <= a.length) return a
	const more = new Float32Array(a.length * 2)
	more.set(a)
	return more
}

/** Point (x, y, z) moved by the column-major matrix `m`, into `out` at `w`. */
function moveInto(out: Float32Array, w: number, m: ArrayLike<number>, x: number, y: number, z: number) {
	out[w] = m[0] * x + m[4] * y + m[8] * z + m[12]
	out[w + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]
	out[w + 2] = m[2] * x + m[6] * y + m[10] * z + m[14]
}

/** The nearest hit (Möller–Trumbore, both sides) of the segment a + d·s with the faces `t[from..to)`, as s, or `best` when none is nearer. */
function castFaces(t: Float32Array, from: number, to: number, a: THREE.Vector3, d: THREE.Vector3, best: number): number {
	for (let o = from; o < to; o += 9) {
		const e1x = t[o + 3] - t[o],
			e1y = t[o + 4] - t[o + 1],
			e1z = t[o + 5] - t[o + 2]
		const e2x = t[o + 6] - t[o],
			e2y = t[o + 7] - t[o + 1],
			e2z = t[o + 8] - t[o + 2]
		const px = d.y * e2z - d.z * e2y,
			py = d.z * e2x - d.x * e2z,
			pz = d.x * e2y - d.y * e2x
		const det = e1x * px + e1y * py + e1z * pz
		if (Math.abs(det) < 1e-9) continue
		const sx = a.x - t[o],
			sy = a.y - t[o + 1],
			sz = a.z - t[o + 2]
		const u = (sx * px + sy * py + sz * pz) / det
		if (u < 0 || u > 1) continue
		const qx = sy * e1z - sz * e1y,
			qy = sz * e1x - sx * e1z,
			qz = sx * e1y - sy * e1x
		const v = (d.x * qx + d.y * qy + d.z * qz) / det
		if (v < 0 || u + v > 1) continue
		const s = (e2x * qx + e2y * qy + e2z * qz) / det
		if (s > 0 && s < best) best = s
	}
	return best
}
