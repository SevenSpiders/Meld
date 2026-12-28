package vmangos

import (
	"encoding/binary"
	"fmt"
	"slices"

	"Meld/internal/mpq"
)

// AvatarModel is the character Camera › Character View walks the map as: its model dressed in its
// look and its class's starting clothes, its size, and the animations the model has.
type AvatarModel struct {
	Model string  `json:"model"`
	Look  string  `json:"look"`
	Scale float32 `json:"scale"`
	// Height is how high the client's collision box of the model stands, in yards.
	Height float32 `json:"height"`
	// Anims are the AnimationData IDs the model has, so the page asks for no loop it would get Stand for.
	Anims []int `json:"anims"`
	// Classes are the classes the client has starting clothes of for the race and gender.
	Classes []int `json:"classes"`
}

// playerHeight is the client's collision height of a player whose model data gives none, in yards.
const playerHeight = 2.03

// startOutfitFile is the client's table of what a new character of each race, class and gender wears.
const startOutfitFile = `DBFilesClient\CharStartOutfit.dbc`

// slotOfInvType is the equipment slot an item of an inventory type is worn in on the body, -1 for one
// held in the hands or not shown: a runner with drawn weapons would hold them in open hands.
func slotOfInvType(t int) int {
	switch t {
	case 1:
		return slotHead
	case 3:
		return slotShoulder
	case 4:
		return slotShirt
	case 5, 20:
		return slotChest
	case 6:
		return slotWaist
	case 7:
		return slotLegs
	case 8:
		return slotFeet
	case 9:
		return slotWrists
	case 10:
		return slotHands
	case 16:
		return slotBack
	case 19:
		return slotTabard
	}
	return -1
}

// startOutfits reads CharStartOutfit.dbc for race and gender: what each class wears. A record is its
// ID, the race, class, gender and outfit in a byte each, then the items' IDs, displays and inventory
// types, 12 of each in 1.12 and 24 in 3.3.5a (which counts the four bytes as columns of their own, so
// the record isn't a multiple of its columns and parseDBC doesn't take it).
func startOutfits(b []byte, race, gender int) (map[int][]WornItem, error) {
	if len(b) < 20 || string(b[:4]) != "WDBC" {
		return nil, fmt.Errorf("%s: not a DBC", startOutfitFile)
	}
	le := binary.LittleEndian
	records, size := int(le.Uint32(b[4:])), int(le.Uint32(b[12:]))
	if size < 8+12 || (size-8)%12 != 0 || records < 0 || records > (len(b)-20)/size {
		return nil, fmt.Errorf("%s: %d records of %d bytes in %d", startOutfitFile, records, size, len(b))
	}
	n := (size - 8) / 12
	out := map[int][]WornItem{}
	for i := range records {
		r := b[20+i*size : 20+(i+1)*size]
		if int(r[4]) != race || int(r[6]) != gender {
			continue
		}
		class := int(r[5])
		if _, have := out[class]; have {
			continue
		}
		worn := []WornItem{}
		for k := range n {
			display := int(int32(le.Uint32(r[8+(n+k)*4:])))
			invType := int(int32(le.Uint32(r[8+(2*n+k)*4:])))
			if slot := slotOfInvType(invType); slot >= 0 && display > 0 {
				worn = append(worn, WornItem{Slot: slot, Display: display, InvType: invType})
			}
		}
		out[class] = worn
	}
	return out, nil
}

// CharacterAvatar is the character of look a in the starting clothes of class (of the race's first
// class that has some when class has none).
func CharacterAvatar(dataDir string, a CharacterAppearance, class int) (AvatarModel, error) {
	tables, err := cachedModelTables(dataDir)
	if err != nil {
		return AvatarModel{}, err
	}
	set, err := mpq.OpenDataDir(dataDir)
	if err != nil {
		return AvatarModel{}, err
	}
	outfits := map[int][]WornItem{}
	// Without the table the character still walks, in its underwear.
	if b, err := readOverlay(set, dataDir, startOutfitFile); err == nil {
		if got, err := startOutfits(b, a.Race, a.Gender); err == nil {
			outfits = got
		}
	}
	set.Close()

	out := AvatarModel{Anims: []int{}, Classes: []int{}}
	for c := range outfits {
		out.Classes = append(out.Classes, c)
	}
	slices.Sort(out.Classes)
	if _, ok := outfits[class]; !ok && len(out.Classes) > 0 {
		class = out.Classes[0]
	}
	m := tables.characterModel(a, outfits[class])
	if m.Model == "" {
		return out, nil
	}
	out.Model, out.Look = m.Model, m.Look
	out.Scale, out.Height = tables.playerSize(a.Race, a.Gender)
	anims, err := ModelAnimations(dataDir, m.Model)
	if err != nil {
		return AvatarModel{}, err
	}
	for _, an := range anims {
		out.Anims = append(out.Anims, an.ID)
	}
	return out, nil
}

// playerSize is the scale and the collision height of a player of a race and gender, from the display
// ChrRaces names: characterModel's own scale is its stand-in's, a creature that may be larger.
func (m *modelTables) playerSize(race, gender int) (scale, height float32) {
	scale, height = 1, playerHeight
	if m.races == nil {
		return scale, height
	}
	r, ok := m.races.row(uint32(max(race, 0)))
	if !ok {
		return scale, height
	}
	col := "MaleDisplay"
	if gender == 1 {
		col = "FemaleDisplay"
	}
	cd := m.creatureDisplay
	d, ok := cd.row(m.races.u32(r, m.races.col(col)))
	if !ok {
		return scale, height
	}
	if s := cd.f32(d, cd.col("Scale")); s > 0 {
		scale = s
	}
	md := m.creatureModelData
	if row, ok := md.row(cd.u32(d, cd.col("Model"))); ok {
		if s := md.f32(row, md.col("Scale")); s > 0 {
			scale *= s
		}
		if h := md.f32(row, md.col("CollisionHeight")); h > 0.5 && h < 10 {
			height = h
		}
	}
	// The box is the model's own, before its scale: a tauren's is the lower one of the two.
	return scale, height * scale
}
