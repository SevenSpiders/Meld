// Package journal keeps what a publish replaces in the game, so the publish can be listed later and
// undone: the files of Meld's client patch, the server's loose files (map data and tables) and the rows
// of the world database, each as it was before the write. A Store is a folder with one folder a publish:
// record.json and the old contents beside it. This package only stores; internal/vmangos writes the game
// and puts things back (undo.go there).
//
// A write is kept before it is made: a publish that cannot be recorded is refused rather than made
// without a way back, and a record of a Meld that died half way still holds everything it replaced.
package journal

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Absent is the sum of a file that is not there.
const Absent = "-"

// Record is one publish, or the undo of one (UndoOf).
type Record struct {
	ID   string    `json:"id"`
	Time time.Time `json:"time"`
	// Title names what was published, "Northrend 30_21".
	Title string `json:"title"`
	// Done says the publish ended while Meld ran, whether or not it failed (Error). A record that is not
	// done, and not the one being written, is of a Meld that died in the middle.
	Done  bool   `json:"done"`
	Error string `json:"error,omitempty"`
	// UndoneBy is the record of this publish's undo, "" while the publish stands; UndoneAt is when.
	UndoneBy string     `json:"undoneBy,omitempty"`
	UndoneAt *time.Time `json:"undoneAt,omitempty"`
	// UndoOf is the publish this record is the undo of, whose old contents are what redoing it puts back.
	UndoOf string `json:"undoOf,omitempty"`
	// World is the image name of the world server that holds Files open, "" when none does.
	World string `json:"world,omitempty"`
	// Files are the server's loose files, Patch the files in Meld's client patch, Rows the rows of the
	// world database Database names.
	Files    []File      `json:"files,omitempty"`
	Patch    []PatchFile `json:"patch,omitempty"`
	Rows     []Rows      `json:"rows,omitempty"`
	Database *Database   `json:"database,omitempty"`
}

// File is a loose file the publish replaced, added (Before Absent) or removed (After Absent).
type File struct {
	Path string `json:"path"`
	// Kind groups the files in the list: "maps", "vmaps", "mmaps", "dbc" or "backup".
	Kind string `json:"kind"`
	// Blob is the old contents' file in the record's folder, "" when there were none.
	Blob   string `json:"blob,omitempty"`
	Before string `json:"before"`
	// After is the sum of what the publish wrote; "" while the publish runs, and for good when Meld died in it.
	After string `json:"after,omitempty"`
}

// PatchFile is a file in the client patch at Patch, as File is a loose one.
type PatchFile struct {
	Patch  string `json:"patch"`
	Name   string `json:"name"`
	Blob   string `json:"blob,omitempty"`
	Before string `json:"before"`
	After  string `json:"after,omitempty"`
}

// Database names a world database without its password, which stays in the server's own configuration
// (Root, the server folder of core Core).
type Database struct {
	Core string `json:"core"`
	Root string `json:"root"`
	Host string `json:"host"`
	Port string `json:"port"`
	Name string `json:"name"`
}

// Rows is what a publish changed in one table: the rows it took away (or as they were before it changed
// them) and the rows it put there, each a list of SQL literals in the order of Columns.
type Rows struct {
	Table   string   `json:"table"`
	Columns []Column `json:"columns"`
	// Where selects the rows the publish's SQL could reach.
	Where   string     `json:"where"`
	Removed [][]string `json:"removed,omitempty"`
	Added   [][]string `json:"added,omitempty"`
	// Whole says Removed is every row Where selected before the publish, and what it added is not known:
	// Meld died before it read the rows again.
	Whole bool `json:"whole,omitempty"`
}

// Column is a table's column: its name, its type, whether it is in the primary key, and whether the world
// server fills it in by itself, so a row that differs only there is still the one the publish wrote.
type Column struct {
	Name   string `json:"name"`
	Type   string `json:"type"`
	Key    bool   `json:"key,omitempty"`
	Server bool   `json:"server,omitempty"`
}

// Store is a folder of records.
type Store struct {
	dir string
	mu  sync.Mutex
}

// New is the store in dir, which need not exist yet.
func New(dir string) *Store { return &Store{dir: dir} }

// Dir is the store's folder.
func (s *Store) Dir() string { return s.dir }

const recordFile = "record.json"

// validID says whether id is a record's folder name, so an ID from the page never leaves the store.
func validID(id string) bool {
	return id != "" && !strings.ContainsAny(id, `/\:`) && id != "." && id != ".."
}

func (s *Store) folder(id string) string { return filepath.Join(s.dir, id) }

// Get reads a record.
func (s *Store) Get(id string) (Record, error) {
	if !validID(id) {
		return Record{}, fmt.Errorf("%q is not a publish", id)
	}
	b, err := os.ReadFile(filepath.Join(s.folder(id), recordFile))
	if errors.Is(err, fs.ErrNotExist) {
		return Record{}, errors.New("that publish is no longer in the history")
	}
	if err != nil {
		return Record{}, err
	}
	var r Record
	if err := json.Unmarshal(b, &r); err != nil {
		return Record{}, fmt.Errorf("the history of %s cannot be read: %w", id, err)
	}
	r.ID = id
	return r, nil
}

// List reads every record, newest first. A folder without a readable record is left out.
func (s *Store) List() ([]Record, error) {
	entries, err := os.ReadDir(s.dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []Record
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		if r, err := s.Get(e.Name()); err == nil {
			out = append(out, r)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if !out[i].Time.Equal(out[j].Time) {
			return out[i].Time.After(out[j].Time)
		}
		return out[i].ID > out[j].ID
	})
	return out, nil
}

// Put writes a record's record.json, through a temporary file renamed over it.
func (s *Store) Put(r Record) error {
	if !validID(r.ID) {
		return fmt.Errorf("%q is not a publish", r.ID)
	}
	b, err := json.Marshal(r)
	if err != nil {
		return err
	}
	return writeSynced(filepath.Join(s.folder(r.ID), recordFile), b)
}

// Delete forgets a record with the old contents it kept: the publish can no longer be undone.
func (s *Store) Delete(id string) error {
	if !validID(id) {
		return fmt.Errorf("%q is not a publish", id)
	}
	return os.RemoveAll(s.folder(id))
}

// Blob reads old contents a record kept.
func (s *Store) Blob(id, blob string) ([]byte, error) {
	if !validID(id) || !validID(blob) {
		return nil, fmt.Errorf("%q has no %q", id, blob)
	}
	return os.ReadFile(filepath.Join(s.folder(id), blob))
}

// Size is how many bytes a record's folder takes.
func (s *Store) Size(id string) int64 {
	var n int64
	if !validID(id) {
		return 0
	}
	entries, _ := os.ReadDir(s.folder(id))
	for _, e := range entries {
		if fi, err := e.Info(); err == nil && !fi.IsDir() {
			n += fi.Size()
		}
	}
	return n
}

// Tx is a record being written. Its methods take a nil Tx as "nothing is recorded" and do nothing.
type Tx struct {
	s *Store

	mu    sync.Mutex
	rec   Record
	blobs int
	files map[string]int
	patch map[string]int
	ended bool
}

// Begin starts a record titled title, the undo of the record undoOf unless that is "".
func (s *Store) Begin(title, undoOf string) (*Tx, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.MkdirAll(s.dir, 0o755); err != nil {
		return nil, err
	}
	now := time.Now()
	stamp := now.Format("20060102-150405")
	for i := 0; ; i++ {
		id := stamp
		if i > 0 {
			id += "-" + strconv.Itoa(i)
		}
		err := os.Mkdir(s.folder(id), 0o755)
		if errors.Is(err, fs.ErrExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		t := &Tx{s: s, rec: Record{ID: id, Time: now, Title: title, UndoOf: undoOf}, files: map[string]int{}, patch: map[string]int{}}
		return t, s.Put(t.rec)
	}
}

// ID is the record's ID, "" for a nil Tx.
func (t *Tx) ID() string {
	if t == nil {
		return ""
	}
	return t.rec.ID
}

// SetWorld names the world server that holds the kept loose files open.
func (t *Tx) SetWorld(image string) {
	if t == nil {
		return
	}
	t.mu.Lock()
	t.rec.World = image
	t.mu.Unlock()
}

// keepBlob stores old contents and names them, on the disk itself when it returns with sync set: a map's
// loose files are many and the server's extractors can make them again, the patch's files are few and
// kept nowhere else. The caller holds mu.
func (t *Tx) keepBlob(r io.Reader, sync bool) (blob, sum string, err error) {
	blob = strconv.Itoa(t.blobs) + ".bin"
	f, err := os.Create(filepath.Join(t.s.folder(t.rec.ID), blob))
	if err != nil {
		return "", "", err
	}
	h := sha256.New()
	_, err = io.Copy(io.MultiWriter(f, h), r)
	if err == nil && sync {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(f.Name())
		return "", "", err
	}
	t.blobs++
	return blob, hex.EncodeToString(h.Sum(nil)), nil
}

// KeepFiles keeps the loose files at paths as they are now (a missing one as missing), before they are
// replaced, removed or made. A path kept before in this record is left as first kept. The record is on
// disk when it returns.
func (t *Tx) KeepFiles(kind string, paths ...string) error {
	if t == nil || len(paths) == 0 {
		return nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.ended {
		return errEnded
	}
	for _, p := range paths {
		if _, ok := t.files[p]; ok {
			continue
		}
		f := File{Path: p, Kind: kind, Before: Absent}
		in, err := os.Open(p)
		switch {
		case errors.Is(err, fs.ErrNotExist):
		case err != nil:
			return fmt.Errorf("keeping %s for undo: %w", p, err)
		default:
			f.Blob, f.Before, err = t.keepBlob(in, false)
			_ = in.Close()
			if err != nil {
				return fmt.Errorf("keeping %s for undo: %w", p, err)
			}
		}
		t.files[p] = len(t.rec.Files)
		t.rec.Files = append(t.rec.Files, f)
	}
	return t.s.Put(t.rec)
}

// NoteAdded records loose files made since KeepFiles was last called, which were not there before: the
// output of a tool whose file names are not known until it has run. A path already kept is left as kept.
func (t *Tx) NoteAdded(kind string, paths ...string) error {
	if t == nil || len(paths) == 0 {
		return nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.ended {
		return errEnded
	}
	for _, p := range paths {
		if _, ok := t.files[p]; ok {
			continue
		}
		t.files[p] = len(t.rec.Files)
		t.rec.Files = append(t.rec.Files, File{Path: p, Kind: kind, Before: Absent})
	}
	return t.s.Put(t.rec)
}

var errEnded = errors.New("the publish has ended, so nothing more is recorded in it")

// PatchChange is a file of the client patch about to change: its old and new contents, nil for none.
type PatchChange struct {
	Name          string
	Before, After []byte
}

// KeepPatch keeps the files of the client patch at patch that a write is about to change; next gives them
// one at a time, so a large patch is never held whole. It returns the call to make once the patch is
// written: without it (the write failed) the files are dropped from the record at its end.
func (t *Tx) KeepPatch(patch string, next func(yield func(PatchChange) error) error) (written func(), err error) {
	if t == nil {
		return func() {}, nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.ended {
		return nil, errEnded
	}
	after := map[int]string{}
	err = next(func(c PatchChange) error {
		key := patch + "\x00" + strings.ToLower(c.Name)
		i, ok := t.patch[key]
		if !ok {
			f := PatchFile{Patch: patch, Name: c.Name, Before: Absent}
			if c.Before != nil {
				var err error
				if f.Blob, f.Before, err = t.keepBlob(bytes.NewReader(c.Before), true); err != nil {
					return fmt.Errorf("keeping %s for undo: %w", c.Name, err)
				}
			}
			i = len(t.rec.Patch)
			t.patch[key] = i
			t.rec.Patch = append(t.rec.Patch, f)
		}
		after[i] = Sum(c.After)
		return nil
	})
	if err != nil {
		return nil, err
	}
	if len(after) == 0 {
		return func() {}, nil
	}
	return func() {
		t.mu.Lock()
		defer t.mu.Unlock()
		for i, sum := range after {
			t.rec.Patch[i].After = sum
		}
		_ = t.s.Put(t.rec)
	}, t.s.Put(t.rec)
}

// KeepRows keeps rows of the world database db before a script changes them (each of rows Whole), and
// returns the call to make with what changed once the script has run.
func (t *Tx) KeepRows(db Database, rows []Rows) (changed func([]Rows) error, err error) {
	if t == nil {
		return func([]Rows) error { return nil }, nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.ended {
		return nil, errEnded
	}
	if t.rec.Database != nil && *t.rec.Database != db {
		return nil, errors.New("one publish writes one world database")
	}
	t.rec.Database = &db
	at := len(t.rec.Rows)
	t.rec.Rows = append(t.rec.Rows, rows...)
	return func(diff []Rows) error {
		t.mu.Lock()
		defer t.mu.Unlock()
		t.rec.Rows = append(t.rec.Rows[:at:at], diff...)
		return t.s.Put(t.rec)
	}, t.s.Put(t.rec)
}

// End finishes the record: the files the publish left as they were are dropped from it, and the rest get
// the sum of what is there now. A record that changed nothing is deleted, and the Record returned has no
// ID. failed is why the publish stopped, "" when it went through.
func (t *Tx) End(failed string) (Record, error) {
	if t == nil {
		return Record{}, nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.ended {
		return t.rec, nil
	}
	t.ended = true
	dir := t.s.folder(t.rec.ID)
	files := t.rec.Files[:0:0]
	for _, f := range t.rec.Files {
		sum, err := FileSum(f.Path)
		if err != nil {
			return t.rec, err
		}
		if f.After = sum; f.After == f.Before {
			dropBlob(dir, f.Blob)
			continue
		}
		files = append(files, f)
	}
	patch := t.rec.Patch[:0:0]
	for _, f := range t.rec.Patch {
		if f.After == "" || f.After == f.Before {
			dropBlob(dir, f.Blob)
			continue
		}
		patch = append(patch, f)
	}
	rows := t.rec.Rows[:0:0]
	for _, r := range t.rec.Rows {
		if r.Whole || len(r.Removed) > 0 || len(r.Added) > 0 {
			rows = append(rows, r)
		}
	}
	t.rec.Files, t.rec.Patch, t.rec.Rows = files, patch, rows
	if len(rows) == 0 {
		t.rec.Database = nil
	}
	if len(files) == 0 && len(patch) == 0 && len(rows) == 0 {
		err := t.s.Delete(t.rec.ID)
		t.rec.ID = ""
		return t.rec, err
	}
	t.rec.Done, t.rec.Error = true, failed
	return t.rec, t.s.Put(t.rec)
}

func dropBlob(dir, blob string) {
	if blob != "" {
		_ = os.Remove(filepath.Join(dir, blob))
	}
}

// Sum is the sum of contents, Absent for nil.
func Sum(b []byte) string {
	if b == nil {
		return Absent
	}
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

// FileSum is the sum of the file at path, Absent when there is none.
func FileSum(path string) (string, error) {
	f, err := os.Open(path)
	if errors.Is(err, fs.ErrNotExist) {
		return Absent, nil
	}
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// writeSynced writes b to path through a temporary file, synced before it is renamed over path.
func writeSynced(path string, b []byte) error {
	tmp := path + ".tmp"
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp, path)
	}
	if err != nil {
		_ = os.Remove(tmp)
	}
	return err
}
