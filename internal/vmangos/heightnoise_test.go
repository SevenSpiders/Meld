package vmangos

import (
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
		patchHeights(got, lattice(d))
		if got.Chunks[0].Heights != want {
			t.Errorf("a height %g off was taken for an edit", d)
		}
	}
	got := terrain()
	patchHeights(got, lattice(SculptedEps))
	if h := got.Chunks[0].Heights[3*17+4]; h != 0.01+SculptedEps {
		t.Errorf("an edit of %g yards was lost: %g", SculptedEps, h)
	}
}
