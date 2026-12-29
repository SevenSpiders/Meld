// Random edits with every tool and most of the Terrain and Edit menus on a small flat-shaded map, then random walks through the undo history: each step must give back exactly what the map held there, and nothing may change the map without a step. PROBE_SEED picks the edits, PROBE_STEPS how many, PROBE_DO their kinds.
// touches: frontend/src/lib/engine/Engine.ts, frontend/src/lib/tools/brush.ts, frontend/src/lib/tools/colorStroke.ts, frontend/src/lib/tools/chunkDataStroke.ts, frontend/src/lib/terrain/chunkPaint.ts
// tier: manual
// timeout: 900
const e = P.e
const { editor, prefs, ui } = await P.state()
const { selectObjects } = await P.app('/src/lib/state/selection.ts')
const { toMapData } = await P.app('/src/lib/io/mapData.ts')
let seed = P.env('SEED', 1)
const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296
const int = (n) => Math.floor(rnd() * n)
const pick = (a) => a[int(a.length)]
prefs.worldAround = false
prefs.shadows = 'off'
prefs.cameraFollowGround = false

e.newDocument(P.env('SIZE', 64), 'hills', 7, 'Fuzz')
e.controller.setView(0, 3000, 0, 0, -1.4, 10)
editor.waterEnabled = false
for (let i = 0; i < 12; i++) e.objects.add({ type: pick(['helper:cube:1', 'helper:sphere:2', 'helper:disc:2']), x: rnd() * e.terrain.worldSize, z: rnd() * e.terrain.worldSize, yOff: 0, rotY: rnd() * 6, scale: 1, tiltX: 0, tiltZ: 0 })
await P.frames(3)

/** A hash of each part of the map file. */
const snap = () => {
	const out = {}
	// Neutral colours all over are none: an undone first stroke leaves them, so that a publish clears an earlier one's.
	const plainColors = e.terrain.colors?.every((v, i) => i % 4 === 3 || v === 0x7f)
	const data = toMapData(e.snapshot())
	// By id, their fields in one order and without those that are off, to a tenth of a millimetre.
	const plain = (o) =>
		Object.fromEntries(
			Object.entries(o)
				.filter(([, v]) => v)
				.map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v])
				.sort(([a], [b]) => (a < b ? -1 : 1)),
		)
	data.objects = [...data.objects].sort((a, b) => a.id - b.id).map(plain)
	Object.defineProperty(out, 'list', { value: data.objects, enumerable: false })
	for (const [k, v] of Object.entries(data)) {
		if (v === undefined || (k === 'colors' && plainColors)) continue
		const s = typeof v === 'string' ? v : JSON.stringify(v)
		let h = 5381
		for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) | 0
		out[k] = h
	}
	return out
}
/** The models of two snapshots that differ, the first of them in full. */
const modelsOff = (a, b) => {
	const by = (l) => new Map(l.map((o) => [o.id, JSON.stringify(o)]))
	const [x, y] = [by(a), by(b)]
	const off = [...new Set([...x.keys(), ...y.keys()])].filter((id) => x.get(id) !== y.get(id))
	return `${off.length} models, first ${x.get(off[0])} now ${y.get(off[0])}`
}
const differ = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).map((k) => (k === 'objects' ? `objects (${modelsOff(a.list, b.list)})` : k))

const V3 = e.controller.target.constructor
const ws = e.terrain.worldSize
const cells = e.terrain.size
const spot = () => ({ x: rnd() * ws, z: rnd() * ws })
const event = (o = {}) => ({ altKey: false, ctrlKey: false, shiftKey: false, metaKey: false, button: 0, ...o })
const stroke = async (tool, o) => {
	editor.tool = tool
	editor.brush.radius = 3 + rnd() * 30
	editor.brush.strength = 0.2 + rnd() * 0.8
	editor.brush.falloff = rnd()
	editor.brush.shape = pick(['circle', 'square'])
	editor.symmetry.mode = pick(['off', 'off', 'off', 'x', 'radial'])
	await P.frames(1)
	const t = e.debug.tools[tool]
	const [a, b] = [spot(), spot()]
	const at = (k) => {
		const [x, z] = [a.x + (b.x - a.x) * k, a.z + (b.z - a.z) * k]
		return new V3(x, e.terrain.heightAt(x, z), z)
	}
	const n = 1 + int(6)
	t.onDown(e.debug.ctx, at(0), event(o))
	for (let i = 1; i <= n; i++) {
		t.tick?.(e.debug.ctx, 0.05, at(i / n))
		await P.frames(1)
	}
	t.onUp(e.debug.ctx, at(1), event(o))
	await P.frames(1)
}
const area = () => {
	const [x, z] = [int(cells - 9), int(cells - 9)]
	editor.selection = { x0: x, z0: z, x1: x + 8 + int(Math.min(24, cells - x - 8)), z1: z + 8 + int(Math.min(24, cells - z - 8)) }
}
const models = (n = 1 + int(3)) => {
	const all = e.objects.list()
	selectObjects(e.objects, all.length ? Array.from({ length: Math.min(n, all.length) }, () => pick(all).id) : [])
}
const never = () => false
const ops = {
	sculpt: () => (
		(editor.sculptMode = pick(['raise', 'lower', 'smooth', 'blur', 'flatten', 'noise', 'mountain', 'crevice', 'terrace', 'erode', 'hole'])),
		(editor.sculptPaint = pick(['off', 'off', 'texture', 'slope'])),
		(editor.holeFill = rnd() < 0.3),
		stroke('sculpt')
	),
	paint: () => (
		(editor.paintMode = pick(['texture', 'texture', 'swap', 'mask'])),
		(editor.paintLayer = int(8)),
		(editor.paintSpray = rnd() < 0.3),
		(editor.swap.from = pick(editor.palette)),
		(editor.maskErase = rnd() < 0.3),
		stroke('paint')
	),
	water: () => ((editor.waterMode = pick(['paint', 'dig', 'shore'])), (editor.water.liquid = pick([1, 2, 3, 4])), stroke('water', { ctrlKey: rnd() < 0.3 })),
	clear: () => ((editor.clearMode = pick(['models', 'textures', 'faint', 'heights', 'liquids', 'holes'])), stroke('clear')),
	road: () => ((editor.paintLayer = int(8)), stroke('road')),
	mapdata: () => ((editor.mapDataMode = pick(['area', 'impassable', 'noTufts', 'shadow'])), (editor.mapDataArea = int(50)), (editor.mapDataClear = rnd() < 0.3), stroke('mapdata')),
	vertex: () => ((editor.vertexColor = pick(['#405060', '#ffffff', '#102030'])), (editor.vertexErase = rnd() < 0.3), stroke('vertex')),
	holes: () => (area(), e.setHoleInSelection(rnd() < 0.7)),
	smoothArea: () => (area(), e.smoothArea({ ...editor.smoothArea, mode: pick(['smooth', 'raise', 'lower', 'flatten', 'roughen']) }, () => {}, never)),
	erodeArea: () => (area(), e.erodeArea({ ...editor.erode, passes: 2 }, () => {}, never)),
	fit: () => (area(), e.fitGroundToSelection(rnd() < 0.5, { margin: 0.1, falloff: 4, mode: 'both', holes: rnd() < 0.3, floorTolerance: 1 })),
	mask: () => pick([() => e.fillMask(int(8)), () => e.invertMask(), () => e.clearMask(), () => (area(), e.maskFromSelection())])(),
	textures: () =>
		pick([
			() => e.swapTexture(int(8), int(8)),
			() => e.fillTextures(int(8)),
			() => e.clearChunks([int(16), int(16)]),
			() => e.deleteTextureInChunks([int(16), int(16)], int(8)),
			() => e.replaceTextureInChunks([int(16), int(16)], int(8), pick(editor.palette)),
			() => e.removeEmptyLayers(),
			() => e.regenerateAutoPaint(),
		])(),
	paste: async () => {
		selectObjects(e.objects, [])
		area()
		e.copySelection()
		e.startPaste()
		if (rnd() < 0.5) e.rotateClip()
		if (rnd() < 0.3) e.mirrorClip(pick(['x', 'z']))
		editor.paste.heightMode = pick(['set', 'max', 'min', 'add', 'subtract'])
		editor.paste.blend = int(4)
		const p = spot()
		e.debug.tools.select.onMove?.(e.debug.ctx, new V3(p.x, e.terrain.heightAt(p.x, p.z), p.z), event())
		await P.frames(1)
		e.commitPaste()
		ui.pasting = false
	},
	move: () => (models(), e.nudgeSelected(rnd() * 8 - 4, rnd() * 8 - 4, rnd() * 2, rnd())),
	copy: () => (models(), e.duplicateSelected()),
	remove: () => (models(1), e.deleteSelected()),
	group: () => (models(3), pick([() => e.groupSelected(), () => e.ungroupSelected()])()),
	snap: () => (models(), e.snapSelectedToGround()),
	upright: () => (models(), e.resetRotation()),
	hide: () => pick([() => (models(), e.toggleHideSelected()), () => e.unhideAll()])(),
	shadows: () => (rnd() < 0.5 ? e.clearShadows() : e.bakeShadows(rnd() < 0.5)),
	vertexAction: () => (area(), e.vertexAction(pick(['flatten', 'clear']))),
	settings: () => e.setWorldSettings('Fuzz water', { waterLevel: int(20), waterEnabled: rnd() < 0.7 }),
	tidy: () => pick([() => e.removeDuplicateModels(), () => e.cropWater(), () => e.cleanUpTile(pick(['height', 'textures', 'setBase', 'textureDuplicates', 'models', 'duplicateModels', 'shadows']))])(),
}
const kinds = P.env('DO', Object.keys(ops).join(',')).split(',')
const steps = P.env('STEPS', 80)
const h = e.history
const base = h.position
const held = [snap()]
const done = []
const bad = []
const errors = []
let state = held[0]
for (let i = 0; i < steps && bad.length < 6; i++) {
	const what = pick(kinds)
	const was = h.position
	const mode = () => ({ sculpt: editor.sculptMode, paint: editor.paintMode, water: editor.waterMode, clear: editor.clearMode, mapdata: editor.mapDataMode })[what] ?? ''
	try {
		await ops[what]()
	} catch (err) {
		errors.push(`${i} ${what} ${mode()}: ${err.stack?.split('\n').slice(0, 3).join(' | ')}`)
	}
	await P.frames(1)
	selectObjects(e.objects, [])
	editor.selection = null
	const now = snap()
	const d = differ(state, now)
	if (h.position === was && d.length) bad.push(`${i} ${what} ${mode()} changed ${d} without a step`)
	if (h.position > was + 1) bad.push(`${i} ${what} ${mode()} made ${h.position - was} steps`)
	state = now
	held.length = h.position - base + 1
	held[h.position - base] = now
	done[h.position - base] = `${i} ${what} ${mode()} (${h.peek()?.label})`
	// Now and then back and on again through the history.
	if (rnd() < 0.25 || i === steps - 1) {
		const go = async (to) => {
			while (h.position !== to && bad.length < 6) {
				const from = h.position
				if (to < from) h.undo()
				else h.redo()
				if (h.position === from) {
					bad.push(`the history stands still at ${from}`)
					break
				}
				const k = h.position - base
				const off = differ(held[k], snap())
				if (off.length) {
					bad.push(`${to < from ? 'undoing' : 'redoing'} ${done[to < from ? k + 1 : k]} left ${off} otherwise`)
					held[k] = snap()
				}
			}
			await P.frames(1)
		}
		const top = h.position
		await go(i === steps - 1 ? base : base + int(top - base + 1))
		await go(i !== steps - 1 && rnd() < 0.3 ? base + int(top - base + 1) : top)
		state = snap()
	}
}
return { ok: bad.length === 0 && errors.length === 0, steps: h.position - base, bad, errors: errors.slice(0, 6) }
