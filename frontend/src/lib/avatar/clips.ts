// Which of a character's animations the avatar plays for what it does, and how fast.
import type { AnimBone } from '../wow/api'
import type { AvatarBody, AvatarInput } from './avatarMove'

/** The AnimationData IDs a moving character plays. */
export const ANIM = {
	stand: 0,
	walk: 4,
	run: 5,
	turnLeft: 11,
	turnRight: 12,
	back: 13,
	jumpStart: 37,
	jump: 38,
	jumpEnd: 39,
	fall: 40,
	swimIdle: 41,
	swim: 42,
	swimLeft: 43,
	swimRight: 44,
	swimBack: 45,
	landRun: 187,
} as const

/** What to play for an animation a model lacks, one after another. */
const INSTEAD: Record<number, number> = {
	[ANIM.walk]: ANIM.run,
	[ANIM.turnLeft]: ANIM.stand,
	[ANIM.turnRight]: ANIM.stand,
	[ANIM.back]: ANIM.walk,
	[ANIM.jumpStart]: ANIM.jump,
	[ANIM.jump]: ANIM.fall,
	[ANIM.jumpEnd]: ANIM.stand,
	[ANIM.fall]: ANIM.jump,
	[ANIM.swimIdle]: ANIM.stand,
	[ANIM.swim]: ANIM.swimIdle,
	[ANIM.swimLeft]: ANIM.swim,
	[ANIM.swimRight]: ANIM.swim,
	[ANIM.swimBack]: ANIM.swim,
	[ANIM.landRun]: ANIM.run,
	[ANIM.run]: ANIM.walk,
}

/** The animation to play for `id` with the ones in `have`: itself, else what stands in for it, else Stand. */
export function playable(id: number, have: (id: number) => boolean): number {
	const seen = new Set<number>()
	for (let at = id; !seen.has(at); at = INSTEAD[at] ?? ANIM.stand) {
		if (have(at)) return at
		seen.add(at)
	}
	return ANIM.stand
}

/** The animations that play once: a jump's start and its landing. */
export const ONCE: ReadonlySet<number> = new Set([ANIM.jumpStart, ANIM.jumpEnd, ANIM.landRun])

/** The speed the client's run, walk and backward loops are made for, in yards a second: a faster body plays them faster. */
const MADE_FOR: Record<number, number> = { [ANIM.run]: 7, [ANIM.walk]: 2.5, [ANIM.back]: 4.5, [ANIM.swim]: 4.7222, [ANIM.landRun]: 7 }
/** A loop played faster than this looks like a flicker, however fast the body goes (Ctrl+Shift). */
const RATE_MAX = 2.2

/** How fast to play loop `id` for a body moving at `speed`. */
export function clipRate(id: number, speed: number): number {
	const made = MADE_FOR[id]
	return made ? Math.min(RATE_MAX, Math.max(0.5, speed / made)) : 1
}

/** How long a loop lasts, in ms: what most of its moving tracks loop at (a few may run on the model's own clock). */
export function clipLength(bones: readonly AnimBone[]): number {
	const votes = new Map<number, number>()
	for (const b of bones) for (const t of [b.tr, b.rot, b.sc]) if (t?.loop && t.t.length > 1) votes.set(t.loop, (votes.get(t.loop) ?? 0) + 1)
	let best = 1000
	let most = 0
	for (const [ms, n] of votes) if (n > most) [best, most] = [ms, n]
	return best
}

/**
 * The animation for `body` under `input`. `landed` says the body touched down within its landing's
 * length, `turning` which way it turns where it stands (-1 left, 1 right).
 */
export function wantedClip(body: AvatarBody, input: Pick<AvatarInput, 'forward' | 'right'>, jumpStarting: boolean, landed: boolean, turning: number): number {
	if (body.mode === 'swim') {
		if (body.speed < 0.3) return ANIM.swimIdle
		if (input.forward < 0) return ANIM.swimBack
		if (input.forward === 0 && input.right) return input.right < 0 ? ANIM.swimLeft : ANIM.swimRight
		return ANIM.swim
	}
	if (body.mode === 'air') {
		if (body.jumped) return jumpStarting ? ANIM.jumpStart : ANIM.jump
		// A hop down a kerb keeps its stride.
		if (body.airTime > 0.25) return ANIM.fall
	}
	const moving = body.speed > 0.3
	if (landed) return moving ? ANIM.landRun : ANIM.jumpEnd
	if (!moving) return turning < 0 ? ANIM.turnLeft : turning > 0 ? ANIM.turnRight : ANIM.stand
	if (input.forward < 0) return ANIM.back
	return body.speed < 4 ? ANIM.walk : ANIM.run
}

/**
 * How far the model turns from the way the body faces, so its legs run the way it moves: a strafe
 * turns it sideways, and running back and aside half of it the other way, as the game's does.
 */
export function strafeTurn(input: Pick<AvatarInput, 'forward' | 'right'>): number {
	if (!input.right) return 0
	const side = -Math.sign(input.right)
	if (input.forward > 0) return (side * Math.PI) / 4
	if (input.forward < 0) return (-side * Math.PI) / 4
	return (side * Math.PI) / 2
}
