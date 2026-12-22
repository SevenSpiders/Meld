package vmangos

import (
	"os"
	"reflect"
	"strings"
	"testing"
)

// The events', scripts' and teleports' queries name AzerothCore's own tables and columns.
func TestACScriptQueriesMatchTheSchema(t *testing.T) {
	queries := []string{acEventsSQL, acSpawnScriptsSQL("creature", 100, 5), acSpawnScriptsSQL("object", 100, 5), acTeleportsSQL("creature", 100, 5)}
	checkSchema(t, schemaFixture(t, "testdata/azerothcore-spawns.sql"), "AzerothCore", strings.Join(queries, "\n"), len(queries))
}

// Against a real server: a spawn's own script name and SmartAI rows stand in for its template's, and a
// spawn without its own has the template's; a SmartAI teleport is a place on its map.
func TestACSpawnScriptsLive(t *testing.T) {
	db := scratchDB(t)
	schema, err := os.ReadFile("testdata/azerothcore-spawns.sql")
	if err != nil {
		t.Fatal(err)
	}
	seed := string(schema) + `
INSERT INTO creature_template (entry, name, AIName, ScriptName) VALUES (100, 'Guard', 'SmartAI', 'npc_guard');
INSERT INTO creature (guid, id, ScriptName) VALUES (5, 100, 'npc_own'), (6, 100, NULL);
INSERT INTO smart_scripts (entryorguid, source_type, id, comment) VALUES (100, 0, 0, 'Guard - On Aggro - Say'), (100, 1, 0, 'an object');
INSERT INTO smart_scripts (entryorguid, source_type, id, action_type, action_param1, target_x, target_y, target_z, comment) VALUES (-5, 0, 3, 62, 571, 1.5, 2, 3, 'Guard - On Respawn - Teleport');
INSERT INTO game_event VALUES (1, 'Midsummer'), (2, NULL);
`
	if err := runScript(db, seed); err != nil {
		t.Fatal(err)
	}
	s, err := CheckAzerothCore(acServerFolder(t, db))
	if err != nil {
		t.Fatal(err)
	}
	for guid, want := range map[int][]SpawnScript{
		5: {{Kind: "cpp", Name: "npc_own"}, {Kind: "ai", Name: "SmartAI"}, {Kind: "smart", ID: 3, Comment: "Guard - On Respawn - Teleport"}},
		6: {{Kind: "cpp", Name: "npc_guard"}, {Kind: "ai", Name: "SmartAI"}, {Kind: "smart", ID: 0, Comment: "Guard - On Aggro - Say"}},
	} {
		if got, err := ACSpawnScripts(s, "creature", 100, guid); err != nil || !reflect.DeepEqual(got, want) {
			t.Errorf("spawn %d: %+v (%v), want %+v", guid, got, err, want)
		}
	}
	tele, err := ACSpawnTeleports(s, "creature", 100, 5)
	if err != nil || len(tele) != 1 || tele[0].Dest.Map != 571 || tele[0].Dest.X != 1.5 {
		t.Errorf("teleports %+v (%v)", tele, err)
	}
	if ev, err := ACGameEvents(s); err != nil || len(ev) != 2 || ev[0].Name != "Midsummer" {
		t.Errorf("events %+v (%v)", ev, err)
	}
}
