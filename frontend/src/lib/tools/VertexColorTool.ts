import type * as THREE from 'three'
import type { Tool, ToolContext } from './Tool'
import { editor, setStatus, wow } from '../state/editor.svelte'
import { hasVertexColors } from '../io/folderGaps'
import { NEUTRAL, NEUTRAL_HEX, colorWidth, hexToRgb, nearestColor, rgbToHex } from '../terrain/vertexColors'
import { ColorStroke, forEachColorVertex } from './colorStroke'
import { brushCenter, brushShape } from './brush'
import { brushImage, imageColor, imageWeight, setBrushImageTransform } from './brushImage'
import { eachMirror, type MirrorDab } from './symmetry'

/**
 * The Vertex Colors tool, after Noggit Red's Vertex Painter: it tints and shades the ground at its height
 * vertices, as a 3.3.5a tile keeps it (MCCV, terrain/vertexColors.ts). A stroke moves the colours under
 * the brush toward the picked one, faster with the strength, and with Erase (or Ctrl) back to neutral,
 * which leaves the ground as it is. Alt+click takes the colour under the cursor. The brush image shapes
 * the stroke, or with Image colours lays its own colours. A stroke is one undo step.
 */
export class VertexColorTool implements Tool {
	readonly usesBrush = true
	private stroke: ColorStroke | null = null
	private erasing = false
	/** The colour the stroke moves toward. */
	private target: [number, number, number] = [NEUTRAL, NEUTRAL, NEUTRAL]

	imageShaped() {
		return true
	}

	onDown(ctx: ToolContext, hit: THREE.Vector3 | null, e?: PointerEvent) {
		if (!hit) return
		if (e?.altKey) {
			this.pick(ctx, hit)
			return
		}
		if (!hasVertexColors(wow.build)) {
			setStatus('Only the 3.3.5a and the 4.3.4 client have vertex colours on the ground.', 6000)
			return
		}
		const state = ctx.terrain.colorState
		if (state !== 'ready') {
			// Painted over now, the neutral ground around the stroke would replace the client's colours on publish.
			setStatus(
				state === 'failed'
					? "The client's vertex colours of this region could not be read (Help › Log), so painting would lose them. Open the region again to retry."
					: "Still reading the client's vertex colours: paint again in a moment.",
				6000,
			)
			return
		}
		this.erasing = editor.vertexErase || !!e?.ctrlKey
		this.target = this.erasing ? [NEUTRAL, NEUTRAL, NEUTRAL] : hexToRgb(editor.vertexColor)
		this.stroke = new ColorStroke(ctx.terrain, this.erasing ? 'Erase vertex colours' : 'Paint vertex colours')
	}

	tick(ctx: ToolContext, dt: number, hit: THREE.Vector3 | null) {
		if (!this.stroke || !hit) return
		brushShape.square = editor.brush.shape === 'square'
		brushShape.curve = editor.brush.curve
		this.tickCtx = ctx
		this.amount = Math.min(1, editor.brush.strength * ctx.pressure() * dt * 5)
		this.radius = editor.brush.radius * ctx.radiusPressure()
		eachMirror(editor.symmetry, ctx.terrain, hit, this.radius, true, this.applyDab)
		this.tickCtx = null
	}

	onUp(ctx: ToolContext) {
		if (!this.stroke) return
		if (editor.brushImage.name && editor.brushImage.random) editor.brushImage.rotation = Math.floor(Math.random() * 360)
		const cmd = this.stroke.finish()
		this.stroke = null
		if (cmd) ctx.history.push(cmd)
	}

	/** The tick's settings for `applyDab` and `applyVertex`, so the callbacks are made once, not every tick. */
	private tickCtx: ToolContext | null = null
	private amount = 0
	private radius = 1
	private useImage: 'off' | 'shape' | 'colors' = 'off'
	private readonly pixel = new Float32Array(4)

	private readonly applyDab = (d: MirrorDab) => {
		const t = this.tickCtx!.terrain
		const [x, z] = brushCenter(d.x, d.z, this.radius, t.cellSize, brushShape.square && editor.brush.snap)
		this.useImage = !brushImage.data ? 'off' : editor.vertexImageColors && !this.erasing && brushImage.rgba ? 'colors' : 'shape'
		if (this.useImage !== 'off') setBrushImageTransform(editor.brushImage.rotation, d.mirror)
		const r = forEachColorVertex(t, x, z, this.radius, editor.brush.falloff, this.stroke!, this.applyVertex)
		if (r) this.stroke!.touch(r)
	}

	private readonly applyVertex = (x: number, row: number, w: number, dx: number, dz: number) => {
		const c = this.target
		if (this.useImage === 'colors') {
			const p = this.pixel
			imageColor(dx, dz, this.radius, p)
			if (p[3] > 0) this.stroke!.blend(x, row, p[0], p[1], p[2], this.amount * w * p[3])
			return
		}
		if (this.useImage === 'shape') w *= imageWeight(dx, dz, this.radius)
		if (w > 0) this.stroke!.blend(x, row, c[0], c[1], c[2], this.amount * w)
	}

	/** Makes the colour of the vertex nearest `hit` the one to paint with. */
	private pick(ctx: ToolContext, hit: THREE.Vector3) {
		const t = ctx.terrain
		const { x, row } = nearestColor(t.size, hit.x / t.cellSize, hit.z / t.cellSize)
		const i = (row * colorWidth(t.size) + x) * 4
		const hex = t.colors ? rgbToHex(t.colors[i], t.colors[i + 1], t.colors[i + 2]) : NEUTRAL_HEX
		editor.vertexColor = hex
		editor.vertexErase = false
		setStatus(hex === NEUTRAL_HEX ? 'Picked the neutral grey: the ground has no vertex colour there.' : `Picked ${hex}.`, 2500)
	}
}
