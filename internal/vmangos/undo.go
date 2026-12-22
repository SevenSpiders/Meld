package vmangos

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"Meld/internal/journal"
	"Meld/internal/mpq"
)

// Undoing a publish (internal/journal): the server's files, the world database's rows and the files of
// the client patch go back to what they were before it. An undo is itself recorded, so it can be redone,
// and one that fails half way is taken back.

// UndoDrift lists what is no longer as the publish r left it, in words: something else wrote it since,
// and an undo would lose that. Files a Meld that died in the publish was writing are not known, so they
// are not listed.
func UndoDrift(r journal.Record) ([]string, error) {
	var out []string
	for _, f := range r.Files {
		if f.After == "" {
			continue
		}
		sum, err := journal.FileSum(f.Path)
		if err != nil {
			return nil, err
		}
		if sum != f.After {
			out = append(out, filepath.Join(filepath.Base(filepath.Dir(f.Path)), filepath.Base(f.Path))+" on the server")
		}
	}
	for path, files := range byPatch(r.Patch) {
		sums, err := patchSums(path, files)
		if err != nil {
			return nil, err
		}
		for i, f := range files {
			if f.After != "" && sums[i] != f.After {
				out = append(out, f.Name+" in "+filepath.Base(path))
			}
		}
	}
	if len(r.Rows) > 0 {
		db, err := recordDB(r)
		if err != nil {
			return nil, err
		}
		now, err := readRows(db, r.Rows)
		if err != nil {
			return nil, err
		}
		for i, set := range r.Rows {
			out = append(out, rowDrift(set, now[i])...)
		}
	}
	sort.Strings(out)
	return out, nil
}

// rowDrift lists the rows of set's keys that are not, in now, what the publish left.
func rowDrift(set journal.Rows, now [][]string) []string {
	if set.Whole {
		return nil
	}
	left, there := map[string]string{}, map[string]string{}
	for _, row := range set.Added {
		left[rowText(set.Columns, row, keyColumns)] = rowText(set.Columns, row, ownColumns)
	}
	for _, row := range now {
		there[rowText(set.Columns, row, keyColumns)] = rowText(set.Columns, row, ownColumns)
	}
	var out []string
	name := func(row []string) string {
		var parts []string
		for i, c := range set.Columns {
			if c.Key && i < len(row) {
				parts = append(parts, c.Name+" "+row[i])
			}
		}
		return set.Table + " " + strings.Join(parts, ", ")
	}
	seen := map[string]bool{}
	for _, list := range [][][]string{set.Added, set.Removed} {
		for _, row := range list {
			k := rowText(set.Columns, row, keyColumns)
			if seen[k] {
				continue
			}
			if seen[k] = true; there[k] != left[k] {
				out = append(out, name(row)+" in the world database")
			}
		}
	}
	return out
}

// byPatch sorts files by the patch they are in.
func byPatch(files []journal.PatchFile) map[string][]journal.PatchFile {
	out := map[string][]journal.PatchFile{}
	for _, f := range files {
		out[f.Patch] = append(out[f.Patch], f)
	}
	return out
}

// patchSums are the sums of files in the patch at path, Absent for one it has not (or no patch).
func patchSums(path string, files []journal.PatchFile) ([]string, error) {
	out := make([]string, len(files))
	for i := range out {
		out[i] = journal.Absent
	}
	if !fileExists(path) {
		return out, nil
	}
	a, err := mpq.Open(path)
	if err != nil {
		return nil, err
	}
	defer a.Close()
	for i, f := range files {
		if !a.Has(f.Name) {
			continue
		}
		b, err := a.ReadFile(f.Name)
		if err != nil {
			return nil, err
		}
		out[i] = journal.Sum(present(b))
	}
	return out, nil
}

// recordDB is the world database r's rows are in, from the server's own configuration, refused when
// that names another database now.
func recordDB(r journal.Record) (worldDB, error) {
	if r.Database == nil {
		return worldDB{}, errors.New("the publish names no world database")
	}
	d := *r.Database
	var db worldDB
	var err error
	if Core(d.Core) == AzerothCore {
		var s AzerothCoreServer
		if s, err = CheckAzerothCore(d.Root); err == nil {
			db, err = acDatabase(s)
		}
	} else if db, err = worldDatabase(d.Root); err == nil {
		err = ensureDatabase(db, d.Root)
	}
	if err != nil {
		return db, err
	}
	if db.host != d.Host || db.port != d.Port || db.name != d.Name {
		return db, fmt.Errorf("the publish wrote the world database %s at %s:%s, and the server's configuration names %s at %s:%s now", d.Name, d.Host, d.Port, db.name, db.host, db.port)
	}
	return db, nil
}

// Overlap says whether the publishes a and b wrote some of the same files or rows.
func Overlap(a, b journal.Record) bool {
	have := map[string]bool{}
	each := func(r journal.Record, fn func(key string) bool) bool {
		for _, f := range r.Files {
			if fn("f\x00" + f.Path) {
				return true
			}
		}
		for _, f := range r.Patch {
			if fn("p\x00" + f.Patch + "\x00" + archiveKey(f.Name)) {
				return true
			}
		}
		if r.Database == nil {
			return false
		}
		db := "r\x00" + r.Database.Host + "\x00" + r.Database.Port + "\x00" + r.Database.Name + "\x00"
		for _, set := range r.Rows {
			for _, k := range rowKeys(set) {
				if fn(db + set.Table + "\x00" + k) {
					return true
				}
			}
		}
		return false
	}
	each(a, func(k string) bool { have[k] = true; return false })
	return each(b, func(k string) bool { return have[k] })
}

// UndoFirst are the publishes of all (newest first, as journal.Store.List has them) that must be undone
// before the one id names, newest first: the newer ones still standing that wrote over some of it, or
// over some of those.
func UndoFirst(all []journal.Record, id string) []journal.Record {
	at := -1
	for i, r := range all {
		if r.ID == id {
			at = i
		}
	}
	if at < 0 {
		return nil
	}
	chain := []journal.Record{all[at]}
	for i := at - 1; i >= 0; i-- {
		r := all[i]
		if r.UndoneBy != "" || r.UndoOf != "" {
			continue
		}
		for _, c := range chain {
			if Overlap(c, r) {
				chain = append(chain, r)
				break
			}
		}
	}
	out := make([]journal.Record, 0, len(chain)-1)
	for i := len(chain) - 1; i > 0; i-- {
		out = append(out, chain[i])
	}
	return out
}

// ErrWorldRunning is the error of an undo refused because the world server holds the files it puts back.
var ErrWorldRunning = errors.New("the world server is running and holds its map data open: stop it, then undo")

// UndoPublish undoes the publish id of store and returns the undo's own record. An undo that fails part
// of the way puts back what it had done.
func UndoPublish(store *journal.Store, id string, run Runner) (journal.Record, error) {
	r, err := store.Get(id)
	if err != nil {
		return r, err
	}
	switch {
	case r.UndoOf != "":
		return r, errors.New("that is an undo itself: redo the publish it undid")
	case r.UndoneBy != "":
		return r, errors.New("that publish is already undone")
	}
	undo, err := putBack(store, r, run)
	if err != nil {
		return undo, err
	}
	r.UndoneBy = undo.ID
	if r.UndoneBy == "" {
		// Everything was back as it was already.
		r.UndoneBy = nothingToRedo
	}
	r.UndoneAt = &undo.Time
	return undo, store.Put(r)
}

// nothingToRedo is the UndoneBy of a publish whose undo changed nothing.
const nothingToRedo = "none"

// RedoPublish puts back what the undo of publish id took away.
func RedoPublish(store *journal.Store, id string, run Runner) error {
	r, err := store.Get(id)
	if err != nil {
		return err
	}
	if r.UndoneBy == "" {
		return errors.New("that publish is not undone")
	}
	if r.UndoneBy != nothingToRedo {
		undo, err := store.Get(r.UndoneBy)
		if err != nil {
			return err
		}
		again, err := putBack(store, undo, run)
		if err != nil {
			return err
		}
		// The publish's own record says what was there before it, so the redo's is not needed.
		if again.ID != "" {
			_ = store.Delete(again.ID)
		}
		_ = store.Delete(undo.ID)
	}
	r.UndoneBy, r.UndoneAt = "", nil
	return store.Put(r)
}

// putBack writes what r kept over what r wrote, recorded in a record of its own, which it returns.
func putBack(store *journal.Store, r journal.Record, run Runner) (journal.Record, error) {
	if run == nil {
		run = OSRunner{}
	}
	if holdsServerFiles(r) && r.World != "" && run.Running(r.World) {
		return journal.Record{}, ErrWorldRunning
	}
	t, err := store.Begin(r.Title, r.ID)
	if err != nil {
		return journal.Record{}, err
	}
	t.SetWorld(r.World)
	err = writeBack(store, r, t)
	failed := ""
	if err != nil {
		failed = err.Error()
	}
	done, endErr := t.End(failed)
	if err == nil {
		return done, endErr
	}
	if done.ID != "" {
		if back := writeBack(store, done, nil); back != nil {
			return done, fmt.Errorf("%w (and what it had put back could not be taken away again: %v; the history keeps it)", err, back)
		}
		_ = store.Delete(done.ID)
	}
	return journal.Record{}, err
}

// holdsServerFiles says whether r wrote files a running world server holds open.
func holdsServerFiles(r journal.Record) bool {
	for _, f := range r.Files {
		if f.Kind != "sql" {
			return true
		}
	}
	return false
}

// writeBack puts back what r kept: the server's files, the rows, and the patch last, so the patch stays
// newer than the server's map data and the next publish rebuilds that rather than trusting it
// (mapsCurrent). t records it, nil for nothing.
func writeBack(store *journal.Store, r journal.Record, t *journal.Tx) error {
	defer SetRecording(recording.Load())
	SetRecording(t)
	for _, f := range r.Files {
		if err := keepFiles(f.Kind, f.Path); err != nil {
			return err
		}
	}
	for _, f := range r.Files {
		if err := writeFileBack(store, r.ID, f); err != nil {
			return err
		}
	}
	if len(r.Rows) > 0 {
		db, err := recordDB(r)
		if err != nil {
			return err
		}
		run := func() error { return runScript(db, undoRowsSQL(r.Rows)) }
		if t == nil {
			err = run()
		} else {
			err = keepAround(t, *r.Database, db, r.Rows, run)
		}
		if err != nil {
			return fmt.Errorf("putting back the world database's rows: %w", err)
		}
	}
	for path, files := range byPatch(r.Patch) {
		if err := writePatchBack(store, r.ID, path, files); err != nil {
			return err
		}
	}
	return nil
}

// writeFileBack puts back a loose file as f kept it.
func writeFileBack(store *journal.Store, id string, f journal.File) error {
	if f.Before == journal.Absent {
		if err := os.Remove(f.Path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	b, err := store.Blob(id, f.Blob)
	if err != nil {
		return fmt.Errorf("the old %s is missing from the publish history: %w", filepath.Base(f.Path), err)
	}
	if err := os.MkdirAll(filepath.Dir(f.Path), 0o755); err != nil {
		return err
	}
	tmp := f.Path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return replaceFile(tmp, f.Path)
}

// writePatchBack puts back the files of the client patch at path as they were kept: the ones it had are
// written, the ones it had not leave it, and a patch left with nothing in it goes.
func writePatchBack(store *journal.Store, id, path string, files []journal.PatchFile) error {
	dataDir := filepath.Dir(path)
	if PatchPath(dataDir) != path {
		return fmt.Errorf("Meld's patch in %s is %s now, not %s", dataDir, filepath.Base(PatchPath(dataDir)), filepath.Base(path))
	}
	var write []mpq.File
	var drop []string
	for _, f := range files {
		if f.Before == journal.Absent {
			drop = append(drop, f.Name)
			continue
		}
		b, err := store.Blob(id, f.Blob)
		if err != nil {
			return fmt.Errorf("the old %s is missing from the publish history: %w", f.Name, err)
		}
		write = append(write, mpq.File{Name: f.Name, Data: b})
	}
	if len(write) == 0 && !fileExists(path) {
		return nil
	}
	if _, err := InstallDropping(dataDir, write, drop); err != nil {
		return err
	}
	return removeEmptyPatch(dataDir)
}

// removeEmptyPatch removes Meld's patch from dataDir when no client file is left in it, so the client is
// as it was before Meld's first write.
func removeEmptyPatch(dataDir string) error {
	unlock, err := lockPatch(dataDir)
	if err != nil {
		return err
	}
	defer unlock()
	path := PatchPath(dataDir)
	a, err := mpq.Open(path)
	if err != nil {
		return err
	}
	names, err := a.ListFile()
	owner := archiveOwnerOf(a)
	_ = a.Close()
	if err != nil || owner != mpq.MarkerName {
		return err
	}
	for _, n := range names {
		if n != "" && n[0] != '(' {
			return nil
		}
	}
	if r := heldReader(); r != nil {
		r.Suspend()
		defer func() { _ = r.Resume() }()
	}
	return os.Remove(path)
}
