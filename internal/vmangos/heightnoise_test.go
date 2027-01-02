package vmangos

import (
	"bytes"
	"encoding/binary"
	"math"
	"math/rand"
	"testing"

	"Meld/internal/adt"
)

// A sample two chunks share differs in its last bits between them, by a float step of the higher base:
// near zero in a chunk that stands high that is far over a step of the sample itself. The save must not
// take it for an edit, or it rewrites a tile nobody touched and the normals of those beside it.
func TestHeightNoiseFollowsTheChunksBase(t *testing.T) {
	const step = 0x1p-16 // a float32 step of 200
	terrain := func() *adt.Terrain {
		c := adt.Chunk{Position: [3]float32{0, 0, 200}}
		for i := range c.Heights {
			c.Heights[i] = 0.01
		}
		return &adt.Terrain{Chunks: []adt.Chunk{c}}
	}
	lattice := func(d float32) []float32 {
		out := make([]float32, LatticeSize*LatticeSize)
		for i := range out {
			out[i] = 0.01
		}
		out[3*LatticeSize+4] += d
		return out
	}
	want := terrain().Chunks[0].Heights
	for _, d := range []float32{step, -step, 2 * step} {
		got := terrain()
		patchHeights(got, nil, lattice(d))
		if got.Chunks[0].Heights != want {
			t.Errorf("a height %g off was taken for an edit", d)
		}
	}
	got := terrain()
	patchHeights(got, nil, lattice(SculptedEps))
	if h := got.Chunks[0].Heights[3*17+4]; math.Abs(float64(h)-0.01-SculptedEps) > step {
		t.Errorf("an edit of %g yards was lost: %g", SculptedEps, h)
	}
}

// A tile sculpted, saved, opened again and saved as it opened is the same file: its heights come back through
// each chunk's base, a float step off what was written, and the middles of its sculpted cells with them.
func TestSculptedTileOpenedAgainIsTheSame(t *testing.T) {
	for seed := range int64(12) {
		sculptTwice(t, seed)
	}
}

func sculptTwice(t *testing.T, seed int64) {
	t.Helper()
	rng := rand.New(rand.NewSource(seed))
	ground := flatTile(0)
	for i := range ground {
		ground[i] = 40 + 30*rng.Float32()
	}
	root, err := adt.BuildTile(ground, adt.Ring{}, adt.Changes{TileX: 32, TileY: 48})
	if err != nil {
		t.Fatal(err)
	}
	// Built chunks all stand on 0; the client's each have a base of their own.
	for p, i := 0, 0; p+8 <= len(root); p += 8 + int(binary.LittleEndian.Uint32(root[p+4:])) {
		if string(root[p:p+4]) != "KNCM" {
			continue
		}
		base := 60 + 0.377*float32(i)
		i++
		binary.LittleEndian.PutUint32(root[p+8+0x70:], math.Float32bits(base))
		rel := root[p+int(binary.LittleEndian.Uint32(root[p+8+0x14:]))+8:]
		for s := range adt.HeightCount {
			binary.LittleEndian.PutUint32(rel[s*4:], math.Float32bits(math.Float32frombits(binary.LittleEndian.Uint32(rel[s*4:]))-base))
		}
	}
	view, err := viewOf(root, false)
	if err != nil {
		t.Fatal(err)
	}
	for i := range view.Heights {
		if rng.Intn(4) == 0 {
			view.Heights[i] = -20 + 9*rng.Float32()
		}
	}
	saved, err := patchTileHeights(root, nil, view.Heights, nil)
	if err != nil {
		t.Fatal(err)
	}
	if view, err = viewOf(saved, false); err != nil {
		t.Fatal(err)
	}
	again, err := patchTileHeights(root, saved, view.Heights, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(again, saved) {
		t.Errorf("seed %d: saving a tile as it opened wrote other heights or normals", seed)
	}
	if without, _ := patchTileHeights(root, nil, view.Heights, nil); bytes.Equal(without, saved) {
		t.Error("the tile's heights came back to the bit: the test shows nothing")
	}
}
