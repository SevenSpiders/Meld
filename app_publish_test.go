package main

import (
	"path/filepath"
	"strings"
	"testing"

	"Meld/internal/adt"
	"Meld/internal/mpq"
	"Meld/internal/vmangos"
)

// The publish history through the app: a region published twice, with an editor's save in between, is
// listed, undone (the newer publish asked about first), redone, refused over a change made since, and
// everything of Meld's is taken out and put back.
func TestPublishHistory(t *testing.T) {
	cache := t.TempDir()
	t.Setenv("LocalAppData", cache)
	t.Setenv("XDG_CACHE_HOME", cache)
	root := chainSaveClient(t)
	dataDir := filepath.Join(root, "Data")
	running := false
	a := &App{gameUp: func() bool { return running }, publishDir: filepath.Join(t.TempDir(), "publishes")}
	a.cfg.WowPath = root
	a.pendingWatch.Store(true)

	tile := func() string {
		t.Helper()
		arch, err := mpq.Open(vmangos.PatchPath(dataDir))
		if err != nil {
			return ""
		}
		defer arch.Close()
		b, _ := arch.ReadFile(adt.TilePath(chainSaveMap, 0, 0, ""))
		return string(b)
	}
	publish := func(h float32) PublishSummary {
		t.Helper()
		if _, err := a.BeginPublish("ChainSave 0_0", "vmangos"); err != nil {
			t.Fatal(err)
		}
		if _, err := a.SaveRegion(chainEdit(h)); err != nil {
			t.Fatal(err)
		}
		s, err := a.EndPublish("")
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	list := func() []PublishSummary {
		t.Helper()
		l, err := a.PublishHistory()
		if err != nil {
			t.Fatal(err)
		}
		return l
	}

	first := publish(3)
	if first.ID == "" || first.State != "done" || first.Client == 0 || first.Server != 0 || first.Rows != 0 {
		t.Fatalf("the first publish: %+v", first)
	}
	one := tile()
	if again := publish(3); again.ID != "" || len(list()) != 1 {
		t.Fatalf("a publish that wrote nothing is in the history: %+v", again)
	}
	// An editor's own save is no publish, but shows among what is in the game.
	if err := a.saveClientFiles(dataDir, []mpq.File{{Name: vmangos.SpellIconPath, Data: []byte("icons")}}); err != nil {
		t.Fatal(err)
	}
	second := publish(5)
	two := tile()
	items, err := a.PublishItems(first.ID)
	if err != nil || len(items) != first.Client || items[0].Place != "client" || items[0].Action != "add" {
		t.Fatalf("the first publish's items %+v, %v", items, err)
	}
	info, err := a.InGame()
	if err != nil || !info.State.Exists || info.State.Data != "" {
		t.Fatalf("in the game: %+v, %v", info, err)
	}
	if got := info.From[strings.ToLower(adt.TilePath(chainSaveMap, 0, 0, ""))]; got != second.ID {
		t.Errorf("the tile is said to be from %q, want %q", got, second.ID)
	}
	if _, ok := info.From[strings.ToLower(vmangos.SpellIconPath)]; ok {
		t.Error("the editor's file is said to be from a publish")
	}

	// The first publish can't go alone.
	rep, err := a.UndoPublish(first.ID, false, false)
	if err != nil || len(rep.Undone) > 0 || len(rep.Newer) != 1 || rep.Newer[0].ID != second.ID || tile() != two {
		t.Fatalf("undoing the first of two: %+v, %v", rep, err)
	}
	running = true
	if _, err := a.UndoPublish(second.ID, false, false); err == nil || tile() != two {
		t.Fatalf("undone while the game holds the patch: %v", err)
	}
	running = false
	if rep, err = a.UndoPublish(second.ID, false, false); err != nil || len(rep.Undone) == 0 || tile() != one {
		t.Fatalf("undoing the second: %+v, %v", rep, err)
	}
	if l := list(); len(l) != 2 || l[0].State != "undone" || l[0].UndoneAt == nil || l[1].State != "done" {
		t.Fatalf("the history after an undo: %+v", l)
	}
	if err := a.RedoPublish(second.ID); err != nil || tile() != two {
		t.Fatalf("the redo: %v", err)
	}
	if rep, err = a.UndoPublish(first.ID, true, false); err != nil || len(rep.Undone) == 0 || tile() != "" {
		t.Fatalf("undoing both: %+v, %v", rep, err)
	}
	if err := a.RedoPublish(first.ID); err != nil || tile() != one {
		t.Fatalf("redoing the first: %v", err)
	}

	// Something else writes the tile: the undo says so, and goes on only when told to.
	if err := a.saveClientFiles(dataDir, []mpq.File{{Name: adt.TilePath(chainSaveMap, 0, 0, ""), Data: []byte("by hand")}}); err != nil {
		t.Fatal(err)
	}
	if rep, err = a.UndoPublish(first.ID, false, false); err != nil || len(rep.Undone) > 0 || len(rep.Drift) != 1 || tile() != "by hand" {
		t.Fatalf("undoing over a change: %+v, %v", rep, err)
	}
	if err := a.RedoPublish(second.ID); err == nil || tile() != "by hand" {
		t.Fatalf("a redo over a change: %v", err)
	}

	// Everything out: the client has no patch of Meld's, and the history puts the rest back.
	if err := a.TakeOutEverything(); err != nil {
		t.Fatal(err)
	}
	if info, err = a.InGame(); err != nil || info.State.Exists {
		t.Fatalf("left in the game: %+v, %v", info.State, err)
	}
	l := list()
	if l[0].Title != "Everything else of Meld's, taken out" {
		t.Fatalf("the history after taking everything out: %+v", l)
	}
	if rep, err = a.UndoPublish(l[0].ID, false, false); err != nil || len(rep.Undone) == 0 {
		t.Fatalf("putting the rest back: %+v, %v", rep, err)
	}
	if info, err = a.InGame(); err != nil || len(info.State.Files) != 1 || info.State.Files[0].Name != vmangos.SpellIconPath {
		t.Fatalf("put back: %+v, %v", info.State, err)
	}

	if err := a.ForgetPublish(second.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := a.UndoPublish("../publishes", false, false); err == nil {
		t.Error("a path was taken for a publish")
	}
	if len(list()) != len(l)-1 {
		t.Errorf("after forgetting one: %+v", list())
	}
}

// A publish whose page went away is ended by the next one, and a write after a publish's end is not kept
// in it.
func TestPublishCutShort(t *testing.T) {
	cache := t.TempDir()
	t.Setenv("LocalAppData", cache)
	t.Setenv("XDG_CACHE_HOME", cache)
	root := chainSaveClient(t)
	a := &App{gameUp: func() bool { return false }, publishDir: filepath.Join(t.TempDir(), "publishes")}
	a.cfg.WowPath = root
	a.pendingWatch.Store(true)
	if _, err := a.BeginPublish("cut short", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SaveRegion(chainEdit(3)); err != nil {
		t.Fatal(err)
	}
	if err := a.TakeOutEverything(); err == nil {
		t.Error("an undo ran beside a publish")
	}
	if _, err := a.BeginPublish("next", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := a.EndPublish(""); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SaveRegion(chainEdit(4)); err != nil {
		t.Fatal(err)
	}
	l, err := a.PublishHistory()
	if err != nil || len(l) != 1 || l[0].Title != "cut short" || l[0].State != "failed" || l[0].Error == "" {
		t.Fatalf("the history: %+v, %v", l, err)
	}
}
