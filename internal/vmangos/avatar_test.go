package vmangos

import (
	"encoding/binary"
	"slices"
	"testing"

	"Meld/internal/testclient"
	"Meld/internal/wow"
)

// outfitTable is a CharStartOutfit.dbc of records with n items each.
func outfitTable(n int, records ...[]uint32) []byte {
	b := []byte("WDBC")
	le := binary.LittleEndian
	for _, v := range []int{len(records), 5 + 3*n, 8 + 12*n, 1} {
		b = le.AppendUint32(b, uint32(v))
	}
	for _, r := range records {
		for _, v := range r {
			b = le.AppendUint32(b, v)
		}
	}
	return append(b, 0)
}

// outfitRow is a record: the items are display and inventory type pairs.
func outfitRow(n int, race, class, gender uint32, items ...[2]uint32) []uint32 {
	r := make([]uint32, 2+3*n)
	r[0], r[1] = 1, race|class<<8|gender<<16
	for i := range 3 * n {
		r[2+i] = 0xffffffff
	}
	for i, it := range items {
		r[2+i], r[2+n+i], r[2+2*n+i] = 100+uint32(i), it[0], it[1]
	}
	return r
}

func TestStartOutfits(t *testing.T) {
	for _, n := range []int{12, 24} {
		b := outfitTable(n,
			outfitRow(n, 1, 1, 0, [2]uint32{9891, 4}, [2]uint32{9892, 7}, [2]uint32{10141, 8}, [2]uint32{2380, 17}, [2]uint32{0, 0}),
			outfitRow(n, 1, 1, 1, [2]uint32{1, 4}),
			outfitRow(n, 1, 5, 0, [2]uint32{77, 20}),
			outfitRow(n, 2, 1, 0, [2]uint32{2, 4}),
		)
		got, err := startOutfits(b, 1, 0)
		if err != nil {
			t.Fatal(err)
		}
		// The two-handed weapon (17) stays off, and the robe (20) goes on the chest.
		want := []WornItem{{slotShirt, 9891, 4}, {slotLegs, 9892, 7}, {slotFeet, 10141, 8}}
		if len(got) != 2 || !slices.Equal(got[1], want) || !slices.Equal(got[5], []WornItem{{slotChest, 77, 20}}) {
			t.Errorf("%d items a record: %v", n, got)
		}
	}
	b := outfitTable(12, outfitRow(12, 1, 1, 0))
	binary.LittleEndian.PutUint32(b[4:], 9)
	if _, err := startOutfits(b, 1, 0); err == nil {
		t.Error("a table shorter than its records was read")
	}
}

// Every playable race of a 3.3.5a client has a model, clothes and the loops a runner needs.
func TestWotLKAvatars(t *testing.T) {
	dataDir, err := wow.ResolveDataDir(testclient.WotLKDir(t))
	if err != nil {
		t.Fatal(err)
	}
	for _, race := range []int{1, 2, 3, 4, 5, 6, 7, 8, 10, 11} {
		for gender := range 2 {
			m, err := CharacterAvatar(dataDir, CharacterAppearance{Race: race, Gender: gender}, 1)
			if err != nil {
				t.Fatal(err)
			}
			if m.Model == "" || len(m.Classes) < 5 || m.Scale < 0.5 || m.Scale > 2 || m.Height < 0.8 || m.Height > 4 {
				t.Errorf("race %d gender %d: %q, classes %v, scale %g, height %g", race, gender, m.Model, m.Classes, m.Scale, m.Height)
			}
			// Stand, Walk, Run, Walkbackwards, JumpStart, Jump, JumpEnd, Fall, SwimIdle, Swim, SwimLeft, SwimRight, SwimBackwards.
			for _, id := range []int{0, 4, 5, 13, 37, 38, 39, 40, 41, 42, 43, 44, 45} {
				if !slices.Contains(m.Anims, id) {
					t.Errorf("%s has no animation %d", m.Model, id)
				}
			}
			t.Logf("%s scale %g height %g classes %v", m.Model, m.Scale, m.Height, m.Classes)
		}
	}
}
