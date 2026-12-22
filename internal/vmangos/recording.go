package vmangos

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"

	"Meld/internal/journal"
	"Meld/internal/mpq"
)

// What a publish replaces, kept while one is recorded (internal/journal): every write of the client's
// patch, the server's map data and tables, and the world database's rows goes through a keep* call
// here first. undo.go puts them back. Outside a publish nothing is recorded: the database editors' own
// saves (a spell, an item) are not publishes.

// recording is the publish being recorded, nil for none. One publish runs at a time.
var recording atomic.Pointer[journal.Tx]

// SetRecording has the writes from now on kept in t, or in nothing for nil.
func SetRecording(t *journal.Tx) { recording.Store(t) }

// keepPatchChanges keeps the files a patch write is about to change, by names, in the publish being
// recorded: old is the patch as it is (nil for none) and files what the write puts there; a name not in
// files leaves the patch. The function returned is called once the patch is written.
func keepPatchChanges(target string, old *mpq.Archive, files []mpq.File, names []string) (written func(), err error) {
	t := recording.Load()
	if t == nil {
		return func() {}, nil
	}
	return t.KeepPatch(target, func(yield func(journal.PatchChange) error) error {
		data := make(map[string][]byte, len(files))
		for _, f := range files {
			data[archiveKey(f.Name)] = present(f.Data)
		}
		seen := map[string]bool{}
		for _, name := range names {
			key := archiveKey(name)
			if seen[key] {
				continue
			}
			seen[key] = true
			c := journal.PatchChange{Name: name, After: data[key]}
			if old != nil && old.Has(name) {
				b, err := old.ReadFile(name)
				if err != nil {
					return err
				}
				c.Before = present(b)
			}
			if c.Before == nil && c.After == nil {
				continue
			}
			if err := yield(c); err != nil {
				return err
			}
		}
		return nil
	})
}

// present is b, or an empty slice for a nil one, as nil means no file.
func present(b []byte) []byte {
	if b == nil {
		return []byte{}
	}
	return b
}

// archiveKey is an archive path as archives compare them.
func archiveKey(name string) string {
	return strings.ToUpper(strings.ReplaceAll(name, "/", `\`))
}

// keepFiles keeps the loose files at paths in the publish being recorded, before they change.
func keepFiles(kind string, paths ...string) error {
	return recording.Load().KeepFiles(kind, paths...)
}

// keepMatching keeps the files of dir whose names match, before they are written again in place.
func keepMatching(kind, dir string, match func(name string) bool) error {
	if recording.Load() == nil {
		return nil
	}
	names, err := matchingFiles(dir, match)
	if err != nil {
		return err
	}
	paths := make([]string, len(names))
	for i, n := range names {
		paths[i] = filepath.Join(dir, n)
	}
	return keepFiles(kind, paths...)
}

// noteAdded records the files of dir whose names match that keepMatching did not find there, which the
// tool run since then made.
func noteAdded(kind, dir string, match func(name string) bool) {
	t := recording.Load()
	if t == nil {
		return
	}
	names, err := matchingFiles(dir, match)
	if err != nil {
		return
	}
	paths := make([]string, len(names))
	for i, n := range names {
		paths[i] = filepath.Join(dir, n)
	}
	_ = t.NoteAdded(kind, paths...)
}

// ofMoveMaps matches the movement map files of map prefix ("571"): its .mmap and its tiles' .mmtile.
func ofMoveMaps(prefix string) func(name string) bool {
	return func(name string) bool {
		return name == prefix+".mmap" || len(name) == len(prefix)+4+len(".mmtile") && strings.HasPrefix(name, prefix) && strings.HasSuffix(name, ".mmtile")
	}
}

// moveMapFiles are the movement map files in dir a run of the generator for tiles ("x_y") of map prefix
// writes: the map's own and one a tile, named by the map, then y, then x.
func moveMapFiles(dir, prefix string, tiles []string) []string {
	out := []string{filepath.Join(dir, prefix+".mmap")}
	for _, t := range tiles {
		if x, y, ok := acTile(t); ok {
			out = append(out, filepath.Join(dir, fmt.Sprintf("%s%02d%02d.mmtile", prefix, y, x)))
		}
	}
	return out
}

// keepReplaced keeps the files of dst that a move from src is about to change: those whose names gone
// matches, which leave dst first, and those moved over it, whose names moved matches. A file that comes
// back with the same bytes is not kept, so a map rebuilt whole for one tile keeps that tile's files only.
func keepReplaced(kind, src, dst string, gone, moved func(name string) bool) error {
	if recording.Load() == nil {
		return nil
	}
	in, err := matchingFiles(src, moved)
	if err != nil {
		return err
	}
	coming := make(map[string]bool, len(in))
	var paths []string
	for _, n := range in {
		coming[n] = true
		same, err := sameFile(filepath.Join(src, n), filepath.Join(dst, n))
		if err != nil {
			return err
		}
		if !same {
			paths = append(paths, filepath.Join(dst, n))
		}
	}
	old, err := matchingFiles(dst, gone)
	if err != nil {
		return err
	}
	for _, n := range old {
		if !coming[n] {
			paths = append(paths, filepath.Join(dst, n))
		}
	}
	return keepFiles(kind, paths...)
}

// everyFile matches every name, noFile none.
func everyFile(string) bool { return true }
func noFile(string) bool    { return false }

// matchingFiles are the names of dir's files that match, none for a missing folder.
func matchingFiles(dir string, match func(name string) bool) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []string
	for _, e := range entries {
		if !e.IsDir() && match(e.Name()) {
			out = append(out, e.Name())
		}
	}
	return out, nil
}

// sameFile says whether the files at a and b hold the same bytes; a missing one is not the same.
func sameFile(a, b string) (bool, error) {
	fa, err := os.Open(a)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	defer fa.Close()
	fb, err := os.Open(b)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	defer fb.Close()
	sa, err := fa.Stat()
	if err != nil {
		return false, err
	}
	sb, err := fb.Stat()
	if err != nil {
		return false, err
	}
	if sa.Size() != sb.Size() {
		return false, nil
	}
	ba, bb := make([]byte, 64<<10), make([]byte, 64<<10)
	for {
		n, err := io.ReadFull(fa, ba)
		if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
			return false, err
		}
		if _, err2 := io.ReadFull(fb, bb[:n]); err2 != nil {
			return false, err2
		}
		if !bytes.Equal(ba[:n], bb[:n]) {
			return false, nil
		}
		if err != nil {
			return true, nil
		}
	}
}
