package mpq

import (
	"encoding/binary"
	"fmt"
	"path/filepath"
	"strings"
)

// The 4.x clients could be played while they were still downloading: an archive then has its full size
// from the start and a bitmap after its end, a bit for each 16 KB of it, set once that part is there.
// What a part holds before that is not the archive's (whatever the disk or an older version of the
// file had there), so a file that lies in one can't be read, and with the servers gone it never will
// be. Meld takes such a file as one the client doesn't have, as every reader already does a missing one.
//
// The bitmap ends the file with 24 bytes: "ptv3", the version (3), the build, the bitmap's own place
// (8 bytes), and the size of a part.

const holesTail = 24

// dropHoles makes the files that lie in parts of the archive that were never downloaded ones it
// doesn't have, and counts them. An archive without a bitmap is whole.
func (a *Archive) dropHoles() {
	var tail [holesTail]byte
	if a.fileSize < holesTail || a.readAt(tail[:], a.fileSize-holesTail) != nil || string(tail[:4]) != "ptv3" {
		return
	}
	at := int64(binary.LittleEndian.Uint64(tail[12:]))
	part := int64(binary.LittleEndian.Uint32(tail[20:]))
	n := a.fileSize - holesTail - at
	if at <= 0 || n <= 0 || part < 512 || n > at/part/8+8 {
		return
	}
	bits := make([]byte, n)
	if a.readAt(bits, at) != nil {
		return
	}
	for i := range a.blocks {
		b := &a.blocks[i]
		if b.flags&flagExists == 0 || b.csize == 0 {
			continue
		}
		pos := a.base + (int64(b.pos) | int64(b.posHi)<<32)
		a.files++
		for p := pos / part; p <= (pos+int64(b.csize)-1)/part; p++ {
			if p < 0 || p/8 >= n || bits[p/8]>>(p%8)&1 == 0 {
				b.flags &^= flagExists
				a.missing++
				break
			}
		}
	}
}

// holesWarning says which of the archives lack files that were never downloaded, or "".
func holesWarning(archives []*Archive) string {
	var parts []string
	for _, a := range archives {
		if a.missing > 0 {
			parts = append(parts, fmt.Sprintf("%d of %s's %d files", a.missing, filepath.Base(a.Path), a.files))
		}
	}
	if len(parts) == 0 {
		return ""
	}
	return "This client was never downloaded whole, so some of its maps, models and textures are missing: " + strings.Join(parts, ", ")
}
