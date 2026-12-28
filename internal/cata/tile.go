package cata

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"strings"
)

// The 4.x clients keep a tile in three files: <tile>.adt with the ground and its liquids, _obj0.adt
// with the models and _tex0.adt with the paint. Join puts them together into the one file the 3.3.5a
// client has, which every reader here takes as it is, so nothing about how a tile is read changes.
//
// What the client does with the three (build 15595's CMapArea and CMapChunk), and Join follows:
//   - Each file has 256 MCNKs, the k-th of each about the same chunk: chunk k%16, k/16 of the tile. Only
//     the ground's has a header. Its sub-chunk offsets and counts mean nothing in a split tile: the
//     sub-chunks are walked in order, and the layers and the models counted by their size.
//   - A chunk's models are two lists (MCRD the doodads, MCRW the buildings) where 3.3.5a's MCRF has the
//     one behind the other.
//   - MAMP halves the side of the tile's alpha and shadow maps so many times (the _tex1 file a client
//     still being downloaded paints with has it). Join scales them back to 64.
//   - The high-resolution holes of later clients (header flag 0x10000) are not read.
//   - A liquid's vertex format from 42 up is a LiquidObject row: the layer then covers the whole chunk,
//     and its format is the one its liquid's material names.
//
// Not carried over, since nothing here draws them: the chunk's terrain material (MCMT), its baked
// light (MCLV) and the finer map of cells without ground effects (MCDD).

// SplitTile is a tile's files as a 4.x client has them. Objects and Textures are nil for a tile
// without the file.
type SplitTile struct {
	Root, Objects, Textures []byte
	// BigAlpha is what the map's WDT says of its alpha maps (bigAlpha).
	BigAlpha bool
	// VertexFormat is the vertex format a LiquidType row's material names, or -1.
	VertexFormat func(liquidType int) int
}

// maxMAMP is the most a tile's maps can be halved: 64 texels to one.
const maxMAMP = 6

// The parts of the formats Join needs, as internal/adt has them. This package can't import that one:
// adt's tests read tiles through mpq, which reads a 4.3.4 client's through here.
const (
	tileChunks   = 16
	chunkCount   = tileChunks * tileChunks
	heightCount  = 145
	mapSide      = 64 // of an alpha map and a shadow map
	shadowBytes  = mapSide * mapSide / 8
	colorBytes   = heightCount * 4
	normalBytes  = 448 // MCNR with the 13 bytes of padding the older files carry past its size
	chunkCells   = 8
	headerBytes  = 0x80
	flagColors   = 0x40
	flagNoFix    = 0x8000
	flagHighHole = 0x10000
	layerAlpha   = 0x100
	layerRLE     = 0x200
	bigAlphaFlag = 0x4

	liquidHeader = 12
	liquidLayer  = 24
	liquidOcean  = 2
	formatHeight = 0
	formatDepth  = 2
	formatFull   = 3
)

// Where an MCNK's header has a sub-chunk's offset, size or count.
const (
	atIndexX, atIndexY       = 0x04, 0x08
	atLayers, atDoodads      = 0x0c, 0x10
	atHeights, atNormals     = 0x14, 0x18
	atPaint, atRefs          = 0x1c, 0x20
	atAlpha, atAlphaSize     = 0x24, 0x28
	atShadow, atShadowSize   = 0x2c, 0x30
	atBuildings              = 0x38
	atSounds, atSoundCount   = 0x58, 0x5c
	atLiquids, atLiquidsSize = 0x60, 0x64
	atColors                 = 0x74
)

func u16(b []byte, at int) uint16 { return binary.LittleEndian.Uint16(b[at:]) }
func u32(b []byte, at int) uint32 { return binary.LittleEndian.Uint32(b[at:]) }

func fourCC(b []byte) string { return string([]byte{b[3], b[2], b[1], b[0]}) }

// eachChunk walks a file's chunks. Their names are stored reversed.
func eachChunk(file []byte, fn func(id string, payload []byte) error) error {
	for pos := 0; pos+8 <= len(file); {
		id, size := fourCC(file[pos:]), int(u32(file, pos+4))
		if size < 0 || pos+8+size > len(file) {
			return fmt.Errorf("adt: chunk %s at %d runs past the file", id, pos)
		}
		if err := fn(id, file[pos+8:pos+8+size]); err != nil {
			return err
		}
		pos += 8 + size
	}
	return nil
}

// addChunk appends a chunk that says it is size bytes; data may be longer (MCNR's padding).
func addChunk(out []byte, id string, data []byte, size int) []byte {
	out = append(out, id[3], id[2], id[1], id[0])
	out = binary.LittleEndian.AppendUint32(out, uint32(size))
	return append(out, data...)
}

// bigAlpha says whether a map's WDT asks for 8-bit alpha maps.
func bigAlpha(wdt []byte) bool {
	big := false
	_ = eachChunk(wdt, func(id string, payload []byte) error {
		if id == "MPHD" && len(payload) >= 4 {
			big = u32(payload, 0)&bigAlphaFlag != 0
		}
		return nil
	})
	return big
}

// liquidObject is the first vertex format that is a LiquidObject row.
const liquidObject = 42

// eachSub walks an MCNK's sub-chunks in order, by their sizes, and past the 13 bytes of padding that an
// older file's MCNR leaves out of its own.
func eachSub(data []byte, fn func(id string, payload []byte)) error {
	for pos := 0; pos+8 <= len(data); {
		if pos > 0 && data[pos+3] != 'M' && pos+13+8 <= len(data) && data[pos+13+3] == 'M' {
			pos += 13
		}
		id, size := fourCC(data[pos:]), int(u32(data, pos+4))
		if size < 0 || pos+8+size > len(data) {
			return fmt.Errorf("adt: sub-chunk %s runs past its chunk", id)
		}
		fn(id, data[pos+8:pos+8+size])
		pos += 8 + size
	}
	return nil
}

// chunkParts are the sub-chunks of a chunk of the three files that the joined one has.
type chunkParts map[string][]byte

// Join puts a split tile together as one file in the 3.3.5a client's form. A tile that isn't split, as a
// 4.x client still reads, is given back as it is. A split one without its _obj0 file has no models, and
// one without its _tex0 file no paint.
func Join(t SplitTile) ([]byte, error) {
	if t.Objects == nil && t.Textures == nil && isWhole(t.Root) {
		return t.Root, nil
	}
	top := map[string][]byte{}
	headers := make([][]byte, 0, chunkCount)
	parts := make([]chunkParts, chunkCount)
	for i := range parts {
		parts[i] = chunkParts{}
	}
	mamp := 0
	for f, file := range [][]byte{t.Root, t.Objects, t.Textures} {
		n := 0
		err := eachChunk(file, func(id string, payload []byte) error {
			switch id {
			case "MCNK":
				if n == chunkCount {
					return errors.New("adt: more than 256 chunks")
				}
				p := parts[n]
				if f == 0 {
					if len(payload) < headerBytes {
						return errors.New("adt: truncated chunk")
					}
					headers = append(headers, payload[:headerBytes])
					payload = payload[headerBytes:]
				}
				n++
				return eachSub(payload, func(id string, data []byte) { p[id] = data })
			case "MAMP":
				if len(payload) > 0 {
					mamp = min(int(payload[0]), maxMAMP)
				}
			default:
				top[id] = payload
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
		if file != nil && n != chunkCount {
			return nil, fmt.Errorf("adt: %d chunks in file %d of a split tile, want %d", n, f, chunkCount)
		}
	}

	size := len(t.Root) + len(t.Objects) + len(t.Textures) + chunkCount*(16+13+64)
	out := make([]byte, 0, size)
	add := func(id string, data []byte) int {
		at := len(out)
		out = addChunk(out, id, data, len(data))
		return at
	}
	add("MVER", []byte{18, 0, 0, 0})
	mhdr := make([]byte, 64)
	copy(mhdr, top["MHDR"])
	clear(mhdr[4:]) // the split file's offsets; the flags stay
	hdr := add("MHDR", mhdr) + 8
	point := func(field, at int) { binary.LittleEndian.PutUint32(out[hdr+field:], uint32(at-hdr)) }
	mcin := add("MCIN", make([]byte, chunkCount*16))
	point(0x04, mcin)
	for i, id := range []string{"MTEX", "MMDX", "MMID", "MWMO", "MWID", "MDDF", "MODF"} {
		point(0x08+i*4, add(id, top[id]))
	}
	if liquids := joinLiquidChunk(top["MH2O"], t.VertexFormat); liquids != nil {
		point(0x28, add("MH2O", liquids))
	}
	textures := bytes.Count(top["MTEX"], []byte{0})
	for i, p := range parts {
		chunk, err := joinChunk(headers[i], p, i, mamp, t.BigAlpha, textures)
		if err != nil {
			return nil, fmt.Errorf("adt: chunk %d,%d: %w", i%tileChunks, i/tileChunks, err)
		}
		at := add("MCNK", chunk)
		binary.LittleEndian.PutUint32(out[mcin+8+i*16:], uint32(at))
		binary.LittleEndian.PutUint32(out[mcin+8+i*16+4:], uint32(len(chunk)+8))
	}
	if b := top["MFBO"]; b != nil {
		point(0x24, add("MFBO", b))
	}
	if b := top["MTXF"]; b != nil {
		point(0x2c, add("MTXF", b))
	}
	return out, nil
}

// isWhole says whether a tile's root file is the whole tile: it then has the table of its chunks (MCIN),
// which a split one's hasn't.
func isWhole(root []byte) bool {
	whole := false
	_ = eachChunk(root, func(id string, _ []byte) error {
		whole = whole || id == "MCIN"
		return nil
	})
	return whole
}

// joinChunk is the payload of chunk i's MCNK, from its header in the ground's file and the sub-chunks
// of all three.
func joinChunk(header []byte, p chunkParts, i, mamp int, bigAlpha bool, textures int) ([]byte, error) {
	if len(p["MCVT"]) < heightCount*4 || len(p["MCNR"]) < heightCount*3 {
		return nil, errors.New("no heights or normals")
	}
	out := append(make([]byte, 0, 8192), header...)
	put := func(off int, v int) { binary.LittleEndian.PutUint32(out[off:], uint32(v)) }
	flags := u32(header, 0)
	for _, off := range []int{atHeights, atNormals, atPaint, atRefs, atAlpha, atAlphaSize, atShadow, atShadowSize, atSounds, atSoundCount, atLiquids, atColors, 0x78, 0x7c} {
		put(off, 0)
	}
	put(atLiquidsSize, 8) // what a chunk without liquids has
	put(atIndexX, i%tileChunks)
	put(atIndexY, i/tileChunks)

	// sub adds a sub-chunk and points the header's field at it, from the MCNK's own start (8 bytes
	// before the payload).
	sub := func(field int, id string, data []byte, size int) {
		at := len(out) + 8
		out = addChunk(out, id, data, size)
		put(field, at)
	}
	sub(atHeights, "MCVT", p["MCVT"][:heightCount*4], heightCount*4)
	flags &^= flagHighHole | flagColors
	if c := p["MCCV"]; len(c) >= colorBytes {
		sub(atColors, "MCCV", c[:colorBytes], colorBytes)
		flags |= flagColors
	}
	normals := make([]byte, normalBytes)
	copy(normals, p["MCNR"])
	sub(atNormals, "MCNR", normals, heightCount*3)

	// The paint. A layer past the tile's own textures can't be drawn and is left out with those after it.
	mcly, mcal := p["MCLY"], p["MCAL"]
	n := 0
	for ; (n+1)*16 <= len(mcly); n++ {
		if int(u32(mcly, n*16)) >= textures {
			break
		}
	}
	mcly = mcly[:n*16]
	if mamp > 0 {
		mcly, mcal = growAlpha(mcly, mcal, mapSide>>mamp, bigAlpha, flags&flagNoFix == 0)
	}
	put(atLayers, n)
	sub(atPaint, "MCLY", mcly, len(mcly))

	doodads, buildings := p["MCRD"], p["MCRW"]
	if refs := p["MCRF"]; doodads == nil && buildings == nil && refs != nil {
		// The older list, counted by the header.
		nd := min(int(u32(header, atDoodads))*4, len(refs))
		doodads, buildings = refs[:nd], refs[nd:]
	}
	put(atDoodads, len(doodads)/4)
	put(atBuildings, len(buildings)/4)
	refs := append(append(make([]byte, 0, len(doodads)+len(buildings)), doodads[:len(doodads)&^3]...), buildings[:len(buildings)&^3]...)
	sub(atRefs, "MCRF", refs, len(refs))

	if s := growShadow(p["MCSH"], mapSide>>mamp); s != nil {
		sub(atShadow, "MCSH", s, len(s))
		put(atShadowSize, len(s)+8)
	}
	sub(atAlpha, "MCAL", mcal, len(mcal))
	put(atAlphaSize, len(mcal)+8)
	if s := p["MCSE"]; len(s) > 0 {
		sub(atSounds, "MCSE", s, len(s))
		put(atSoundCount, int(u32(header, atSoundCount)))
	}
	if q := p["MCLQ"]; len(q) > 0 {
		sub(atLiquids, "MCLQ", q, len(q))
		put(atLiquidsSize, len(q)+8)
	}
	put(0, int(flags))
	return out, nil
}

// growAlpha rewrites a chunk's alpha maps of side texels a side at 64, each texel over the block it
// stands for, in the uncompressed form of the map's kind. fix says a map's last row and column repeat
// those before them (the header lacks flag 0x8000).
func growAlpha(mcly, mcal []byte, side int, bigAlpha, fix bool) (layers, alpha []byte) {
	layers = append([]byte(nil), mcly...)
	step := mapSide / side
	for o := 0; o+16 <= len(layers); o += 16 {
		flags, at := u32(layers, o+4), int(u32(layers, o+8))
		if flags&layerAlpha == 0 || at < 0 || at > len(mcal) {
			continue
		}
		small, src := make([]byte, side*side), mcal[at:]
		switch {
		case flags&layerRLE != 0:
			expandRuns(src, small)
		case bigAlpha:
			copy(small, src)
		default:
			for t := 0; t < len(small) && t/2 < len(src); t++ {
				small[t] = (src[t/2] >> (4 * (t % 2)) & 0xf) * 17
			}
		}
		if fix && side > 1 {
			for y := 0; y < side; y++ {
				small[y*side+side-1] = small[y*side+side-2]
			}
			copy(small[(side-1)*side:], small[(side-2)*side:(side-1)*side])
		}
		full := make([]byte, mapSide*mapSide)
		for y := 0; y < mapSide; y++ {
			for x := 0; x < mapSide; x++ {
				full[y*mapSide+x] = small[y/step*side+x/step]
			}
		}
		binary.LittleEndian.PutUint32(layers[o+4:], flags&^layerRLE)
		binary.LittleEndian.PutUint32(layers[o+8:], uint32(len(alpha)))
		if bigAlpha {
			alpha = append(alpha, full...)
		} else {
			for t := 0; t < len(full); t += 2 {
				alpha = append(alpha, full[t]/17|full[t+1]/17<<4)
			}
		}
	}
	return layers, alpha
}

// expandRuns unpacks a run-length alpha map: a byte whose low seven bits are a count, then with its high
// bit set the one value of them all, else that many values.
func expandRuns(src, out []byte) {
	for len(src) > 1 && len(out) > 0 {
		n, repeat := min(int(src[0]&0x7f), len(out)), src[0]&0x80 != 0
		count := int(src[0] & 0x7f)
		src = src[1:]
		if repeat {
			for i := range out[:n] {
				out[i] = src[0]
			}
			src = src[1:]
		} else {
			copy(out[:n], src)
			src = src[min(count, len(src)):]
		}
		out = out[n:]
	}
}

// growShadow is a chunk's baked shadow map of side bits a side at 64, nil for a chunk without one.
func growShadow(s []byte, side int) []byte {
	if len(s) < side*side/8 || len(s) == 0 {
		return nil
	}
	if side == mapSide {
		return s[:shadowBytes]
	}
	out, step := make([]byte, shadowBytes), mapSide/side
	for y := 0; y < mapSide; y++ {
		for x := 0; x < mapSide; x++ {
			if from := y/step*side + x/step; s[from/8]&(1<<(from%8)) != 0 {
				out[(y*mapSide+x)/8] |= 1 << (x % 8)
			}
		}
	}
	return out
}

// joinLiquidChunk is a 4.x tile's MH2O with every layer in the 3.3.5a client's terms: one whose vertex
// format is a LiquidObject row gets the format its liquid has and the whole chunk as its rectangle,
// as the client reads it, and one with no format it can be read in stays flat at its height. Nil
// without the chunk.
func joinLiquidChunk(mh2o []byte, formatOf func(liquidType int) int) []byte {
	if len(mh2o) < chunkCount*liquidHeader {
		return nil
	}
	out := append([]byte(nil), mh2o...)
	done := map[int]bool{}
	for i := 0; i < chunkCount; i++ {
		ofs, n := int(u32(out, i*liquidHeader)), int(u32(out, i*liquidHeader+4))
		for k := 0; k < n && k < 16; k++ {
			at := ofs + k*liquidLayer
			if ofs <= 0 || at+liquidLayer > len(out) {
				break
			}
			if done[at] {
				continue
			}
			done[at] = true
			liquid, format := int(u16(out, at)), int(u16(out, at+2))
			if format < liquidObject {
				continue
			}
			to := -1
			if liquid == liquidOcean {
				to = formatDepth
			} else if formatOf != nil {
				to = formatOf(liquid)
			}
			if to < formatHeight || to > formatFull {
				to = formatDepth
				binary.LittleEndian.PutUint32(out[at+20:], 0)
			}
			binary.LittleEndian.PutUint16(out[at+2:], uint16(to))
			copy(out[at+12:], []byte{0, 0, chunkCells, chunkCells})
		}
	}
	return out
}

// SplitPaths are the archive paths of the files beside a 4.x tile's root at path: its models', its
// paint's, and the coarser paint a client still being downloaded falls back to.
func SplitPaths(path string) (objects, textures, coarse string) {
	stem := path[:len(path)-len(".adt")]
	return stem + "_obj0.adt", stem + "_tex0.adt", stem + "_tex1.adt"
}

// IsTileRoot says whether an archive path is a map tile's root file (World\Maps\<map>\<map>_<x>_<y>.adt)
// and not one of a split tile's others.
func IsTileRoot(path string) bool {
	p := strings.ToLower(strings.ReplaceAll(path, "/", `\`))
	stem, ok := strings.CutSuffix(p, ".adt")
	return ok && strings.HasPrefix(p, `world\maps\`) && len(stem) > 0 && stem[len(stem)-1] >= '0' && stem[len(stem)-1] <= '9' &&
		!strings.HasSuffix(stem, "_obj0") && !strings.HasSuffix(stem, "_obj1") && !strings.HasSuffix(stem, "_tex0") && !strings.HasSuffix(stem, "_tex1")
}
