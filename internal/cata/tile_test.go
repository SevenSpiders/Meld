package cata_test

import (
	"bytes"
	"encoding/binary"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"Meld/internal/adt"
	"Meld/internal/cata"
	"Meld/internal/mpq"
	"Meld/internal/testclient"
	"Meld/internal/wow"
)

func le32(b []byte, at int) int { return int(binary.LittleEndian.Uint32(b[at:])) }

func name(b []byte) string { return string([]byte{b[3], b[2], b[1], b[0]}) }

func add(out []byte, id string, data []byte) []byte {
	out = append(out, id[3], id[2], id[1], id[0])
	out = binary.LittleEndian.AppendUint32(out, uint32(len(data)))
	return append(out, data...)
}

// sub is the sub-chunk that field of an MCNK's header points at, size bytes of it when size isn't -1.
func sub(m []byte, field, size int) []byte {
	at := le32(m, field)
	if at == 0 || at > len(m) {
		return nil
	}
	if size < 0 {
		size = le32(m, at-4)
	}
	return m[at : at+size]
}

// split cuts a 3.3.5a tile into a 4.x client's three files. The headers' offsets and counts are filled
// with nonsense, since that client reads none of them.
func split(root []byte) (tile cata.SplitTile) {
	version := add(nil, "MVER", []byte{18, 0, 0, 0})
	ground, objects, textures := bytes.Clone(version), bytes.Clone(version), bytes.Clone(version)
	for pos := 0; pos+8 <= len(root); {
		id, data := name(root[pos:]), root[pos+8:pos+8+le32(root, pos+4)]
		pos += 8 + len(data)
		switch id {
		case "MHDR", "MH2O", "MFBO":
			ground = add(ground, id, data)
		case "MTEX", "MTXF":
			textures = add(textures, id, data)
		case "MMDX", "MMID", "MWMO", "MWID", "MDDF", "MODF":
			objects = add(objects, id, data)
		case "MCNK":
			header := bytes.Clone(data[:0x80])
			doodads := le32(data, 0x10) * 4
			for _, f := range []int{0x0c, 0x10, 0x14, 0x18, 0x1c, 0x20, 0x24, 0x28, 0x2c, 0x30, 0x38, 0x58, 0x74} {
				binary.LittleEndian.PutUint32(header[f:], 0xdeadbeef)
			}
			g := add(header, "MCVT", sub(data, 0x14, -1))
			if le32(data, 0)&0x40 != 0 {
				g = add(g, "MCCV", sub(data, 0x74, -1))
			}
			g = add(g, "MCNR", sub(data, 0x18, 448)) // its padding inside its size there
			ground = add(ground, "MCNK", g)
			refs := sub(data, 0x20, -1)
			o := add(nil, "MCRD", refs[:doodads])
			objects = add(objects, "MCNK", add(o, "MCRW", refs[doodads:]))
			t := add(nil, "MCLY", sub(data, 0x1c, -1))
			if le32(data, 0x30) > 8 && le32(data, 0x2c) != 0 {
				t = add(t, "MCSH", sub(data, 0x2c, 512))
			}
			alpha := []byte(nil)
			if n := le32(data, 0x28) - 8; n > 0 {
				alpha = sub(data, 0x24, n)
			}
			textures = add(textures, "MCNK", add(t, "MCAL", alpha))
		}
	}
	return cata.SplitTile{Root: ground, Objects: objects, Textures: textures}
}

// same checks that two tiles read the same through every reader of adt.
func same(t *testing.T, want, got []byte, bigAlpha bool) {
	t.Helper()
	read := func(b []byte) (out [6]any) {
		terrain, err := adt.ParseTerrain(b)
		if err != nil {
			t.Fatal(err)
		}
		textures, err := adt.ParseTextures(b, bigAlpha, terrain)
		if err != nil {
			t.Fatal(err)
		}
		placed, err := adt.ParsePlacements(b)
		if err != nil {
			t.Fatal(err)
		}
		liquids, err := adt.ParseLiquids(b)
		if err != nil {
			t.Fatal(err)
		}
		colors, err := adt.ParseColors(b)
		if err != nil {
			t.Fatal(err)
		}
		effects, err := adt.LayerEffects(b)
		if err != nil {
			t.Fatal(err)
		}
		return [6]any{terrain, textures, placed, liquids, colors, effects}
	}
	w, g := read(want), read(got)
	for i, what := range []string{"ground", "paint", "models", "liquids", "vertex colours", "ground effects"} {
		if !reflect.DeepEqual(w[i], g[i]) {
			t.Errorf("the joined tile's %s are not the tile's own", what)
		}
	}
}

// hills is a 3.3.5a tile with everything in it: heights, two layers of paint, a tree and a house, a
// pond, a shadow, a hole and vertex colours.
func hills(t *testing.T) []byte {
	t.Helper()
	outer := make([]float32, 129*129)
	for i := range outer {
		outer[i] = float32(math.Sin(float64(i%129)/9)*10 + float64(i/129)/4)
	}
	alpha := make([]byte, 64*64)
	for i := range alpha {
		alpha[i] = byte(i % 16 * 17)
	}
	colors := adt.NeutralColors()
	colors[0], colors[7] = 0x20, 0xc0
	hole := uint16(0x0081)
	shadow := make([]byte, adt.ShadowBytes)
	shadow[9] = 0x5a
	pond := adt.Liquid{Type: adt.LiquidWater, LiquidID: 5}
	for i := range pond.Heights {
		pond.Heights[i], pond.Depth[i] = 3+float32(i)/100, byte(i)
	}
	pond.Cells[9], pond.Cells[10] = true, true
	b, err := adt.BuildTile(outer, adt.Ring{}, adt.Changes{
		TileX: 32, TileY: 48,
		Format:  adt.Format{MH2O: true, VertexColors: true},
		Paint:   map[int]adt.ChunkPaint{17: {Layers: []adt.Layer{{Texture: `Tileset\A.blp`}, {Texture: `Tileset\B.blp`, Alpha: alpha, Effect: 7}}}},
		Headers: map[int]adt.ChunkHeader{17: {AreaID: 12, Holes: &hole, Shadow: shadow, Colors: colors}},
		Liquids: map[int][]adt.Liquid{17: {pond}},
		Add: []adt.Object{
			{Kind: adt.M2, Name: `World\Tree.m2`, Position: [3]float32{32*adt.TileSize + 60, 5, 48*adt.TileSize + 60}, Scale: 1.5},
			{Kind: adt.WMO, Name: `World\House.wmo`, Position: [3]float32{32*adt.TileSize + 90, 5, 48*adt.TileSize + 60}, Scale: 1},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestJoin(t *testing.T) {
	whole := hills(t)
	joined, err := cata.Join(split(whole))
	if err != nil {
		t.Fatal(err)
	}
	same(t, whole, joined, false)
	// The writer takes it as it is: a rewrite with no change reads the same again.
	again, err := adt.Rewrite(joined, adt.Changes{Format: adt.Format{MH2O: true, VertexColors: true}})
	if err != nil {
		t.Fatal(err)
	}
	same(t, whole, again, false)

	// A tile that isn't split is given back as it is.
	if got, err := cata.Join(cata.SplitTile{Root: whole}); err != nil || &got[0] != &whole[0] {
		t.Errorf("a tile in one file was changed: %v", err)
	}
	// A tile without models has no _obj0 file.
	bare := split(whole)
	bare.Objects = nil
	if got, err := cata.Join(bare); err != nil {
		t.Error(err)
	} else if placed, err := adt.ParsePlacements(got); err != nil || len(placed) != 0 {
		t.Errorf("%d models without the file of them, %v", len(placed), err)
	}
	// Nor paint without its _tex0 file, and one without either is still no whole tile.
	bare.Textures = nil
	got, err := cata.Join(bare)
	if err != nil {
		t.Fatal(err)
	}
	terrain, err := adt.ParseTerrain(got)
	if err != nil {
		t.Fatal(err)
	}
	if paint, err := adt.ParseTextures(got, false, terrain); err != nil || len(paint.Chunks[17].Layers) != 0 {
		t.Errorf("paint without the file of it: %v", err)
	}
	if want, _ := adt.ParseTerrain(whole); !reflect.DeepEqual(want.Chunks[17].Heights, terrain.Chunks[17].Heights) {
		t.Error("the ground without its models and paint is another")
	}
	// A cut file is an error, not a tile with parts missing.
	cut := split(whole)
	cut.Textures = cut.Textures[:len(cut.Textures)/2]
	if _, err := cata.Join(cut); err == nil {
		t.Error("half a _tex0 file was taken")
	}
}

// chunkOf finds the payload of the k-th chunk named id in a file, for a test to change.
func chunkOf(file []byte, id string, k int) []byte {
	for pos := 0; pos+8 <= len(file); pos += 8 + le32(file, pos+4) {
		if name(file[pos:]) == id {
			if k == 0 {
				return file[pos+8 : pos+8+le32(file, pos+4)]
			}
			k--
		}
	}
	return nil
}

// The high-resolution holes of later clients are passed over, as the 4.3.4 client does: its own 4x4
// holes are read whatever that flag says.
func TestJoinHoles(t *testing.T) {
	whole := hills(t)
	s := split(whole)
	header := chunkOf(s.Root, "MCNK", 17)
	binary.LittleEndian.PutUint32(header, uint32(le32(header, 0))|0x10000)
	joined, err := cata.Join(s)
	if err != nil {
		t.Fatal(err)
	}
	same(t, whole, joined, false)
}

// A layer whose vertex format is a LiquidObject row covers its whole chunk, in the format its liquid's
// material names, and one whose liquid has none lies flat at its height.
func TestJoinLiquidObjects(t *testing.T) {
	liquids := make([]byte, 256*12)
	layer := func(chunk, liquid, format int, level float32, vertices []byte) {
		at := len(liquids)
		b := make([]byte, 24)
		binary.LittleEndian.PutUint16(b, uint16(liquid))
		binary.LittleEndian.PutUint16(b[2:], uint16(format))
		binary.LittleEndian.PutUint32(b[4:], math.Float32bits(level))
		binary.LittleEndian.PutUint32(b[8:], math.Float32bits(level))
		copy(b[12:], []byte{3, 3, 1, 1}) // a rectangle that isn't meant
		if vertices != nil {
			binary.LittleEndian.PutUint32(b[20:], uint32(at+24))
		}
		liquids = append(append(liquids, b...), vertices...)
		binary.LittleEndian.PutUint32(liquids[chunk*12:], uint32(at))
		binary.LittleEndian.PutUint32(liquids[chunk*12+4:], 1)
	}
	// Format 3: 81 heights, 81 texture coordinates, 81 depths.
	vertices := make([]byte, 81*9)
	for i := range 81 {
		binary.LittleEndian.PutUint32(vertices[i*4:], math.Float32bits(20+float32(i)))
		vertices[81*8+i] = byte(100 + i)
	}
	layer(0, 401, 42, 20, vertices)
	layer(1, 999, 77, 8, vertices)
	layer(2, 2, 42, 0, nil)

	s := split(hills(t))
	ground := []byte(nil)
	for pos := 0; pos+8 <= len(s.Root); pos += 8 + le32(s.Root, pos+4) {
		if id := name(s.Root[pos:]); id != "MH2O" {
			ground = add(ground, id, s.Root[pos+8:pos+8+le32(s.Root, pos+4)])
		} else {
			ground = add(ground, "MH2O", liquids)
		}
	}
	s.Root = ground
	s.VertexFormat = func(liquid int) int {
		if liquid == 401 {
			return 3
		}
		return -1
	}
	joined, err := cata.Join(s)
	if err != nil {
		t.Fatal(err)
	}
	got, err := adt.ParseLiquids(joined)
	if err != nil || len(got) != 3 {
		t.Fatalf("%d layers, %v; want 3", len(got), err)
	}
	for i, l := range got {
		for c, on := range l.Cells {
			if !on {
				t.Fatalf("layer %d leaves cell %d uncovered", i, c)
			}
		}
	}
	if l := got[0]; l.Heights[80] != 100 || l.Depth[80] != 180 {
		t.Errorf("format 3's last vertex is at %g, depth %d; want 100 and 180", l.Heights[80], l.Depth[80])
	}
	if l := got[1]; l.Heights[0] != 8 || l.Heights[80] != 8 {
		t.Errorf("a liquid of no format lies at %g to %g, want 8", l.Heights[0], l.Heights[80])
	}
	if l := got[2]; l.Type != adt.LiquidOcean || l.Heights[40] != 0 || l.Depth[40] != 255 {
		t.Errorf("the sea reads as %d at %g, depth %d", l.Type, l.Heights[40], l.Depth[40])
	}
}

// The paint of a tile whose maps are halved (MAMP) comes back at 64 texels a side, each the one it
// stands for.
func TestJoinHalvedMaps(t *testing.T) {
	for _, bigAlpha := range []bool{false, true} {
		s := split(hills(t))
		s.BigAlpha = bigAlpha
		at := func(x, y int) byte { return byte((x/2 + y/2) % 16 * 17) }
		small := make([]byte, 32*32)
		for i := range small {
			small[i] = byte((i%32 + i/32) % 16 * 17)
		}
		if !bigAlpha {
			packed := make([]byte, 32*32/2)
			for i := range packed {
				packed[i] = small[i*2]/17 | small[i*2+1]/17<<4
			}
			small = packed
		}
		shadow := make([]byte, 32*32/8)
		shadow[0] = 2 // the second texel of the first row
		textures := []byte(nil)
		n := 0
		for pos := 0; pos+8 <= len(s.Textures); pos += 8 + le32(s.Textures, pos+4) {
			id, data := name(s.Textures[pos:]), s.Textures[pos+8:pos+8+le32(s.Textures, pos+4)]
			if id == "MCNK" {
				if n == 17 {
					layers := bytes.Clone(chunkOf(data, "MCLY", 0))
					binary.LittleEndian.PutUint32(layers[16+4:], 0x100)
					binary.LittleEndian.PutUint32(layers[16+8:], 0)
					data = add(add(add(nil, "MCLY", layers), "MCSH", shadow), "MCAL", small)
				}
				n++
			}
			textures = add(textures, id, data)
			if id == "MVER" {
				textures = add(textures, "MAMP", []byte{1, 0, 0, 0})
			}
		}
		s.Textures = textures
		header := chunkOf(s.Root, "MCNK", 17)
		binary.LittleEndian.PutUint32(header, uint32(le32(header, 0))|0x8000) // no edge to repeat
		joined, err := cata.Join(s)
		if err != nil {
			t.Fatal(err)
		}
		terrain, err := adt.ParseTerrain(joined)
		if err != nil {
			t.Fatal(err)
		}
		paint, err := adt.ParseTextures(joined, bigAlpha, terrain)
		if err != nil {
			t.Fatal(err)
		}
		got := paint.Chunks[17].Alpha[0]
		for y := range 64 {
			for x := range 64 {
				if got[y*64+x] != at(x, y) {
					t.Fatalf("8-bit %v: texel %d,%d is %d, want %d", bigAlpha, x, y, got[y*64+x], at(x, y))
				}
			}
		}
		if s := terrain.Chunks[17].Shadow; len(s) != 512 || s[0] != 0x0c || s[8] != 0x0c || s[16] != 0 {
			t.Errorf("the shadow's first rows are % x", s[:24])
		}
	}
}

func TestIsTileRoot(t *testing.T) {
	for path, want := range map[string]bool{
		`World\Maps\Azeroth\Azeroth_32_48.adt`: true, `world/maps/deephome/deephome_1_2.ADT`: true,
		`World\Maps\Azeroth\Azeroth_32_48_obj0.adt`: false, `World\Maps\Azeroth\Azeroth_32_48_tex0.adt`: false,
		`World\Maps\Azeroth\Azeroth_32_48_TEX1.adt`: false, `World\Maps\Azeroth\Azeroth.wdt`: false, `x_1_2.adt`: false,
	} {
		if got := cata.IsTileRoot(path); got != want {
			t.Errorf("IsTileRoot(%s) = %v", path, got)
		}
	}
}

// A set of a 4.3.4 client gives a tile as one file, read through its archives and updates.
func TestSetReadsSplitTiles(t *testing.T) {
	whole := hills(t)
	s := split(whole)
	data := filepath.Join(t.TempDir(), "Data")
	if err := os.MkdirAll(data, 0o755); err != nil {
		t.Fatal(err)
	}
	const stem = `World\Maps\Test\Test_32_48`
	for file, files := range map[string][]mpq.File{
		"art.MPQ":   {{Name: `Tileset\A.blp`, Data: []byte("a")}},
		"world.MPQ": {{Name: stem + ".adt", Data: s.Root}, {Name: stem + "_obj0.adt", Data: s.Objects}, {Name: stem + "_tex0.adt", Data: []byte("old")}},
		// An update holds the shared files in its base folder.
		"wow-update-13164.MPQ": {{Name: `base\` + stem + "_tex0.adt", Data: s.Textures}},
	} {
		if err := os.WriteFile(filepath.Join(data, file), mpq.WriteUnmarked(files), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	set, err := mpq.OpenDataDir(data)
	if err != nil {
		t.Fatal(err)
	}
	defer set.Close()
	got, err := set.ReadFile(stem + ".adt")
	if err != nil {
		t.Fatal(err)
	}
	same(t, whole, got, false)
}

// TestSplitClientTiles cuts tiles of the 3.3.5a client the 4.x way and joins them again: real paint,
// models, liquids and colours come back as they were.
func TestSplitClientTiles(t *testing.T) {
	data, err := wow.ResolveDataDir(testclient.WotLKDir(t))
	if err != nil {
		t.Fatal(err)
	}
	set, err := mpq.OpenDataDir(data)
	if err != nil {
		t.Fatal(err)
	}
	defer set.Close()
	for _, tile := range []struct {
		m    string
		x, y int
	}{{"Northrend", 30, 20}, {"Northrend", 22, 22}, {"Azeroth", 32, 48}, {"Azeroth", 31, 49}, {"Kalimdor", 40, 31}} {
		root, err := set.ReadFile(adt.TilePath(tile.m, tile.x, tile.y, ""))
		if err != nil {
			t.Fatal(err)
		}
		wdt, err := set.ReadFile(`World\Maps\` + tile.m + `\` + tile.m + `.wdt`)
		if err != nil {
			t.Fatal(err)
		}
		joined, err := cata.Join(split(root))
		if err != nil {
			t.Fatalf("%s %d_%d: %v", tile.m, tile.x, tile.y, err)
		}
		same(t, root, joined, adt.ReadBigAlpha(wdt))
	}
}
