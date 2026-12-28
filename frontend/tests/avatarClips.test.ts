// Which animation the Character View's avatar plays, and the pose between two.
import { describe, expect, test } from 'bun:test'
import * as THREE from 'three'
import { newBody, type AvatarBody } from '../src/lib/avatar/avatarMove'
import { ANIM, clipLength, clipRate, playable, strafeTurn, wantedClip } from '../src/lib/avatar/clips'
import { figureClips, figureGeometry } from '../src/lib/avatar/figure'
import { BlendedPose } from '../src/lib/avatar/pose'

const body = (b: Partial<AvatarBody>): AvatarBody => ({ ...newBody(), mode: 'ground', ...b })
const clip = (b: Partial<AvatarBody>, forward = 0, right = 0, landed = false, turning = 0) => wantedClip(body(b), { forward, right }, false, landed, turning)

describe('the animation wanted', () => {
	test('on the ground', () => {
		expect(clip({})).toBe(ANIM.stand)
		expect(clip({ speed: 7 }, 1)).toBe(ANIM.run)
		expect(clip({ speed: 4.5 }, -1)).toBe(ANIM.back)
		expect(clip({}, 0, 0, false, -1)).toBe(ANIM.turnLeft)
		// Running into a wall it stands.
		expect(clip({ speed: 0 }, 1)).toBe(ANIM.stand)
	})
	test('in the air: a jump, a fall, and a kerb keeps the stride', () => {
		expect(clip({ mode: 'air', jumped: true, airTime: 1, speed: 7 }, 1)).toBe(ANIM.jump)
		expect(clip({ mode: 'air', airTime: 1, speed: 7 }, 1)).toBe(ANIM.fall)
		expect(clip({ mode: 'air', airTime: 0.1, speed: 7 }, 1)).toBe(ANIM.run)
		expect(clip({ speed: 7 }, 1, 0, true)).toBe(ANIM.landRun)
		expect(clip({}, 0, 0, true)).toBe(ANIM.jumpEnd)
	})
	test('in the water', () => {
		expect(clip({ mode: 'swim' })).toBe(ANIM.swimIdle)
		expect(clip({ mode: 'swim', speed: 4 }, 1)).toBe(ANIM.swim)
		expect(clip({ mode: 'swim', speed: 4 }, 0, -1)).toBe(ANIM.swimLeft)
	})
	test('one a model lacks is stood in for, whatever it has', () => {
		const have =
			(...ids: number[]) =>
			(id: number) =>
				ids.includes(id)
		expect(playable(ANIM.jumpStart, have(0, 5, 38))).toBe(ANIM.jump)
		expect(playable(ANIM.swimLeft, have(0, 41))).toBe(ANIM.swimIdle)
		for (const id of Object.values(ANIM)) expect(playable(id, have(0))).toBe(ANIM.stand)
		for (const id of Object.values(ANIM)) expect(playable(id, () => false)).toBe(ANIM.stand)
	})
	test('a strafe turns the model the way it moves', () => {
		// To the right of a body facing yaw 0 (-Z) is +X: a turn clockwise from above, which is negative.
		expect(strafeTurn({ forward: 0, right: 1 })).toBeCloseTo(-Math.PI / 2)
		expect(strafeTurn({ forward: 1, right: -1 })).toBeCloseTo(Math.PI / 4)
		expect(strafeTurn({ forward: -1, right: 1 })).toBeCloseTo(Math.PI / 4)
		expect(strafeTurn({ forward: 1, right: 0 })).toBe(0)
	})
	test('a faster body plays its run faster, up to a limit', () => {
		expect(clipRate(ANIM.run, 7)).toBeCloseTo(1)
		expect(clipRate(ANIM.run, 84)).toBeLessThan(3)
		expect(clipRate(ANIM.stand, 0)).toBe(1)
	})
})

describe('the pose', () => {
	const { geometry, boneIdx, boneW } = figureGeometry()
	const clips = figureClips()
	const bones = (id: number) => clips.get(id)!
	test('a blend starts at the loop it leaves and ends at the one it takes', () => {
		const pose = new BlendedPose(geometry, bones(ANIM.stand), boneIdx, boneW)
		const knee = (now: number, before: number | null, share: number) => {
			pose.pose({ bones: bones(now), ms: 100 }, before === null ? null : { bones: bones(before), ms: 100 }, share)
			return new THREE.Vector3(0, 0.1, -0.11).applyMatrix4(pose.boneMatrix(8)!)
		}
		const stand = knee(ANIM.stand, null, 1)
		const run = knee(ANIM.run, null, 1)
		expect(stand.distanceTo(run)).toBeGreaterThan(0.1)
		expect(knee(ANIM.run, ANIM.stand, 0).distanceTo(stand)).toBeLessThan(1e-5)
		expect(knee(ANIM.run, ANIM.stand, 1).distanceTo(run)).toBeLessThan(1e-5)
		const half = knee(ANIM.run, ANIM.stand, 0.5)
		expect(half.distanceTo(stand)).toBeLessThan(stand.distanceTo(run))
	})
	test('a loop’s length is its moving tracks’', () => {
		expect(clipLength(bones(ANIM.run))).toBe(700)
		expect(clipLength([])).toBe(1000)
	})
	test('the stand-in stands about as high as a person, on the ground, facing +X', () => {
		geometry.computeBoundingBox()
		const b = geometry.boundingBox!
		expect(b.min.y).toBeGreaterThan(-0.05)
		expect(b.min.y).toBeLessThan(0.05)
		expect(b.max.y).toBeGreaterThan(1.8)
		expect(b.max.y).toBeLessThan(2.1)
		expect(b.max.x).toBeGreaterThan(-b.min.x)
	})
})
