// Camera › Character View: F6 puts a character on the map under the camera and F6 again gives the camera
// back; W runs it at the game's 7 yards a second, A turns it, Q strafes, Space jumps, a hill is climbed and a
// pool swum in; the wheel zooms into its eyes; the top-down view leaves it standing; Focus moves it; and
// Launch's spot is where it stands. A flat map, so it needs no client (a plain figure stands in for one).
// touches: frontend/src/lib/avatar/*.ts, frontend/src/lib/engine/CameraController.ts, frontend/src/lib/ui/cameraView.ts
const e = P.e
const { prefs, ui, editor } = await P.state()
const c = e.controller
e.newDocument(256, 'flat', 0, 'Probe')
await P.frames(3)
const r = {}
const press = (key) => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
const hold = (type, code) => window.dispatchEvent(new KeyboardEvent(type, { code, key: code, bubbles: true, cancelable: true }))
const near = (a, b, d) => Math.abs(a - b) <= d
const terrain = e.terrain
const mid = terrain.worldSize / 2
prefs.cameraFollowGround = true
await P.frames(3)
c.focus(mid, mid, 60)
await P.frames(3)
const before = { x: c.target.x, z: c.target.z, yaw: c.yaw, pitch: c.pitch, distance: c.distance, follow: c.followGround }

press('F6')
await P.frames(3)
const a = e.avatar
r.f6PutsItDown = c.character && ui.characterView && a.active && a.stats().mode === 'ground' && near(a.body.x, mid, 0.1) && near(a.body.z, mid, 0.1)
for (let i = 0; i < 60 && !a.stats().clips.includes(5); i++) await new Promise((d) => setTimeout(d, 250))
r.hasAModel = a.stats().clips.length > 0
const mesh = e.scene.getObjectByName('avatar')
r.isDrawn = !!mesh?.visible && mesh.count === 1

// The movement, stepped by hand at 60 frames a second, whatever the page's own rate.
const update = c.update.bind(c)
c.update = () => {}
try {
	const step = (seconds, codes = [], each) => {
		for (const k of codes) hold('keydown', k)
		for (let i = 0; i < Math.round(seconds * 60); i++) {
			update(1 / 60)
			each?.()
		}
		for (const k of codes) hold('keyup', k)
	}
	const at = () => ({ x: a.body.x, y: a.body.y, z: a.body.z })
	const gone = (p) => Math.hypot(a.body.x - p.x, a.body.z - p.z)
	let p = at()
	step(1, ['KeyW'])
	r.runsAtSeven = near(gone(p), 7, 0.05) && a.stats().clip === 5
	r.cameraFollows = near(c.target.x, a.body.x, 1e-6) && near(c.target.z, a.body.z, 1e-6)
	p = at()
	const yaw = c.yaw
	step(0.5, ['KeyA'])
	r.aTurnsHalfRight = near(c.yaw - yaw, Math.PI / 2, 0.01) && gone(p) < 0.01
	step(1, ['KeyQ'])
	r.qStrafes = near(gone(p), 7, 0.05) && near(c.yaw - yaw, Math.PI / 2, 0.01)
	let top = 0
	const ground = a.body.y
	step(1, ['Space'], () => (top = Math.max(top, a.body.y - ground)))
	r.jumps = near(top, 1.64, 0.05) && a.stats().mode === 'ground'

	// Its own scroll: in to its eyes, where it isn't drawn, and out again.
	const wheel = (dy) => e.renderer.domElement.dispatchEvent(new WheelEvent('wheel', { deltaY: dy, bubbles: true, cancelable: true }))
	for (let i = 0; i < 30; i++) wheel(-200)
	step(0.2)
	r.wheelIntoItsEyes = !e.scene.getObjectByName('avatar').visible && e.camera.position.distanceTo(c.target) < 0.01
	for (let i = 0; i < 8; i++) wheel(200)
	step(2)
	r.wheelOut = e.scene.getObjectByName('avatar').visible && e.camera.position.distanceTo(c.target) > 3

	// A hill it climbs, and a cliff it doesn't.
	const v = terrain.verts
	const lift = (f) => {
		for (let z = 0; z < v; z++) for (let x = 0; x < v; x++) terrain.heights[z * v + x] = f(x * terrain.cellSize)
	}
	lift((x) => Math.max(0, x - mid) * 0.7)
	c.focus(mid - 5, mid)
	c.yaw = -Math.PI / 2
	step(3, ['KeyW'])
	r.climbsAHill = a.body.y > 5 && near(a.body.y, terrain.heightAt(a.body.x, a.body.z), 0.01)
	lift((x) => Math.max(0, x - mid) * 3)
	c.focus(mid - 5, mid)
	c.yaw = -Math.PI / 2
	step(3, ['KeyW'])
	r.stopsAtACliff = a.body.y < 3 && a.body.x < mid + 4
	r.focusMovesIt = near(a.body.z, mid, 4)

	// The sea over sunk ground.
	lift(() => -20)
	editor.waterEnabled = true
	editor.waterLevel = 0
	c.focus(mid, mid)
	step(6, ['Space'])
	r.floats = a.stats().mode === 'swim' && near(a.body.y, -0.75 * a.body.height, 0.1)
	editor.waterEnabled = false
	lift(() => 0)
	c.focus(mid + 10, mid)
	step(0.2)
} finally {
	c.update = update
}

const stood = { x: a.body.x, z: a.body.z }
press('u')
await P.frames(3)
r.topDownKeepsIt = ui.topDown && c.character && a.active
press('u')
await P.frames(3)
r.backOnIt = near(a.body.x, stood.x, 0.01) && near(c.target.x, stood.x, 0.01)

press('F6')
await P.frames(3)
r.f6GivesTheCameraBack = !c.character && !a.active && !e.scene.getObjectByName('avatar').visible && c.followGround === before.follow && near(c.target.x, before.x, 0.01) && near(c.yaw, before.yaw, 1e-6) && c.distance === before.distance
return { ok: Object.values(r).every((x) => x === true), r }
