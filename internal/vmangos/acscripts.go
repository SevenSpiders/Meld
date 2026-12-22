package vmangos

import (
	"fmt"
	"strconv"
)

// What an AzerothCore world database says of a spawn beside its own row, for a 3.3.5a client: the world
// events' names, the scripts attached to it and where its scripts teleport to. AzerothCore scripts its
// spawns with C++ (ScriptName, of the spawn or else its template), an AI by name and SmartAI, whose
// smart_scripts rows are the spawn's own under minus its guid, or its template's under the entry when it
// has none; VMaNGOS's script tables aren't there.

// acSmartTeleport is SmartAI's action that teleports its target (SMART_ACTION_TELEPORT) to the row's
// target place, on the map of its first parameter.
const acSmartTeleport = 62

const acEventsSQL = "SELECT `eventEntry`, COALESCE(`description`, '') FROM `game_event` ORDER BY `eventEntry`"

// ACGameEvents is GameEvents for an AzerothCore database.
func ACGameEvents(s AzerothCoreServer) ([]GameEvent, error) {
	db, err := acDatabase(s)
	if err != nil {
		return nil, err
	}
	raw, err := runSQL(db, acEventsSQL)
	if err != nil {
		return nil, err
	}
	return parseGameEvents(raw), nil
}

// acSpawnTable is the spawn table and SmartAI source type of a kind ("creature" or "object").
func acSpawnTable(kind string) (table string, source int) {
	if kind == "object" {
		return "gameobject", acTypeGameObject
	}
	return "creature", acTypeCreature
}

// acSmartRows is the condition for the smart_scripts rows the spawn runs.
func acSmartRows(source, entry, guid int) string {
	return fmt.Sprintf("`source_type` = %d AND `entryorguid` = IF(EXISTS (SELECT 1 FROM `smart_scripts` WHERE `source_type` = %d AND `entryorguid` = %d), %d, %d)", source, source, -guid, -guid, entry)
}

// acSpawnScriptsSQL lists the scripts of a spawn in parseSpawnScripts' columns.
func acSpawnScriptsSQL(kind string, entry, guid int) string {
	table, source := acSpawnTable(kind)
	text := func(column, where string) string {
		return labelCol(fmt.Sprintf("COALESCE((SELECT NULLIF(`%s`, '') FROM %s), '')", column, where))
	}
	own := fmt.Sprintf("`%s` WHERE `guid` = %d", table, guid)
	template := fmt.Sprintf("`%s_template` WHERE `entry` = %d", table, entry)
	return fmt.Sprintf("SELECT 'cpp', 0, %s, 0, ''", labelCol("COALESCE((SELECT NULLIF(`ScriptName`, '') FROM "+own+"), (SELECT `ScriptName` FROM "+template+"), '')")) +
		fmt.Sprintf(" UNION ALL SELECT 'ai', 0, %s, 0, ''", text("AIName", template)) +
		fmt.Sprintf(" UNION ALL SELECT 'smart', `id`, '', 0, %s FROM `smart_scripts` WHERE %s", labelCol("`comment`"), acSmartRows(source, entry, guid))
}

// ACSpawnScripts is SpawnScripts for an AzerothCore database: its SmartAI events are of kind "smart".
func ACSpawnScripts(s AzerothCoreServer, kind string, entry, guid int) ([]SpawnScript, error) {
	db, err := acDatabase(s)
	if err != nil {
		return nil, err
	}
	raw, err := runSQL(db, acSpawnScriptsSQL(kind, entry, guid))
	if err != nil {
		return nil, err
	}
	return parseSpawnScripts(raw), nil
}

// acTeleportsSQL lists the teleports of the SmartAI events of a spawn: the comment, the map and the place.
func acTeleportsSQL(kind string, entry, guid int) string {
	_, source := acSpawnTable(kind)
	return fmt.Sprintf("SELECT %s, `action_param1`, `target_x`, `target_y`, `target_z`, `target_o` FROM `smart_scripts` WHERE `action_type` = %d AND (`target_x` <> 0 OR `target_y` <> 0) AND %s ORDER BY `id`",
		labelCol("`comment`"), acSmartTeleport, acSmartRows(source, entry, guid))
}

// ACSpawnTeleports is SpawnTeleports for an AzerothCore database: where the spawn's SmartAI events send
// their target.
func ACSpawnTeleports(s AzerothCoreServer, kind string, entry, guid int) ([]SpawnTeleport, error) {
	db, err := acDatabase(s)
	if err != nil {
		return nil, err
	}
	raw, err := runSQL(db, acTeleportsSQL(kind, entry, guid))
	if err != nil {
		return nil, err
	}
	var out []SpawnTeleport
	for _, f := range batchRows(raw, 6) {
		t := SpawnTeleport{Label: f[0], Dest: TriggerTeleport{Map: f.u32(1)}}
		ok := true
		for i, p := range []*float32{&t.Dest.X, &t.Dest.Y, &t.Dest.Z, &t.Dest.O} {
			v, err := strconv.ParseFloat(f[2+i], 32)
			ok = ok && err == nil
			*p = float32(v)
		}
		if ok {
			out = append(out, t)
		}
	}
	return out, nil
}
