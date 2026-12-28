// The Character View's avatar (Camera › Character View): a character on the map, walked about with the
// keys as in the game. It stands on the ground, on the models and in the buildings, stops at walls, jumps,
// falls, slides down what is too steep and swims, and plays its model's own animations for each. The body
// is `avatarMove.ts`'s, the faces it collides with `nearFaces.ts`'s; here is what they stand in (the map's
// ground, rooms and liquids) and the model drawn for it. CameraController gives the keys and the camera.
import * as THREE from 'three'
import { buildWowAsset, releaseWowAsset, type ModelAsset } from '../models/assets'
import { CharacterAvatar } from '../wails/App'
import type { AnimBone } from '../wow/api'
import { fetchMesh } from '../wow/api'
import type { LoadCache } from '../wow/loadCache'
import { hasBackend } from '../io/backend'
import { instancedMesh } from '../world/instanceBatch'
import type { LocalFaces } from '../world/nav/navScene'
import { castsNear, instancesMeet, isFarCascade, setPacked } from '../world/shadowReach'
import { spawnType } from '../world/spawnInfo'
import { WmoRooms, type RoomLayer } from '../world/WmoRooms'
import type { WmoNav } from '../world/wmoRoom'
import { newBody, placeBody, stepBody, STEP_UP, SWIM_DEPTH, type AvatarInput, type AvatarWorld } from './avatarMove'
import { ANIM, clipLength, clipRate, ONCE, playable, strafeTurn, wantedClip } from './clips'
import { figureClips, figureGeometry, figureMaterial } from './figure'
import { NearFaces } from './nearFaces'
import { BlendedPose, type Playing } from './pose'

/** The character the avatar is (`prefs.avatar`): the server's race, gender and class numbers, and the client's looks. */
export interface AvatarLook {
	race: number
	gender: number
	/** Whose starting clothes it wears. */
	class: number
	skin: number
	face: number
	hairStyle: number
	hairColor: number
	facialHair: number
}

/** What the avatar stands in, from the Engine: the open map's. */
export interface AvatarHost {
	readonly scene: THREE.Scene
	/** The map's objects, then those of the world streamed around a region, or null. */
	readonly objects: RoomLayer
	readonly around: RoomLayer | null
	/** The ground's height: null in a hole, NaN where none is loaded. */
	ground(x: number, z: number): number | null
	/** The surface of the map's liquid over (x, z) above `y`, or null. */
	liquid(x: number, y: number, z: number): number | null
	/** The models' collision faces and the buildings' rooms, read once for every view that asks. */
	readonly faces: LoadCache<LocalFaces>
	readonly rooms: LoadCache<WmoNav>
	/** Says why a character's model could not be shown. */
	onFail(message: string): void
}

/** How long one animation takes to become the next, in ms. */
const BLEND_MS = 160
/** How long a landing plays, standing and running, in seconds. */
const LAND_STILL = 0.7
const LAND_MOVING = 0.45
/** The loops, in the order they are read after Stand: what is needed first comes first. */
const LOADED = [ANIM.run, ANIM.jumpStart, ANIM.back, ANIM.landRun, ANIM.jump, ANIM.jumpEnd, ANIM.fall, ANIM.walk, ANIM.turnLeft, ANIM.turnRight, ANIM.swimIdle, ANIM.swim, ANIM.swimLeft, ANIM.swimRight, ANIM.swimBack]
/** How many are read at once. */
const LOADS = 3
/** The camera's end of the boom keeps this far off what it runs into, in yards. */
const CAMERA_GAP = 0.3
/** How much higher a swimmer is drawn at the surface, as a share of its height: the stroke lies flat, and its back is out of the water in the game. */
const SWIM_LIFT = 0.2
/** How far under the surface (yd) a diver is drawn where it is. */
const LIFT_DEPTH = 0.6
const UP = new THREE.Vector3(0, 1, 0)
const SIDE = new THREE.Vector3(0, 0, 1)

/** The model drawn: its mesh, bones and loops. */
interface Shown {
	mesh: THREE.InstancedMesh
	pose: BlendedPose
	clips: Map<number, { bones: AnimBone[]; length: number }>
	scale: number
	free: () => void
}

export class Avatar {
	readonly body = newBody()
	active = false
	private world: AvatarWorld
	private near: NearFaces
	private rooms: WmoRooms
	/** The map's objects and the world's around it, as of the last step. */
	private layers: [RoomLayer | null, RoomLayer | null] = [null, null]
	private look: AvatarLook | null = null
	private shown: Shown | null = null
	/** Counts the loads, so a late one is dropped. */
	private load = 0
	/** The look (and client) the shown model is of. */
	private shownKey = ''
	private client = -1

	/** The loop playing and its time, and the one it came from. */
	private clip: number = ANIM.stand
	private clipMs = 0
	private before = -1
	private beforeMs = 0
	private blendMs = BLEND_MS
	private landed = 0
	/** How far the model is turned for a strafe, tilted for a dive, and the height it is drawn at (stairs climbed evenly). */
	private turn = 0
	private tilt = 0
	private drawY = 0
	private lift = 0
	private now: Playing = { bones: [], ms: 0 }
	private was: Playing = { bones: [], ms: 0 }

	private m = new THREE.Matrix4()
	private p = new THREE.Vector3()
	private s = new THREE.Vector3()
	private q = new THREE.Quaternion()
	private q2 = new THREE.Quaternion()
	private eye = new THREE.Vector3()

	constructor(private host: AvatarHost) {
		this.near = new NearFaces(
			(type) => host.faces.get(type, type.slice(type.indexOf(':') + 1)),
			() => host.faces.settled,
		)
		this.rooms = new WmoRooms(undefined, undefined, host.rooms)
		const roomGround = (x: number, z: number) => {
			const g = host.ground(x, z)
			return g === null || Number.isNaN(g) ? null : g
		}
		const { near, rooms, body, eye, layers } = this
		this.world = {
			ground: (x, z) => host.ground(x, z),
			get inRoom() {
				return rooms.current !== null
			},
			ready(x, y, z) {
				const objects = (layers[0] = host.objects)
				layers[1] = host.around
				// From the chest: over a floor it stands on, under the next one.
				rooms.update(objects, eye.set(x, y + body.height * 0.6, z), roomGround, layers[1])
				near.update(layers, x, y + 1, z)
			},
			get tris() {
				return near.tris
			},
			get count() {
				return near.count
			},
			liquid(x, y, z) {
				const inside = near.liquidOver(x, y, z)
				// A cellar under a lake is dry.
				if (rooms.current) return inside
				const outside = host.liquid(x, y, z)
				return inside === null ? outside : outside === null ? inside : Math.max(inside, outside)
			},
		}
	}

	/** How high over its feet the camera looks at it, in yards. */
	get eyeHeight(): number {
		return this.body.height * 0.88
	}

	/** Whether a room's floor is under it, so the terrain over a city is no ceiling for its camera. */
	get inRoom(): boolean {
		return this.rooms.current !== null
	}

	/** Puts it on the floor at or under (x, y, z) and shows it. */
	place(x: number, y: number, z: number) {
		this.active = true
		placeBody(this.body, this.world, x, y, z)
		this.drawY = this.body.y
		this.clip = ANIM.stand
		this.clipMs = this.landed = this.turn = this.tilt = this.lift = 0
		this.before = -1
	}

	/** Takes it off the map. */
	leave() {
		this.active = false
		this.near.clear()
		if (this.shown) this.shown.mesh.visible = false
	}

	/** Which character it is, and the client's revision its model was read at: a change of either loads it (while it is on the map). */
	setLook(look: AvatarLook, client: number) {
		this.look = look
		this.client = client
		if (this.active) this.refresh()
	}

	/** Moves it `dt` seconds on; `turning` is the way the keys turn it (-1 left, 1 right). */
	update(dt: number, input: AvatarInput, turning: number) {
		if (!this.active) return
		this.refresh()
		const b = this.body
		const wasAir = b.mode === 'air' ? b.airTime : 0
		stepBody(b, input, this.world, dt)
		if (wasAir > 0.3 && b.mode === 'ground') this.landed = b.speed > 0.3 ? LAND_MOVING : LAND_STILL
		else this.landed = b.mode === 'ground' ? Math.max(0, this.landed - dt) : 0
		if (this.landed > LAND_MOVING && b.speed > 0.3) this.landed = LAND_MOVING

		// Up a stair the model rises evenly; in the air and in the water it is where the body is.
		const rise = b.y - this.drawY
		this.drawY = b.mode === 'ground' && Math.abs(rise) < STEP_UP * 1.5 ? this.drawY + rise * Math.min(1, dt * 16) : b.y
		const ease = Math.min(1, dt * 12)
		this.turn += (strafeTurn(input) * (b.speed > 0.3 && b.mode !== 'swim' ? 1 : 0) - this.turn) * ease
		this.tilt += ((b.mode === 'swim' && input.forward > 0 ? input.dive : 0) - this.tilt) * ease
		this.lift += (this.liftWanted(input) - this.lift) * Math.min(1, dt * 6)
		this.animate(dt, input, turning)
		this.draw(input.yaw)
	}

	/** How much higher than the body a stroke along the surface is drawn, in yards. */
	private liftWanted(input: AvatarInput): number {
		const b = this.body
		if (b.mode !== 'swim' || input.forward <= 0 || b.speed < 0.3) return 0
		const surface = this.world.liquid(b.x, b.y, b.z)
		if (surface === null) return 0
		const under = surface - b.y - b.height * SWIM_DEPTH
		return b.height * SWIM_LIFT * Math.max(0, 1 - under / LIFT_DEPTH)
	}

	/** Whether its shadow is in the near map, which then needs its new pose. */
	get castsNear(): boolean {
		return this.active && !!this.shown && castsNear(this.shown.pose.skeleton)
	}

	/** Shows or hides the model: from its own eyes it isn't seen. */
	setVisible(on: boolean) {
		if (this.shown) this.shown.mesh.visible = on && this.active
	}

	/** Where the camera's boom from `from` toward `to` must end (0 to 1) to stay before the ground and the buildings' walls. */
	boom(from: THREE.Vector3, to: THREE.Vector3): number {
		const length = from.distanceTo(to)
		if (length < 1e-3) return 1
		let s = this.near.cast(this.layers, from, to)
		if (!this.inRoom) {
			const steps = Math.min(48, Math.ceil(length / 0.5))
			for (let i = 1; i <= steps && i / steps < s; i++) {
				const k = i / steps
				const g = this.host.ground(from.x + (to.x - from.x) * k, from.z + (to.z - from.z) * k)
				if (g !== null && from.y + (to.y - from.y) * k < g + CAMERA_GAP) {
					s = (i - 1) / steps
					break
				}
			}
		}
		return s >= 1 ? 1 : Math.max(0, s - CAMERA_GAP / length)
	}

	/** What it is and does, for the probes. */
	stats() {
		const b = this.body
		return { x: b.x, y: b.y, z: b.z, mode: b.mode, speed: b.speed, clip: this.clip, clips: this.shown ? [...this.shown.clips.keys()] : [], figure: this.shownKey === 'figure', inRoom: this.inRoom, faces: this.near.count }
	}

	dispose() {
		this.load++
		this.drop()
	}

	private animate(dt: number, input: AvatarInput, turning: number) {
		const shown = this.shown
		const have = (id: number) => !!shown?.clips.has(id)
		const start = shown?.clips.get(ANIM.jumpStart)
		const b = this.body
		const want = playable(wantedClip(b, input, !!start && b.airTime * 1000 < start.length - BLEND_MS, this.landed > 0, turning), have)
		if (want !== this.clip) {
			this.before = this.clip
			this.beforeMs = this.clipMs
			this.blendMs = 0
			this.clip = want
			// One stride to another keeps its step; the rest start at their beginning.
			if (ONCE.has(want) || ONCE.has(this.before)) this.clipMs = 0
			else {
				const a = shown?.clips.get(this.before)?.length ?? 1
				this.clipMs = ((this.clipMs % a) / a) * (shown?.clips.get(want)?.length ?? 1)
			}
		} else this.clipMs += dt * 1000 * clipRate(want, b.speed)
		this.blendMs += dt * 1000
		if (!shown) return
		const now = this.playing(this.now, shown, this.clip, this.clipMs)
		if (!now) return
		const before = this.blendMs < BLEND_MS && this.before >= 0 ? this.playing(this.was, shown, this.before, this.beforeMs) : null
		shown.pose.pose(now, before, this.blendMs / BLEND_MS)
	}

	private playing(out: Playing, shown: Shown, id: number, ms: number): Playing | null {
		const c = shown.clips.get(id) ?? shown.clips.get(ANIM.stand)
		if (!c) return null
		out.bones = c.bones
		out.ms = ONCE.has(id) ? Math.min(ms, c.length - 1) : ms
		return out
	}

	private draw(yaw: number) {
		const shown = this.shown
		if (!shown) return
		const b = this.body
		// A model faces +X at rest, and the body faces (-sin yaw, -cos yaw).
		this.q.setFromAxisAngle(UP, yaw + Math.PI / 2 + this.turn)
		if (this.tilt) this.q.multiply(this.q2.setFromAxisAngle(SIDE, -this.tilt))
		this.m.compose(this.p.set(b.x, this.drawY + this.lift, b.z), this.q, this.s.setScalar(shown.scale))
		shown.mesh.setMatrixAt(0, this.m)
		shown.mesh.instanceMatrix.needsUpdate = true
	}

	/** Loads the model when the look or the client changed since it was. */
	private refresh() {
		const look = this.look
		if (!look) return
		const key = hasBackend() ? `${this.client}|${JSON.stringify(look)}` : 'figure'
		if (key === this.wantedKey) return
		this.wantedKey = key
		void this.show(look, key, ++this.load)
	}

	private wantedKey = ''

	private async show(look: AvatarLook, key: string, load: number) {
		let failed = ''
		if (key !== 'figure') {
			try {
				const c = await CharacterAvatar({ ...look, hideHelm: false, hideCloak: false }, look.class)
				if (load !== this.load) return
				if (c.model) {
					const type = (anim: number) => spawnType({ model: c.model, look: c.look, anim }).slice('m2:'.length)
					const mesh = await fetchMesh(type(ANIM.stand))
					if (load !== this.load) return
					if (!mesh.bones || !mesh.boneIdx || !mesh.boneW) throw new Error(`${c.model} has no bones`)
					const asset: ModelAsset = buildWowAsset(mesh)
					const pose = new BlendedPose(asset.geometry, mesh.bones, mesh.boneIdx, mesh.boneW)
					this.put(asset.geometry, asset.material, pose, c.scale, () => releaseWowAsset(asset))
					this.shownKey = key
					this.body.height = c.height
					this.addClip(ANIM.stand, mesh.bones)
					await this.loadClips(
						LOADED.filter((id) => c.anims.includes(id)),
						type,
						load,
					)
					return
				}
				failed = 'the client has no model of this race and gender'
			} catch (e) {
				failed = e instanceof Error ? e.message : String(e)
			}
			if (load !== this.load) return
			this.host.onFail(failed)
			// Its own model stays while only a change of look failed.
			if (this.shown && this.shownKey !== 'figure') return
		}
		const { geometry, boneIdx, boneW } = figureGeometry()
		const material = figureMaterial()
		const clips = figureClips()
		this.put(geometry, material, new BlendedPose(geometry, clips.get(ANIM.stand)!, boneIdx, boneW), 1, () => {
			geometry.dispose()
			material.dispose()
		})
		this.shownKey = 'figure'
		this.body.height = newBody().height
		for (const [id, bones] of clips) this.addClip(id, bones)
	}

	/** Reads the other loops, a few at a time; one that fails is stood in for (`playable`). */
	private async loadClips(ids: number[], type: (anim: number) => string, load: number) {
		let next = 0
		const run = async () => {
			while (next < ids.length && load === this.load) {
				const id = ids[next++]
				try {
					const m = await fetchMesh(type(id))
					if (load === this.load && m.bones) this.addClip(id, m.bones)
				} catch (e) {
					console.warn('avatar animation failed', id, e)
				}
			}
		}
		await Promise.all(Array.from({ length: LOADS }, run))
	}

	private addClip(id: number, bones: AnimBone[]) {
		this.shown?.clips.set(id, { bones, length: clipLength(bones) })
	}

	/** Swaps in a model. */
	private put(geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], pose: BlendedPose, scale: number, free: () => void) {
		this.drop()
		// The pose moves the limbs past the bind pose's sphere (a dive, a swing), which the culling reads.
		geometry.computeBoundingSphere()
		geometry.boundingSphere!.radius *= 1.6
		const mesh = instancedMesh(geometry, material, 1, pose.skeleton, [])
		mesh.name = 'avatar'
		mesh.castShadow = mesh.receiveShadow = true
		mesh.visible = this.active
		mesh.intersectsFrustum = (f: THREE.Frustum) => !isFarCascade(f) && instancesMeet(mesh, f)
		setPacked(mesh, 1, 1)
		this.host.scene.add(mesh)
		this.shown = { mesh, pose, clips: new Map(), scale: scale > 0 ? scale : 1, free }
	}

	private drop() {
		const s = this.shown
		if (!s) return
		this.host.scene.remove(s.mesh)
		s.mesh.dispose()
		s.pose.skeleton.dispose()
		s.free()
		this.shown = null
		this.shownKey = ''
	}
}
