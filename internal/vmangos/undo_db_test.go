package vmangos

import (
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"Meld/internal/journal"
	"Meld/internal/mpq"
)

// scratchDB makes an empty database on the MySQL or MariaDB server MELD_SCRATCH_DB names
// ("host;port;user;password", a server with nothing to lose) for one test, or skips it.
func scratchDB(t *testing.T) worldDB {
	t.Helper()
	p := strings.Split(os.Getenv("MELD_SCRATCH_DB"), ";")
	if len(p) != 4 {
		t.Skip("MELD_SCRATCH_DB is not set")
	}
	t.Setenv(testDatabaseEnv, "1")
	admin := worldDB{host: p[0], port: p[1], user: p[2], password: p[3], name: "mysql"}
	db := admin
	db.name = fmt.Sprintf("meld_undo_%d", rand.Int31())
	if _, err := runSQL(admin, "CREATE DATABASE `"+db.name+"` CHARACTER SET utf8mb4"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = runSQL(admin, "DROP DATABASE `"+db.name+"`") })
	return db
}

// dumpAll is every row of every table of db, for comparing two states.
func dumpAll(t *testing.T, db worldDB) string {
	t.Helper()
	raw, err := runSQL(db, "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY 1")
	if err != nil {
		t.Fatal(err)
	}
	tables := strings.Fields(string(raw))
	cols, err := tableColumns(db, tables)
	if err != nil {
		t.Fatal(err)
	}
	var b strings.Builder
	for _, tb := range tables {
		out, err := querySQL(db, "SELECT "+rowSQL(cols[tb], wholeRow)+" AS r FROM `"+tb+"` ORDER BY r;")
		if err != nil {
			t.Fatal(err)
		}
		fmt.Fprintf(&b, "%s\n%s", tb, out)
	}
	return b.String()
}

// recordScript runs script in db as a publish of its own and returns the record.
func recordScript(t *testing.T, store *journal.Store, core Core, root string, db worldDB, script string) journal.Record {
	t.Helper()
	tx, err := store.Begin("test", "")
	if err != nil {
		t.Fatal(err)
	}
	SetRecording(tx)
	defer SetRecording(nil)
	if err := runKept(core, root, db, script, nil); err != nil {
		t.Fatal(err)
	}
	r, err := tx.End("")
	if err != nil {
		t.Fatal(err)
	}
	return r
}

// acServerFolder is an AzerothCore server folder whose configuration names db.
func acServerFolder(t *testing.T, db worldDB) string {
	t.Helper()
	root := t.TempDir()
	for _, d := range []string{"etc", "bin", "data"} {
		if err := os.MkdirAll(filepath.Join(root, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	conf := fmt.Sprintf("DataDir = %q\nWorldDatabaseInfo = \"%s;%s;%s;%s;%s\"\n", filepath.Join(root, "data"), db.host, db.port, db.user, db.password, db.name)
	if err := os.WriteFile(filepath.Join(root, "etc", "worldserver.conf"), []byte(conf), 0o644); err != nil {
		t.Fatal(err)
	}
	return root
}

// Against a real server, on AzerothCore's own spawn tables: a publish that adds, changes and deletes
// spawns, undone, leaves every table as it was to the last bit (floats, NULLs, quotes, columns Meld does
// not know), redone it is as the publish left it, and a second publish over the first must be undone
// before it.
func TestUndoSpawnsLive(t *testing.T) {
	db := scratchDB(t)
	schema, err := os.ReadFile("testdata/azerothcore-spawns.sql")
	if err != nil {
		t.Fatal(err)
	}
	// The world's own rows under the numbers the edits touch, with values a text copy would lose.
	seed := string(schema) + `
SET NAMES utf8mb4;
ALTER TABLE creature ADD COLUMN extra VARBINARY(8) DEFAULT NULL, ADD COLUMN flag BIT(3) DEFAULT b'101';
INSERT INTO creature (guid, id, map, position_x, position_y, position_z, ScriptName, Comment, extra) VALUES
 (10000042, 5, 0, -8949.953125, 0.1, 83.531227, 'npc_o''brien', 'line1\nline2 \\ "q" – ü', X'00FF27'),
 (10000043, 5, 0, 1.23456789, 16777.217, 3, NULL, NULL, NULL), (10000044, 6, 0, 1, 2, 3, '', '', '');
INSERT INTO creature_addon (guid, path_id, auras) VALUES (10000044, 0, NULL), (10000042, 7, '12 13');
INSERT INTO gameobject (guid, id, map, position_x) VALUES (10000601, 8, 1, 0.3), (10000602, 8, 1, 0.7);
INSERT INTO creature_equip_template (CreatureID, ID, ItemID1) VALUES (3, 1, 55), (5, 1, 7);
INSERT INTO waypoint_data (id, point, position_x, orientation) VALUES (100000440, 1, 0.1, NULL), (100000440, 2, 0.2, 1.1);
INSERT INTO creature_formations (leaderGUID, memberGUID, dist, angle) VALUES (10000044, 10000044, 0, 0), (10000044, 77, 2.2, 90.1);
`
	if err := runScript(db, seed); err != nil {
		t.Fatal(err)
	}
	root := acServerFolder(t, db)
	store := journal.New(filepath.Join(t.TempDir(), "publishes"))
	before := dumpAll(t, db)

	script := ExportSQLFor(AzerothCore, cmangosEdits(), fixedTime).SQL
	first := recordScript(t, store, AzerothCore, root, db, script)
	if len(first.Rows) == 0 {
		t.Fatal("no rows were recorded")
	}
	published := dumpAll(t, db)
	if published == before {
		t.Fatal("the publish changed nothing")
	}
	if drift, err := UndoDrift(first); err != nil || len(drift) > 0 {
		t.Fatalf("drift right after the publish: %v, %v", drift, err)
	}

	// The world server filling in a spawn's zone is no change of the publish.
	if _, err := runSQL(db, "UPDATE creature SET zoneId = 12, areaId = 13 WHERE guid = 10000500"); err != nil {
		t.Fatal(err)
	}
	if drift, err := UndoDrift(first); err != nil || len(drift) > 0 {
		t.Fatalf("drift after the zones were filled in: %v, %v", drift, err)
	}
	if _, err := runSQL(db, "UPDATE creature SET zoneId = 0, areaId = 0 WHERE guid = 10000500"); err != nil {
		t.Fatal(err)
	}

	second := recordScript(t, store, AzerothCore, root, db, "UPDATE `creature` SET `position_x` = 99 WHERE `guid` = 10000500;\nDELETE FROM `creature` WHERE `guid` = 999999;")
	if len(second.Rows) != 1 || len(second.Rows[0].Added) != 1 || len(second.Rows[0].Removed) != 1 {
		t.Fatalf("the second publish recorded %+v", second.Rows)
	}
	all, err := store.List()
	if err != nil {
		t.Fatal(err)
	}
	if need := UndoFirst(all, first.ID); len(need) != 1 || need[0].ID != second.ID {
		t.Fatalf("to undo the first publish, undo first: %v", need)
	}
	if need := UndoFirst(all, second.ID); len(need) != 0 {
		t.Fatalf("to undo the second publish, undo first: %v", need)
	}
	if drift, err := UndoDrift(first); err != nil || len(drift) != 1 || !strings.Contains(drift[0], "guid 10000500") {
		t.Fatalf("drift after the second publish: %v, %v", drift, err)
	}

	if _, err := UndoPublish(store, second.ID, nil); err != nil {
		t.Fatal(err)
	}
	if got := dumpAll(t, db); got != published {
		t.Fatal("undoing the second publish did not leave the first's state")
	}
	if _, err := UndoPublish(store, first.ID, nil); err != nil {
		t.Fatal(err)
	}
	if got := dumpAll(t, db); got != before {
		t.Fatalf("undoing the first publish did not leave the world's own rows\nwant\n%s\ngot\n%s", before, got)
	}
	if err := RedoPublish(store, first.ID, nil); err != nil {
		t.Fatal(err)
	}
	if got := dumpAll(t, db); got != published {
		t.Fatal("redoing the first publish did not leave its state")
	}
	if drift, err := UndoDrift(first); err != nil || len(drift) > 0 {
		t.Fatalf("drift after the redo: %v, %v", drift, err)
	}

	// A record whose Meld died after the script ran: every row it could reach goes back.
	whole := journal.Record{}
	tx, err := store.Begin("died", "")
	if err != nil {
		t.Fatal(err)
	}
	SetRecording(tx)
	err = runKept(AzerothCore, root, db, "DELETE FROM `creature` WHERE `guid` = 10000500;", func() error {
		if err := runScript(db, "DELETE FROM `creature` WHERE `guid` = 10000500;"); err != nil {
			return err
		}
		whole, err = store.Get(tx.ID())
		return err
	})
	SetRecording(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Put(whole); err != nil {
		t.Fatal(err)
	}
	if _, err := UndoPublish(store, whole.ID, nil); err != nil {
		t.Fatal(err)
	}
	if got := dumpAll(t, db); got != published {
		t.Fatal("undoing the interrupted publish did not bring the row back")
	}
}

// What Meld put into a client and an AzerothCore server without a history of it is listed, taken out
// whole, and put back by undoing that.
func TestTakeOutRestLive(t *testing.T) {
	db := scratchDB(t)
	schema, err := os.ReadFile("testdata/azerothcore-spawns.sql")
	if err != nil {
		t.Fatal(err)
	}
	if err := runScript(db, string(schema)+`
CREATE TABLE IF NOT EXISTS instance_template (map SMALLINT UNSIGNED NOT NULL PRIMARY KEY, parent SMALLINT UNSIGNED NOT NULL, script VARCHAR(128) NOT NULL DEFAULT '', allowMount TINYINT UNSIGNED NOT NULL DEFAULT 0);
INSERT INTO instance_template VALUES (571, 0, '', 1);
INSERT INTO creature (guid, id, map, Comment) VALUES (5, 1, 571, NULL), (6, 1, 571, 'not Meld: a note');`); err != nil {
		t.Fatal(err)
	}
	s, client := acFixture(t)
	if err := os.WriteFile(filepath.Join(s.Data, "dbc", "Map.dbc"), acMapDBC(0, 1, 571), 0o644); err != nil {
		t.Fatal(err)
	}
	conf := fmt.Sprintf("DataDir = \"../data\"\nWorldDatabaseInfo = \"%s;%s;%s;%s;%s\"\n", db.host, db.port, db.user, db.password, db.name)
	if err := os.WriteFile(s.Conf, []byte(conf), 0o644); err != nil {
		t.Fatal(err)
	}
	dataDir := filepath.Join(client, "Data")
	dbBefore, filesBefore := dumpAll(t, db), tree(t, s.Data, nil)

	// A dungeon of Meld's own (map 1901) and a rebuilt Northrend, with three spawns.
	patch := []mpq.File{{Name: `DBFilesClient\Map.dbc`, Data: acMapDBC(0, 1, 571, 1901)}, {Name: `World\Maps\Map571\Map571_30_21.adt`, Data: []byte("tile")}}
	if err := os.WriteFile(PatchPath(dataDir), mpq.Write(patch), 0o644); err != nil {
		t.Fatal(err)
	}
	run, _ := acRunner(t, s)
	if err := UpdateAzerothCoreMaps(s, client, 571, []string{"30_21"}, true, run, func(string) {}); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"maps/19013232.map", "vmaps/1901.vmtree", "mmaps/1901.mmap", "mmaps/19013232.mmtile"} {
		if err := os.WriteFile(filepath.Join(s.Data, filepath.FromSlash(f)), []byte("new"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := runScript(db, "INSERT INTO instance_template VALUES (1901, 0, '', 1);\n"+ExportSQLFor(AzerothCore, cmangosEdits(), fixedTime).SQL); err != nil {
		t.Fatal(err)
	}

	st := ReadGameState(dataDir, &s)
	if len(st.Notes) > 0 || !st.Exists || len(st.Files) != 2 || st.Files[0].Map != "Map571" || st.Files[0].Tile != "30_21" || st.Files[0].Replaces || !st.Files[1].Replaces {
		t.Fatalf("the client's part: %+v", st)
	}
	if len(st.Maps) != 2 || st.Maps[0].ID != 571 || st.Maps[0].New || st.Maps[1].ID != 1901 || !st.Maps[1].New || st.Maps[1].Files != 4 || st.Maps[0].Dir != "Map571" {
		t.Fatalf("the server's maps: %+v", st.Maps)
	}
	if len(st.Tables) != 1 || st.Tables[0] != "Map.dbc" || len(st.Spawns) != 4 || st.Spawns[3].GUID != 10000600 || !st.Spawns[3].Object {
		t.Fatalf("the server's tables %v and spawns %+v", st.Tables, st.Spawns)
	}

	store := journal.New(filepath.Join(t.TempDir(), "publishes"))
	dbMeld, filesMeld, patchMeld := dumpAll(t, db), tree(t, s.Data, nil), patchContents(t, dataDir)
	if _, err := TakeOutRest(store, dataDir, &s, &fakeRunner{serverUp: true, image: acWorldImage}); err == nil {
		t.Fatal("taken out under a running world server")
	}
	r, err := TakeOutRest(store, dataDir, &s, &fakeRunner{})
	if err != nil {
		t.Fatal(err)
	}
	st = ReadGameState(dataDir, &s)
	if st.Exists || len(st.Maps) != 0 || len(st.Tables) != 0 || len(st.Spawns) != 0 || len(st.Notes) != 0 {
		t.Fatalf("left in the game: %+v", st)
	}
	notBackup := func(m map[string]string) map[string]string {
		out := map[string]string{}
		for k, v := range m {
			// The models the assembler added are the client's own, which no map of the server's names.
			if !strings.HasPrefix(k, "meld-backup/") && k != "vmaps/New.m2.vmo" && k != "vmaps/GameObjectModels.dtree" {
				out[k] = v
			}
		}
		return out
	}
	if d := diffTree(notBackup(filesBefore), notBackup(tree(t, s.Data, nil))); len(d) > 0 {
		t.Fatalf("the server's files: %v", d)
	}
	// Rows of the world's own that the edits changed or deleted before there was a history stay so; there are none here but the pools.
	if got := dumpAll(t, db); !strings.Contains(got, "instance_template") || strings.Count(got, "\n") >= strings.Count(dbMeld, "\n") {
		t.Fatalf("the database after:\n%s\nbefore Meld:\n%s", got, dbBefore)
	}
	if _, err := UndoPublish(store, r.ID, &fakeRunner{}); err != nil {
		t.Fatal(err)
	}
	if got := dumpAll(t, db); got != dbMeld {
		t.Fatal("undoing it did not bring Meld's rows back")
	}
	if d := diffTree(filesMeld, tree(t, s.Data, nil)); len(d) > 0 {
		t.Fatalf("undoing it left the server's files %v", d)
	}
	if got := patchContents(t, dataDir); !sameContents(got, patchMeld) {
		t.Fatal("undoing it did not bring the patch back")
	}
}

// Against a real server: a path point facing north (0) comes back as a facing, not as none, and a path
// saved after an edit of another point still has it.
func TestACFacingNorthLive(t *testing.T) {
	db := scratchDB(t)
	schema, err := os.ReadFile("testdata/azerothcore-spawns.sql")
	if err != nil {
		t.Fatal(err)
	}
	if err := runScript(db, string(schema)+"INSERT INTO creature_addon (guid, path_id) VALUES (5, 50);\nINSERT INTO waypoint_data (id, point, orientation, delay) VALUES (50, 1, 0, 1000), (50, 2, NULL, 0);\n"); err != nil {
		t.Fatal(err)
	}
	spawns := []WorldSpawn{{Kind: KindMonster, GUID: 5, Entry: 9, MovementType: 2}}
	if err := acReadWaypoints(db, spawns, 32, 32); err != nil {
		t.Fatal(err)
	}
	edited := spawns[0]
	edited.Waypoints = append([]Waypoint(nil), edited.Waypoints...)
	edited.Waypoints[1].WaitMs = 500
	if err := runScript(db, acSpawnSQL(0, 32, 32, []SpawnEdit{{Spawn: edited, Original: &spawns[0]}}, fixedTime, acDirect).SQL); err != nil {
		t.Fatal(err)
	}
	raw, err := runSQL(db, "SELECT `point`, ROUND(`orientation`, 3) FROM `waypoint_data` WHERE `id` = 50 ORDER BY `point`")
	if err != nil || strings.TrimSpace(strings.ReplaceAll(string(raw), "\r", "")) != "1\t6.283\n2\tNULL" {
		t.Errorf("the points face %q (%v), want a full turn for the first and none for the second", raw, err)
	}
}
