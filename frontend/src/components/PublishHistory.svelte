<script lang="ts">
	import { engineRef } from '../lib/state/engineRef'
	import { ForgetPublish, PublishHistory, PublishItems } from '../lib/wails/App'
	import type { main } from '../lib/wails/models'
	import { countsText, sizeText, whenText } from '../lib/io/publishPlan'
	import { publishRun, redoPublish, undoPublish } from '../lib/io/publishRun.svelte'
	import { askConfirm } from '../lib/state/confirm'

	// The Publish window's History page: every publish, newest first, with what it wrote where. Undo puts
	// the game back to before one; it asks first when newer publishes wrote over it, or something else did.

	let list = $state<main.PublishSummary[] | null>(null)
	let error = $state('')
	let note = $state('')
	/** The publish being undone or redone, by ID. */
	let busy = $state('')
	/** What an undo asked before going on, by the publish's ID. */
	let ask = $state<{ id: string; report: main.UndoReport; newerToo: boolean } | null>(null)
	/** The publishes shown in full, with what each changed. */
	let items = $state<Record<string, main.PublishItem[] | null>>({})

	async function load() {
		try {
			list = await PublishHistory()
		} catch (err) {
			error = `The history could not be read: ${err}`
		}
	}
	void load()

	async function toggle(id: string) {
		if (id in items) {
			delete items[id]
			return
		}
		items[id] = null
		try {
			items[id] = await PublishItems(id)
		} catch (err) {
			delete items[id]
			error = `${err}`
		}
	}

	async function run(id: string, work: () => Promise<string>) {
		if (busy) return
		busy = id
		error = note = ''
		try {
			note = await work()
		} catch (err) {
			error = err instanceof Error ? err.message : String(err)
		} finally {
			busy = ''
			await load()
		}
	}

	const undo = (s: main.PublishSummary, newerToo = false, anyway = false) =>
		run(s.id, async () => {
			ask = null
			const { report, note } = await undoPublish(engineRef.current, s.id, newerToo, anyway)
			if (!report.undone.length) {
				ask = { id: s.id, report, newerToo }
				return ''
			}
			const n = report.undone.length
			return `${n === 1 ? `Undone: the game is as it was before ${s.title} was published.` : `Undone ${n} publishes: the game is as it was before ${s.title} was published.`} ${note}`
		})

	const redo = (s: main.PublishSummary) => run(s.id, async () => `${s.title} is back in the game. ${await redoPublish(engineRef.current, s.id)}`)

	async function forget(s: main.PublishSummary) {
		const stands = s.state !== 'undone'
		if (
			!(await askConfirm(
				stands
					? `Remove ${s.title} (${whenText(s.time)}) from the history? What it wrote stays in the game and can no longer be undone.`
					: `Remove ${s.title} (${whenText(s.time)}) from the history? It stays undone and can no longer be put back.`,
				{ title: 'Remove from the history', ok: 'Remove', danger: true },
			))
		)
			return
		await run(s.id, async () => {
			await ForgetPublish(s.id)
			return ''
		})
	}

	const STATE: Record<string, string> = { failed: 'Stopped part way', interrupted: 'Meld closed during it', running: 'Running', undone: 'Undone' }
	const PLACE: Record<string, string> = { client: 'Client patch', server: 'Server', database: 'World database' }
	const SHOWN = 200
</script>

{#if error}<p class="bad">{error}</p>{/if}
{#if note}<p>{note}</p>{/if}
{#if list && !list.length}
	<p>Nothing published yet. Each publish is listed here with what it replaced, so it can be undone.</p>
{:else if list}
	<ul class="list">
		{#each list as s (s.id)}
			<li class:undone={s.state === 'undone'}>
				<div class="row">
					<button class="more" aria-expanded={s.id in items} aria-label="{s.title}: {s.id in items ? 'hide' : 'show'} what it changed" onclick={() => toggle(s.id)}>{s.id in items ? '▾' : '▸'}</button>
					<div class="what">
						<div>
							<span class="title">{s.title}</span>
							{#if STATE[s.state]}<span class="state {s.state}">{STATE[s.state]}</span>{/if}
						</div>
						<div class="dim">{whenText(s.time)} · {countsText(s)} · {sizeText(s.bytes)} kept for undo</div>
						{#if s.error}<div class="dim">{s.error}</div>{/if}
					</div>
					{#if s.state === 'undone'}
						<button disabled={!!busy || publishRun.running} onclick={() => redo(s)}>{busy === s.id ? 'Putting back…' : 'Put back'}</button>
					{:else if s.state !== 'running'}
						<button disabled={!!busy || publishRun.running} onclick={() => undo(s)}>{busy === s.id ? 'Undoing…' : 'Undo'}</button>
					{/if}
					<button class="quiet" disabled={!!busy || publishRun.running} title="Remove from the history" aria-label="Remove {s.title} from the history" onclick={() => forget(s)}>✕</button>
				</div>
				{#if ask?.id === s.id}
					<div class="ask">
						{#if ask.report.newer.length}
							<p>Newer publishes wrote over some of the same files or rows, so they are undone with it:</p>
							<ul>
								{#each ask.report.newer as n (n.id)}<li>{n.title}, {whenText(n.time)}</li>{/each}
							</ul>
							<div class="buttons">
								<button onclick={() => (ask = null)}>Keep them</button>
								<button class="active" onclick={() => undo(s, true)}>Undo all {ask.report.newer.length + 1}</button>
							</div>
						{:else}
							<p>Something other than a publish changed this since. Undoing overwrites it:</p>
							<ul>
								{#each ask.report.drift.slice(0, 12) as d (d)}<li>{d}</li>{/each}
								{#if ask.report.drift.length > 12}<li>and {ask.report.drift.length - 12} more</li>{/if}
							</ul>
							<div class="buttons">
								<button onclick={() => (ask = null)}>Leave it</button>
								<button class="danger" onclick={() => undo(s, ask?.newerToo ?? false, true)}>Undo and overwrite</button>
							</div>
						{/if}
					</div>
				{/if}
				{#if s.id in items}
					{@const its = items[s.id]}
					<div class="items">
						{#if !its}
							<p class="dim">Reading…</p>
						{:else}
							{#each ['client', 'server', 'database'] as place (place)}
								{@const of = its.filter((i) => i.place === place)}
								{#if of.length}
									<h3>{PLACE[place]} <span class="dim">{place === 'client' ? of[0].path : place === 'database' ? of[0].path : ''}</span></h3>
									<ul>
										{#each of.slice(0, SHOWN) as i (i.path + i.name)}<li title={place === 'server' ? i.path : undefined}><span class="tag {i.action}">{i.action}</span>{i.name}</li>{/each}
										{#if of.length > SHOWN}<li class="dim">and {of.length - SHOWN} more</li>{/if}
									</ul>
								{/if}
							{/each}
						{/if}
					</div>
				{/if}
			</li>
		{/each}
	</ul>
{/if}

<style>
	p {
		margin: 0 0 8px;
	}
	h3 {
		margin: 8px 0 2px;
		font-size: 12px;
		font-weight: 600;
	}
	h3 .dim {
		letter-spacing: 0;
		text-transform: none;
		font: 11px var(--mono);
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.list > li {
		padding: 8px 0;
	}
	.list > li + li {
		border-top: 1px solid var(--border-soft);
	}
	.row {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.what {
		flex: 1;
		min-width: 0;
	}
	.title {
		font-weight: 600;
	}
	.undone .title {
		font-weight: 400;
		color: var(--text-dim);
	}
	.state {
		margin-left: 6px;
		color: var(--text-dim);
	}
	.state.failed,
	.state.interrupted {
		color: var(--warn);
	}
	.dim {
		color: var(--text-dim);
	}
	.bad {
		color: var(--bad);
	}
	.more,
	.quiet {
		flex: none;
		width: 24px;
		border: none;
		background: transparent;
		padding: 4px 0;
	}
	.quiet {
		color: var(--text-dim);
	}
	.items,
	.ask {
		margin-left: 32px;
	}
	.items ul {
		max-height: 220px;
		overflow: auto;
		user-select: text;
		-webkit-user-select: text;
	}
	.ask {
		margin-top: 8px;
		padding: 8px 10px;
		border: 1px solid var(--border-soft);
		border-radius: var(--radius);
		background: var(--panel-2);
	}
	.buttons {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 8px;
	}
	.tag {
		display: inline-block;
		min-width: 52px;
		color: var(--text-dim);
		font-size: 11px;
	}
	.tag.add {
		color: var(--ok);
	}
	.tag.remove {
		color: var(--danger-text);
	}
	.tag.change {
		color: var(--warn);
	}
</style>
