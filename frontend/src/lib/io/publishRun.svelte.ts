// A publish of the active map, step by step, and the history of them. `runPublish` writes the places the
// Publish window ticked (the map file, the client's patch, the world database, the server's map data) in
// the order they build on each other, records what it replaces (BeginPublish, EndPublish) and keeps its
// progress in `publishRun`, which the window shows; the window may be closed meanwhile. `undoPublish` puts
// a publish's old state back in the game and hands its edits back to the editor as unpublished ones.
import { BeginPublish, EndPublish, PublishRunning, RedoPublish, RegionMapID, TakeOutEverything, UndoPublish } from '../wails/App'
import type { main } from '../wails/models'
import type { Engine } from '../engine/Engine'
import type { SavedSpawns } from '../world/SpawnLayer'
import { refuseGuestExport } from '../session/shared.svelte'
import { editor, prefs, setStatus, ui } from '../state/editor.svelte'
import { savingDetail, startSaving } from '../state/saving'
import { hasBackend } from './backend'
import { rebuildServerMaps, regionName, regionTiles, regionUncompiled, writeClient, writeSpawns, type ServerCore } from './compile'
import { saveMap } from './mapio'
import { publishInput, publishMadeMap } from './publish'
import { movementMapsLeft, progressOf, rebuildTiles } from './publishPlan'

/** The places a publish writes. */
export type PublishTargets = { file: boolean; client: boolean; database: boolean; server: boolean }

/** A place's part of the publish running: 'made' is a made map's one step over the client, the database and the server. */
export type StepId = 'file' | 'check' | 'client' | 'database' | 'server' | 'made'

export type PublishStep = {
	id: StepId
	label: string
	state: 'waiting' | 'running' | 'done' | 'failed' | 'skipped'
	/** The latest line of progress, or what the step did. */
	detail: string
	/** How far it is, where its tool says ("tile 3 of 12"); of 0 when it does not. */
	done: number
	of: number
}

/** The publish running, or the last one that ran, for the Publish window. */
export const publishRun = $state({
	running: false,
	/** Stop was pressed: the publish ends after the step running now. */
	stopping: false,
	/** What is published, '' before the first publish of the session. */
	title: '',
	steps: [] as PublishStep[],
	/** Every line of progress, for the log. */
	log: [] as string[],
	started: 0,
	ended: 0,
	/** Why it failed; '' while it runs and when it went through. */
	error: '',
	/** What is left for the author to do before the game shows it, in sentences. */
	next: [] as string[],
	/** The `.go` command to a made map's start, '' for another publish. */
	go: '',
	/** The publish as the history has it, null when it changed nothing (or none has ended). */
	summary: null as main.PublishSummary | null,
	/** That publish was undone since. */
	undone: false,
})

const LABELS: Record<StepId, string> = {
	file: 'Save the map file',
	check: 'Check the map',
	client: 'Write the client patch',
	database: 'Write the spawns to the world database',
	server: "Rebuild the server's map data",
	made: 'Write the client, the world database and the server',
}

/** The edits a publish of this session took, by the publish's ID, to hand back when it is undone. */
const taken = new Map<string, { doc: number; was: SavedSpawns }>()

class Stopped extends Error {}

function log(line: string) {
	publishRun.log.push(line)
	savingDetail(line)
}

/** Runs step `id`, whose work returns what it did in a sentence. */
async function step(id: StepId, work: (line: (text: string) => void) => Promise<string>) {
	const s = publishRun.steps.find((x) => x.id === id)
	if (!s) return
	if (publishRun.stopping) throw new Stopped()
	s.state = 'running'
	log(`${s.label}…`)
	const left: string[] = []
	try {
		const did = await work((text) => {
			const p = progressOf(text)
			s.detail = text
			s.done = p?.done ?? 0
			s.of = p?.of ?? 0
			if (movementMapsLeft(text)) left.push(text)
			log(text)
		})
		s.detail = [did, ...left].join(' ')
		s.state = 'done'
		s.done = s.of
		if (did) log(did)
	} catch (err) {
		s.state = 'failed'
		s.detail = message(err)
		throw err
	}
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** Asks the publish running to end after the step it is at: nothing is cut off half way. */
export function stopPublish() {
	if (publishRun.running) publishRun.stopping = true
}

/**
 * Publishes the active map to the places `t` ticks, on the server `core` names (PublishPlaces). Returns
 * whether everything went through; what did not is in `publishRun`. A publish that fails keeps what it had
 * written, recorded, so it can be undone.
 */
export async function runPublish(engine: Engine, t: PublishTargets, core: ServerCore): Promise<boolean> {
	if (!hasBackend() || publishRun.running || ui.busy || refuseGuestExport(engine)) return false
	const region = engine.activeRegion()
	const made = region ? null : engine.activeVmangos()
	if (!region && !made) return false
	const title = region ? regionName(region) : made!.dir
	const ids: StepId[] = []
	if (t.file) ids.push('file')
	if (prefs.checkBeforeCompile && (t.client || made)) ids.push('check')
	if (made) ids.push('made')
	else ids.push(...(['client', 'database', 'server'] as const).filter((id) => t[id]))
	Object.assign(publishRun, {
		running: true,
		stopping: false,
		title,
		steps: ids.map((id) => ({ id, label: LABELS[id], state: 'waiting', detail: '', done: 0, of: 0 }) satisfies PublishStep),
		log: [],
		started: Date.now(),
		ended: 0,
		error: '',
		next: [],
		go: '',
		summary: null,
		undone: false,
	})
	const endSaving = startSaving(`Publishing ${title}`)
	let recorded = false
	let was: SavedSpawns | null = null
	const doc = engine.activeDocumentId()
	// The steps read the active tab, which the author may have changed while the last one ran.
	const toMap = () => {
		if (!engine.documents.some((d) => d.id === doc)) throw new Error('the map was closed')
		engine.switchDocument(doc)
	}
	// The database and the server's map data were written, which the world server reads at its start only.
	let world = false
	try {
		await step('file', async () => {
			if (!(await saveMap(engine))) throw new Error('the map file was not saved, so nothing was published')
			return `Saved ${editor.filePath}.`
		})
		// The map is read from here on; the server's rebuild after it leaves the editor free.
		ui.busy = true
		await step('check', async () => {
			toMap()
			// The World data group's errors (#951) are the database's templates, which a publish doesn't write.
			const errors = (await engine.checkMap()).findings.filter((f) => f.severity === 'error' && f.group !== 'world').length
			if (!errors) return 'No errors.'
			ui.checkMap = true
			throw new Error(`the map check found ${errors} ${errors === 1 ? 'error' : 'errors'}: fix ${errors === 1 ? 'it' : 'them'}, or turn off Check the map before publishing in Edit › Preferences › Publish and export`)
		})
		await BeginPublish(title, core)
		recorded = true
		if (made) {
			await step('made', async (line) => {
				toMap()
				const p = publishInput(engine)
				if (typeof p === 'string') throw new Error(p)
				publishRun.go = p.go
				const running = publishMadeMap(core, p.spec, line)
				ui.busy = false
				const sql = await running
				world = true
				if (sql) publishRun.next.push(`Import ${sql} into the CMaNGOS world database: it holds the map's instance_template row.`)
				return [`Published ${p.dir}.`, ...p.notes.map((n) => `${n[0].toUpperCase()}${n.slice(1)}.`)].join(' ')
			})
		} else if (region) {
			let wrote: Awaited<ReturnType<typeof writeClient>> | null = null
			await step('client', async () => {
				toMap()
				wrote = await writeClient(engine, region)
				return wrote.note
			})
			await step('database', async () => {
				toMap()
				const saved = await writeSpawns(engine)
				was = saved.was
				world ||= saved.wrote
				return saved.note || 'No spawn edits to write.'
			})
			await step('server', async (line) => {
				// It is built from the patch, which must hold the region's edits.
				if (!wrote) toMap()
				if (!wrote && (await regionUncompiled(engine))) throw new Error("the client patch lacks some of the map's edits, and the server's map data is built from it: tick the game client too")
				const mapId = await RegionMapID(region.mapName).catch(() => -1)
				if (mapId < 0) throw new Error(`the client's Map.dbc has no row for ${region.mapName}, so the server has no such map to rebuild`)
				const running = rebuildServerMaps(core, mapId, rebuildTiles(core, wrote, regionTiles(region)), line)
				ui.busy = false
				await running
				world = true
				return "The server's map data is rebuilt."
			})
		}
	} catch (err) {
		if (err instanceof Stopped) publishRun.error = 'Stopped: the steps after it were not run.'
		else {
			console.error(err)
			publishRun.error = message(err)
		}
		for (const s of publishRun.steps) if (s.state === 'waiting') s.state = 'skipped'
	} finally {
		ui.busy = false
		endSaving()
	}
	if (recorded) {
		try {
			const summary = await EndPublish(publishRun.error)
			if (summary.id) {
				publishRun.summary = summary
				if (was) taken.set(summary.id, { doc, was })
			}
		} catch (err) {
			publishRun.error ||= `the publish went through, but the history could not keep it: ${message(err)}`
		}
	}
	publishRun.next.push(...(await toDo(core, world)))
	publishRun.ended = Date.now()
	publishRun.running = false
	if (publishRun.error) setStatus(`Publishing ${title} stopped: ${publishRun.error}`, 0)
	else setStatus([publishRun.summary ? `Published ${title}.` : `Everything was already in the game: ${title} was left as it is.`, ...publishRun.next].join(' '), 15000)
	return !publishRun.error
}

/** What the author does for the game to show the publish: Meld starts and closes nothing (#661). */
async function toDo(core: ServerCore, world: boolean): Promise<string[]> {
	const s = publishRun.summary
	if (!s) return []
	const r = await PublishRunning(core).catch(() => null)
	const out: string[] = []
	if (world && s.rows + s.server > 0) out.push(r?.world ? 'Restart the world server: it reads this at start.' : 'Start the world server.')
	if (s.client > 0 && r?.game) out.push('Restart the game: it reads its files at start.')
	return out
}

/** Tells the editor that the publishes `ids` were undone: their edits wait again. Returns a note for the author, or ''. */
function handBack(engine: Engine | null, ids: readonly string[]): string {
	if (!engine) return ''
	const spawns = ids.flatMap((id) => {
		const t = taken.get(id)
		taken.delete(id)
		return t ? [t] : []
	})
	const stale = engine.publishTurned(spawns)
	return stale.length ? `${stale.join(', ')}: close and open the tab again to see the spawns the world database has now.` : ''
}

/**
 * Undoes the publish `id` in the game (`newerToo` and `anyway` as Go's UndoPublish takes them). The report
 * says what it needs an answer to first, when it did nothing; `note` is for the author when it did.
 */
export async function undoPublish(engine: Engine | null, id: string, newerToo = false, anyway = false): Promise<{ report: main.UndoReport; note: string }> {
	const report = await UndoPublish(id, newerToo, anyway)
	if (report.undone.includes(publishRun.summary?.id ?? '')) publishRun.undone = true
	return { report, note: report.undone.length ? handBack(engine, report.undone) : '' }
}

/** Puts an undone publish back into the game; returns a note for the author, or ''. */
export async function redoPublish(engine: Engine | null, id: string): Promise<string> {
	await RedoPublish(id)
	if (publishRun.summary?.id === id) publishRun.undone = false
	return handBack(engine, [])
}

/** Takes everything of Meld's out of the game; returns a note for the author, or ''. */
export async function takeOutEverything(engine: Engine | null): Promise<string> {
	await TakeOutEverything()
	publishRun.undone = !!publishRun.summary
	return handBack(engine, [...taken.keys()])
}
