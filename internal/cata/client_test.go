package cata_test

import (
	"errors"
	"math"
	"sort"
	"strings"
	"testing"

	"Meld/internal/adt"
	"Meld/internal/cata"
	"Meld/internal/mpq"
	"Meld/internal/testclient"
	"Meld/internal/wow"
)

// TestCataClientTiles reads tiles from all over the 4.3.4 client the way the editor does: joined, and
// through every reader of a 3.3.5a tile. A tile read wrong shows as chunks that don't meet, blends that
// stay blank, water far from the ground, or names that are no files.
//
//	WOW434_DIR=/path/to/a/4.3.4/client go test ./internal/cata/ -run CataClient -v
func TestCataClientTiles(t *testing.T) {
	data, err := wow.ResolveDataDir(testclient.CataDir(t))
	if err != nil {
		t.Fatal(err)
	}
	set, err := mpq.OpenDataDir(data)
	if err != nil {
		t.Fatal(err)
	}
	defer set.Close()
	byMap := map[string][]string{}
	for _, name := range set.List() {
		if cata.IsTileRoot(name) {
			dir := strings.ToLower(strings.Split(strings.ReplaceAll(name, "/", `\`), `\`)[2])
			byMap[dir] = append(byMap[dir], name)
		}
	}
	if len(byMap) == 0 {
		t.Fatal("the client lists no tile")
	}
	maps := make([]string, 0, len(byMap))
	for m := range byMap {
		maps = append(maps, m)
	}
	sort.Strings(maps)
	missing := map[string]bool{}
	names, tilesRead := map[string]bool{}, 0
	for _, m := range maps {
		wdt, err := set.ReadFile(`World\Maps\` + m + `\` + m + `.wdt`)
		if err != nil {
			t.Logf("%s: %d tiles and no map file", m, len(byMap[m]))
			continue
		}
		tiles, bigAlpha := byMap[m], adt.ReadBigAlpha(wdt)
		sort.Strings(tiles)
		n, layers, alphas, painted, models, colors, seams := 0, 0, 0, 0, 0, 0, 0
		kinds, liquidIDs, far := map[int]int{}, map[int]int{}, 0
		for i := 0; i < len(tiles); i += max(1, len(tiles)/12) {
			name := tiles[i]
			root, err := set.ReadFile(name)
			if errors.Is(err, mpq.ErrNotFound) {
				continue // never downloaded (mpq's holes.go)
			}
			if err != nil {
				t.Errorf("%s: %v", name, err)
				continue
			}
			n++
			terrain, err := adt.ParseTerrain(root)
			if err != nil {
				t.Errorf("%s: the ground: %v", name, err)
				continue
			}
			if len(terrain.Chunks) != 256 {
				t.Errorf("%s: %d chunks", name, len(terrain.Chunks))
				continue
			}
			lo, hi := float32(math.Inf(1)), float32(math.Inf(-1))
			for k, ch := range terrain.Chunks {
				for _, h := range ch.Heights {
					lo, hi = min(lo, h), max(hi, h)
				}
				// The chunk to the east starts where this one ends.
				if k%16 < 15 {
					for r := range 9 {
						if d := ch.Heights[r*17+8] - terrain.Chunks[k+1].Heights[r*17]; d > 0.05 || d < -0.05 {
							seams++
							break
						}
					}
				}
			}
			if lo < -5000 || hi > 5000 {
				t.Errorf("%s: the ground lies from %g to %g", name, lo, hi)
			}
			textures, err := adt.ParseTextures(root, bigAlpha, terrain)
			if err != nil {
				t.Errorf("%s: the paint: %v", name, err)
				continue
			}
			for _, ch := range textures.Chunks {
				layers += len(ch.Layers)
				for _, l := range ch.Layers {
					names[strings.ToLower(l.Texture)] = true
				}
				for _, a := range ch.Alpha {
					alphas++
					for _, v := range a {
						if v != 0 {
							painted++
							break
						}
					}
				}
			}
			placed, err := adt.ParsePlacements(root)
			if err != nil {
				t.Errorf("%s: the models: %v", name, err)
			}
			models += len(placed)
			for _, p := range placed {
				names[strings.ToLower(p.Name)] = true
			}
			liquids, err := adt.ParseLiquids(root)
			if err != nil {
				t.Errorf("%s: the liquids: %v", name, err)
			}
			for _, l := range liquids {
				kinds[l.Type]++
				liquidIDs[l.LiquidID]++
				if l.Type == adt.LiquidOcean {
					continue // the deep sea
				}
				for c, on := range l.Cells {
					if h := l.Heights[c/8*9+c%8]; on && (h < lo-300 || h > hi+300) {
						far++
						break
					}
				}
			}
			if c, err := adt.ParseColors(root); err != nil {
				t.Errorf("%s: the vertex colours: %v", name, err)
			} else if c != nil {
				colors++
			}
			if _, err := adt.LayerEffects(root); err != nil {
				t.Errorf("%s: the ground effects: %v", name, err)
			}
		}
		tilesRead += n
		t.Logf("%s: %d of %d tiles, 8-bit alpha %v, %d layers, %d of %d blends painted, %d models, liquids by kind %v and row %v, %d tiles with colours, %d open seams", m, n, len(tiles), bigAlpha, layers, painted, alphas, models, kinds, liquidIDs, colors, seams)
		if painted*10 < alphas*7 {
			t.Errorf("%s: only %d of %d blends paint something", m, painted, alphas)
		}
		if seams*50 > n*240 {
			t.Errorf("%s: %d chunks of %d tiles don't meet their neighbour", m, seams, n)
		}
		if far > 0 {
			t.Errorf("%s: %d liquids lie far from the ground", m, far)
		}
	}
	for name := range names {
		if !set.Has(name) && !set.Has(strings.TrimSuffix(strings.TrimSuffix(name, ".mdx"), ".mdl")+".m2") {
			missing[name] = true
		}
	}
	holes := set.BuildInfo().Warning
	t.Logf("%d tiles read, of %d textures and models %d are not in the client. %s", tilesRead, len(names), len(missing), holes)
	if len(missing)*50 > len(names) && holes == "" {
		some := make([]string, 0, 5)
		for name := range missing {
			if len(some) < 5 {
				some = append(some, name)
			}
		}
		t.Errorf("%d of %d textures and models the tiles name are not in the client: %s", len(missing), len(names), strings.Join(some, ", "))
	}
}
