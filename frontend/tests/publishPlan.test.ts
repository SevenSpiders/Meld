// Run with: bun test tests/publishPlan.test.ts
// What the Publish window ticks, what stops it, and how it says things (lib/io/publishPlan.ts), and the
// client patch's sections on its In the Game page (lib/io/gameList.ts).
import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { countsText, movementMapsLeft, planChecks, planPlaces, progressOf, rebuildTiles, shortPath, sizeText, whenText, type PlanInput } from '../src/lib/io/publishPlan.ts'
import { groupGame } from '../src/lib/io/gameList.ts'
import type { main, vmangos } from '../src/lib/wails/models'

const places = (over: Partial<main.PublishPlaces> = {}): main.PublishPlaces => ({
	patch: '/games/wow/Data/patch-4.MPQ',
	patchExists: true,
	clientError: '',
	core: 'azerothcore',
	server: 'AzerothCore',
	serverData: '/srv/data',
	serverError: '',
	serverBehind: false,
	backup: '/srv/data/meld-backup',
	backedUp: true,
	database: 'acore_world at 127.0.0.1:3306',
	databaseError: '',
	history: '/cfg/publishes',
	...over,
})
const file = (name: string, group: string, tile = ''): vmangos.FileChange => ({ name, group, tile, reason: '', new: false, waiting: false })
const tile = file('World\\Maps\\Northrend\\Northrend_30_21.adt', 'tile', '30_21')
const horizon = file('World\\Maps\\Northrend\\Northrend.wdl', 'wdl')
const input = (over: Partial<PlanInput> = {}): PlanInput => ({ places: places(), files: [], spawns: 0, made: false, filePath: '', dirty: false, wantServer: true, ...over })
const ticks = (p: ReturnType<typeof planPlaces>) =>
	Object.entries(p)
		.filter(([, v]) => v.tick)
		.map(([k]) => k)
		.join(' ')
const running = (over: Partial<main.PublishRunning> = {}): main.PublishRunning => ({ game: false, gameHolds: false, world: false, busy: false, ...over })
const none = { file: false, client: false, database: false, server: false }

test('a place is ticked when something waits for it', () => {
	assert.equal(ticks(planPlaces(input())), '')
	assert.equal(ticks(planPlaces(input({ files: [tile] }))), 'client server')
	assert.equal(ticks(planPlaces(input({ files: [horizon] }))), 'client', 'the horizon is no ground of the server')
	assert.equal(ticks(planPlaces(input({ spawns: 2 }))), 'database')
	assert.equal(ticks(planPlaces(input({ places: places({ serverBehind: true }) }))), 'server')
	assert.equal(ticks(planPlaces(input({ files: [tile], wantServer: false }))), 'client')
	// An unsaved map file only when there is a file: a region needs none.
	assert.equal(ticks(planPlaces(input({ dirty: true }))), '')
	assert.equal(ticks(planPlaces(input({ dirty: true, filePath: '/m/x.wmap' }))), 'file')
})

test('a place that cannot take it is off, with why, and never ticked', () => {
	const p = planPlaces(input({ files: [tile], spawns: 1, places: places({ serverError: 'no folder', databaseError: 'down' }) }))
	assert.equal(ticks(p), 'client')
	assert.equal(p.server.off, 'no folder')
	assert.equal(p.database.off, 'down')
})

test('a made map goes to every place or none', () => {
	assert.equal(ticks(planPlaces(input({ made: true }))), 'client database server')
	assert.equal(ticks(planPlaces(input({ made: true, places: places({ serverError: 'no tools' }) }))), '')
	assert.equal(ticks(planPlaces(input({ made: true, places: places({ databaseError: 'down' }) }))), '')
	// CMaNGOS's row is left in a file, so its database need not answer.
	assert.equal(ticks(planPlaces(input({ made: true, places: places({ core: 'cmangos-classic', databaseError: 'not written' }) }))), 'client server')
})

test('what runs stops only the places it holds', () => {
	const stops = (t: Partial<typeof none>, r = running(), clientLacks = false, p = places()) =>
		planChecks({ places: p, running: r, ticks: { ...none, ...t }, clientLacks })
			.filter((c) => c.level === 'stop')
			.map((c) => c.text.split(' ').slice(0, 4).join(' '))
	assert.deepEqual(stops({ client: true, server: true }, running({ world: true })), ['The world server is'])
	assert.deepEqual(stops({ client: true, database: true }, running({ world: true })), [], 'spawns are written under a running server')
	assert.deepEqual(stops({ client: true }, running({ game: true })), [], 'only Windows holds the patch')
	assert.deepEqual(stops({ client: true }, running({ game: true, gameHolds: true })), ['The game is running'])
	assert.deepEqual(stops({ server: true }, running(), true), ["The server's map data"])
	assert.deepEqual(stops({ server: true, client: true }, running(), true), [])
	const first = planChecks({ places: places({ backedUp: false }), running: running(), ticks: { ...none, server: true }, clientLacks: false })
	assert.ok(first.some((c) => c.text.includes('/srv/data/meld-backup')))
	const all = planChecks({ places: places(), running: running({ game: true, world: true }), ticks: { ...none, client: true, server: true }, clientLacks: false })
	assert.deepEqual(
		all.map((c) => c.level),
		['stop', 'warn'],
		'what stops it comes first',
	)
})

test('the tiles rebuilt on the server', () => {
	const region = ['30_21', '31_21']
	const wrote = { tiles: ['30_21', '29_21'], tilesCurrent: true }
	assert.deepEqual(rebuildTiles('azerothcore', null, region), region)
	assert.deepEqual(rebuildTiles('azerothcore', wrote, region), ['30_21', '31_21', '29_21'], 'a tile beside the region too')
	assert.deepEqual(rebuildTiles('vmangos', wrote, region), wrote.tiles)
	assert.deepEqual(rebuildTiles('vmangos', { ...wrote, tilesCurrent: false }, region), [], 'the whole map')
	assert.deepEqual(rebuildTiles('vmangos', { tiles: [], tilesCurrent: true }, region), region)
})

test('progress, paths, sizes and counts in words', () => {
	assert.deepEqual(progressOf('Building movement maps: tile 30_21 (3 of 12)…'), { done: 3, of: 12 })
	assert.equal(progressOf('Extracting its collision data…'), null)
	// What the rebuilds say of the movement maps they left.
	for (const line of [
		"No mmaps_generator with its mmaps-config.yaml in /srv/bin, so the server's movement maps were left as they were.",
		'Movement maps not built: disk full',
		'Movement maps of tile 30_21 not built: disk full',
		'mmaps_generator failed 2 time(s): those movement maps are missing until it runs again (creatures there stand still). The map data itself was rebuilt.',
		'MoveMapGenerator failed 1 time(s): those movement maps keep their old state. The map data itself was rebuilt.',
	])
		assert.ok(movementMapsLeft(line), line)
	assert.ok(!movementMapsLeft('Building movement maps: tile 30_21 (3 of 12)…'))
	assert.equal(shortPath('/Volumes/T7/WoWServer/Client/Data/patch-4.MPQ'), '…/Client/Data/patch-4.MPQ')
	assert.equal(shortPath('C:\\WoW\\client\\Data\\patch-3.MPQ'), '…\\client\\Data\\patch-3.MPQ')
	assert.equal(shortPath('/srv/data'), '/srv/data')
	assert.equal(sizeText(900), '900 B')
	assert.equal(sizeText(3 * 1024 * 1024 + 200000), '3.2 MB')
	assert.equal(countsText({ client: 1, server: 0, rows: 3 }), '1 client file, 3 database rows')
	assert.equal(countsText({ client: 0, server: 0, rows: 0 }), 'nothing')
	const now = new Date(2026, 11, 22, 9, 0)
	assert.ok(whenText(new Date(2026, 11, 22, 8, 5).toISOString(), now).startsWith('Today '))
	assert.ok(!whenText(new Date(2026, 11, 21, 8, 5).toISOString(), now).includes('2026'))
})

test('the patch is listed a map at a time', () => {
	const f = (name: string, group: string, map = '', t = ''): vmangos.GameFile => ({ name, group, map, tile: t, size: 1, replaces: false })
	const got = groupGame([
		f('World\\Maps\\Northrend\\Northrend_30_21.adt', 'tile', 'Northrend', '30_21'),
		f('World\\Maps\\Azeroth\\Azeroth_31_49.adt', 'tile', 'Azeroth', '31_49'),
		f('World\\Maps\\northrend\\Northrend_30_22.adt', 'tile', 'northrend', '30_22'),
		f('World\\Maps\\Northrend\\Northrend.wdl', 'wdl', 'Northrend'),
		f('DBFilesClient\\Map.dbc', 'dbc'),
		f('Interface\\Icons\\x.blp', 'other'),
	])
	assert.deepEqual(
		got.map((s) => `${s.name}: ${s.text}`),
		['Azeroth: 1 tile', 'Northrend: 2 tiles, horizon', 'Client tables: 1 table', 'Other files: 1 file'],
	)
})
