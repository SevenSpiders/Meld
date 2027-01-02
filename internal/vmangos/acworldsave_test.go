package vmangos

import (
	"strings"
	"testing"
)

// Edits of the AzerothCore database's own spawns are saved under its own guids and pools: a stock
// creature moved and given a path and a pool, a creature placed from a template (its template's
// equipment by number, as the Place tool gives it), a rabbit placed without equipment and a stock
// object deleted.
func TestACSpawnSQLDirect(t *testing.T) {
	sword := ACEquipmentFor([3]int{1899, 0, 0})
	stock := WorldSpawn{Kind: KindMonster, GUID: 120000, Entry: 26000, Name: "Wolf", X: 10, Z: 10, Y: 190, Scale: 1, RespawnSecs: 300, RespawnMaxSecs: 300, SheathState: 1}
	moved := stock
	moved.X, moved.MovementType = 20, 2
	moved.Waypoints = []Waypoint{{X: 20, Z: 10, Y: 190}, {X: 30, Z: 10, Y: 190, WaitMs: 1000}}
	moved.Pool, moved.PoolLimit, moved.PoolName = 100000003, 1, "Wolves"
	guard := WorldSpawn{Kind: KindMonster, GUID: 10000002, Entry: 100, Name: "Guard", Scale: 1, RespawnSecs: 300, RespawnMaxSecs: 300, Equipment: sword, SheathState: 1, Display: 25195}
	// A Northrend creature's items are past the VMaNGOS database's, and its display is its template's.
	scalebane := WorldSpawn{Kind: KindMonster, GUID: 10000004, Entry: 31402, Name: "Azure Scalebane", Scale: 1, RespawnSecs: 300, RespawnMaxSecs: 300,
		Equipment: ACEquipmentFor([3]int{36990, 37119, 0}), SheathState: 1, Display: 25195}
	rabbit := WorldSpawn{Kind: KindMonster, GUID: 10000003, Entry: 721, Name: "Rabbit", Scale: 1, RespawnSecs: 120, RespawnMaxSecs: 120, SheathState: 1}
	ore := WorldSpawn{Kind: KindObject, GUID: 20000, Entry: 181555, Name: "Saronite Deposit", Scale: 1}
	res := acSpawnSQL(571, 30, 21, []SpawnEdit{
		{Spawn: moved, Original: &stock},
		{Spawn: guard, Created: true},
		{Spawn: rabbit, Created: true},
		{Spawn: scalebane, Created: true},
		{Spawn: ore, Original: &ore, Deleted: true},
	}, fixedTime, acDirect)
	if res.Added != 3 || res.Changed != 1 || res.Deleted != 1 {
		t.Fatalf("counts = %d/%d/%d\n%s", res.Added, res.Changed, res.Deleted, res.SQL)
	}
	for _, want := range []string{
		"-- Meld spawn edits of an AzerothCore world database (`acore_world`), made in the editor from its own spawns.",
		"WHERE `guid` = 120000;",
		"DELETE FROM `waypoint_data` WHERE `id` = 1200000;",
		"UPDATE `creature_addon` SET `path_id` = 1200000 WHERE `guid` = 120000;",
		"INSERT INTO `pool_creature` (`guid`, `pool_entry`, `chance`, `description`) VALUES (120000, 100000003, 0,",
		"SELECT 100000003, 1, 'Wolves' FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `pool_template` WHERE `entry` = 100000003);",
		"DELETE FROM `creature` WHERE `guid` = 10000002 AND `id` IN (100);",
		"WHERE `CreatureID` = 100 AND `ItemID1` = 1899 AND `ItemID2` = 0 AND `ItemID3` = 0 ORDER BY `ID` LIMIT 1), 1);",
		"VALUES (10000002, 100, 571, 1, 1, @meld_equip,",
		"VALUES (10000003, 721, 571, 1, 1, 0,",
		"SELECT 31402, n.i, 36990, 37119, 0 FROM",
		"DELETE FROM `gameobject` WHERE `guid` = 20000;",
	} {
		if !strings.Contains(res.SQL, want) {
			t.Errorf("SQL lacks %q\n%s", want, res.SQL)
		}
	}
	for _, not := range []string{"10120000", "20000000", "200000003", "10010000002"} {
		if strings.Contains(res.SQL, not) {
			t.Errorf("SQL has %s: an editor number moved by the export's base\n%s", not, res.SQL)
		}
	}
	if len(res.Skipped) != 0 {
		t.Errorf("skipped: %v", res.Skipped)
	}
	checkSchema(t, schemaFixture(t, "testdata/azerothcore-spawns.sql"), "AzerothCore", res.SQL, 20)
}

// A path is written whole when one of its points is edited, so the points keep how the creature moves to
// them and what it does there, which the editor doesn't show; an added point has the columns' defaults.
func TestACPathKeepsTheMoves(t *testing.T) {
	stock := WorldSpawn{Kind: KindMonster, GUID: 120000, Entry: 26000, Name: "Wolf", X: 10, Z: 10, Y: 190, Scale: 1, MovementType: 2,
		Waypoints: []Waypoint{
			{X: 20, Z: 10, Y: 190, WaypointMove: WaypointMove{MoveType: 1}},
			{X: 30, Z: 10, Y: 190, WaitMs: 1000, WaypointMove: WaypointMove{Velocity: 2.5, Smooth: 1, MoveType: 1, Action: 40, ActionChance: 60}},
		}}
	edited := stock
	edited.Waypoints = []Waypoint{stock.Waypoints[0], stock.Waypoints[1], {X: 40, Z: 10, Y: 190}}
	edited.Waypoints[0].Y = 191
	sql := acSpawnSQL(571, 30, 21, []SpawnEdit{{Spawn: edited, Original: &stock}}, fixedTime, acDirect).SQL
	for _, want := range []string{", 191, NULL, 0, 0, 0, 1, 0, 100)", ", 190, NULL, 1000, 2.5, 1, 1, 40, 60)", ", 190, NULL, 0, 0, 0, 0, 0, 100);"} {
		if !strings.Contains(sql, want) {
			t.Errorf("SQL lacks %q\n%s", want, sql)
		}
	}
}

// A placed creature given a path gets an addon row of its own, which the server reads instead of the
// template's, pose and all: it holds the pose the editor shows. A creature that had no row at all keeps
// the drawn weapons the server gives one without a row.
func TestACPathKeepsThePose(t *testing.T) {
	placed := WorldSpawn{Kind: KindMonster, GUID: 10000002, Entry: 100, Name: "Guard", Scale: 1, SheathState: 1, MovementType: 2, Waypoints: []Waypoint{{X: 1}, {X: 9}}}
	stock := WorldSpawn{Kind: KindMonster, GUID: 120000, Entry: 26000, Name: "Wolf", Scale: 1, SheathState: 1}
	walks := stock
	walks.MovementType, walks.Waypoints = 2, placed.Waypoints
	sql := acSpawnSQL(571, 30, 21, []SpawnEdit{{Spawn: placed, Created: true}, {Spawn: walks, Original: &stock}}, fixedTime, acDirect).SQL
	for _, want := range []string{
		"UPDATE `creature_addon` SET `path_id` = 100000020, `bytes1` = (`bytes1` & 4294967040) | 0, `bytes2` = (`bytes2` & 4294967040) | 1, `emote` = 0 WHERE `guid` = 10000002;",
		"INSERT IGNORE INTO `creature_addon` (`guid`, `bytes2`) VALUES (120000, 1);",
		"UPDATE `creature_addon` SET `path_id` = 1200000 WHERE `guid` = 120000;",
	} {
		if !strings.Contains(sql, want) {
			t.Errorf("SQL lacks %q\n%s", want, sql)
		}
	}
}

// A removed spawn takes its rows of the entries a spawn point rolls among with it, and an object turned into
// another those it had, on a server that has the table (spawn_entry, December 2026), as the save asks it.
func TestACSpawnEntries(t *testing.T) {
	gone := WorldSpawn{Kind: KindMonster, GUID: 5, Entry: 9}
	was := WorldSpawn{Kind: KindObject, GUID: 6, Entry: 10}
	other := was
	other.Entry = 11
	edits := []SpawnEdit{{Spawn: gone, Original: &gone, Deleted: true}, {Spawn: other, Original: &was}}
	old := runSQL
	defer func() { runSQL = old }()
	for _, has := range []string{"0", "1"} {
		runSQL = func(worldDB, string) ([]byte, error) { return []byte(has + "\n"), nil }
		n, err := acNumberingOf(acTestDB())
		if err != nil {
			t.Fatal(err)
		}
		sql := acSpawnSQL(571, 30, 21, edits, fixedTime, n).SQL
		for _, row := range []string{"`spawnType` = 0 AND `spawnId` = 5", "`spawnType` = 1 AND `spawnId` = 6"} {
			if got := strings.Contains(sql, "DELETE FROM `spawn_entry` WHERE "+row+";"); got != (has == "1") {
				t.Errorf("with %s tables: removes %s: %v", has, row, got)
			}
		}
		if !strings.Contains(sql, "DELETE FROM `game_event_npc_vendor` WHERE `guid` = 5;") || !strings.Contains(sql, "DELETE FROM `vehicle_accessory` WHERE `guid` = 5;") {
			t.Error("a removed creature leaves its event wares or passengers")
		}
	}
}
