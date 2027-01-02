// The menu bar's menus (#584), built from a plain context so a Bun test can check them without the live
// app: MenuBar.svelte calls `buildMenus` inside a `$derived`, handing it the reactive `ui`, `editor` and
// `prefs` (the derived then tracks what the build reads) and the actions, which stay in the component
// since they reach the Engine, the Go bindings and the dialogs. Nothing here imports those modules: the
// io functions come in through `MenuIo` and are imported here as types only.
import type { Engine } from '../engine/Engine'
import type { ProjectInfo, editor as editorState, prefs as prefsState, ui as uiState } from '../state/editor.svelte'
import type { CameraView } from './cameraView'
import type { BenchKind } from '../bench/benchMaps'
import { GUEST_EXPORT_REASON, GUEST_REPLACE_REASON } from '../session/peers'
import type * as compileIo from '../io/compile'
import type * as gameIo from '../io/game'
import type * as externalIo from '../io/external'
import type * as imagesIo from '../io/images'
import type * as listsIo from '../io/lists'
import type * as blenderIo from '../io/blender'
import type * as mapIo from '../io/mapio'
import type * as regionIo from '../io/region'
import type * as prefabIo from '../io/prefabFiles'
import type * as sceneIo from '../io/scene'
import type * as sessionIo from '../session/shared.svelte'
import type * as benchIo from '../bench/benchMaps'
import type * as doodadBrushIo from '../tools/DoodadBrushTool'
import { serverControls, serverHeader } from '../io/serverMenu'
import { growableSides, type Side } from '../io/regionGrow'
import { GRAPHICS_PRESETS, applyPreset, presetOf } from '../state/graphicsPresets'
import { keysOf, type CommandId } from './commands'

/** A row of a menu. `title` is its tooltip: what the label leaves out, or why the item is off. */
export type MenuItem =
	| { kind: 'action'; label: string; title?: string; shortcut?: string; disabled?: boolean; run: () => unknown }
	| { kind: 'check'; label: string; title?: string; shortcut?: string; checked: boolean; toggle: () => void }
	| { kind: 'radio'; label: string; title?: string; shortcut?: string; checked: boolean; select: () => void }
	/** A drawer: a second menu beside this one, one level deep. Its label names it in its menu; `value` says what is picked in it. */
	| { kind: 'sub'; label: string; title?: string; value?: string; items: MenuItem[] }
	| { kind: 'header'; label: string }
	| { kind: 'sep' }

export interface Menu {
	name: string
	items: MenuItem[]
}

/** The functions of lib/io (and the tools) the menus call: MenuBar passes the real ones, a test stand-ins. */
export interface MenuIo {
	exportSpawnSql: typeof compileIo.exportSpawnSql
	launchGame: typeof gameIo.launchGame
	playHere: typeof gameIo.playHere
	exportPortCoords: typeof gameIo.exportPortCoords
	controlServer: typeof gameIo.controlServer
	chooseExternalDatabase: typeof externalIo.chooseExternalDatabase
	disconnectExternal: typeof externalIo.disconnectExternal
	exportAlphamap: typeof imagesIo.exportAlphamap
	importAlphamap: typeof imagesIo.importAlphamap
	exportHeightmap: typeof imagesIo.exportHeightmap
	exportNormalMap: typeof imagesIo.exportNormalMap
	writeMinimapTiles: typeof imagesIo.writeMinimapTiles
	exportDoodadBrush: typeof listsIo.exportDoodadBrush
	exportObjectList: typeof listsIo.exportObjectList
	importDoodadBrushes: typeof listsIo.importDoodadBrushes
	importObjectList: typeof listsIo.importObjectList
	importModelFile: typeof blenderIo.importModelFile
	requestRevert: typeof mapIo.requestRevert
	editWorldHere: typeof regionIo.editWorldHere
	extendRegion: typeof regionIo.extendRegion
	openWorldView: typeof regionIo.openWorldView
	restoreClientPaint: typeof regionIo.restoreClientPaint
	saveSelectionAsPrefab: typeof prefabIo.saveSelectionAsPrefab
	copyPerfReport: typeof sceneIo.copyPerfReport
	copyScene: typeof sceneIo.copyScene
	pasteScene: typeof sceneIo.pasteScene
	openBenchMap: typeof benchIo.openBenchMap
	leaveSession: typeof sessionIo.leaveSession
	activeDoodadBrush: typeof doodadBrushIo.activeDoodadBrush
}

/** What the menus do beyond writing `ui`, `editor` and `prefs`. */
export interface MenuActions {
	/** Runs a command of the shortcut table (lib/ui/runCommand), so an item and its key do the same (#583). */
	command(id: CommandId): unknown
	/** The engine, or null before it starts. */
	engine(): Engine | null
	switchProject(p: ProjectInfo): unknown
	exit(): void
	setCameraView(v: CameraView): void
	setStatus(text: string, ms: number): void
	io: MenuIo
}

/** A world event the open region's spawns belong to, with how many spawns are in it. */
export interface RegionEvent {
	id: number
	n: number
	name: string
}

export interface MenuContext {
	ui: typeof uiState
	editor: typeof editorState
	prefs: typeof prefsState
	/** Whether the Go side answers (the desktop app or the dev page's server), `hasBackend()`. */
	backend: boolean
	/** Whether the client is open (`wow.loaded`). */
	wowLoaded: boolean
	events: RegionEvent[]
	/** This Meld's part in a shared session (#1000): 'host', 'guest' or ''. */
	sessionRole: '' | 'host' | 'guest'
	/** The active tab is the session's map and this Meld a guest: the writes into the client and server are the host's (#1005). */
	sessionGuestMap: boolean
	cameraView: CameraView
	cameraViews: ReadonlyArray<{ id: CameraView; label: string }>
	benchMaps: ReadonlyArray<{ kind: BenchKind; label: string }>
	benchScales: ReadonlyArray<readonly [string, number]>
	act: MenuActions
}

/** The events `spawns` belong to (a negative ID is the event's end), with their spawn counts, sorted by name. */
export function regionEvents(spawns: ReadonlyArray<{ events?: number[] | null }>, names: ReadonlyMap<number, string>): RegionEvent[] {
	const counts = new Map<number, number>()
	for (const s of spawns) for (const e of s.events ?? []) counts.set(Math.abs(e), (counts.get(Math.abs(e)) ?? 0) + 1)
	return [...counts].map(([id, n]) => ({ id, n, name: names.get(id) ?? `Event ${id}` })).sort((a, b) => a.name.localeCompare(b.name))
}

/** The sides a region can grow toward, for File › Grow Region. */
const SIDES: Array<[Side, string]> = [
	['n', 'North'],
	['e', 'East'],
	['s', 'South'],
	['w', 'West'],
]

/** The climb view's steepest walkable slopes, in degrees: 49 is Noggit Red's default. */
const CLIMB_ANGLES = [40, 45, 49, 55, 60]

/** The command of each camera view, for its shortcut text. */
const VIEW_COMMAND: Record<CameraView, CommandId> = { orbit: 'orbitView', flying: 'flyingView', walking: 'walkingView', character: 'characterView', topDown: 'topDown' }

const radios = <T>(options: ReadonlyArray<readonly [string, T]>, get: () => T, set: (v: T) => void): MenuItem[] => options.map(([label, v]) => ({ kind: 'radio', label, checked: get() === v, select: () => set(v) }))

/** The disabled state and tooltip of an item that writes into the client or server: off with the reason for a guest in the session's map (#1005). */
function hostOnly(ctx: MenuContext, off: boolean): { disabled: boolean; title?: string } {
	return ctx.sessionGuestMap ? { disabled: true, title: GUEST_EXPORT_REASON } : { disabled: off }
}

/** Shared Session's items: host or join outside a session, the code and End for the host, Leave for a guest. */
function sessionItems(role: MenuContext['sessionRole'], backend: boolean, looking: boolean, ui: MenuContext['ui'], leave: () => void): MenuItem[] {
	if (role === 'host')
		return [
			{ kind: 'action', label: 'Session Code and Addresses…', run: () => (ui.dialog = 'hostSession') },
			{ kind: 'action', label: 'End Session', run: leave },
		]
	if (role === 'guest') return [{ kind: 'action', label: 'Leave Session', run: leave }]
	return [
		// A world view has no map of its own to share.
		{ kind: 'action', label: 'Host Session…', disabled: !backend || looking, run: () => (ui.dialog = 'hostSession') },
		{ kind: 'action', label: 'Join Session…', disabled: !backend, run: () => (ui.dialog = 'joinSession') },
	]
}

/** The label of the option `value` holds, for a drawer's row to say what is picked in it. */
const nameOf = <T>(options: ReadonlyArray<readonly [string, T]>, value: T): string | undefined => options.find(([, v]) => v === value)?.[0]

/** An hour of the day (0 to 24) as a clock shows it. */
function clock(hour: number): string {
	const min = Math.round((((hour % 24) + 24) % 24) * 60) % 1440
	return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`
}

const WEATHERS = [
	['Clear', 'clear'],
	['Rain', 'rain'],
	['Snow', 'snow'],
	['Sandstorm', 'sand'],
] as const

const TIMES = [
	['Dawn', 6.3],
	['Day', 13],
	['Dusk', 17.7],
	['Night', 23.5],
] as const

/**
 * The menus. A menu holds what is used while editing; what belongs together and is used less sits in a
 * drawer (`sub`) of it, one level deep, so every menu and drawer is short enough to fit the screen (#122).
 * A label is a name, and what needs explaining is in its tooltip, so a row stays one line. The settings
 * set once are in Edit › Preferences (#752), the graphics ones too, not in a menu.
 */
export function buildMenus(ctx: MenuContext): Menu[] {
	const { ui, editor, prefs, backend, act } = ctx
	const io = act.io

	/** A menu item's shortcut text and action from the shortcut table, so the item and its key do the same (#583). */
	const cmd = (id: CommandId) => ({ shortcut: keysOf(id), run: () => act.command(id) })
	const toggle = (id: CommandId) => ({ shortcut: keysOf(id), toggle: () => void act.command(id) })
	const withEngine = (fn: (e: Engine) => unknown) => () => {
		const e = act.engine()
		if (e) fn(e)
	}

	// A world view (#15) is looked at, not edited: its terrain is a hidden stand-in and its models are the
	// stream's, so the actions on the map's own ground, models and tables are off in it (the Engine
	// refuses them too, `refuseInWorld`). File › Edit Here opens the block around the camera for them.
	const looking = !!editor.worldMap
	const editing = (items: MenuItem[]): MenuItem[] => (looking ? items.map((it) => (it.kind === 'action' ? { ...it, disabled: true } : it.kind === 'sub' ? { ...it, items: editing(it.items) } : it)) : items)
	/** Opens Preferences on `page`. */
	const openPrefs = (page: typeof ui.prefsPage) => () => {
		ui.prefsPage = page
		ui.dialog = 'preferences'
	}

	// The graphics preset all of whose values the prefs hold now, or null (#203).
	const graphicsPreset = presetOf(prefs)
	// The biome Apply Biome lays (terrain/activeBiome.ts, which this module can't import).
	const biome = prefs.biomes.find((b) => b.name === prefs.biome) ?? prefs.biomes[0] ?? null
	const server = serverControls(ui.serverStatus, ui.serverAction)
	const recent = ui.recentProjects.filter((p) => p.path !== ui.project?.path).slice(0, 4)
	/** Off without the Go side, or while something loads or saves. */
	const off = !backend || ui.busy
	const models = editor.selectedIds.length
	const eventsShown = ctx.events.filter((ev) => prefs.shownEvents.includes(ev.id)).length
	const inSelection = editor.selection ? ' in Selection' : ''

	return [
		{
			name: 'File',
			items: [
				{ kind: 'action', label: 'New World…', ...cmd('newMap') },
				{ kind: 'action', label: 'Open…', disabled: ui.busy, ...cmd('open') },
				{
					kind: 'action',
					label: 'Open Part of Azeroth…',
					disabled: off,
					run: () => {
						ui.newMapMode = 'open'
						ui.showNewDialog = true
					},
				},
				// The world view (#15): the region's whole map streamed around the camera, and back to a block to edit.
				{ kind: 'action', label: 'World View', title: "The region's whole map, to look at", disabled: off || !editor.regionBlock, run: withEngine((e) => io.openWorldView(e)) },
				...(editor.worldMap || (editor.regionBlock && prefs.worldAround)
					? [{ kind: 'action' as const, label: 'Edit Here', title: 'Opens the block around the camera', disabled: off, run: withEngine((e) => io.editWorldHere(e)) }]
					: []),
				{ kind: 'sep' },
				// Projects (#48): a project folder and the client it edits, with the recent ones to switch to.
				{ kind: 'action', label: ui.project ? `Project: ${ui.project.name}…` : 'Project…', disabled: !backend, run: () => (ui.dialog = 'project') },
				...(recent.length ? [{ kind: 'sub' as const, label: 'Recent Projects', items: recent.map((p) => ({ kind: 'action' as const, label: p.name, title: p.path, disabled: off, run: () => act.switchProject(p) })) }] : []),
				// A shared editing session (#728, #1000): one Meld hosts its map, the others join it.
				{
					kind: 'sub',
					label: 'Shared Session',
					value: ctx.sessionRole === 'host' ? 'Hosting' : ctx.sessionRole === 'guest' ? 'Joined' : undefined,
					items: sessionItems(ctx.sessionRole, backend, looking, ui, () => void io.leaveSession()),
				},
				{ kind: 'sep' },
				...editing([
					{ kind: 'action', label: 'Save', disabled: ui.busy, ...cmd('save') },
					{ kind: 'action', label: 'Save As…', disabled: ui.busy, ...cmd('saveAs') },
					{ kind: 'action', label: 'Revert to Saved', ...(ctx.sessionGuestMap ? { disabled: true, title: GUEST_REPLACE_REASON } : { disabled: !editor.filePath || ui.busy }), run: withEngine(io.requestRevert) },
				]),
				{ kind: 'sep' },
				...editing([
					{ kind: 'action', label: 'Map Properties…', run: () => (ui.dialog = 'mapProps') },
					{ kind: 'action', label: 'Check Map…', run: () => (ui.checkMap = true) },
				]),
				...(editor.regionBlock
					? [
							{
								kind: 'sub' as const,
								label: 'Grow Region',
								items: [
									{ kind: 'header' as const, label: 'Its edits must be in the game; stays square' },
									...SIDES.map(([side, name]) => ({
										kind: 'action' as const,
										label: `Add the Tiles to the ${name}`,
										...(ctx.sessionGuestMap ? { disabled: true, title: GUEST_REPLACE_REASON } : { disabled: off || !growableSides(editor.regionBlock!).includes(side) }),
										run: withEngine((e) => io.extendRegion(e, side)),
									})),
								],
							},
						]
					: []),
				{
					kind: 'sub',
					label: 'Import',
					items: [
						...editing([
							{ kind: 'action', label: 'Heightmap…', disabled: off, run: () => (ui.dialog = 'heightmap') },
							{ kind: 'action', label: 'Watermap…', disabled: off, run: () => (ui.dialog = 'watermap') },
							{ kind: 'action', label: 'Alphamap into the Paint Texture…', disabled: off, run: withEngine((e) => io.importAlphamap(e)) },
							{ kind: 'action', label: 'Object List…', disabled: off, run: withEngine((e) => io.importObjectList(e)) },
						]),
						{ kind: 'sep' },
						{ kind: 'action', label: 'Doodad Brushes…', disabled: off, run: () => io.importDoodadBrushes() },
						// A .blend or GLB written into the client as a doodad, then placed (#290).
						{ kind: 'action', label: '3D Model (Blender, glTF)…', disabled: off, run: () => void io.importModelFile() },
						{ kind: 'action', label: 'From Another Client…', disabled: !backend, run: () => (ui.dialog = 'otherClient') },
					],
				},
				{
					kind: 'sub',
					label: 'Export',
					items: [
						...editing([
							{ kind: 'action', label: 'Heightmap…', disabled: off, run: withEngine((e) => io.exportHeightmap(e)) },
							{ kind: 'action', label: 'Normal Map…', disabled: off, run: withEngine((e) => io.exportNormalMap(e)) },
							{ kind: 'action', label: 'Alphamap of the Paint Texture…', disabled: off, run: withEngine((e) => io.exportAlphamap(e)) },
							{ kind: 'action', label: 'Object List…', disabled: off, run: withEngine((e) => io.exportObjectList(e)) },
							{ kind: 'sep' },
							{ kind: 'action', label: 'Minimap Image…', disabled: off, ...cmd('minimapImage') },
							{ kind: 'action', label: 'Minimap Tiles to the Client', disabled: off, run: withEngine((e) => io.writeMinimapTiles(e)) },
							{ kind: 'sep' },
							...(editor.regionBlock ? [{ kind: 'action' as const, label: 'Spawn SQL…', ...hostOnly(ctx, off || !ui.spawnChanges), run: withEngine((e) => io.exportSpawnSql(e)) }] : []),
							{ kind: 'action', label: 'Port Coordinates…', disabled: off, run: withEngine((e) => io.exportPortCoords(e)) },
						]),
						{
							kind: 'action',
							label: 'Doodad Brush…',
							disabled: off || !io.activeDoodadBrush(),
							run: () => {
								const b = io.activeDoodadBrush()
								if (b) io.exportDoodadBrush(b)
							},
						},
					],
				},
				{ kind: 'sep' },
				// The one way an edit leaves Meld: into the client, the world database and the server, with the list of what is there and its undo.
				...editing([{ kind: 'action', label: 'Publish…', ...hostOnly(ctx, off), ...cmd('publish') }]),
				{ kind: 'sep' },
				{ kind: 'action', label: 'Close Map', ...cmd('closeMap') },
				{ kind: 'action', label: 'Exit', run: () => act.exit() },
			],
		},
		{
			name: 'Edit',
			items: [
				{ kind: 'action', label: 'Undo', disabled: !ui.canUndo, ...cmd('undo') },
				{ kind: 'action', label: 'Redo', disabled: !ui.canRedo, ...cmd('redo') },
				{ kind: 'check', label: 'History', title: 'Every step of this map, to go back to any of them', checked: ui.history, toggle: () => (ui.history = !ui.history) },
				{ kind: 'sep' },
				{ kind: 'action', label: 'Copy', disabled: !editor.selection && !models, ...cmd('copy') },
				...editing([{ kind: 'action', label: 'Paste', disabled: !ui.hasClip, ...cmd('paste') }]),
				{ kind: 'sep' },
				...editing([{ kind: 'action', label: 'Select All', ...cmd('selectAll') }]),
				{ kind: 'action', label: 'Deselect', disabled: !editor.selection && !models, ...cmd('deselect') },
				...editing([
					{
						kind: 'sub',
						label: 'Selected Area',
						items: [
							{ kind: 'action', label: 'Grow by 1 Cell', disabled: !editor.selection, run: withEngine((e) => e.resizeSelection(1)) },
							{ kind: 'action', label: 'Shrink by 1 Cell', disabled: !editor.selection, run: withEngine((e) => e.resizeSelection(-1)) },
							{ kind: 'sep' },
							{ kind: 'action', label: 'Cut Hole', disabled: !editor.selection, run: withEngine((e) => e.setHoleInSelection(true)) },
							{ kind: 'action', label: 'Fill Hole', disabled: !editor.selection, run: withEngine((e) => e.setHoleInSelection(false)) },
						],
					},
				]),
				{ kind: 'sep' },
				// The settings set once (#752): folders, theme, camera feel, graphics, compile options, the game's window.
				{ kind: 'action', label: 'Preferences…', ...cmd('preferences') },
			],
		},
		{
			// The actions on the selected models.
			name: 'Models',
			items: [
				{ kind: 'action', label: 'Duplicate', disabled: !models, ...cmd('duplicate') },
				{ kind: 'action', label: 'Replace with Copied Model', disabled: !models, run: withEngine((e) => e.replaceSelectedWithCopied()) },
				{ kind: 'action', label: 'Delete', shortcut: keysOf('deleteSelected'), disabled: !models, run: withEngine((e) => e.deleteSelected()) },
				{ kind: 'sep' },
				{ kind: 'action', label: 'Reset Rotation', disabled: !models, ...cmd('resetRotation') },
				{ kind: 'action', label: 'Put on the Ground', disabled: !models, ...cmd('snapGround') },
				{ kind: 'action', label: 'Fit Ground to Models…', disabled: !models, run: () => (ui.dialog = 'fitGround') },
				{ kind: 'sep' },
				{ kind: 'action', label: 'Group', disabled: models < 2, ...cmd('group') },
				{ kind: 'action', label: 'Ungroup', disabled: !models, ...cmd('ungroup') },
				{ kind: 'action', label: 'Save as Prefab…', disabled: !models || !backend, run: withEngine((e) => void io.saveSelectionAsPrefab(e)) },
				{ kind: 'sep' },
				{
					kind: 'sub',
					label: 'Hidden Models',
					value: ui.hiddenModels ? String(ui.hiddenModels) : undefined,
					items: [
						{ kind: 'action', label: 'Hide Selected', shortcut: keysOf('hideSelected'), disabled: !models, run: withEngine((e) => e.toggleHideSelected()) },
						{ kind: 'action', label: 'Unhide All', disabled: !ui.hiddenModels, ...cmd('unhideAll') },
						{ kind: 'check', label: 'Show Hidden Models', checked: ui.showHiddenModels, toggle: () => (ui.showHiddenModels = !ui.showHiddenModels) },
					],
				},
				...editing([{ kind: 'action', label: 'Remove Duplicate Models', title: 'On the whole map; Terrain › Clean Up Tile does the tile under the camera', run: withEngine((e) => e.removeDuplicateModels()) }]),
				{ kind: 'sep' },
				{ kind: 'check', label: 'Inspector', title: "The selected model's placement numbers", checked: ui.inspector, ...toggle('inspector') },
				{ kind: 'check', label: 'Gizmo in Local Space', title: "The gizmo's arrows follow the model's own axes", checked: editor.gizmoLocal, toggle: () => (editor.gizmoLocal = !editor.gizmoLocal) },
			],
		},
		{
			// The ground's shape, its shadows and its paint.
			name: 'Terrain',
			items: editing([
				...(looking ? [{ kind: 'header' as const, label: 'A world view: File › Edit Here to edit' }] : []),
				{
					kind: 'action',
					label: editor.selection ? 'Reshape Selection…' : 'Reshape the Map…',
					title: 'Smooth, raise, lower, flatten or roughen',
					run: () => (ui.dialog = 'smoothArea'),
				},
				{ kind: 'action', label: editor.selection ? 'Erode Selection…' : 'Erode the Map…', run: () => (ui.dialog = 'erode') },
				{
					kind: 'sub',
					label: 'Baked Shadows',
					items: [
						{ kind: 'action', label: `Bake${inSelection}`, run: withEngine((e) => e.bakeShadows()) },
						{ kind: 'action', label: `Bake from the Ground Only${inSelection}`, run: withEngine((e) => e.bakeShadows(true)) },
						{ kind: 'action', label: `Clear${inSelection}`, run: withEngine((e) => e.clearShadows()) },
					],
				},
				{
					kind: 'sub',
					label: 'Clean Up Tile',
					title: 'The tile under the camera',
					items: [
						{ kind: 'header', label: 'The tile under the camera' },
						{ kind: 'action', label: 'Clear Height', run: withEngine((e) => e.cleanUpTile('height')) },
						{ kind: 'action', label: 'Clear Textures', run: withEngine((e) => e.cleanUpTile('textures')) },
						{ kind: 'action', label: 'Clear Textures and Set Base', title: 'The paint texture becomes the base', run: withEngine((e) => e.cleanUpTile('setBase')) },
						{ kind: 'action', label: 'Remove Texture Duplicates', run: withEngine((e) => e.cleanUpTile('textureDuplicates')) },
						{ kind: 'action', label: 'Clear Models', run: withEngine((e) => e.cleanUpTile('models')) },
						{ kind: 'action', label: 'Remove Duplicate Models', run: withEngine((e) => e.cleanUpTile('duplicateModels')) },
						{ kind: 'action', label: 'Clear Baked Shadows', run: withEngine((e) => e.cleanUpTile('shadows')) },
					],
				},
				{ kind: 'sep' },
				{ kind: 'check', label: 'Map Textures', title: 'A quick palette of the textures this map uses', checked: ui.texturePalette, toggle: () => (ui.texturePalette = !ui.texturePalette) },
				{ kind: 'action', label: 'Auto-paint by Height and Slope', run: withEngine((e) => e.regenerateAutoPaint()) },
				{ kind: 'action', label: 'Replace Texture Everywhere…', run: () => (ui.dialog = 'textures') },
				{ kind: 'action', label: `Remove Empty Texture Layers${inSelection}`, run: withEngine((e) => e.removeEmptyLayers()) },
				// The client's own paint back, read without Meld's patch, for chunks an early compile left blocky (#645).
				{ kind: 'action', label: `Restore the Client's Paint${inSelection}`, disabled: off || !editor.regionBlock, run: withEngine((e) => io.restoreClientPaint(e)) },
				{ kind: 'sep' },
				{
					kind: 'sub',
					label: 'Paint Mask',
					value: ui.maskActive ? 'On' : undefined,
					items: [
						{ kind: 'action', label: 'Mask the Selection', disabled: !editor.selection, run: withEngine((e) => e.maskFromSelection()) },
						{ kind: 'action', label: 'Invert', run: withEngine((e) => e.invertMask()) },
						{ kind: 'action', label: 'Clear', disabled: !ui.maskActive, run: withEngine((e) => e.clearMask()) },
						{ kind: 'sep' },
						{ kind: 'action', label: `Grow by ${editor.maskSelect.step} yd`, disabled: !ui.maskActive, run: withEngine((e) => e.modifyMask('grow')) },
						{ kind: 'action', label: `Shrink by ${editor.maskSelect.step} yd`, disabled: !ui.maskActive, run: withEngine((e) => e.modifyMask('shrink')) },
						{ kind: 'action', label: `Feather over ${editor.maskSelect.step} yd`, disabled: !ui.maskActive, run: withEngine((e) => e.modifyMask('feather')) },
						{ kind: 'action', label: `Border by ${editor.maskSelect.step} yd`, disabled: !ui.maskActive, run: withEngine((e) => e.modifyMask('border')) },
						{ kind: 'action', label: `Smooth over ${editor.maskSelect.step} yd`, disabled: !ui.maskActive, run: withEngine((e) => e.modifyMask('smooth')) },
						{ kind: 'sep' },
						{ kind: 'action', label: 'Fill with Paint Texture', disabled: !ui.maskActive, run: withEngine((e) => e.fillMask(editor.paintLayer)) },
						{ kind: 'action', label: 'Fill with Doodad Brush', disabled: !ui.maskActive, run: withEngine((e) => e.fillWithDoodadBrush(true)) },
					],
				},
				// Biomes (#957): textures by rules, ground effects and scatter in one step.
				{
					kind: 'sub',
					label: 'Biomes',
					items: [
						{ kind: 'action', label: 'Edit Biomes…', run: () => (ui.dialog = 'biomes') },
						{ kind: 'sep' },
						{ kind: 'action', label: biome ? `Apply "${biome.name}" to Selection` : 'Apply to Selection', disabled: !editor.selection || !biome, run: withEngine((e) => biome && e.applyBiome(biome, false)) },
						{ kind: 'action', label: biome ? `Apply "${biome.name}" to Mask` : 'Apply to Mask', disabled: !ui.maskActive || !biome, run: withEngine((e) => biome && e.applyBiome(biome, true)) },
						{ kind: 'sep' },
						// The Biome Brush's biome map (#958): repaint it after a biome changed.
						{ kind: 'action', label: 'Repaint Biomes', disabled: !editor.mapBiomes.length, run: withEngine((e) => e.repaintBiomes(prefs.biomeBorder, null)) },
						{ kind: 'action', label: 'Update Biomes from Mine and Repaint', disabled: !editor.mapBiomes.length, run: withEngine((e) => e.repaintBiomes(prefs.biomeBorder, prefs.biomes)) },
					],
				},
				{ kind: 'action', label: 'Fill Selection with Doodad Brush', disabled: !editor.selection, run: withEngine((e) => e.fillWithDoodadBrush(false)) },
			]),
		},
		{
			name: 'World',
			items: [
				{ kind: 'action', label: 'Zones…', disabled: !backend, run: () => (ui.dialog = 'zones') },
				{ kind: 'action', label: 'World Map…', disabled: !backend, run: () => (ui.dialog = 'worldMap') },
				{ kind: 'action', label: 'Lights…', disabled: !backend, run: () => (ui.dialog = 'lights') },
				{ kind: 'sep' },
				{ kind: 'action', label: 'Portals and Area Triggers…', disabled: !backend, run: () => (ui.dialog = 'portals') },
				{ kind: 'action', label: 'Graveyards…', disabled: !backend, run: () => (ui.dialog = 'graveyards') },
				{ kind: 'action', label: 'Flight Paths…', disabled: !backend, run: () => (ui.flightPaths = true) },
				{ kind: 'action', label: 'Transports…', title: 'Boats and zeppelins', disabled: !backend, run: () => (ui.transports = true) },
				{ kind: 'action', label: 'Lifts and Elevators…', disabled: !backend, run: () => (ui.lifts = true) },
				{ kind: 'sep' },
				{ kind: 'action', label: 'Doodad Brushes…', run: () => (ui.brushEditor = true) },
				...editing([
					{ kind: 'action', label: 'Ground Effects…', title: 'The grass tufts each texture grows', run: () => (ui.dialog = 'effects') },
					{ kind: 'action', label: 'Texture Looks…', title: 'Scrolling and overbright textures', run: () => (ui.dialog = 'looks') },
				]),
			],
		},
		{
			name: 'Tools',
			items: [
				{ kind: 'action', label: 'Creatures…', disabled: !backend, run: () => (ui.creatures = true) },
				{ kind: 'action', label: 'Game Objects…', disabled: !backend, run: () => (ui.objectEditor = { key: null, entry: 0 }) },
				{ kind: 'action', label: 'Quests…', disabled: !backend, run: () => (ui.questEditor = { entry: 0 }) },
				{ kind: 'action', label: 'Items…', disabled: !backend, run: () => (ui.itemEditor = { entry: 0 }) },
				{ kind: 'action', label: 'Spells…', disabled: !backend, run: () => (ui.spellEditor = { entry: 0 }) },
				{ kind: 'action', label: 'Characters and Accounts…', disabled: !backend, run: () => (ui.characterEditor = { account: 0, guid: 0 }) },
				{ kind: 'sep' },
				{ kind: 'action', label: 'Icons…', disabled: !backend, run: () => (ui.iconsTool = { icon: '' }) },
				{ kind: 'action', label: 'Sounds…', disabled: !backend, run: () => (ui.soundsTool = { id: 0 }) },
				{ kind: 'sep' },
				{ kind: 'check', label: 'Scripts (Lua)', checked: ui.scripts, toggle: () => (ui.scripts = !ui.scripts) },
				{ kind: 'check', label: 'Node Editor', checked: ui.nodeEditor, toggle: () => (ui.nodeEditor = !ui.nodeEditor) },
			],
		},
		{
			// What the view draws, a drawer a subject: the world's own layers, its spawns, routes, light and
			// weather, and the editor's aids over them. The editor's windows and panels are at the end.
			name: 'View',
			items: [
				{ kind: 'check', label: 'Grid', checked: editor.grid, ...toggle('grid') },
				{ kind: 'check', label: 'Chunk Lines', checked: editor.chunkLines, toggle: () => (editor.chunkLines = !editor.chunkLines) },
				{ kind: 'sep' },
				{
					kind: 'sub',
					label: 'Show',
					items: [
						{ kind: 'check', label: 'Terrain', checked: prefs.showTerrain, toggle: () => (prefs.showTerrain = !prefs.showTerrain) },
						{ kind: 'check', label: 'Water', checked: prefs.showWater, toggle: () => (prefs.showWater = !prefs.showWater) },
						{ kind: 'check', label: 'Ground Effects', title: 'The grass tufts', checked: prefs.showGroundEffects, toggle: () => (prefs.showGroundEffects = !prefs.showGroundEffects) },
						{ kind: 'sep' },
						{ kind: 'check', label: 'Objects', title: 'Doodads and buildings together', checked: prefs.showObjects, toggle: () => (prefs.showObjects = !prefs.showObjects) },
						{ kind: 'check', label: 'Doodads', title: 'Of the objects', checked: prefs.showDoodads, toggle: () => (prefs.showDoodads = !prefs.showDoodads) },
						{ kind: 'check', label: 'Buildings', title: 'Of the objects', checked: prefs.showBuildings, toggle: () => (prefs.showBuildings = !prefs.showBuildings) },
						{ kind: 'sep' },
						{ kind: 'check', label: 'Far Horizon', title: 'The map around a region', checked: prefs.showHorizon, toggle: () => (prefs.showHorizon = !prefs.showHorizon) },
						{ kind: 'check', label: 'World Around the Block', title: 'The client’s tiles past a region', checked: prefs.worldAround, toggle: () => (prefs.worldAround = !prefs.worldAround) },
					],
				},
				{
					kind: 'sub',
					label: 'Spawns',
					items: [
						{ kind: 'check', label: 'Monsters', checked: prefs.showMonsters, toggle: () => (prefs.showMonsters = !prefs.showMonsters) },
						{ kind: 'check', label: 'NPCs', checked: prefs.showNpcs, toggle: () => (prefs.showNpcs = !prefs.showNpcs) },
						{ kind: 'check', label: 'Game Objects', checked: prefs.showGameObjects, toggle: () => (prefs.showGameObjects = !prefs.showGameObjects) },
						{ kind: 'check', label: 'Creature Paths', title: "Every creature's, not only the selected one's", checked: prefs.showAllPaths, toggle: () => (prefs.showAllPaths = !prefs.showAllPaths) },
						{ kind: 'check', label: 'Spawn Pools', checked: prefs.showPools, toggle: () => (prefs.showPools = !prefs.showPools) },
						{
							kind: 'check',
							label: 'Through Walls',
							title: 'Creatures and objects stay drawn with the camera in a building',
							checked: prefs.spawnsThroughWalls,
							toggle: () => (prefs.spawnsThroughWalls = !prefs.spawnsThroughWalls),
						},
						{ kind: 'sep' },
						// The spawns coloured by level, reaction or rank (#949) and the ground by the creatures around it
						// (#950): one line each; the legend each shows picks its mode.
						{
							kind: 'check',
							label: 'Spawn Colours',
							title: 'By level, reaction or rank',
							checked: prefs.spawnColors !== 'kind',
							toggle: () => (prefs.spawnColors = prefs.spawnColors === 'kind' ? 'level' : 'kind'),
						},
						{
							kind: 'check',
							label: 'Ground Overlay',
							title: 'The ground by creature level or density',
							checked: prefs.groundOverlay !== 'off',
							toggle: () => (prefs.groundOverlay = prefs.groundOverlay === 'off' ? 'level' : 'off'),
						},
						{ kind: 'sep' },
						{ kind: 'check', label: 'Names', title: 'Over creatures and objects', checked: prefs.spawnNames, toggle: () => (prefs.spawnNames = !prefs.spawnNames) },
						...radios<typeof prefs.namesSide>(
							[
								['Name Colours as the Alliance Sees Them', 'alliance'],
								['Name Colours as the Horde Sees Them', 'horde'],
							],
							() => prefs.namesSide,
							(v) => (prefs.namesSide = v),
						),
					],
				},
				...(ctx.events.length
					? [
							{
								kind: 'sub' as const,
								label: 'World Events',
								title: 'The spawns of the events in this region',
								value: eventsShown ? String(eventsShown) : undefined,
								items: [
									...ctx.events.map((ev): MenuItem => ({
										kind: 'check',
										label: `${ev.name} (${ev.n})`,
										checked: prefs.shownEvents.includes(ev.id),
										toggle: () => (prefs.shownEvents = prefs.shownEvents.includes(ev.id) ? prefs.shownEvents.filter((e) => e !== ev.id) : [...prefs.shownEvents, ev.id]),
									})),
									{ kind: 'sep' as const },
									{ kind: 'action' as const, label: 'Hide Every Event', disabled: !prefs.shownEvents.length, run: () => (prefs.shownEvents = []) },
								],
							},
						]
					: []),
				{
					kind: 'sub',
					label: 'Routes and Triggers',
					items: [
						{ kind: 'check', label: 'Area Triggers', title: 'Portals too', checked: prefs.showAreaTriggers, toggle: () => (prefs.showAreaTriggers = !prefs.showAreaTriggers) },
						{ kind: 'check', label: 'Flight Paths', title: 'Stops and routes', checked: prefs.showFlightPaths, toggle: () => (prefs.showFlightPaths = !prefs.showFlightPaths) },
						{ kind: 'check', label: 'Transports', title: 'Boats and zeppelins', checked: prefs.showTransports, toggle: () => (prefs.showTransports = !prefs.showTransports) },
						{ kind: 'sep' },
						{ kind: 'check', label: 'Walkable Ground', title: "The server's navmesh", checked: prefs.navView, toggle: () => (prefs.navView = !prefs.navView) },
						{
							kind: 'check',
							label: "Server's mmaps",
							title: 'Its own navmesh, for a published region',
							checked: prefs.navView && prefs.navServer,
							toggle: () => {
								prefs.navServer = !(prefs.navView && prefs.navServer)
								if (prefs.navServer) prefs.navView = true
							},
						},
						{
							kind: 'action',
							label: 'Test a Path',
							title: 'Click two points on the ground',
							run: withEngine((e) => {
								prefs.navView = true
								e.startPathTest()
							}),
						},
					],
				},
				{
					// The ground's slope and height, moved from Terrain (#752): views of the ground, not edits.
					kind: 'sub',
					label: 'Slope and Height',
					items: [
						{ kind: 'check', label: 'Climb', title: 'Tints ground too steep to walk up', checked: prefs.climbView, ...toggle('climbView') },
						...radios(
							CLIMB_ANGLES.map((a): [string, number] => [`Steepest Walkable Slope ${a}°`, a]),
							() => prefs.climbAngle,
							(v) => {
								prefs.climbAngle = v
								prefs.climbView = true
							},
						),
						{ kind: 'sep' },
						{ kind: 'check', label: 'Height Contours', checked: prefs.showContours, toggle: () => (prefs.showContours = !prefs.showContours) },
						...radios(
							[
								['Every 4 Yards', 4],
								['Every 10 Yards', 10],
								['Every 25 Yards', 25],
							],
							() => prefs.contourStep,
							(v) => {
								prefs.contourStep = v
								prefs.showContours = true
							},
						),
					],
				},
				{
					kind: 'sub',
					label: 'Editing Aids',
					items: [
						{ kind: 'check', label: 'Hover Outline', title: 'What a click would select', checked: prefs.hoverOutline, toggle: () => (prefs.hoverOutline = !prefs.hoverOutline) },
						{ kind: 'check', label: 'Bounding Boxes', title: 'One per model', checked: prefs.showBoxes, toggle: () => (prefs.showBoxes = !prefs.showBoxes) },
						{ kind: 'check', label: 'Detail Info', title: 'The ground under the cursor', checked: prefs.detailInfo, toggle: () => (prefs.detailInfo = !prefs.detailInfo) },
						{ kind: 'check', label: 'Wireframe', checked: prefs.wireframe, toggle: () => (prefs.wireframe = !prefs.wireframe) },
						{ kind: 'check', label: 'Locked Cursor', title: 'A brush stays put while the camera moves', checked: prefs.lockedCursor, toggle: () => (prefs.lockedCursor = !prefs.lockedCursor) },
					],
				},
				{ kind: 'sep' },
				{
					kind: 'sub',
					label: 'Time of Day',
					value: prefs.dayCycle ? 'Cycle' : (nameOf<number>(TIMES, prefs.timeOfDay) ?? clock(prefs.timeOfDay ?? 13)),
					items: [
						...radios<number>(
							TIMES,
							() => prefs.timeOfDay,
							(v) => {
								prefs.timeOfDay = v
								prefs.dayCycle = false
							},
						),
						{ kind: 'sep' },
						{ kind: 'check', label: 'Day and Night Cycle', checked: prefs.dayCycle, toggle: () => (prefs.dayCycle = !prefs.dayCycle) },
					],
				},
				{
					// The client's weather around the camera (#185); its storm light needs Client Lighting.
					kind: 'sub',
					label: 'Weather',
					value: nameOf<typeof ui.weather>(WEATHERS, ui.weather),
					items: [
						...radios<typeof ui.weather>(
							WEATHERS,
							() => ui.weather,
							(v) => {
								ui.weather = v
								if (v !== 'clear' && !prefs.clientLighting) act.setStatus("Weather: the drops show now; turn on View › Light and Fog › Client Lighting for the zone's storm light and fog too.", 6000)
							},
						),
						{ kind: 'header', label: 'Strength' },
						...radios<typeof ui.weatherGrade>(
							[
								['Light', 'light'],
								['Medium', 'medium'],
								['Heavy', 'heavy'],
							],
							() => ui.weatherGrade,
							(v) => (ui.weatherGrade = v),
						),
					],
				},
				{
					kind: 'sub',
					label: 'Light and Fog',
					items: [
						{ kind: 'check', label: 'Client Lighting', title: "The zone's light, fog and water colours", checked: prefs.clientLighting, toggle: () => (prefs.clientLighting = !prefs.clientLighting) },
						{ kind: 'check', label: 'Baked Shadows', title: "The client's, on a region", checked: prefs.bakedShadows, toggle: () => (prefs.bakedShadows = !prefs.bakedShadows) },
						{ kind: 'check', label: 'Vertex Colors', title: "The ground's tints and shades, 3.3.5a", checked: prefs.vertexColors, toggle: () => (prefs.vertexColors = !prefs.vertexColors) },
						{ kind: 'check', label: 'Prop Lights and Flames', checked: prefs.propEffects, toggle: () => (prefs.propEffects = !prefs.propEffects) },
						{ kind: 'check', label: 'Fog', checked: prefs.fog, toggle: () => (prefs.fog = !prefs.fog) },
					],
				},
				{
					// The presets, to switch while editing; each value on its own is in Preferences › Graphics.
					kind: 'sub',
					label: 'Graphics Quality',
					value: graphicsPreset ?? 'Custom',
					items: [
						...radios(
							GRAPHICS_PRESETS.map((g) => [g.name, g.name] as [string, string | null]),
							() => graphicsPreset,
							(v) => v && applyPreset(prefs, v),
						),
						{ kind: 'sep' },
						{ kind: 'action', label: 'Graphics Settings…', title: 'Render scale, view distance, shadows, tufts, particles', run: openPrefs('graphics') },
					],
				},
				{ kind: 'sep' },
				{ kind: 'check', label: 'Minimap', checked: ui.minimap, ...toggle('minimap') },
				{ kind: 'check', label: 'Reference Image…', title: 'Trace a plan of your own', checked: ui.referenceWindow, toggle: () => (ui.referenceWindow = !ui.referenceWindow) },
				{
					kind: 'check',
					label: 'Layers Panel',
					title: 'The right dock',
					checked: !prefs.dockHidden,
					toggle: () => {
						prefs.dockHidden = !prefs.dockHidden
						if (prefs.dockHidden) ui.replaceSlot = null
					},
				},
				{ kind: 'check', label: 'Hide Panels', checked: ui.hidePanels, ...toggle('hidePanels') },
				{ kind: 'action', label: 'Full Screen', ...cmd('fullScreen') },
			],
		},
		{
			// Its speed is on keys, the wheel and Preferences › Camera and input, with the settings of its feel.
			name: 'Camera',
			items: [
				// The views (#750), each a command of its own; T still switches Orbit and Flying.
				...ctx.cameraViews.map((v): MenuItem => ({ kind: 'radio', label: v.label, shortcut: keysOf(VIEW_COMMAND[v.id]), checked: ctx.cameraView === v.id, select: () => act.setCameraView(v.id) })),
				{ kind: 'action', label: 'Choose Character…', run: () => (ui.dialog = 'avatar') },
				{ kind: 'sep' },
				{ kind: 'action', label: 'Turn Around (180°)', run: withEngine((e) => e.turnCameraAround()) },
				{
					kind: 'sub',
					label: 'Bookmarks',
					value: editor.bookmarks.length ? String(editor.bookmarks.length) : undefined,
					items: [
						{ kind: 'action', label: 'Add Bookmark', ...cmd('bookmark') },
						...(editor.bookmarks.length ? [{ kind: 'sep' as const }] : []),
						...editor.bookmarks.map((b, i) => ({ kind: 'action' as const, label: b.name, run: withEngine((e) => e.gotoBookmark(i)) })),
						...(editor.bookmarks.length ? [{ kind: 'sep' as const }, { kind: 'action' as const, label: 'Clear Bookmarks', run: withEngine((e) => e.clearBookmarks()) }] : []),
					],
				},
			],
		},
		{
			name: 'Game',
			items: [
				{ kind: 'action', label: ui.gameClient === 'benilla' ? 'Launch Benilla' : 'Launch World of Warcraft', ...hostOnly(ctx, !backend || !ctx.wowLoaded), run: () => io.launchGame(act.engine()) },
				{ kind: 'action', label: 'Play Here', ...hostOnly(ctx, !backend || !ctx.wowLoaded), run: () => io.playHere(act.engine()) },
				{ kind: 'action', label: 'Copy Position as Teleport Command', ...cmd('teleport') },
				{ kind: 'sep' },
				{
					kind: 'sub',
					label: 'Server',
					value: ui.externalDb ? 'External' : undefined,
					items: [
						// The local server (#857): its database, login and world servers together, as start-server.bat does.
						{ kind: 'header', label: serverHeader(ui.serverStatus, ui.serverAction) },
						{ kind: 'action', label: 'Start Server', disabled: !server.start, run: () => io.controlServer('start') },
						{ kind: 'action', label: 'Stop Server', disabled: !server.stop, run: () => io.controlServer('stop') },
						{ kind: 'action', label: 'Restart Server', disabled: !server.restart, run: () => io.controlServer('restart') },
						{ kind: 'sep' },
						// Another machine's server (#856): its databases from a copy of its mangosd.conf, for this session, past a warning.
						ui.externalDb
							? { kind: 'action', label: `Disconnect External Database (${ui.externalDb.world.host || ui.externalDb.conf})`, disabled: ui.busy, run: () => io.disconnectExternal(act.engine()) }
							: { kind: 'action', label: 'Connect to External Database…', disabled: off || !!ui.serverAction, run: () => io.chooseExternalDatabase(act.engine()) },
					],
				},
				{ kind: 'sep' },
				// The game client, its login and its window are set once, in Preferences (#752).
				{ kind: 'action', label: 'Game Settings…', title: 'The client Launch starts, its login and its window', run: openPrefs('game') },
			],
		},
		{
			name: 'Help',
			items: [
				{ kind: 'action', label: 'Help…', ...cmd('help') },
				{ kind: 'action', label: 'Keyboard Shortcuts…', run: () => (ui.dialog = 'shortcuts') },
				{ kind: 'action', label: 'Log…', run: () => (ui.dialog = 'log') },
				{ kind: 'sep' },
				{ kind: 'action', label: 'Copy Scene', title: 'The map, camera and view as one line, for a bug report', disabled: off, run: withEngine(io.copyScene) },
				{ kind: 'action', label: 'Load Scene from Clipboard', disabled: off, run: withEngine(io.pasteScene) },
				{
					kind: 'sub',
					label: 'Performance',
					items: [
						{ kind: 'check', label: 'Performance Overlay', title: 'Where the frame time goes', checked: prefs.perfOverlay, ...toggle('perfOverlay') },
						{ kind: 'action', label: 'Copy Performance Report', run: withEngine(io.copyPerfReport) },
						{ kind: 'header', label: 'Benchmark maps' },
						...ctx.benchMaps.map((m) => ({ kind: 'action' as const, label: m.label, disabled: off, run: withEngine((e) => io.openBenchMap(e, m.kind, prefs.benchScale)) })),
						{ kind: 'header', label: 'Benchmark map size' },
						...radios(
							ctx.benchScales,
							() => prefs.benchScale,
							(v) => (prefs.benchScale = v),
						),
					],
				},
				{ kind: 'sep' },
				{ kind: 'action', label: 'About Meld…', run: () => (ui.dialog = 'about') },
			],
		},
	]
}
