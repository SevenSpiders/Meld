// File › Publish…: what a publish would write where, before it writes it (#959). Opens Azeroth 31_50 (1x1),
// raises one vertex, stands in a moved spawn for the region's spawn edits, and opens the window from the File
// menu: its four places name where they are, the game client lists the region's tile (changed in the region)
// and the world database the spawn as a change of its position, whose SQL button shows its UPDATE. Go there
// closes the window. The tabs show In the Game and History. Then a client map made with New World lists its
// files (its tiles, WDT, WDL and Map.dbc row) and its database row, its places ticked together and fixed.
// Nothing is written: RegionPending, SpawnEditSQL and PublishPending only build.
// touches: frontend/src/components/PublishDialog.svelte, frontend/src/components/PublishChanges.svelte, frontend/src/lib/io/changes.ts, frontend/src/lib/io/changeList.ts, frontend/src/lib/io/publishPlan.ts, frontend/src/lib/io/publish.ts, frontend/src/components/AppDialogs.svelte, app_publish.go, app_region.go, internal/vmangos/changes.go, internal/vmangos/sql.go
const { ui, editor } = await P.state()
const regionIo = await P.app('/src/lib/io/region.ts')
regionIo.openWowRegion(P.e, 'Azeroth', 31, 50, 1)
await P.until(() => (editor.regionMap === 'Azeroth' && P.e.activeRegion()?.x === 31) || null, 120000, 'the Azeroth 31_50 tab')

const raised = Float32Array.from(P.e.terrain.heights)
raised[Math.floor(raised.length / 2)] += 5
P.e.setHeights(raised, 'Probe raise')

const realEdits = P.e.spawnEdits
const spawn = { kind: 'npc', guid: 990001, entry: 3, name: 'Probe guard', x: 100, y: 50, z: 200, orientation: 1, respawnSecs: 300, respawnMaxSecs: 300, equipment: -1, sheathState: 1 }
P.e.spawnEdits = () => [{ spawn: { ...spawn, x: 120 }, original: spawn, created: false, deleted: false }]

const box = () => P.dialog('Publish')
const text = () => box()?.textContent ?? ''
const menuItem = async (menu, label) => {
	const title = [...document.querySelectorAll('.menubar .menu > .title')].find((b) => b.textContent.trim() === menu)
	title.click()
	await P.frames(1)
	const item = [...document.querySelectorAll('.menubar .dropdown .item')].find((i) => i.querySelector('.label')?.textContent.trim() === label)
	item?.click()
	await P.frames(1)
	return !!item
}
const button = (label) => [...(box()?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === label)
const place = (id) => box()?.querySelector(`#publish-${id}`)?.closest('.place')
const openList = async (id) => {
	const more = await P.until(() => place(id)?.querySelector('button.more:not(.gone)') ?? null, 60000, `the list of ${id}`)
	if (more.getAttribute('aria-expanded') !== 'true') more.click()
	await P.frames(2)
}

let region = {}
let made = {}
try {
	const inMenu = await menuItem('File', 'Publish…')
	await openList('client')
	await openList('database')
	const t = text()
	button('SQL')?.click()
	await P.frames(2)
	const sql = box()?.querySelector('pre')?.textContent ?? ''
	region = {
		inMenu,
		title: t.includes('Azeroth 31_50'),
		where: /patch-\d\.MPQ/i.test(place('client').textContent) && ['file', 'client', 'database', 'server'].every((id) => !!place(id)),
		tile: t.includes('31_50: changed in the region'),
		spawn: t.includes('Change Probe guard (guid 990001): position'),
		sql: /UPDATE `creature` SET/.test(sql) && sql.includes('`guid` = 990001'),
	}
	button('In the Game')?.click()
	await P.until(() => /Game client|Nothing of Meld's/.test(text()) || null, 60000, 'the In the Game page')
	button('History')?.click()
	region.history = !!(await P.until(() => /Nothing published yet|kept for undo/.test(text()) || null, 60000, 'the History page'))
	button('Publish')?.click()
	await P.frames(2)
	await openList('database')
	button('Go there')?.click()
	await P.frames(2)
	region.closedByGo = ui.dialog === null
} finally {
	P.e.spawnEdits = realEdits
	ui.dialog = null
}

// A map made for the client: its files and its row.
const doc = P.e.newVmangosDocument(1, 'flat', 0, { dir: 'ProbeChanges', mapId: 1998 })
await P.frames(3)
try {
	ui.dialog = 'publish'
	await openList('client')
	const t = text()
	made = {
		title: t.includes('ProbeChanges'),
		tiles: t.includes('Tiles') && t.includes('(1 of 1)'),
		wdt: t.includes('ProbeChanges.wdt'),
		dbc: t.includes('Map.dbc: adds the row of map 1998 (ProbeChanges)'),
		fixed: ['client', 'database', 'server'].every((id) => box().querySelector(`#publish-${id}`).disabled),
	}
} finally {
	ui.dialog = null
	P.e.closeDocument(doc.id)
}

const all = [region, made].flatMap((o) => Object.values(o))
return { ok: all.length === 13 && all.every((v) => v === true), region, made }
