// How the Character View's avatar moves (Camera › Character View): the game's speeds, jump, gravity,
// slope limit and swimming, against the ground, the models' collision faces near it and the liquids.
// Pure state and arithmetic (tests/avatarMove.test.ts); `Avatar.ts` feeds it keys and draws the result.

/** The game's speeds, in yards a second (the server's baseMoveSpeed), and its turn rate, in radians a second. */
export const RUN_SPEED = 7
export const BACK_SPEED = 4.5
export const SWIM_SPEED = 4.722222
export const SWIM_BACK_SPEED = 2.5
export const TURN_RATE = Math.PI
/** The game's gravity (yd/s²), a jump's first speed and the fastest fall (yd/s). */
export const GRAVITY = 19.29110527
export const JUMP_SPEED = 7.9555
export const FALL_MAX = 60.148
/** The steepest slope walked up, 50°, as the least upward part of a face's normal. */
export const WALK_NORMAL = Math.cos((50 * Math.PI) / 180)
/** The body's radius and the highest kerb or stair it steps onto, in yards. */
export const BODY_RADIUS = 0.35
export const STEP_UP = 1
/** The furthest one substep moves, so the body's middle never passes a wall it touches. */
export const SUBSTEP = 0.2
/** The step over a ledge a jump or fall forgives, in yards. */
const AIR_STEP = 0.3
/** How deep (a share of the body's height) the water is where the body swims, and how shallow where it stands again. */
export const SWIM_DEPTH = 0.75
const STAND_DEPTH = 0.7
/** How fast ground too steep to stand on carries the body down (yd/s). */
const SLIDE_SPEED = 9
/** A fall longer than this (s) ends where the body last stood, with nothing below to land on. */
const LOST_FALL = 4

/** What the body moves through. */
export interface AvatarWorld {
	/** The ground's height; null for a hole in it, NaN where nothing is loaded (which stops the body). */
	ground(x: number, z: number): number | null
	/** In a building's room, whose floor counts and the terrain doesn't (a city's runs over and under its streets). */
	readonly inRoom: boolean
	/** Readies `tris` and `inRoom` around the body before a substep. */
	ready(x: number, y: number, z: number): void
	/** The collision faces near the body, nine floats each, and how many. */
	readonly tris: Float32Array
	readonly count: number
	/** The surface of the liquid the body's feet at (x, y, z) are in, or null. */
	liquid(x: number, y: number, z: number): number | null
}

/** What the player asks for: each axis -1 to 1, along the way the body faces. */
export interface AvatarInput {
	forward: number
	right: number
	/** A jump pressed since the last step, and the key still held (up, swimming). */
	jump: boolean
	up: boolean
	down: boolean
	/** The way the body faces, as the camera's yaw: forward is (-sin, -cos). */
	yaw: number
	/** How far a swimmer dives (radians, down positive). */
	dive: number
	/** The speed's multiple (Shift). */
	fast: number
}

export type AvatarMode = 'ground' | 'air' | 'swim'

export interface AvatarBody {
	x: number
	y: number
	z: number
	vx: number
	vy: number
	vz: number
	mode: AvatarMode
	/** In the air by a jump, not off a ledge. */
	jumped: boolean
	/** How long it has been in the air, in seconds. */
	airTime: number
	/** How fast it moved over the ground (or through the water) in the last step, in yards a second. */
	speed: number
	height: number
	/** Where it last stood, for a fall out of the world. */
	safe: [number, number, number]
}

export function newBody(height = 2.03): AvatarBody {
	return { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, mode: 'air', jumped: false, airTime: 0, speed: 0, height, safe: [0, 0, 0] }
}

/** A floor found below a point: its height and the upward part of its normal, with the normal's x and z. */
interface Floor {
	y: number
	ny: number
	nx: number
	nz: number
}
/** The one floor `findFloor` answers with: the next search overwrites it. */
const floor: Floor = { y: -Infinity, ny: 1, nx: 0, nz: 0 }

/** How far to each side the ground's slope is measured, in yards. */
const SLOPE_REACH = 0.5

/** The highest collision face at (x, z) no higher than `top`, into `floor`. */
function faceFloor(w: AvatarWorld, x: number, z: number, top: number) {
	const t = w.tris
	for (let i = 0, o = 0; i < w.count; i++, o += 9) {
		const ax = t[o],
			az = t[o + 2],
			bx = t[o + 3],
			bz = t[o + 5],
			cx = t[o + 6],
			cz = t[o + 8]
		const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
		if (Math.abs(det) < 1e-9) continue
		const l1 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / det
		const l2 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / det
		// A hair over the edges, so no crack between two faces lets the body through.
		if (l1 < -1e-5 || l2 < -1e-5 || l1 + l2 > 1 + 1e-5) continue
		const ay = t[o + 1],
			by = t[o + 4],
			cy = t[o + 7]
		const y = l1 * ay + l2 * by + (1 - l1 - l2) * cy
		if (y > top || y <= floor.y) continue
		const ux = bx - ax,
			uy = by - ay,
			uz = bz - az
		const vx = cx - ax,
			vy = cy - ay,
			vz = cz - az
		let nx = uy * vz - uz * vy,
			ny = uz * vx - ux * vz,
			nz = ux * vy - uy * vx
		const len = Math.hypot(nx, ny, nz) * (ny < 0 ? -1 : 1)
		nx /= len
		ny /= len
		nz /= len
		floor.y = y
		floor.nx = nx
		floor.ny = ny
		floor.nz = nz
	}
}

/**
 * The floor under (x, z) no higher than `top`, into `floor` (its y -Infinity for none): the highest
 * collision face, or the ground where that is higher and the body is in no room (`AvatarWorld.inRoom`)
 * with a floor of its own. The ground counts from above too: nothing walks under it but through a hole.
 */
function findFloor(w: AvatarWorld, x: number, z: number, top: number): Floor {
	floor.y = -Infinity
	floor.nx = floor.nz = 0
	floor.ny = 1
	faceFloor(w, x, z, top)
	if (w.inRoom && floor.y > -Infinity) return floor
	const g = w.ground(x, z)
	if (g === null || Number.isNaN(g) || g <= floor.y) return floor
	const e = SLOPE_REACH
	const at = (px: number, pz: number) => {
		const h = w.ground(px, pz)
		return h === null || Number.isNaN(h) ? g : h
	}
	const dx = (at(x + e, z) - at(x - e, z)) / (2 * e)
	const dz = (at(x, z + e) - at(x, z - e)) / (2 * e)
	const len = Math.sqrt(dx * dx + dz * dz + 1)
	floor.y = g
	floor.nx = -dx / len
	floor.ny = 1 / len
	floor.nz = -dz / len
	return floor
}

/** The part of a face between two heights, cut from it (`clipSlab`): up to five corners, x then z. */
const poly = new Float32Array(32)

/** Cuts the triangle at `t[o]` to the heights y0..y1, its corners' x and z into `poly`; how many corners are left. */
function clipSlab(t: Float32Array, o: number, y0: number, y1: number): number {
	let n = 0
	// A triangle cut by two parallel planes: each edge's part between them, end by end.
	for (let e = 0; e < 3; e++) {
		const a = o + e * 3
		const b = o + ((e + 1) % 3) * 3
		const ay = t[a + 1]
		const dy = t[b + 1] - ay
		let s0 = 0
		let s1 = 1
		if (Math.abs(dy) < 1e-9) {
			if (ay < y0 || ay > y1) continue
		} else {
			const p = (y0 - ay) / dy
			const q = (y1 - ay) / dy
			s0 = Math.max(0, Math.min(p, q))
			s1 = Math.min(1, Math.max(p, q))
			if (s0 > s1) continue
		}
		const dx = t[b] - t[a]
		const dz = t[b + 2] - t[a + 2]
		poly[n * 2] = t[a] + dx * s0
		poly[n * 2 + 1] = t[a + 2] + dz * s0
		n++
		if (s1 > s0) {
			poly[n * 2] = t[a] + dx * s1
			poly[n * 2 + 1] = t[a + 2] + dz * s1
			n++
		}
	}
	return n
}

/** How far the body may still reach into a face where it is let stand, in yards. */
const TOUCH = 0.02

/** The way out of the face `overlap` last asked about: the nearest point of its outline to the body's middle, from there. */
const out = { x: 0, z: 0 }

/**
 * How far the body reaches into the face at `t[o]` between the heights y0 and y1, seen from above: 0 for
 * not at all, more than its radius where the face lies over its middle (an overhang under its head).
 */
function overlap(b: AvatarBody, t: Float32Array, o: number, y0: number, y1: number): number {
	const r = BODY_RADIUS
	if (Math.min(t[o + 1], t[o + 4], t[o + 7]) >= y1 || Math.max(t[o + 1], t[o + 4], t[o + 7]) <= y0) return 0
	if (Math.min(t[o], t[o + 3], t[o + 6]) > b.x + r || Math.max(t[o], t[o + 3], t[o + 6]) < b.x - r) return 0
	if (Math.min(t[o + 2], t[o + 5], t[o + 8]) > b.z + r || Math.max(t[o + 2], t[o + 5], t[o + 8]) < b.z - r) return 0
	const n = clipSlab(t, o, y0, y1)
	if (n < 2) return 0
	let best = Infinity
	let inside = n > 2
	let sign = 0
	for (let k = 0; k < n; k++) {
		const ax = poly[k * 2]
		const az = poly[k * 2 + 1]
		const m = (k + 1) % n
		const ex = poly[m * 2] - ax
		const ez = poly[m * 2 + 1] - az
		const len = ex * ex + ez * ez
		const s = len > 0 ? Math.max(0, Math.min(1, ((b.x - ax) * ex + (b.z - az) * ez) / len)) : 0
		const qx = b.x - (ax + ex * s)
		const qz = b.z - (az + ez * s)
		const d = qx * qx + qz * qz
		if (d < best) {
			best = d
			out.x = qx
			out.z = qz
		}
		const c = ex * (b.z - az) - ez * (b.x - ax)
		if (Math.abs(c) > 1e-7) {
			if (sign === 0) sign = Math.sign(c)
			else if (Math.sign(c) !== sign) inside = false
		}
	}
	const d = Math.sqrt(best)
	return inside && sign !== 0 ? r + d : Math.max(0, r - d)
}

/** The furthest the body reaches into any face between the heights y0 and y1 where it is. */
function deepest(b: AvatarBody, w: AvatarWorld, y0: number, y1: number): number {
	let most = 0
	for (let i = 0; i < w.count; i++) most = Math.max(most, overlap(b, w.tris, i * 9, y0, y1))
	return most
}

/**
 * Pushes the body, level, out of the faces that reach into it between the heights y0 and y1 (from over
 * the step it can climb to its head). What it can't be pushed out of (a corner too narrow, a ceiling
 * lower than its head) `deepest` still finds.
 */
function pushOut(b: AvatarBody, w: AvatarWorld, y0: number, y1: number) {
	for (let pass = 0; pass < 4; pass++) {
		let moved = false
		for (let i = 0; i < w.count; i++) {
			const depth = overlap(b, w.tris, i * 9, y0, y1)
			const d = BODY_RADIUS - depth
			// Under an overhang there is no way out by a push.
			if (depth <= 0 || d < 1e-6) continue
			const k = depth / d + 1e-4
			b.x += out.x * k
			b.z += out.z * k
			moved = true
		}
		if (!moved) return
	}
}

/** The lowest face over (x, z) between the heights y0 and y1, or Infinity: what a jump bumps its head on. */
function ceilingOver(w: AvatarWorld, x: number, z: number, y0: number, y1: number): number {
	const t = w.tris
	let best = Infinity
	for (let i = 0, o = 0; i < w.count; i++, o += 9) {
		const det = (t[o + 5] - t[o + 8]) * (t[o] - t[o + 6]) + (t[o + 6] - t[o + 3]) * (t[o + 2] - t[o + 8])
		if (Math.abs(det) < 1e-9) continue
		const l1 = ((t[o + 5] - t[o + 8]) * (x - t[o + 6]) + (t[o + 6] - t[o + 3]) * (z - t[o + 8])) / det
		const l2 = ((t[o + 8] - t[o + 2]) * (x - t[o + 6]) + (t[o] - t[o + 6]) * (z - t[o + 8])) / det
		if (l1 < 0 || l2 < 0 || l1 + l2 > 1) continue
		const y = l1 * t[o + 1] + l2 * t[o + 4] + (1 - l1 - l2) * t[o + 7]
		if (y >= y0 && y <= y1 && y < best) best = y
	}
	return best
}

/** Puts the body at (x, z) on the floor at or a step above `y`, or falling from there when there is none. */
export function placeBody(b: AvatarBody, w: AvatarWorld, x: number, y: number, z: number) {
	b.x = x
	b.z = z
	b.vx = b.vy = b.vz = b.speed = b.airTime = 0
	b.jumped = false
	w.ready(x, y, z)
	const f = findFloor(w, x, z, y + STEP_UP)
	b.y = f.y > -Infinity ? f.y : y
	b.mode = f.y > -Infinity ? 'ground' : 'air'
	b.safe[0] = b.x
	b.safe[1] = b.y
	b.safe[2] = b.z
}

/** Moves the body `dt` seconds on. */
export function stepBody(b: AvatarBody, input: AvatarInput, w: AvatarWorld, dt: number) {
	if (dt <= 0) return
	w.ready(b.x, b.y, b.z)
	// Its ground hasn't loaded yet: it waits rather than falls.
	if (Number.isNaN(w.ground(b.x, b.z)) && findFloor(w, b.x, b.z, b.y + STEP_UP).y === -Infinity) return
	const x0 = b.x
	const y0 = b.y
	const z0 = b.z
	let jump = input.jump
	// Short enough that no substep passes a wall, at the speed the body has or is asked for.
	const v = Math.max(Math.hypot(b.vx, b.vy, b.vz) + GRAVITY * dt, RUN_SPEED * input.fast, SLIDE_SPEED)
	const n = Math.max(1, Math.ceil((v * dt) / SUBSTEP))
	for (let i = 0; i < n; i++) {
		w.ready(b.x, b.y, b.z)
		substep(b, input, w, dt / n, jump)
		jump = false
	}
	b.speed = Math.hypot(b.x - x0, b.mode === 'swim' ? b.y - y0 : 0, b.z - z0) / dt
	// Off a high cliff or a flying city it falls as long as that takes, while there is ground to land on.
	if (b.mode === 'air' && !(b.airTime < LOST_FALL) && findFloor(w, b.x, b.z, b.y + AIR_STEP).y === -Infinity) placeBody(b, w, b.safe[0], b.safe[1], b.safe[2])
}

/** The asked-for direction over the ground into `dir`, at most 1 long. */
const dir = { x: 0, z: 0 }
function direction(input: AvatarInput) {
	const fx = -Math.sin(input.yaw)
	const fz = -Math.cos(input.yaw)
	const x = fx * input.forward - fz * input.right
	const z = fz * input.forward + fx * input.right
	const len = Math.max(1, Math.hypot(x, z))
	dir.x = x / len
	dir.z = z / len
}

function substep(b: AvatarBody, input: AvatarInput, w: AvatarWorld, dt: number, jump: boolean) {
	const surface = w.liquid(b.x, b.y, b.z)
	const depth = surface === null ? 0 : surface - b.y
	if (surface !== null && depth > b.height * SWIM_DEPTH) {
		b.mode = 'swim'
		b.jumped = false
	} else if (b.mode === 'swim' && depth < b.height * STAND_DEPTH) {
		b.mode = 'air'
		b.airTime = 0
	}
	if (b.mode === 'swim') return swim(b, input, w, dt, jump, surface ?? b.y)
	if (b.mode === 'ground') walk(b, input, w, dt, jump)
	else fly(b, w, dt)
}

/** Takes a level step to (x, z), pushed out of walls over `from`; false (staying) where it can't stand there. */
function moveLevel(b: AvatarBody, w: AvatarWorld, dx: number, dz: number, from: number): boolean {
	const x = b.x
	const z = b.z
	const head = b.y + b.height
	b.x += dx
	b.z += dz
	pushOut(b, w, from, head)
	if (!Number.isNaN(w.ground(b.x, b.z))) {
		const left = deepest(b, w, from, head)
		if (left <= TOUCH) return true
		// Caught in something already (a model placed over it, a landing in a gap), it may always work its way out.
		const nx = b.x
		const nz = b.z
		b.x = x
		b.z = z
		if (left < deepest(b, w, from, head) - 1e-6) {
			b.x = nx
			b.z = nz
			return true
		}
	}
	b.x = x
	b.z = z
	return false
}

function walk(b: AvatarBody, input: AvatarInput, w: AvatarWorld, dt: number, jump: boolean) {
	direction(input)
	const speed = (input.forward < 0 ? BACK_SPEED : RUN_SPEED) * input.fast
	b.vx = dir.x * speed
	b.vz = dir.z * speed
	if (jump) {
		b.vy = JUMP_SPEED
		b.mode = 'air'
		b.jumped = true
		b.airTime = 0
		fly(b, w, dt)
		return
	}
	const x = b.x
	const y = b.y
	const z = b.z
	const step = Math.hypot(b.vx, b.vz) * dt
	if (step > 0 && !moveLevel(b, w, b.vx * dt, b.vz * dt, y + STEP_UP)) {
		// Along one axis then, so a corner is slid past rather than stuck to.
		if (!moveLevel(b, w, b.vx * dt, 0, y + STEP_UP)) moveLevel(b, w, 0, b.vz * dt, y + STEP_UP)
	}
	let f = findFloor(w, b.x, b.z, y + STEP_UP)
	if (f.ny < WALK_NORMAL && f.y > y + 1e-4 && step > 0) {
		// Too steep to climb: along the slope only.
		const h = Math.hypot(f.nx, f.nz) || 1
		const nx = f.nx / h
		const nz = f.nz / h
		const into = Math.min(0, b.vx * nx + b.vz * nz)
		b.x = x
		b.z = z
		moveLevel(b, w, (b.vx - into * nx) * dt, (b.vz - into * nz) * dt, y + STEP_UP)
		f = findFloor(w, b.x, b.z, y + STEP_UP)
		if (f.ny < WALK_NORMAL && f.y > y + 1e-4) {
			b.x = x
			b.z = z
			f = findFloor(w, x, z, y + STEP_UP)
		}
	}
	// Down a slope or a stair the feet stay on the floor; over a ledge the body falls.
	const drop = Math.max(0.35, step * 1.3 + 0.05)
	if (f.y < y - drop) {
		// (Asked of the floors at its edge, which takes `f`'s place.)
		if (edgeUnder(b, w, y, drop)) return
		b.mode = 'air'
		b.jumped = false
		b.airTime = 0
		b.vy = 0
		return
	}
	b.y = f.y
	if (f.ny < WALK_NORMAL) {
		slide(b, w, f, dt)
		return
	}
	keepSafe(b)
}

/** Whether a floor within `drop` of `y` lies under the body's edge, which then still stands though its middle is over a gap (planks, a grating). */
function edgeUnder(b: AvatarBody, w: AvatarWorld, y: number, drop: number): boolean {
	const e = BODY_RADIUS * 0.6
	for (let k = 0; k < 4; k++) {
		const f = findFloor(w, b.x + (k === 0 ? e : k === 1 ? -e : 0), b.z + (k === 2 ? e : k === 3 ? -e : 0), y + 0.05)
		if (f.y >= y - drop && f.ny >= WALK_NORMAL) return true
	}
	return false
}

/** Carries the body down floor `f`, too steep to stand on. */
function slide(b: AvatarBody, w: AvatarWorld, f: Floor, dt: number) {
	const h = Math.hypot(f.nx, f.nz)
	if (h < 1e-6) return
	const level = SLIDE_SPEED * f.ny * dt
	const y = b.y
	if (!moveLevel(b, w, (f.nx / h) * level, (f.nz / h) * level, y + STEP_UP)) return
	const g = findFloor(w, b.x, b.z, y + 0.05)
	// Never faster down than a fall: what drops away under it is fallen past.
	if (g.y >= y - Math.max(0.35, level * 4)) b.y = g.y
	else {
		b.mode = 'air'
		b.jumped = false
		b.airTime = 0
		b.vy = 0
	}
}

function keepSafe(b: AvatarBody) {
	b.safe[0] = b.x
	b.safe[1] = b.y
	b.safe[2] = b.z
}

/** In the air the body keeps the speed it left the ground with, as the game's does. */
function fly(b: AvatarBody, w: AvatarWorld, dt: number) {
	b.airTime += dt
	const y = b.y
	if (b.vx !== 0 || b.vz !== 0) {
		if (!moveLevel(b, w, b.vx * dt, b.vz * dt, y + AIR_STEP)) {
			if (!moveLevel(b, w, b.vx * dt, 0, y + AIR_STEP)) moveLevel(b, w, 0, b.vz * dt, y + AIR_STEP)
		}
	}
	const vy = b.vy
	b.vy = Math.max(-FALL_MAX, vy - GRAVITY * dt)
	let to = y + ((vy + b.vy) / 2) * dt
	if (b.vy > 0) {
		const c = ceilingOver(w, b.x, b.z, y + b.height * 0.5, to + b.height)
		if (c < Infinity) {
			to = Math.max(y, c - b.height)
			b.vy = 0
		}
	}
	const f = findFloor(w, b.x, b.z, y + AIR_STEP)
	if (f.y > -Infinity && to <= f.y && (b.vy <= 0 || f.y > y)) {
		b.y = f.y
		b.vy = 0
		b.mode = 'ground'
		b.jumped = false
		if (f.ny >= WALK_NORMAL) keepSafe(b)
		return
	}
	b.y = to
}

function swim(b: AvatarBody, input: AvatarInput, w: AvatarWorld, dt: number, jump: boolean, surface: number) {
	direction(input)
	const speed = (input.forward < 0 ? SWIM_BACK_SPEED : SWIM_SPEED) * input.fast
	// Forward follows the dive; sideways stays level.
	const level = input.forward ? Math.cos(input.dive) : 1
	b.vx = dir.x * speed * level
	b.vz = dir.z * speed * level
	b.vy = -Math.sin(input.dive) * Math.sign(input.forward) * speed + (input.up ? speed : 0) - (input.down ? speed : 0)
	const top = surface - b.height * SWIM_DEPTH - 0.01
	// At the surface a jump leaps out of the water, onto a bank or a jetty.
	if (jump && b.y >= top - 0.15) {
		b.mode = 'air'
		b.jumped = true
		b.airTime = 0
		b.vy = JUMP_SPEED
		b.y = surface - b.height * STAND_DEPTH + 0.01
		fly(b, w, dt)
		return
	}
	const y = b.y
	if (b.vx !== 0 || b.vz !== 0) {
		if (!moveLevel(b, w, b.vx * dt, b.vz * dt, y + AIR_STEP)) {
			if (!moveLevel(b, w, b.vx * dt, 0, y + AIR_STEP)) moveLevel(b, w, 0, b.vz * dt, y + AIR_STEP)
		}
	}
	let to = Math.min(top, y + b.vy * dt)
	// Never pulled down by the surface itself (a wading body that just got deep enough).
	if (y > top) to = Math.max(top, y - SWIM_SPEED * dt)
	if (b.vy > 0) to = Math.max(y, Math.min(to, ceilingOver(w, b.x, b.z, y + b.height * 0.5, to + b.height) - b.height))
	const f = findFloor(w, b.x, b.z, y + STEP_UP)
	if (to <= f.y) {
		to = f.y
		// The bottom rises under it: it stands once the water is shallow enough.
		if (surface - to < b.height * STAND_DEPTH) b.mode = 'ground'
	}
	b.y = to
}
