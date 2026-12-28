// Run with: bun test tests/sessionColors.test.ts
// The vertex colours in a shared session (lib/session/colors.ts): members paint, undo and wait for the
// client's colours through a scripted host that numbers every message and delivers it to everyone, the
// sender too, when the test says; each member must end with what the host's order gives.
import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { ColorSync, KIND_COLORS, type ColorLattice, type ColorsData } from '../src/lib/session/colors.ts'
import type { VertexRect } from '../src/lib/session/heights.ts'
import { colorWidth, neutralColors } from '../src/lib/terrain/vertexColors.ts'

const SIZE = 8
const W = colorWidth(SIZE)

/** A stand-in for Terrain: the lattice (null for none) and the session's rect that `touchColors` grows. */
class Ground implements ColorLattice {
	readonly size = SIZE
	colors: Uint8Array | null = null
	colorState: ColorLattice['colorState'] = 'ready'
	private c = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity }
	ensureColors() {
		return (this.colors ??= neutralColors(SIZE))
	}
	touchColors(r: VertexRect) {
		this.c = { x0: Math.min(this.c.x0, r.x0), z0: Math.min(this.c.z0, r.z0), x1: Math.max(this.c.x1, r.x1), z1: Math.max(this.c.z1, r.z1) }
	}
	takeSessionColors(out: VertexRect) {
		const any = this.c.x0 <= this.c.x1
		Object.assign(out, this.c)
		this.c = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity }
		return any
	}
	paint(r: VertexRect, v: number) {
		const c = this.ensureColors()
		for (let z = r.z0; z <= r.z1; z++) for (let x = r.x0; x <= r.x1; x++) c.fill(v, (z * W + x) * 4, (z * W + x) * 4 + 3)
		this.touchColors(r)
	}
	at(x: number, row: number) {
		return this.colors ? this.colors[(row * W + x) * 4] : 0x7f
	}
	drawn() {
		return Buffer.from(this.colors ?? neutralColors(SIZE)).toString('hex')
	}
}

/** The host's order: every send takes the next seq and queues for every member until `deliver`. */
class Host {
	log: { seq: number; from: number; kind: string; data: ColorsData }[] = []
	inbox = new Map<number, Host['log']>()
	member(id: number, ground: Ground) {
		this.inbox.set(id, [])
		const sync = new ColorSync({
			send: async (data) => {
				const m = { seq: this.log.length + 1, from: id, kind: KIND_COLORS, data: JSON.parse(JSON.stringify(data)) as ColorsData }
				this.log.push(m)
				for (const q of this.inbox.values()) q.push(m)
			},
		})
		sync.bind(ground, 0)
		return { id, ground, sync }
	}
	deliver(m: { id: number; sync: ColorSync }) {
		for (const msg of this.inbox.get(m.id)!.splice(0)) m.sync.receive(msg.seq, msg.from, msg.data, m.id)
	}
}

const rect = (x0: number, z0: number, x1: number, z1: number) => ({ x0, z0, x1, z1 })

test('a stroke reaches the others as the colours it changed, and is not sent back', () => {
	const host = new Host()
	const a = host.member(1, new Ground())
	const b = host.member(2, new Ground())
	a.ground.paint(rect(2, 3, 4, 6), 10)
	a.ground.touchColors(rect(0, 0, W - 1, 2 * SIZE))
	a.sync.flush()
	assert.deepEqual(host.log[0].data.rect, rect(2, 3, 4, 6))
	host.deliver(a)
	host.deliver(b)
	assert.equal(b.ground.at(2, 3), 10)
	assert.equal(b.ground.at(1, 3), 0x7f)
	assert.equal(b.ground.drawn(), a.ground.drawn())
	a.sync.flush()
	b.sync.flush()
	assert.equal(host.log.length, 1)
	assert.equal(a.sync.unacknowledged, 0)
})

test('strokes over each other end in the order the host gives them', () => {
	const host = new Host()
	const a = host.member(1, new Ground())
	const b = host.member(2, new Ground())
	a.ground.paint(rect(0, 0, 4, 4), 20)
	b.ground.paint(rect(3, 3, 6, 6), 200)
	a.sync.flush()
	b.sync.flush()
	host.deliver(a)
	host.deliver(b)
	assert.equal(a.ground.at(3, 3), 200, "b's came later")
	assert.equal(a.ground.at(1, 1), 20)
	assert.equal(a.ground.drawn(), b.ground.drawn())
})

test("an undo of a map's first stroke, back to none, goes out as neutral", () => {
	const host = new Host()
	const a = host.member(1, new Ground())
	const b = host.member(2, new Ground())
	a.ground.paint(rect(1, 1, 2, 2), 0)
	a.sync.flush()
	host.deliver(b)
	a.ground.colors = null
	a.sync.flush()
	assert.deepEqual(host.log[1].data.rect, rect(1, 1, 2, 2))
	host.deliver(a)
	host.deliver(b)
	assert.equal(b.ground.drawn(), a.ground.drawn())
})

test("the client's colours, which each member reads, are not sent, and another member's wait for them", () => {
	const host = new Host()
	const a = host.member(1, new Ground())
	const slow = new Ground()
	slow.colorState = 'reading'
	const b = host.member(2, slow)
	const client = () => neutralColors(SIZE).fill(90)
	a.ground.colors = client()
	a.ground.paint(rect(0, 0, 1, 1), 30)
	a.sync.flush()
	host.deliver(b)
	b.sync.flush()
	assert.equal(b.ground.colors, null, 'held')
	slow.colors = client()
	slow.colorState = 'ready'
	b.sync.flush()
	assert.equal(b.ground.at(0, 0), 30)
	assert.equal(b.ground.at(5, 5), 90)
	assert.ok(!host.log.some((m) => m.from === 2), "b's reading sent nothing")
})

test('a message that does not fit the map is left out', () => {
	const g = new Ground()
	const s = new ColorSync({ send: async () => undefined })
	s.bind(g, 0)
	s.receive(1, 2, { id: 1, rect: rect(0, 0, W, 0), c: 'AAAA' }, 1)
	s.receive(2, 2, { id: 1, rect: rect(0, 0, 1, 0), c: 'AAAA' }, 1)
	s.receive(3, 2, null, 1)
	assert.equal(g.colors, null)
})
