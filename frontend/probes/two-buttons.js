// Left and right pressed together on a model: each drag ends when its own button is let go, whichever goes first, and a model dragged that way stays where it was dropped with one undo step. Pointer events send no pointerup until the last button is up; the release before it is a pointermove.
// touches: frontend/src/lib/engine/mouseButtons.ts, frontend/src/lib/engine/Engine.ts, frontend/src/lib/engine/CameraController.ts, frontend/src/lib/tools/SelectTool.ts
const e = P.e
const { editor, ui } = await P.state()
const { selectObjects } = await P.app('/src/lib/state/selection.ts')
e.newDocument(256, 'flat', 0, 'Probe')
editor.tool = 'select'
await P.frames(1)
const V3 = e.controller.target.constructor
const h0 = e.terrain.heightAt(128, 128)
await P.lookAt({ x: 128, y: h0, z: 128 }, { pitch: 1.3, back: 120 })
const share = (x, y, z) => {
	const v = new V3(x, y, z).project(e.camera)
	return [(v.x + 1) / 2, (1 - v.y) / 2]
}
const L = e.objects
const cube = L.add({ type: 'helper:cube:8', x: 128, z: 128, yOff: 0, rotY: 0, scale: 1 })
await P.frames(2)
const at = share(128, h0 + 4, 128)
const x = () => L.objects.get(cube.id).x
/** The pointer `dx` (a share of the viewport) from the model, with `button` changed (-1 none) and `buttons` held. */
const move = async (dx, button, buttons) => {
	P.pointer('pointermove', at[0] + dx, at[1], { button, buttons })
	await P.frames(1)
}
const start = async (button, buttons) => {
	selectObjects(L, [])
	await move(0, -1, 0)
	P.pointer('pointerdown', ...at, { button, buttons })
	await P.frames(1)
}
const out = {}

/** Drags the model with the left button, the right pressed on the way, and lets go of `first` before the other. */
const drag = async (first) => {
	const steps = e.history.position
	const x0 = x()
	await start(0, 1)
	await move(0.03, -1, 1)
	await move(0.03, 2, 3)
	await move(0.06, -1, 3)
	const mid = x() - x0
	const last = first === 'left' ? 2 : 0
	await move(0.06, first === 'left' ? 0 : 2, first === 'left' ? 2 : 1)
	const atRelease = x()
	await move(0.12, -1, first === 'left' ? 2 : 1)
	const heldOn = x() - atRelease
	P.pointer('pointerup', at[0] + 0.12, at[1], { button: last, buttons: 0 })
	await P.frames(1)
	const dropped = x()
	await move(0.2, -1, 0)
	const after = x() - dropped
	const pushed = e.history.position - steps
	const menu = !!ui.contextMenu
	ui.contextMenu = null
	e.history.undo()
	await P.frames(1)
	const undone = Math.abs(x() - x0) < 1e-6
	// The left let go first ends the drag there; the right let go first leaves the left dragging.
	const ok = mid > 1 && (first === 'left' ? heldOn === 0 : heldOn > 1) && after === 0 && pushed === 1 && undone && !menu
	return { ok, mid: +mid.toFixed(2), heldOn: +heldOn.toFixed(2), after, pushed, undone, menu }
}
out.leftFirst = await drag('left')
out.rightFirst = await drag('right')

// Both pressed and let go without a move: the model is picked and stays, and there is nothing to undo.
{
	const steps = e.history.position
	const x0 = x()
	await start(0, 1)
	await move(0, 2, 3)
	await move(0, 0, 2)
	P.pointer('pointerup', ...at, { button: 2, buttons: 0 })
	await P.frames(1)
	await move(0.1, -1, 0)
	out.click = { picked: editor.selected?.id === cube.id, moved: x() - x0, pushed: e.history.position - steps }
	out.click.ok = out.click.picked && out.click.moved === 0 && out.click.pushed === 0
	ui.contextMenu = null
}

// The right pressed first turns the camera until it is let go, though the left is still down.
{
	const yaw = () => e.controller.yaw
	const y0 = yaw()
	// The probes' Chrome has no window to lock the pointer in; the view turns by the pointer's own moves then.
	e.renderer.domElement.requestPointerLock = () => {}
	await start(2, 2)
	await move(0.05, -1, 2)
	const turned = yaw() - y0
	await move(0.05, 0, 3)
	await move(0.05, 2, 1)
	const y1 = yaw()
	await move(0.1, -1, 1)
	P.pointer('pointerup', at[0] + 0.1, at[1], { button: 0, buttons: 0 })
	await move(0.2, -1, 0)
	out.camera = { turned: +turned.toFixed(3), after: yaw() - y1, dragging: e.controller.isDragging, menu: !!ui.contextMenu }
	delete e.renderer.domElement.requestPointerLock
	out.camera.ok = turned !== 0 && out.camera.after === 0 && !out.camera.dragging && !out.camera.menu
}
return { ok: out.leftFirst.ok && out.rightFirst.ok && out.click.ok && out.camera.ok, ...out }
