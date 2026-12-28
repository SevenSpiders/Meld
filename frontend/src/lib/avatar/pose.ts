import * as THREE from 'three'
import type { AnimBone, AnimTrack } from '../wow/api'
import { ModelAnimation } from '../world/Animator'
import { sampleTrack } from '../world/uvAnim'

/** One loop at one time. */
export interface Playing {
	bones: readonly AnimBone[]
	ms: number
}

const a3 = [0, 0, 0]
const b3 = [0, 0, 0]
const a4 = [0, 0, 0, 1]
const b4 = [0, 0, 0, 1]

function vec(tr: AnimTrack | undefined, ms: number, rest: number, out: number[]) {
	if (tr) sampleTrack(tr, ms, 3, out)
	else out[0] = out[1] = out[2] = rest
}

/**
 * The avatar's own skeleton, posed by one loop or on the way from one to the next. A placed model has a
 * loop for all its instances (`ModelAnimation`); the avatar has several, blended bone by bone.
 */
export class BlendedPose extends ModelAnimation {
	private t = new THREE.Vector3()
	private s = new THREE.Vector3()
	private q = new THREE.Quaternion()
	private q2 = new THREE.Quaternion()

	/** Poses the bones as `now`, or `share` of the way (0 to 1) from `before` to it. */
	pose(now: Playing, before: Playing | null, share: number) {
		const n = this.bones.length
		const blend = before && share < 1 && before.bones.length === n
		for (let i = 0; i < n; i++) {
			const bone = now.bones[i] ?? this.bones[i]
			vec(bone.tr, now.ms, 0, a3)
			this.t.fromArray(a3)
			vec(bone.sc, now.ms, 1, a3)
			this.s.fromArray(a3)
			this.turn(bone, now.ms, a4, this.q)
			if (blend) {
				const from = before.bones[i]
				vec(from.tr, before.ms, 0, b3)
				this.t.set(b3[0] + (this.t.x - b3[0]) * share, b3[1] + (this.t.y - b3[1]) * share, b3[2] + (this.t.z - b3[2]) * share)
				vec(from.sc, before.ms, 1, b3)
				this.s.set(b3[0] + (this.s.x - b3[0]) * share, b3[1] + (this.s.y - b3[1]) * share, b3[2] + (this.s.z - b3[2]) * share)
				this.turn(from, before.ms, b4, this.q2)
				this.q2.slerp(this.q, share)
				this.q.copy(this.q2)
			}
			const m = this.mats[i]
			m.compose(this.t, this.q, this.s)
			// About the pivot p: t + p - M·p.
			const e = m.elements
			const [x, y, z] = bone.pivot
			e[12] += x - (e[0] * x + e[4] * y + e[8] * z)
			e[13] += y - (e[1] * x + e[5] * y + e[9] * z)
			e[14] += z - (e[2] * x + e[6] * y + e[10] * z)
			// M2 lists parents before children.
			if (bone.parent >= 0 && bone.parent < i) m.premultiply(this.mats[bone.parent])
		}
		this.posedAt = now.ms
		this.skeleton.changed = true
	}

	private turn(bone: AnimBone, ms: number, scratch: number[], out: THREE.Quaternion) {
		if (!bone.rot) return void out.identity()
		sampleTrack(bone.rot, ms, 4, scratch)
		out.fromArray(scratch).normalize()
	}
}
