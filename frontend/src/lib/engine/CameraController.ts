import * as THREE from 'three'
import { MouseLookBegin, MouseLookEnd, MouseLookRecenter } from '../wails/App'
import { LookWarp } from './lookWarp'
import type { DocCamera } from './MapDocument'
import { letGo } from './mouseButtons'
import { moveStep, walkFloor, WALK_HEIGHT, WALK_STEP, type CameraMoveScratch } from './cameraMove'
import { CAMERA_KEYS } from '../ui/commands'
import { TURN_RATE, type AvatarInput } from '../avatar/avatarMove'

/** Whether any of `codes` is held. */
function held(keys: Set<string>, codes: readonly string[]): boolean {
	for (const c of codes) if (keys.has(c)) return true
	return false
}

/** WebView2 shows a banner on every pointer lock, so Windows hides and recentres the cursor natively. */
const nativeLook = navigator.userAgent.includes('Windows')

/** A walking character's run speed, in yards a second (the game's 7). */
const WALK_SPEED = 7

/** The Character View's boom: how far behind the character the camera starts and at most goes, and from where on it looks through its eyes, in yards. */
const BOOM_START = 9
const BOOM_MAX = 50
export const BOOM_EYES = 1
/** How far the Character View's camera looks up from under and down from over the character (radians). */
const BOOM_LOW = -1.2

/** The character the Character View drives (`avatar/Avatar.ts`), as the camera needs it. */
export interface DrivenCharacter {
	readonly body: { readonly x: number; readonly y: number; readonly z: number; readonly mode: string; readonly speed: number }
	readonly eyeHeight: number
	place(x: number, y: number, z: number): void
	leave(): void
	update(dt: number, input: AvatarInput, turning: number): void
	setVisible(on: boolean): void
	/** Where a boom from the one point toward the other must end (0 to 1) to stay before the walls and the ground. */
	boom(from: THREE.Vector3, to: THREE.Vector3): number
}

/**
 * The camera, in one of two modes (with `walk`, `character` and `topDown` below, the Camera menu's five views,
 * `lib/ui/cameraView.ts`, #750).
 *
 * Flying View is first person: `target` is the camera's own position, RMB drag looks
 * around, W/S fly the way the camera looks, A/D strafe, Space/X go up and down, and the wheel sets
 * the speed. Nothing snaps to the ground, so caves and cellars can be entered.
 *
 * With `followGround` on (Orbit View, the app's default through `prefs.cameraFollowGround`) it is a third-person orbit camera: the target rides the terrain (or the
 * water), RMB orbits, MMB pans, the wheel zooms, and the camera stays above the ground, which suits
 * sculpting from above.
 */
export class CameraController {
	readonly target = new THREE.Vector3()
	yaw = Math.PI * 0.25
	pitch = 0.75
	distance = 90
	minDistance = 4
	maxDistance = 900
	/** The side of the square the target stays in (with a tenth over each edge), from (boundsX0, boundsZ0). */
	bounds = 512
	boundsX0 = 0
	boundsZ0 = 0
	/** Preferences: multipliers for move speed / mouse orbit, and Y inversion. */
	speed = 1
	sensitivity = 1
	invertY = false
	/** Keep the target on the ground and the camera above it, instead of flying first person. */
	followGround = false
	/**
	 * Camera collision (Noggit Red's): the flying camera stays at least COLLIDE_HEIGHT above the ground
	 * (or the water over it), or in a WMO above its floor (`collisionFloor`), so it can't sink into a hill
	 * or a street, and off the WMOs' walls (`collideWalls`);
	 * off, it enters caves and cellars and flies through walls.
	 */
	collision = false
	/**
	 * With `collision` on, the flying camera also keeps off the placed WMOs' walls and floors (#305),
	 * and the walker always stops at their walls (#313): the Engine's hook moves `to`, where the eye is
	 * going from `from` this frame, to where it stops.
	 */
	collideWalls: ((from: THREE.Vector3, to: THREE.Vector3) => void) | null = null
	/**
	 * With `collision` on, the floor the flying camera stays COLLIDE_HEIGHT above at `at`, given the
	 * ground's height there (#310): the Engine's hook puts a WMO's floor in place of the terrain while the
	 * eye is in one of its rooms, since in a city the terrain runs above and below the streets. `jumped`
	 * says the eye came there by a jump, so what the Engine knew of its room is out of date.
	 */
	collisionFloor: ((at: THREE.Vector3, ground: number, jumped: boolean) => number) | null = null
	/** The collision step's probes (`cameraMove.ts` `moveStep`). */
	private moveScratch: CameraMoveScratch = { floor: new THREE.Vector3(), wall: new THREE.Vector3() }
	/** Where the eye was after the last `update`, and whether it has jumped since (a teleport, a mode change), which is no move to collide. */
	private settled = new THREE.Vector3()
	private jumped = true
	/**
	 * The Engine draws the top-down 2D view (U) from above `target` with its own camera; here it only
	 * means the wheel zooms (`distance`), and the keys and a middle drag pan across the ground, as they
	 * do when following the ground.
	 */
	topDown = false
	/**
	 * Camera › Walking View (#21, Noggit Red's FPS camera): first person with the eye WALK_HEIGHT above the
	 * ground, moving level at a run whichever way it looks, as a player walks the map, stopped by
	 * the WMOs' walls (`collideWalls`, whatever `collision` says). The camera it
	 * left is kept and comes back when the walk ends.
	 */
	walk = false
	private beforeWalk: { target: THREE.Vector3; yaw: number; pitch: number; distance: number; followGround: boolean } | null = null
	/**
	 * Camera › Character View: a character of its own on the map (`avatar`), walked with the keys as in
	 * the game, the camera behind it. The movement keys run and turn it (or strafe while the right button
	 * is held), the turn keys strafe, up jumps (and rises in water) and down dives. A right drag turns
	 * it with the camera, a middle drag looks around it, the wheel moves the camera in and out, through its eyes
	 * at the closest. The target is the point the camera looks at, so a jump of the target from outside
	 * (Focus, the minimap, a bookmark, a tab switch) puts the character there. As a walk does, it keeps the camera it left.
	 */
	character = false
	avatar: DrivenCharacter | null = null
	/** The way the character faces, as a yaw, how far back the camera is asked to be, and how far it is. */
	private heading = 0
	private boomWant = BOOM_START
	private boomNow = BOOM_START
	private jumpPressed = false
	private paused = false
	private boomEnd = new THREE.Vector3()
	private input: AvatarInput = { forward: 0, right: 0, jump: false, up: false, down: false, yaw: 0, dive: 0, fast: 1 }
	/** Flight speed multiplier set by the wheel. */
	private flyBoost = 1
	/** When this returns true the arrow keys are left to the editor (object nudging). */
	arrowsBlocked: () => boolean = () => false
	/** When this returns true the wheel is left to the editor (e.g. Ctrl+scroll rotates a placement). */
	wheelBlocked: (e: WheelEvent) => boolean = () => false
	/** A right-click that did not orbit (the pointer barely moved): the editor's context menu. */
	onContextClick: (e: PointerEvent) => void = () => {}
	/** When this returns true a right press is left to the editor (Alt+right-drag sizes a brush). */
	rightBlocked: (e: PointerEvent) => boolean = () => false
	private rightMoved = 0

	private keys = new Set<string>()
	private drag: 'orbit' | 'pan' | null = null
	private last = new THREE.Vector2()
	/** Native mouse look: whether it runs, and its recentring of the hidden cursor on the drag's start. */
	private looking = false
	private warp = new LookWarp()
	private smoothTargetY = 0
	private abort = new AbortController()

	constructor(
		private camera: THREE.PerspectiveCamera,
		private dom: HTMLElement,
		readonly ground: (x: number, z: number) => number,
	) {
		const sig = { signal: this.abort.signal }
		dom.addEventListener('pointerdown', this.onDown, sig)
		window.addEventListener('pointermove', this.onMove, sig)
		window.addEventListener('pointerup', this.onUp, sig)
		window.addEventListener('pointercancel', this.onUp, sig)
		dom.addEventListener('wheel', this.onWheel, { passive: false, signal: this.abort.signal })
		dom.addEventListener('contextmenu', (e) => e.preventDefault(), sig)
		window.addEventListener('keydown', this.onKeyDown, sig)
		window.addEventListener('keyup', (e) => this.keys.delete(e.code), sig)
		window.addEventListener(
			'blur',
			() => {
				this.keys.clear()
				this.endLook()
			},
			sig,
		)
	}

	get isDragging() {
		return this.drag !== null
	}

	/** Looks at the ground point (x, z) from `distance` away (flying: the camera moves back to there). */
	focus(x: number, z: number, distance?: number) {
		if (distance) this.distance = distance
		this.target.set(x, this.ground(x, z), z)
		this.smoothTargetY = this.target.y
		this.jumped = true
		if (!this.followGround && !this.character) {
			this.pitch = Math.max(this.pitch, 0.3)
			this.target.add(this.viewOffset(this.distance))
		}
	}

	/** Puts the camera back on a saved view (a bookmark or a copied scene) without easing to it. */
	setView(x: number, y: number, z: number, yaw: number, pitch: number, distance: number) {
		this.target.set(x, y, z)
		this.smoothTargetY = y
		this.yaw = yaw
		this.pitch = pitch
		this.distance = distance
		this.jumped = true
	}

	/** Scratch for `viewOffset`, which the frame's update calls. */
	private offsetScratch = new THREE.Vector3()

	/** The offset from a looked-at point back to the camera, `dist` away along the view direction; a shared scratch, used at once. */
	private viewOffset(dist: number, out = this.offsetScratch) {
		const cp = Math.cos(this.pitch)
		return out.set(Math.sin(this.yaw) * cp * dist, Math.sin(this.pitch) * dist, Math.cos(this.yaw) * cp * dist)
	}

	/** Switches ground following on or off without the view jumping. */
	setFollowGround(on: boolean) {
		// While walking the setting is for the camera the walk returns to.
		if (this.walk || this.character) {
			if (this.beforeWalk) this.beforeWalk.followGround = on
			return
		}
		if (on === this.followGround) return
		this.followGround = on
		this.jumped = true
		if (on) {
			// The camera stays put; the orbit target is the ground in front of it, as far as it was looking.
			this.pitch = Math.max(this.pitch, 0.08)
			const back = this.viewOffset(this.distance)
			this.target.sub(back)
			this.target.y = this.ground(this.target.x, this.target.z)
			this.smoothTargetY = this.target.y
		} else {
			// First person starts where the camera was.
			this.target.copy(this.camera.position)
		}
	}

	private onDown = (e: PointerEvent) => {
		if (e.button === 2 && this.rightBlocked(e)) return
		if (e.button === 2) this.drag = 'orbit'
		else if (e.button === 1) this.drag = 'pan'
		else return
		e.preventDefault()
		this.last.set(e.clientX, e.clientY)
		this.rightMoved = 0
		this.dom.setPointerCapture?.(e.pointerId)
		// Looking around hides the cursor and never runs into the screen's edge.
		if (e.button === 2) {
			if (nativeLook) this.beginLook(e)
			else this.dom.requestPointerLock?.()
		}
	}

	private onMove = (e: PointerEvent) => {
		if (!this.drag) return
		// With another button still down, the drag's own release is a move (mouseButtons.ts).
		if (letGo(e, this.drag === 'orbit' ? 2 : 1)) {
			this.onUp(e)
			return
		}
		const locked = document.pointerLockElement === this.dom
		if (this.drag === 'orbit') this.rightMoved += Math.abs(e.movementX) + Math.abs(e.movementY)
		let dx = locked ? e.movementX : e.clientX - this.last.x
		let dy = locked ? e.movementY : e.clientY - this.last.y
		this.last.set(e.clientX, e.clientY)
		if (this.looking) {
			// The cursor's jumps back to the anchor are not the user's (lookWarp.ts, #724).
			if (this.warp.move(e.clientX, e.clientY, e.clientX - dx, e.clientY - dy, e.timeStamp)) void MouseLookRecenter()
			dx = this.warp.dx
			dy = this.warp.dy
		}
		if (this.drag === 'orbit') {
			const k = 0.005 * this.sensitivity
			this.yaw -= dx * k
			// Looking up is only useful when flying; on the ground the camera stays above the target.
			this.pitch = THREE.MathUtils.clamp(this.pitch + dy * k * (this.invertY ? -1 : 1), this.character ? BOOM_LOW : this.followGround ? 0.08 : -1.45, 1.52)
			// The right button steers the character with the camera, as in the game.
			if (this.character) this.heading = this.yaw
		} else if (this.character && !this.topDown) {
			const k = 0.005 * this.sensitivity
			this.yaw -= dx * k
			this.pitch = THREE.MathUtils.clamp(this.pitch + dy * k * (this.invertY ? -1 : 1), BOOM_LOW, 1.52)
		} else if (this.followGround || this.topDown) {
			const s = this.distance * 0.0016
			// Grab-the-ground: forward = camera→target, right = forward × up.
			const fx = -Math.sin(this.yaw)
			const fz = -Math.cos(this.yaw)
			this.target.x += (fz * dx + fx * dy) * s
			this.target.z += (-fx * dx + fz * dy) * s
			this.clampTarget()
		} else {
			// Flying: a middle drag slides the camera sideways and up/down.
			const s = 0.05 * this.flyBoost
			const fx = -Math.sin(this.yaw)
			const fz = -Math.cos(this.yaw)
			this.target.x += -fz * -dx * s
			this.target.z += fx * -dx * s
			this.target.y += dy * s
			this.clampTarget()
		}
	}

	private onUp = (e: PointerEvent) => {
		if (!this.drag || !letGo(e, this.drag === 'orbit' ? 2 : 1)) return
		const orbit = this.drag === 'orbit'
		this.drag = null
		if (!orbit) return
		if (document.pointerLockElement === this.dom) document.exitPointerLock()
		this.endLook()
		// Only the right button on its own opens the context menu, not one let go with another still down.
		if (e.type === 'pointerup' && this.rightMoved < 4) this.onContextClick(e)
	}

	private beginLook(e: PointerEvent) {
		this.looking = true
		this.warp.begin(e.clientX, e.clientY)
		document.documentElement.classList.add('mouse-look')
		MouseLookBegin().then(
			(ok) => {
				if (!ok) this.looking = false
			},
			() => (this.looking = false),
		)
	}

	private endLook() {
		if (!this.looking) return
		this.looking = false
		document.documentElement.classList.remove('mouse-look')
		void MouseLookEnd()
	}

	private onWheel = (e: WheelEvent) => {
		e.preventDefault() // also stops Ctrl+wheel from zooming the webview
		if (this.wheelBlocked(e)) return
		const f = Math.exp(Math.sign(e.deltaY) * Math.min(Math.abs(e.deltaY), 200) * 0.0012)
		if (this.character && !this.topDown) {
			// Out of the character's eyes in one notch, and into them past the closest view of it.
			const next = this.boomWant < BOOM_EYES ? (f > 1 ? 2.5 : 0) : this.boomWant * f
			this.boomWant = next < 1.5 && f < 1 ? 0 : THREE.MathUtils.clamp(next, 0, BOOM_MAX)
		} else if (this.followGround || this.topDown) this.distance = THREE.MathUtils.clamp(this.distance * f, this.minDistance, this.maxDistance)
		else this.flyBoost = THREE.MathUtils.clamp(this.flyBoost / f, 0.1, 8)
	}

	private onKeyDown = (e: KeyboardEvent) => {
		const el = e.target as HTMLElement | null
		if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) return
		// Ctrl and Alt combinations are the editor's shortcuts, except Ctrl held as the very-fast modifier.
		if (e.metaKey) {
			// macOS sends no keyup for a key let go while Cmd is held, so the camera would fly on after Cmd+S.
			this.keys.clear()
			return
		}
		if (e.altKey) return
		if (e.ctrlKey && !e.code.startsWith('Control') && !e.code.startsWith('Shift')) return
		if (e.code.startsWith('Arrow') && this.arrowsBlocked()) return
		if (this.character && CAMERA_KEYS.camUp.includes(e.code) && !e.repeat) this.jumpPressed = true
		this.keys.add(e.code)
	}

	/** Whether the camera walks, or a character is on the map; each frame's settings. From one to the other it goes on from where it is. */
	setAfoot(walk: boolean, character: boolean) {
		// The one going on first: it takes over the camera to go back to, which the other going off would restore.
		if (character) {
			this.setCharacter(true)
			this.setWalk(walk)
		} else {
			this.setWalk(walk)
			this.setCharacter(false)
		}
	}

	/** The camera a walk or the Character View starting now goes back to: the one before the other of the two, when it takes over from that. */
	private leaveView() {
		this.beforeWalk ??= { target: this.target.clone(), yaw: this.yaw, pitch: this.pitch, distance: this.distance, followGround: this.followGround }
	}

	/** The camera on this map, for its tab to come back to (`arrive`). */
	leaveMap(): DocCamera {
		const b = this.beforeWalk
		const before = b ? { target: b.target.clone(), yaw: b.yaw, pitch: b.pitch, distance: b.distance } : undefined
		return { target: this.target.clone(), yaw: this.yaw, pitch: this.pitch, distance: this.distance, before }
	}

	/**
	 * Shows another map from `c` (what `leaveMap` gave for it), or as set already without one. A walk or the
	 * Character View goes on there, and goes back to a camera of that map, not to a spot on the one it started on.
	 */
	arrive(c?: DocCamera | null) {
		const b = this.beforeWalk
		const from = !b && c?.before ? c.before : c
		if (from) {
			this.target.copy(from.target)
			this.yaw = from.yaw
			this.pitch = from.pitch
			this.distance = from.distance
		}
		this.jumped = true
		// The character is put down on this map even while the top-down view has it wait.
		this.paused = false
		if (!b) return
		const back = c?.before ?? this
		b.target.copy(back.target)
		b.yaw = back.yaw
		b.pitch = back.pitch
		b.distance = back.distance
	}

	/** Starts or ends the walk; ending it puts back the camera the walk started from. */
	private setWalk(on: boolean) {
		if (on === this.walk) return
		this.jumped = true
		if (on) {
			this.leaveView()
			if (this.character) {
				this.character = false
				this.avatar?.leave()
			}
			// The eye starts where the camera is (an orbit camera's eye is behind its target), looking level.
			if (this.followGround) this.target.copy(this.camera.position)
			this.followGround = false
			this.pitch = Math.min(this.pitch, 0.3)
			this.walk = true
			// From the eye down, so the walk starts on the street under a camera flying over a city.
			this.target.y = walkFloor(this.target, this.target.y, true, this, this.moveScratch.floor) + WALK_HEIGHT
			return
		}
		this.walk = false
		this.restoreView()
	}

	/** Puts back the camera a walk or the Character View started from. */
	private restoreView() {
		const b = this.beforeWalk
		this.beforeWalk = null
		if (!b) return
		this.target.copy(b.target)
		this.yaw = b.yaw
		this.pitch = b.pitch
		this.distance = b.distance
		this.followGround = b.followGround
		this.smoothTargetY = b.target.y
	}

	/** Puts the character on the map under the camera (or takes it off, back to the camera it started from). */
	private setCharacter(on: boolean) {
		if (on === this.character || (on && !this.avatar)) return
		this.jumped = true
		if (on) {
			this.leaveView()
			this.walk = false
			// An orbit's target is on the ground; a flying camera's own spot is dropped from.
			this.followGround = false
			this.character = true
			this.heading = this.yaw
			this.pitch = 0.3
			this.boomNow = this.boomWant = Math.max(this.boomWant, 4)
			this.jumpPressed = false
			return
		}
		this.character = false
		this.avatar?.leave()
		this.restoreView()
	}

	/** Stands the character on the first floor under the target, however far down: a street or a roof under a camera flying over a city. */
	private placeCharacter(avatar: DrivenCharacter) {
		const t = this.target
		avatar.place(t.x, walkFloor(t, t.y + WALK_STEP, true, this, this.moveScratch.floor), t.z)
	}

	/** Drives the character and sets the camera behind it. */
	private driveCharacter(dt: number, avatar: DrivenCharacter, fwd: number, right: number, turn: number, fast: number) {
		if (this.jumped) {
			this.placeCharacter(avatar)
			this.heading = this.yaw
			this.jumped = false
		}
		const steering = this.drag === 'orbit'
		// The keys that move sideways turn it, unless the right button already does; the turn keys strafe.
		const turning = steering ? 0 : right
		if (turning) {
			const by = -turning * TURN_RATE * dt
			this.heading += by
			// The camera comes along, unless it is looking around.
			if (this.drag !== 'pan') this.yaw += by
		}
		const i = this.input
		i.forward = fwd
		i.right = Math.max(-1, Math.min(1, (steering ? right : 0) + turn))
		i.jump = this.jumpPressed
		i.up = held(this.keys, CAMERA_KEYS.camUp)
		i.down = held(this.keys, CAMERA_KEYS.camDown)
		i.yaw = this.heading
		i.dive = steering || this.boomWant < BOOM_EYES ? this.pitch : 0
		i.fast = fast
		this.jumpPressed = false
		avatar.update(dt, i, turning)
		// After a look around the camera swings back behind a character that moves on.
		if (!this.drag && avatar.body.speed > 0.3 && (fwd || right || turn)) {
			const off = Math.atan2(Math.sin(this.heading - this.yaw), Math.cos(this.heading - this.yaw))
			this.yaw += off * Math.min(1, dt * 3)
		}

		const b = avatar.body
		this.target.set(b.x, b.y + avatar.eyeHeight, b.z)
		this.settled.copy(this.target)
		const eyes = this.boomWant < BOOM_EYES
		if (!eyes) {
			this.boomEnd.copy(this.target).add(this.viewOffset(this.boomWant))
			const room = this.boomWant * avatar.boom(this.target, this.boomEnd)
			// In at once before a wall comes between, out again gently.
			this.boomNow = room < this.boomNow ? room : this.boomNow + (room - this.boomNow) * Math.min(1, dt * 8)
		} else this.boomNow = 0
		avatar.setVisible(this.boomNow > 0.8)
		const pos = this.camera.position
		pos.copy(this.target).add(this.viewOffset(this.boomNow))
		const cp = Math.cos(this.pitch)
		this.camera.lookAt(pos.x - Math.sin(this.yaw) * cp, pos.y - Math.sin(this.pitch), pos.z - Math.cos(this.yaw) * cp)
	}

	private clampTarget() {
		this.target.x = THREE.MathUtils.clamp(this.target.x, this.boundsX0 - this.bounds * 0.1, this.boundsX0 + this.bounds * 1.1)
		this.target.z = THREE.MathUtils.clamp(this.target.z, this.boundsZ0 - this.bounds * 0.1, this.boundsZ0 + this.bounds * 1.1)
	}

	update(dt: number) {
		const k = this.keys
		// Shift is fast and Ctrl+Shift very fast (Ctrl alone is left to the editor's shortcuts).
		const shift = k.has('ShiftLeft') || k.has('ShiftRight')
		const ctrl = k.has('ControlLeft') || k.has('ControlRight')
		const fast = shift && ctrl ? 12 : shift ? 4 : 1
		let fwd = 0,
			right = 0
		const arrows = !this.arrowsBlocked()
		// The movement keys are the Hotkey Manager's (#396); the arrows stay fixed.
		const c = CAMERA_KEYS
		if (held(k, c.camForward) || (arrows && k.has('ArrowUp'))) fwd += 1
		if (held(k, c.camBack) || (arrows && k.has('ArrowDown'))) fwd -= 1
		if (held(k, c.camRight) || (arrows && k.has('ArrowRight'))) right += 1
		if (held(k, c.camLeft) || (arrows && k.has('ArrowLeft'))) right -= 1
		if (this.character && this.avatar) {
			// The top-down view pans over the map meanwhile; the character waits where it is.
			if (!this.topDown) {
				if (this.paused) {
					this.paused = false
					const b = this.avatar.body
					this.target.set(b.x, b.y + this.avatar.eyeHeight, b.z)
					this.jumped = false
				}
				const turn = (held(k, c.camTurnRight) ? 1 : 0) - (held(k, c.camTurnLeft) ? 1 : 0)
				this.driveCharacter(dt, this.avatar, fwd, right, turn, fast)
				return
			}
			if (this.jumped && !this.paused) this.placeCharacter(this.avatar)
			this.paused = true
			this.jumpPressed = false
		}
		if (held(k, c.camTurnLeft)) this.yaw += dt * 1.6 * this.sensitivity
		if (held(k, c.camTurnRight)) this.yaw -= dt * 1.6 * this.sensitivity

		const speed = this.moveSpeed(fast) * dt
		const fx = -Math.sin(this.yaw)
		const fz = -Math.cos(this.yaw)
		if (fwd || right) {
			if (this.followGround || this.topDown || this.walk) {
				this.target.x += (fx * fwd - fz * right) * speed
				this.target.z += (fz * fwd + fx * right) * speed
			} else {
				// Flying: forward is the way the camera looks, so pitching down and holding W descends.
				const cp = Math.cos(this.pitch)
				this.target.x += (fx * cp * fwd - fz * right) * speed
				this.target.z += (fz * cp * fwd + fx * right) * speed
				this.target.y -= Math.sin(this.pitch) * fwd * speed
			}
			this.clampTarget()
		}
		if (!this.walk && !this.followGround) {
			if (held(k, c.camUp)) this.target.y += speed
			if (held(k, c.camDown)) this.target.y -= speed
		}
		// The walker's walls then its floor, the flying camera's floor clamp then its walls (#434).
		moveStep(this.target, this.settled, this.jumped, this, this.moveScratch)
		this.settled.copy(this.target)
		this.jumped = false

		const pos = this.camera.position
		if (this.followGround) {
			// Glide the target height along the terrain, and orbit it from above.
			const gy = this.ground(this.target.x, this.target.z)
			this.smoothTargetY += (gy - this.smoothTargetY) * Math.min(1, dt * 8)
			this.target.y = this.smoothTargetY
			pos.copy(this.target).add(this.viewOffset(this.distance))
			const floor = this.ground(pos.x, pos.z) + 1.5
			if (pos.y < floor) pos.y = floor
			this.camera.lookAt(this.target)
		} else {
			// First person: the camera is the target, looking along yaw and pitch.
			this.smoothTargetY = this.target.y
			pos.copy(this.target)
			this.camera.lookAt(this.target.x + fx * Math.cos(this.pitch), this.target.y - Math.sin(this.pitch), this.target.z + fz * Math.cos(this.pitch))
		}
	}

	/** Units per second for the keys: in orbit, slow close in and faster zoomed out; flying, a steady pace the wheel scales. */
	private moveSpeed(fast: number) {
		if (this.walk) return WALK_SPEED * fast * this.speed
		if (this.followGround) return (6 + Math.min(this.distance, 300) * 0.4) * fast * this.speed
		return 72 * this.flyBoost * fast * this.speed
	}

	dispose() {
		this.endLook()
		this.abort.abort()
	}
}
