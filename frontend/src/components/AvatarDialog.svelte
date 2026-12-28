<script lang="ts">
	import Modal from './Modal.svelte'
	import CreaturePreview from './CreaturePreview.svelte'
	import { prefs, ui, wow } from '../lib/state/editor.svelte'
	import { CharacterAvatar, CharacterLooks } from '../lib/wails/App'
	import { vmangos } from '../lib/wails/models'
	import { hasBackend } from '../lib/io/backend'
	import { setCameraView } from '../lib/ui/cameraView'
	import { lookOptions } from '../lib/wow/characterSheet'
	import { CLASSES } from '../lib/wow/classes'
	import { RACES } from '../lib/world/creatureFields'

	// Camera › Choose Character…: who the Character View walks the map as. A race, a gender, the class
	// whose starting clothes it wears and its looks, each part a step through what the client has. The
	// choice is a preference; the character on the map follows it at once.

	const close = () => (ui.dialog = null)

	/** The races and class later clients added. */
	const LATER_RACES: Array<[number, string]> = [
		[10, 'Blood Elf'],
		[11, 'Draenei'],
	]
	const DEATH_KNIGHT: [number, string] = [6, 'Death Knight']
	const races = $derived(wow.build > 6005 ? [...RACES, ...LATER_RACES] : RACES)

	let look = $state({ ...prefs.avatar })
	let model = $state<vmangos.AvatarModel | null>(null)
	let looks = $state<vmangos.CharLooks | null>(null)
	let error = $state('')

	const options = $derived(looks ? lookOptions(looks, look.skin, look.hairStyle, look.hairColor) : null)
	const classes = $derived([...CLASSES, DEATH_KNIGHT].filter(([id]) => model?.classes.includes(id)))
	type Part = 'skin' | 'face' | 'hairStyle' | 'hairColor' | 'facialHair'
	const PARTS: Array<{ part: Part; col: keyof NonNullable<typeof options>; label: string }> = [
		{ part: 'skin', col: 'skin', label: 'Skin' },
		{ part: 'face', col: 'face', label: 'Face' },
		{ part: 'hairStyle', col: 'hair_style', label: 'Hair' },
		{ part: 'hairColor', col: 'hair_color', label: 'Hair colour' },
		{ part: 'facialHair', col: 'facial_hair', label: 'Facial feature' },
	]

	/** Moves each part that no longer fits the others (a face another skin has) to its first choice. */
	function fit(l: vmangos.CharLooks) {
		for (const { part, col } of PARTS) {
			const o = lookOptions(l, look.skin, look.hairStyle, look.hairColor)[col]
			if (o.length && !o.includes(look[part])) look[part] = o[0]
		}
	}

	function step(part: Part, col: keyof NonNullable<typeof options>, by: number) {
		const o = options?.[col]
		if (!o?.length || !looks) return
		look[part] = o[(o.indexOf(look[part]) + by + o.length) % o.length]
		fit(looks)
	}

	const body = $derived(`${look.race}|${look.gender}`)
	$effect(() => {
		const want = body
		if (!hasBackend()) return
		const [race, gender] = want.split('|').map(Number)
		CharacterLooks(race, gender)
			.then((l) => {
				if (want !== body) return
				looks = l
				fit(l)
			})
			.catch((e) => want === body && (error = String(e)))
	})

	const key = $derived(JSON.stringify(look))
	$effect(() => {
		const want = key
		if (!hasBackend()) return
		const l = JSON.parse(want) as typeof look
		CharacterAvatar({ ...l, hideHelm: false, hideCloak: false }, l.class)
			.then((m) => {
				if (want !== key) return
				model = m
				error = m.model ? '' : 'The client has no model of this race and gender.'
				if (m.classes.length && !m.classes.includes(l.class)) look.class = m.classes[0]
			})
			.catch((e) => want === key && (error = String(e)))
	})

	function save(walk: boolean) {
		prefs.avatar = { ...look }
		close()
		if (walk) setCameraView('character')
	}
</script>

<Modal title="Choose character" width={620} onclose={close}>
	<div class="columns">
		<div class="figure">
			{#if model?.model}
				<CreaturePreview model={model.model} look={model.look} scale={model.scale} />
			{:else}
				<p class="dim">{error || (hasBackend() ? 'Loading…' : 'The character’s model comes from the game client, which this page has none of.')}</p>
			{/if}
		</div>
		<div class="fields">
			<label for="avatar-race">Race</label>
			<select id="avatar-race" bind:value={look.race}>
				{#each races as [id, name] (id)}<option value={id}>{name}</option>{/each}
			</select>
			<label for="avatar-gender">Gender</label>
			<select id="avatar-gender" bind:value={look.gender}>
				<option value={0}>Male</option>
				<option value={1}>Female</option>
			</select>
			<label for="avatar-class">Clothes of a</label>
			<select id="avatar-class" bind:value={look.class} disabled={!classes.length}>
				{#each classes as [id, name] (id)}<option value={id}>{name}</option>{/each}
			</select>
			{#each PARTS as { part, col, label } (part)}
				{@const o = options?.[col] ?? []}
				<span>{label}</span>
				<div class="step" role="group" aria-label={label}>
					<button disabled={o.length < 2} onclick={() => step(part, col, -1)} aria-label={`Previous ${label.toLowerCase()}`}>‹</button>
					<span class="at">{o.length ? `${o.indexOf(look[part]) + 1} of ${o.length}` : '–'}</span>
					<button disabled={o.length < 2} onclick={() => step(part, col, 1)} aria-label={`Next ${label.toLowerCase()}`}>›</button>
				</div>
			{/each}
		</div>
	</div>
	{#snippet actions()}
		<button onclick={close}>Cancel</button>
		<button onclick={() => save(false)}>Save</button>
		<button class="active" onclick={() => save(true)}>Save and walk</button>
	{/snippet}
</Modal>

<style>
	.columns {
		display: grid;
		grid-template-columns: 1fr 240px;
		gap: 16px;
	}
	.figure {
		height: 380px;
		display: flex;
		flex-direction: column;
	}
	.figure .dim {
		margin: auto;
		text-align: center;
		color: var(--text-dim);
	}
	.fields {
		display: grid;
		grid-template-columns: 92px 1fr;
		gap: 8px;
		align-items: center;
		align-content: start;
	}
	.fields select {
		width: 100%;
	}
	.step {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.at {
		color: var(--text-dim);
		font-variant-numeric: tabular-nums;
	}
</style>
