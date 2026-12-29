// The Character View's body (avatar/avatarMove.ts) against made-up ground, faces and water: the game's
// run, jump and swim speeds, what it climbs, what stops it, and what it falls through.
import { describe, expect, test } from 'bun:test'
import { BODY_RADIUS, JUMP_SPEED, GRAVITY, newBody, placeBody, RUN_SPEED, stepBody, SWIM_SPEED, SWIM_DEPTH, type AvatarBody, type AvatarInput, type AvatarWorld } from '../src/lib/avatar/avatarMove'

/** A box's twelve faces from corner to corner. */
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number[] {
	const p = [
		[x0, y0, z0],
		[x1, y0, z0],
		[x1, y1, z0],
		[x0, y1, z0],
		[x0, y0, z1],
		[x1, y0, z1],
		[x1, y1, z1],
		[x0, y1, z1],
	]
	return [
		[0, 1, 2, 3],
		[5, 4, 7, 6],
		[4, 0, 3, 7],
		[1, 5, 6, 2],
		[3, 2, 6, 7],
		[4, 5, 1, 0],
	].flatMap(([a, b, c, d]) => [...p[a], ...p[b], ...p[c], ...p[a], ...p[c], ...p[d]])
}

interface Made {
	ground?: (x: number, z: number) => number | null
	faces?: number[]
	room?: boolean
	water?: number
}
function world(m: Made = {}): AvatarWorld {
	const tris = Float32Array.from(m.faces ?? [])
	return { ground: m.ground ?? (() => 0), inRoom: m.room ?? false, ready() {}, tris, count: tris.length / 9, liquid: (_x, y) => (m.water !== undefined && m.water > y ? m.water : null) }
}

/** Yaw 0 runs toward -Z. */
const keys = (k: Partial<AvatarInput> = {}): AvatarInput => ({ forward: 0, right: 0, jump: false, up: false, down: false, yaw: 0, dive: 0, fast: 1, ...k })
const FRAME = 1 / 60
function run(b: AvatarBody, w: AvatarWorld, seconds: number, k: Partial<AvatarInput> = { forward: 1 }, each?: (b: AvatarBody) => void) {
	for (let i = 0; i < Math.round(seconds / FRAME); i++) {
		stepBody(b, keys(k), w, FRAME)
		each?.(b)
	}
}
function at(w: AvatarWorld, x = 0, y = 0, z = 0): AvatarBody {
	const b = newBody()
	placeBody(b, w, x, y, z)
	return b
}

describe('on the ground', () => {
	test('it runs at the game’s speed the way it faces, and slower backward', () => {
		const w = world()
		const b = at(w)
		run(b, w, 1)
		expect(b.z).toBeCloseTo(-RUN_SPEED, 3)
		expect([b.x, b.y, b.mode]).toEqual([expect.closeTo(0, 6), 0, 'ground'])
		run(b, w, 1, { forward: -1 })
		expect(b.z).toBeCloseTo(-2.5, 3)
	})
	test('running aside and ahead together is no faster', () => {
		const w = world()
		const b = at(w)
		run(b, w, 1, { forward: 1, right: 1 })
		expect(Math.hypot(b.x, b.z)).toBeCloseTo(RUN_SPEED, 3)
		expect(b.x).toBeGreaterThan(4)
	})
	test('it follows a hill up and down without leaving it', () => {
		const ground = (_x: number, z: number) => Math.sin(z / 4) * 3
		const w = world({ ground })
		const b = at(w)
		run(b, w, 4, { forward: 1 }, (p) => {
			expect(p.mode).toBe('ground')
			expect(p.y).toBeCloseTo(ground(p.x, p.z), 5)
		})
	})
	test('a slope over 50 degrees stops it, one under is climbed', () => {
		const slope = (deg: number) => (_x: number, z: number) => Math.max(0, -z - 2) * Math.tan((deg * Math.PI) / 180)
		const gentle = world({ ground: slope(45) })
		const up = at(gentle)
		run(up, gentle, 1.5)
		expect(up.y).toBeGreaterThan(5)
		const steep = world({ ground: slope(58) })
		const no = at(steep)
		run(no, steep, 3)
		expect(no.y).toBeLessThan(1)
	})
	test('put on a cliff it slides to its foot', () => {
		const w = world({ ground: (_x, z) => Math.max(0, -z) * 2 })
		const b = at(w, 0, 20, -10)
		expect(b.y).toBe(20)
		run(b, w, 6, {})
		expect(b.y).toBeLessThan(1)
	})
	test('ground that isn’t loaded holds it, before it and under it', () => {
		const w = world({ ground: (_x, z) => (z < -5 ? NaN : 0) })
		const b = at(w)
		run(b, w, 3)
		expect(b.z).toBeGreaterThanOrEqual(-5)
		const nowhere = world({ ground: () => NaN })
		const c = at(nowhere, 0, 30, 0)
		run(c, nowhere, 1, {})
		expect(c.y).toBe(30)
	})
})

describe('against models', () => {
	test('a wall stops it at its body’s width, and it slides along', () => {
		const w = world({ faces: box(-20, 0, -4, 20, 5, -3) })
		const b = at(w)
		run(b, w, 2)
		expect(b.z).toBeCloseTo(-3 + BODY_RADIUS, 2)
		run(b, w, 1, { forward: 1, right: 1 })
		expect(b.x).toBeGreaterThan(4)
		expect(b.z).toBeCloseTo(-3 + BODY_RADIUS, 2)
	})
	test('nor does a very fast one pass it', () => {
		const w = world({ faces: box(-20, 0, -4, 20, 5, -3.9) })
		const b = at(w)
		run(b, w, 1, { forward: 1, fast: 12 })
		expect(b.z).toBeGreaterThan(-3.9)
	})
	test('stairs are climbed, a crate as high as its chest isn’t', () => {
		const steps = Array.from({ length: 8 }, (_, i) => box(-2, 0, -2 - i, 2, (i + 1) * 0.5, -1 - i)).flat()
		const w = world({ faces: steps })
		const b = at(w)
		run(b, w, 1.1)
		expect(b.y).toBeGreaterThan(2.4)
		const crate = world({ faces: box(-1, 0, -4, 1, 1.4, -2) })
		const c = at(crate)
		run(c, crate, 1)
		expect(c.y).toBe(0)
		expect(c.z).toBeCloseTo(-2 + BODY_RADIUS, 2)
	})
	test('but the crate can be jumped on', () => {
		const w = world({ faces: box(-1, 0, -8, 1, 1.4, -2.5) })
		const b = at(w)
		stepBody(b, keys({ forward: 1, jump: true }), w, FRAME)
		run(b, w, 0.85)
		expect([b.mode, b.y]).toEqual(['ground', expect.closeTo(1.4, 4)])
	})
	test('a gap too narrow for it is no way through, however it is pressed into it', () => {
		const w = world({ faces: [...box(-5, 0, -4, -0.2, 3, -2), ...box(0.2, 0, -4, 5, 3, -2)] })
		for (const right of [0, 0.4, -0.4]) {
			const b = at(w, 0, 0, 0)
			run(b, w, 1.5, { forward: 1, right }, (p) => {
				expect(p.z).toBeGreaterThan(-2)
			})
		}
	})
	test('a wall put down half into it lets it go', () => {
		const w = world({ faces: box(-5, 0, -4, 5, 3, 0.2) })
		const b = newBody()
		Object.assign(b, { mode: 'ground', z: 0.3 })
		run(b, w, 0.5, { forward: 1, yaw: Math.PI })
		expect(b.z).toBeGreaterThan(3)
	})
	test('a bridge is walked over and under', () => {
		const w = world({ faces: box(-3, 5, -10, 3, 5.4, 10) })
		const over = at(w, 0, 6, 0)
		run(over, w, 1)
		expect(over.y).toBeCloseTo(5.4, 5)
		const under = at(w)
		run(under, w, 1)
		expect([under.y, under.z]).toEqual([0, expect.closeTo(-RUN_SPEED, 3)])
	})
	test('a beam lower than its head isn’t passed under', () => {
		const w = world({ faces: box(-9, 1.6, -4, 9, 2.4, -2) })
		const b = at(w)
		run(b, w, 1)
		expect(b.z).toBeGreaterThan(-2)
	})
	test('in a room the floor counts, not the terrain over it', () => {
		const w = world({ ground: () => 0.6, faces: box(-20, -1, -20, 20, 0, 20), room: true })
		const b = at(w)
		run(b, w, 1)
		expect(b.y).toBeCloseTo(0, 5)
	})
	test('through a hole in the ground it falls onto what lies below', () => {
		const w = world({ ground: (_x, z) => (z < -2 && z > -30 ? null : 0), faces: box(-9, -9, -30, 9, -8, 0) })
		const b = at(w)
		run(b, w, 2)
		expect([b.mode, b.y]).toEqual(['ground', expect.closeTo(-8, 4)])
	})
	test('and with nothing below comes back to where it stood', () => {
		const w = world({ ground: (_x, z) => (z < -2 ? null : 0) })
		const b = at(w)
		run(b, w, 0.5)
		expect(b.mode).toBe('air')
		run(b, w, 7, {})
		expect([b.mode, b.y]).toEqual(['ground', 0])
	})
})

describe('in the air', () => {
	test('a jump rises and lasts as long as the game’s, at the speed it left with', () => {
		const w = world()
		const b = at(w)
		let top = 0
		stepBody(b, keys({ forward: 1, jump: true }), w, FRAME)
		let t = FRAME
		// Letting go of the keys doesn't stop it.
		for (; b.mode === 'air' && t < 2; t += FRAME) {
			stepBody(b, keys(), w, FRAME)
			top = Math.max(top, b.y)
		}
		expect(top).toBeCloseTo(JUMP_SPEED ** 2 / (2 * GRAVITY), 1)
		expect(t).toBeCloseTo((2 * JUMP_SPEED) / GRAVITY, 1)
		expect(-b.z).toBeCloseTo(RUN_SPEED * ((2 * JUMP_SPEED) / GRAVITY), 0)
	})
	test('a ceiling ends the rise', () => {
		const w = world({ faces: box(-5, 2.5, -5, 5, 3, 5) })
		const b = at(w)
		stepBody(b, keys({ jump: true }), w, FRAME)
		run(b, w, 0.4, {}, (p) => expect(p.y + p.height).toBeLessThan(2.51))
	})
	test('a ledge is fallen from', () => {
		const w = world({ ground: (_x, z) => (z < -2 ? -20 : 0) })
		const b = at(w)
		run(b, w, 0.6)
		expect([b.mode, b.jumped]).toEqual(['air', false])
		run(b, w, 2, {})
		expect([b.mode, b.y]).toEqual(['ground', -20])
	})
	test('however long the fall, it ends on the ground below', () => {
		// Dalaran floats some 600 yards over Crystalsong Forest.
		const w = world({ ground: () => -600, faces: box(-5, -1, -2, 5, 0, 5) })
		const b = at(w)
		run(b, w, 0.6)
		expect(b.mode).toBe('air')
		run(b, w, 15, {})
		expect([b.mode, b.y]).toEqual(['ground', -600])
	})
})

describe('in the water', () => {
	const lake = world({ ground: (_x, z) => Math.max(-10, Math.min(0, (z + 2) * 0.5)), water: -0.2 })
	test('it wades in, swims, and stands again on the far bank', () => {
		const b = at(lake)
		run(b, lake, 3)
		expect(b.mode).toBe('swim')
		expect(b.y).toBeCloseTo(-0.2 - b.height * SWIM_DEPTH, 1)
		expect(b.speed).toBeCloseTo(SWIM_SPEED, 1)
		run(b, lake, 6, { forward: 1, yaw: Math.PI })
		expect([b.mode, b.y]).toEqual(['ground', 0])
	})
	test('it dives, never under the bottom, and comes up no higher than the surface', () => {
		const deep = world({ ground: () => -10, water: 0 })
		const b = at(deep, 0, -10, 0)
		run(b, deep, 5, { up: true })
		expect(b.y).toBeCloseTo(-b.height * SWIM_DEPTH, 1)
		run(b, deep, 1, { forward: 1, dive: 1 })
		expect(b.y).toBeLessThan(-5)
		run(b, deep, 5, { down: true })
		expect(b.y).toBe(-10)
	})
	test('at the surface a jump leaps out', () => {
		const deep = world({ ground: () => -10, water: 0 })
		const b = at(deep, 0, -10, 0)
		run(b, deep, 5, { up: true })
		stepBody(b, keys({ jump: true, up: true }), deep, FRAME)
		let top = -9
		run(b, deep, 0.5, {}, (p) => (top = Math.max(top, p.y)))
		expect(top).toBeGreaterThan(-0.2)
	})
})
