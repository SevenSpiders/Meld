// The Character View's stand-in figure: a plain jointed body made here, for a page with no client or a
// character whose model doesn't load. It is rigged and moved as a client's model is (bones and their
// tracks), so everything past the model's load is the same. It faces +X, as the client's models do.
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { patchCascadeShadows } from '../engine/shadowCascades'
import type { AnimBone, AnimTrack } from '../wow/api'
import { ANIM } from './clips'

/** Each part: its bone's parent and joint, the part's radius, its far end and its colour. */
interface Part {
	parent: number
	joint: [number, number, number]
	to: [number, number, number]
	radius: number
	color: number
}

const CLOTH = 0x4a6f8f
const SKIN = 0xd9b596
const TROUSERS = 0x5b4a3a
const BOOTS = 0x3a2f28

const PELVIS = 0,
	CHEST = 1,
	HEAD = 2,
	ARM_L = 3,
	FORE_L = 4,
	ARM_R = 5,
	FORE_R = 6,
	THIGH_L = 7,
	SHIN_L = 8,
	THIGH_R = 9,
	SHIN_R = 10

const PARTS: Part[] = [
	{ parent: -1, joint: [0, 1, 0], to: [0, 1.12, 0], radius: 0.17, color: TROUSERS },
	{ parent: PELVIS, joint: [0, 1.1, 0], to: [0, 1.46, 0], radius: 0.2, color: CLOTH },
	{ parent: CHEST, joint: [0, 1.6, 0], to: [0.02, 1.84, 0], radius: 0.13, color: SKIN },
	{ parent: CHEST, joint: [0, 1.5, -0.25], to: [0, 1.22, -0.29], radius: 0.07, color: CLOTH },
	{ parent: ARM_L, joint: [0, 1.2, -0.29], to: [0.02, 0.92, -0.3], radius: 0.055, color: SKIN },
	{ parent: CHEST, joint: [0, 1.5, 0.25], to: [0, 1.22, 0.29], radius: 0.07, color: CLOTH },
	{ parent: ARM_R, joint: [0, 1.2, 0.29], to: [0.02, 0.92, 0.3], radius: 0.055, color: SKIN },
	{ parent: PELVIS, joint: [0, 0.96, -0.11], to: [0, 0.56, -0.11], radius: 0.095, color: TROUSERS },
	{ parent: THIGH_L, joint: [0, 0.52, -0.11], to: [0, 0.09, -0.11], radius: 0.075, color: BOOTS },
	{ parent: PELVIS, joint: [0, 0.96, 0.11], to: [0, 0.56, 0.11], radius: 0.095, color: TROUSERS },
	{ parent: THIGH_R, joint: [0, 0.52, 0.11], to: [0, 0.09, 0.11], radius: 0.075, color: BOOTS },
]

/** The body as one geometry, each part's vertices on its own bone. */
export function figureGeometry(): { geometry: THREE.BufferGeometry; boneIdx: Uint8Array; boneW: Uint8Array } {
	const list: THREE.BufferGeometry[] = []
	const bones: number[] = []
	const color = new THREE.Color()
	const add = (g: THREE.BufferGeometry, bone: number, hex: number) => {
		const n = g.getAttribute('position').count
		color.setHex(hex)
		const c = new Float32Array(n * 3)
		for (let i = 0; i < n; i++) color.toArray(c, i * 3)
		g.setAttribute('color', new THREE.BufferAttribute(c, 3))
		list.push(g)
		for (let i = 0; i < n; i++) bones.push(bone)
	}
	const from = new THREE.Vector3()
	const to = new THREE.Vector3()
	PARTS.forEach((p, i) => {
		from.fromArray(p.joint)
		to.fromArray(p.to)
		const length = from.distanceTo(to)
		const g = new THREE.CapsuleGeometry(p.radius, length, 4, 12)
		const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize())
		g.applyQuaternion(turn)
		g.translate((from.x + to.x) / 2, (from.y + to.y) / 2, (from.z + to.z) / 2)
		add(g, i, p.color)
	})
	// Toes and a nose, so its front shows.
	add(new THREE.BoxGeometry(0.3, 0.1, 0.13).translate(0.09, 0.05, -0.11), SHIN_L, BOOTS)
	add(new THREE.BoxGeometry(0.3, 0.1, 0.13).translate(0.09, 0.05, 0.11), SHIN_R, BOOTS)
	add(new THREE.BoxGeometry(0.06, 0.05, 0.04).translate(0.15, 1.72, 0), HEAD, SKIN)
	const geometry = mergeGeometries(list)
	for (const g of list) g.dispose()
	const boneIdx = new Uint8Array(bones.length * 4)
	const boneW = new Uint8Array(bones.length * 4)
	bones.forEach((b, i) => {
		boneIdx[i * 4] = b
		boneW[i * 4] = 255
	})
	return { geometry, boneIdx, boneW }
}

export function figureMaterial(): THREE.Material {
	const m = new THREE.MeshLambertMaterial({ vertexColors: true })
	patchCascadeShadows(m)
	return m
}

const KEYS = 16

/** A turn about the sideways axis (swinging a limb forward and back) through a loop of `ms`: `angle` by the loop's phase, 0 to 2π. */
function swing(ms: number, angle: (phase: number) => number): AnimTrack {
	const t: number[] = []
	const v: number[] = []
	for (let i = 0; i <= KEYS; i++) {
		const a = angle((i / KEYS) * Math.PI * 2) / 2
		t.push((i / KEYS) * ms)
		v.push(0, 0, Math.sin(a), Math.cos(a))
	}
	return { t, v, loop: ms }
}

function rise(ms: number, height: (phase: number) => number): AnimTrack {
	const t: number[] = []
	const v: number[] = []
	for (let i = 0; i <= KEYS; i++) {
		t.push((i / KEYS) * ms)
		v.push(0, height((i / KEYS) * Math.PI * 2), 0)
	}
	return { t, v, loop: ms }
}

/** One loop: each bone's swing, and the whole body's rise and lean. */
function loop(ms: number, turns: Partial<Record<number, (p: number) => number>>, up: (p: number) => number = () => 0): AnimBone[] {
	return PARTS.map((p, i) => {
		const bone: AnimBone = { parent: p.parent, pivot: p.joint }
		const a = turns[i]
		if (a) bone.rot = swing(ms, a)
		if (i === PELVIS) bone.tr = rise(ms, up)
		return bone
	})
}

const { sin, cos, max } = Math

/** A stride of `reach` radians: the legs swing against each other, the knees bend on the way forward, the arms against the legs. */
function stride(ms: number, reach: number, lean: number, back = 1): AnimBone[] {
	return loop(
		ms,
		{
			[PELVIS]: () => -lean,
			[THIGH_L]: (p) => sin(p * back) * reach + lean,
			[THIGH_R]: (p) => -sin(p * back) * reach + lean,
			[SHIN_L]: (p) => -max(0, cos(p * back)) * reach * 1.6,
			[SHIN_R]: (p) => -max(0, -cos(p * back)) * reach * 1.6,
			[ARM_L]: (p) => -sin(p * back) * reach,
			[ARM_R]: (p) => sin(p * back) * reach,
			[FORE_L]: () => reach,
			[FORE_R]: () => reach,
		},
		(p) => Math.abs(cos(p)) * 0.05 * reach,
	)
}

/** The figure's loops, by the AnimationData IDs the client's models have theirs under. */
export function figureClips(): Map<number, AnimBone[]> {
	return new Map([
		[ANIM.stand, loop(2600, { [CHEST]: (p) => sin(p) * 0.015, [ARM_L]: (p) => sin(p) * 0.03, [ARM_R]: (p) => sin(p) * 0.03 }, (p) => sin(p) * 0.004)],
		[ANIM.run, stride(700, 0.85, 0.14)],
		[ANIM.back, stride(900, 0.45, -0.04, -1)],
		[ANIM.jump, loop(1000, { [THIGH_L]: () => 0.7, [SHIN_L]: () => -1, [THIGH_R]: () => 0.1, [SHIN_R]: () => -0.6, [ARM_L]: () => -0.5, [ARM_R]: () => 0.7, [FORE_L]: () => 0.6, [FORE_R]: () => 0.6 })],
		[
			ANIM.swimIdle,
			loop(1800, { [THIGH_L]: (p) => sin(p) * 0.35, [THIGH_R]: (p) => -sin(p) * 0.35, [SHIN_L]: () => -0.4, [SHIN_R]: () => -0.4, [ARM_L]: (p) => 0.9 + sin(p) * 0.3, [ARM_R]: (p) => 0.9 - sin(p) * 0.3 }, (p) => sin(p) * 0.04),
		],
		[
			ANIM.swim,
			loop(1100, {
				[PELVIS]: () => -1.25,
				[HEAD]: () => 0.7,
				[THIGH_L]: (p) => sin(p * 2) * 0.35,
				[THIGH_R]: (p) => -sin(p * 2) * 0.35,
				[ARM_L]: (p) => 1.6 + sin(p) * 1.3,
				[ARM_R]: (p) => 1.6 - sin(p) * 1.3,
			}),
		],
	])
}
