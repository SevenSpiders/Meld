// A publish taken back out of the game: in a throwaway client, Azeroth 31_50 (1x1) has a vertex raised and is
// published to the client from the Publish window. In the Game lists its tile, History the publish; Undo there
// takes the tile out of Meld's patch again, and the raised vertex waits to be published again; Put back
// writes the same tile again. The real client is left alone.
// touches: app_publish.go, internal/journal/journal.go, internal/vmangos/recording.go, internal/vmangos/undo.go, internal/vmangos/gamestate.go, internal/vmangos/install.go, frontend/src/components/PublishDialog.svelte, frontend/src/components/PublishHistory.svelte, frontend/src/components/PublishInGame.svelte, frontend/src/lib/io/publishRun.svelte.ts
const { editor, prefs, ui } = await P.state()
const regionIo = await P.app('/src/lib/io/region.ts')
const compileIo = await P.app('/src/lib/io/compile.ts')
const { publishRun } = await P.app('/src/lib/io/publishRun.svelte.ts')
const App = window.go.main.App
const bad = []
const sb = await P.sandboxClient()
prefs.checkBeforeCompile = false

const box = () => P.dialog('Publish')
const button = (label) => [...(box()?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === label && !b.disabled)
const press = async (label) => (await P.until(() => button(label) ?? null, 60000, `the button ${label}`)).click()
const says = (text) => P.until(() => box()?.textContent.includes(text) || null, 60000, `"${text}"`)
const lacks = async () => {
	P.e.activeDocument().pending = null
	return compileIo.regionUncompiled(P.e)
}

const steps = {}
try {
	// The far horizon may go along with the tile.
	const inGame = async () => (await App.InGame()).state.files.filter((f) => f.group === 'tile')
	const before = (await inGame()).length
	regionIo.openWowRegion(P.e, 'Azeroth', 31, 50, 1)
	await P.until(() => (editor.regionMap === 'Azeroth' && P.e.activeRegion()?.x === 31) || null, 120000, 'the Azeroth 31_50 tab')
	const raised = Float32Array.from(P.e.terrain.heights)
	raised[Math.floor(raised.length / 2)] += 5
	P.e.setHeights(raised, 'Probe raise')

	ui.dialog = 'publish'
	await P.until(() => box()?.querySelector('#publish-client')?.checked || null, 60000, 'the game client ticked')
	for (const id of ['file', 'database', 'server']) {
		const t = box().querySelector(`#publish-${id}`)
		if (t.checked) t.click()
	}
	// The footer's button: the tab above it has the same name.
	;(await P.until(() => box().querySelector('footer button.active:not(:disabled)'), 60000, 'the Publish button')).click()
	await P.until(() => (!publishRun.running && publishRun.ended) || null, 120000, 'the publish to end')
	steps.published = !publishRun.error && !(await lacks())
	const written = await inGame()
	steps.listed = written.length === before + 1 && written.some((f) => /31_50\.adt$/i.test(f.name))
	const [entry] = await App.PublishHistory()
	steps.history = entry.id === publishRun.summary.id && entry.client >= 1 && entry.rows === 0

	button('History')?.click()
	await says('Azeroth 31_50')
	await press('Undo')
	await says('Undone: the game is as it was')
	steps.undone = (await inGame()).length === before && (await App.PublishHistory())[0].state === 'undone'
	steps.waits = await lacks()

	await press('Put back')
	await says('is back in the game')
	const again = await inGame()
	const tile = (list) => list.find((f) => /31_50\.adt$/i.test(f.name))
	steps.redone = again.length === before + 1 && tile(again).size === tile(written).size && !(await lacks())
} finally {
	ui.dialog = null
	const end = await P.endSandbox()
	if (!end.realUnchanged) bad.push('the real client patch changed')
}
for (const [k, v] of Object.entries(steps)) if (v !== true) bad.push(k)
return { ok: bad.length === 0 && Object.keys(steps).length === 6, bad, steps, sandbox: sb.dataDir }
