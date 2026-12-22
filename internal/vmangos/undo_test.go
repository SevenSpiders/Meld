package vmangos

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"Meld/internal/journal"
	"Meld/internal/mpq"
)

// Every statement a publish runs, for both cores, names rows the undo can find, and names them by the
// key of the row it writes.
func TestReachedRowsKnowsEveryPublishStatement(t *testing.T) {
	info := &MapInfo{Type: 1, Name: "O'Hare WHERE `x` = 1"}
	for name, script := range map[string]string{
		"vmangos spawns":     ExportSQLFor(VMaNGOS, cmangosEdits(), fixedTime).SQL,
		"azerothcore spawns": ExportSQLFor(AzerothCore, cmangosEdits(), fixedTime).SQL,
		"map_template":       templateSQL(MapSpec{Dir: "MyWorld", MapID: 1901}),
		"map_template info":  templateSQL(MapSpec{Dir: "MyWorld", MapID: 1901, Info: info}),
		"instance_template":  ACInstanceSQL(MapSpec{Dir: "MyWorld", MapID: 1901, Info: info}),
	} {
		rows, err := reachedRows(script)
		if err != nil {
			t.Errorf("%s: %v", name, err)
		}
		if len(rows) == 0 {
			t.Errorf("%s: no rows", name)
		}
		for _, r := range rows {
			if strings.HasSuffix(name, "info") && r.where != "(`entry` = 1901)" {
				t.Errorf("%s reaches %s where %s", name, r.table, r.where)
			}
		}
	}
	rows, _ := reachedRows(ExportSQLFor(AzerothCore, cmangosEdits(), fixedTime).SQL)
	want := map[string]string{
		"creature": "`guid` = 10000500", "waypoint_data": "`id` = 100005000", "creature_formations": "`memberGUID` = 10000501",
		"creature_equip_template": "`CreatureID` = 3", "pool_template": "`entry` = 100000077", "pool_pool": "`pool_id` = 100000077", "gameobject": "`guid` = 10000600",
	}
	for _, r := range rows {
		if w := want[r.table]; w != "" && !strings.Contains(r.where, "("+w+")") {
			t.Errorf("%s: %s does not reach %s", r.table, r.where, w)
		}
		delete(want, r.table)
	}
	if len(want) > 0 {
		t.Errorf("tables not reached: %v", want)
	}
	if _, err := reachedRows("TRUNCATE creature;"); err == nil {
		t.Error("a statement the undo does not know was let through")
	}
	if _, err := reachedRows("INSERT INTO `item_template` (`entry`) VALUES (1);"); err == nil {
		t.Error("a table the undo does not know was let through")
	}
}

// publishFiles writes files into the patch of dataDir as a publish of store.
func publishFiles(t *testing.T, store *journal.Store, dataDir string, files []mpq.File, drop ...string) journal.Record {
	t.Helper()
	tx, err := store.Begin("test", "")
	if err != nil {
		t.Fatal(err)
	}
	SetRecording(tx)
	defer SetRecording(nil)
	if _, err := InstallDropping(dataDir, files, drop); err != nil {
		t.Fatal(err)
	}
	r, err := tx.End("")
	if err != nil {
		t.Fatal(err)
	}
	return r
}

// patchContents is every client file in the patch of dataDir, nil without a patch.
func patchContents(t *testing.T, dataDir string) map[string]string {
	t.Helper()
	if !fileExists(PatchPath(dataDir)) {
		return nil
	}
	a, err := mpq.Open(PatchPath(dataDir))
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	names, err := a.ListFile()
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]string{}
	for _, n := range names {
		if n == "" || n[0] == '(' {
			continue
		}
		b, err := a.ReadFile(n)
		if err != nil {
			t.Fatal(err)
		}
		out[n] = string(b)
	}
	return out
}

func sameContents(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if w, ok := b[k]; !ok || w != v {
			return false
		}
	}
	return true
}

// A publish's client files come back out of the patch, one at a time: a file it added leaves, one it
// replaced or dropped returns, files of other publishes stay, and undoing the first write ever leaves
// the client without a patch, as it was.
func TestUndoClientPatch(t *testing.T) {
	old := pendingRoot
	root := t.TempDir()
	pendingRoot = func() string { return root }
	defer func() { pendingRoot = old }()
	dataDir := t.TempDir()
	store := journal.New(filepath.Join(t.TempDir(), "publishes"))

	a, b, c := `World\Maps\X\X_1_1.adt`, `World\Maps\X\X_1_2.adt`, `World\Maps\Y\Y_3_3.adt`
	first := publishFiles(t, store, dataDir, []mpq.File{{Name: a, Data: []byte("a1")}, {Name: b, Data: []byte("b1")}})
	one := patchContents(t, dataDir)
	other := publishFiles(t, store, dataDir, []mpq.File{{Name: c, Data: []byte("c1")}, {Name: a, Data: []byte("a1")}})
	if len(other.Patch) != 1 {
		t.Fatalf("a file written with the bytes it had was recorded: %+v", other.Patch)
	}
	second := publishFiles(t, store, dataDir, []mpq.File{{Name: a, Data: []byte("a2")}}, b)
	if len(second.Patch) != 2 {
		t.Fatalf("recorded %+v", second.Patch)
	}
	all, _ := store.List()
	if need := UndoFirst(all, first.ID); len(need) != 1 || need[0].ID != second.ID {
		t.Fatalf("undo first %+v", need)
	}
	if need := UndoFirst(all, other.ID); len(need) != 0 {
		t.Fatalf("an independent publish must be undoable by itself, not after %+v", need)
	}
	if drift, err := UndoDrift(first); err != nil || len(drift) != 2 {
		t.Fatalf("drift %v, %v", drift, err)
	}
	if drift, err := UndoDrift(second); err != nil || len(drift) != 0 {
		t.Fatalf("drift %v, %v", drift, err)
	}

	two := patchContents(t, dataDir)
	if _, err := UndoPublish(store, second.ID, nil); err != nil {
		t.Fatal(err)
	}
	if got := patchContents(t, dataDir); got[a] != "a1" || got[b] != "b1" || got[c] != "c1" {
		t.Fatalf("after undoing the second publish: %v", got)
	}
	if _, err := UndoPublish(store, second.ID, nil); err == nil {
		t.Error("a publish was undone twice")
	}
	if err := RedoPublish(store, second.ID, nil); err != nil {
		t.Fatal(err)
	}
	if got := patchContents(t, dataDir); !sameContents(got, two) {
		t.Fatalf("after the redo: %v, want %v", got, two)
	}
	for _, id := range []string{second.ID, other.ID} {
		if _, err := UndoPublish(store, id, nil); err != nil {
			t.Fatal(err)
		}
	}
	if got := patchContents(t, dataDir); !sameContents(got, one) {
		t.Fatalf("after undoing both: %v, want %v", got, one)
	}
	if _, err := UndoPublish(store, first.ID, nil); err != nil {
		t.Fatal(err)
	}
	if fileExists(PatchPath(dataDir)) {
		t.Error("an empty patch was left in the client")
	}
	if err := RedoPublish(store, first.ID, nil); err != nil {
		t.Fatal(err)
	}
	if got := patchContents(t, dataDir); !sameContents(got, one) {
		t.Fatalf("after redoing the first: %v, want %v", got, one)
	}
}

// The server's files a rebuild replaces come back, the ones it added go, the ones it wrote again with
// the same bytes are not kept, and a running world server stops the undo before anything is touched.
func TestUndoServerFiles(t *testing.T) {
	data := t.TempDir()
	put := func(rel, text string) {
		p := filepath.Join(data, rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	state := func() string {
		var b bytes.Buffer
		_ = filepath.Walk(filepath.Join(data, "maps"), func(p string, fi os.FileInfo, err error) error {
			if err == nil && !fi.IsDir() {
				c, _ := os.ReadFile(p)
				b.WriteString(filepath.Base(p) + "=" + string(c) + "\n")
			}
			return nil
		})
		return b.String()
	}
	put("maps/5710101.map", "same")
	put("maps/5710102.map", "old")
	put("maps/5710103.map", "gone")
	put("maps/0000101.map", "another map")
	put("stage/5710101.map", "same")
	put("stage/5710102.map", "new")
	put("stage/5710104.map", "added")
	before := state()

	store := journal.New(filepath.Join(t.TempDir(), "publishes"))
	tx, err := store.Begin("maps", "")
	if err != nil {
		t.Fatal(err)
	}
	tx.SetWorld(acWorldImage)
	SetRecording(tx)
	ofMap := func(n string) bool { return isMapTile(n, 571) }
	stage, maps := filepath.Join(data, "stage"), filepath.Join(data, "maps")
	if err := keepReplaced("maps", stage, maps, ofMap, ofMap); err != nil {
		t.Fatal(err)
	}
	removeFiles(maps, ofMap)
	if err := moveMatching(stage, maps, ofMap); err != nil {
		t.Fatal(err)
	}
	SetRecording(nil)
	r, err := tx.End("")
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Files) != 3 {
		t.Fatalf("recorded %+v", r.Files)
	}
	after := state()
	running := &fakeRunner{serverUp: true, image: acWorldImage}
	if _, err := UndoPublish(store, r.ID, running); err == nil {
		t.Fatal("an undo went through under a running world server")
	}
	if state() != after {
		t.Fatal("the refused undo changed the server's files")
	}
	if _, err := UndoPublish(store, r.ID, &fakeRunner{}); err != nil {
		t.Fatal(err)
	}
	if got := state(); got != before {
		t.Fatalf("after the undo:\n%swant\n%s", got, before)
	}
	if err := RedoPublish(store, r.ID, &fakeRunner{}); err != nil {
		t.Fatal(err)
	}
	if got := state(); got != after {
		t.Fatalf("after the redo:\n%swant\n%s", got, after)
	}

	// An undo that cannot finish leaves the server's files as they were before it.
	blob := ""
	for _, f := range r.Files {
		if f.Blob != "" {
			blob = f.Blob
		}
	}
	if err := os.Remove(filepath.Join(store.Dir(), r.ID, blob)); err != nil {
		t.Fatal(err)
	}
	if _, err := UndoPublish(store, r.ID, &fakeRunner{}); err == nil {
		t.Fatal("an undo went through without the old files")
	}
	if got := state(); got != after {
		t.Fatalf("after the failed undo:\n%swant\n%s", got, after)
	}
	if again, _ := store.Get(r.ID); again.UndoneBy != "" {
		t.Error("a failed undo counts as done")
	}
}

// tree is every file under dir with its contents, less the ones whose slash path skip matches.
func tree(t *testing.T, dir string, skip func(rel string) bool) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.Walk(dir, func(p string, fi os.FileInfo, err error) error {
		if err != nil || fi.IsDir() {
			return err
		}
		rel, _ := filepath.Rel(dir, p)
		if rel = filepath.ToSlash(rel); skip != nil && skip(rel) {
			return nil
		}
		b, err := os.ReadFile(p)
		out[rel] = string(b)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// diffTree lists the files a and b differ in.
func diffTree(a, b map[string]string) []string {
	var out []string
	for k, v := range a {
		if w, ok := b[k]; !ok {
			out = append(out, k+" is gone")
		} else if v != w {
			out = append(out, k+" changed")
		}
	}
	for k := range b {
		if _, ok := a[k]; !ok {
			out = append(out, k+" is new")
		}
	}
	return out
}

// keptOriginals matches the server's own map files in meld-backup, which stay there after an undo.
func keptOriginals(rel string) bool {
	return strings.HasPrefix(rel, "meld-backup/maps/") || strings.HasPrefix(rel, "meld-backup/vmaps/") || strings.HasPrefix(rel, "meld-backup/mmaps/")
}

// A compile to an AzerothCore server, tables and movement maps included, comes back undone and redone,
// and the compile after the undo still backs up the server's own files, not Meld's.
func TestUndoAzerothCoreCompile(t *testing.T) {
	s, client := acFixture(t)
	store := journal.New(filepath.Join(t.TempDir(), "publishes"))
	before := tree(t, s.Data, keptOriginals)
	compile := func() journal.Record {
		run, _ := acRunner(t, s)
		run.writes["mmaps_generator"] = []string{"mmaps/571.mmap", "mmaps/5712130.mmtile", "mmaps/5712230.mmtile"}
		tx, err := store.Begin("Map571 30_21", "")
		if err != nil {
			t.Fatal(err)
		}
		SetRecording(tx)
		defer SetRecording(nil)
		if err := UpdateAzerothCoreMaps(s, client, 571, []string{"30_21", "30_22"}, false, run, func(string) {}); err != nil {
			t.Fatal(err)
		}
		r, err := tx.End("")
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	r := compile()
	after := tree(t, s.Data, keptOriginals)
	if len(diffTree(before, after)) == 0 {
		t.Fatal("the compile changed nothing")
	}
	if _, err := UndoPublish(store, r.ID, &fakeRunner{}); err != nil {
		t.Fatal(err)
	}
	if d := diffTree(before, tree(t, s.Data, keptOriginals)); len(d) > 0 {
		t.Fatalf("after the undo: %v", d)
	}
	if err := RedoPublish(store, r.ID, &fakeRunner{}); err != nil {
		t.Fatal(err)
	}
	if d := diffTree(after, tree(t, s.Data, keptOriginals)); len(d) > 0 {
		t.Fatalf("after the redo: %v", d)
	}
	if _, err := UndoPublish(store, r.ID, &fakeRunner{}); err != nil {
		t.Fatal(err)
	}
	compile()
	for _, f := range []string{"maps/5712130.map", "vmaps/571.vmtree", "mmaps/571.mmap", "dbc/AreaTable.dbc"} {
		if got := readText(t, filepath.Join(s.Data, acBackupDir, filepath.FromSlash(f))); got != "old" {
			t.Errorf("the backup of %s after an undo and another compile is %q", f, got)
		}
	}
}
