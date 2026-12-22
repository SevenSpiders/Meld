<script lang="ts">
	import { engineRef } from '../lib/state/engineRef'
	import { InGame, PublishHistory } from '../lib/wails/App'
	import type { main, vmangos } from '../lib/wails/models'
	import { groupGame, type GameSection } from '../lib/io/gameList'
	import { countOf } from '../lib/io/leaveOut'
	import { shortPath, sizeText, whenText } from '../lib/io/publishPlan'
	import { publishRun, takeOutEverything } from '../lib/io/publishRun.svelte'
	import { goMap } from '../lib/wails/maps'
	import { askConfirm } from '../lib/state/confirm'
	import { copyToClipboard } from '../lib/ui/clipboard'
	import { setStatus } from '../lib/state/editor.svelte'

	// The Publish window's In the Game page: what Meld has in the game now, read from the game itself. The
	// client patch's files by map, each with the publish it came from; on an AzerothCore server the maps and
	// tables that are not its own, and the spawns Meld added. All of it can be taken out at once.

	interface Props {
		/** Goes to the history page. */
		onpage: () => void
	}
	let { onpage }: Props = $props()

	let state_ = $state<vmangos.GameState | null>(null)
	let from = $state<Map<string, main.PublishSummary>>(new Map())
	let error = $state('')
	let note = $state('')
	let busy = $state(false)

	async function load() {
		try {
			const [info, history] = await Promise.all([InGame(), PublishHistory()])
			const byId = new Map(history.map((s) => [s.id, s]))
			const names = new Map<string, main.PublishSummary>()
			for (const [name, id] of Object.entries(goMap(info.from))) {
				const s = byId.get(id)
				if (s) names.set(name, s)
			}
			from = names
			state_ = info.state
		} catch (err) {
			error = `What is in the game could not be read: ${err instanceof Error ? err.message : err}`
		}
	}
	void load()

	const sections = $derived<GameSection[]>(state_ ? groupGame(state_.files) : [])
	const nothing = $derived(!!state_ && !state_.exists && !state_.maps.length && !state_.tables.length && !state_.spawns.length)

	/** Where a file came from: its publish, or that none is known. */
	const origin = (f: vmangos.GameFile) => {
		const s = from.get(f.name.toLowerCase())
		return s ? `${s.title}, ${whenText(s.time)}` : 'not from a publish in the history'
	}
	const listed = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? ''))
	const short = (name: string) => name.replace(/^.*[\\/]/, '')
	const go = (s: vmangos.GameSpawn) => `.go xyz ${s.x.toFixed(2)} ${s.y.toFixed(2)} ${s.z.toFixed(2)} ${s.map}`

	async function copyGo(s: vmangos.GameSpawn) {
		await copyToClipboard(go(s))
		setStatus(`Copied ${go(s)}`, 4000)
	}

	async function takeOut() {
		const parts = [state_?.exists ? "every file of Meld's client patch, the database editors' included" : '', state_?.data ? "the server's rebuilt map data and tables" : '', state_?.database ? 'the spawns Meld added' : ''].filter(
			Boolean,
		)
		const yes = await askConfirm(`Take everything of Meld's out of the game? This undoes every publish and removes ${listed(parts)}. Your map files stay, and the history can put each part back.`, {
			title: 'Take everything out of the game',
			ok: 'Take everything out',
			danger: true,
		})
		if (!yes || busy) return
		busy = true
		error = note = ''
		try {
			note = `The game is as it was without Meld. ${await takeOutEverything(engineRef.current)}`
		} catch (err) {
			error = err instanceof Error ? err.message : String(err)
		} finally {
			busy = false
			await load()
		}
	}
</script>

{#if error}<p class="bad">{error}</p>{/if}
{#if note}<p>{note}</p>{/if}
{#if state_}
	{#each state_.notes as n (n)}<p class="warn">{n}</p>{/each}
	{#if nothing}
		<p>Nothing of Meld's is in the game: the client and the server have only their own files.</p>
	{/if}
	{#if state_.exists}
		<h3>Game client <span class="path" title={state_.patch}>{shortPath(state_.patch)}</span></h3>
		<p class="dim">
			{countOf(state_.files.length, 'file', 'files')}, {sizeText(state_.size)}{state_.modified ? `, last written ${whenText(state_.modified)}` : ''}
		</p>
		{#each sections as g (g.name)}
			<details>
				<summary>{g.name} <span class="dim">{g.text}</span></summary>
				<ul>
					{#each g.files as f (f.name)}
						<li title={f.name}><span class="file">{f.tile || short(f.name)}</span><span class="dim">{f.replaces ? 'over the client’s own' : 'new'}</span><span class="dim from">{origin(f)}</span></li>
					{/each}
				</ul>
			</details>
		{/each}
	{/if}
	{#if state_.maps.length || state_.tables.length}
		<h3>Server <span class="path" title={state_.data}>{shortPath(state_.data)}</span></h3>
		<ul>
			{#each state_.maps as m (m.id)}
				<li><span class="file">{m.dir || 'Map'} ({m.id})</span><span class="dim">{m.new ? 'new map' : 'rebuilt'}, {countOf(m.files, 'file', 'files')} not the server's own</span></li>
			{/each}
			{#each state_.tables as t (t)}<li><span class="file">{t}</span><span class="dim">copied from the client patch</span></li>{/each}
		</ul>
	{/if}
	{#if state_.spawns.length}
		<h3>World database <span class="path">{state_.database}</span></h3>
		<details open={state_.spawns.length <= 20}>
			<summary>{countOf(state_.spawns.length, 'spawn added', 'spawns added')}</summary>
			<ul>
				{#each state_.spawns as s (`${s.object}:${s.guid}`)}
					<li>
						<span class="file">{s.name || (s.object ? 'Object' : 'Creature')} <span class="dim">{s.entry}</span></span><span class="dim">{s.object ? 'object' : 'creature'} guid {s.guid}, map {s.map}</span>
						<button class="from" title="Copies {go(s)}" onclick={() => copyGo(s)}>Copy .go</button>
					</li>
				{/each}
			</ul>
		</details>
		<p class="dim">Spawns of the server's own that a publish moved or deleted are in its <button class="link" onclick={onpage}>history</button> entry.</p>
	{/if}
	{#if !nothing}
		<div class="out">
			<button class="danger" disabled={busy || publishRun.running} onclick={takeOut}>{busy ? 'Taking it out…' : 'Take everything out…'}</button>
		</div>
	{/if}
{:else if !error}
	<p class="dim">Reading the client patch, the server and the world database…</p>
{/if}

<style>
	p {
		margin: 0 0 8px;
	}
	h3 {
		margin: 14px 0 4px;
		font-size: 12px;
		font-weight: 600;
	}
	h3:first-child {
		margin-top: 0;
	}
	.path {
		margin-left: 6px;
		font: 11px var(--mono);
		letter-spacing: 0;
		text-transform: none;
		color: var(--text-dim);
		user-select: text;
		-webkit-user-select: text;
	}
	summary {
		cursor: pointer;
		padding: 2px 0;
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0 0 0 14px;
		max-height: 240px;
		overflow: auto;
	}
	li {
		display: flex;
		align-items: baseline;
		gap: 10px;
		padding: 2px 0;
	}
	.file {
		flex: 0 0 34%;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.from {
		margin-left: auto;
		text-align: right;
	}
	.dim {
		color: var(--text-dim);
	}
	.warn {
		color: var(--warn);
	}
	.bad {
		color: var(--bad);
	}
	.link {
		border: none;
		background: transparent;
		padding: 0;
		color: var(--accent-text);
		text-decoration: underline;
	}
	.out {
		margin-top: 16px;
	}
</style>
