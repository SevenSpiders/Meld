// Which mouse button let go. Pointer events report a press of several buttons at once (left and right
// together) as one: `pointerdown` comes with the first button down and `pointerup` with the last one up.
// A button pressed or let go in between arrives as a `pointermove`, so a drag that waited for its own
// button's `pointerup` went on after it was released. A drag asks here on each move and up instead.

/** The `button` numbers of a pointer event, with their bits in `buttons` (the order differs: right is 2 and bit 2, middle is 1 and bit 4). */
const BITS = [1, 4, 2] as const

/** Button `button` (0 left, 1 middle, 2 right) is no longer held at `e`, a pointermove, pointerup or pointercancel of the drag it began. */
export function letGo(e: Pick<PointerEvent, 'type' | 'button' | 'buttons'>, button: 0 | 1 | 2): boolean {
	if (e.type === 'pointercancel') return true
	// The last button up; made-up events (the probes') may leave `buttons` out, so it is not read there.
	if (e.type === 'pointerup' && e.button === button) return true
	return (e.buttons & BITS[button]) === 0
}
