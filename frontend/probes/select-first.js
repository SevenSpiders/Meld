// The Select tool is out when Meld starts and when a map is made or opened; a tab switch and a map read again in its own tab (Revert) keep the tool in use.
// touches: frontend/src/lib/engine/Engine.ts, frontend/src/lib/state/editor.svelte.ts
const e = P.e
const { editor } = await P.state()
const out = { atStart: editor.tool }
/** The tool in use after `act`, with Paint picked before it. */
const after = async (act) => {
	editor.tool = 'paint'
	await P.frames(1)
	act()
	await P.frames(1)
	return editor.tool
}
const a = e.newDocument(64, 'flat', 0, 'Probe A')
out.made = await after(() => e.newDocument(64, 'flat', 0, 'Probe B'))
const b = e.debug.doc
const snap = e.snapshot()
out.opened = await after(() => e.openDocument(snap, ''))
const c = e.debug.doc
out.switched = await after(() => e.switchDocument(a.id))
out.reverted = await after(() => e.openDocument(e.snapshot(), '', a.id))
for (const d of [e.debug.doc, b, c]) e.closeDocument(d.id)
await P.frames(1)
return { ok: out.atStart === 'select' && out.made === 'select' && out.opened === 'select' && out.switched === 'paint' && out.reverted === 'paint', ...out }
