// Random edits of client regions there and back, in a throwaway client: an unedited block has nothing to publish, undoing every edit gives the block back with nothing to publish, redoing them the edits, and the block published and opened again holds what was edited. PROBE_JOBS lists the blocks (map,x,y,size;…), PROBE_SEED the edits, PROBE_DO their kinds, PROBE_ROUNDS how often each block is edited, published and opened again, and PROBE_FILE=1 publishes it from its saved map file.
// touches: internal/vmangos/region.go, internal/vmangos/tile.go, internal/vmangos/export.go, internal/adt/rewrite.go, internal/adt/mh2owrite.go, frontend/src/lib/io/compile.ts, frontend/src/lib/io/vmangosExport.ts, frontend/src/lib/io/region.ts
// tier: manual
// timeout: 900
const e = P.e
const { editor, prefs, wow } = await P.state()
await P.until(() => wow.loaded || null, 60000, 'the client')
await P.sandboxClient()
const { openWowRegion } = await P.app('/src/lib/io/region.ts')
const { regionEdit, regionPending, writeClient } = await P.app('/src/lib/io/compile.ts')
const { toMapData, fromMapData } = await P.app('/src/lib/io/mapData.ts')
const App = window.go.main.App
const { selectObjects } = await P.app('/src/lib/state/selection.ts')
let seed = P.env('SEED', 1)
// Nothing here is looked at: the camera is high up with its back to the ground, so a frame draws little.
prefs.worldAround = false
prefs.shadows = 'off'
prefs.cameraFollowGround = false
const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296

/** All a region save writes, as plain values to compare. */
const snap = () => {
	const t = e.terrain
	const L = e.debug.doc.liquids
	const liquids = []
	for (let c = 0; c < L.side * L.side; c++) {
		for (const l of L.layers(c)) {
			// The surface counts only at the corners of the wet cells.
			const h = [...l.heights].map((v, i) => {
				const [x, z] = [i % 9, Math.floor(i / 9)]
				const wet = [0, 1].some((a) => [0, 1].some((b) => x - a >= 0 && x - a < 8 && z - b >= 0 && z - b < 8 && l.cells[(z - b) * 8 + x - a]))
				return wet ? Math.round(v * 10) : ''
			})
			if (l.cells.some(Boolean)) liquids.push(`chunk ${c}: ${l.id} ${[...l.cells].map((v) => (v ? 1 : 0)).join('')} ${h.join(',')}`)
		}
	}
	return {
		heights: t.heights.slice(),
		weights: t.weights.slice(),
		textures: [...t.chunkSlots].map((s) => (editor.palette[s] ?? '').toLowerCase()),
		holes: t.holes.slice(),
		noEffect: t.noEffect.slice(),
		areaIds: t.areaIds.slice(),
		flags: t.chunkFlags.slice(),
		shadow: t.shadow?.slice() ?? null,
		colors: t.colors?.slice() ?? null,
		liquids,
		objects: e.regionObjects().map((o) => ({ ...o, type: o.type.toLowerCase() })),
	}
}
const turn = (a) => Math.abs(Math.atan2(Math.sin(a), Math.cos(a)))
const alike = (a, b) => a.type === b.type && Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 0.03 && turn(a.rotY - b.rotY) < 0.003 && turn(a.tiltX - b.tiltX) < 0.003 && turn(a.tiltZ - b.tiltZ) < 0.003 && Math.abs(a.scale - b.scale) < 0.002
/** What of `a` `b` has no match for. */
const without = (a, b, same) => {
	const left = [...b]
	return a.filter((v) => {
		const i = left.findIndex((w) => same(v, w))
		if (i >= 0) left.splice(i, 1)
		return i < 0
	})
}
/** Where two states differ, {} for nowhere; a texel's share of a texture may be `paint` (of 255) off. */
const compare = (a, b, paint = 6) => {
	const out = {}
	const count = (n, of) => {
		let c = 0
		for (let i = 0; i < n; i++) if (of(i)) c++
		return c
	}
	const heights = count(a.heights.length, (i) => Math.abs(a.heights[i] - b.heights[i]) > 0.002)
	if (heights) out.heights = heights
	for (const k of ['holes', 'noEffect', 'areaIds', 'flags']) {
		const n = count(a[k].length, (i) => a[k][i] !== b[k][i])
		if (n) out[k] = n
	}
	for (const [k, none] of [
		['shadow', 0],
		['colors', 0x7f],
	]) {
		const n = count((a[k] ?? b[k])?.length ?? 0, (i) => !(k === 'colors' && i % 4 === 3) && (a[k]?.[i] ?? none) !== (b[k]?.[i] ?? none))
		if (n) out[k] = n
	}
	// The paint, by each texel's share of a texture, whatever slot holds it.
	const side = e.terrain.paintChunksPerSide
	const res = Math.sqrt(a.weights.length / 4)
	const chunks = {}
	for (let v = 0; v < res; v++) {
		for (let u = 0; u < res; u++) {
			const c = Math.floor((v * side) / res) * side + Math.floor((u * side) / res)
			const share = {}
			for (let k = 0; k < 4; k++) {
				const [p, q, i] = [a.textures[c * 4 + k], b.textures[c * 4 + k], (v * res + u) * 4 + k]
				if (p) share[p] = (share[p] ?? 0) + a.weights[i]
				if (q) share[q] = (share[q] ?? 0) - b.weights[i]
			}
			const off = Math.max(0, ...Object.values(share).map(Math.abs))
			if (off > paint) chunks[c] = Math.max(chunks[c] ?? 0, off)
		}
	}
	if (Object.keys(chunks).length) out.paint = chunks
	for (const [k, same] of [
		['objects', alike],
		['liquids', (x, y) => x === y],
	]) {
		const [lost, more] = [without(a[k], b[k], same), without(b[k], a[k], same)]
		if (lost.length || more.length) out[k] = { lost: lost.length, more: more.length, first: [lost[0], more[0]] }
	}
	return out
}
const pending = async () => ((await regionPending(regionEdit(e, e.activeRegion()))).list ?? []).map((f) => `${f.name.split('\\').pop()}: ${f.reason}`)
const empty = (v) => Object.keys(v).length === 0

const results = []
for (const job of P.env('JOBS', 'Azeroth,31,49,1').split(';')) {
	const [map, ...at] = job.split(',')
	const [x, y, size] = at.map(Number)
	const r = { job }
	results.push(r)
	const open = async () => {
		await openWowRegion(e, map, x, y, size)
		e.controller.setView(0, 4000, 0, 0, -1.4, 10)
		await e.clientLayers()
		await P.frames(3)
	}
	const good = () => [r.opened, r.undone, r.undonePending, r.redone, r.file ?? {}, r.writtenPending, r.reopened, r.reopenedPending].every(empty)
	await open()
	r.opened = await pending()
	const rounds = P.env('ROUNDS', 1)
	for (let round = 0; round < rounds; round++) {
		if (round) r.earlier = [...(r.earlier ?? []), good() ? 'ok' : JSON.stringify(r)]
		const start = snap()
		const steps = e.history.position
		const ws = e.terrain.worldSize
		const V3 = e.controller.target.constructor
		const event = { altKey: false, ctrlKey: false, shiftKey: false, button: 0 }
		r.without = []
		for (const what of P.env('DO', 'sculpt,paint,water,vertex,area,impassable,noTufts,shadow,hole,move,turn,delete,copy').split(',')) {
			const p = { x: 10 + rnd() * (ws - 20), z: 10 + rnd() * (ws - 20) }
			const q = { x: Math.min(ws - 1, Math.max(1, p.x + (rnd() - 0.5) * 60)), z: Math.min(ws - 1, Math.max(1, p.z + (rnd() - 0.5) * 60)) }
			const was = e.history.position
			editor.brush.radius = 18
			editor.brush.strength = 1
			editor.brush.falloff = 0.5
			const tool = ['sculpt', 'paint', 'water', 'vertex'].includes(what) ? what : ['area', 'impassable', 'noTufts', 'shadow'].includes(what) ? 'mapdata' : 'select'
			editor.tool = tool
			const textures = editor.palette.flatMap((p, i) => (p.startsWith('#') ? [] : [i]))
			editor.paintLayer = textures.length ? textures[Math.floor(rnd() * textures.length)] : 0
			editor.waterMode = 'paint'
			editor.vertexColor = '#405060'
			editor.mapDataArea = 12
			if (tool === 'mapdata') editor.mapDataMode = what
			await P.frames(1)
			if (tool !== 'select') {
				const t = e.debug.tools[tool]
				const hit = (s) => new V3(s.x, e.terrain.heightAt(s.x, s.z), s.z)
				t.onDown(e.debug.ctx, hit(p), event)
				for (let i = 0; i < 8; i++) {
					t.tick?.(e.debug.ctx, 0.05, hit({ x: p.x + ((q.x - p.x) * i) / 7, z: p.z + ((q.z - p.z) * i) / 7 }))
					await P.frames(1)
				}
				t.onUp(e.debug.ctx, hit(q), event)
			} else if (what === 'hole') {
				const [cx, cz] = [p.x, p.z].map((v) => Math.floor(v / e.terrain.cellSize) & ~1)
				editor.selection = { x0: cx, z0: cz, x1: cx + 4, z1: cz + 4 }
				e.setHoleInSelection(true)
				editor.selection = null
			} else {
				const roots = e.objects.list().filter((o) => !o.parent)
				if (roots.length) {
					const o = roots[Math.floor(rnd() * roots.length)]
					selectObjects(e.objects, [o.id])
					if (what === 'delete') e.deleteSelected()
					if (what === 'copy') e.duplicateSelected()
					if (what === 'move') e.nudgeSelected(3, 2, 0, 0)
					if (what === 'turn') e.nudgeSelected(0, 0, 0, 0.7)
					selectObjects(e.objects, [])
				}
			}
			await P.frames(1)
			if (e.history.position === was) r.without.push(what)
		}
		const edited = snap()
		const n = e.history.position - steps
		for (let i = 0; i < n; i++) e.history.undo()
		await P.frames(2)
		r.undone = compare(start, snap())
		r.undonePending = await pending()
		for (let i = 0; i < n; i++) e.history.redo()
		await P.frames(2)
		r.redone = compare(edited, snap())
		if (P.env('FILE', 0)) {
			const file = fromMapData(await App.LoadMap(await App.SaveSceneMap(toMapData(e.snapshot()))))
			e.closeDocument(e.activeDocumentId())
			e.openDocument(file, '')
			await e.clientLayers()
			await P.frames(3)
			r.file = compare(edited, snap())
		}
		r.note = (await writeClient(e, e.activeRegion())).note
		r.writtenPending = await pending()
		// A building placed or moved bares the grass under it, in the tile and so in the region opened from it.
		edited.noEffect = e.exportInput().noEffect?.slice() ?? edited.noEffect
		e.closeDocument(e.activeDocumentId())
		await open()
		// Azeroth's alpha maps keep a share in sixteenths.
		r.reopened = compare(edited, snap(), 20)
		r.reopenedPending = await pending()
	}
	e.closeDocument(e.activeDocumentId())
	r.ok = good() && (r.earlier ?? []).every((v) => v === 'ok')
}
return { ok: results.every((r) => r.ok), results: results.map((r) => (r.ok ? `${r.job}: ok` : JSON.stringify(r))) }
