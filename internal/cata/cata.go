// Package cata gives the files of a 4.3.4 client (build 15595) that hold a map in the form the 3.3.5a
// client has them, which every reader of Meld takes: a tile comes as one file and not three. mpq.Set
// reads a 4.3.4 client's files through it, so nothing above it asks how that client keeps a tile.
//
// Tables and models need nothing here: a table's columns are picked by the client's build where they
// are read (vmangos's layouts), and a model is version 264's with a longer particle emitter
// (wow.LegacyM2).
package cata

import (
	"encoding/binary"
	"strings"
	"sync"
)

// Reader reads a file of the client by its archive path.
type Reader func(name string) ([]byte, error)

// Has says whether the client has a file.
type Has func(name string) bool

// Files holds what a client's tiles need of its tables, read once. It is safe for concurrent use.
type Files struct {
	// formats is the vertex format each LiquidType row's material names.
	formats map[int]int
	once    sync.Once
}

// Tile is the map tile whose root file is at name, put together as one file (Join).
func (f *Files) Tile(name string, read Reader, has Has) ([]byte, error) {
	root, err := read(name)
	if err != nil {
		return nil, err
	}
	t := SplitTile{Root: root, VertexFormat: func(liquid int) int { return f.vertexFormat(liquid, read) }}
	objects, textures, coarse := SplitPaths(name)
	if has(objects) {
		if t.Objects, err = read(objects); err != nil {
			return nil, err
		}
	}
	// The coarser paint is there for a client whose finer one is still to come, as this one reads it.
	if !has(textures) {
		textures = coarse
	}
	if has(textures) {
		if t.Textures, err = read(textures); err != nil {
			return nil, err
		}
	}
	if i := strings.LastIndexAny(name, `\/`); i >= 0 {
		dir := name[:i]
		if wdt, err := read(name[:i+1] + dir[strings.LastIndexAny(dir, `\/`)+1:] + ".wdt"); err == nil {
			t.BigAlpha = bigAlpha(wdt)
		}
	}
	return Join(t)
}

// vertexFormat is the vertex format a LiquidType row's material names, or -1: LiquidType.dbc's
// fifteenth column is a LiquidMaterial.dbc row, whose second is the format.
func (f *Files) vertexFormat(liquid int, read Reader) int {
	f.once.Do(func() {
		f.formats = map[int]int{}
		materials := map[int]int{}
		each(read, `DBFilesClient\LiquidMaterial.dbc`, 1, func(id, format int) { materials[id] = format })
		each(read, `DBFilesClient\LiquidType.dbc`, 14, func(id, material int) {
			if format, ok := materials[material]; ok {
				f.formats[id] = format
			}
		})
	})
	if format, ok := f.formats[liquid]; ok {
		return format
	}
	return -1
}

// each calls fn with the ID and the number in column col of each row of a table; none for a table the
// client lacks.
func each(read Reader, name string, col int, fn func(id, value int)) {
	b, err := read(name)
	if err != nil || len(b) < 20 || string(b[:4]) != "WDBC" {
		return
	}
	rows, size := int(binary.LittleEndian.Uint32(b[4:])), int(binary.LittleEndian.Uint32(b[12:]))
	if size < (col+1)*4 {
		return
	}
	for r := 0; r < rows && 20+(r+1)*size <= len(b); r++ {
		row := b[20+r*size:]
		fn(int(binary.LittleEndian.Uint32(row)), int(binary.LittleEndian.Uint32(row[col*4:])))
	}
}
