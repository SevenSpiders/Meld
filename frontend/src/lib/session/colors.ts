// The ground's vertex colours in a shared session: every change to the session map's (the Vertex Colors
// tool, a paste, an undo) goes out as the colours of the rect of the lattice (terrain/vertexColors.ts) it
// changed, and every member applies the others' in the host's order.
//
// The heights' sync (heights.ts) with a colour the unit and two differences:
// - A map may have no colours of its own (`colors` null), which draws as all neutral and is compared and
//   sent as that.
// - A region whose map has none reads the client's in the background (`Engine.updateColors`), each
//   member its own. They come in with nothing touched, so they are taken into the mirror and not sent.
//   Another member's colours wait until they are in, or the read would lay the client's over them.
// Kept free of the bindings so a Bun test can run two members against a scripted host.
import { base64ToBytes, bytesToBase64 } from '../io/base64'
import { NEUTRAL, colorRows, colorWidth, packColors, unpackColors } from '../terrain/vertexColors'
import type { VertexRect } from './heights'

/** The kind of a message carrying vertex colours (data: `ColorsData`). */
export const KIND_COLORS = 'colors'

/** A `colors` message's data: the sender's own count `id`, the inclusive `rect` of columns and rows of the lattice, and its colours `c` (base64; three bytes each, row by row). */
export interface ColorsData {
	id: number
	rect: VertexRect
	c: string
}

/** What the sync needs of a `Terrain`. */
export interface ColorLattice {
	readonly size: number
	/** The lattice, four bytes a colour; null while the map has none of its own. */
	readonly colors: Uint8Array | null
	/** 'ready' once the client's colours are in, or are not wanted. */
	readonly colorState: 'none' | 'reading' | 'ready' | 'failed'
	ensureColors(): Uint8Array
	touchColors(r: VertexRect): void
	takeSessionColors(out: VertexRect): boolean
}

export interface ColorSyncHooks {
	/** Sends one message to everyone; resolves once the host has it. */
	send(data: ColorsData): Promise<unknown>
	/** After another member's colours were written in. */
	applied?(): void
	/** A send failed: the others never got those colours. */
	failed?(err: unknown): void
}

/** A sent message not yet acknowledged: its rect and colours, four bytes each. */
interface Pending {
	id: number
	rect: VertexRect
	c: Uint8Array
}

interface Held {
	seq: number
	data: unknown
}

/** One member's vertex colour sync for the session's map. */
export class ColorSync {
	private ground: ColorLattice | null = null
	/** The layer the mirror was last compared with: another one means all of it may have changed. */
	private layer: Uint8Array | null = null
	/** The colours as this member last sent or received them; null until the ground's are ready. */
	private mirror: Uint8Array | null = null
	/** My sent messages the host has not sent back yet, oldest first. */
	private pending: Pending[] = []
	/** Messages held while waiting for the map (a guest before its handoff opens) or for the client's colours. */
	private held: Held[] = []
	private holding = false
	/** Messages at or before this `seq` are already in the map bound (the handoff's). */
	private after = 0
	private nextId = 1
	private readonly scratch: VertexRect = { x0: 0, z0: 0, x1: 0, z1: 0 }

	constructor(private readonly hooks: ColorSyncHooks) {}

	get bound(): ColorLattice | null {
		return this.ground
	}

	/** The sent messages not yet acknowledged (for the tests). */
	get unacknowledged(): number {
		return this.pending.length
	}

	/** Holds the colour messages that arrive until `bind`, as a guest does until the host's map opens. */
	wait() {
		this.unbind()
		this.holding = true
	}

	/** Syncs `ground` from now on, as it stands: the map as it was after message `afterSeq`. Held messages after that are applied, once its colours are ready. */
	bind(ground: ColorLattice, afterSeq: number) {
		this.ground = ground
		this.layer = null
		this.mirror = null
		this.pending = []
		this.held = this.held.filter((m) => m.seq > afterSeq)
		this.holding = false
		this.after = afterSeq
		ground.takeSessionColors(this.scratch)
		this.ready()
	}

	/** Stops syncing (the session ended or its map was closed). */
	unbind() {
		this.ground = null
		this.layer = null
		this.mirror = null
		this.pending = []
		this.held = []
		this.holding = false
		this.after = 0
	}

	/** Whether the ground's colours are in. The first time they are, they are what the session has, but for a rect painted since, and the messages held for them are applied. */
	private ready(): boolean {
		const g = this.ground
		if (!g) return false
		if (this.mirror) return true
		if (g.colorState !== 'ready') return false
		this.layer = g.colors
		this.mirror = g.colors ? g.colors.slice() : new Uint8Array(colorWidth(g.size) * colorRows(g.size) * 4).fill(NEUTRAL)
		if (g.takeSessionColors(this.scratch)) this.post({ ...this.scratch })
		const held = this.held
		this.held = []
		for (const m of held) this.applyData(m.data)
		return true
	}

	/** Sends the colours changed since the last flush, if any. Runs on the heights' timer and before a remote message is applied. */
	flush() {
		if (!this.ready()) return
		const g = this.ground!
		const mirror = this.mirror!
		const layer = g.colors
		const w = colorWidth(g.size)
		const h = colorRows(g.size)
		const r = this.scratch
		let touched = g.takeSessionColors(r)
		if (layer !== this.layer) {
			this.layer = layer
			touched = true
			r.x0 = r.z0 = 0
			r.x1 = w - 1
			r.z1 = h - 1
		}
		if (!touched) return
		// Shrink to the colours that differ from what the session last had.
		let ax = Infinity
		let az = Infinity
		let bx = -Infinity
		let bz = -Infinity
		for (let z = Math.max(0, r.z0); z <= Math.min(h - 1, r.z1); z++) {
			for (let x = Math.max(0, r.x0); x <= Math.min(w - 1, r.x1); x++) {
				const i = (z * w + x) * 4
				if (layer ? layer[i] === mirror[i] && layer[i + 1] === mirror[i + 1] && layer[i + 2] === mirror[i + 2] : mirror[i] === NEUTRAL && mirror[i + 1] === NEUTRAL && mirror[i + 2] === NEUTRAL) continue
				if (x < ax) ax = x
				if (x > bx) bx = x
				if (z < az) az = z
				bz = z
			}
		}
		if (ax > bx) return
		this.post({ x0: ax, z0: az, x1: bx, z1: bz })
	}

	/** Sends the ground's colours in `rect` and keeps them in the mirror. */
	private post(rect: VertexRect) {
		const layer = this.layer
		const w = colorWidth(this.ground!.size)
		const n = rect.x1 - rect.x0 + 1
		const c = new Uint8Array(n * (rect.z1 - rect.z0 + 1) * 4).fill(NEUTRAL)
		if (layer) for (let z = rect.z0; z <= rect.z1; z++) c.set(layer.subarray((z * w + rect.x0) * 4, (z * w + rect.x1 + 1) * 4), (z - rect.z0) * n * 4)
		writeOverlap(this.mirror!, w, rect, c, rect)
		const id = this.nextId++
		this.pending.push({ id, rect, c })
		this.hooks.send({ id, rect, c: bytesToBase64(packColors(c)) }).catch((err) => {
			this.pending = this.pending.filter((p) => p.id !== id)
			this.hooks.failed?.(err)
		})
	}

	/** A `colors` message from the session, `you` this member's id. */
	receive(seq: number, from: number, data: unknown, you: number) {
		if (from === you) {
			const id = (data as ColorsData | null)?.id
			const i = this.pending.findIndex((p) => p.id === id)
			if (i >= 0) this.pending.splice(i, 1)
			return
		}
		if (!this.ground) {
			if (this.holding) this.held.push({ seq, data })
			return
		}
		if (seq <= this.after) return
		if (this.ready()) this.applyData(data)
		else this.held.push({ seq, data })
	}

	/** Writes another member's colours in, then mine still unacknowledged over them. False for a message that doesn't fit the map. */
	private applyData(data: unknown): boolean {
		const g = this.ground
		const d = data as ColorsData | null
		const r = d?.rect
		if (!g || !r || typeof d.c !== 'string') return false
		const w = colorWidth(g.size)
		const { x0, z0, x1, z1 } = r
		if (![x0, z0, x1, z1].every((v) => Number.isInteger(v)) || x0 < 0 || z0 < 0 || x1 >= w || z1 >= colorRows(g.size) || x0 > x1 || z0 > z1) return false
		let rgb: Uint8Array
		try {
			rgb = base64ToBytes(d.c)
		} catch {
			return false
		}
		if (rgb.length !== (x1 - x0 + 1) * (z1 - z0 + 1) * 3) return false
		// My edits not sent yet are pending from here on, so they are written back over this one too.
		this.flush()
		const rect = { x0, z0, x1, z1 }
		const layer = g.ensureColors()
		this.layer = layer
		writeOverlap(layer, w, rect, unpackColors(rgb), rect)
		for (const p of this.pending) writeOverlap(layer, w, p.rect, p.c, rect)
		for (let z = z0; z <= z1; z++) this.mirror!.set(layer.subarray((z * w + x0) * 4, (z * w + x1 + 1) * 4), (z * w + x0) * 4)
		g.touchColors(rect)
		// Not an edit of mine: the flush above took every earlier touch, so this one is the apply's alone.
		g.takeSessionColors(this.scratch)
		this.hooks.applied?.()
		return true
	}
}

/** Writes the part of `src` (the colours of rect `sr`) that falls inside `clip` into the lattice `a`, `w` colours a row. */
function writeOverlap(a: Uint8Array, w: number, sr: VertexRect, src: Uint8Array, clip: VertexRect) {
	const x0 = Math.max(sr.x0, clip.x0)
	const x1 = Math.min(sr.x1, clip.x1)
	const z0 = Math.max(sr.z0, clip.z0)
	const z1 = Math.min(sr.z1, clip.z1)
	if (x0 > x1 || z0 > z1) return
	const n = sr.x1 - sr.x0 + 1
	for (let z = z0; z <= z1; z++) {
		const from = ((z - sr.z0) * n + (x0 - sr.x0)) * 4
		a.set(src.subarray(from, from + (x1 - x0 + 1) * 4), (z * w + x0) * 4)
	}
}
