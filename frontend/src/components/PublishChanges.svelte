<script lang="ts">
	import { engineRef } from '../lib/state/engineRef'
	import { changesSql, editOf, otherRows, vmangosRows, type ChangesView } from '../lib/io/changes'
	import { fileLine, groupCount, groupFiles, spawnLine } from '../lib/io/changeList'
	import { seamWarnings, spawnItem, spawnTies, tileItem } from '../lib/io/leaveOut'
	import { copyToClipboard } from '../lib/ui/clipboard'
	import { setStatus } from '../lib/state/editor.svelte'
	import type { vmangos } from '../lib/wails/models'

	// What a publish writes into one place (#959), under that place in the Publish window: the client
	// patch's files, or the world database's rows. For a region, a tick on each tile and spawn edit
	// leaves it out of the write while unticked (#960): the keys are kept on the document
	// (`MapDocument.leftOut`), which the publish and Export Spawn SQL read. Any row's SQL, the ticked
	// rows' or all of it can be copied.

	interface Props {
		view: ChangesView
		place: 'client' | 'database'
		/** The unticked items (`MapDocument.leftOut`'s keys), mirrored by the window for its counts. */
		left: Record<string, boolean>
		/** Closes the window (Go there). */
		onleave: () => void
	}
	let { view, place, left, onleave }: Props = $props()

	/** The rows whose SQL is shown, by key. */
	let shown = $state<Record<string, boolean>>({})

	const groups = $derived(groupFiles(view.files))
	/** The spawn edits written or left out together (a formation, a pool), by item key. */
	const ties = $derived(spawnTies(view.edits))
	const leftSet = $derived(new Set(Object.keys(left).filter((k) => left[k])))
	const seams = $derived(view.tickable ? seamWarnings(view.files, leftSet) : new Map<string, string[]>())
	const spawnKeyOf = (s: vmangos.SpawnChange) => {
		const e = editOf(view, s)
		return e ? spawnItem(e) : ''
	}
	const spawnTicked = (key: string) => !(ties.get(key) ?? [key]).some((k) => left[k])

	/** Ticks or unticks items `keys` (a tile, or a spawn edit with the edits tied to it). */
	function setTick(keys: string[], on: boolean) {
		const doc = engineRef.current?.activeDocument()
		if (!doc) return
		for (const k of keys) {
			if (on) doc.leftOut.delete(k)
			else doc.leftOut.add(k)
			left[k] = !on
		}
	}

	async function copy(text: string, what: string) {
		try {
			await copyToClipboard(text)
			setStatus(`Copied the SQL of ${what}.`, 4000)
		} catch (err) {
			setStatus(`Copying the SQL failed: ${err}`, 6000)
		}
	}
	async function copyAll(ticked: boolean) {
		try {
			await copy(await changesSql(view, ticked ? leftSet : undefined), ticked ? 'the ticked rows' : 'every row')
		} catch (err) {
			setStatus(`The SQL could not be built: ${err}`, 6000)
		}
	}

	function goThere(s: vmangos.SpawnChange) {
		const at = view.spawnAt.get(s.guid)
		const engine = engineRef.current
		if (!at || !engine) return
		engine.focusSpawn(at)
		onleave()
	}

	const toggle = (key: string) => (shown[key] = !shown[key])
</script>

{#snippet row(r: vmangos.RowChange)}
	{@const key = `row:${r.core ?? ''}:${r.table}:${r.key}`}
	<li class="row">
		<span class="tag">{r.action}</span>
		<span class="what">{r.table} {r.key}: {r.reason}</span>
		<button onclick={() => toggle(key)}>{shown[key] ? 'Hide SQL' : 'SQL'}</button>
		<button title="Copy this row's SQL" onclick={() => copy(r.sql, `${r.table} ${r.key}`)}>Copy</button>
	</li>
	{#if shown[key]}<pre>{r.sql}</pre>{/if}
{/snippet}

{#if place === 'client'}
	{#each groups as g (g.group)}
		<details open={g.files.length <= 40}>
			<summary>{g.label} <span class="dim">({groupCount(g, view.tiles)})</span></summary>
			<ul>
				{#each g.files as f (f.name)}
					{@const tick = view.tickable && g.group === 'tile' && !!f.tile}
					<li title={f.name} class:out={tick && left[tileItem(f.tile)]}>
						{#if tick}<input type="checkbox" checked={!left[tileItem(f.tile)]} onchange={(e) => setTick([tileItem(f.tile)], e.currentTarget.checked)} aria-label="Write {f.tile}" />{/if}
						<span class="tag" class:new={f.new}>{f.new ? 'new' : 'replace'}</span>{fileLine(f)}
					</li>
					{#if tick && seams.has(f.tile)}
						<li class="warn seam">
							Left out beside {seams.get(f.tile)?.join(', ')}, which {seams.get(f.tile)?.length === 1 ? 'is' : 'are'} written: the seam between them steps where the edit changed the ground along it (File › Check Map › Region edges
							finds it).
						</li>
					{/if}
				{/each}
			</ul>
		</details>
	{/each}
	{#if view.waiting.length}
		<details open>
			<summary>Written earlier, waiting for the game to close <span class="dim">({view.waiting.length})</span></summary>
			<ul>
				{#each view.waiting as f (f.name)}<li title={f.name}><span class="tag">waiting</span>{fileLine(f)}</li>{/each}
			</ul>
		</details>
	{/if}
	{#if view.tickable && view.files.some((f) => f.group === 'tile')}<p class="dim">An unticked tile stays an unpublished edit. The map's layout and horizon are always written.</p>{/if}
{:else}
	<ul>
		{#each view.spawns as s (`${s.object}:${s.guid}`)}
			{@const key = `spawn:${s.object}:${s.guid}`}
			{@const item = spawnKeyOf(s)}
			{@const tied = (ties.get(item) ?? []).length - 1}
			<li class="row" class:out={view.tickable && !!item && !spawnTicked(item)}>
				{#if view.tickable && item}
					<input
						type="checkbox"
						checked={spawnTicked(item)}
						onchange={(e) => setTick(ties.get(item) ?? [item], e.currentTarget.checked)}
						aria-label="Write guid {s.guid}"
						title={tied > 0 ? `Goes with ${tied} other ${tied === 1 ? 'edit' : 'edits'} of its formation or pool, ticked and unticked together` : ''}
					/>
				{/if}
				<span class="tag {s.action}">{s.action}</span>
				<span class="what"
					>{spawnLine(s)}{#if tied > 0}<span class="dim"> (with {tied} tied)</span>{/if}</span
				>
				{#if view.spawnAt.has(s.guid)}<button onclick={() => goThere(s)}>Go there</button>{/if}
				<button onclick={() => toggle(key)}>{shown[key] ? 'Hide SQL' : 'SQL'}</button>
				<button title="Copy this spawn's SQL" onclick={() => copy(s.sql, `guid ${s.guid}`)}>Copy</button>
			</li>
			{#if shown[key]}<pre>{s.sql}</pre>{/if}
		{/each}
		{#each vmangosRows(view) as r (r.table + r.key)}{@render row(r)}{/each}
		{#each otherRows(view) as r (r.table + r.key)}{@render row(r)}{/each}
	</ul>
	{#if view.spawns.length || vmangosRows(view).length}
		<p class="copies">
			{#if view.tickable && view.spawns.length}<button title="Copy the SQL of the ticked spawns and rows as one script" onclick={() => copyAll(true)}>Copy ticked SQL</button>{/if}
			<button title="Copy the SQL of every listed spawn and row as one script" onclick={() => copyAll(false)}>Copy all SQL</button>
		</p>
	{/if}
{/if}

<style>
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
		max-height: 260px;
		overflow: auto;
	}
	li {
		padding: 2px 0;
	}
	li.row {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.what {
		flex: 1;
		min-width: 0;
	}
	summary {
		cursor: pointer;
		padding: 2px 0;
	}
	details ul {
		padding-left: 14px;
	}
	.tag {
		display: inline-block;
		min-width: 48px;
		margin-right: 6px;
		color: var(--text-dim);
		font-size: 11px;
	}
	.tag.new,
	.tag.add {
		color: var(--ok);
	}
	.tag.delete {
		color: var(--danger-text);
	}
	.tag.change {
		color: var(--warn);
	}
	pre {
		margin: 2px 0 6px;
		padding: 6px;
		max-height: 200px;
		overflow: auto;
		font-family: var(--mono);
		font-size: 11px;
		white-space: pre-wrap;
		background: var(--bg);
		border: 1px solid var(--border-soft);
		border-radius: var(--radius);
		user-select: text;
	}
	p {
		margin: 6px 0 0;
	}
	.copies {
		display: flex;
		gap: 6px;
	}
	.dim {
		color: var(--text-dim);
	}
	.warn {
		color: var(--warn);
	}
	li.seam {
		padding-left: 24px;
		font-size: 11px;
	}
	li.out {
		opacity: 0.55;
	}
	input[type='checkbox'] {
		margin: 0 6px 0 0;
		vertical-align: middle;
	}
</style>
