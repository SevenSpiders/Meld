// Publishing a map made for the client (#1037, #1094) from the Publish window's run: the client, the database
// and the server go in one step, by the core's own publish. Makes a 1-tile flat dungeon (map 1996) and
// replaces the bindings that write with stand-ins, so nothing is written. Checks: each core gets the map's
// spec (its folder, ID, tile and dungeon info) through its own binding; publish:done ends it, with the `.go`
// line to the map's start; CMaNGOS names the instance_template SQL file to import, for a dungeon only; and an
// error from Go fails the publish with its words.
// touches: frontend/src/lib/io/publish.ts, frontend/src/lib/io/publishRun.svelte.ts, app_publish.go, app_cmangos.go, app_azerothcore.go, internal/vmangos/cmangospublish.go, internal/vmangos/acpublish.go
const { prefs } = await P.state()
const { publishRun, runPublish } = await P.app('/src/lib/io/publishRun.svelte.ts')
const info = { type: 1, name: 'Probe Halls', areaId: 0, loadingScreen: 0, maxPlayers: 5, resetDelay: 3, ghostMap: -1, ghostX: 0, ghostY: 0 }
const doc = P.e.newVmangosDocument(1, 'flat', 0, { dir: 'ProbeMade', mapId: 1996, info })
await P.frames(3)

const App = window.go.main.App
const names = ['BeginPublish', 'EndPublish', 'PublishVmangosMap', 'PublishCMaNGOSMap', 'PublishAzerothCoreMap']
const real = Object.fromEntries(names.map((n) => [n, App[n]]))
const realCheck = prefs.checkBeforeCompile
let sent = []
let fails = ''
const stand = (core) => async (spec) => {
	sent.push({ core, dir: spec.Dir, id: spec.MapID, tiles: spec.Tiles.length, type: spec.Info?.type, players: spec.Info?.maxPlayers })
	setTimeout(() => {
		window.runtime.EventsEmit('publish:log', 'Extracting the ground…')
		window.runtime.EventsEmit('publish:done', fails)
	}, 30)
	return core === 'cmangos' && spec.Info?.type ? 'C:\\probe-cmangos\\meld-sql\\ProbeMade_instance_template.sql' : ''
}
App.BeginPublish = async () => 'probe'
App.EndPublish = async () => ({ id: 'probe', time: Date.now(), title: '', state: 'done', client: 1, server: 1, rows: 1, bytes: 0, error: '' })
App.PublishVmangosMap = stand('vmangos')
App.PublishCMaNGOSMap = stand('cmangos')
App.PublishAzerothCoreMap = stand('azerothcore')
prefs.checkBeforeCompile = false
const run = async (core) => {
	sent = []
	const ok = await runPublish(P.e, { file: false, client: true, database: true, server: true }, core)
	return { ok, sent: JSON.stringify(sent), steps: publishRun.steps.map((s) => `${s.id}:${s.state}`).join(','), go: publishRun.go, next: publishRun.next.join(' '), error: publishRun.error, log: publishRun.log.length }
}
const out = {}
try {
	out.azerothcore = await run('azerothcore')
	out.vmangos = await run('vmangos')
	out.cmangos = await run('cmangos-classic')
	P.e.setMapInfo({ ...info, type: 0 })
	await P.frames(1)
	out.world = await run('cmangos-classic')
	fails = 'probe: no extractor'
	out.failed = await run('azerothcore')
} finally {
	Object.assign(App, real)
	prefs.checkBeforeCompile = realCheck
	P.e.closeDocument(doc.id)
}
const spec = (core) => JSON.stringify([{ core, dir: 'ProbeMade', id: 1996, tiles: 1, type: 1, players: 5 }])
out.ok =
	['azerothcore', 'vmangos', 'cmangos'].every((c) => out[c].ok && out[c].sent === spec(c) && out[c].steps === 'made:done' && /^\.go .* 1996$/.test(out[c].go)) &&
	out.cmangos.next.includes('ProbeMade_instance_template.sql') &&
	!out.azerothcore.next.includes('.sql') &&
	out.world.ok &&
	!out.world.next.includes('.sql') &&
	!out.failed.ok &&
	out.failed.steps === 'made:failed' &&
	out.failed.error === 'probe: no extractor'
return out
