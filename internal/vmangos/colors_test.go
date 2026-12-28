package vmangos

import (
	"bytes"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"Meld/internal/adt"
	"Meld/internal/mpq"
	"Meld/internal/testclient"
	"Meld/internal/wow"
)

const colorMap, colorX, colorY = "Test", 30, 20

// colorClient is a client of one archive holding a flat map of 3x3 tiles about (colorX, colorY), whose
// WDT has the given header flags and whose tiles hold no vertex colours.
func colorClient(t *testing.T, archive string, flags byte) string {
	t.Helper()
	mphd := make([]byte, 32)
	mphd[0] = flags
	wdt := wotlkChunk("MVER", []byte{18, 0, 0, 0})
	wdt = append(wdt, wotlkChunk("MPHD", mphd)...)
	wdt, err := BuildWDT(wdt, func(x, y int) bool { return x >= colorX-1 && x <= colorX+1 && y >= colorY-1 && y <= colorY+1 })
	if err != nil {
		t.Fatal(err)
	}
	files := []mpq.File{{Name: wdtPath(colorMap), Data: wdt}, {Name: wdtPath("Azeroth"), Data: wdt}, {Name: `DBFilesClient\Map.dbc`, Data: emptyTable(66)}}
	for y := colorY - 1; y <= colorY+1; y++ {
		for x := colorX - 1; x <= colorX+1; x++ {
			root, err := adt.BuildTile(make([]float32, LatticeSize*LatticeSize), adt.Ring{}, adt.Changes{TileX: x, TileY: y})
			if err != nil {
				t.Fatal(err)
			}
			files = append(files, mpq.File{Name: adt.TilePath(colorMap, x, y, ""), Data: root})
		}
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, archive), mpq.WriteUnmarked(files), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

// wotlkChunk is a chunk of a client's file: its name back to front, its size and its data.
func wotlkChunk(id string, data []byte) []byte {
	return append([]byte{id[3], id[2], id[1], id[0], byte(len(data)), byte(len(data) >> 8), byte(len(data) >> 16), 0}, data...)
}

// colorEdit is a save of the middle tile with the given chunks' vertex colours over neutral ones.
func colorEdit(chunks map[int][]byte) RegionEdit {
	e := RegionEdit{MapName: colorMap, X: colorX, Y: colorY, Size: 1, Heights: EncodeHeights(make([]float32, LatticeSize*LatticeSize)), Objects: []ObjectView{}}
	for c := 0; c < adt.ChunkCount; c++ {
		h := HeaderSpec{Chunk: c, Colors: chunks[c]}
		if h.Colors == nil {
			h.Colors = adt.NeutralColors()
		}
		e.Headers = append(e.Headers, h)
	}
	return e
}

func filesByName(files []mpq.File) map[string][]byte {
	out := map[string][]byte{}
	for _, f := range files {
		out[f.Name] = f.Data
	}
	return out
}

// Painting a region's vertex colours writes them into its tile and along the edges of the tiles beside
// it, and turns them on in the map's WDT, which the client would otherwise pass over them for; reading
// the region back from the patch gives the same colours, and saving it again changes nothing.
func TestRegionColorsSaved(t *testing.T) {
	dir := colorClient(t, "lichking.MPQ", 0)
	red := bytes.Repeat([]byte{200, 20, 30}, adt.ColorVerts)
	// The tile's last chunk, whose corner four tiles share.
	edit := colorEdit(map[int][]byte{255: red})
	// Its neighbours in the block hold the same colours along the edges they share with it, as the editor's one lattice gives them.
	for _, n := range []struct{ chunk, dx, dz int }{{254, -1, 0}, {239, 0, -1}, {238, -1, -1}} {
		colors := edit.Headers[n.chunk].Colors
		adt.EachColorVertex(n.dx*8, n.dz*8, func(v, x, row int) {
			if row%2 == 0 && x >= 0 && row >= 0 {
				copy(colors[v*3:], []byte{200, 20, 30})
			}
		})
	}

	files, res, err := RegionChanges(dir, edit)
	if err != nil {
		t.Fatal(err)
	}
	byName := filesByName(files)
	if len(files) != 5 || res.Changed != 1 || res.Outside != 3 || !res.WDT {
		t.Fatalf("wrote %d files (%d of the block, %d outside, WDT %v), want the tile, the three at its corner and the WDT", len(files), res.Changed, res.Outside, res.WDT)
	}
	if !adt.ReadVertexColors(byName[wdtPath(colorMap)]) {
		t.Error("the WDT does not turn the vertex colours on")
	}
	reasons := map[string]string{}
	for _, c := range DescribeRegion(dir, edit, files) {
		reasons[c.Name] = c.Reason
	}
	if got := reasons[adt.TilePath(colorMap, colorX+1, colorY, "")]; got != besideColorReason {
		t.Errorf("the tile to the east is there as %q", got)
	}
	if got := reasons[wdtPath(colorMap)]; got != shownColorsReason {
		t.Errorf("the WDT is there as %q", got)
	}
	// Every corner two tiles share has one colour.
	lattice := map[[2]int][3]byte{}
	for name, data := range byName {
		if !strings.HasSuffix(name, ".adt") {
			continue
		}
		var tx, ty int
		for y := colorY - 1; y <= colorY+1; y++ {
			for x := colorX - 1; x <= colorX+1; x++ {
				if name == adt.TilePath(colorMap, x, y, "") {
					tx, ty = x, y
				}
			}
		}
		chunks, err := adt.ParseColors(data)
		if err != nil {
			t.Fatal(err)
		}
		for c, colors := range chunks {
			if colors == nil {
				t.Fatalf("%s: chunk %d has no vertex colours beside others that do", name, c)
			}
			adt.EachColorVertex(tx*tileCells+c%16*8, ty*tileCells+c/16*8, func(v, x, row int) {
				k, got := [2]int{x, row}, [3]byte(colors[v*3:v*3+3])
				if was, ok := lattice[k]; ok && was != got {
					t.Errorf("%s: chunk %d's colour at %v is %v, its neighbour's %v", name, c, k, got, was)
				}
				lattice[k] = got
			})
		}
	}

	if _, err := InstallPatch(dir, files); err != nil {
		t.Fatal(err)
	}
	read, err := ReadRegionColors(dir, colorMap, colorX, colorY, 1)
	if err != nil {
		t.Fatal(err)
	}
	if !read.Supported || !read.Shown || read.Cells != tileCells {
		t.Errorf("reads as supported %v, shown %v, %d cells", read.Supported, read.Shown, read.Cells)
	}
	got, err := base64.StdEncoding.DecodeString(read.Colors)
	if err != nil {
		t.Fatal(err)
	}
	width, rows := adt.ColorLattice(tileCells)
	if len(got) != width*rows*3 {
		t.Fatalf("the lattice is %d bytes, want %d", len(got), width*rows*3)
	}
	for c := range edit.Headers {
		want := edit.Headers[c].Colors
		adt.EachColorVertex(c%16*8, c/16*8, func(v, x, row int) {
			if at := (row*width + x) * 3; !bytes.Equal(got[at:at+3], want[v*3:v*3+3]) {
				t.Fatalf("chunk %d vertex %d reads %v, want %v", c, v, got[at:at+3], want[v*3:v*3+3])
			}
		})
	}
	if files, _, err = RegionChanges(dir, edit); err != nil || len(files) != 0 {
		t.Errorf("saving the same colours again writes %d files, %v", len(files), err)
	}
	// Back to neutral, the tiles go back to the client's own; the WDT keeps its flag, which does no harm.
	files, _, err = RegionChanges(dir, colorEdit(nil))
	if err != nil {
		t.Fatal(err)
	}
	byName = filesByName(files)
	for _, d := range [][2]int{{0, 0}, {1, 0}, {0, 1}, {1, 1}} {
		data, ok := byName[adt.TilePath(colorMap, colorX+d[0], colorY+d[1], "")]
		if !ok {
			t.Errorf("tile +%d,+%d keeps the erased colours", d[0], d[1])
			continue
		}
		chunks, _ := adt.ParseColors(data)
		for c, colors := range chunks {
			if colors != nil && !adt.IsNeutral(colors) {
				t.Errorf("tile +%d,+%d chunk %d keeps a colour", d[0], d[1], c)
			}
		}
	}
}

// A save that gives no colours, or only neutral ones to a map without any, writes none; and a 1.12
// client is never given any.
func TestRegionColorsLeftOut(t *testing.T) {
	plain := colorEdit(nil)
	plain.Headers = nil
	painted := colorEdit(map[int][]byte{0: bytes.Repeat([]byte{9}, adt.ColorBytes)})
	for _, c := range []struct {
		name, archive string
		edit          RegionEdit
	}{{"none given", "lichking.MPQ", plain}, {"neutral", "lichking.MPQ", colorEdit(nil)}, {"a 1.12 client", "dbc.MPQ", painted}} {
		files, _, err := RegionChanges(colorClient(t, c.archive, 0), c.edit)
		if err != nil {
			t.Fatal(err)
		}
		if len(files) != 0 {
			t.Errorf("%s: %d files written", c.name, len(files))
		}
	}
	read, err := ReadRegionColors(colorClient(t, "dbc.MPQ", 0), colorMap, colorX, colorY, 1)
	if err != nil || read.Supported || read.Colors != "" {
		t.Errorf("a 1.12 client's region reads as %+v, %v", read, err)
	}
}

// A new map with vertex colours has them in every chunk and says so in its WDT, and one without has
// neither, whatever Azeroth's WDT, its template, says.
func TestNewMapColors(t *testing.T) {
	red := bytes.Repeat([]byte{200, 20, 30}, adt.ColorVerts)
	for _, painted := range []bool{true, false} {
		m := MapSpec{Dir: "New", MapID: 900}
		for x := 0; x < 2; x++ {
			m.Tiles = append(m.Tiles, TileSpec{X: 32 + x, Y: 32, Outer: make([]float32, LatticeSize*LatticeSize)})
		}
		if painted {
			m.Tiles[0].Headers = []HeaderSpec{{Chunk: 3, Colors: red}}
		}
		set, err := mpq.OpenDataDir(colorClient(t, "lichking.MPQ", map[bool]byte{true: 0, false: 2}[painted]))
		if err != nil {
			t.Fatal(err)
		}
		files, err := buildMapFiles(set, m, nil)
		set.Close()
		if err != nil {
			t.Fatal(err)
		}
		for _, f := range files {
			switch fileGroup(f.Name) {
			case "wdt":
				if adt.ReadVertexColors(f.Data) != painted {
					t.Errorf("painted %v: the WDT says otherwise", painted)
				}
			case "tile":
				want := 0
				if painted {
					want = adt.ChunkCount
				}
				if n := bytes.Count(f.Data, []byte("VCCM")); n != want {
					t.Errorf("painted %v: %s has vertex colours in %d chunks, want %d", painted, f.Name, n, want)
				}
			}
		}
	}
}

// The 3.3.5a client's own tiles: a region read and saved with its colours as they are writes nothing,
// and one chunk painted changes that chunk's alone. On Azeroth, which has none, the save turns them on.
func TestWotLKRegionColors(t *testing.T) {
	dataDir, err := wow.ResolveDataDir(testclient.WotLKDir(t))
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		mapName string
		x, y    int
		shown   bool
	}{{"Northrend", 30, 21, true}, {"Azeroth", 31, 49, false}} {
		t.Run(c.mapName, func(t *testing.T) {
			view, err := ReadRegion(dataDir, c.mapName, c.x, c.y, 1)
			if err != nil {
				t.Fatal(err)
			}
			read, err := ReadRegionColors(dataDir, c.mapName, c.x, c.y, 1)
			if err != nil {
				t.Fatal(err)
			}
			if !read.Supported || read.Shown != c.shown || (read.Colors != "") != c.shown {
				t.Fatalf("supported %v, shown %v, %d bytes of colours", read.Supported, read.Shown, len(read.Colors))
			}
			width, _ := adt.ColorLattice(tileCells)
			lattice := adt.NeutralLattice(tileCells)
			if read.Colors != "" {
				if lattice, err = base64.StdEncoding.DecodeString(read.Colors); err != nil {
					t.Fatal(err)
				}
			}
			edit := RegionEdit{MapName: c.mapName, X: c.x, Y: c.y, Size: 1, Heights: EncodeHeights(view.Heights), Objects: view.Objects, HasLiquids: true, Liquids: view.Liquids}
			headers := func() []HeaderSpec {
				out := make([]HeaderSpec, adt.ChunkCount)
				for i := range out {
					colors := make([]byte, adt.ColorBytes)
					adt.EachColorVertex(i%16*8, i/16*8, func(v, x, row int) { copy(colors[v*3:v*3+3], lattice[(row*width+x)*3:]) })
					out[i] = HeaderSpec{Chunk: i, Colors: colors}
				}
				return out
			}
			edit.Headers = headers()
			files, _, err := RegionChanges(dataDir, edit)
			if err != nil {
				t.Fatal(err)
			}
			if len(files) != 0 {
				t.Errorf("the client's own colours, given back, write %d files", len(files))
			}
			// The middle of chunk (8, 8), which no other chunk shares.
			at := ((2*(8*8+4)+1)*width + 8*8 + 4) * 3
			copy(lattice[at:], []byte{255, 0, 64})
			edit.Headers = headers()
			if files, _, err = RegionChanges(dataDir, edit); err != nil {
				t.Fatal(err)
			}
			if err := checkWritable(dataDir, files); err != nil {
				t.Errorf("the guard refuses the save's files: %v", err)
			}
			byName := filesByName(files)
			if _, wdt := byName[wdtPath(c.mapName)]; wdt == c.shown || len(files) != map[bool]int{true: 1, false: 2}[c.shown] {
				t.Errorf("wrote %d files, the WDT among them: %v", len(files), wdt)
			}
			set, err := mpq.OpenDataDir(dataDir)
			if err != nil {
				t.Fatal(err)
			}
			defer set.Close()
			own, err := readUnpatched(set, adt.TilePath(c.mapName, c.x, c.y, ""))
			if err != nil {
				t.Fatal(err)
			}
			out := byName[adt.TilePath(c.mapName, c.x, c.y, "")]
			if !adt.ColorsOnly(own, out) {
				t.Error("the tile changed in more than its colours")
			}
			was, _ := adt.ParseColors(own)
			now, _ := adt.ParseColors(out)
			changed := 0
			for i := range now {
				if was[i] == nil {
					was[i] = adt.NeutralColors()
				}
				if !bytes.Equal(was[i], now[i]) {
					changed++
				}
			}
			if changed != 1 {
				t.Errorf("%d chunks have other colours, want the one painted", changed)
			}
		})
	}
}
