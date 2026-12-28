package vmangos

import (
	"encoding/base64"
	"errors"
	"fmt"

	"Meld/internal/adt"
	"Meld/internal/clientbuild"
	"Meld/internal/mpq"
)

// The ground's vertex colours between the 3.3.5a client's tiles, which hold a chunk's together, and the
// editor, which holds a map's as one lattice (both in adt/colors.go).

// RegionColors is a region's vertex colours for the editor.
type RegionColors struct {
	// Supported says the client has vertex colours at all (3.3.5a).
	Supported bool `json:"supported"`
	// Shown says the map's WDT has the client draw them; without, a save that has some turns it on.
	Shown bool `json:"shown"`
	// Cells is the region's cells a side, and Colors its lattice (red, green and blue a vertex, base64);
	// empty when every vertex is neutral.
	Cells  int    `json:"cells"`
	Colors string `json:"colors"`
}

// ReadRegionColors reads the vertex colours of the size x size block of tiles at (x, y) of the named
// map. A chunk without any is neutral, as the client draws it.
func ReadRegionColors(dataDir, mapName string, x, y, size int) (*RegionColors, error) {
	if err := checkRegion(x, y, size); err != nil {
		return nil, err
	}
	set, err := mpq.OpenDataDir(dataDir)
	if err != nil {
		return nil, err
	}
	defer set.Close()
	out := &RegionColors{Cells: size * tileCells, Supported: set.Build().AtLeast(clientbuild.WotLK)}
	if !out.Supported {
		return out, nil
	}
	wdt, err := set.ReadFile(wdtPath(mapName))
	if err != nil {
		return nil, err
	}
	out.Shown = adt.ReadVertexColors(wdt)
	lattice := adt.NeutralLattice(out.Cells)
	for j := 0; j < size; j++ {
		for i := 0; i < size; i++ {
			root, err := set.ReadFile(adt.TilePath(mapName, x+i, y+j, ""))
			if err != nil {
				return nil, err
			}
			chunks, err := adt.ParseColors(root)
			if err != nil {
				return nil, fmt.Errorf("tile %d_%d: %w", x+i, y+j, err)
			}
			adt.LayColors(lattice, out.Cells, chunks, i*tileCells, j*tileCells)
		}
	}
	if !adt.IsNeutral(lattice) {
		out.Colors = base64.StdEncoding.EncodeToString(lattice)
	}
	return out, nil
}

// wdtPath is a map's WDT in the archives.
func wdtPath(mapName string) string { return fmt.Sprintf(`World\Maps\%s\%s.wdt`, mapName, mapName) }

// mapHasColors says whether any chunk of the map is given vertex colours that show.
func mapHasColors(m MapSpec) bool {
	for _, t := range m.Tiles {
		for _, h := range t.Headers {
			if len(h.Colors) == adt.ColorBytes && !adt.IsNeutral(h.Colors) {
				return true
			}
		}
	}
	return false
}

// regionColors finishes a region save's vertex colours, which its tiles among files already hold: the
// tiles around the block take the block's colours along the edge they share, as the client's own tiles
// agree there, and the map's WDT has the client draw them when it did not and the block has any. A
// tile of files is changed there and any other one added. A save that gives no colours adds nothing.
func regionColors(set *mpq.Set, e RegionEdit, files []mpq.File, format adt.Format) ([]mpq.File, error) {
	if !format.VertexColors {
		return files, nil
	}
	perRow := ChunksPerTileSide * e.Size
	given := map[int][]byte{}
	shows := false
	for _, h := range e.Headers {
		if len(h.Colors) == adt.ColorBytes {
			given[h.Chunk] = h.Colors
			shows = shows || !adt.IsNeutral(h.Colors)
		}
	}
	if len(given) == 0 {
		return files, nil
	}

	// The block's colours at the corners along its edge, by their place in its lattice.
	type corner struct{ x, z int }
	edge := map[corner][3]byte{}
	last := perRow * adt.CellsPerChunk
	for c, colors := range given {
		cx, cz := c%perRow, c/perRow
		if cx > 0 && cz > 0 && cx < perRow-1 && cz < perRow-1 {
			continue
		}
		adt.EachColorVertex(cx*adt.CellsPerChunk, cz*adt.CellsPerChunk, func(v, x, row int) {
			if z := row / 2; row%2 == 0 && (x == 0 || z == 0 || x == last || z == last) {
				edge[corner{x, z}] = [3]byte(colors[v*3 : v*3+3])
			}
		})
	}
	at := make(map[string]int, len(files))
	for i, f := range files {
		at[f.Name] = i
	}
	for dy := -1; dy <= e.Size; dy++ {
		for dx := -1; dx <= e.Size; dx++ {
			tx, ty := e.X+dx, e.Y+dy
			if dx >= 0 && dy >= 0 && dx < e.Size && dy < e.Size || tx < 0 || ty < 0 || tx >= MapTiles || ty >= MapTiles {
				continue
			}
			name := adt.TilePath(e.MapName, tx, ty, "")
			var root []byte
			i, written := at[name]
			if written {
				root = files[i].Data
			} else {
				b, err := set.ReadFile(name)
				if errors.Is(err, mpq.ErrNotFound) {
					continue // the map has no ground there
				}
				if err != nil {
					return nil, err
				}
				root = b
			}
			own, err := adt.ParseColors(root)
			if err != nil {
				return nil, fmt.Errorf("tile %d_%d: %w", tx, ty, err)
			}
			ch := adt.Changes{TileX: tx, TileY: ty, Format: format, Headers: map[int]adt.ChunkHeader{}}
			for c, colors := range own {
				if colors == nil {
					colors = adt.NeutralColors()
				}
				changed := false
				cx := dx*tileCells + c%adt.ChunksPerTile*adt.CellsPerChunk
				cz := dy*tileCells + c/adt.ChunksPerTile*adt.CellsPerChunk
				if cx < -adt.CellsPerChunk || cz < -adt.CellsPerChunk || cx > last || cz > last {
					continue
				}
				adt.EachColorVertex(cx, cz, func(v, x, row int) {
					if want, ok := edge[corner{x, row / 2}]; ok && row%2 == 0 && [3]byte(colors[v*3:v*3+3]) != want {
						copy(colors[v*3:], want[:])
						changed = true
					}
				})
				if changed {
					ch.Headers[c] = adt.ChunkHeader{Colors: colors}
				}
			}
			if len(ch.Headers) == 0 {
				continue
			}
			data, err := adt.Rewrite(root, ch)
			if err != nil {
				return nil, fmt.Errorf("tile %d_%d: %w", tx, ty, err)
			}
			if written {
				files[i].Data = data
			} else {
				files = append(files, mpq.File{Name: name, Data: data})
			}
		}
	}

	if shows {
		wdt, err := set.ReadFile(wdtPath(e.MapName))
		if err != nil {
			return nil, err
		}
		if !adt.ReadVertexColors(wdt) {
			if wdt, err = adt.SetVertexColors(wdt, true); err != nil {
				return nil, err
			}
			files = append(files, mpq.File{Name: wdtPath(e.MapName), Data: wdt})
		}
	}
	return files, nil
}
