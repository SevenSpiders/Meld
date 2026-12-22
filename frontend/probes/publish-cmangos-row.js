// The Publish window of a new world while Preferences › Publish and export › Spawn SQL for is CMaNGOS
// classic (#1085): a dungeon made for the client lists, among the World database's rows, its CMaNGOS
// instance_template row (the SQL a publish leaves in meld-sql) beside its map_template row, with the
// dungeon's player limit and reset delay; Copy all SQL leaves that row out, since it is for another
// database. With the core back on VMaNGOS the row is gone. Nothing is written: PublishPending only
// builds, and the pref is put back.
// touches: frontend/src/components/PublishDialog.svelte, frontend/src/components/PublishChanges.svelte, frontend/src/lib/io/changes.ts, app_region.go, internal/vmangos/cmangospublish.go, internal/vmangos/changes.go
const { ui, prefs } = await P.state()
const out = {}
const realCore = prefs.exportCore
const doc = P.e.newVmangosDocument(1, 'flat', 0, { dir: 'ProbeCmRow', mapId: 1996, info: { type: 1, name: 'Probe Halls', areaId: 0, loadingScreen: 0, maxPlayers: 5, resetDelay: 3, ghostMap: -1, ghostX: 0, ghostY: 0 } })
await P.frames(3)
const box = () => P.dialog('Publish')
const openRows = async () => {
	ui.dialog = 'publish'
	const more = await P.until(() => box()?.querySelector('#publish-database')?.closest('.place')?.querySelector('button.more:not(.gone)') ?? null, 60000, "the database's rows")
	more.click()
	await P.until(() => box()?.textContent.includes('map_template') || null, 60000, 'the map_template row')
}
const clip = navigator.clipboard
let copied = ''
try {
	Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => void (copied = t), readText: async () => copied } })
	prefs.exportCore = 'cmangos-classic'
	await openRows()
	const rows = [...box().querySelectorAll('li.row')]
	const cm = rows.find((r) => r.textContent.includes('instance_template map 1996'))
	out.placed = !!cm && rows.some((r) => r.textContent.includes('map_template entry 1996'))
	out.file = !!cm?.textContent.includes('ProbeCmRow_instance_template.sql')
	;[...(cm?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === 'SQL')?.click()
	await P.frames(2)
	const sql = box().querySelector('pre')?.textContent ?? ''
	out.sql = sql.includes('INSERT INTO `instance_template`') && sql.includes('VALUES (1996, 0, 0, 0, 5, 3, 0, 0, 0,')
	;[...box().querySelectorAll('button')].find((b) => b.textContent.trim() === 'Copy all SQL')?.click()
	await P.until(() => copied || null, 10000, 'Copy all SQL')
	out.copyAll = copied.includes('map_template') && !copied.includes('instance_template')
	ui.dialog = null
	await P.frames(1)

	prefs.exportCore = 'vmangos'
	await openRows()
	out.vmangosOnly = !box().textContent.includes('instance_template')
} finally {
	ui.dialog = null
	prefs.exportCore = realCore
	if (clip) Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clip })
	P.e.closeDocument(doc.id)
}
out.ok = out.placed && out.file && out.sql && out.copyAll && out.vmangosOnly
return out
