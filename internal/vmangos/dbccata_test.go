package vmangos

import (
	"strings"
	"testing"

	"Meld/internal/adt"
	"Meld/internal/clientbuild"
	"Meld/internal/mpq"
	"Meld/internal/testclient"
	"Meld/internal/wow"
)

// cataColumns is how many columns the 4.3.4 client (build 15595) has in each table Meld reads: the
// record size its loader demands, over four.
var cataColumns = map[string]int{
	"AreaTable": 26, "AreaTrigger": 13, "Light": 15, "LightParams": 10, "LightIntBand": 34, "LightFloatBand": 34,
	"SoundEntries": 35, "ZoneMusic": 8, "ZoneIntroMusicTable": 5, "SoundAmbience": 3, "SoundProviderPreferences": 24,
	"GameObjectDisplayInfo": 21, "GroundEffectTexture": 11, "GroundEffectDoodad": 3, "TerrainType": 7, "TransportAnimation": 7,
	"LoadingScreens": 4, "Map": 20, "SpellIcon": 2, "SpellVisualEffectName": 9, "ItemDisplayInfo": 25, "TaxiNodes": 11,
	"TaxiPath": 4, "TaxiPathNode": 11, "WorldMapArea": 14, "WorldMapOverlay": 15, "WorldSafeLocs": 6,
	"CreatureDisplayInfo": 17, "CreatureModelData": 31, "CreatureDisplayInfoExtra": 21, "CharHairGeosets": 6,
	"CharacterFacialHairStyles": 9, "CharSections": 10, "ChrRaces": 24, "HelmetGeosetVisData": 8, "Emotes": 8,
	"SpellDuration": 4, "SpellRadius": 4, "SpellCastTimes": 4, "SpellRange": 8, "SpellItemEnchantment": 23,
	"SkillLine": 7, "SkillLineAbility": 14, "SkillRaceClassInfo": 9, "SkillTiers": 33, "Faction": 26, "FactionTemplate": 14,
	"ItemSet": 37, "ItemRandomProperties": 8, "LiquidType": 45, "Lock": 33, "LockType": 5, "Languages": 2, "PageTextMaterial": 2,
	"SpellFocusObject": 2, "CinematicSequences": 10, "CinematicCamera": 7, "AuctionHouse": 5, "QuestSort": 2, "MailTemplate": 3,
	"AnimationData": 6,
}

// TestCataLayouts checks, without a client, that every table Meld reads of a 4.3.4 client has a layout
// as wide as that client's record, and that it keeps the names the older layouts' readers ask for.
func TestCataLayouts(t *testing.T) {
	for name, s := range dbcSchemas {
		if cataNoLayout[name] {
			if cataLayouts[name] != "" || cataColumns[name] != 0 {
				t.Errorf("%s has a 4.3.4 layout: take it out of cataNoLayout", name)
			}
			continue
		}
		want, ok := cataColumns[name]
		if !ok {
			t.Errorf("%s: no 4.3.4 width to check its layout by", name)
			continue
		}
		l := s.layoutFor(clientbuild.Cata, want)
		if l.columns != want {
			t.Errorf("%s: the 4.3.4 client has %d columns, the layout it reads with (%s) %d", name, want, l.build.Version(), l.columns)
			continue
		}
		own := s.forBuild(clientbuild.Cata).build == clientbuild.Cata
		if older := s.forBuild(clientbuild.WotLK); !own && older.build == clientbuild.WotLK && !cataSame[name] {
			t.Errorf("%s: read with the 3.3.5a layout, and not listed in cataSame", name)
		}
		if own && cataSame[name] {
			t.Errorf("%s is in cataSame and has a layout of its own", name)
		}
		if !own {
			continue
		}
		older := s.forBuild(clientbuild.WotLK)
		dropped := map[string]bool{}
		for _, f := range cataDropped[name] {
			dropped[f] = true
			if l.has(f) || !older.has(f) {
				t.Errorf("%s.%s is listed as dropped in 4.3.4, but its layout has it or the older one lacks it", name, f)
			}
		}
		for _, f := range older.fields {
			// An ID of its own in 1.12's facial hair table stands where the race did.
			i, ok := l.byName[f.name]
			switch {
			case !ok && !dropped[f.name]:
				t.Errorf("%s: the 4.3.4 layout lacks %s, which is not listed in cataDropped", name, f.name)
			case ok && l.fields[i].kind != f.kind:
				t.Errorf("%s.%s is another type in the 4.3.4 layout", name, f.name)
			case ok && l.fields[i].count < f.count:
				t.Errorf("%s.%s has %d elements in 4.3.4 and %d before", name, f.name, l.fields[i].count, f.count)
			}
		}
	}
	for name := range cataColumns {
		if dbcSchemas[name] == nil {
			t.Errorf("cataColumns names %s, which is no schema", name)
		}
	}
	for name := range cataLayouts {
		if dbcSchemas[name] == nil {
			t.Errorf("cataLayouts names %s, which is no schema", name)
		}
	}
}

// TestDBCLayoutsMatchCataClient is TestDBCLayoutsMatchWotLKClient for the 4.3.4 client: every table but
// cataNoLayout's is read with a layout of its own width whose strings are strings, and some rows every
// 4.3.4 client has read as they should.
func TestDBCLayoutsMatchCataClient(t *testing.T) {
	dataDir, err := wow.ResolveDataDir(testclient.CataDir(t))
	if err != nil {
		t.Fatal(err)
	}
	set, err := mpq.OpenDataDir(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	defer set.Close()
	checkLayouts(t, set, cataNoLayout)
	table := func(s *dbcSchema) *dbcTable {
		b, err := set.ReadFile(s.file())
		if err != nil {
			t.Fatalf("%s: %v", s.name, err)
		}
		tb, err := parseTableFor(b, s, set.Build())
		if err != nil {
			t.Fatalf("%s: %v", s.name, err)
		}
		return tb
	}
	maps := table(dbcMap)
	for id, dir := range map[uint32]string{0: "Azeroth", 1: "Kalimdor", 646: "Deephome", 654: "Gilneas2"} {
		if r, ok := maps.row(id); !ok || !strings.EqualFold(maps.str(r, maps.col("Directory")), dir) {
			t.Errorf("map %d is not in the folder %s", id, dir)
		}
	}
	liquids, err := LoadLiquidTypes(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range liquids {
		if want, ok := map[int]int{1: 3, 2: 3, 3: 0, 4: 2}[e.ID]; ok && e.Kind != want {
			t.Errorf("liquid type %d (%s) has kind %d in 1.12's numbers, want %d", e.ID, e.Name, e.Kind, want)
		}
	}
	if _, err := readGroundEffectDBCs(set); err != nil {
		t.Errorf("ground effects: %v", err)
	}
}

// A 4.3.4 client takes no file of Meld's.
func TestCataClientIsReadOnly(t *testing.T) {
	// The switch for the work on the other later clients' formats does not lift this.
	t.Setenv(LaterWritesEnv, "1")
	dir := laterClient(t, "expansion3.MPQ")
	for _, name := range []string{`World\Maps\Azeroth\Azeroth_32_48.adt`, `World\Maps\Azeroth\Azeroth.wdt`, `DBFilesClient\Map.dbc`, `World\Meld\crate.m2`} {
		refused(t, dir, "4.3.4", "", []byte(name))
	}
}

// TestCataRegions opens regions of the 4.3.4 client as the editor does, with what it draws beside them:
// the vertex colours, the shadows, the horizon, the zones and the light. On a client that was never
// downloaded whole (mpq's holes.go) it takes the maps that are there.
func TestCataRegions(t *testing.T) {
	dataDir, err := wow.ResolveDataDir(testclient.CataDir(t))
	if err != nil {
		t.Fatal(err)
	}
	set, err := mpq.OpenDataDir(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	defer set.Close()
	entries, err := LoadMapEntries(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	folders := map[string]uint32{}
	for _, e := range entries {
		folders[strings.ToLower(e.Dir)] = e.ID
		if e.Name == "" {
			t.Errorf("map %d (%s) has no name", e.ID, e.Dir)
		}
	}
	opened := 0
	for _, m := range []string{"Azeroth", "Kalimdor", "Expansion01", "Northrend", "Deephome", "LostIsles", "Gilneas2", "TolBarad", "Firelands1", "COTDragonblight", "COTWarOfTheAncients"} {
		id, ok := folders[strings.ToLower(m)]
		if !ok {
			t.Errorf("%s is not in Map.dbc", m)
			continue
		}
		if !set.Has(wdtPath(m)) {
			t.Logf("%s: no map file", m)
			continue
		}
		// The block of two tiles a side nearest the map's middle.
		x, y, best := -1, -1, 1<<30
		has := func(x, y int) bool { return set.Has(adt.TilePath(m, x, y, "")) }
		for i := range MapTiles - 1 {
			for j := range MapTiles - 1 {
				if d := (i-32)*(i-32) + (j-32)*(j-32); d < best && has(i, j) && has(i+1, j) && has(i, j+1) && has(i+1, j+1) {
					x, y, best = i, j, d
				}
			}
		}
		if x < 0 {
			t.Logf("%s: no four tiles together", m)
			continue
		}
		view, err := ReadRegion(dataDir, m, x, y, 2)
		if err != nil {
			t.Errorf("%s: %v", m, err)
			continue
		}
		layers, areas := 0, map[uint32]bool{}
		for _, c := range view.Chunks {
			layers += len(c.Layers)
			areas[c.AreaID] = true
		}
		colors, err := ReadRegionColors(dataDir, m, x, y, 2)
		if err != nil || !colors.Supported {
			t.Errorf("%s: vertex colours %+v, %v", m, colors, err)
		}
		if _, err := ReadRegionShadows(dataDir, m, x, y, 2); err != nil {
			t.Errorf("%s: shadows: %v", m, err)
		}
		horizon, err := ReadRegionHorizon(dataDir, m, x, y, 2, 5)
		if err != nil {
			t.Errorf("%s: the horizon: %v", m, err)
		}
		if _, err := LoadMapLights(dataDir, id); err != nil {
			t.Errorf("%s: the light: %v", m, err)
		}
		if len(view.Chunks) != 4*256 || layers < 4*256/2 {
			t.Errorf("%s: %d chunks with %d layers", m, len(view.Chunks), layers)
		}
		opened++
		t.Logf("%s (%d) at %d,%d: %d layers, %d models, %d liquids, %d areas, vertex colours shown %v (%d bytes), %d horizon tiles", m, id, x, y, layers, len(view.Objects), len(view.Liquids), len(areas), colors.Shown, len(colors.Colors), len(horizon))
	}
	if opened == 0 {
		t.Error("no map opened")
	}
	zones, err := LoadZones(dataDir)
	if err != nil || len(zones) < 80 {
		t.Errorf("%d zones, %v", len(zones), err)
	}
	if areas, err := LoadAreas(dataDir); err != nil || len(areas) < 2000 {
		t.Errorf("%d areas, %v", len(areas), err)
	}
	if screens, err := LoadLoadingScreens(dataDir); err != nil || len(screens) < 100 {
		t.Errorf("%d loading screens, %v", len(screens), err)
	}
}
