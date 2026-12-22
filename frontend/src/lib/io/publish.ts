// A map made for the client (File › New World): what a publish of it sends, and that publish.
import { PublishAzerothCoreMap, PublishCMaNGOSMap, PublishVmangosMap } from '../wails/App'
import type { Engine } from '../engine/Engine'
import { mapToTiles, type ExportObject } from './vmangosExport'
import { TILE_SIZE, teleportCommand, wmoOnlyTiles } from './portCoords'
import { maskBytes } from '../terrain/tileMask'
import { TILE_CELLS } from '../wow/format'
import { vmangos } from '../wails/models'
import { EventsOn } from '../wails/runtime'
import type { ServerCore } from './compile'

/** What Publish sends for the active map: its spec, the notes on what it leaves out, and the `.go` line to its start. */
export type PublishInput = { spec: vmangos.MapSpec; dir: string; notes: string[]; go: string }

/**
 * Builds the spec Publish sends for the active map made for the client, or says (as a status line) why it
 * can't: the map isn't one, or a WMO-only map lacks its building. The Publish window lists the same (#959).
 */
export function publishInput(engine: Engine): PublishInput | string {
	const ref = engine.activeVmangos()
	if (!ref) return 'Only a map made for the client publishes this way. Make one with File › New World…'
	const input = engine.exportInput()
	// The map's place on the client's grid and the tiles of its square it leaves out (#46).
	const n = input.size / TILE_CELLS
	const present = maskBytes(ref.tiles, n)
	const tx0 = ref.tileX ?? 0
	const ty0 = ref.tileY ?? 0
	const out = mapToTiles(input, { x: tx0, y: ty0, present })
	const notes: string[] = []
	if (out.colorChunks) notes.push(`${out.colorChunks} chunks painted with a colour were left out`)
	if (out.outside) notes.push(`${out.outside} models outside the map were left out`)
	// A WMO-only map is its first building: the WDT places it, and the map has no tiles.
	let global: ExportObject | undefined
	if (ref.info?.wmoOnly) {
		global = input.objects.find((o) => o.type.startsWith('wmo:'))
		if (!global) return 'A WMO-only map needs a building (a WMO) on it: place one first, or untick WMO-only in Map Properties.'
		out.tiles = []
	}
	// A WMO-only map's building goes to the world's middle (#272), so the line points there, a little
	// over its origin; another map's points at the middle of its first tile, over the ground or the sea.
	let go: string
	const at = global && wmoOnlyTiles(global)
	if (global && at) go = teleportCommand({ x: global.x, y: global.y + 2, z: global.z }, ref.mapId, at.x, at.y)
	else {
		const first = present ? Math.max(0, present.indexOf(1)) : 0
		const x = ((first % n) + 0.5) * TILE_SIZE
		const z = (Math.floor(first / n) + 0.5) * TILE_SIZE
		const y = Math.max(engine.terrain.heightAt(x, z), input.waterEnabled ? input.waterLevel : -Infinity) + 10
		go = teleportCommand({ x, y, z }, ref.mapId, tx0, ty0)
	}
	const spec = {
		Dir: ref.dir,
		MapID: ref.mapId,
		Tiles: out.tiles,
		Water: input.waterEnabled,
		WaterLevel: input.waterLevel,
		Info: ref.info,
		Global: global ? { Type: global.type, X: global.x, Y: global.y, Z: global.z, RotY: global.rotY, TiltX: global.tiltX ?? 0, TiltZ: global.tiltZ ?? 0, Scale: global.scale } : undefined,
	} as vmangos.MapSpec
	return { spec, dir: ref.dir, notes, go }
}

/** Ends the wait of the publish running, by Go's word for it ('' when it went through); null when none runs. */
let publishDone: ((error: string) => void) | null = null
let publishLine: (line: string) => void = () => {}
let listening = false

/**
 * Publishes a map made for the client, all in one: written into the client's patch, given its row in the
 * world database (a dungeon's instance_template row for AzerothCore, map_template for VMaNGOS; CMaNGOS's
 * goes into an SQL file to import, whose path is returned) and the server's map data of it extracted, once
 * the game is closed and the world server stopped. `onLine` gets each line of progress. Throws when it failed.
 */
export async function publishMadeMap(core: ServerCore, spec: vmangos.MapSpec, onLine: (line: string) => void): Promise<string> {
	if (publishDone) throw new Error('a map is still being published')
	if (!listening) {
		listening = true
		EventsOn('publish:log', (line: string) => publishLine(line))
		EventsOn('publish:done', (error: string) => publishDone?.(error ?? ''))
	}
	publishLine = onLine
	const ended = new Promise<string>((resolve) => (publishDone = resolve))
	try {
		let sql = ''
		if (core === 'azerothcore') await PublishAzerothCoreMap(spec)
		else if (core === 'cmangos-classic') sql = await PublishCMaNGOSMap(spec)
		else await PublishVmangosMap(spec)
		const error = await ended
		if (error) throw new Error(error)
		return sql
	} finally {
		publishDone = null
		publishLine = () => {}
	}
}
