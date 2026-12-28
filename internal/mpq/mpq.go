// Package mpq is a small, read-only MPQ (format v1 to v4) reader sufficient for
// World of Warcraft 1.x to 4.3.4 client archives. Archives are opened lazily and read
// with ReadAt, so they are safe for concurrent use.
package mpq

import (
	"bytes"
	"compress/bzip2"
	"compress/zlib"
	"crypto/md5"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/JoshVarga/blast"
)

var ErrNotFound = errors.New("mpq: file not found")

// errCorrupt is returned for a file whose block entry, sector table or sectors don't fit the archive.
var errCorrupt = errors.New("mpq: corrupt file")

// maxFileSize bounds a file's unpacked size, so a damaged block entry can't ask for gigabytes (#495).
// No 1.12 client file comes near it; the largest are a few MiB.
const maxFileSize = 256 << 20

const (
	flagImplode    = 0x00000100
	flagCompress   = 0x00000200
	flagEncrypted  = 0x00010000
	flagFixKey     = 0x00020000
	flagSingleUnit = 0x01000000
	flagDeleted    = 0x02000000
	flagSectorCRC  = 0x04000000
	flagExists     = 0x80000000

	hashEmpty   = 0xFFFFFFFF
	hashDeleted = 0xFFFFFFFE
)

var cryptTable [0x500]uint32

func init() {
	seed := uint32(0x00100001)
	for i := 0; i < 0x100; i++ {
		idx := i
		for j := 0; j < 5; j++ {
			seed = (seed*125 + 3) % 0x2AAAAB
			t1 := (seed & 0xFFFF) << 16
			seed = (seed*125 + 3) % 0x2AAAAB
			t2 := seed & 0xFFFF
			cryptTable[idx] = t1 | t2
			idx += 0x100
		}
	}
}

func hashString(s string, kind uint32) uint32 {
	seed1 := uint32(0x7FED7FED)
	seed2 := uint32(0xEEEEEEEE)
	for i := 0; i < len(s); i++ {
		ch := uint32(upper(s[i]))
		seed1 = cryptTable[kind*0x100+ch] ^ (seed1 + seed2)
		seed2 = ch + seed1 + seed2 + (seed2 << 5) + 3
	}
	return seed1
}

func upper(c byte) byte {
	if c >= 'a' && c <= 'z' {
		return c - 32
	}
	if c == '/' {
		return '\\'
	}
	return c
}

func decrypt(data []uint32, key uint32) {
	seed := uint32(0xEEEEEEEE)
	for i := range data {
		seed += cryptTable[0x400+(key&0xFF)]
		ch := data[i] ^ (key + seed)
		key = ((^key << 0x15) + 0x11111111) | (key >> 0x0B)
		seed = ch + seed + (seed << 5) + 3
		data[i] = ch
	}
}

func decryptBytes(b []byte, key uint32) {
	n := len(b) / 4
	words := make([]uint32, n)
	for i := range words {
		words[i] = binary.LittleEndian.Uint32(b[i*4:])
	}
	decrypt(words, key)
	for i, w := range words {
		binary.LittleEndian.PutUint32(b[i*4:], w)
	}
}

type hashEntry struct {
	nameA, nameB uint32
	locale       uint16
	platform     uint16
	block        uint32
}

type blockEntry struct {
	pos   uint32
	csize uint32
	size  uint32
	flags uint32
	posHi uint16
}

// Archive is one opened MPQ file.
type Archive struct {
	Path       string
	f          *os.File
	fileSize   int64
	base       int64
	sectorSize uint32
	hashes     []hashEntry
	blocks     []blockEntry
	// prefix is the folder of the archive this is a view of (view), ending in a backslash; "" for the
	// whole archive.
	prefix string
	// files counts the archive's files and missing those of them that were never downloaded, for an
	// archive that says so (holes.go); both are 0 for any other.
	files, missing int
}

// view is the archive as if it held only what is in its folder, under the names without it, which is
// how the 4.3.4 client opens a wow-update archive: its base folder and its locale's are archives of
// their own. It shares a's file, so only a is closed.
func (a *Archive) view(folder string) *Archive {
	v := *a
	v.prefix = folder + `\`
	return &v
}

// Open parses an MPQ archive's header and tables.
func Open(path string) (*Archive, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	a := &Archive{Path: path, f: f, fileSize: st.Size()}
	if err := a.readHeader(); err != nil {
		_ = f.Close()
		return nil, fmt.Errorf("%s: %w", filepath.Base(path), err)
	}
	a.dropHoles()
	return a, nil
}

func (a *Archive) Close() error {
	if a.prefix != "" {
		return nil // a view: the archive it is of closes the file
	}
	return a.f.Close()
}

func (a *Archive) readHeader() error {
	var buf [44]byte
	// The header may sit at any 512-byte boundary within the first 16 MiB.
	found := false
	for off := int64(0); off <= 1<<24; off += 512 {
		if _, err := a.f.ReadAt(buf[:32], off); err != nil {
			break
		}
		magic := string(buf[:4])
		if magic == "MPQ\x1a" {
			a.base = off
			found = true
			break
		}
		if magic == "MPQ\x1b" {
			// A user data block (MPQEditor's patches start with one) gives the
			// header's offset from its own start. The pointer is followed once
			// and must land on a header; a pointer of 0 (#490) or one to garbage
			// falls back to the scan, which always moves on.
			if hop := int64(binary.LittleEndian.Uint32(buf[8:])); hop > 0 {
				var magic2 [4]byte
				if _, err := a.f.ReadAt(magic2[:], off+hop); err == nil && string(magic2[:]) == "MPQ\x1a" {
					a.base = off + hop
					found = true
					break
				}
			}
		}
	}
	if !found {
		return errors.New("no MPQ header found")
	}
	if _, err := a.f.ReadAt(buf[:], a.base); err != nil && err != io.EOF {
		return err
	}
	headerSize := binary.LittleEndian.Uint32(buf[4:])
	version := binary.LittleEndian.Uint16(buf[12:])
	// The format allows 512 << 15 at most; a larger shift (a damaged or
	// half-written archive) overflows the size to 0 at 23 and would make
	// ReadFile divide by zero, so the archive is refused instead.
	shift := binary.LittleEndian.Uint16(buf[14:])
	if shift > 15 {
		return fmt.Errorf("sector size shift %d out of range", shift)
	}
	a.sectorSize = 512 << shift
	hashPos := int64(binary.LittleEndian.Uint32(buf[16:]))
	blockPos := int64(binary.LittleEndian.Uint32(buf[20:]))
	hashCount := binary.LittleEndian.Uint32(buf[24:])
	blockCount := binary.LittleEndian.Uint32(buf[28:])
	var hiBlockPos int64
	if version >= 1 && headerSize >= 44 {
		hiBlockPos = int64(binary.LittleEndian.Uint64(buf[32:]))
		hashPos |= int64(binary.LittleEndian.Uint16(buf[40:])) << 32
		blockPos |= int64(binary.LittleEndian.Uint16(buf[42:])) << 32
	}
	if hashCount > 1<<22 || blockCount > 1<<22 {
		return errors.New("table too large")
	}
	// Format 4 (the 4.x clients') gives the size its tables take in the file, less than they are when
	// they are packed. Its other tables (HET and BET) say the same again another way: the client goes
	// by these two when it has no others, and every archive of its own has them.
	hashStored, blockStored := int64(hashCount)*16, int64(blockCount)*16
	if version >= 3 && headerSize >= 0xD0 {
		var sizes [16]byte
		if _, err := a.f.ReadAt(sizes[:], a.base+0x44); err != nil {
			return err
		}
		if n := int64(binary.LittleEndian.Uint64(sizes[:])); n > 0 && n < hashStored {
			hashStored = n
		}
		if n := int64(binary.LittleEndian.Uint64(sizes[8:])); n > 0 && n < blockStored {
			blockStored = n
		}
	}

	ht, err := a.readTable(hashPos, hashCount, hashStored, hashString("(hash table)", 3))
	if err != nil {
		return fmt.Errorf("hash table: %w", err)
	}
	a.hashes = make([]hashEntry, hashCount)
	for i := range a.hashes {
		w := ht[i*4:]
		a.hashes[i] = hashEntry{w[0], w[1], uint16(w[2]), uint16(w[2] >> 16), w[3]}
	}
	bt, err := a.readTable(blockPos, blockCount, blockStored, hashString("(block table)", 3))
	if err != nil {
		return fmt.Errorf("block table: %w", err)
	}
	a.blocks = make([]blockEntry, blockCount)
	for i := range a.blocks {
		w := bt[i*4:]
		a.blocks[i] = blockEntry{pos: w[0], csize: w[1], size: w[2], flags: w[3]}
	}
	if hiBlockPos != 0 {
		hi := make([]byte, blockCount*2)
		if _, err := a.f.ReadAt(hi, a.base+hiBlockPos); err == nil {
			for i := range a.blocks {
				a.blocks[i].posHi = binary.LittleEndian.Uint16(hi[i*2:])
			}
		}
	}
	return nil
}

// readTable reads a table of count entries of 16 bytes that takes stored bytes at pos: packed as a
// file's sector is, under the encryption, when that is less than the entries need.
func (a *Archive) readTable(pos int64, count uint32, stored int64, key uint32) ([]uint32, error) {
	raw := make([]byte, count*16)
	if stored < int64(len(raw)) {
		packed := make([]byte, stored)
		if err := a.readAt(packed, a.base+pos); err != nil {
			return nil, err
		}
		decryptBytes(packed, key)
		raw, err := decompressSector(packed, count*16, flagCompress)
		if err != nil {
			return nil, err
		}
		words := make([]uint32, count*4)
		for i := range words {
			words[i] = binary.LittleEndian.Uint32(raw[i*4:])
		}
		return words, nil
	}
	if _, err := a.f.ReadAt(raw, a.base+pos); err != nil && err != io.EOF {
		return nil, err
	}
	words := make([]uint32, count*4)
	for i := range words {
		words[i] = binary.LittleEndian.Uint32(raw[i*4:])
	}
	decrypt(words, key)
	return words, nil
}

func (a *Archive) find(name string) (*blockEntry, bool) {
	if len(a.hashes) == 0 {
		return nil, false
	}
	name = a.prefix + name
	mask := uint32(len(a.hashes) - 1)
	start := hashString(name, 0) & mask
	na := hashString(name, 1)
	nb := hashString(name, 2)
	for i := start; ; {
		h := &a.hashes[i]
		if h.block == hashEmpty {
			return nil, false
		}
		if h.nameA == na && h.nameB == nb && h.block != hashDeleted && h.block < uint32(len(a.blocks)) {
			b := &a.blocks[h.block]
			if b.flags&flagExists != 0 {
				return b, true
			}
		}
		i = (i + 1) & mask
		if i == start {
			return nil, false
		}
	}
}

// Has reports whether the archive contains name.
func (a *Archive) Has(name string) bool {
	b, ok := a.find(name)
	return ok && b.flags&flagDeleted == 0
}

// ReadFile returns the full, decompressed contents of name.
func (a *Archive) ReadFile(name string) ([]byte, error) {
	return a.ReadPrefix(name, -1)
}

// ReadPrefix returns at least the first n bytes of name (all of it when shorter, or when n < 0),
// unpacking only the sectors they lie in, so a caller after a file's header doesn't pay for the rest.
// It may return more than n bytes: up to the end of the last sector read.
func (a *Archive) ReadPrefix(name string, n int) ([]byte, error) {
	b, ok := a.find(name)
	if !ok || b.flags&flagDeleted != 0 {
		return nil, ErrNotFound
	}
	if b.size == 0 {
		return []byte{}, nil
	}
	pos := a.base + (int64(b.pos) | int64(b.posHi)<<32)
	// Every allocation below is bounded by size or by the bytes left in the archive after pos.
	if b.size > maxFileSize || pos < 0 || pos+int64(b.csize) > a.fileSize {
		return nil, fmt.Errorf("%w: %s: block of %d bytes (%d packed) at %d in a %d-byte archive",
			errCorrupt, name, b.size, b.csize, pos, a.fileSize)
	}
	size, csize := b.size, b.csize
	if b.flags&flagPatch != 0 {
		// A delta: only the archives below have the file it is made from (Set.ReadPrefix).
		return nil, fmt.Errorf("mpq: %s is an update of the file in another archive", name)
	}
	return a.readBlock(name, b, pos, size, csize, n)
}

// readDelta reads the delta that block b of name holds (delta.go), unpacked.
func (a *Archive) readDelta(name string, b *blockEntry) (delta, error) {
	pos := a.base + (int64(b.pos) | int64(b.posHi)<<32)
	if pos < 0 || b.csize < deltaHeader || pos+int64(b.csize) > a.fileSize || b.flags&flagEncrypted != 0 {
		return delta{}, fmt.Errorf("%w: %s: update block", errCorrupt, name)
	}
	var head [deltaHeader]byte
	if err := a.readAt(head[:], pos); err != nil {
		return delta{}, err
	}
	info, err := parseDeltaInfo(head[:])
	if err != nil || info.header > b.csize {
		return delta{}, fmt.Errorf("%s: %w", name, errors.Join(err, errCorrupt))
	}
	raw, err := a.readBlock(name, b, pos+int64(info.header), info.size, b.csize-info.header, -1)
	if err != nil {
		return delta{}, err
	}
	if md5.Sum(raw) != info.sum {
		return delta{}, fmt.Errorf("%w: %s: the update's checksum is wrong", errCorrupt, name)
	}
	d, err := parseDelta(raw)
	if err != nil {
		return delta{}, fmt.Errorf("%s: %w", name, err)
	}
	return d, nil
}

// readBlock reads at least the first n bytes (all with n < 0) of the size bytes that the csize bytes
// at pos hold in the form b's flags give.
func (a *Archive) readBlock(name string, b *blockEntry, pos int64, size, csize uint32, n int) ([]byte, error) {
	limit := size
	if n >= 0 && int64(n) < int64(limit) {
		limit = uint32(n)
	}
	var key uint32
	if b.flags&flagEncrypted != 0 {
		base := name
		if i := strings.LastIndexAny(base, `\/`); i >= 0 {
			base = base[i+1:]
		}
		key = hashString(base, 3)
		if b.flags&flagFixKey != 0 {
			key = (key + b.pos) ^ size
		}
	}

	if b.flags&flagSingleUnit != 0 {
		data := make([]byte, csize)
		if err := a.readAt(data, pos); err != nil {
			return nil, err
		}
		if b.flags&flagEncrypted != 0 {
			decryptBytes(data, key)
		}
		return decompressSector(data, size, b.flags)
	}

	compressed := b.flags&(flagCompress|flagImplode) != 0
	nSectors := (size + a.sectorSize - 1) / a.sectorSize
	// The sectors the first limit bytes lie in.
	nRead := (limit + a.sectorSize - 1) / a.sectorSize
	readSize := min(size, nRead*a.sectorSize)
	if !compressed {
		data := make([]byte, readSize)
		if err := a.readAt(data, pos); err != nil {
			return nil, err
		}
		if b.flags&flagEncrypted != 0 {
			for i := uint32(0); i < nRead; i++ {
				end := min((i+1)*a.sectorSize, readSize)
				decryptBytes(data[i*a.sectorSize:end], key+i)
			}
		}
		return data, nil
	}

	nOffsets := nSectors + 1
	if b.flags&flagSectorCRC != 0 {
		nOffsets++
	}
	ob := make([]byte, nOffsets*4)
	if err := a.readAt(ob, pos); err != nil {
		return nil, err
	}
	if b.flags&flagEncrypted != 0 {
		decryptBytes(ob, key-1)
	}
	offs := make([]uint32, nOffsets)
	for i := range offs {
		offs[i] = binary.LittleEndian.Uint32(ob[i*4:])
	}
	if offs[nSectors] > csize+16 || offs[nRead] > offs[nSectors] {
		return nil, errors.New("mpq: corrupt sector table")
	}
	raw := make([]byte, offs[nRead])
	if err := a.readAt(raw, pos); err != nil {
		return nil, err
	}
	out := make([]byte, 0, readSize)
	for i := uint32(0); i < nRead; i++ {
		if offs[i] > offs[i+1] || offs[i+1] > uint32(len(raw)) {
			return nil, errors.New("mpq: corrupt sector offsets")
		}
		sec := raw[offs[i]:offs[i+1]]
		if b.flags&flagEncrypted != 0 {
			sec = append([]byte(nil), sec...)
			decryptBytes(sec, key+i)
		}
		want := min(a.sectorSize, size-i*a.sectorSize)
		d, err := decompressSector(sec, want, b.flags)
		if err != nil {
			return nil, fmt.Errorf("sector %d: %w", i, err)
		}
		out = append(out, d...)
	}
	return out, nil
}

// readAt fills p from the archive at off. A short read means the file runs past the archive's end,
// which is corrupt, not zeros.
func (a *Archive) readAt(p []byte, off int64) error {
	n, err := a.f.ReadAt(p, off)
	if n == len(p) {
		return nil
	}
	if err == nil || err == io.EOF {
		return fmt.Errorf("%w: %d of %d bytes at %d", errCorrupt, n, len(p), off)
	}
	return err
}

// Size returns the unpacked size of name.
func (a *Archive) Size(name string) (int64, bool) {
	b, ok := a.find(name)
	if !ok || b.flags&flagDeleted != 0 {
		return 0, false
	}
	return int64(b.size), true
}

// Reader returns a reader of name's contents and their size, for copying a file into another archive
// (Entry) without holding it in memory. A file stored plainly, as Write stores every file, is read
// straight from the archive; any other is read whole at the reader's first Read. The archive must
// stay open until the reader is done.
func (a *Archive) Reader(name string) (io.Reader, int64, error) {
	b, ok := a.find(name)
	if !ok || b.flags&flagDeleted != 0 {
		return nil, 0, ErrNotFound
	}
	if b.flags&(flagCompress|flagImplode|flagEncrypted) == 0 && b.csize >= b.size {
		pos := a.base + (int64(b.pos) | int64(b.posHi)<<32)
		return io.NewSectionReader(a.f, pos, int64(b.size)), int64(b.size), nil
	}
	return &wholeReader{a: a, name: name}, int64(b.size), nil
}

// wholeReader reads a packed file whole at its first Read.
type wholeReader struct {
	a    *Archive
	name string
	r    *bytes.Reader
}

func (w *wholeReader) Read(p []byte) (int, error) {
	if w.r == nil {
		data, err := w.a.ReadFile(w.name)
		if err != nil {
			return 0, err
		}
		w.r = bytes.NewReader(data)
	}
	return w.r.Read(p)
}

// decompressSector unpacks one sector (or a single-unit file) to exactly want bytes. Each stage reads
// at most a bounded amount, and a result of any other length is corrupt rather than padded or cut.
func decompressSector(data []byte, want uint32, flags uint32) ([]byte, error) {
	if uint32(len(data)) >= want {
		return data[:want], nil // stored uncompressed
	}
	var err error
	switch {
	case flags&flagImplode != 0:
		data, err = explode(data, want)
	case flags&flagCompress == 0 || len(data) == 0:
		// Shorter than want and not packed: the block entry and the data disagree.
	default:
		data, err = decompressMasked(data, want)
	}
	if err != nil {
		return nil, err
	}
	if uint32(len(data)) != want {
		return nil, fmt.Errorf("%w: sector unpacks to %d bytes, want %d", errCorrupt, len(data), want)
	}
	return data, nil
}

// decompressMasked unpacks data whose first byte names its compressions. An inner stage's output is
// still packed and may in principle run a little past want, so it gets more room than the last one.
func decompressMasked(data []byte, want uint32) ([]byte, error) {
	mask := data[0]
	data = data[1:]
	if mask&^(0x20|0x10|0x08|0x02) != 0 {
		return nil, fmt.Errorf("mpq: unsupported compression 0x%02x", mask)
	}
	inner := 2*int64(want) + 1024
	var err error
	// Decompression order is the reverse of compression: bzip2 → implode → zlib → runs of zeros.
	if mask&0x10 != 0 {
		limit := int64(want) + 1
		if mask&(0x20|0x08|0x02) != 0 {
			limit = inner
		}
		if data, err = io.ReadAll(io.LimitReader(bzip2.NewReader(bytes.NewReader(data)), limit)); err != nil {
			return nil, err
		}
	}
	if mask&0x08 != 0 {
		limit := want
		if mask&(0x20|0x02) != 0 {
			limit = uint32(inner)
		}
		if data, err = explode(data, limit); err != nil {
			return nil, err
		}
	}
	if mask&0x02 != 0 {
		r, err := zlib.NewReader(bytes.NewReader(data))
		if err != nil {
			return nil, err
		}
		limit := int64(want) + 1
		if mask&0x20 != 0 {
			limit = inner
		}
		if data, err = io.ReadAll(io.LimitReader(r, limit)); err != nil {
			return nil, err
		}
	}
	if mask&0x20 != 0 {
		if data, err = expandZeros(data, want); err != nil {
			return nil, err
		}
	}
	return data, nil
}

// expandZeros unpacks the runs of zeros (compression 0x20, which the 3.3.5a and later clients read):
// the unpacked size, the high byte first, then a byte a run, which with its high bit set says that
// many bytes less one follow it as they are, and without that three more zeros than it says come.
func expandZeros(data []byte, want uint32) ([]byte, error) {
	if len(data) < 5 || binary.BigEndian.Uint32(data) != want {
		return nil, fmt.Errorf("%w: runs of zeros", errCorrupt)
	}
	out := make([]byte, 0, want)
	for data = data[4:]; len(data) > 0 && len(out) < int(want); {
		c, left := data[0], int(want)-len(out)
		data = data[1:]
		if c&0x80 == 0 {
			out = append(out, make([]byte, min(int(c&0x7f)+3, left))...)
			continue
		}
		n := min(int(c&0x7f)+1, left)
		if n > len(data) {
			return nil, fmt.Errorf("%w: runs of zeros end early", errCorrupt)
		}
		out = append(out, data[:n]...)
		data = data[n:]
	}
	return out, nil
}

// explode unpacks PKWARE imploded data, reading at most want+1 bytes so a bad stream can't grow
// without bound; the caller checks the length.
func explode(data []byte, want uint32) ([]byte, error) {
	r, err := blast.NewReader(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	defer r.Close()
	buf := bytes.NewBuffer(make([]byte, 0, want))
	_, err = io.Copy(buf, io.LimitReader(r, int64(want)+1))
	return buf.Bytes(), err
}

// ListFile returns the names from the archive's (listfile), if present.
// A view (view) names what is in its folder.
func (a *Archive) ListFile() ([]string, error) {
	whole := *a
	whole.prefix = ""
	data, err := whole.ReadFile("(listfile)")
	if err != nil {
		return nil, err
	}
	var names []string
	for _, line := range strings.FieldsFunc(string(data), func(r rune) bool { return r == '\n' || r == '\r' || r == ';' }) {
		line = strings.TrimSpace(line)
		if n := len(a.prefix); n > 0 {
			if len(line) <= n || !strings.EqualFold(strings.ReplaceAll(line[:n], "/", `\`), a.prefix) {
				continue
			}
			line = line[n:]
		}
		if line != "" {
			names = append(names, line)
		}
	}
	return names, nil
}
