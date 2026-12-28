// Run with: bun test tests/menus.test.ts
// The menu bar's menus (lib/ui/menus.ts, #584) built from plain objects: the disabled states follow the
// context, and every check and radio item reads the same value its click writes.
import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { buildMenus, regionEvents, type Menu, type MenuActions, type MenuContext, type MenuIo, type MenuItem } from '../src/lib/ui/menus.ts'
import type { CommandId } from '../src/lib/ui/commands.ts'
import { GUEST_REPLACE_REASON } from '../src/lib/session/peers.ts'
import type { CameraView } from '../src/lib/ui/cameraView.ts'

type Bag = Record<string, unknown>

/** A context over plain objects; `command` toggles the values the bound commands toggle in the app. */
function makeCtx(over: { ui?: Bag; editor?: Bag; prefs?: Bag; backend?: boolean; events?: MenuContext['events']; sessionRole?: MenuContext['sessionRole']; sessionGuestMap?: boolean } = {}) {
	const ui: Bag = { recentProjects: [], serverStatus: null, serverAction: '', externalDb: null, project: null, ...over.ui }
	const editor: Bag = { bookmarks: [], maskSelect: { step: 4 }, selectedIds: [], selection: null, regionBlock: null, worldMap: null, mapBiomes: [], ...over.editor }
	const prefs: Bag = { shownEvents: [], biomes: [], ...over.prefs }
	const commands: CommandId[] = []
	// The check items whose click runs a command (their key's), and the value that command flips.
	const flips: Partial<Record<CommandId, [Bag, string]>> = {
		grid: [editor, 'grid'],
		inspector: [ui, 'inspector'],
		hidePanels: [ui, 'hidePanels'],
		climbView: [prefs, 'climbView'],
		minimap: [ui, 'minimap'],
		perfOverlay: [prefs, 'perfOverlay'],
	}
	const io = new Proxy({}, { get: () => () => undefined }) as MenuIo
	const state = { cameraView: 'orbit' as CameraView }
	const act: MenuActions = {
		command: (id) => {
			commands.push(id)
			const f = flips[id]
			if (f) f[0][f[1]] = !f[0][f[1]]
		},
		engine: () => null,
		switchProject: () => {},
		exit: () => {},
		setCameraView: (v) => (state.cameraView = v),
		setStatus: () => {},
		io,
	}
	const build = (): Menu[] =>
		buildMenus({
			ui: ui as unknown as MenuContext['ui'],
			editor: editor as unknown as MenuContext['editor'],
			prefs: prefs as unknown as MenuContext['prefs'],
			backend: over.backend ?? true,
			wowLoaded: true,
			events: over.events ?? [],
			sessionRole: over.sessionRole ?? '',
			sessionGuestMap: over.sessionGuestMap ?? false,
			cameraView: state.cameraView,
			cameraViews: [
				{ id: 'orbit', label: 'Orbit' },
				{ id: 'flying', label: 'Flying' },
			],
			benchMaps: [{ kind: 'wmo', label: 'Buildings' }],
			benchScales: [
				['Normal', 1],
				['Heavy (4x)', 4],
			],
			act,
		})
	return { ui, editor, prefs, commands, build }
}

/** The items of menu `path`, or of a drawer of it ('File › Import'). */
function itemsOf(menus: Menu[], path: string): MenuItem[] {
	const [menu, drawer] = path.split(' › ')
	const m = menus.find((x) => x.name === menu)
	assert.ok(m, `no menu ${menu}`)
	if (!drawer) return m.items
	const d = m.items.find((i) => i.kind === 'sub' && i.label === drawer)
	assert.ok(d?.kind === 'sub', `no drawer ${drawer} in ${menu}`)
	return d.items
}

function item(menus: Menu[], path: string, label: string): MenuItem {
	const it = itemsOf(menus, path).find((i) => i.kind !== 'sep' && i.label === label)
	assert.ok(it, `no item ${label} in ${path}`)
	return it
}

/** Every menu and every drawer, by path, as one flat list. */
const lists = (menus: Menu[]): { name: string; items: MenuItem[] }[] => menus.flatMap((m) => [m, ...m.items.flatMap((i) => (i.kind === 'sub' ? [{ name: `${m.name} › ${i.label}`, items: i.items }] : []))])

const disabled = (menus: Menu[], menu: string, label: string) => {
	const it = item(menus, menu, label)
	assert.equal(it.kind, 'action')
	return !!(it.kind === 'action' && it.disabled)
}

test('the items that need the Go side are off without it', () => {
	const off = makeCtx({ backend: false }).build()
	const on = makeCtx({ backend: true }).build()
	for (const [menu, label] of [
		['File', 'Publish…'],
		['File', 'Open Part of Azeroth…'],
		['Tools', 'Creatures…'],
		['World', 'Zones…'],
		['File › Export', 'Heightmap…'],
		['Help', 'Copy Scene'],
	]) {
		assert.equal(disabled(off, menu, label), true, `${menu} › ${label} without the backend`)
		assert.equal(disabled(on, menu, label), false, `${menu} › ${label} with the backend`)
	}
})

test('the selection, the clipboard, history and busy states turn their items on and off', () => {
	let menus = makeCtx().build()
	assert.equal(disabled(menus, 'Edit', 'Copy'), true)
	assert.equal(disabled(menus, 'Edit', 'Undo'), true)
	assert.equal(disabled(menus, 'Edit', 'Paste'), true)
	assert.equal(disabled(menus, 'Models', 'Duplicate'), true)
	assert.equal(disabled(menus, 'File', 'Save'), false)

	menus = makeCtx({ editor: { selectedIds: [1] }, ui: { canUndo: true, hasClip: true, busy: true } }).build()
	assert.equal(disabled(menus, 'Edit', 'Copy'), false)
	assert.equal(disabled(menus, 'Edit', 'Undo'), false)
	assert.equal(disabled(menus, 'Edit', 'Paste'), false)
	assert.equal(disabled(menus, 'Models', 'Duplicate'), false)
	// Grouping takes two models.
	assert.equal(disabled(menus, 'Models', 'Group'), true)
	assert.equal(disabled(menus, 'File', 'Save'), true)
	assert.equal(disabled(makeCtx({ editor: { selectedIds: [1, 2] } }).build(), 'Models', 'Group'), false)
})

test('a world view turns off the edits on the map but not the view', () => {
	const menus = makeCtx({ editor: { worldMap: 'Azeroth', regionBlock: null } }).build()
	assert.equal(disabled(menus, 'File', 'Save'), true)
	assert.equal(disabled(menus, 'Edit', 'Paste'), true)
	assert.equal(disabled(menus, 'File', 'Close Map'), false)
	assert.ok(item(menus, 'File', 'Edit Here'))
	assert.equal(itemsOf(menus, 'Terrain')[0].kind, 'header', 'Terrain says why it is off')
	for (const l of lists(menus).filter((x) => x.name.startsWith('Terrain'))) {
		for (const it of l.items) if (it.kind === 'action') assert.equal(it.disabled, true, `${l.name} › ${it.label}`)
	}
	assert.equal(disabled(menus, 'File › Export', 'Heightmap…'), true)
	assert.equal(disabled(makeCtx().build(), 'Terrain › Clean Up Tile', 'Clear Height'), false)
})

test('the grow-region items show only for a region, each side as it can grow', () => {
	const none = makeCtx().build()
	assert.equal(
		itemsOf(none, 'File').some((i) => i.kind === 'sub' && i.label === 'Grow Region'),
		false,
	)
	const menus = makeCtx({ editor: { regionBlock: { x: 0, y: 0, size: 2 } } }).build()
	assert.equal(disabled(menus, 'File › Grow Region', 'Add the Tiles to the North'), true, 'tile 0 has no tiles to its north')
	assert.equal(disabled(menus, 'File › Grow Region', 'Add the Tiles to the South'), false)
})

test('every check item reads the value its click writes', () => {
	const ctx = makeCtx()
	const build = () => lists(ctx.build())
	const before = build()
	let checks = 0
	for (const [mi, m] of before.entries()) {
		for (const [ii, it] of m.items.entries()) {
			if (it.kind !== 'check') continue
			checks++
			const was = !!it.checked
			it.toggle()
			const now = build()[mi].items[ii]
			assert.equal(now.kind, 'check')
			assert.equal(!!(now.kind === 'check' && now.checked), !was, `${m.name} › ${it.label} flips`)
			if (now.kind === 'check') now.toggle()
			const back = build()[mi].items[ii]
			assert.equal(!!(back.kind === 'check' && back.checked), was, `${m.name} › ${it.label} flips back`)
		}
	}
	assert.ok(checks > 40, `only ${checks} check items`)
})

test('every radio item, once picked, is the one checked in its group', () => {
	const ctx = makeCtx({ prefs: { clientLighting: true } })
	const build = () => lists(ctx.build())
	const menus = build()
	let radios = 0
	for (const [mi, m] of menus.entries()) {
		// A group is a run of radio items.
		const groups: number[][] = []
		m.items.forEach((it, i) => {
			if (it.kind !== 'radio') return
			const last = groups[groups.length - 1]
			if (last && last[last.length - 1] === i - 1) last.push(i)
			else groups.push([i])
		})
		// Two groups can sit side by side (a menu may keep them so), so a pick is checked
		// and turns no other item of the run on, rather than leaving it the only one checked.
		const checked = (i: number) => {
			const r = build()[mi].items[i]
			return r.kind === 'radio' && r.checked
		}
		for (const group of groups) {
			for (const i of group) {
				radios++
				const was = group.map(checked)
				const it = build()[mi].items[i]
				if (it.kind === 'radio') it.select()
				const label = 'label' in it ? it.label : ''
				assert.equal(checked(i), true, `${m.name} › ${label} is checked once picked`)
				group.forEach((j, k) => {
					if (j !== i && !was[k]) assert.equal(checked(j), false, `${m.name} › ${label} checks another item too`)
				})
			}
		}
	}
	assert.ok(radios > 25, `only ${radios} radio items`)
})

test('picking an item of a group unchecks the one picked before', () => {
	const ctx = makeCtx()
	const pick = (label: string) => {
		const it = item(ctx.build(), 'View › Weather', label)
		if (it.kind === 'radio') it.select()
	}
	const isChecked = (label: string) => {
		const it = item(ctx.build(), 'View › Weather', label)
		return it.kind === 'radio' && it.checked
	}
	pick('Rain')
	assert.equal(isChecked('Rain'), true)
	pick('Snow')
	assert.equal(isChecked('Snow'), true)
	assert.equal(isChecked('Rain'), false)
})

test('a check bound to a command runs that command', () => {
	const ctx = makeCtx()
	const it = item(ctx.build(), 'View', 'Grid')
	assert.equal(it.kind, 'check')
	if (it.kind === 'check') it.toggle()
	assert.deepEqual(ctx.commands, ['grid'])
})

test('the region events are counted, named and sorted, and each shows or hides its spawns', () => {
	const names = new Map([
		[7, 'Midsummer'],
		[2, 'Darkmoon Faire'],
	])
	const events = regionEvents([{ events: [7, -2] }, { events: [2] }, { events: null }, { events: [9] }], names)
	assert.deepEqual(events, [
		{ id: 2, n: 2, name: 'Darkmoon Faire' },
		{ id: 9, n: 1, name: 'Event 9' },
		{ id: 7, n: 1, name: 'Midsummer' },
	])
	const ctx = makeCtx({ events })
	const fair = item(ctx.build(), 'View › World Events', 'Darkmoon Faire (2)')
	if (fair.kind === 'check') fair.toggle()
	assert.deepEqual(ctx.prefs.shownEvents, [2])
	assert.equal(disabled(ctx.build(), 'View › World Events', 'Hide Every Event'), false)
	assert.equal(disabled(makeCtx({ events }).build(), 'View › World Events', 'Hide Every Event'), true)
	assert.equal(
		itemsOf(makeCtx().build(), 'View').some((i) => i.kind === 'sub' && i.label === 'World Events'),
		false,
	)
})

test('File offers host and join outside a session, the code and End to the host, Leave to a guest', () => {
	const labels = (role: MenuContext['sessionRole']) => itemsOf(makeCtx({ sessionRole: role }).build(), 'File › Shared Session').flatMap((i) => (i.kind === 'action' && /Session/.test(i.label) ? [i.label] : []))
	assert.deepEqual(labels(''), ['Host Session…', 'Join Session…'])
	assert.deepEqual(labels('host'), ['Session Code and Addresses…', 'End Session'])
	assert.deepEqual(labels('guest'), ['Leave Session'])
	const ctx = makeCtx()
	const host = item(ctx.build(), 'File › Shared Session', 'Host Session…')
	assert.ok(host.kind === 'action')
	host.run()
	assert.equal(ctx.ui.dialog, 'hostSession')
	assert.equal(disabled(makeCtx({ editor: { worldMap: 'Azeroth' } }).build(), 'File › Shared Session', 'Host Session…'), true, 'a world view has no map to share')
	assert.equal(disabled(makeCtx({ backend: false }).build(), 'File › Shared Session', 'Join Session…'), true)
})

test("Revert to Saved is the host's in the session's map: a guest's is off, with the reason (#1008)", () => {
	const saved = { editor: { filePath: 'C:/maps/a.wmap' } }
	assert.equal(disabled(makeCtx(saved).build(), 'File', 'Revert to Saved'), false)
	assert.equal(disabled(makeCtx({ ...saved, sessionRole: 'host' }).build(), 'File', 'Revert to Saved'), false)
	const revert = item(makeCtx({ ...saved, sessionRole: 'guest', sessionGuestMap: true }).build(), 'File', 'Revert to Saved')
	assert.ok(revert.kind === 'action' && revert.disabled)
	assert.equal(revert.title, GUEST_REPLACE_REASON)
})

test("Grow region's items are the host's in the session's map: a guest's are off, with the reason (#1012)", () => {
	const region = { editor: { regionBlock: { x: 30, y: 30, size: 2 } } }
	assert.equal(disabled(makeCtx({ ...region, sessionRole: 'host' }).build(), 'File › Grow Region', 'Add the Tiles to the South'), false)
	const grow = item(makeCtx({ ...region, sessionRole: 'guest', sessionGuestMap: true }).build(), 'File › Grow Region', 'Add the Tiles to the South')
	assert.ok(grow.kind === 'action' && grow.disabled)
	assert.equal(grow.title, GUEST_REPLACE_REASON)
})

test('Publish is the one way into the game, and a guest cannot take it in the session map', () => {
	const region = { editor: { regionBlock: { x: 30, y: 30, size: 2 } }, ui: { spawnChanges: 3 } }
	for (const exportCore of ['vmangos', 'cmangos-classic', 'azerothcore']) {
		const file = lists(makeCtx({ ...region, prefs: { exportCore } }).build()).filter((l) => l.name.startsWith('File'))
		const labels = file.flatMap((l) => l.items).flatMap((i) => (i.kind === 'sep' ? [] : [i.label]))
		assert.deepEqual(
			labels.filter((l) => /compile|publish|review|save spawns/i.test(l)),
			['Publish…'],
		)
	}
	const ctx = makeCtx(region)
	const it = item(ctx.build(), 'File', 'Publish…')
	assert.ok(it.kind === 'action' && it.shortcut)
	it.run()
	assert.deepEqual(ctx.commands, ['publish'])
	assert.equal(disabled(makeCtx({ ...region, sessionRole: 'guest', sessionGuestMap: true }).build(), 'File', 'Publish…'), true)
	assert.equal(disabled(makeCtx({ editor: { worldMap: 'Azeroth', regionBlock: null } }).build(), 'File', 'Publish…'), true)
})

test('the bar stays short: ten menus, each menu and drawer short, drawers one level deep, no two rows of a list alike', () => {
	const ctx = makeCtx({ editor: { regionBlock: { x: 30, y: 30, size: 2 }, worldMap: null, selection: {} }, ui: { recentProjects: [{ name: 'P', path: 'p', clientPath: '' }] }, events: [{ id: 1, n: 1, name: 'E' }] })
	const menus = ctx.build()
	assert.deepEqual(
		menus.map((m) => m.name),
		['File', 'Edit', 'Models', 'Terrain', 'World', 'Tools', 'View', 'Camera', 'Game', 'Help'],
	)
	for (const l of lists(menus)) {
		const rows = l.items.filter((i) => i.kind !== 'sep')
		assert.ok(rows.length > 0 && rows.length <= 20, `${l.name} has ${rows.length} rows`)
		const labels = rows.map((i) => i.label)
		assert.equal(new Set(labels).size, labels.length, `${l.name} has two rows with one label`)
		for (const label of labels) assert.ok(label.length <= 44, `${l.name} › ${label} is long: put the explanation in its title`)
		if (l.name.includes(' › ')) assert.ok(!l.items.some((i) => i.kind === 'sub'), `${l.name} has a drawer in it`)
		// A separator parts two groups: none first, last or doubled.
		l.items.forEach((it, i) => {
			if (it.kind === 'sep') assert.ok(i > 0 && i < l.items.length - 1 && l.items[i - 1].kind !== 'sep', `${l.name} has a stray separator`)
		})
	}
})

test('a drawer says what is picked in it', () => {
	const value = (over: Parameters<typeof makeCtx>[0], label: string) => {
		const it = item(makeCtx(over).build(), 'View', label)
		return it.kind === 'sub' ? it.value : null
	}
	assert.equal(value({ prefs: { timeOfDay: 23.5 } }, 'Time of Day'), 'Night')
	assert.equal(value({ prefs: { timeOfDay: 9.25 } }, 'Time of Day'), '09:15')
	assert.equal(value({ prefs: { timeOfDay: 23.999 } }, 'Time of Day'), '00:00')
	assert.equal(value({ prefs: { timeOfDay: 13, dayCycle: true } }, 'Time of Day'), 'Cycle')
	assert.equal(value({ ui: { weather: 'snow' } }, 'Weather'), 'Snow')
	assert.equal(value({}, 'Graphics Quality'), 'Custom')
	const ctx = makeCtx()
	const high = item(ctx.build(), 'View › Graphics Quality', 'High')
	assert.ok(high.kind === 'radio')
	high.select()
	const row = item(ctx.build(), 'View', 'Graphics Quality')
	assert.equal(row.kind === 'sub' && row.value, 'High')
})

test('Graphics Settings… and Game Settings… open their Preferences page', () => {
	const ctx = makeCtx()
	for (const [path, label, page] of [
		['View › Graphics Quality', 'Graphics Settings…', 'graphics'],
		['Game', 'Game Settings…', 'game'],
	]) {
		const it = item(ctx.build(), path, label)
		assert.ok(it.kind === 'action')
		ctx.ui.dialog = null
		it.run()
		assert.deepEqual([ctx.ui.dialog, ctx.ui.prefsPage], ['preferences', page])
	}
})
