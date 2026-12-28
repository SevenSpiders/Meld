package vmangos

// The columns of the 4.3.4 client's tables (dbclayout.go), where they are not the 3.3.5a client's or
// the 1.12's. They are its own record of each table (build 15595's, whose loaders refuse a table of
// another record size), under the names the older layouts use, since the readers ask for them by name.
//
// That client's tables hold one language, its locale folder's: a localized string is one column there.
// So the tables that differ between 1.12 and 3.3.5a only by their localized strings (both) need no line
// here, and neither do those that have the same columns as an older client's. cataSame names the ones
// of a schema with its own 3.3.5a layout, which would otherwise go unchecked.

// cataLayouts are the layouts of the tables with columns of their own, by the table's name.
var cataLayouts = map[string]string{
	// AreaTable adds the mounts' flags, the sounds under water and a world PvP area.
	"AreaTable": `ID MapID ParentID AreaBit Flags SoundPref SoundPrefSwim Ambience Music IntroMusic
		Level:i Name:loc Faction Liquid LiquidOcean LiquidMagma LiquidSlime MinElevation:f AmbientMul:f Light
		MountFlags IntroMusicSwim MusicSwim AmbienceSwim WorldPvP _`,
	"AreaTrigger":  `ID MapID Pos:f[3] PhaseFlags Phase PhaseGroup Radius:f BoxLength:f BoxWidth:f BoxHeight:f BoxYaw:f`,
	"LightParams":  `ID HighlightSky Skybox Cloud Glow:f WaterAlpha:f[2] OceanAlpha:f[2] Flags`,
	"SoundEntries": `ID Type Name:s File:s[10] Freq[10] Dir:s Volume:f Flags MinDist:f Cutoff:f EAX Advanced VolumeVary:f[2] PitchVary:f[2] _`,
	"GameObjectDisplayInfo": `ID Model:s Sound[10] BoxMin:f[3] BoxMax:f[3] EffectPackage
		LootEffectScale:f NameScale:f`,
	// As wide as 1.12's, whose second column is an ID of its own.
	"GroundEffectDoodad": `ID Path:s Flags`,
	// TerrainType has an ID column before the one the ground effects name.
	"TerrainType": `ID TerrainID Name:s SprayRun SprayWalk Sound Flags`,
	// Map: the last column is the map whose tiles a phase of it stands on.
	"Map": `ID Directory:s InstanceType Flags PvP _ Name:loc AreaID Description0:loc Description1:loc LoadingScreen
		MinimapIconScale:f CorpseMap Corpse:f[2] TimeOfDay Expansion RaidOffset MaxPlayers ParentMap`,
	"SpellVisualEffectName": `ID Name:s Path:s AreaSize:f Scale:f MinScale:f MaxScale:f Kind Alpha:f`,
	"TaxiNodes":             `ID MapID Pos:f[3] Name:loc HordeMount AllianceMount _[3]`,
	"WorldMapArea": `ID MapID AreaID Name:s Left:f Right:f Top:f Bottom:f DisplayMap DefaultFloor ParentMap
		Flags LevelMin LevelMax`,
	"WorldMapOverlay": `ID MapArea Area[4] Name:s Width Height OffsetX OffsetY HitTop HitLeft HitBottom HitRight`,
	"CreatureDisplayInfo": `ID Model Sound Extra Scale:f Alpha Skin:s[3] Portrait:s SizeClass Blood NPCSound
		ParticleColor GeosetData EffectPackage AnimReplacement`,
	"CreatureModelData": `ID Flags Path:s SizeClass Scale:f Blood Footprint FootprintLength:f
		FootprintWidth:f FootprintScale:f Foley FootstepShake DeathShake Sound CollisionWidth:f CollisionHeight:f
		MountHeight:f BoxMin:f[3] BoxMax:f[3] WorldEffectScale:f AttachedEffectScale:f MissileRadius:f MissilePush:f MissileRaise:f
		_[2] PetScale:f`,
	// CharacterFacialHairStyles got an ID column, and is as wide as 1.12's.
	"CharacterFacialHairStyles": `ID Race Sex Variation Geoset[3] _[2]`,
	// As wide as 1.12's, in 3.3.5a's order.
	"CharSections": `ID Race Sex Section Texture:s[3] Flags Variation Color`,
	"ChrRaces": `ID Flags Faction Exploration MaleDisplay FemaleDisplay Prefix:s Language CreatureType ResSickness Splash
		ClientFile:s Cinematic Alliance Name:loc NameFemale:loc NameMale:loc
		FacialHairCustomization:s[2] HairCustomization:s Expansion AlteredForm MaleSound FemaleSound`,
	"Emotes":     `ID Command:s Anim Flags SpecProc SpecProcParam Sound VisualKit`,
	"SpellRange": `ID Min:f MinFriend:f Max:f MaxFriend:f Flags Name:loc ShortName:loc`,
	"SpellItemEnchantment": `ID Charges Effect[3] Min:i[3] Max:i[3] Arg[3] Name:loc ItemVisual Flags SrcItem Condition Skill
		SkillRank MinLevel ScalingLevel`,
	"SkillLine":          `ID Category:i Name:loc Description:loc SpellIcon Verb:loc CanLink`,
	"SkillRaceClassInfo": `ID Skill RaceMask ClassMask Flags Availability MinLevel SkillTier SkillCost`,
	"Faction": `ID ReputationIndex RaceMask[4] ClassMask[4] Base:i[4] RepFlags[4] Parent ParentMod:f[2] ParentCap[2] Name:loc
		Description:loc SortOrder`,
	"MailTemplate":  `ID Subject:loc Body:loc`,
	"AnimationData": `ID Name:s Flags Fallback Behavior BehaviorTier`,
}

// cataDropped are the 3.3.5a (or, with no 3.3.5a layout, 1.12) fields a table's 4.3.4 layout has no
// column for.
var cataDropped = map[string][]string{
	"WorldMapOverlay": {"MapPointX", "MapPointY"},
	"SkillLine":       {"SkillCosts"},
	"AnimationData":   {"WeaponFlags", "BodyFlags"},
}

// cataSame are the tables with a 3.3.5a layout of their own whose columns the 4.3.4 client kept.
var cataSame = map[string]bool{
	"Light": true, "GroundEffectTexture": true, "LoadingScreens": true, "ItemDisplayInfo": true, "TaxiPathNode": true,
	"CreatureDisplayInfoExtra": true, "HelmetGeosetVisData": true, "SkillLineAbility": true, "LiquidType": true,
}

// cataNoLayout are the tables Meld has no 4.3.4 layout for: the spell editor's, which split a spell over
// some twenty tables there and which Meld reads of no client past 1.12.
var cataNoLayout = map[string]bool{"Spell": true, "SpellVisual": true, "SpellVisualKit": true}
