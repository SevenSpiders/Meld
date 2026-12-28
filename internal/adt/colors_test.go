package adt

import (
	"bytes"
	"testing"
)

var colorFormat = Format{MH2O: true, BigAlpha: true, VertexColors: true}

// testColors is a chunk's colours, another one for each seed.
func testColors(seed int) []byte {
	out := make([]byte, ColorBytes)
	for i := range out {
		out[i] = byte(i*7 + seed*31)
	}
	return out
}

func mustColors(t *testing.T, root []byte) [][]byte {
	t.Helper()
	c, err := ParseColors(root)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

// Colours given to chunks of a 3.3.5a tile replace theirs, in the file's order (blue, green, red) and
// with the alpha they had, and leave every other chunk's as it is.
func TestRewriteReplacesVertexColors(t *testing.T) {
	root := laterTile(t)
	want := testColors(1)
	out, err := Rewrite(root, Changes{TileX: 30, TileY: 21, Format: colorFormat, Headers: map[int]ChunkHeader{5: {Colors: want}}})
	if err != nil {
		t.Fatal(err)
	}
	checkLaterOffsets(t, out)
	was, now := mustColors(t, root), mustColors(t, out)
	for i := range now {
		if i != 5 && !bytes.Equal(was[i], now[i]) {
			t.Fatalf("chunk %d's colours changed", i)
		}
	}
	if !bytes.Equal(now[5], want) {
		t.Fatal("chunk 5 does not have the colours it was given")
	}
	raw, old := vertexColors(t, out, 5), vertexColors(t, root, 5)
	for v := 0; v < ColorVerts; v++ {
		if raw[v*4] != want[v*3+2] || raw[v*4+1] != want[v*3+1] || raw[v*4+2] != want[v*3] || raw[v*4+3] != old[v*4+3] {
			t.Fatalf("vertex %d is stored as %v for %v (alpha was %d)", v, raw[v*4:v*4+4], want[v*3:v*3+3], old[v*4+3])
		}
	}
	if !ColorsOnly(root, out) {
		t.Error("ColorsOnly does not see that only colours changed")
	}
	zone, err := Rewrite(out, Changes{TileX: 30, TileY: 21, Format: colorFormat, Headers: map[int]ChunkHeader{9: {AreaID: 12}}})
	if err != nil {
		t.Fatal(err)
	}
	if ColorsOnly(root, zone) {
		t.Error("ColorsOnly passes over a changed zone")
	}
}

// Giving a tile the colours it has changes no byte of it.
func TestRewriteKeepsTheSameVertexColors(t *testing.T) {
	root := laterTile(t)
	base, err := Rewrite(root, Changes{TileX: 30, TileY: 21, Format: colorFormat})
	if err != nil {
		t.Fatal(err)
	}
	headers := map[int]ChunkHeader{}
	for i, c := range mustColors(t, root) {
		headers[i] = ChunkHeader{Colors: c}
	}
	out, err := Rewrite(root, Changes{TileX: 30, TileY: 21, Format: colorFormat, Headers: headers})
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(out, base) {
		t.Fatal("the tile's own colours, given back, changed it")
	}
}

// A tile without vertex colours gets them in every chunk, with the header's flag and offset, once any it
// is given shows, as the client's tiles have them in all or none; and a tile of a client that has none
// (1.12) never does.
func TestRewriteAddsVertexColors(t *testing.T) {
	root, err := BuildTile(hills(), Ring{}, Changes{TileX: 30, TileY: 21})
	if err != nil {
		t.Fatal(err)
	}
	headers := map[int]ChunkHeader{0: {Colors: testColors(3)}, 1: {Colors: NeutralColors()}, 255: {Colors: testColors(4)}}
	out, err := Rewrite(root, Changes{TileX: 30, TileY: 21, Format: colorFormat, Headers: headers})
	if err != nil {
		t.Fatal(err)
	}
	checkLaterOffsets(t, out)
	terrain := mustTerrain(t, out)
	for i, c := range mustColors(t, out) {
		want := headers[i].Colors
		if want == nil {
			want = NeutralColors()
		}
		if !bytes.Equal(c, want) {
			t.Fatalf("chunk %d's colours are not those given", i)
		}
		if terrain.Chunks[i].Flags&mcnkFlagColors == 0 {
			t.Errorf("chunk %d: the header's flag is not set", i)
		}
		if raw := vertexColors(t, out, i); raw[3] != 0xff {
			t.Errorf("chunk %d: alpha %#x, the client's own have 0xff", i, raw[3])
		}
	}
	// Colours that show nowhere are not written, unless the whole map has them.
	neutral := map[int]ChunkHeader{1: {Colors: NeutralColors()}}
	for _, every := range []bool{false, true} {
		format := colorFormat
		format.EveryColor = every
		plain, err := Rewrite(root, Changes{TileX: 30, TileY: 21, Format: format, Headers: neutral})
		if err != nil {
			t.Fatal(err)
		}
		if n := bytes.Count(plain, []byte("VCCM")); n != map[bool]int{false: 0, true: ChunkCount}[every] {
			t.Errorf("every chunk %v: %d of them have vertex colours", every, n)
		}
	}
	old, err := Rewrite(root, Changes{TileX: 30, TileY: 21, Headers: headers})
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(old, []byte("VCCM")) {
		t.Error("a 1.12 tile was given vertex colours")
	}
}

func TestVertexColorsFlag(t *testing.T) {
	wdt := append(chunkBytes("MVER", []byte{18, 0, 0, 0}), chunkBytes("MPHD", append([]byte{0xc}, make([]byte, 31)...))...)
	if ReadVertexColors(wdt) {
		t.Fatal("0xc reads as having vertex colours")
	}
	on, err := SetVertexColors(wdt, true)
	if err != nil || !ReadVertexColors(on) || !ReadBigAlpha(on) || ReadVertexColors(wdt) {
		t.Fatalf("turned on: %v, now %v, 8-bit alpha %v, the original %v", err, ReadVertexColors(on), ReadBigAlpha(on), ReadVertexColors(wdt))
	}
	if again, _ := SetVertexColors(on, true); &again[0] != &on[0] {
		t.Error("a file that has the flag was copied")
	}
	if off, _ := SetVertexColors(on, false); !bytes.Equal(off, wdt) {
		t.Error("turning it off again does not give the file back")
	}
	if _, err := SetVertexColors([]byte{}, true); err == nil {
		t.Error("a file without a header was taken")
	}
}
