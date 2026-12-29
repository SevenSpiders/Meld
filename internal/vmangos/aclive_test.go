package vmangos

import (
	"crypto/sha1"
	"fmt"
	"math"
	"math/rand"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"Meld/internal/journal"
)

// liveACWorld is the whole AzerothCore world database MELD_AC_WORLD names ("host;port;user;password;database"),
// filled from AzerothCore's own data/sql: a copy with nothing to lose, though each test puts back what it did.
func liveACWorld(t *testing.T) worldDB {
	t.Helper()
	p := strings.Split(os.Getenv("MELD_AC_WORLD"), ";")
	if len(p) != 5 {
		t.Skip("MELD_AC_WORLD is not set")
	}
	t.Setenv(testDatabaseEnv, "1")
	return worldDB{host: p[0], port: p[1], user: p[2], password: p[3], name: p[4]}
}

// acWalks is each creature's path as the server walks it, but the creatures in less, and acTables the sum of
// every table a spawn save writes.
func acWalks(t *testing.T, db worldDB, less map[int]bool) map[string]string {
	t.Helper()
	raw, err := runSQL(db, "SET SESSION group_concat_max_len = 1000000; SELECT a.`guid`, MD5(GROUP_CONCAT(CONCAT_WS(',', w.`point`, w.`position_x`, w.`position_y`, w.`position_z`, COALESCE(w.`orientation`, 'NULL'), w.`delay`, w.`action`) ORDER BY w.`point`)) "+
		"FROM `creature_addon` a JOIN `waypoint_data` w ON w.`id` = a.`path_id` GROUP BY a.`guid`")
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]string{}
	for _, f := range batchLines(raw) {
		if g, _ := strconv.Atoi(f[0]); !less[g] {
			out[f[0]] = f[1]
		}
	}
	return out
}

func acTables(t *testing.T, db worldDB) string {
	t.Helper()
	var b strings.Builder
	for _, tb := range []string{"creature", "creature_addon", "gameobject", "gameobject_addon", "waypoint_data", "creature_formations", "creature_equip_template", "pool_creature", "pool_gameobject", "pool_template", "pool_pool", "linked_respawn", "smart_scripts", "spawn_group", "game_event_creature", "game_event_gameobject", "creature_sparring", "creature_movement_override", "spawn_entry", "game_event_npc_vendor", "vehicle_accessory"} {
		raw, err := runSQL(db, "SELECT * FROM `"+tb+"`")
		if err != nil {
			t.Fatal(err)
		}
		lines := strings.Split(string(raw), "\n")
		sum := 0
		for _, l := range lines {
			h := sha1.Sum([]byte(l))
			sum += int(h[0]) | int(h[1])<<8 | int(h[2])<<16 | int(h[3])<<24
		}
		fmt.Fprintf(&b, "%s %d %d\n", tb, len(lines), sum)
	}
	return b.String()
}

// plainSpawn is a spawn as two reads of it are compared: its numbers apart, for spawnsAlike to allow a float's
// rounding, and without what the database works out for it (its look, the pool members elsewhere).
func plainSpawn(s WorldSpawn) string {
	pose := func(o float32) float64 { return math.Mod(float64(o)+8*math.Pi, 2*math.Pi) }
	var path []string
	for _, p := range s.Waypoints {
		path = append(path, fmt.Sprintf("%f %f %f %f %d %d %d", p.X, p.Y, p.Z, p.Orientation, p.WaitMs, p.Action, p.MoveType))
	}
	kind := s.Kind
	if kind != KindObject {
		kind = "creature"
	}
	return fmt.Sprintf("%s %d entry %d at %f %f %f facing %f tilt %v respawn %d equip %d %v pose %d %d %d moves %d %f path %v pool %d %d %f in %d formation %d %f %f %d events %v",
		kind, s.GUID, s.Entry, s.X, s.Y, s.Z, pose(s.Orientation), s.Tilt, s.RespawnSecs, s.Equipment, s.EquipItems, s.StandState, s.EmoteState, s.SheathState, s.MovementType, s.WanderDistance, path,
		s.Pool, s.PoolLimit, s.PoolChance, s.MotherPool, s.Leader, s.FollowDist, pose(s.FollowAngle), s.GroupFlags, s.Events)
}

// spawnsAlike says whether two plainSpawns are the same but for a float's rounding.
func spawnsAlike(a, b string) bool {
	split := func(s string) []string {
		return strings.FieldsFunc(s, func(r rune) bool { return strings.ContainsRune(" []", r) })
	}
	x, y := split(a), split(b)
	if len(x) != len(y) {
		return false
	}
	for i := range x {
		if x[i] == y[i] {
			continue
		}
		p, err := strconv.ParseFloat(x[i], 64)
		q, err2 := strconv.ParseFloat(y[i], 64)
		// A full turn is no turn.
		if d := math.Abs(p - q); err != nil || err2 != nil || !strings.Contains(x[i], ".") || d > 0.01 && math.Abs(d-2*math.Pi) > 0.01 {
			return false
		}
	}
	return true
}

// Against AzerothCore's own world: blocks all over it read, their spawns moved, turned, posed, armed, given
// other paths, copied and deleted at random, saved and read again hold what was edited; no other creature
// walks otherwise; and undoing the save brings every table back to the bit.
func TestACSpawnsRoundTripLive(t *testing.T) {
	db := liveACWorld(t)
	root := acServerFolder(t, db)
	numbers, err := acNumberingOf(db)
	if err != nil {
		t.Fatal(err)
	}
	store := journal.New(filepath.Join(t.TempDir(), "publishes"))
	seed, _ := strconv.ParseInt(os.Getenv("MELD_AC_SEED"), 10, 64)
	rounds, _ := strconv.Atoi(os.Getenv("MELD_AC_ROUNDS"))
	rng := rand.New(rand.NewSource(seed))
	for round := 0; round < max(rounds, 4); round++ {
		// A block round some spawn: sometimes an object that rolls among entries, or a creature whose path number another one walks.
		pick := "SELECT `map`, `position_x`, `position_y` FROM `creature`"
		switch rng.Intn(3) {
		case 0:
			pick = "SELECT g.`map`, g.`position_x`, g.`position_y` FROM `gameobject` g JOIN `spawn_entry` e ON e.`spawnType` = 1 AND e.`spawnId` = g.`guid`"
		case 1:
			pick = "SELECT c.`map`, c.`position_x`, c.`position_y` FROM `creature_addon` a JOIN `creature` c ON c.`guid` = a.`path_id` DIV 10 WHERE a.`path_id` <> 0 AND a.`path_id` MOD 10 = 0 AND a.`path_id` <> a.`guid` * 10"
		}
		raw, err := runSQL(db, fmt.Sprintf("%s ORDER BY RAND(%d) LIMIT 1", pick, rng.Int31()))
		if err != nil {
			t.Fatal(err)
		}
		f := batchLines(raw)[0]
		mapID, _ := strconv.Atoi(f[0])
		sx, _ := strconv.ParseFloat(f[1], 64)
		sy, _ := strconv.ParseFloat(f[2], 64)
		const side = 1600.0 / 3
		x, y := int(32-sy/side), int(32-sx/side)
		where := fmt.Sprintf("map %d tile %d_%d", mapID, x, y)
		read := func() map[string]WorldSpawn {
			list, err := readACSpawns(db, nil, mapID, x, y, 1)
			if err != nil {
				t.Fatalf("%s: %v", where, err)
			}
			out := map[string]WorldSpawn{}
			for _, s := range list {
				k := "c"
				if s.Kind == KindObject {
					k = "o"
				}
				out[k+strconv.Itoa(s.GUID)] = s
			}
			return out
		}
		was := read()
		want := map[string]WorldSpawn{}
		var edits []SpawnEdit
		touched := map[int]bool{}
		var did []string
		next := 12000000 + round*1000
		for k, s := range was {
			want[k] = s
			if rng.Intn(4) != 0 {
				continue
			}
			o := s
			creature := s.Kind != KindObject
			what := rng.Intn(9)
			switch {
			case what == 0:
				edits = append(edits, SpawnEdit{Spawn: s, Original: &o, Deleted: true})
				delete(want, k)
				if creature {
					touched[s.GUID] = true
				}
				did = append(did, "delete "+k)
				continue
			case what == 1:
				s.X, s.Z, s.Orientation = s.X+1, s.Z-1, 2
			case what == 2:
				s.RespawnSecs, s.RespawnMaxSecs = 77, 77
			case what == 3 && creature:
				s.StandState, s.EmoteState, s.SheathState = 1, 10, 2
			case what == 4 && creature:
				s.MovementType, s.WanderDistance = 1, 7
			case what == 5 && creature:
				s.MovementType = 2
				s.Waypoints = append(append([]Waypoint(nil), s.Waypoints...), Waypoint{X: s.X + 3, Y: s.Y, Z: s.Z, WaitMs: 1500})
				s.PathFromTemplate = false
			case what == 6 && creature && len(s.Waypoints) > 0 && !s.PathFromTemplate:
				s.MovementType, s.Waypoints = 0, nil
			case what == 7 && creature:
				s.EquipItems = [3]int{25, 143, 0}
				s.Equipment = ACEquipmentFor(s.EquipItems)
			case what == 3:
				s.Entry = 1731 // a copper vein
			case what == 8:
				next++
				s.GUID = next
				s.X += 2
				if s.SheathState == 1 && s.StandState == 0 && s.EmoteState == 0 {
					// A new spawn in the usual pose has its template's.
					s.StandState = 7
				}
				if s.RespawnSecs == 0 {
					s.RespawnSecs = RespawnSeconds // the editor's default for a new spawn without a time
				}
				s.Pool, s.PoolLimit, s.PoolChance, s.MotherPool, s.Leader, s.FollowDist, s.FollowAngle, s.GroupFlags, s.Events = 0, 0, 0, 0, 0, 0, 0, 0, nil
				edits = append(edits, SpawnEdit{Spawn: s, Created: true})
				want[k[:1]+strconv.Itoa(next)] = s
				if creature {
					touched[next] = true
				}
				did = append(did, "copy "+k)
				continue
			default:
				continue
			}
			want[k] = s
			if creature {
				touched[s.GUID] = true
			}
			did = append(did, fmt.Sprintf("edit %d %s", what, k))
			edits = append(edits, SpawnEdit{Spawn: s, Original: &o})
		}
		// A formation of up to three creatures in none, and a pool of up to three spawns of one kind in none,
		// each perhaps in a master pool.
		edited := map[string]bool{}
		for _, e := range edits {
			k := "c"
			if e.Spawn.Kind == KindObject {
				k = "o"
			}
			edited[k+strconv.Itoa(e.Spawn.GUID)] = true
		}
		change := func(k string, f func(*WorldSpawn)) {
			s, o := want[k], was[k]
			f(&s)
			want[k], edited[k] = s, true
			touched[s.GUID] = touched[s.GUID] || s.Kind != KindObject
			edits = append(edits, SpawnEdit{Spawn: s, Original: &o})
		}
		free := func(kind string, ok func(WorldSpawn) bool) []string {
			var out []string
			for k, s := range was {
				if len(out) < 3 && k[:1] == kind && !edited[k] && ok(s) {
					out = append(out, k)
				}
			}
			return out
		}
		if g := free("c", func(s WorldSpawn) bool { return s.Leader == 0 }); len(g) > 1 {
			leader := want[g[0]].GUID
			for i, k := range g {
				change(k, func(s *WorldSpawn) {
					s.Leader, s.GroupFlags = leader, FormationMove|FormationAggro
					if i > 0 {
						s.FollowDist, s.FollowAngle = float32(3+i), 1.5
					}
				})
			}
			did = append(did, fmt.Sprint("formation ", g))
		}
		kind := []string{"c", "o"}[rng.Intn(2)]
		if g := free(kind, func(s WorldSpawn) bool { return s.Pool == 0 }); len(g) > 1 {
			mother := rng.Intn(2) * 100000900
			for i, k := range g {
				change(k, func(s *WorldSpawn) {
					s.Pool, s.PoolLimit, s.PoolName, s.PoolChance = 100000800, 1, "Probe's pool", float32(i*10)
					if mother != 0 {
						s.MotherPool, s.MotherLimit = mother, 2
					}
				})
			}
			did = append(did, fmt.Sprint("pool ", g))
		}
		if len(edits) == 0 {
			continue
		}
		for k, s := range want {
			// A deleted leader takes its formation with it.
			if _, stays := want["c"+strconv.Itoa(s.Leader)]; s.Leader != 0 && !stays && was["c"+strconv.Itoa(s.Leader)].GUID != 0 {
				s.Leader, s.FollowDist, s.FollowAngle, s.GroupFlags = 0, 0, 0, 0
				want[k] = s
			}
		}
		tables, walks := acTables(t, db), acWalks(t, db, touched)
		r := recordScript(t, store, AzerothCore, root, db, acSpawnSQL(mapID, x, y, edits, fixedTime, numbers).SQL)
		now := read()
		off := 0
		for k, s := range want {
			got, ok := now[k]
			if !ok {
				if s.X < 1 || s.Z < 1 || s.X > side-3 || s.Z > side-3 {
					continue // moved over the block's edge
				}
				t.Errorf("%s: %s is gone", where, k)
				off++
			} else if len(s.Waypoints) == 0 && s.MovementType != 2 && len(got.Waypoints) > 0 {
				continue // a new addon has its template's path, which one that doesn't walk leaves alone
			} else if a, b := plainSpawn(s), plainSpawn(got); !spawnsAlike(a, b) {
				t.Errorf("%s: %s\nwant %s\n got %s", where, k, a, b)
				off++
			}
			if off > 3 {
				break
			}
		}
		for k := range now {
			if _, ok := want[k]; !ok {
				t.Errorf("%s: %s came back", where, k)
			}
		}
		// No spawn is missing that a table still names, and none rolls among entries without its own.
		raw, err = runSQL(db, "SELECT 'creature', `spawnId` FROM `spawn_entry` WHERE `spawnType` = 0 AND `spawnId` NOT IN (SELECT `guid` FROM `creature`) "+
			"UNION SELECT 'object', `spawnId` FROM `spawn_entry` WHERE `spawnType` = 1 AND `spawnId` NOT IN (SELECT `guid` FROM `gameobject`) "+
			"UNION SELECT 'entry', g.`guid` FROM `gameobject` g WHERE EXISTS (SELECT 1 FROM `spawn_entry` e WHERE e.`spawnType` = 1 AND e.`spawnId` = g.`guid`) AND NOT EXISTS (SELECT 1 FROM `spawn_entry` e WHERE e.`spawnType` = 1 AND e.`spawnId` = g.`guid` AND e.`entry` = g.`id`) "+
			"UNION SELECT 'vendor', `guid` FROM `game_event_npc_vendor` WHERE `guid` NOT IN (SELECT `guid` FROM `creature`)")
		if err != nil {
			t.Fatal(err)
		}
		if s := strings.TrimSpace(string(raw)); s != "" {
			t.Errorf("%s: left behind: %s", where, s)
		}
		if after := acWalks(t, db, touched); !reflect.DeepEqual(walks, after) {
			for g, p := range walks {
				if after[g] != p {
					t.Errorf("%s: creature %s, not edited, walks otherwise", where, g)
				}
			}
		}
		if _, err := UndoPublish(store, r.ID, &fakeRunner{}); err != nil {
			t.Fatalf("%s: undo: %v", where, err)
		}
		if after := acTables(t, db); after != tables {
			t.Errorf("%s: undoing left the tables otherwise:\n%s\nbefore:\n%s", where, after, tables)
		}
		t.Logf("%s: %d spawns, %d edits", where, len(was), len(edits))
		if t.Failed() {
			t.Fatalf("edits: %s", strings.Join(did, ", "))
		}
	}
}
