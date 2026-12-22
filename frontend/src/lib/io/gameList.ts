// The client patch's files as the Publish window's In the Game page lists them: a section a map, with its
// tiles counted, then the client's tables and whatever else the patch holds.
import type { vmangos } from '../wails/models'

/** A heading, what is under it in words, and the files. */
export type GameSection = { name: string; text: string; files: vmangos.GameFile[] }

const n = (k: number, one: string, many: string) => (k ? [`${k} ${k === 1 ? one : many}`] : [])

/** Sorts the patch's files into the page's sections. */
export function groupGame(files: readonly vmangos.GameFile[]): GameSection[] {
	const maps = new Map<string, vmangos.GameFile[]>()
	const tables: vmangos.GameFile[] = []
	const minimap: vmangos.GameFile[] = []
	const rest: vmangos.GameFile[] = []
	for (const f of files) {
		if (f.map) {
			const key = f.map.toLowerCase()
			const list = maps.get(key)
			if (list) list.push(f)
			else maps.set(key, [f])
		} else if (f.group === 'dbc') tables.push(f)
		else if (f.group === 'minimap') minimap.push(f)
		else rest.push(f)
	}
	const out: GameSection[] = [...maps.values()]
		.sort((a, b) => a[0].map.localeCompare(b[0].map))
		.map((list) => {
			const tiles = list.filter((f) => f.group === 'tile').length
			const layout = list.some((f) => f.group === 'wdt')
			const horizon = list.some((f) => f.group === 'wdl')
			const other = list.length - tiles - list.filter((f) => f.group === 'wdt' || f.group === 'wdl').length
			const text = [...n(tiles, 'tile', 'tiles'), ...(layout ? ['layout'] : []), ...(horizon ? ['horizon'] : []), ...n(other, 'other file', 'other files')].join(', ')
			return { name: list[0].map, text, files: list }
		})
	if (tables.length) out.push({ name: 'Client tables', text: n(tables.length, 'table', 'tables')[0], files: tables })
	if (minimap.length) out.push({ name: 'Minimap', text: n(minimap.length, 'file', 'files')[0], files: minimap })
	if (rest.length) out.push({ name: 'Other files', text: n(rest.length, 'file', 'files')[0], files: rest })
	return out
}
