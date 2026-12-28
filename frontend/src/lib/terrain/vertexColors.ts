// The ground's vertex colours: what a 3.3.5a tile keeps in each chunk's MCCV, a colour at every height
// vertex that the client multiplies the lit ground by (in its gamma space). A channel of NEUTRAL leaves
// the ground as it is, 0 is black and 255 about twice as bright.
//
// A map holds them as one lattice, as Go stitches and cuts them (internal/adt/colors.go): for its N
// cells a side, 2N + 1 rows of N + 1 colours, the even rows the grid's corners along one line and the
// odd ones the middles of the cells between two lines, whose last colour is unused. The terrain holds
// four bytes a colour (its alpha always 255), as its texture takes them; the map file, the export and
// the bridge three. Kept free of three.js, so it can be tested on its own.
import { CHUNK_CELLS } from '../wow/format'

/** The channel value that leaves the ground as it is. */
export const NEUTRAL = 0x7f
/** The neutral colour as the colour fields show it. */
export const NEUTRAL_HEX = '#7f7f7f'
/** A chunk's colours in the client's form: 9 rows of 9 corners and 8 rows of 8 middles in turn, three bytes each. */
export const CHUNK_COLOR_BYTES = ((CHUNK_CELLS + 1) * (CHUNK_CELLS + 1) + CHUNK_CELLS * CHUNK_CELLS) * 3

/** The colours a row of the lattice of a ground of `size` cells. */
export const colorWidth = (size: number) => size + 1
/** The rows of the lattice of a ground of `size` cells. */
export const colorRows = (size: number) => 2 * size + 1
/** The bytes of a ground's colours as the map file keeps them. */
export const colorFileBytes = (size: number) => colorWidth(size) * colorRows(size) * 3

/** The lattice of a ground of `size` cells with every colour neutral. */
export function neutralColors(size: number): Uint8Array {
	const out = new Uint8Array(colorWidth(size) * colorRows(size) * 4).fill(NEUTRAL)
	for (let i = 3; i < out.length; i += 4) out[i] = 255
	return out
}

/** Whether every colour of the terrain's lattice is neutral, so it draws as none does. The unused colours that end the rows of middles count too: nothing paints them. */
export function allNeutral(colors: Uint8Array): boolean {
	for (let i = 0; i < colors.length; i += 4) if (colors[i] !== NEUTRAL || colors[i + 1] !== NEUTRAL || colors[i + 2] !== NEUTRAL) return false
	return true
}

/** The terrain's lattice from three bytes a colour. */
export function unpackColors(rgb: Uint8Array): Uint8Array {
	const n = rgb.length / 3
	const out = new Uint8Array(n * 4)
	for (let i = 0; i < n; i++) {
		out[i * 4] = rgb[i * 3]
		out[i * 4 + 1] = rgb[i * 3 + 1]
		out[i * 4 + 2] = rgb[i * 3 + 2]
		out[i * 4 + 3] = 255
	}
	return out
}

/** The terrain's lattice as three bytes a colour. */
export function packColors(colors: Uint8Array): Uint8Array {
	const n = colors.length / 4
	const out = new Uint8Array(n * 3)
	for (let i = 0; i < n; i++) {
		out[i * 3] = colors[i * 4]
		out[i * 3 + 1] = colors[i * 4 + 1]
		out[i * 3 + 2] = colors[i * 4 + 2]
	}
	return out
}

/** The colours of the paint chunk (gx, gz) of a ground of `size` cells in the client's form (CHUNK_COLOR_BYTES), as a header carries them. */
export function chunkColors(colors: Uint8Array, size: number, gx: number, gz: number): Uint8Array {
	const out = new Uint8Array(CHUNK_COLOR_BYTES)
	const w = colorWidth(size)
	let o = 0
	for (let r = 0; r <= 2 * CHUNK_CELLS; r++) {
		const n = CHUNK_CELLS + 1 - (r & 1)
		let i = ((gz * CHUNK_CELLS * 2 + r) * w + gx * CHUNK_CELLS) * 4
		for (let k = 0; k < n; k++, i += 4) {
			out[o++] = colors[i]
			out[o++] = colors[i + 1]
			out[o++] = colors[i + 2]
		}
	}
	return out
}

/** A place in the lattice: its column and row. */
export interface ColorSpot {
	x: number
	row: number
}

/** The place in the lattice of the vertex nearest the point (x, z), given in cells, of a ground of `size` cells. */
export function nearestColor(size: number, x: number, z: number, out: ColorSpot = { x: 0, row: 0 }): ColorSpot {
	const clamp = (v: number, hi: number) => Math.max(0, Math.min(hi, v))
	const cx = clamp(Math.round(x), size)
	const cz = clamp(Math.round(z), size)
	const mx = clamp(Math.floor(x), size - 1)
	const mz = clamp(Math.floor(z), size - 1)
	const corner = (x - cx) ** 2 + (z - cz) ** 2
	const middle = (x - mx - 0.5) ** 2 + (z - mz - 0.5) ** 2
	if (corner <= middle) {
		out.x = cx
		out.row = 2 * cz
	} else {
		out.x = mx
		out.row = 2 * mz + 1
	}
	return out
}

/** '#rrggbb' as three channels (0 to 255), or neutral for anything else. */
export function hexToRgb(hex: string): [number, number, number] {
	const m = /^#([0-9a-f]{6})$/i.exec(hex)
	if (!m) return [NEUTRAL, NEUTRAL, NEUTRAL]
	const v = parseInt(m[1], 16)
	return [v >> 16, (v >> 8) & 255, v & 255]
}

/** Three channels (0 to 255) as '#rrggbb'. */
export function rgbToHex(r: number, g: number, b: number): string {
	return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`
}

/**
 * The terrain shader's vertex colour at `g`, a point in cells: each cell is drawn as the client does, four
 * triangles about its middle, the colour linear across each. Returned with 1 for neutral.
 */
export const VERTEX_COLOR_GLSL = /* glsl */ `
vec3 vertexColor(vec2 g) {
  float cells = float(textureSize(colorTex, 0).x - 1);
  vec2 c = clamp(floor(g), 0.0, cells - 1.0);
  vec2 d = clamp(g - c, 0.0, 1.0) - 0.5;
  ivec2 at = ivec2(int(c.x), 2 * int(c.y));
  vec3 middle = texelFetch(colorTex, at + ivec2(0, 1), 0).rgb;
  // The cell's side the point's triangle lies on: its two corners, and how far along it the point's line from the middle meets it.
  bool sideways = abs(d.x) > abs(d.y);
  float reach = sideways ? abs(d.x) : abs(d.y);
  ivec2 a = sideways ? ivec2(d.x > 0.0 ? 1 : 0, 0) : ivec2(0, d.y > 0.0 ? 2 : 0);
  ivec2 b = a + (sideways ? ivec2(0, 2) : ivec2(1, 0));
  float along = 0.5 + 0.5 * (sideways ? d.y : d.x) / max(reach, 1e-5);
  vec3 side = mix(texelFetch(colorTex, at + a, 0).rgb, texelFetch(colorTex, at + b, 0).rgb, along);
  return mix(middle, side, 2.0 * reach) * ${(255 / NEUTRAL).toFixed(6)};
}
`
