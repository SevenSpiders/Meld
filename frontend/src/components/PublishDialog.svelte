<script lang="ts">
	import { onMount } from 'svelte'
	import Modal from './Modal.svelte'
	import PublishChanges from './PublishChanges.svelte'
	import PublishHistory from './PublishHistory.svelte'
	import PublishInGame from './PublishInGame.svelte'
	import { engineRef } from '../lib/state/engineRef'
	import { docs, editor, prefs, ui } from '../lib/state/editor.svelte'
	import { PublishPlaces, PublishRunning } from '../lib/wails/App'
	import type { main } from '../lib/wails/models'
	import { loadChanges, otherRows, vmangosRows, type ChangesView } from '../lib/io/changes'
	import { countOf, spawnItem, spawnTies, tileItem } from '../lib/io/leaveOut'
	import { regionName, type ServerCore } from '../lib/io/compile'
	import { planChecks, planPlaces, shortPath, type PlaceId } from '../lib/io/publishPlan'
	import { publishRun, runPublish, stopPublish, undoPublish, type StepId } from '../lib/io/publishRun.svelte'
	import { copyToClipboard } from '../lib/ui/clipboard'

	// The Publish window: the one place an edit leaves Meld from. Its first page says what is saved
	// where (the map file, the game client's patch, the world database, the server's map data), with a
	// tick a place and the files and rows under it, checks what must be stopped first, and publishes step
	// by step. In the Game lists what Meld has in the game now, History the publishes, each of which can be
	// undone. A publish goes on when the window is closed.

	interface Props {
		onclose: () => void
	}
	let { onclose }: Props = $props()

	type Page = 'publish' | 'game' | 'history'
	const PAGES: [Page, string][] = [
		['publish', 'Publish'],
		['game', 'In the Game'],
		['history', 'History'],
	]
	let page = $state<Page>('publish')

	let view = $state<ChangesView | null>(null)
	let places = $state<main.PublishPlaces | null>(null)
	let running = $state<main.PublishRunning | null>(null)
	let error = $state('')
	let loading = $state(false)
	/** The open map's name, as the history will have it. */
	let heading = $state('')
	/** The unticked tiles and spawns (`MapDocument.leftOut`), mirrored for the ticks to redraw. */
	let left = $state<Record<string, boolean>>({})
	/** The places' ticks the author set; the others follow the plan. */
	let set = $state<Partial<Record<PlaceId, boolean>>>({})
	let open = $state<Partial<Record<PlaceId, boolean>>>({})
	/** The map the first page shows, and whether it shows the last publish instead of the next. */
	let showRun = $state(publishRun.running)
	let logOpen = $state(false)
	let undoing = $state(false)
	let undoNote = $state('')

	const engine = () => engineRef.current
	const made = $derived(!!view?.made)
	const publishable = $derived(!!view?.title)

	async function load() {
		const e = engine()
		if (!e || loading) return
		loading = true
		error = ''
		const region = e.activeRegion()
		const name = region?.mapName ?? e.activeVmangos()?.dir ?? ''
		heading = region ? regionName(region) : name
		try {
			// Where it goes shows at once; what changes takes the build of the map.
			const [p, r] = await Promise.all([PublishPlaces(name, prefs.exportCore), PublishRunning(prefs.exportCore)])
			places = p
			running = r
			view = await loadChanges(e)
			left = Object.fromEntries([...e.activeDocument().leftOut].map((k) => [k, true]))
		} catch (err) {
			error = err instanceof Error ? err.message : String(err)
		} finally {
			loading = false
		}
	}

	onMount(() => {
		void load()
		// What must be stopped is read again while the window waits for it.
		const timer = setInterval(() => {
			if (page === 'publish' && !publishRun.running && !showRun) void PublishRunning(prefs.exportCore).then((r) => (running = r))
		}, 2500)
		return () => clearInterval(timer)
	})

	// Another tab's map is another publish.
	let shownDoc = docs.active
	$effect(() => {
		if (docs.active === shownDoc) return
		shownDoc = docs.active
		set = {}
		void load()
	})

	/** The files and spawn edits still ticked. */
	const files = $derived((view?.files ?? []).filter((f) => !(view?.tickable && f.group === 'tile' && f.tile && left[tileItem(f.tile)])))
	const spawns = $derived.by(() => {
		if (!view) return []
		const ties = spawnTies(view.edits)
		return view.edits.filter((e) => !(ties.get(spawnItem(e)) ?? [spawnItem(e)]).some((k) => left[k]))
	})
	const plan = $derived(places && view ? planPlaces({ places, files, spawns: spawns.length, made, filePath: editor.filePath, dirty: editor.dirty, wantServer: prefs.publishServer }) : null)
	const ticked = (id: PlaceId) => !!plan && !plan[id].off && ((made && id !== 'file' ? undefined : set[id]) ?? plan[id].tick)
	const ticks = $derived({ file: ticked('file'), client: ticked('client'), database: ticked('database'), server: ticked('server') })
	const checks = $derived(places && running && plan ? planChecks({ places, running, ticks, clientLacks: files.length > 0 }) : [])
	const stopped = $derived(checks.some((c) => c.level === 'stop'))
	const anything = $derived(ticks.file || ticks.client || ticks.database || ticks.server)
	const others = $derived.by(() => (view ? (engine()?.otherEditedRegions() ?? []) : []))

	function tick(id: PlaceId, on: boolean) {
		set[id] = on
		// The server's tick is a way of working (some rebuild it once at the end), so it is remembered.
		if (id === 'server') prefs.publishServer = on
	}

	const actions = (list: { action: string }[]) => {
		const n = (a: string) => list.filter((x) => x.action === a).length
		return [
			[n('add'), 'added'],
			[n('change'), 'changed'],
			[n('delete'), 'deleted'],
		]
			.filter(([k]) => k)
			.map(([k, w]) => `${k} ${w}`)
			.join(', ')
	}
	/** What goes into place `id`, in a few words. */
	function what(id: PlaceId): string {
		if (!view || !places) return ''
		if (id === 'file') return !editor.filePath ? 'Not saved as a file yet' : editor.dirty ? 'Unsaved changes' : 'Saved'
		if (id === 'client') {
			const tiles = files.filter((f) => f.group === 'tile').length
			const rest = files.length - tiles
			if (!files.length) return view.files.length ? 'Every change is unticked' : 'Up to date'
			return [tiles ? countOf(tiles, 'tile', 'tiles') : '', rest ? countOf(rest, 'other file', 'other files') : ''].filter(Boolean).join(', ')
		}
		if (id === 'database') {
			const rows = vmangosRows(view).length + otherRows(view).length
			const on = new Set(spawns.map((e) => `${e.spawn.kind === 'object'}:${e.spawn.guid}`))
			const n = actions(view.spawns.filter((s) => on.has(`${s.object}:${s.guid}`)))
			if (!n && !rows) return view.spawns.length ? 'Every change is unticked' : 'Up to date'
			return [n ? `Spawns: ${n}` : '', rows ? countOf(rows, 'row for the map', 'rows for the map') : ''].filter(Boolean).join(', ')
		}
		if (made) return "The map's ground, collision and movement maps"
		if (files.some((f) => f.group === 'tile' || f.group === 'wdt' || f.group === 'dbc')) return 'Rebuilt from the client patch'
		return places.serverBehind ? 'Older than the client patch' : 'Up to date'
	}
	/** Where place `id` is: its short name and the whole path. */
	function where(id: PlaceId): string {
		if (!places) return ''
		if (id === 'file') return editor.filePath
		if (id === 'client') return places.patch
		if (id === 'database') return places.database
		return places.serverData
	}
	const NAMES: Record<PlaceId, string> = { file: 'Map file', client: 'Game client', database: 'World database', server: 'Server map data' }
	const hasList = (id: PlaceId) => !!view && ((id === 'client' && view.files.length + view.waiting.length > 0) || (id === 'database' && view.spawns.length + view.rows.length > 0))

	async function publish() {
		const e = engine()
		if (!e || !places || stopped || !anything) return
		showRun = true
		undoNote = ''
		logOpen = false
		const t = { ...ticks }
		await runPublish(e, t, places.core as ServerCore)
		void load()
	}

	function next() {
		showRun = false
		set = {}
		void load()
	}

	async function undoLast() {
		const s = publishRun.summary
		if (!s || undoing) return
		undoing = true
		try {
			const { report, note } = await undoPublish(engine(), s.id)
			if (report.undone.length) {
				undoNote = note
				void load()
			} else {
				// It asks something first: the history page has the answers.
				page = 'history'
			}
		} catch (err) {
			undoNote = `The publish was not undone: ${err instanceof Error ? err.message : err}`
		} finally {
			undoing = false
		}
	}

	// The running step's clock, a tick a second while a publish runs.
	let now = $state(Date.now())
	$effect(() => {
		if (!publishRun.running) return
		const t = setInterval(() => (now = Date.now()), 1000)
		return () => clearInterval(t)
	})
	const seconds = $derived(Math.max(0, Math.round(((publishRun.ended || now) - publishRun.started) / 1000)))
	const clock = $derived(`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`)
	const MARK: Record<string, string> = { waiting: '○', running: '●', done: '✓', failed: '✕', skipped: '–' }
	/** The place a step writes, for its path. */
	const STEP_WHERE: Record<StepId, PlaceId | null> = { file: 'file', check: null, client: 'client', database: 'database', server: 'server', made: null }

	function stickToEnd(el: HTMLElement) {
		const toEnd = () => (el.scrollTop = el.scrollHeight)
		toEnd()
		const obs = new MutationObserver(toEnd)
		obs.observe(el, { childList: true, subtree: true })
		return { destroy: () => obs.disconnect() }
	}
</script>

{#snippet path(p: string)}
	<span class="path" title={p}>{shortPath(p)}</span>
{/snippet}

<Modal title="Publish" width={760} {onclose}>
	<div class="tabs" role="tablist" aria-label="Publish">
		{#each PAGES as [id, label] (id)}
			<button role="tab" id="publish-tab-{id}" aria-selected={page === id} aria-controls="publish-page" class:active={page === id} onclick={() => (page = id)}>{label}</button>
		{/each}
	</div>
	<div class="page" role="tabpanel" id="publish-page" aria-labelledby="publish-tab-{page}">
		{#if page === 'game'}
			<PublishInGame onpage={() => (page = 'history')} />
		{:else if page === 'history'}
			<PublishHistory />
		{:else if showRun}
			<!-- The publish running, or how the last one went. -->
			<div class="head">
				<strong>{publishRun.title}</strong>
				<span class="dim"
					>{publishRun.running ? (publishRun.stopping ? 'Stopping after this step' : 'Publishing') : publishRun.undone ? 'Undone' : publishRun.error ? 'Stopped' : 'Published'}{publishRun.undone ? '' : ` · ${clock}`}</span
				>
			</div>
			<ol class="steps">
				{#each publishRun.steps as s (s.id)}
					{@const w = STEP_WHERE[s.id]}
					<li class={s.state}>
						<span class="mark" aria-hidden="true">{MARK[s.state]}</span>
						<div class="body">
							<div class="line">
								<span>{s.label}</span>
								{#if w}{@render path(where(w))}{/if}
							</div>
							{#if s.detail}<div class="detail">{s.detail}</div>{/if}
							{#if s.state === 'running'}
								<div class="bar" class:unknown={!s.of} role="progressbar" aria-label={s.label} aria-valuenow={s.of ? s.done : undefined} aria-valuemax={s.of || undefined}>
									<div style:width={s.of ? `${(100 * s.done) / s.of}%` : undefined}></div>
								</div>
							{/if}
						</div>
					</li>
				{/each}
			</ol>
			{#if publishRun.undone}
				<p>The game is as it was before this publish. Its edits are still in the editor and wait to be published again.</p>
			{:else if publishRun.error}
				<!-- A step that failed says why itself. -->
				{#if !publishRun.steps.some((s) => s.state === 'failed')}<p class="stop">{publishRun.error[0].toUpperCase() + publishRun.error.slice(1)}</p>{/if}
				{#if publishRun.summary}<p class="dim">What the steps before it wrote is in the game. Undo takes it back out.</p>{/if}
			{:else if !publishRun.running && !publishRun.summary}
				<p>Everything was already in the game, so nothing was written.</p>
			{:else if !publishRun.running}
				{#each publishRun.next as n (n)}<p>{n}</p>{/each}
				{#if publishRun.go}
					<p>
						In the game, type <code>{publishRun.go}</code> to go there. <button onclick={() => copyToClipboard(publishRun.go)}>Copy</button>
					</p>
				{/if}
			{/if}
			{#if undoNote}<p>{undoNote}</p>{/if}
			{#if publishRun.log.length}
				<details bind:open={logOpen}>
					<summary>Log <span class="dim">({countOf(publishRun.log.length, 'line', 'lines')})</span></summary>
					{#if logOpen}<div class="log" use:stickToEnd>
							{#each publishRun.log as l, i (i)}<div>{l}</div>{/each}
						</div>{/if}
				</details>
			{/if}
		{:else if error}
			<p class="stop">What would change could not be worked out: {error}</p>
		{:else if view && !publishable}
			{#each view.notes as n (n)}<p>{n}</p>{/each}
		{:else}
			<div class="head">
				<strong>{heading}</strong>
				{#if loading}<span class="dim">Working out what changes…</span>{/if}
			</div>
			<div class="places">
				{#each ['file', 'client', 'database', 'server'] as const as id (id)}
					{@const off = plan?.[id].off ?? ''}
					{@const list = hasList(id)}
					<section class:off={!ticks[id]}>
						<div class="place">
							<input
								type="checkbox"
								id="publish-{id}"
								checked={ticks[id]}
								disabled={!plan || !!off || (made && id !== 'file')}
								title={made && id !== 'file' ? 'A map made in Meld goes to the client, the database and the server together' : undefined}
								onchange={(e) => tick(id, e.currentTarget.checked)}
							/>
							<label for="publish-{id}">
								<span class="name">{NAMES[id]}</span>
								<span class="what">{what(id)}</span>
							</label>
							{#if off}<span class="why">{off[0].toUpperCase() + off.slice(1)}</span>{:else if where(id)}{@render path(where(id))}{/if}
							<button class="more" class:gone={!list} aria-expanded={!!open[id]} aria-label="{NAMES[id]}: {open[id] ? 'hide' : 'show'} what is written" onclick={() => (open[id] = !open[id])}>{open[id] ? '▾' : '▸'}</button>
						</div>
						{#if list && open[id] && view && id !== 'file' && id !== 'server'}
							<div class="list"><PublishChanges {view} place={id} {left} onleave={onclose} /></div>
						{/if}
					</section>
				{/each}
			</div>
			{#if view}
				{#each view.notes as n (n)}<p class="dim">{n}</p>{/each}
				{#if !anything && !loading}<p>Nothing waits to be published{others.length ? ' in this tab' : ''}. Tick a place to write it again anyway.</p>{/if}
				<ul class="checks">
					{#each checks as c (c.text)}<li class={c.level}>{c.text}</li>{/each}
				</ul>
				{#if others.length}<p class="dim">Also edited: {others.join(', ')}. A publish takes the open tab only.</p>{/if}
			{/if}
		{/if}
	</div>
	{#snippet actions()}
		{#if page === 'publish'}
			{#if showRun}
				{#if publishRun.running}
					<button disabled={publishRun.stopping || publishRun.steps.at(-1)?.state === 'running'} title="Ends the publish once the step running now is done, so nothing is cut off half way" onclick={stopPublish}
						>Stop after this step</button
					>
				{:else}
					{#if publishRun.summary && !publishRun.undone}<button disabled={undoing} onclick={undoLast}>{undoing ? 'Undoing…' : 'Undo this publish'}</button>{/if}
					<button onclick={next}>Publish again…</button>
				{/if}
				<button class="active" onclick={onclose}>{publishRun.running ? 'Close (it goes on)' : 'Close'}</button>
			{:else}
				<button disabled={loading} onclick={load}>Refresh</button>
				<button onclick={onclose}>Close</button>
				{#if publishable || !view}<button class="active" disabled={loading || !plan || stopped || !anything || ui.busy} onclick={publish}>Publish</button>{/if}
			{/if}
		{:else}
			<button class="active" onclick={onclose}>Close</button>
		{/if}
	{/snippet}
</Modal>

<style>
	.tabs {
		display: flex;
		gap: 2px;
		margin: -2px 0 12px;
		border-bottom: 1px solid var(--border-soft);
	}
	.tabs button {
		border: none;
		border-bottom: 2px solid transparent;
		border-radius: 0;
		background: transparent;
		padding: 5px 12px;
		color: var(--text-dim);
	}
	.tabs button.active {
		color: var(--text);
		border-bottom-color: var(--accent-2);
	}
	/* The three pages keep one height, so the window doesn't jump between them. */
	.page {
		min-height: 320px;
	}
	.head {
		display: flex;
		align-items: baseline;
		gap: 10px;
		margin-bottom: 8px;
	}
	.head strong {
		font-size: 14px;
	}
	.dim {
		color: var(--text-dim);
	}
	.places {
		border: 1px solid var(--border-soft);
		border-radius: var(--radius);
	}
	section + section {
		border-top: 1px solid var(--border-soft);
	}
	.place {
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 44px;
		padding: 6px 8px 6px 12px;
	}
	.place label {
		flex: 1 1 45%;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.name {
		font-weight: 600;
	}
	.off .name {
		color: var(--text-dim);
		font-weight: 400;
	}
	.what {
		color: var(--text-dim);
	}
	.path {
		flex: 0 1 auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font: 11px var(--mono);
		color: var(--text-dim);
		user-select: text;
		-webkit-user-select: text;
	}
	.why {
		flex: 0 1 50%;
		color: var(--warn);
		text-align: right;
	}
	.more {
		flex: none;
		width: 24px;
		border: none;
		background: transparent;
		padding: 4px 0;
	}
	.more.gone {
		visibility: hidden;
	}
	.list {
		padding: 0 12px 10px 38px;
	}
	.checks {
		list-style: none;
		margin: 10px 0 0;
		padding: 0;
	}
	.checks li {
		position: relative;
		padding: 2px 0 2px 18px;
	}
	.checks li::before {
		position: absolute;
		left: 2px;
	}
	.checks .ok {
		color: var(--text-dim);
	}
	.checks .ok::before {
		content: '✓';
		color: var(--ok);
	}
	.checks .warn::before {
		content: '!';
		left: 5px;
		font-weight: 700;
		color: var(--warn);
	}
	.checks .stop::before {
		content: '✕';
		color: var(--bad);
	}
	.stop {
		color: var(--bad);
	}
	p {
		margin: 8px 0 0;
	}
	.steps {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.steps li {
		display: flex;
		gap: 10px;
		padding: 6px 0;
	}
	.steps .waiting,
	.steps .skipped {
		color: var(--text-dim);
	}
	.mark {
		flex: none;
		width: 14px;
		text-align: center;
	}
	.done .mark {
		color: var(--ok);
	}
	.failed .mark,
	.failed .detail {
		color: var(--bad);
	}
	.running .mark {
		color: var(--accent-text);
	}
	.body {
		flex: 1;
		min-width: 0;
	}
	.line {
		display: flex;
		justify-content: space-between;
		gap: 12px;
	}
	.detail {
		color: var(--text-dim);
		overflow-wrap: anywhere;
	}
	.bar {
		position: relative;
		height: 4px;
		margin-top: 6px;
		overflow: hidden;
		border-radius: 2px;
		background: var(--panel-3);
	}
	.bar div {
		height: 100%;
		background: var(--accent-2);
		transition: width 0.2s;
	}
	.bar.unknown div {
		position: absolute;
		width: 30%;
		animation: slide 1.2s ease-in-out infinite;
	}
	@keyframes slide {
		from {
			left: -30%;
		}
		to {
			left: 100%;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.bar.unknown div {
			left: 0;
			width: 100%;
			opacity: 0.5;
			animation: none;
		}
	}
	details {
		margin-top: 10px;
	}
	summary {
		cursor: pointer;
	}
	.log {
		margin-top: 4px;
		padding: 6px 8px;
		max-height: 200px;
		overflow: auto;
		font: 11px/1.5 var(--mono);
		background: var(--bg);
		border: 1px solid var(--border-soft);
		border-radius: var(--radius);
		user-select: text;
		-webkit-user-select: text;
	}
	code {
		font-family: var(--mono);
		user-select: text;
		-webkit-user-select: text;
	}
</style>
