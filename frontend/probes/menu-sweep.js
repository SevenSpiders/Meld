// Every item of every menu and its drawers chosen once on a hills map (or, with PROBE_REGION=map,x,y, on a client region in a throwaway client), but those that leave the map, reach for the game or a file: none may raise an error, and Escape or the close button must take whatever it opened off the screen again. PROBE_SKIP adds a pattern of items to leave out.
// touches: frontend/src/lib/ui/menus.ts, frontend/src/components/MenuBar.svelte, frontend/src/lib/ui/runCommand.ts, frontend/src/components/AppDialogs.svelte
// tier: manual
// timeout: 900
const e = P.e
const { editor, prefs, ui, wow } = await P.state()
const at = P.env('REGION', '')
if (at) {
	await P.until(() => wow.loaded || null, 60000, 'the client')
	await P.sandboxClient()
	const { openWowRegion } = await P.app('/src/lib/io/region.ts')
	const [map, x, y] = at.split(',')
	await openWowRegion(e, map, +x, +y, 1)
} else {
	e.newDocument(64, 'hills', 3, 'Sweep')
	for (let i = 0; i < 4; i++) e.objects.add({ type: 'helper:cube:1', x: 40 + i * 20, z: 60, yOff: 0, rotY: 0, scale: 1, tiltX: 0, tiltZ: 0 })
}
await P.frames(5)
const doc = e.activeDocumentId()
const saved = JSON.stringify(prefs)
const errors = []
let now = ''
const note = (what) => errors.push(`${now}: ${what}`)
const onError = (ev) =>
	note(
		String(ev.error?.stack ?? ev.message)
			.split('\n')
			.slice(0, 5)
			.join(' | '),
	)
const onReject = (ev) =>
	note(
		`rejected: ${String(ev.reason?.stack ?? ev.reason)
			.split('\n')
			.slice(0, 5)
			.join(' | ')}`,
	)
window.addEventListener('error', onError)
window.addEventListener('unhandledrejection', onReject)
const consoleError = console.error
console.error = (...a) => {
	note(
		`console: ${a
			.map((v) => String(v?.stack ?? v))
			.join(' ')
			.slice(0, 300)}`,
	)
	consoleError(...a)
}
const LEAVES =
	/^(New|Open|Save|Close|Quit|Revert|Exit|Launch|Play|Start|Stop|Restart|Recent|Copy Scene|Load Scene|Full ?Screen|Report|Documentation|Website|Update|World View|Edit Here|Add the Tiles|Clear Recent|Export|Import|Reload|Extract|Rebuild|Kill)/i
const skip = P.env('SKIP', '')
const titles = () => [...document.querySelectorAll('.menubar .menu > .title')]
const items = () => [...document.querySelectorAll('.menubar .dropdown [role^="menuitem"]')]
const drawer = () => [...document.querySelectorAll('.menubar .drawer [role^="menuitem"]')]
const label = (n) => n.querySelector('.label')?.textContent.trim() ?? n.textContent.trim()
const esc = () => (document.activeElement ?? window).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
const shut = async () => {
	for (let i = 0; i < 4 && document.querySelector('[data-ui="Modal"], .menubar .dropdown'); i++) {
		esc()
		await P.frames(2)
	}
	const left = document.querySelector('[data-ui="Modal"]')
	if (left) {
		note(`Escape leaves "${left.querySelector('h2, .title, header')?.textContent.trim().slice(0, 60)}" open`)
		ui.dialog = null
		ui.checkMap = false
		await P.frames(2)
	}
}
let ran = 0
// The sweep ends at PROBE_SECONDS, at the item PROBE_FROM left off (`next`).
const end = performance.now() + P.env('SECONDS', 800) * 1000
const from = P.env('FROM', 0)
let next = 0
const slow = []
const left = []
for (let m = 0; m < titles().length; m++) {
	const menu = titles()[m].textContent.trim()
	const open = async (sub) => {
		await shut()
		titles()[m].click()
		await P.frames(2)
		if (sub === undefined) return
		const n = items()[sub]
		n.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }))
		n.click()
		await P.frames(2)
	}
	await open()
	const top = items().map((n) => ({ name: label(n), sub: n.getAttribute('aria-haspopup') === 'menu' }))
	const jobs = []
	for (let i = 0; i < top.length; i++) {
		if (!top[i].sub) jobs.push([undefined, i, top[i].name])
		else {
			await open(i)
			drawer().forEach((n, k) => jobs.push([i, k, label(n)]))
		}
	}
	for (const [sub, i, name] of jobs) {
		now = `${menu} › ${sub === undefined ? '' : `${top[sub].name} › `}${name}`
		if (LEAVES.test(name) || (sub !== undefined && LEAVES.test(top[sub].name)) || (skip && new RegExp(skip).test(now))) {
			left.push(now)
			continue
		}
		if (next < from || performance.now() > end) {
			if (next < from) next++
			continue
		}
		next++
		const t0 = performance.now()
		await open(sub)
		const n = (sub === undefined ? items() : drawer())[i]
		if (!n || label(n) !== name) {
			note('not found again')
			continue
		}
		if (n.disabled || n.getAttribute('aria-disabled') === 'true') continue
		ran++
		n.click()
		await P.frames(4)
		await new Promise((r) => setTimeout(r, 60))
		await shut()
		if (performance.now() - t0 > 4000) slow.push(`${now}: ${Math.round((performance.now() - t0) / 1000)} s`)
		if (e.activeDocumentId() !== doc) {
			note('left the map')
			e.switchDocument(doc)
			await P.frames(2)
		}
	}
}
await P.frames(10)
window.removeEventListener('error', onError)
window.removeEventListener('unhandledrejection', onReject)
console.error = consoleError
Object.assign(prefs, JSON.parse(saved))
return { ok: errors.length === 0 && ran > 0, ran, next, slow, errors: errors.slice(0, 40), left: left.length }
