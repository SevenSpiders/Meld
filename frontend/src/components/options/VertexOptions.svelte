<script lang="ts">
	// The Vertex Colors tool's options: the colour (with the user's swatches) or erasing, and after the
	// shared brush controls (`after`) the brush image and whether it lays its own colours.
	import type { Snippet } from 'svelte'
	import { editor, prefs } from '../../lib/state/editor.svelte'
	import { NEUTRAL_HEX } from '../../lib/terrain/vertexColors'

	let { after = false, imageBrush }: { after?: boolean; imageBrush: Snippet } = $props()

	/** The most swatches kept, so the bar stays one row. */
	const MAX_SWATCHES = 12

	function use(color: string) {
		editor.vertexColor = color
		editor.vertexErase = false
	}
	function keep() {
		const c = editor.vertexColor
		if (c === NEUTRAL_HEX || prefs.vertexSwatches.includes(c)) return
		prefs.vertexSwatches = [...prefs.vertexSwatches, c].slice(-MAX_SWATCHES)
	}
	function drop(e: MouseEvent, color: string) {
		e.preventDefault()
		prefs.vertexSwatches = prefs.vertexSwatches.filter((c) => c !== color)
	}
</script>

{#if after}
	{@render imageBrush()}
	{#if editor.brushImage.name}
		<label class="check" title="Paint the image's own colours instead of the picked one, where the image shows"><input type="checkbox" bind:checked={editor.vertexImageColors} /> Image colours</label>
	{/if}
{:else}
	<div class="seg" title="Paint the picked colour, or erase back to the plain ground (Ctrl+drag erases too)">
		<button class:active={!editor.vertexErase} onclick={() => (editor.vertexErase = false)}>Paint</button>
		<button class:active={editor.vertexErase} onclick={() => (editor.vertexErase = true)}>Erase</button>
	</div>
	<input
		class="color"
		type="color"
		value={editor.vertexColor}
		oninput={(e) => use(e.currentTarget.value)}
		aria-label="Vertex colour"
		title="The colour the ground is multiplied by, {editor.vertexColor}: darker than the middle grey {NEUTRAL_HEX} shades it, lighter brightens it, a hue tints it. Alt+click takes the colour under the cursor."
	/>
	<div class="swatches">
		<button class="swatch neutral" style:background={NEUTRAL_HEX} class:active={editor.vertexColor === NEUTRAL_HEX} onclick={() => use(NEUTRAL_HEX)} title="Neutral: leaves the ground as it is" aria-label="Neutral"></button>
		{#each prefs.vertexSwatches as c (c)}
			<button class="swatch" style:background={c} class:active={editor.vertexColor === c} onclick={() => use(c)} oncontextmenu={(e) => drop(e, c)} title="{c} (right-click removes it)" aria-label="Colour {c}"></button>
		{/each}
		<button class="swatch add" onclick={keep} title="Keep the colour as a swatch" aria-label="Keep the colour as a swatch">+</button>
	</div>
	<div class="divider"></div>
{/if}

<style>
	.color {
		width: 34px;
		height: 22px;
		padding: 1px;
		flex: none;
	}
	.swatches {
		display: flex;
		gap: 3px;
		flex: none;
	}
	/* Over the bar's own button padding. */
	.swatches .swatch {
		width: 18px;
		height: 18px;
		padding: 0;
		line-height: 1;
	}
	.swatches .swatch.active {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}
</style>
