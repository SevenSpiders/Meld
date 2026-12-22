// Leaving single items out of a publish, and Copy SQL (#960). Opens Azeroth 31_50 (1x1), raises one vertex
// and stands in two moved spawns for the region's spawn edits, opens the Publish window and unticks the
// first spawn and the tile: the document keeps both keys (leftOut) and the places say so. A spawn's Copy
// puts its own UPDATE on the clipboard, Copy ticked SQL the other spawn's only, Copy all SQL both. Writing
// the spawns (ApplySpawnEdits a stand-in that records the edits, markSpawnsSaved another) sends only the
// ticked spawn, marks only it saved and counts the one left out; writing the client (SaveRegion a
// stand-in) passes the unticked tile in `skip`, says it was left out and forgets the compiled
// fingerprint. Nothing is written to the patch or the database.
// touches: frontend/src/components/PublishDialog.svelte, frontend/src/components/PublishChanges.svelte, frontend/src/lib/io/leaveOut.ts, frontend/src/lib/io/changes.ts, frontend/src/lib/io/compile.ts, frontend/src/lib/world/SpawnLayer.ts, internal/vmangos/region.go
const { ui, editor } = await P.state()
const regionIo = await P.app('/src/lib/io/region.ts')
const compileIo = await P.app('/src/lib/io/compile.ts')
regionIo.openWowRegion(P.e, 'Azeroth', 31, 50, 1)
await P.until(() => (editor.regionMap === 'Azeroth' && P.e.activeRegion()?.x === 31) || null, 120000, 'the Azeroth 31_50 tab')

const raised = Float32Array.from(P.e.terrain.heights)
raised[Math.floor(raised.length / 2)] += 5
P.e.setHeights(raised, 'Probe raise')

const base = { kind: 'npc', entry: 3, y: 50, z: 200, orientation: 1, respawnSecs: 300, respawnMaxSecs: 300, equipment: -1, sheathState: 1, leader: 0, pool: 0 }
const a = { ...base, guid: 990001, name: 'Probe guard A', x: 100 }
const b = { ...base, guid: 990002, name: 'Probe guard B', x: 140 }
const moved = [
	{ spawn: { ...a, x: 120 }, original: a, created: false, deleted: false },
	{ spawn: { ...b, x: 160 }, original: b, created: false, deleted: false },
]

const App = window.go.main.App
const real = { SaveRegion: App.SaveRegion, ApplySpawnEdits: App.ApplySpawnEdits }
const realEdits = P.e.spawnEdits
const realSaved = P.e.markSpawnsSaved
const realToSave = P.e.spawnsToSave
const doc = P.e.activeDocument()
let sent = null
let savedKeys = null
let skip = null
P.e.spawnEdits = () => moved
P.e.spawnsToSave = () => null
P.e.markSpawnsSaved = (keys) => (savedKeys = keys ? [...keys] : 'all')
App.ApplySpawnEdits = async (_m, _x, _y, _s, edits) => {
	sent = edits.map((e) => e.spawn.guid)
	return { added: 0, changed: edits.length, deleted: 0, skipped: [], sql: '' }
}
App.SaveRegion = async (edit) => {
	skip = edit.skip ?? []
	return { patch: '', tiles: 1, changed: 0, outside: 0, changedTiles: [], mapId: 0, tilesCurrent: true, building: false, files: 0, skipped: skip }
}

const box = () => P.dialog('Publish')
const text = () => box()?.textContent ?? ''
const button = (label) => [...(box()?.querySelectorAll('button') ?? [])].find((btn) => btn.textContent.trim() === label)
const tick = (label) => box()?.querySelector(`input[aria-label="${label}"]`)
const clip = () => window.runtime.ClipboardGetText().catch((e) => `(${e})`)

let window_ = {}
let copied = {}
let save = {}
let compile = {}
try {
	ui.dialog = 'publish'
	for (const id of ['client', 'database']) {
		const more = await P.until(() => box()?.querySelector(`#publish-${id}`)?.closest('.place')?.querySelector('button.more:not(.gone)') ?? null, 60000, `the list of ${id}`)
		more.click()
	}
	await P.until(() => (tick('Write guid 990001') && tick('Write 31_50')) || null, 60000, 'the Publish window with its ticks')
	const ticks = { spawnA: !!tick('Write guid 990001'), spawnB: !!tick('Write guid 990002'), tile: !!tick('Write 31_50') }
	tick('Write guid 990001').click()
	tick('Write 31_50').click()
	await P.frames(2)
	window_ = {
		...ticks,
		leftOut: [...doc.leftOut].sort().join(','),
		told: text().includes('Every change is unticked') && text().includes('Spawns: 1 changed'),
		unticked: tick('Write guid 990001')?.checked === false && tick('Write guid 990002')?.checked === true,
	}

	const row = [...box().querySelectorAll('li.row')].find((li) => li.textContent.includes('guid 990001'))
	;[...row.querySelectorAll('button')].find((btn) => btn.textContent.trim() === 'Copy').click()
	await P.until(() => (ui.status.includes('Copied the SQL') ? true : null), 10000, 'the row copied')
	const one = await clip()
	button('Copy ticked SQL').click()
	await P.until(() => (ui.status.includes('the ticked rows') ? true : null), 20000, 'the ticked SQL copied')
	const ticked = await clip()
	button('Copy all SQL').click()
	await P.until(() => (ui.status.includes('every row') ? true : null), 20000, 'all the SQL copied')
	const all = await clip()
	copied = {
		one: one.includes('`guid` = 990001') && !one.includes('990002'),
		ticked: ticked.includes('`guid` = 990002') && !ticked.includes('990001'),
		all: all.includes('`guid` = 990001') && all.includes('`guid` = 990002'),
	}
	ui.dialog = null
	await P.frames(1)

	const spawns = await compileIo.writeSpawns(P.e)
	save = { sent: (sent ?? []).join(','), marked: Array.isArray(savedKeys) ? savedKeys.join(',') : String(savedKeys), status: spawns.note.includes('1 spawn edit was left out') }

	const wrote = await compileIo.writeClient(P.e, P.e.activeRegion())
	compile = { skip: (skip ?? []).join(','), status: wrote.note.includes('1 changed tile was left out'), forgot: doc.compiled.key === null }
} finally {
	Object.assign(App, real)
	P.e.spawnEdits = realEdits
	P.e.markSpawnsSaved = realSaved
	P.e.spawnsToSave = realToSave
	doc.leftOut.clear()
	ui.dialog = null
}

const ok =
	Object.values(window_).every((v) => v === true || v === 'spawn:npc/990001,tile:31_50') &&
	window_.leftOut === 'spawn:npc/990001,tile:31_50' &&
	Object.values(copied).every((v) => v === true) &&
	save.sent === '990002' &&
	save.marked === 'npc/990002' &&
	save.status &&
	compile.skip === '31_50' &&
	compile.status &&
	compile.forgot
return { ok, window: window_, copied, save, compile }
