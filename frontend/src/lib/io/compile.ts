// The steps a publish of a region is made of (publishRun.svelte.ts runs them): its tiles into the client's
// patch, its spawn edits into the world database and the server's map data rebuilt from the patch; and
// whether the region has edits the client lacks, and its spawn edits as an SQL file.
import { ApplySpawnEdits, SaveSQLDialog, SpawnEditSQL, WriteTextFile, RegionPending, RegionPendingParts, SaveRegion, SaveRegionParts, UpdateAzerothCoreServer, UpdateCMaNGOSServer, UpdateRegionServer } from '../wails/App'
import { guarded } from './backend'
import { PART_CHARS, sendInParts } from './inParts'
import { refuseGuestExport } from '../session/shared.svelte'
import type { Engine } from '../engine/Engine'
import { editor, prefs, setStatus } from '../state/editor.svelte'
import { cachedPending } from './regionKey'
import { floatsToBase64 } from './base64'
import { mapToTiles, paintNotes } from './vmangosExport'
import { TILE_CHUNKS } from '../wow/format'
import { vmangos } from '../wails/models'
import { EventsOn } from '../wails/runtime'
import { applyNote } from './applyNote'
import { countOf, pickSpawnEdits, skippedTiles } from './leaveOut'
import { copyEdits, type SavedSpawns } from '../world/SpawnLayer'

/**
 * Writes the active region's spawn edits into the world database, less those unticked in the Publish
 * window (#960). The world server reads its spawns at start. Returns what it did in a sentence ('' when
 * there was nothing to write or leave out), whether it wrote any, and the edits as they were before, for
 * the publish's undo; throws when the write failed.
 */
export async function writeSpawns(engine: Engine): Promise<{ note: string; wrote: boolean; was: SavedSpawns | null }> {
	const b = editor.regionBlock
	const d = engine.activeDocument()
	const { write, kept } = regionSpawnEdits(engine)
	if (!b || !editor.regionMap) return { note: '', wrote: false, was: null }
	if (write.length === 0) return { note: kept.length ? leftOutNote(kept.length) : '', wrote: false, was: null }
	// Copies: the write takes a while, and a spawn changed (or a tab switched) meanwhile must not pass for saved.
	const sent = copyEdits(write)
	const res = await ApplySpawnEdits(editor.regionMap, b.x, b.y, b.size, sent)
	const was = engine.spawnsWritten(d, sent)
	const skipped = res.skipped?.length ? ` Not written: ${res.skipped.join('; ')}.` : ''
	const left = kept.length ? ` ${leftOutNote(kept.length)}` : ''
	return { note: `Saved spawns to the world database: ${res.added} added, ${res.changed} changed, ${res.deleted} deleted.${skipped}${left}`, wrote: true, was }
}

/** The active region's spawn edits, less those unticked in the Publish window (#960), which stay edits. */
export function regionSpawnEdits(engine: Engine) {
	return pickSpawnEdits(engine.spawnEdits(), engine.activeDocument().leftOut)
}

/** Says how many spawn edits were left out of a write. */
const leftOutNote = (n: number) => `${countOf(n, 'spawn edit was', 'spawn edits were')} left out (unticked in the Publish window) and still ${n === 1 ? 'waits' : 'wait'}.`

/** Each core of Spawn SQL for: its name in the status line, and what its file name ends in. */
const SPAWN_SQL_CORES: Record<typeof prefs.exportCore, { title: string; suffix: string }> = {
	vmangos: { title: 'VMaNGOS', suffix: '' },
	'cmangos-classic': { title: 'CMaNGOS classic', suffix: '-cmangos' },
	'cmangos-tbc': { title: 'CMaNGOS TBC', suffix: '-cmangos-tbc' },
	azerothcore: { title: 'AzerothCore', suffix: '-azerothcore' },
}

/**
 * Saves the active region's spawn edits as an SQL script for the world database, without running it, for the
 * core Preferences › Publish and export › Spawn SQL for picks (#894, AzerothCore #1073, CMaNGOS TBC #1076).
 */
export function exportSpawnSql(engine: Engine) {
	if (refuseGuestExport(engine)) return
	return guarded('Export spawn SQL', async () => {
		const b = editor.regionBlock
		const { write: edits, kept } = regionSpawnEdits(engine)
		if (!b || !editor.regionMap || edits.length === 0) {
			if (kept.length) setStatus(`Nothing exported: ${leftOutNote(kept.length)}`, 8000)
			return
		}
		const res = await SpawnEditSQL(editor.regionMap, b.x, b.y, b.size, edits, prefs.exportCore)
		const core = SPAWN_SQL_CORES[prefs.exportCore] ?? SPAWN_SQL_CORES.vmangos
		const path = await SaveSQLDialog(`${editor.regionMap}-spawns${core.suffix}`)
		if (!path) return
		await WriteTextFile(path, res.sql)
		const skipped = res.skipped?.length ? ` ${res.skipped.length} ${res.skipped.length === 1 ? 'change' : 'changes'} could not be written (listed at the top of the file).` : ''
		const left = kept.length ? ` ${leftOutNote(kept.length)}` : ''
		setStatus(`Exported ${res.added + res.changed + res.deleted} spawn edits for ${core.title} to ${path}.${skipped}${left}`, 10000)
	})
}

/**
 * The painted chunks of the active region, by block chunk index (rows of TILE_CHUNKS * size chunks), in the
 * encoding the map export uses. Each tile's own chunks are mapped into the block.
 */
function regionPaint(engine: Engine, size: number) {
	const perRow = TILE_CHUNKS * size
	const out = mapToTiles(engine.exportInput())
	const tiles = out.tiles
	const block = (t: { X: number; Y: number }, chunk: number) => (t.Y * TILE_CHUNKS + Math.floor(chunk / TILE_CHUNKS)) * perRow + t.X * TILE_CHUNKS + (chunk % TILE_CHUNKS)
	return {
		notes: [
			...paintNotes(out),
			...(out.emptyChunks ? [`${countOf(out.emptyChunks, 'chunk', 'chunks')} with all textures deleted ${out.emptyChunks === 1 ? 'keeps' : 'keep'} the client's own, since only paint is written: paint over them instead`] : []),
		],
		paint: tiles.flatMap((t) => t.Paint.map((p) => ({ chunk: block(t, p.Chunk), textures: p.Textures, weights: p.Weights, effects: p.Effects, ownEffects: p.OwnEffects, flags: p.Flags, noEffect: p.NoEffect ?? undefined }))),
		// The chunk headers, by block chunk; for a map saved before it kept chunk data, only holes and shadows (#644).
		headers: tiles.flatMap((t) => (t.Headers ?? []).map((h) => ({ ...h, chunk: block(t, h.chunk) }))),
	}
}

/** A region as the compile names and builds it. */
type RegionBlock = { mapName: string; x: number; y: number; size: number }

/** The active region's edit as the region save takes it (and the Publish window's list, #959). `notes` gets what it leaves out of the paint. */
export function regionEdit(engine: Engine, region: RegionBlock, notes?: string[]) {
	const water = engine.regionLiquids()
	const { paint, headers, notes: left } = regionPaint(engine, region.size)
	notes?.push(...left.map((n) => `${n[0].toUpperCase()}${n.slice(1)}.`))
	const heights = engine.outerHeights()
	return {
		mapName: region.mapName,
		x: region.x,
		y: region.y,
		size: region.size,
		// As the map file keeps them: base64 of the float32s, a fraction of the JSON numbers' text (#531).
		heights: floatsToBase64(heights),
		objects: engine.regionObjects(),
		paint,
		headers,
		hasLiquids: true,
		liquids: water.liquids,
		partialLiquids: water.partial,
	} as vmangos.RegionEdit
}

/** The most characters of a region edit's JSON one binding call carries (inParts.ts). */
export const REGION_PART_CHARS = PART_CHARS

/** Hands a region edit to Go, whole or in parts (sendInParts). */
export const sendRegionEdit = <T>(edit: vmangos.RegionEdit, whole: (e: vmangos.RegionEdit) => Promise<T>, parts: (id: string) => Promise<T>) => sendInParts('region', edit, whole, parts)

/** SaveRegion, in parts for an edit too large for one call. */
export const saveRegion = (edit: vmangos.RegionEdit) => sendRegionEdit(edit, SaveRegion, SaveRegionParts)

/** RegionPending, in parts for an edit too large for one call. */
export const regionPending = (edit: vmangos.RegionEdit) => sendRegionEdit(edit, RegionPending, RegionPendingParts)

/** The region's name in the status lines: "Azeroth 32_59". */
export const regionName = (r: RegionBlock) => `${r.mapName} ${r.x}_${r.y}`

/**
 * Whether the active region has edits the client's patch lacks (ground, paint, models, water; not
 * spawns): its fingerprint against the one taken when it was opened or last compiled, or, for a
 * region opened from a file, which has none, the Go side's build against the patch. That answer is
 * kept on the document (`MapDocument.pending`) and reused until the history moves to a state with
 * another fingerprint, since the build serialises and rebuilds the whole block (#531).
 */
export async function regionUncompiled(engine: Engine): Promise<boolean> {
	const region = engine.activeRegion()
	if (!region) return false
	const d = engine.activeDocument()
	// What the client's layers read late would add is no edit. A failed read is the write's to report.
	await engine.clientLayers()
	if (engine.activeDocument() !== d) return regionUncompiled(engine)
	if (d.compiled.key !== null) return d.history.changes !== d.compiled.changes && engine.regionKey() !== d.compiled.key
	let key: string | undefined
	const keyNow = () => (key ??= engine.regionKey())
	const changes = d.history.changes
	const cached = cachedPending(d.pending, changes, keyNow)
	if (cached !== null) return cached > 0
	// Taken before the call, so an edit made while it runs is not credited with its answer.
	const k = keyNow()
	const { files } = await regionPending(regionEdit(engine, region))
	d.pending = { key: k, changes, files }
	return files > 0
}

/** What writing a region to the client did. */
export type ClientWrite = {
	/** What was written where, in a sentence or two. */
	note: string
	/** The tiles it changed ("x_y"), those beside the region included; none when the patch had them all. */
	tiles: string[]
	/** The map's ID in the client's Map.dbc, -1 for a folder it lacks. */
	mapId: number
	/** The server's map data was up to date with the patch before this write, so only `tiles` are behind now. */
	tilesCurrent: boolean
	/** The files wait for the game to close. */
	waiting: boolean
}

/**
 * Writes the active region back into the client's patch, into the tiles it was opened from: only the tiles
 * that differ from the patch's copies, less those unticked in the Publish window (#960).
 */
export async function writeClient(engine: Engine, region: RegionBlock): Promise<ClientWrite> {
	const name = regionName(region)
	const d = engine.activeDocument()
	const unread = await engine.clientLayers()
	if (unread) throw new Error(`the baked shadows and vertex colours the client has of ${name} could not be read, and writing it without them would lose those of an earlier publish: ${unread}`)
	// Another tab may have been opened while they were read.
	engine.switchDocument(d.id)
	if (engine.activeDocument() !== d) throw new Error(`${name} was closed before it was written`)
	const compiled = { key: engine.regionKey(), changes: d.history.changes }
	const skip = skippedTiles(d.leftOut)
	const paintLeft: string[] = []
	const res = await saveRegion({ ...regionEdit(engine, region, paintLeft), skip })
	const left = res.skipped ?? []
	if (left.length) {
		// The patch still lacks the left-out tiles' edits: whether it does is asked of the Go side again.
		d.compiled = { key: null, changes: -1 }
		d.pending = null
	} else {
		// The patch now holds what the map held when the write started.
		d.compiled = compiled
	}
	const out = { tiles: res.changedTiles ?? [], mapId: res.mapId, tilesCurrent: !!res.tilesCurrent, waiting: !!res.waiting }
	const leftTiles = left.length ? ` ${countOf(left.length, 'changed tile was', 'changed tiles were')} left out (unticked in the Publish window) and still ${left.length === 1 ? 'waits' : 'wait'}.` : ''
	if (!res.patch) return { ...out, note: `${left.length ? `Nothing of ${name} was written to the client.` : `The client already had ${name} as it is here.`}${leftTiles}` }
	// The block's tiles left out are not unchanged.
	const leftIn = left.filter((t) => {
		const [x, y] = t.split('_').map(Number)
		return x >= region.x && x < region.x + region.size && y >= region.y && y < region.y + region.size
	}).length
	const unchanged = res.tiles - res.changed - leftIn
	// Tiles outside the block that list a model by its edge are written too (#647).
	const outside = res.outside ? `, and ${res.outside} ${res.outside === 1 ? 'tile' : 'tiles'} beside it for the models and the light along its edge` : ''
	// A running game holds the patch: the files wait for it to close, since Meld never closes it (#661).
	const verb = res.waiting ? 'Compiled' : 'Wrote'
	const wrote = res.building
		? `${verb} ${region.mapName}'s building (its WDT) for ${res.patch}.`
		: `${verb} ${res.changed} of ${res.tiles} tiles of ${name} for the client (${res.patch})${unchanged ? `, ${unchanged} unchanged` : ''}${outside}.`
	return { ...out, note: [wrote, ...paintLeft].join(' ') + leftTiles + applyNote(res) }
}

/** The region's tiles, "x_y". */
export function regionTiles(region: RegionBlock): string[] {
	const tiles: string[] = []
	for (let j = 0; j < region.size; j++) for (let i = 0; i < region.size; i++) tiles.push(`${region.x + i}_${region.y + j}`)
	return tiles
}

/** The server cores whose map data Meld rebuilds, as Go names them (PublishPlaces). */
export type ServerCore = 'vmangos' | 'cmangos-classic' | 'azerothcore'

/** Ends the wait of the rebuild running, by Go's word for it ('' when it went through); null when none runs. */
let rebuildDone: ((error: string) => void) | null = null
let rebuildLine: (line: string) => void = () => {}
let listening = false

/**
 * Rebuilds the server's map data of map `mapId` from the client's patch with that server's own extractors,
 * once the game is closed and the world server stopped, and waits for it to end: `tiles` ("x_y") are the
 * ones whose movement maps are built again, none for the whole map (VMaNGOS extracts only them too; CMaNGOS's
 * tools take no filter and do every map). `onLine` gets each line of progress. Throws when it failed.
 */
export async function rebuildServerMaps(core: ServerCore, mapId: number, tiles: string[], onLine: (line: string) => void) {
	if (rebuildDone) throw new Error("the server's map data is still being rebuilt")
	if (!listening) {
		listening = true
		EventsOn('servermaps:log', (line: string) => rebuildLine(line))
		EventsOn('servermaps:done', (error: string) => rebuildDone?.(error ?? ''))
	}
	rebuildLine = onLine
	const ended = new Promise<string>((resolve) => (rebuildDone = resolve))
	try {
		if (core === 'azerothcore') await UpdateAzerothCoreServer(mapId, tiles)
		else if (core === 'cmangos-classic') await UpdateCMaNGOSServer(mapId)
		else await UpdateRegionServer(mapId, tiles)
		const error = await ended
		if (error) throw new Error(error)
	} finally {
		rebuildDone = null
		rebuildLine = () => {}
	}
}
