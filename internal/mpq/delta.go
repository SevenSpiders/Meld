package mpq

import (
	"bytes"
	"crypto/md5"
	"encoding/binary"
	"errors"
	"fmt"
)

// The 4.3.4 client's wow-update archives hold most changed files as a delta: what turns the file an
// archive below has into the new one, not the new one whole. The format, after the client's own
// reader (build 15595): the block (flag 0x100000) starts with 28 bytes, their size, 0x80000000, the
// delta's unpacked size and its MD5, then holds the delta as any other file's bytes. The delta is
// three chunks:
//
//	PTCH  uint32 the bytes after it, uint32 the old file's size, uint32 the new one's
//	MD5_  uint32 40, the old file's MD5, the new one's
//	XFRM  uint32 its size with these 12 bytes, the transform's name, its data
//
// The transforms are COPY (the data is the new file), BSDP (a bsdiff patch) and BSD0 (a bsdiff patch
// with its runs of zeros packed). Both sums are checked, so a delta is only ever put on the file it
// was made from.

const (
	flagPatch = 0x00100000

	deltaHeader  = 28
	ptchSize     = 16
	md5ChunkSize = 40
	xfrmSize     = 12
)

// errDeltaBase is a delta made from another file than the one the archives below hold.
var errDeltaBase = errors.New("mpq: the update was made from another version of the file")

// deltaInfo is the 28 bytes a delta's block starts with.
type deltaInfo struct {
	header uint32
	size   uint32
	sum    [md5.Size]byte
}

func parseDeltaInfo(b []byte) (deltaInfo, error) {
	d := deltaInfo{header: uint32(binary.LittleEndian.Uint16(b)), size: binary.LittleEndian.Uint32(b[8:])}
	copy(d.sum[:], b[12:])
	if d.header < deltaHeader || binary.LittleEndian.Uint32(b[4:]) != 0x80000000 || d.size > maxFileSize {
		return d, fmt.Errorf("%w: update header", errCorrupt)
	}
	return d, nil
}

// delta is an unpacked delta's parts.
type delta struct {
	newSize       uint32
	before, after [md5.Size]byte
	kind          string
	data          []byte
}

func parseDelta(b []byte) (delta, error) {
	var d delta
	const at = ptchSize + md5ChunkSize
	if len(b) < at+xfrmSize || string(b[:4]) != "PTCH" || string(b[ptchSize:ptchSize+4]) != "MD5_" || string(b[at:at+4]) != "XFRM" {
		return d, fmt.Errorf("%w: update chunks", errCorrupt)
	}
	d.newSize = binary.LittleEndian.Uint32(b[12:])
	copy(d.before[:], b[ptchSize+8:])
	copy(d.after[:], b[ptchSize+8+md5.Size:])
	size := int64(binary.LittleEndian.Uint32(b[at+4:]))
	if size < xfrmSize || at+size > int64(len(b)) || d.newSize > maxFileSize {
		return d, fmt.Errorf("%w: update sizes", errCorrupt)
	}
	d.kind = string(b[at+8 : at+12])
	d.data = b[at+xfrmSize : at+int(size)]
	return d, nil
}

// madeFrom reports whether old is the file the delta turns into the new one.
func (d delta) madeFrom(old []byte) bool { return md5.Sum(old) == d.before }

// apply gives the new file from the old one.
func (d delta) apply(old []byte) ([]byte, error) {
	var out []byte
	var err error
	switch d.kind {
	case "COPY":
		out = bytes.Clone(d.data)
	case "BSD0":
		var plain []byte
		if plain, err = unpackZeroRuns(d.data); err == nil {
			out, err = bspatch(old, plain, d.newSize)
		}
	case "BSDP":
		out, err = bspatch(old, d.data, d.newSize)
	default:
		err = fmt.Errorf("mpq: update transform %q is not one Meld reads", d.kind)
	}
	if err != nil {
		return nil, err
	}
	if uint32(len(out)) != d.newSize || md5.Sum(out) != d.after {
		return nil, fmt.Errorf("%w: the updated file's checksum is wrong", errCorrupt)
	}
	return out, nil
}

// unpackZeroRuns unpacks a BSD0 transform: the unpacked size, then runs, each a byte whose low seven
// bits are its length less one, followed by that many bytes when the high bit is set and standing for
// zeros when it is not.
func unpackZeroRuns(b []byte) ([]byte, error) {
	if len(b) < 4 {
		return nil, fmt.Errorf("%w: update runs", errCorrupt)
	}
	size := binary.LittleEndian.Uint32(b)
	if size > maxFileSize {
		return nil, fmt.Errorf("%w: update runs of %d bytes", errCorrupt, size)
	}
	out := make([]byte, 0, size)
	for b = b[4:]; len(b) > 0 && len(out) < int(size); {
		n := min(int(b[0]&0x7f)+1, int(size)-len(out))
		literal := b[0]&0x80 != 0
		b = b[1:]
		if !literal {
			out = append(out, make([]byte, n)...)
			continue
		}
		if n > len(b) {
			return nil, fmt.Errorf("%w: update runs end early", errCorrupt)
		}
		out = append(out, b[:n]...)
		b = b[n:]
	}
	// What the runs leave is zeros.
	return append(out, make([]byte, int(size)-len(out))...), nil
}

// bspatch applies a bsdiff patch as the client's archives hold it: BSDIFF40's header, whose three
// blocks (steps, differences, new bytes) are plain where bsdiff's own files pack them, and whose steps
// are 32-bit numbers with the sign in the top bit.
func bspatch(old, patch []byte, want uint32) ([]byte, error) {
	bad := func(what string) error { return fmt.Errorf("%w: update patch %s", errCorrupt, what) }
	if len(patch) < 32 || string(patch[:8]) != "BSDIFF40" {
		return nil, bad("header")
	}
	nSteps, nDiff, size := binary.LittleEndian.Uint64(patch[8:]), binary.LittleEndian.Uint64(patch[16:]), binary.LittleEndian.Uint64(patch[24:])
	body := patch[32:]
	if size != uint64(want) || nSteps > uint64(len(body)) || nDiff > uint64(len(body))-nSteps {
		return nil, bad("sizes")
	}
	steps, diff, extra := body[:nSteps], body[nSteps:nSteps+nDiff], body[nSteps+nDiff:]
	out := make([]byte, 0, want)
	from := int64(0)
	for len(out) < int(want) {
		if len(steps) < 12 {
			return nil, bad("steps")
		}
		add, copied, skip := int64(binary.LittleEndian.Uint32(steps)), int64(binary.LittleEndian.Uint32(steps[4:])), int64(binary.LittleEndian.Uint32(steps[8:]))
		steps = steps[12:]
		if skip&0x80000000 != 0 {
			skip = 0x80000000 - skip
		}
		if add > int64(len(diff)) || copied > int64(len(extra)) || int64(len(out))+add+copied > int64(want) || add+copied == 0 && len(steps) == 0 {
			return nil, bad("steps")
		}
		for i := int64(0); i < add; i++ {
			v := diff[i]
			if p := from + i; p >= 0 && p < int64(len(old)) {
				v += old[p]
			}
			out = append(out, v)
		}
		out = append(out, extra[:copied]...)
		diff, extra = diff[add:], extra[copied:]
		from += add + skip
	}
	return out, nil
}
