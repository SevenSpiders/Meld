// File › Save while the author goes on working: the file gets the map as it was when the save began, so an
// edit made while it is still being written stays an unsaved change, and a tab opened meanwhile takes neither
// the file's name nor the saved mark. SaveMap is a stand-in that waits, so nothing is written. Checks: a plain
// save leaves the map clean and named; an edit during the write leaves it unsaved; with another tab made
// active during the write, the first is saved and the second untouched; a failed write leaves it unsaved.
// touches: frontend/src/lib/io/mapio.ts, frontend/src/lib/engine/Engine.ts
// tier: smoke
const { editor } = await P.state()
const { saveMap } = await P.app('/src/lib/io/mapio.ts')
const App = window.go.main.App
const real = App.SaveMap
let end = () => {}
let fails = false
App.SaveMap = () => new Promise((done, fail) => (end = () => (fails ? fail(new Error('probe: disk full')) : done())))
const raise = () => {
	const h = Float32Array.from(P.e.terrain.heights)
	h[Math.floor(h.length / 2)] += 1
	P.e.setHeights(h, 'Probe raise')
}
const out = {}
const docs = []
const save = async (meanwhile) => {
	end = null
	const saving = saveMap(P.e)
	await P.until(() => end, 20000, 'the write to begin')
	await meanwhile?.()
	end()
	return saving
}
try {
	docs.push(P.e.newDocument(64, 'flat', 0, 'Probe A') ?? P.e.activeDocument())
	await P.frames(2)
	const a = P.e.activeDocument()
	editor.filePath = 'C:\\probe\\a.wmap'
	raise()
	out.plain = (await save()) === true && !editor.dirty && editor.filePath.endsWith('a.wmap')
	raise()
	out.editing = (await save(raise)) === true && editor.dirty
	let b = null
	out.switched =
		(await save(async () => {
			P.e.newDocument(64, 'flat', 0, 'Probe B')
			await P.frames(2)
			b = P.e.activeDocument()
			raise()
		})) === true &&
		b !== a &&
		editor.dirty &&
		editor.filePath === '' &&
		!P.e.isDirty(a.id)
	P.e.switchDocument(a.id)
	raise()
	fails = true
	out.failed = (await save()) === false && editor.dirty
} finally {
	App.SaveMap = real
	for (const d of [...P.e.documents]) if (/^Probe [AB]/.test(d === P.e.activeDocument() ? editor.mapName : d.meta.mapName)) P.e.closeDocument(d.id)
}
out.ok = out.plain && out.editing && out.switched && out.failed
return out
