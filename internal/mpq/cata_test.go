package mpq

import (
	"bytes"
	"compress/zlib"
	"crypto/md5"
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"Meld/internal/clientbuild"
)

// step is one of a bsdiff patch's: add bytes changed from the old file, copied new ones, and how far
// to skip in the old file after.
type step struct {
	diff, extra []byte
	skip        int32
}

// bsdiff is a patch of steps as the client's archives hold one.
func bsdiff(size int, steps ...step) []byte {
	var ctrl, diff, extra []byte
	for _, s := range steps {
		skip := uint32(s.skip)
		if s.skip < 0 {
			skip = 0x80000000 | uint32(-s.skip)
		}
		for _, v := range []uint32{uint32(len(s.diff)), uint32(len(s.extra)), skip} {
			ctrl = binary.LittleEndian.AppendUint32(ctrl, v)
		}
		diff, extra = append(diff, s.diff...), append(extra, s.extra...)
	}
	out := []byte("BSDIFF40")
	for _, n := range []int{len(ctrl), len(diff), size} {
		out = binary.LittleEndian.AppendUint64(out, uint64(n))
	}
	return slices.Concat(out, ctrl, diff, extra)
}

// zeroRuns packs b as a BSD0 transform is.
func zeroRuns(b []byte) []byte {
	out := binary.LittleEndian.AppendUint32(nil, uint32(len(b)))
	for len(b) > 0 {
		n := 0
		for n < len(b) && n < 128 && b[n] == 0 {
			n++
		}
		if n > 0 {
			out, b = append(out, byte(n-1)), b[n:]
			continue
		}
		for n < len(b) && n < 128 && b[n] != 0 {
			n++
		}
		out, b = append(append(out, 0x80|byte(n-1)), b[:n]...), b[n:]
	}
	return out
}

// deltaOf is the delta that turns old into now by the transform kind with its data.
func deltaOf(old, now []byte, kind string, data []byte) []byte {
	before, after := md5.Sum(old), md5.Sum(now)
	x := append([]byte("XFRM"), 0, 0, 0, 0)
	binary.LittleEndian.PutUint32(x[4:], uint32(12+len(data)))
	x = append(append(x, kind...), data...)
	m := append([]byte("MD5_"), 40, 0, 0, 0)
	m = append(append(m, before[:]...), after[:]...)
	p := []byte("PTCH")
	for _, n := range []int{len(m) + len(x), len(old), len(now)} {
		p = binary.LittleEndian.AppendUint32(p, uint32(n))
	}
	return slices.Concat(p, m, x)
}

// deltaBlock is a delta as a block of an archive holds it: its 28 bytes, then its bytes, packed in
// sectors when packed is set.
func deltaBlock(d []byte, packed bool) []byte {
	sum := md5.Sum(d)
	head := []byte{28, 0, 0, 0}
	head = binary.LittleEndian.AppendUint32(head, 0x80000000)
	head = binary.LittleEndian.AppendUint32(head, uint32(len(d)))
	head = append(head, sum[:]...)
	if !packed {
		return append(head, d...)
	}
	const sector = 512 << sectorShift
	var table, body []byte
	n := (len(d) + sector - 1) / sector
	at := (n + 1) * 4
	for i := range n {
		table = binary.LittleEndian.AppendUint32(table, uint32(at))
		var z bytes.Buffer
		z.WriteByte(2)
		w := zlib.NewWriter(&z)
		part := d[i*sector : min(len(d), (i+1)*sector)]
		_, _ = w.Write(part)
		_ = w.Close()
		s := z.Bytes()
		if len(s) >= len(part) {
			s = part
		}
		body, at = append(body, s...), at+len(s)
	}
	table = binary.LittleEndian.AppendUint32(table, uint32(at))
	return slices.Concat(head, table, body)
}

// encrypt is encryptBytes on words.
func encrypt(words []uint32, key uint32) {
	b := make([]byte, 0, len(words)*4)
	for _, w := range words {
		b = binary.LittleEndian.AppendUint32(b, w)
	}
	encryptBytes(b, key)
	for i := range words {
		words[i] = binary.LittleEndian.Uint32(b[i*4:])
	}
}

// flagBlocks marks the named files of the archive at path as deltas, of size bytes once applied.
func flagBlocks(t *testing.T, path string, sizes map[string]int, packed bool) {
	t.Helper()
	a, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	for name, size := range sizes {
		b, ok := a.find(name)
		if !ok {
			t.Fatalf("%s is not in the archive", name)
		}
		b.size, b.flags = uint32(size), b.flags|flagPatch
		if packed {
			b.flags |= flagCompress
		}
	}
	raw, err := os.ReadFile(path)
	a.Close()
	if err != nil {
		t.Fatal(err)
	}
	var words []uint32
	for _, b := range a.blocks {
		words = append(words, b.pos, b.csize, b.size, b.flags)
	}
	encrypt(words, hashString("(block table)", 3))
	at := int(binary.LittleEndian.Uint32(raw[20:]))
	for i, w := range words {
		binary.LittleEndian.PutUint32(raw[at+i*4:], w)
	}
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		t.Fatal(err)
	}
}

// archive34 writes archives into a new Data folder and returns it.
func archive34(t *testing.T, archives map[string][]File) string {
	t.Helper()
	data := filepath.Join(t.TempDir(), "Data")
	for name, files := range archives {
		path := filepath.Join(data, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, WriteUnmarked(files), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return data
}

// An update's delta is put on the file the archives below have, through every update in turn, and on
// nothing but the version it was made from.
func TestDeltas(t *testing.T) {
	const name = `World\Maps\Test\Test.wdl`
	base := bytes.Repeat([]byte("the old world "), 700)
	// The first update changes a letter and adds an end, packed as the client's are.
	diff := make([]byte, len(base))
	diff[4] = 0xff // o to n
	first := append(bytes.Clone(base), " and more"...)
	first[4] = 'n'
	one := deltaOf(base, first, "BSD0", zeroRuns(bsdiff(len(first), step{diff, []byte(" and more"), 0})))
	// The second takes the end and puts it ahead of the start: a skip back.
	n := len(first)
	second := slices.Concat(first[n-9:], first[:20])
	two := deltaOf(first, second, "BSDP", bsdiff(len(second), step{nil, nil, int32(n - 9)}, step{make([]byte, 9), nil, -int32(n)}, step{make([]byte, 20), nil, 0}))
	// The third is the file whole.
	third := []byte("a new file")
	three := deltaOf(second, third, "COPY", third)

	data := archive34(t, map[string][]File{
		"art.MPQ":                   {{Name: "x", Data: nil}},
		"world.MPQ":                 {{Name: name, Data: base}, {Name: "gone.txt", Data: []byte("here")}, {Name: "other.txt", Data: []byte("another version")}},
		"wow-update-13164.MPQ":      {{Name: `base\` + name, Data: deltaBlock(one, true)}},
		"wow-update-base-14333.MPQ": {{Name: name, Data: deltaBlock(two, false)}, {Name: "other.txt", Data: deltaBlock(three, false)}},
	})
	flagBlocks(t, filepath.Join(data, "wow-update-13164.MPQ"), map[string]int{`base\` + name: len(first)}, true)
	flagBlocks(t, filepath.Join(data, "wow-update-base-14333.MPQ"), map[string]int{name: len(second), "other.txt": len(third)}, false)
	s, err := OpenDataDir(data)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if got, err := s.ReadFile(name); err != nil || !bytes.Equal(got, second) {
		t.Errorf("the file after two updates: %q, %v; want %q", got, err, second)
	}
	if got, err := s.ReadFileExcept(name, "wow-update-base-14333.MPQ"); err != nil || !bytes.Equal(got, first) {
		t.Errorf("the file after one update has %d bytes, %v; want %d", len(got), err, len(first))
	}
	if _, err := s.ReadFile("other.txt"); !errors.Is(err, errDeltaBase) {
		t.Errorf("a delta of another version of the file: %v", err)
	}
	if !s.Has(name) {
		t.Error("a file with an update isn't there")
	}

	// A damaged delta is an error.
	for what, d := range map[string][]byte{
		"cut short":           one[:len(one)-3],
		"of another kind":     deltaOf(base, first, "ABCD", nil),
		"with the wrong sum":  deltaOf(base, second, "COPY", first),
		"with a bad patch":    deltaOf(base, first, "BSDP", []byte("BSDIFF40 but nothing more than that")),
		"with a patch cut":    deltaOf(base, first, "BSDP", bsdiff(len(first), step{diff, nil, 0})),
		"with runs cut short": deltaOf(base, first, "BSD0", []byte{200, 0, 0, 0, 0xff, 1}),
	} {
		got, err := parseDelta(d)
		if err == nil {
			_, err = got.apply(base)
		}
		if err == nil {
			t.Errorf("a delta %s was taken", what)
		}
	}
}

// A 4.3.4 client's archives go in its order: the updates by their build over every base archive, a
// locale's over the shared one of its build, and none the client doesn't open itself.
func TestOpenDataDirCataOrder(t *testing.T) {
	data := layout(t, map[string][]string{
		"art.MPQ":                         {tex, tile + "x", sound},
		"world.MPQ":                       {tex, tile + "x"},
		"sound.MPQ":                       {sound},
		"expansion1.MPQ":                  {tile + "x"},
		"expansion3.MPQ":                  {sound},
		"world2.MPQ":                      {tile + "x"},
		"base-Win.MPQ":                    {`Wow.exe`},
		"patch-4.MPQ":                     {tex, mapDBC},
		"wow-update-13164.MPQ":            {`base\` + tex, `enUS\` + mapDBC, `deDE\` + areaDBC, `enUS\` + tex},
		"wow-update-base-15005.MPQ":       {sound},
		"wow-update-base-16000.MPQ":       {sound}, // past the client's build
		"enUS/locale-enUS.MPQ":            {mapDBC, areaDBC},
		"enUS/expansion3-locale-enUS.MPQ": {areaDBC},
		"enUS/wow-update-enUS-15005.MPQ":  {mapDBC, sound},
		"enUS/wow-update-enUS-14480.MPQ":  {mapDBC},
	})
	if b := clientbuild.Detect(data).Build; b != clientbuild.Cata {
		t.Fatalf("read as %v", b)
	}
	s, err := OpenDataDir(data)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	for name, want := range map[string]string{
		tex:        "wow-update-13164.MPQ",
		tile + "x": "world2.MPQ",
		sound:      "enUS/wow-update-enUS-15005.MPQ",
		mapDBC:     "enUS/wow-update-enUS-15005.MPQ",
		areaDBC:    "enUS/expansion3-locale-enUS.MPQ",
	} {
		if got, err := s.ReadFile(name); err != nil || string(got) != want {
			t.Errorf("%s comes from %q, %v; want %s", name, got, err, want)
		}
	}
	if s.Has(`Wow.exe`) || s.Has(`base\`+tex) {
		t.Error("an archive the client doesn't open, or an update's folder, is read")
	}
	// The updates' files are listed under the names they are read by.
	list := strings.ToLower(strings.Join(s.List(), "\n"))
	if !strings.Contains(list, strings.ToLower(tex)) || strings.Contains(list, `base\`) || strings.Contains(list, `enus\`) {
		t.Errorf("the list of files:\n%s", list)
	}
}

// Format 4 archives may keep their tables packed, which their longer header says.
func TestFormat4PackedTables(t *testing.T) {
	files := make([]File, 0, 300)
	for i := range 300 {
		files = append(files, File{Name: "file" + strings.Repeat("x", i%7) + string(rune('a'+i%26)) + strings.Repeat("y", i/26), Data: []byte{byte(i), byte(i >> 8)}})
	}
	plain := WriteUnmarked(files)
	u32 := func(at int) int { return int(binary.LittleEndian.Uint32(plain[at:])) }
	const header = 0xD0
	hashAt, blockAt, hashes, blocks := u32(16), u32(20), u32(24), u32(28)
	pack := func(at, n int, key string) []byte {
		words := make([]uint32, n*4)
		for i := range words {
			words[i] = uint32(u32(at + i*4))
		}
		decrypt(words, hashString(key, 3))
		var z bytes.Buffer
		z.WriteByte(2)
		w := zlib.NewWriter(&z)
		_ = binary.Write(w, binary.LittleEndian, words)
		_ = w.Close()
		b := z.Bytes()
		enc := make([]uint32, len(b)/4)
		for i := range enc {
			enc[i] = binary.LittleEndian.Uint32(b[i*4:])
		}
		encrypt(enc, hashString(key, 3))
		for i, v := range enc {
			binary.LittleEndian.PutUint32(b[i*4:], v)
		}
		return b
	}
	// The files' offsets are from the archive's start, so they stay where they are: the new header and
	// the packed tables go behind them, and the archive starts with a header that names them.
	h := pack(hashAt, hashes, "(hash table)")
	out := bytes.Clone(plain)
	shift := header - 32
	// Make room for the longer header by moving every file by shift.
	words := make([]uint32, blocks*4)
	for i := range words {
		words[i] = uint32(u32(blockAt + i*4))
	}
	decrypt(words, hashString("(block table)", 3))
	for i := 0; i < len(words); i += 4 {
		words[i] += uint32(shift)
	}
	encrypt(words, hashString("(block table)", 3))
	for i, w := range words {
		binary.LittleEndian.PutUint32(plain[blockAt+i*4:], w)
	}
	b := pack(blockAt, blocks, "(block table)")
	head := make([]byte, header)
	copy(head, out[:32])
	body := slices.Concat(head, out[32:])
	put := func(at, v int) { binary.LittleEndian.PutUint32(body[at:], uint32(v)) }
	put(4, header)
	binary.LittleEndian.PutUint16(body[12:], 3)
	put(16, len(body))
	put(20, len(body)+len(h))
	put(0x44, len(h))
	put(0x4C, len(b))
	body = slices.Concat(body, h, b)
	path := filepath.Join(t.TempDir(), "world.MPQ")
	if err := os.WriteFile(path, body, 0o644); err != nil {
		t.Fatal(err)
	}
	a, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	for _, f := range files {
		if got, err := a.ReadFile(f.Name); err != nil || !bytes.Equal(got, f.Data) {
			t.Fatalf("%s reads %v, %v; want %v", f.Name, got, err, f.Data)
		}
	}
}

func TestExpandZeros(t *testing.T) {
	want := append(append([]byte{1, 2, 3}, make([]byte, 130)...), 4)
	packed := []byte{0, 0, 0, byte(len(want)), 0x82, 1, 2, 3, 127, 0x80, 4}
	if got, err := decompressMasked(append([]byte{0x20}, packed...), uint32(len(want))); err != nil || !bytes.Equal(got, want) {
		t.Errorf("runs of zeros unpack to %v, %v", got, err)
	}
	for _, bad := range [][]byte{{0, 0}, {0, 0, 0, 9, 0x85, 1}, {0, 0, 0, 200, 0}} {
		if _, err := expandZeros(bad, 9); err == nil {
			t.Errorf("% x was taken", bad)
		}
	}
}

// A file in a part of an archive that was never downloaded is one the client doesn't have, and the
// client says so. An update's delta without the file it changes is none either.
func TestHoles(t *testing.T) {
	const part = 512
	files := []File{{Name: "first.txt", Data: bytes.Repeat([]byte("1"), 700)}, {Name: "second.txt", Data: bytes.Repeat([]byte("2"), 700)}, {Name: "third.txt", Data: []byte("3")}}
	data := archive34(t, map[string][]File{
		"art.MPQ":                   {{Name: "second.txt", Data: []byte("older")}},
		"world.MPQ":                 files,
		"wow-update-base-15005.MPQ": {{Name: "third.txt", Data: deltaBlock(deltaOf([]byte("3"), []byte("4"), "COPY", []byte("4")), false)}},
	})
	flagBlocks(t, filepath.Join(data, "wow-update-base-15005.MPQ"), map[string]int{"third.txt": 1}, false)
	// holed writes world.MPQ again with its bitmap, the parts under the named files' first byte missing.
	path := filepath.Join(data, "world.MPQ")
	whole, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	holed := func(names ...string) {
		t.Helper()
		a, err := Open(path)
		if err != nil {
			t.Fatal(err)
		}
		defer a.Close()
		bits := bytes.Repeat([]byte{0xff}, (len(whole)/part+8)/8)
		for _, n := range names {
			b, ok := a.find(n)
			if !ok {
				t.Fatalf("%s is not in the archive", n)
			}
			p := int(b.pos) / part
			bits[p/8] &^= 1 << (p % 8)
		}
		out := slices.Concat(whole, bits, []byte("ptv3"))
		for _, v := range []uint32{3, 15050, uint32(len(whole)), 0, part} {
			out = binary.LittleEndian.AppendUint32(out, v)
		}
		if err := os.WriteFile(path, out, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	read := func() *Set {
		t.Helper()
		s, err := OpenDataDir(data)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}

	holed()
	s := read()
	if w := s.BuildInfo().Warning; w != "" {
		t.Errorf("a whole client warns: %s", w)
	}
	if got, err := s.ReadFile("third.txt"); err != nil || string(got) != "4" {
		t.Errorf("the updated file reads %q, %v", got, err)
	}
	s.Close()
	if err := os.WriteFile(path, whole, 0o644); err != nil {
		t.Fatal(err)
	}
	holed("second.txt", "third.txt")
	s = read()
	defer s.Close()
	if w := s.BuildInfo().Warning; !strings.Contains(w, "of world.MPQ's") {
		t.Errorf("the warning of a client with holes: %q", w)
	}
	if got, err := s.ReadFile("second.txt"); err != nil || string(got) != "older" {
		t.Errorf("a file with a hole reads %q, %v; want the archive's below", got, err)
	}
	if l := s.List(); slices.Contains(l, "third.txt") || !slices.Contains(l, "second.txt") {
		t.Errorf("the client lists %v", l)
	}
	if s.Has("third.txt") {
		t.Error("an update of a file that was never downloaded counts as one")
	}
	if _, err := s.ReadFile("third.txt"); !errors.Is(err, ErrNotFound) {
		t.Errorf("reading it: %v", err)
	}
}
