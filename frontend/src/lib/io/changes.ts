// What a publish of the active map will write, before it writes it (#959), for the Publish window. It
// asks the Go side for the same builds the writes make (RegionPending, SpawnEditSQL, PublishPending),
// which write nothing, and lists the file names and rows, never the files themselves. The author can
// untick a spawn edit or a tile there to leave it out of the writes (#960, io/leaveOut.ts) and copy the
// SQL of a row, of the ticked ones or of all.
import { PublishPending, SpawnEditSQL, SpawnsInAzerothCore, VmangosPath, WaitingClientFiles } from '../wails/App'
import type { Engine } from '../engine/Engine'
import { editor, prefs, wow } from '../state/editor.svelte'
import type { vmangos } from '../wails/models'
import { regionEdit, regionName, regionPending } from './compile'
import { publishInput } from './publish'
import { WOTLK_BUILD } from './folderGaps'
import { pickSpawnEdits } from './leaveOut'

/** What a publish of the active map writes. */
export type ChangesView = {
	/** What is published: "Azeroth 32_48", "MyMap"; '' for a map that is not a part of the client's world nor made for it. */
	title: string
	/** The client files the write puts into Meld's patch. */
	files: vmangos.FileChange[]
	/** How many tiles the region or map has, beside the ones `files` lists. */
	tiles: number
	/** Files an earlier write left waiting for the game to close. */
	waiting: vmangos.FileChange[]
	/** The spawns written into the world database. */
	spawns: vmangos.SpawnChange[]
	/** Other rows of the world database (a made map's map_template), and, while the export's core is CMaNGOS classic, a dungeon's instance_template row for that server (`core` set, #1085). */
	rows: vmangos.RowChange[]
	/** Each spawn by guid as the editor has it (its original for a deleted one), for Go there. */
	spawnAt: Map<number, vmangos.WorldSpawn>
	/** The spawn edits `spawns` lists, as the editor holds them, for the ticks and the SQL of several. */
	edits: vmangos.SpawnEdit[]
	/** A map made for the client, which is written whole. */
	made: boolean
	/** Whether the ticks apply: a region's tiles and spawns (a made map is written whole). */
	tickable: boolean
	/** Lines on what could not be listed, and why. */
	notes: string[]
}

const empty = (title: string): ChangesView => ({ title, files: [], tiles: 0, waiting: [], spawns: [], rows: [], spawnAt: new Map(), edits: [], made: false, tickable: false, notes: [] })

/** Lists what publishing the active map would change: a region's tiles and spawns, or a map made for the client. */
export async function loadChanges(engine: Engine): Promise<ChangesView> {
	// The client's shadows and colours read late are no edits (compile.ts); first, since another tab may be opened meanwhile.
	await engine.clientLayers()
	const region = engine.activeRegion()
	let view: ChangesView
	if (region) {
		view = empty(regionName(region))
		view.tickable = true
		const res = await regionPending(regionEdit(engine, region, view.notes))
		view.files = res.list ?? []
		view.tiles = res.tiles
		await addSpawns(engine, view)
	} else {
		const p = publishInput(engine)
		if (typeof p === 'string') {
			view = empty('')
			view.notes.push(
				engine.activeVmangos() ? p : 'This map is not a part of a continent or a map made for the client, so nothing of it is written into the game. Open one with File › Open Part of Azeroth…, or make one with File › New World…',
			)
			return view
		}
		view = empty(p.dir)
		view.made = true
		// A 3.3.5a client's map publishes to AzerothCore whatever the export's core (PublishPlaces).
		const res = await PublishPending(p.spec, wow.build === WOTLK_BUILD ? 'azerothcore' : prefs.exportCore)
		view.files = res.files ?? []
		view.tiles = res.tiles
		view.rows = res.rows ?? []
		view.notes.push(...p.notes.map((n) => `${n[0].toUpperCase()}${n.slice(1)}.`))
	}
	view.waiting = await WaitingClientFiles().catch(() => [])
	return view
}

/** Adds the region's spawn edits, as the SQL the publish runs lists them, when a server folder is set. */
async function addSpawns(engine: Engine, view: ChangesView) {
	const b = editor.regionBlock
	const waiting = engine.activeDocument().fileSpawnEdits.length
	if (waiting) view.notes.push(`${waiting} spawn ${waiting === 1 ? 'edit' : 'edits'} of the map file ${waiting === 1 ? 'waits' : 'wait'} for the server's spawns, which were not read: try again from the status bar.`)
	const edits = engine.spawnEdits()
	if (!b || !editor.regionMap || !edits.length) return
	// A 3.3.5a client's spawns are the AzerothCore database's, which the Go side writes instead (SpawnsInAzerothCore).
	if (!(await VmangosPath()) && !(await SpawnsInAzerothCore().catch(() => false))) {
		view.notes.push(`${edits.length} spawn ${edits.length === 1 ? 'edit waits' : 'edits wait'} for a VMaNGOS server folder (Edit › Preferences › Folders) before they can be listed or saved.`)
		return
	}
	const res = await SpawnEditSQL(editor.regionMap, b.x, b.y, b.size, edits, 'vmangos')
	view.spawns = res.spawns ?? []
	view.edits = edits
	for (const e of edits) view.spawnAt.set(e.spawn.guid, e.deleted && e.original ? e.original : e.spawn)
	for (const s of res.skipped ?? []) view.notes.push(`Not written: ${s}.`)
}

/** The edit a listed spawn change is of, matched by guid and kind. */
export function editOf(view: ChangesView, s: vmangos.SpawnChange): vmangos.SpawnEdit | undefined {
	return view.edits.find((e) => e.spawn.guid === s.guid && (e.spawn.kind === 'object') === s.object)
}

/**
 * The SQL of the window's database rows as one script, for Copy SQL (#960): of every row, or with
 * `leftOut` of those still ticked. The spawns' SQL is built again for the chosen edits, so the pools'
 * own rows, written after the spawns, come with them.
 */
export async function changesSql(view: ChangesView, leftOut?: ReadonlySet<string>): Promise<string> {
	const parts: string[] = []
	const edits = leftOut ? pickSpawnEdits(view.edits, leftOut).write : view.edits
	const b = editor.regionBlock
	if (edits.length && b && editor.regionMap) parts.push((await SpawnEditSQL(editor.regionMap, b.x, b.y, b.size, edits, 'vmangos')).sql.trim())
	for (const r of vmangosRows(view)) parts.push(r.sql.trim())
	return parts.filter(Boolean).join('\n\n') + '\n'
}

/** The window's rows for the VMaNGOS world database, the one the editor writes (Copy SQL's script holds only these). */
export const vmangosRows = (view: ChangesView) => view.rows.filter((r) => !r.core)
/** The window's rows for another core's world database, left in an SQL file to import (#1085), each with its own Copy. */
export const otherRows = (view: ChangesView) => view.rows.filter((r) => !!r.core)
