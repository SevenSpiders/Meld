// What the Publish window ticks and says before a publish, worked out from what would change
// (io/changes.ts) and where it goes (Go's PublishPlaces), with no state of its own, so a Bun test can
// check it.
import type { main, vmangos } from '../wails/models'
import type { ServerCore } from './compile'

/** The places a publish can write, in the order it writes them. */
export type PlaceId = 'file' | 'client' | 'database' | 'server'

/** Why a place takes nothing now, and whether it should be ticked when the window opens. */
export type PlacePlan = { tick: boolean; off: string }

export type PlanInput = {
	places: main.PublishPlaces
	/** The client files and spawn edits that wait, less the unticked ones. */
	files: readonly vmangos.FileChange[]
	spawns: number
	/** A map made for the client is written whole: the client, the database and the server together. */
	made: boolean
	/** The map has a file already, and unsaved changes. */
	filePath: string
	dirty: boolean
	/** Edit › Preferences: the author wants the server's map data rebuilt with the client. */
	wantServer: boolean
}

/** Whether a client file changes the ground a server's map data is built from. */
export const isGround = (f: vmangos.FileChange) => f.group === 'tile' || f.group === 'wdt' || f.group === 'dbc'

/** What each place's tick starts at, and why a place is off. */
export function planPlaces(p: PlanInput): Record<PlaceId, PlacePlan> {
	const { places } = p
	const client = { off: places.clientError, tick: !places.clientError && (p.made || p.files.length > 0) }
	const database = { off: places.databaseError, tick: !places.databaseError && (p.made || p.spawns > 0) }
	const server = { off: places.serverError, tick: !places.serverError && (p.made || (p.wantServer && (places.serverBehind || p.files.some(isGround)))) }
	// A made map needs all three; CMaNGOS's row goes into an SQL file, so its database is never written.
	if (p.made) {
		const off = client.off || server.off || (places.core === 'cmangos-classic' ? '' : database.off)
		for (const x of [client, server]) Object.assign(x, { off: x.off || off, tick: !off })
		database.tick = !off && !database.off
	}
	return { file: { off: '', tick: !!p.filePath && p.dirty }, client, database, server }
}

/** Something that stops a publish of the ticked places, or that the author should know first. */
export type Check = { level: 'ok' | 'warn' | 'stop'; text: string }

export type CheckInput = {
	places: main.PublishPlaces
	running: main.PublishRunning
	ticks: Record<PlaceId, boolean>
	/** The region's edits that wait for the client patch while its tick is off. */
	clientLacks: boolean
}

/** The checks shown over the Publish button, the ones that stop it first. */
export function planChecks({ places, running, ticks, clientLacks }: CheckInput): Check[] {
	const out: Check[] = []
	if (ticks.client || ticks.server) {
		if (running.gameHolds) out.push({ level: 'stop', text: 'The game is running and holds the client patch open. Close it to publish.' })
		else if (running.game && ticks.client) out.push({ level: 'warn', text: 'The game is running. It shows the new files after a restart.' })
		else out.push({ level: 'ok', text: 'The game is closed.' })
	}
	if (ticks.server) {
		if (running.busy) out.push({ level: 'stop', text: "The server's map data is being rebuilt. Wait for that to finish." })
		if (running.world) out.push({ level: 'stop', text: 'The world server is running and holds its map data open. Stop it to rebuild the map data.' })
		else out.push({ level: 'ok', text: 'The world server is stopped.' })
		if (clientLacks && !ticks.client) out.push({ level: 'stop', text: "The server's map data is built from the client patch, which lacks these edits. Tick the game client too." })
		if (places.backup && !places.backedUp) out.push({ level: 'ok', text: `First publish to this server: its own files are copied to ${places.backup} before they are replaced.` })
	} else if (ticks.database && running.world) out.push({ level: 'warn', text: 'The world server is running. It shows the spawns after a restart.' })
	if (!ticks.server && ticks.client && !places.serverError) out.push({ level: 'warn', text: "The server keeps the old ground: characters walk on it until the server's map data is rebuilt." })
	const order = { stop: 0, warn: 1, ok: 2 }
	return out.sort((a, b) => order[a.level] - order[b.level])
}

/** How far a tool's line says it is ("Building movement maps: tile 30_21 (3 of 12)…"), or null. */
export function progressOf(line: string): { done: number; of: number } | null {
	const m = /\((\d+) of (\d+)\)/.exec(line)
	return m ? { done: Number(m[1]), of: Number(m[2]) } : null
}

/**
 * The tiles the server's map data is rebuilt for: the ones just written to the client when the server had
 * the rest, else the region's. VMaNGOS extracts only the tiles named, so while its map may be behind in
 * others it gets none, which means the whole map; AzerothCore always extracts the whole map, and the tiles
 * are the ones whose movement maps are built.
 */
export function rebuildTiles(core: ServerCore, wrote: { tiles: string[]; tilesCurrent: boolean } | null, region: string[]): string[] {
	if (!wrote || !wrote.tiles.length) return region
	if (core === 'azerothcore') return [...new Set([...region, ...wrote.tiles])]
	return wrote.tilesCurrent ? wrote.tiles : []
}

/** The end of a path that names the place, with the whole path left for a tooltip. */
export function shortPath(path: string, parts = 3): string {
	const all = path.split(/[\\/]/).filter(Boolean)
	const sep = path.includes('\\') ? '\\' : '/'
	return all.length <= parts ? path : `…${sep}${all.slice(-parts).join(sep)}`
}

/** Bytes as the history shows them: "812 KB", "4.1 MB". */
export function sizeText(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`
	if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
	const mb = bytes / (1024 * 1024)
	return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`
}

/** A publish's time, short: today's by the clock, others by the day too. */
export function whenText(time: string, now = new Date()): string {
	const d = new Date(time)
	const clock = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
	return d.toDateString() === now.toDateString() ? `Today ${clock}` : `${d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })} ${clock}`
}

/** What a publish changed, in words: "3 client files, 2 server files, 4 rows". */
export function countsText(s: { client: number; server: number; rows: number }): string {
	const n = (k: number, one: string, many: string) => (k ? [`${k} ${k === 1 ? one : many}`] : [])
	return [...n(s.client, 'client file', 'client files'), ...n(s.server, 'server file', 'server files'), ...n(s.rows, 'database row', 'database rows')].join(', ') || 'nothing'
}

/**
 * Whether a server rebuild's line says that it left the movement maps (some or all) undone. The rebuild goes
 * through without them, so its step has to say it: creatures there stand still, or walk the old ground.
 */
export const movementMapsLeft = (line: string) => /movement maps\b.*(not built|left as they were|keep their old state|are missing)/i.test(line)
