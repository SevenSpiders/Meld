package vmangos

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"Meld/internal/journal"
	"Meld/internal/mpq"
)

// What Meld has in the game now, for the Publish window's list, read from the game itself rather than
// from the publish history, so it also shows what was put there before the history was kept or outside a
// publish (the database editors' client files): the files of Meld's client patch, the maps and tables of
// the AzerothCore server that differ from its own copies in meld-backup, and the spawns Meld added to
// its world database (their Comment says so).

// GameFile is a file in Meld's client patch.
type GameFile struct {
	Name string `json:"name"`
	// Group is as FileChange's; Map is the map folder of a map's file, Tile a tile's "x_y".
	Group string `json:"group"`
	Map   string `json:"map"`
	Tile  string `json:"tile"`
	Size  int64  `json:"size"`
	// Replaces says the client has a file of that name itself, which the patch's stands over.
	Replaces bool `json:"replaces"`
}

// GameMap is a map whose map data on the server is not the server's own.
type GameMap struct {
	ID  int    `json:"id"`
	Dir string `json:"dir"`
	// New says the server had no such map before Meld.
	New bool `json:"new"`
	// Files is how many of its map, collision and movement files are Meld's.
	Files int `json:"files"`
}

// GameSpawn is a spawn Meld added to the world database.
type GameSpawn struct {
	GUID   int     `json:"guid"`
	Entry  int     `json:"entry"`
	Name   string  `json:"name"`
	Object bool    `json:"object"`
	Map    int     `json:"map"`
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Z      float64 `json:"z"`
}

// GameState is what Meld has in the game now.
type GameState struct {
	// Patch is the path of Meld's client patch, Exists whether it is there.
	Patch    string     `json:"patch"`
	Exists   bool       `json:"exists"`
	Size     int64      `json:"size"`
	Modified *time.Time `json:"modified,omitempty"`
	Files    []GameFile `json:"files"`
	// Data is the AzerothCore server's data folder ("" without one), Maps and Tables what of it is Meld's.
	Data   string    `json:"data"`
	Maps   []GameMap `json:"maps"`
	Tables []string  `json:"tables"`
	// Database is the world database's name ("" without one), Spawns the ones Meld added.
	Database string      `json:"database"`
	Spawns   []GameSpawn `json:"spawns"`
	// Notes say what could not be read, and why.
	Notes []string `json:"notes"`
}

// ReadGameState reads what Meld has in the client at dataDir and, when ac is set, in that server.
func ReadGameState(dataDir string, ac *AzerothCoreServer) GameState {
	st := GameState{Patch: PatchPath(dataDir), Files: []GameFile{}, Maps: []GameMap{}, Tables: []string{}, Spawns: []GameSpawn{}, Notes: []string{}}
	note := func(what string, err error) {
		if err != nil {
			st.Notes = append(st.Notes, fmt.Sprintf("%s could not be read: %v", what, err))
		}
	}
	note("The client patch", st.readPatch(dataDir))
	if ac == nil {
		return st
	}
	st.Data = ac.Data
	maps, tables, err := acServerChanges(*ac)
	note("The server's map data", err)
	for _, m := range maps {
		if m.Files > 0 {
			st.Maps = append(st.Maps, m.GameMap)
		}
	}
	st.Tables = append(st.Tables, tables...)
	db, err := acDatabase(*ac)
	if err == nil {
		st.Database = db.name
		var spawns []GameSpawn
		if spawns, err = acMeldSpawns(db); err == nil {
			st.Spawns = append(st.Spawns, spawns...)
		}
	}
	note("The world database", err)
	return st
}

// readPatch fills in the client patch's part.
func (st *GameState) readPatch(dataDir string) error {
	fi, err := os.Stat(st.Patch)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	set, err := mpq.OpenDataDir(dataDir)
	if err != nil {
		return err
	}
	defer set.Close()
	a, err := mpq.Open(st.Patch)
	if err != nil {
		return err
	}
	defer a.Close()
	if archiveOwnerOf(a) == "" {
		return fmt.Errorf("%s is not a patch Meld wrote", filepath.Base(st.Patch))
	}
	names, err := a.ListFile()
	if err != nil {
		return err
	}
	mod := fi.ModTime()
	st.Exists, st.Size, st.Modified = true, fi.Size(), &mod
	for _, n := range names {
		if n == "" || n[0] == '(' {
			continue
		}
		f := GameFile{Name: n, Group: fileGroup(n), Tile: fileTileName(n), Map: mapFolder(n)}
		f.Size, _ = a.Size(n)
		for _, other := range set.Archives() {
			if other.Path != st.Patch && other.Has(n) {
				f.Replaces = true
				break
			}
		}
		st.Files = append(st.Files, f)
	}
	sort.SliceStable(st.Files, func(i, j int) bool {
		if gi, gj := groupOrder[st.Files[i].Group], groupOrder[st.Files[j].Group]; gi != gj {
			return gi < gj
		}
		return strings.ToLower(st.Files[i].Name) < strings.ToLower(st.Files[j].Name)
	})
	return nil
}

// mapFolder is the map a client file under World\Maps belongs to, "" for another file.
func mapFolder(name string) string {
	p := strings.Split(strings.ReplaceAll(name, "/", `\`), `\`)
	if len(p) == 4 && strings.EqualFold(p[0], "World") && strings.EqualFold(p[1], "Maps") {
		return p[2]
	}
	return ""
}

// acMapState is a GameMap with its files: old are the ones the server had, which the backup holds, and
// added the ones it had not, each under the data folder ("maps/5712130.map").
type acMapState struct {
	GameMap
	old, added []string
}

// acServerChanges compares an AzerothCore server's data with its own copies in meld-backup: the maps
// Meld rebuilt, and the tables it copied over. A map's files are all in the backup once Meld rebuilds
// the map, so one of its map or collision files without a copy there is Meld's. The movement maps are
// built a tile at a time, so one without a copy may be the server's own and is left out, but on a map
// the server had not.
func acServerChanges(s AzerothCoreServer) ([]acMapState, []string, error) {
	backup := filepath.Join(s.Data, acBackupDir)
	own := filepath.Join(backup, "dbc", "Map.dbc")
	if !fileExists(own) {
		own = filepath.Join(s.Data, "dbc", "Map.dbc")
	}
	table, err := os.ReadFile(own)
	if err != nil {
		return nil, nil, err
	}
	known := map[uint32]bool{}
	for _, id := range MapRowIDs(table) {
		known[id] = true
	}
	if len(known) == 0 {
		return nil, nil, fmt.Errorf("%s lists no maps", own)
	}
	now, _ := os.ReadFile(filepath.Join(s.Data, "dbc", "Map.dbc"))
	states := map[uint32]*acMapState{}
	of := func(name string) (uint32, bool) {
		if !strings.Contains(".map .vmtree .vmtile .mmap .mmtile", filepath.Ext(name)) || filepath.Ext(name) == "" {
			return 0, false
		}
		digits := 0
		for digits < len(name) && name[digits] >= '0' && name[digits] <= '9' {
			digits++
		}
		// The tile's four digits follow the map's in a .map and a .mmtile file.
		if ext := filepath.Ext(name); ext == ".map" || ext == ".mmtile" {
			digits -= 4
		}
		if digits < 3 {
			return 0, false
		}
		id, err := strconv.ParseUint(name[:digits], 10, 32)
		return uint32(id), err == nil
	}
	state := func(id uint32) *acMapState {
		m := states[id]
		if m == nil {
			dir := ""
			for _, t := range [][]byte{table, now} {
				if len(t) >= 20 && dir == "" {
					dir = MapRowDir(t, id)
				}
			}
			m = &acMapState{GameMap: GameMap{ID: int(id), Dir: dir, New: !known[id]}}
			states[id] = m
		}
		return m
	}
	for _, sub := range []string{"maps", "vmaps", "mmaps"} {
		kept, err := matchingFiles(filepath.Join(backup, sub), everyFile)
		if err != nil {
			return nil, nil, err
		}
		have := map[string]bool{}
		rebuilt := map[uint32]bool{}
		for _, n := range kept {
			id, ok := of(n)
			if !ok {
				continue
			}
			have[n], rebuilt[id] = true, true
			same, err := sameFile(filepath.Join(s.Data, sub, n), filepath.Join(backup, sub, n))
			if err != nil {
				return nil, nil, err
			}
			if !same {
				m := state(id)
				m.Files++
				m.old = append(m.old, sub+"/"+n)
			}
		}
		files, err := matchingFiles(filepath.Join(s.Data, sub), everyFile)
		if err != nil {
			return nil, nil, err
		}
		for _, n := range files {
			id, ok := of(n)
			if !ok || have[n] || known[id] && (!rebuilt[id] || sub == "mmaps") {
				continue
			}
			m := state(id)
			m.Files++
			m.added = append(m.added, sub+"/"+n)
		}
	}
	var out []acMapState
	for _, m := range states {
		out = append(out, *m)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	var tables []string
	if b, err := os.ReadFile(filepath.Join(backup, acTablesList)); err == nil {
		tables = strings.Fields(string(b))
	}
	return out, tables, nil
}

// acMeldSpawns are the spawns whose Comment says Meld added them.
func acMeldSpawns(db worldDB) ([]GameSpawn, error) {
	raw, err := runSQL(db, "SELECT 0, s.`guid`, s.`id`, s.`map`, s.`position_x`, s.`position_y`, s.`position_z`, COALESCE(t.`name`, '') FROM `creature` s LEFT JOIN `creature_template` t ON t.`entry` = s.`id` WHERE s.`Comment` LIKE 'Meld: %' "+
		"UNION ALL SELECT 1, s.`guid`, s.`id`, s.`map`, s.`position_x`, s.`position_y`, s.`position_z`, COALESCE(t.`name`, '') FROM `gameobject` s LEFT JOIN `gameobject_template` t ON t.`entry` = s.`id` WHERE s.`Comment` LIKE 'Meld: %' ORDER BY 1, 2")
	if err != nil {
		return nil, err
	}
	var out []GameSpawn
	for _, line := range strings.Split(string(raw), "\n") {
		f := strings.Split(strings.TrimRight(line, "\r"), "\t")
		if len(f) != 8 {
			continue
		}
		num := func(i int) int { n, _ := strconv.Atoi(f[i]); return n }
		pos := func(i int) float64 { v, _ := strconv.ParseFloat(f[i], 64); return v }
		out = append(out, GameSpawn{Object: f[0] == "1", GUID: num(1), Entry: num(2), Map: num(3), X: pos(4), Y: pos(5), Z: pos(6), Name: f[7]})
	}
	return out, nil
}

// TakeOutRest takes out of the client at dataDir and, when ac is set, of that server whatever of Meld's
// is still there once every publish is undone: what was put there before the publish history was kept, or
// outside a publish. It is a record of its own (its ID is "" when there was nothing), so undoing it puts
// everything back.
func TakeOutRest(store *journal.Store, dataDir string, ac *AzerothCoreServer, run Runner) (journal.Record, error) {
	if run == nil {
		run = OSRunner{}
	}
	var maps []acMapState
	var tables []string
	if ac != nil {
		var err error
		if maps, tables, err = acServerChanges(*ac); err != nil {
			return journal.Record{}, err
		}
		if (len(maps) > 0 || len(tables) > 0) && run.Running(acWorldImage) {
			return journal.Record{}, ErrWorldRunning
		}
	}
	t, err := store.Begin("Everything else of Meld's, taken out", "")
	if err != nil {
		return journal.Record{}, err
	}
	if ac != nil {
		t.SetWorld(acWorldImage)
	}
	defer SetRecording(recording.Load())
	SetRecording(t)
	err = takeOutRest(dataDir, ac, maps, tables)
	SetRecording(nil)
	failed := ""
	if err != nil {
		failed = err.Error()
	}
	r, endErr := t.End(failed)
	if err == nil {
		err = endErr
	}
	return r, err
}

func takeOutRest(dataDir string, ac *AzerothCoreServer, maps []acMapState, tables []string) error {
	if ac != nil {
		if err := takeOutServer(*ac, maps, tables); err != nil {
			return err
		}
	}
	// The patch goes last, as in an undo.
	path := PatchPath(dataDir)
	if !fileExists(path) {
		return nil
	}
	a, err := mpq.Open(path)
	if err != nil {
		return err
	}
	owner := archiveOwnerOf(a)
	names, err := a.ListFile()
	_ = a.Close()
	if err != nil {
		return err
	}
	if owner != mpq.MarkerName {
		return fmt.Errorf("%s is not a patch Meld wrote, so it was left alone", filepath.Base(path))
	}
	var drop []string
	for _, n := range names {
		if n != "" && n[0] != '(' {
			drop = append(drop, n)
		}
	}
	if len(drop) > 0 {
		if _, err := RemovePatchFiles(dataDir, drop); err != nil {
			return err
		}
	}
	return removeEmptyPatch(dataDir)
}

// takeOutServer puts the server's own map data and tables back from meld-backup, and deletes Meld's
// spawns and the rows of the maps the server had not.
func takeOutServer(s AzerothCoreServer, maps []acMapState, tables []string) error {
	backup := filepath.Join(s.Data, acBackupDir)
	at := func(rel string) string { return filepath.Join(s.Data, filepath.FromSlash(rel)) }
	// The database first: one that does not answer stops this before any file is touched.
	db, err := acDatabase(s)
	if err != nil {
		return err
	}
	spawns, err := acMeldSpawns(db)
	if err != nil {
		return err
	}
	var script []string
	for _, m := range maps {
		for _, rel := range append(append([]string(nil), m.old...), m.added...) {
			if err := keepFiles(strings.Split(rel, "/")[0], at(rel)); err != nil {
				return err
			}
		}
		for _, rel := range m.old {
			if err := copyOver(filepath.Join(backup, filepath.FromSlash(rel)), at(rel)); err != nil {
				return err
			}
		}
		for _, rel := range m.added {
			if err := os.Remove(at(rel)); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
		}
		if m.New {
			script = append(script, fmt.Sprintf("DELETE FROM `instance_template` WHERE `map` = %d;", m.ID))
		}
	}
	if len(tables) > 0 {
		// As when the patch no longer holds any table: the server's own copies come back.
		if err := acInstallTables(s, "", nil, func(string) {}); err != nil {
			return err
		}
	}
	for _, sp := range spawns {
		kind := Creature
		if sp.Object {
			kind = GameObject
		}
		script = append(script, acDeleteSQL(acDirect, Spawn{Kind: kind, GUID: sp.GUID})...)
	}
	if len(script) == 0 {
		return nil
	}
	return runKept(AzerothCore, s.Root, db, strings.Join(script, "\n"), nil)
}

// copyOver copies the file src over dst through a temporary file.
func copyOver(src, dst string) error {
	b, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	tmp := dst + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return replaceFile(tmp, dst)
}
