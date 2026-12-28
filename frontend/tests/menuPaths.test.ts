// Run with: bun test tests/menuPaths.test.ts
// The texts that name a menu path ("View › Show › Water") name one the menus have: a status line, a
// tooltip or a comment left on an item that moved sends its reader to a menu that isn't there. It reads the
// page's sources and Go's; a path in a Preferences page or a tool's options is not a menu's and is skipped.
import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { buildMenus, type Menu, type MenuActions, type MenuContext, type MenuIo, type MenuItem } from '../src/lib/ui/menus.ts'

type Bag = Record<string, unknown>
const ROOT = join(import.meta.dir, '..', '..')

function menusOf(over: { ui?: Bag; editor?: Bag; events?: MenuContext['events']; sessionRole?: MenuContext['sessionRole'] }): Menu[] {
	const noop = () => undefined
	const act = { command: noop, engine: () => null, switchProject: noop, exit: noop, setCameraView: noop, setStatus: noop, io: new Proxy({}, { get: () => noop }) as MenuIo } as unknown as MenuActions
	return buildMenus({
		ui: { recentProjects: [{ name: 'P', path: 'p', clientPath: '' }], serverStatus: null, serverAction: '', externalDb: null, project: null, ...over.ui } as unknown as MenuContext['ui'],
		editor: { bookmarks: [], maskSelect: { step: 4 }, selectedIds: [], selection: null, regionBlock: { x: 1, y: 1, size: 1 }, worldMap: 'Azeroth', mapBiomes: [], ...over.editor } as unknown as MenuContext['editor'],
		prefs: { shownEvents: [], biomes: [] } as unknown as MenuContext['prefs'],
		backend: true,
		wowLoaded: true,
		events: over.events ?? [],
		sessionRole: over.sessionRole ?? '',
		sessionGuestMap: false,
		cameraView: 'orbit',
		cameraViews: ['Orbit View', 'Flying View', 'Walking View', 'Character View', 'Top-down View'].map((label) => ({ id: 'orbit' as const, label })),
		benchMaps: [],
		benchScales: [],
		act,
	})
}

/** A label as a text writes it: without its ellipsis and its note in brackets, in lower case. */
const plain = (label: string) =>
	label
		.replace(/…$/, '')
		.replace(/ \(.*\)…?$/, '')
		.toLowerCase()

/** Every path's labels: menu → plain label → the plain labels in it (none for an item that is no drawer). */
const tree = new Map<string, Map<string, Set<string>>>()
for (const menus of [
	menusOf({}),
	menusOf({ editor: { selection: {} }, ui: { externalDb: { world: { host: 'h' } } }, events: [{ id: 1, n: 1, name: 'E' }] }),
	menusOf({ sessionRole: 'host' }),
	menusOf({ sessionRole: 'guest', ui: { gameClient: 'benilla' } }),
]) {
	for (const m of menus) {
		const top = tree.get(m.name) ?? new Map<string, Set<string>>()
		tree.set(m.name, top)
		const label = (it: MenuItem) => (it.kind === 'sep' ? null : plain(it.label))
		for (const it of m.items) {
			const l = label(it)
			if (l === null) continue
			const inside = top.get(l) ?? new Set<string>()
			top.set(l, inside)
			if (it.kind === 'sub') for (const x of it.items) if (label(x)) inside.add(label(x)!)
		}
	}
}

/** The menus there were before the drawers (2026-12-28), so a text that still names one fails. */
const GONE = ['Paint', 'Show', 'Graphics', 'Lighting', 'Bookmarks', 'Import/Export']
/** Paths that start like a menu's but are a tool's options, or the native macOS menu. */
const OTHER = [/^Paint › Mask\b/, /^View › Reload\b/, /^Help › Learn More\b/]

/** What is wrong with path text `parts` (the last one runs on into the sentence), or null. */
function wrong(parts: string[]): string | null {
	const top = tree.get(parts[0])
	if (!top) return `there is no menu ${parts[0]}`
	const text = parts[1].toLowerCase()
	// In full, or by its first word alone ("World › Lifts" for Lifts and Elevators…).
	const word = (s: string) => /^[\w-]+/.exec(s)?.[0] ?? s
	const hit = [...top.keys()].filter((l) => text.startsWith(l)).sort((a, b) => b.length - a.length)[0] ?? [...top.keys()].find((l) => word(l) === word(text))
	if (hit === undefined) return `${parts[0]} has no such item`
	const inside = top.get(hit)!
	if (parts.length < 3 || !inside.size) return null
	return [...inside].some((l) => parts[2].toLowerCase().startsWith(l) || l.startsWith(parts[2].toLowerCase())) ? null : `${parts[0]} › ${hit} has no such item`
}

function* sources(dir: string, ext: RegExp): Generator<string> {
	for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
		const path = dir ? `${dir}/${e.name}` : e.name
		if (e.isDirectory()) {
			if (dir) yield* sources(path, ext)
		} else if (ext.test(e.name)) yield path
	}
}

test('every text that names a menu path names one that is there', () => {
	const names = [...tree.keys(), ...GONE].join('|')
	// Not preceded by another step of a path (Preferences › Graphics › …) or a word.
	const path = new RegExp(`(?<![\\w/]|› )(${names}) › ([^›\\n]+)(?: › ([^›\\n]+))?`, 'g')
	const bad: string[] = []
	let seen = 0
	for (const file of [...sources('', /\.go$/), ...sources('internal', /\.go$/), ...sources('frontend/src', /\.(ts|svelte)$/)]) {
		const lines = readFileSync(join(ROOT, file), 'utf8').split('\n')
		lines.forEach((line, i) => {
			for (const m of line.matchAll(path)) {
				if (OTHER.some((o) => o.test(m[0]))) continue
				seen++
				const why = wrong(m.slice(1).filter((x) => x !== undefined))
				if (why) bad.push(`${file}:${i + 1}: "${m[0].slice(0, 70)}": ${why}`)
			}
		})
	}
	assert.deepEqual(bad, [])
	assert.ok(seen > 150, `only ${seen} paths read`)
})
