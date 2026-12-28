package adt

import (
	"bytes"
	"encoding/binary"
	"fmt"
)

// Vertex colours: a 3.3.5a chunk's MCCV sub-chunk, a colour for each of its 145 height vertices in
// MCVT's order (rows of 9 outer and 8 inner ones in turn), which the client multiplies the ground by.
// Each is four bytes in the file: blue, green, red, and an alpha that is 0xff throughout the client's
// own tiles. 0x7f a channel leaves the ground as it is, 0 is black and 0xff about twice as bright.
//
// The client (build 12340) reads them only on a map whose WDT says so (MPHD flag 0x2); there it draws
// a chunk without the sub-chunk as a neutral one, and on any other map it passes the colours over. In
// its own files the two go together: every chunk of a map with the flag has an MCCV and the header
// flag 0x40, no chunk of the others does, and the chunks that meet at an edge hold the same colours
// there (surveyed over all of its maps).

const (
	// ColorVerts is the colours of a chunk, one for each of its height vertices.
	ColorVerts = HeightCount
	// ColorBytes is a chunk's colours as Meld passes them: red, green and blue a vertex, in MCVT's order.
	ColorBytes = ColorVerts * 3
	// NeutralColor is the channel value that leaves the ground as it is.
	NeutralColor = 0x7f

	mccvBytes      = ColorVerts * 4
	mcnkFlagColors = 0x40
	// mphdVertexColors is the WDT header flag of a map whose tiles have vertex colours.
	mphdVertexColors = 0x2
)

// NeutralColors is the colours of a chunk that leave its ground as it is.
func NeutralColors() []byte { return bytes.Repeat([]byte{NeutralColor}, ColorBytes) }

// IsNeutral says whether a chunk's colours (ColorBytes) all leave the ground as it is.
func IsNeutral(colors []byte) bool {
	for _, v := range colors {
		if v != NeutralColor {
			return false
		}
	}
	return true
}

// mccvOf is the payload of an MCNK's vertex colours, or nil for a chunk without. The 1.12 client's
// header has nothing at their offset, so the sub-chunk must be there by its name.
func mccvOf(m []byte) []byte {
	if len(m) < mcnkHeaderLen {
		return nil
	}
	ofs := int(binary.LittleEndian.Uint32(m[mcnkVertexColor:]))
	if ofs < mcnkHeaderLen+8 || ofs+mccvBytes > len(m) || string(m[ofs-8:ofs-4]) != "VCCM" {
		return nil
	}
	return m[ofs : ofs+mccvBytes]
}

// rgbOf is an MCCV payload as Meld passes a chunk's colours.
func rgbOf(mccv []byte) []byte {
	out := make([]byte, ColorBytes)
	for v := 0; v < ColorVerts; v++ {
		out[v*3], out[v*3+1], out[v*3+2] = mccv[v*4+2], mccv[v*4+1], mccv[v*4]
	}
	return out
}

// colorPiece is the MCCV payload of a chunk given colors, or nil when it needs none written: its own
// (nil for a chunk without) already says the same.
func colorPiece(colors, own []byte) []byte {
	if own == nil {
		if IsNeutral(colors) {
			return nil
		}
	} else if bytes.Equal(rgbOf(own), colors) {
		return nil
	}
	return mccvPiece(colors, own)
}

// givesColors says whether any of the chunk headers gives colours that show.
func givesColors(headers map[int]ChunkHeader) bool {
	for _, h := range headers {
		if len(h.Colors) == ColorBytes && !IsNeutral(h.Colors) {
			return true
		}
	}
	return false
}

// mccvPiece is an MCCV payload of colors, with the alpha of the chunk's own (nil for none, which gives
// the client's 0xff).
func mccvPiece(colors, own []byte) []byte {
	out := bytes.Repeat([]byte{0xff}, mccvBytes)
	copy(out, own)
	for v := 0; v < ColorVerts; v++ {
		out[v*4], out[v*4+1], out[v*4+2] = colors[v*3+2], colors[v*3+1], colors[v*3]
	}
	return out
}

// ParseColors reads a tile's vertex colours: each chunk's (ColorBytes) by its index (y*16 + x), nil for
// a chunk without.
func ParseColors(root []byte) ([][]byte, error) {
	out := make([][]byte, ChunkCount)
	err := eachChunk(root, 0, len(root), func(c chunk) error {
		if c.id != "MCNK" {
			return nil
		}
		m := root[c.start:c.end]
		if len(m) < mcnkHeaderLen {
			return errTruncated
		}
		x, y := int(binary.LittleEndian.Uint32(m[0x04:])), int(binary.LittleEndian.Uint32(m[0x08:]))
		if x >= ChunksPerTile || y >= ChunksPerTile {
			return fmt.Errorf("adt: chunk index %d,%d outside the tile", x, y)
		}
		if own := mccvOf(m); own != nil {
			out[y*ChunksPerTile+x] = rgbOf(own)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// ColorLattice is the colours a row and the rows of the lattice the editor holds a ground's vertex
// colours in: for its cells a side, 2 cells + 1 rows of cells + 1 colours, the even rows the corners
// along one line of the grid and the odd ones the middles of the cells between two (whose last colour
// is unused).
func ColorLattice(cells int) (width, rows int) { return cells + 1, 2*cells + 1 }

// NeutralLattice is the lattice (red, green and blue a vertex) of a ground that is drawn as it is.
func NeutralLattice(cells int) []byte {
	width, rows := ColorLattice(cells)
	return bytes.Repeat([]byte{NeutralColor}, width*rows*3)
}

// EachColorVertex calls fn for each vertex of the chunk whose first cell is (cx, cz) of a ground: its
// index in the chunk and its place in the ground's lattice.
func EachColorVertex(cx, cz int, fn func(v, x, row int)) {
	v := 0
	for r := 0; r <= 2*CellsPerChunk; r++ {
		n := CellsPerChunk + 1 - r%2
		for i := 0; i < n; i++ {
			fn(v, cx+i, 2*cz+r)
			v++
		}
	}
}

// LayColors lays a tile's chunks' colours (ParseColors) into the lattice of a ground of cells a side, the
// tile's first cell at (cx, cz). A chunk without any leaves the lattice as it is.
func LayColors(lattice []byte, cells int, chunks [][]byte, cx, cz int) {
	width, _ := ColorLattice(cells)
	for c, colors := range chunks {
		if colors == nil {
			continue
		}
		EachColorVertex(cx+c%ChunksPerTile*CellsPerChunk, cz+c/ChunksPerTile*CellsPerChunk, func(v, x, row int) {
			copy(lattice[(row*width+x)*3:], colors[v*3:v*3+3])
		})
	}
}

// ColorsOnly says whether tile b is tile a with only its vertex colours changed, both written by Rewrite.
func ColorsOnly(a, b []byte) bool {
	colors, err := ParseColors(b)
	if err != nil {
		return false
	}
	ch := Changes{Headers: map[int]ChunkHeader{}, Format: Format{VertexColors: true}}
	for i, c := range colors {
		if c != nil {
			ch.Headers[i] = ChunkHeader{Colors: c}
		}
	}
	got, err := Rewrite(a, ch)
	if err != nil {
		return false
	}
	want, err := Rewrite(b, Changes{})
	return err == nil && bytes.Equal(got, want)
}

// ReadVertexColors reports whether a map's WDT file says its tiles have vertex colours, without which
// the client passes over those they hold.
func ReadVertexColors(wdt []byte) bool {
	at := mphdAt(wdt)
	return at >= 0 && u32(wdt, at)&mphdVertexColors != 0
}

// SetVertexColors is a map's WDT with its vertex colours turned on or off: wdt itself when it already
// says so, else a changed copy. A file without a header is an error.
func SetVertexColors(wdt []byte, on bool) ([]byte, error) {
	at := mphdAt(wdt)
	if at < 0 {
		return nil, fmt.Errorf("wdt: no MPHD")
	}
	flags := u32(wdt, at)
	want := flags &^ mphdVertexColors
	if on {
		want |= mphdVertexColors
	}
	if want == flags {
		return wdt, nil
	}
	out := append([]byte(nil), wdt...)
	binary.LittleEndian.PutUint32(out[at:], want)
	return out, nil
}

// mphdAt is where a WDT's header flags are, or -1.
func mphdAt(wdt []byte) int {
	at := -1
	_ = eachChunk(wdt, 0, len(wdt), func(c chunk) error {
		if c.id == "MPHD" && c.end-c.start >= 4 {
			at = c.start
			return errStop
		}
		return nil
	})
	return at
}
