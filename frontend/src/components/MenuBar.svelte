<script lang="ts">
	import { docs, editor, prefs, setStatus, ui, wow } from '../lib/state/editor.svelte'
	import { engineRef } from '../lib/state/engineRef'
	import { hasBackend } from '../lib/io/backend'
	import { exportSpawnSql } from '../lib/io/compile'
	import { publishRun } from '../lib/io/publishRun.svelte'
	import { keysOf } from '../lib/ui/commands'
	import { launchGame, playHere, exportPortCoords, controlServer, refreshServerStatus } from '../lib/io/game'
	import { chooseExternalDatabase, disconnectExternal } from '../lib/io/external'
	import { exportAlphamap, importAlphamap, exportHeightmap, exportNormalMap, writeMinimapTiles } from '../lib/io/images'
	import { exportDoodadBrush, exportObjectList, importDoodadBrushes, importObjectList } from '../lib/io/lists'
	import { requestRevert } from '../lib/io/mapio'
	import { importModelFile } from '../lib/io/blender'
	import { editWorldHere, extendRegion, openWorldView, restoreClientPaint } from '../lib/io/region'
	import { saveSelectionAsPrefab } from '../lib/io/prefabFiles'
	import { activeDoodadBrush } from '../lib/tools/DoodadBrushTool'
	import { openProject } from '../lib/io/project'
	import type { ProjectInfo } from '../lib/state/editor.svelte'
	import { copyPerfReport, copyScene, pasteScene } from '../lib/io/scene'
	import { isGuestMap, leaveSession, shared } from '../lib/session/shared.svelte'
	import { BENCH_MAPS, BENCH_SCALES, openBenchMap } from '../lib/bench/benchMaps'
	import { GameEvents } from '../lib/wails/App'
	import { quitNow } from '../lib/io/session'
	import { focusMenuEdge, menuMoveFocus } from '../lib/ui/menuKeys'
	import { onDestroy, tick, untrack } from 'svelte'
	import { runCommand } from '../lib/ui/runCommand'
	import { cssViewport, toCss } from '../lib/ui/uiScale'
	import { CAMERA_VIEWS, cameraView, setCameraView } from '../lib/ui/cameraView'
	import { buildMenus, regionEvents, type MenuActions, type MenuItem } from '../lib/ui/menus'

	/** Meld's version (vite.config.ts), beside the WoW client's at the bar's right end. */
	const meldVersion = typeof __MELD_VERSION__ === 'string' ? __MELD_VERSION__ : 'dev'

	/** Opens a recent project from the File menu; one that no longer opens shows the Project dialog with why. */
	async function switchProject(p: ProjectInfo) {
		const err = await openProject(p.name, p.path, p.clientPath)
		if (err) {
			setStatus(`Project ${p.name} didn't open: ${err}`, 8000)
			ui.dialog = 'project'
		}
	}

	// The world events' names (game_event), read once there are spawns to sort into them (#143).
	let eventNames = $state<Map<number, string>>(new Map())
	let eventsAsked = false
	$effect(() => {
		if (eventsAsked || !editor.spawns.some((s) => s.events?.length)) return
		eventsAsked = true
		GameEvents()
			.then((list) => (eventNames = new Map((list ?? []).map((e) => [e.id, e.name]))))
			.catch(() => (eventsAsked = false))
	})

	function exit() {
		if (ui.saving || engineRef.current?.anyDirty()) ui.dialog = 'quit'
		else if (hasBackend()) quitNow()
	}

	const actions: MenuActions = {
		command: runCommand,
		engine: () => engineRef.current,
		switchProject,
		exit,
		setCameraView,
		setStatus,
		io: {
			exportSpawnSql,
			launchGame,
			playHere,
			exportPortCoords,
			controlServer,
			chooseExternalDatabase,
			disconnectExternal,
			exportAlphamap,
			importAlphamap,
			exportHeightmap,
			exportNormalMap,
			writeMinimapTiles,
			exportDoodadBrush,
			exportObjectList,
			importDoodadBrushes,
			importObjectList,
			importModelFile,
			requestRevert,
			editWorldHere,
			extendRegion,
			openWorldView,
			restoreClientPaint,
			saveSelectionAsPrefab,
			copyPerfReport,
			copyScene,
			pasteScene,
			openBenchMap,
			activeDoodadBrush,
			leaveSession,
		},
	}

	// Rebuilt reactively so checkmarks and enabled states stay current: the build (lib/ui/menus.ts, #584)
	// reads the reactive ui, editor and prefs, so this derived follows what it reads.
	const menus = $derived(
		buildMenus({
			ui,
			editor,
			prefs,
			backend: hasBackend(),
			wowLoaded: wow.loaded,
			events: regionEvents(editor.spawns, eventNames),
			sessionRole: shared.role,
			sessionGuestMap: isGuestMap(docs.active),
			cameraView: cameraView(),
			cameraViews: CAMERA_VIEWS,
			benchMaps: BENCH_MAPS,
			benchScales: BENCH_SCALES,
			act: actions,
		}),
	)

	// Classic menubar behaviour: click opens, hovering another title while
	// open switches menus, click outside / Esc closes. From the keyboard it follows the WAI-ARIA
	// menubar pattern (#370): Enter, Space or Down on a title opens its menu on the first item (Up on
	// the last), Up/Down/Home/End move between the items, Left/Right go to the neighbouring menu,
	// Escape closes the menu back onto its title and Tab closes it and moves on. Keys pressed in an
	// open menu stop there, so the map's hotkeys don't fire while a menu holds the focus.
	//
	// A drawer (a `sub` item) opens beside its menu when the pointer rests on its row, or on a click,
	// Enter, Space or Right, which also focus its first item; Left and Escape close it back onto the row.
	// It is drawn beside the dropdown, not in it, since the dropdown scrolls and would cut it off.
	let open = $state<string | null>(null)
	/** The open drawer's label, in menu `open`. */
	let openSub = $state<string | null>(null)
	// The server drawer's state is read each time the Game menu opens (#857): it costs a database query and
	// two task list reads, too much to poll.
	$effect(() => {
		if (open === 'Game') untrack(() => void refreshServerStatus())
	})
	let bar: HTMLElement
	let dropdown = $state<HTMLElement | undefined>()
	let drawer = $state<HTMLElement | undefined>()
	const titles: Record<string, HTMLButtonElement> = {}

	/** Opens menu `name` and focuses its first item (or its last, or none). */
	function openMenu(name: string, focus: 'first' | 'last' | null = 'first') {
		showSub(null)
		open = name
		if (focus) tick().then(() => open === name && focusMenuEdge(dropdown, focus === 'last'))
	}

	/** How long the pointer rests on a row before its drawer opens, or before another row's closes: time to cross the rows between a drawer's row and the drawer. */
	const HOVER_MS = 160
	let hoverTimer = 0
	onDestroy(() => clearTimeout(hoverTimer))

	/** Opens drawer `label` of the open menu now, or closes the one open. */
	function showSub(label: string | null) {
		clearTimeout(hoverTimer)
		openSub = label
	}

	function openDrawer(label: string) {
		showSub(label)
		tick().then(() => openSub === label && focusMenuEdge(drawer))
	}

	/** Closes the drawer and gives the focus back to its row. */
	function closeDrawer() {
		subRow()?.focus()
		showSub(null)
	}

	/** The pointer is on `item`'s row of the menu. */
	function hoverRow(item: MenuItem) {
		clearTimeout(hoverTimer)
		const label = item.kind === 'sub' ? item.label : null
		if (label !== openSub) hoverTimer = window.setTimeout(() => (openSub = label), HOVER_MS)
	}

	/** The open drawer's row in the menu. */
	const subRow = () => dropdown?.querySelector<HTMLElement>('[aria-haspopup="menu"][aria-expanded="true"]')

	/** Puts the drawer beside its row, on the menu's other side or higher up where the window ends. */
	function placeDrawer(el: HTMLElement) {
		const row = subRow()
		if (!row || !dropdown || !el.parentElement) return
		// The rects are in window px, the style in the zoomed page's CSS px (#372).
		const [r, d, base] = [row, dropdown, el.parentElement].map((x) => x.getBoundingClientRect())
		const vp = cssViewport()
		const [w, h] = [el.offsetWidth, el.offsetHeight]
		const right = toCss(d.right) - 2
		const x = right + w <= vp.w - 4 ? right : Math.max(4, toCss(d.left) + 2 - w)
		const y = Math.max(4, Math.min(toCss(r.top) - 5, vp.h - h - 8))
		el.style.left = `${x - toCss(base.left)}px`
		el.style.top = `${y - toCss(base.top)}px`
	}
	$effect(() => {
		if (drawer && openSub) placeDrawer(drawer)
	})

	/** The menu `step` places to the left (-1) or right (+1) of `name`, wrapping. */
	function neighbour(name: string, step: number): string {
		const i = menus.findIndex((m) => m.name === name)
		return menus[(i + step + menus.length) % menus.length].name
	}

	function onTitleKey(e: KeyboardEvent, name: string) {
		let handled = true
		if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') openMenu(name, 'first')
		else if (e.key === 'ArrowUp') openMenu(name, 'last')
		else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
			const next = neighbour(name, e.key === 'ArrowLeft' ? -1 : 1)
			if (open) openMenu(next, 'first')
			titles[next]?.focus()
		} else if (e.key === 'Escape' && open) open = null
		else handled = false
		if (handled) {
			e.preventDefault()
			e.stopPropagation()
		}
	}

	/** A key in menu `name`, or in its open drawer (`inDrawer`). */
	function onMenuKey(e: KeyboardEvent, name: string, inDrawer = false) {
		// Every key stays in the menu: the map's hotkeys must not fire while it holds the focus.
		e.stopPropagation()
		if (e.ctrlKey || e.altKey || e.metaKey) return
		const row = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.sub : undefined
		if (inDrawer && (e.key === 'Escape' || e.key === 'ArrowLeft')) {
			e.preventDefault()
			closeDrawer()
		} else if (!inDrawer && e.key === 'ArrowRight' && row) {
			e.preventDefault()
			openDrawer(row)
		} else if (e.key === 'Escape') {
			e.preventDefault()
			open = null
			titles[name]?.focus()
		} else if (e.key === 'Tab') {
			// Back on the title before the menu goes, so the browser's own Tab moves on from there.
			titles[name]?.focus()
			open = null
		} else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
			e.preventDefault()
			const next = neighbour(name, e.key === 'ArrowLeft' ? -1 : 1)
			titles[next]?.focus()
			openMenu(next, 'first')
		} else {
			const el = inDrawer ? drawer : dropdown
			if (!el || !menuMoveFocus(el, e.key)) return
			e.preventDefault()
			// The focus moved off the drawer's row.
			if (!inDrawer) showSub(null)
		}
	}

	function activate(item: MenuItem) {
		if (item.kind === 'sub') openDrawer(item.label)
		else if (item.kind === 'action') {
			if (item.disabled) return
			open = null
			item.run()
		} else if (item.kind === 'check') {
			item.toggle()
		} else if (item.kind === 'radio') {
			item.select()
		}
	}

	function onWindowPointer(e: PointerEvent) {
		if (open && !bar.contains(e.target as Node)) open = null
	}
</script>

<svelte:window onpointerdown={onWindowPointer} onkeydown={(e) => open && e.key === 'Escape' && (open = null)} onblur={() => (open = null)} />

{#snippet row(item: MenuItem, hover?: (item: MenuItem) => void)}
	{#if item.kind === 'sep'}
		<div class="sep"></div>
	{:else if item.kind === 'header'}
		<div class="header">{item.label}</div>
	{:else if item.kind === 'sub'}
		<button
			class="item"
			class:open={openSub === item.label}
			tabindex="-1"
			role="menuitem"
			aria-haspopup="menu"
			aria-expanded={openSub === item.label}
			data-sub={item.label}
			title={item.title}
			onclick={() => activate(item)}
			onpointerenter={() => hover?.(item)}
		>
			<span class="mark"></span>
			<span class="label">{item.label}</span>
			{#if item.value}<span class="value">{item.value}</span>{/if}
			<span class="arrow" aria-hidden="true">›</span>
		</button>
	{:else}
		<button
			class="item"
			tabindex="-1"
			role={item.kind === 'action' ? 'menuitem' : item.kind === 'check' ? 'menuitemcheckbox' : 'menuitemradio'}
			aria-checked={item.kind === 'action' ? undefined : item.checked}
			disabled={item.kind === 'action' && item.disabled}
			title={item.title}
			onclick={() => activate(item)}
			onpointerenter={() => hover?.(item)}
		>
			<span class="mark">
				{#if item.kind === 'check' && item.checked}✓{:else if item.kind === 'radio' && item.checked}●{/if}
			</span>
			<span class="label">{item.label}</span>
			{#if item.shortcut}<span class="sc">{item.shortcut}</span>{/if}
		</button>
	{/if}
{/snippet}

<header class="menubar" bind:this={bar}>
	<span class="brand">Meld</span>
	<div class="menus" role="menubar" aria-label="Main menu">
		{#each menus as m (m.name)}
			<div class="menu">
				<button
					class="title"
					class:open={open === m.name}
					role="menuitem"
					bind:this={titles[m.name]}
					aria-haspopup="menu"
					aria-expanded={open === m.name}
					onclick={() => (open === m.name ? (open = null) : openMenu(m.name))}
					onpointerenter={() => open && open !== m.name && openMenu(m.name)}
					onkeydown={(e) => onTitleKey(e, m.name)}
				>
					{m.name}
				</button>
				{#if open === m.name}
					<div class="dropdown" role="menu" tabindex="-1" aria-label={m.name} bind:this={dropdown} onkeydown={(e) => onMenuKey(e, m.name)}>
						{#each m.items as item, i (i)}{@render row(item, hoverRow)}{/each}
					</div>
					{@const sub = m.items.find((it) => it.kind === 'sub' && it.label === openSub)}
					{#if sub?.kind === 'sub'}
						<div class="drawer" role="menu" tabindex="-1" aria-label={sub.label} bind:this={drawer} onpointerenter={() => clearTimeout(hoverTimer)} onkeydown={(e) => onMenuKey(e, m.name, true)}>
							{#each sub.items as item, i (i)}{@render row(item)}{/each}
						</div>
					{/if}
				{/if}
			</div>
		{/each}
	</div>
	<div class="quick">
		<button
			class="daynight"
			title={prefs.timeOfDay >= 6 && prefs.timeOfDay < 19 ? 'Switch to night' : 'Switch to day'}
			aria-label="Toggle day and night"
			onclick={() => {
				prefs.dayCycle = false
				prefs.timeOfDay = prefs.timeOfDay >= 6 && prefs.timeOfDay < 19 ? 23.5 : 13
			}}>{prefs.timeOfDay >= 6 && prefs.timeOfDay < 19 ? '☀' : '☾'}</button
		>
		<button onclick={() => engineRef.current?.undo()} disabled={!ui.canUndo} title="Undo (Ctrl+Z)" aria-label="Undo">↶</button>
		<button onclick={() => engineRef.current?.redo()} disabled={!ui.canRedo} title="Redo (Ctrl+Y)" aria-label="Redo">↷</button>
	</div>
	<div class="spacer"></div>
	{#if hasBackend() && !editor.worldMap}
		<button class="publish" title="Write the map into the game client and the server, see what is there and undo it ({keysOf('publish')})" onclick={() => runCommand('publish')}>
			{publishRun.running ? 'Publishing…' : 'Publish…'}
		</button>
	{/if}
	<span class="versions" title={wow.loaded ? `WoW client ${wow.version || 'of unknown version'} (build ${wow.build}) at ${wow.path}\nMeld ${meldVersion}` : `No WoW client loaded\nMeld ${meldVersion}`}>
		<span class="wowver" class:none={!wow.loaded}>{wow.loaded ? `WoW ${wow.version || '?'}` : 'No client'}</span>
		<span class="dot">·</span>
		<span>Meld {meldVersion}</span>
	</span>
</header>

<style>
	/* Gives way first in a narrow window; its tooltip has it whole. */
	.versions {
		display: block;
		flex: 0 1 auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		font-size: 11px;
		color: var(--text-dim);
		white-space: nowrap;
		user-select: none;
	}
	.versions .wowver {
		color: var(--accent-text);
		font-weight: 600;
	}
	.versions .wowver.none {
		color: inherit;
		font-weight: normal;
	}
	.publish {
		flex: none;
		padding: 3px 12px;
	}
	.menubar {
		display: flex;
		align-items: center;
		gap: 10px;
		height: 34px;
		padding: 0 10px;
		background: var(--panel);
		border-bottom: 1px solid var(--border);
		position: relative;
		z-index: var(--z-bar);
	}
	.brand {
		font-weight: 700;
		color: var(--accent-text);
		letter-spacing: 0.02em;
		margin-right: 6px;
	}
	.menus {
		display: flex;
	}
	.menu {
		position: relative;
	}
	.title {
		border: none;
		background: transparent;
		padding: 4px 10px;
		border-radius: 4px;
	}
	.title:hover,
	.title.open {
		background: var(--panel-3);
	}
	.dropdown,
	.drawer {
		position: absolute;
		top: calc(100% + 4px);
		left: 0;
		min-width: 220px;
		/* A row's label stays on one line; what it leaves out is its tooltip. */
		width: max-content;
		max-width: 420px;
		padding: 4px;
		background: var(--panel-2);
		border: 1px solid var(--border);
		border-radius: 8px;
		box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
		/* A menu that still outgrows a small window scrolls rather than running off it. */
		max-height: calc(100 * var(--vh) - 48px);
		overflow-y: auto;
	}
	.item {
		display: flex;
		align-items: center;
		width: 100%;
		gap: 6px;
		border: none;
		background: transparent;
		padding: 5px 8px;
		border-radius: 4px;
		text-align: left;
	}
	/* The row of the drawer that is open, while the pointer or the focus is in the drawer. */
	.item.open {
		background: var(--panel-3);
	}
	.item:hover:not(:disabled),
	.item:focus-visible {
		background: var(--accent);
		color: var(--accent-ink);
		outline: none;
	}
	.item:hover:not(:disabled) .sc,
	.item:focus-visible .sc,
	.item:hover:not(:disabled) :is(.value, .arrow),
	.item:focus-visible :is(.value, .arrow) {
		color: var(--accent-ink);
	}
	.mark {
		width: 14px;
		flex: none;
		text-align: center;
		font-size: 11px;
	}
	.label {
		flex: 1;
	}
	.sc {
		font: 11px var(--mono);
		color: var(--text-dim);
		margin-left: 16px;
	}
	.value {
		font-size: 12px;
		color: var(--text-dim);
		margin-left: 16px;
	}
	.arrow {
		flex: none;
		width: 10px;
		text-align: right;
		color: var(--text-dim);
	}
	.header {
		padding: 6px 8px 2px 28px;
		font-size: 11px;
		color: var(--text-dim);
		text-transform: uppercase;
		letter-spacing: 0.06em;
	}
	.sep {
		height: 1px;
		margin: 4px 6px;
		background: var(--border);
	}
	.quick {
		display: flex;
		gap: 2px;
		margin-left: 4px;
	}
	.quick button {
		border: none;
		background: transparent;
		padding: 2px 8px;
		font-size: 15px;
	}
	.quick button:hover:not(:disabled) {
		background: var(--panel-3);
	}
	.spacer {
		flex: 1;
	}
</style>
