// The Publish window's run over an open region (io/publishRun.svelte.ts), with the Go bindings that write
// (SaveRegion, ApplySpawnEdits, the three server rebuilds) replaced by stand-ins that record their order, so
// nothing reaches a patch, a database or a server. Opens Azeroth 31_50 (1x1). Checks: every place ticked runs
// the client, then the spawns, then the rebuild of map 0's tile, and waits for servermaps:done, whose lines
// show as the step's progress; a failed spawn write skips the rebuild and says why; Stop ends the publish
// after the step running; the rebuild alone is refused while the client lacks edits; the client alone writes
// no spawns; without spawn edits nothing goes to the database; each core starts its own extractors (CMaNGOS
// for the whole map, its tools take no tile); and the real folder setters refuse a folder that is no server.
// touches: frontend/src/lib/io/publishRun.svelte.ts, frontend/src/lib/io/publishPlan.ts, frontend/src/lib/io/compile.ts, frontend/src/lib/world/spawnEdits.ts, frontend/src/lib/engine/SpawnActions.ts, app_publish.go, app_azerothcore.go, app_cmangos.go, internal/vmangos/spawnedit.go
// tier: smoke
const { editor, prefs } = await P.state()
const regionIo = await P.app('/src/lib/io/region.ts')
const { publishRun, runPublish, stopPublish } = await P.app('/src/lib/io/publishRun.svelte.ts')
regionIo.openWowRegion(P.e, 'Azeroth', 31, 50, 1)
await P.until(() => (editor.regionMap === 'Azeroth' && P.e.activeRegion()?.x === 31) || null, 120000, 'the Azeroth 31_50 tab')

const App = window.go.main.App
const real = {}
const names = ['BeginPublish', 'EndPublish', 'SaveRegion', 'ApplySpawnEdits', 'UpdateRegionServer', 'UpdateAzerothCoreServer', 'UpdateCMaNGOSServer']
for (const n of names) real[n] = App[n]
const realEdits = P.e.spawnEdits
const realToSave = P.e.spawnsToSave
const realSaved = P.e.markSpawnsSaved
const realCheck = prefs.checkBeforeCompile
const d = P.e.activeDocument()
const realState = { compiled: d.compiled, pending: d.pending }

let calls = []
let failSpawns = false
let stopAt = ''
let edits = [{ spawn: { kind: 'npc', guid: 1 }, original: null, created: true, deleted: false }]
const called = (name, args = '') => {
	calls.push(name + args)
	if (stopAt === name) stopPublish()
}
App.BeginPublish = async () => 'probe'
App.EndPublish = async () => ({ id: 'probe', time: Date.now(), title: '', state: 'done', client: 1, server: 1, rows: 1, bytes: 0, error: '' })
App.SaveRegion = async () => {
	called('client')
	return { patch: 'patch-3.MPQ', tiles: 1, changed: 1, changedTiles: ['31_50'], mapId: 0, tilesCurrent: true, building: false }
}
App.ApplySpawnEdits = async () => {
	called('spawns')
	if (failSpawns) throw new Error('probe: database down')
	return { added: 1, changed: 2, deleted: 0, skipped: [], sql: '' }
}
let bar = ''
const rebuild = (name) => async (mapId, tiles) => {
	called(name, `:${mapId}${tiles ? `:${tiles.join(',')}` : ''}`)
	setTimeout(() => {
		window.runtime.EventsEmit('servermaps:log', 'Building movement maps: tile 31_50 (1 of 4)…')
		const s = publishRun.steps.find((x) => x.id === 'server')
		bar = `${s.done}/${s.of}`
		window.runtime.EventsEmit('servermaps:done', '')
	}, 30)
}
App.UpdateRegionServer = rebuild('vmangos')
App.UpdateAzerothCoreServer = rebuild('azerothcore')
App.UpdateCMaNGOSServer = rebuild('cmangos')
P.e.spawnEdits = () => edits
P.e.spawnsToSave = () => null
P.e.markSpawnsSaved = () => {}
prefs.checkBeforeCompile = false
// The client lacks `files` of the region's files, as RegionPending last answered.
const lacking = (files) => {
	d.compiled = { key: null, changes: -1 }
	d.pending = { key: P.e.regionKey(), changes: d.history.changes, files }
}
const run = async (places, core = 'vmangos') => {
	calls = []
	lacking(0)
	const ok = await runPublish(P.e, { file: false, client: false, database: false, server: false, ...places }, core)
	return { ok, calls: calls.join(' '), steps: publishRun.steps.map((s) => s.state).join(','), error: publishRun.error, detail: publishRun.steps.map((s) => s.detail).join(' | ') }
}
const all = { client: true, database: true, server: true }

const out = {}
try {
	out.all = await run(all)
	out.bar = bar
	failSpawns = true
	out.spawnFail = await run(all)
	failSpawns = false
	stopAt = 'client'
	out.stopped = await run(all)
	stopAt = ''
	out.client = await run({ client: true })
	out.azerothcore = await run({ server: true }, 'azerothcore')
	out.cmangos = await run({ server: true }, 'cmangos-classic')
	calls = []
	lacking(2)
	await runPublish(P.e, { file: false, client: false, database: false, server: true }, 'azerothcore')
	out.lacks = { calls: calls.join(' '), error: publishRun.error }
	edits = []
	out.noEdits = await run(all)
	const refusal = (call) =>
		call.then(
			() => 'accepted',
			(e) => String(e),
		)
	out.refused = [await refusal(App.SetAzerothcorePath('C:\\no-such-meld-probe-folder')), await refusal(App.SetCmangosPath('C:\\no-such-meld-probe-folder'))]
} finally {
	for (const n of names) App[n] = real[n]
	P.e.spawnEdits = realEdits
	P.e.spawnsToSave = realToSave
	P.e.markSpawnsSaved = realSaved
	prefs.checkBeforeCompile = realCheck
	d.compiled = realState.compiled
	d.pending = realState.pending
}

out.ok =
	out.all.ok &&
	out.all.calls === 'client spawns vmangos:0:31_50' &&
	out.all.steps === 'done,done,done' &&
	out.all.detail.includes('1 added, 2 changed') &&
	out.bar === '1/4' &&
	!out.spawnFail.ok &&
	out.spawnFail.calls === 'client spawns' &&
	out.spawnFail.steps === 'done,failed,skipped' &&
	out.spawnFail.error.includes('probe: database down') &&
	!out.stopped.ok &&
	out.stopped.calls === 'client' &&
	out.stopped.steps === 'done,skipped,skipped' &&
	out.client.calls === 'client' &&
	out.azerothcore.calls === 'azerothcore:0:31_50' &&
	out.cmangos.calls === 'cmangos:0' &&
	out.lacks.calls === '' &&
	out.lacks.error.includes('tick the game client too') &&
	out.noEdits.calls === 'client vmangos:0:31_50' &&
	out.refused[0].includes('worldserver.conf') &&
	out.refused[1].includes('mangosd.conf')
return out
