// The Vertex Colors tool with the real pointer: a drag shades the ground as the picked colour does (drawn darker, the ground beside it as it was), Ctrl+drag takes it off again, Alt+click picks the colour, undo and redo put it back exactly, and View › Light and Fog › Vertex Colors hides the colours while another tool is out. Copied and pasted, an area takes its colours along, and a map saved and opened again has them.
// touches: frontend/src/lib/tools/VertexColorTool.ts, frontend/src/lib/tools/colorStroke.ts, frontend/src/lib/terrain/vertexColors.ts, frontend/src/lib/terrain/TerrainMaterial.ts, frontend/src/lib/terrain/Terrain.ts, frontend/src/components/options/VertexOptions.svelte, frontend/src/lib/world/clipColors.ts, frontend/src/lib/io/mapData.ts
// tier: smoke
const e = P.e
const { editor, prefs, ui } = await P.state()
e.newDocument(256, 'flat', 0, 'Probe')
await P.frames(2)
const t = e.terrain
const ws = t.worldSize
ui.topDown = true
const c = e.controller
c.target.set(ws / 2, 0, ws / 2)
c.distance = ws * 0.95
c.yaw = 0
prefs.vertexColors = true
editor.tool = 'vertex'
editor.brush.radius = ws * 0.12
editor.brush.strength = 1
editor.brush.falloff = 0
editor.vertexColor = '#203040'
editor.vertexErase = false
await P.frames(4)
await P.until(() => t.colorState === 'ready', 5000, 'the colours to be ready')

/** The place of shares (x, z) of the map in the view, as shares of it. */
const spot = (x, z) => {
	const v = c.target
		.clone()
		.set(x * ws, 0, z * ws)
		.project(e.camera)
	return [(v.x + 1) / 2, (1 - v.y) / 2]
}
/** The drawn colour of the ground at shares (x, z), away from the brush ring. */
const drawn = async (...at) => {
	P.pointer('pointermove', ...spot(0.95, 0.95))
	await P.frames(2)
	const s = await P.shot()
	return at.map(([x, z]) => {
		const [u, v] = spot(x, z)
		const i = (Math.floor((1 - v) * s.h) * s.w + Math.floor(u * s.w)) * 4
		return [...s.px.subarray(i, i + 3)]
	})
}
/** The kept colour of the vertex at shares (x, z). */
const kept = (x, z) => {
	if (!t.colors) return null
	const i = (2 * Math.round(z * t.size) * (t.size + 1) + Math.round(x * t.size)) * 4
	return [...t.colors.subarray(i, i + 3)]
}
const near = (a, b, by) => a.every((v, i) => Math.abs(v - b[i]) <= by)

const A = [0.4, 0.5]
const B = [0.8, 0.2]
const [groundA, groundB] = await drawn(A, B)
const none = t.colors === null
await P.drag(spot(0.35, 0.5), spot(0.45, 0.5), 30)
const painted = kept(...A)
const [darkA, sameB] = await drawn(A, B)
// The client multiplies in gamma space, with 0x7F as one.
const wantA = groundA.map((v, i) => (v * [0x20, 0x30, 0x40][i]) / 127)

// Alt+click takes the colour under the cursor.
editor.vertexColor = '#ffffff'
await P.click(...spot(...A), { altKey: true }, 2)
const picked = editor.vertexColor

// Hidden while another tool is out, always shown with the tool.
prefs.vertexColors = false
editor.tool = 'select'
const [hiddenA] = await drawn(A)
editor.tool = 'vertex'
const [shownA] = await drawn(A)
prefs.vertexColors = true

const strokeOne = t.colors.slice()
await P.drag(spot(0.35, 0.5), spot(0.45, 0.5), 40, { ctrlKey: true })
const erased = kept(...A)
const [plainA] = await drawn(A)
e.history.undo()
await P.frames(1)
const eraseUndone = t.colors.every((v, i) => v === strokeOne[i])
e.history.undo()
await P.frames(1)
// None, as neutral colours: a publish then takes an earlier one's off the tiles beside the region.
const undoneToNone = !t.colors || t.colors.every((v, i) => i % 4 === 3 || v === 127)
e.history.redo()
await P.frames(1)
const redone = !!t.colors && t.colors.every((v, i) => v === strokeOne[i])
const [redoneA] = await drawn(A)

// An area pasted elsewhere brings its colours; its undo takes them off.
const { toMapData, fromMapData } = await P.app('/src/lib/io/mapData.ts')
const { sendInParts } = await P.app('/src/lib/io/inParts.ts')
const n = t.size
editor.selection = { x0: Math.round(n * 0.375), z0: Math.round(n * 0.4375), x1: Math.round(n * 0.4375), z1: Math.round(n * 0.5625) }
e.copySelection()
e.pasteArea(e.clip, Math.round(n * 0.75), Math.round(n * 0.75), null, { ...editor.paste, blend: 0 })
await P.frames(2)
const pasted = kept(0.78, 0.8)
e.history.undo()
await P.frames(1)
const pasteUndone = kept(0.78, 0.8)
editor.selection = null

// Through Go's map file and back.
const App = window.go.main.App
const file = await sendInParts('map', toMapData(e.snapshot()), App.SaveSceneMap, App.SaveSceneMapParts)
e.openDocument(fromMapData(await App.LoadMap(file)), '')
await P.frames(2)
const again = e.terrain
const reopened = again !== t && !!again.colors && again.colors.length === strokeOne.length && again.colors.every((v, i) => v === strokeOne[i])

const checks = {
	pasted: near(pasted, painted, 0) && near(pasteUndone, [127, 127, 127], 0),
	reopened,
	startsWithNone: none,
	painted: near(painted, [0x20, 0x30, 0x40], 2),
	drawnDarker: near(darkA, wantA, 6),
	besideUntouched: near(sameB, groundB, 1) && near(kept(...B), [127, 127, 127], 0),
	picked:
		/^#[0-9a-f]{6}$/.test(picked) &&
		near(
			[1, 3, 5].map((i) => parseInt(picked.slice(i, i + 2), 16)),
			painted,
			0,
		),
	hidden: near(hiddenA, groundA, 2),
	shownWithTool: near(shownA, darkA, 2),
	erased: near(erased, [127, 127, 127], 1) && near(plainA, groundA, 3),
	eraseUndone,
	undoneToNone,
	redone: redone && near(redoneA, darkA, 2),
	noGlError: !P.glError(),
}
return { ok: Object.values(checks).every(Boolean), checks, colours: { groundA, darkA, wantA, painted, picked, hiddenA, shownA, erased, plainA } }
