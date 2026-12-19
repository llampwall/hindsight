// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package placed resolves every object a match's map places by ONE rule: the object's entry in
// the match's map.mvar (its kit script property overrides, root[11], or its kit script's own
// defaults when it has none), with the match's game variant item manager overrides applied,
// through the game's placement logic. Ported from the Library's `libtool placed` (infinite-library
// 15758dab, cmd/libtool/placed.go, pads.go, pad_resolve.go; docs/research/pad-mode-override.md).
//
// There is no pad-only resolver and no look table: an equipment pad's glow, hologram and container
// variant follow its final class, which the placement script `b1cdc4ba` decides (CONFIRMED by the
// Library: PowerUp -> gold glow 59cedc82, container "default"; anything else, type "Any"
// included, -> blue glow 1c491e84, container "basic").
//
// The kind (pad / weapon / vehicle / other) is read from the data too: an object whose root[11]
// entry carries an equipment/grenade, weapon or vehicle kit property is that kind, and every
// object of the same Forge type shares it (root[11] only lists objects whose properties differ
// from the kit's defaults). The Library classifies by the kit script's own name through its
// Connections graph instead; a caller with that answer passes it as Options.KindOf.
package placed

import (
	"fmt"
	"sort"
	"strings"

	"github.com/JGtm/halo-infinite-files-reader/mapvar"
)

// Kind is a placed object's kind.
type Kind string

const (
	KindPad     Kind = "pad"
	KindWeapon  Kind = "weapon"
	KindVehicle Kind = "vehicle"
	KindOther   Kind = "other"
)

// hash is a StringID: murmur3 x86_32 (seed 0) of the lowercase name, as the kit scripts store
// property names and "<property>_<choice>" enum values (CONFIRMED by the Library 2026-12-06).
func hash(s string) uint32 { return uint32(mapvar.LabelHash(strings.ToLower(s))) }

// Kit script property keys (the Library's pads.go and placed.go, CONFIRMED 2026-12-07).
var (
	keyEquipmentType       = hash("equipmentType")       // 01102e16
	keyEquipmentTypeFull   = hash("equipmentTypeFull")   // 09567cd2
	keyEquipmentFull       = hash("equipmentFull")       // 2e347107
	keyEquipmentPartial    = hash("equipmentPartial")    // 95560ef5
	keyEquipment           = hash("equipment")           // 12535627
	keyGrenade             = hash("Grenade")             // 78476209, the grenade dispenser's item
	keySelectiveChannel    = hash("selectiveChannel")    // 1dc91444
	keyWeaponClassFull     = hash("weaponClassFull")     // b3a3543a
	keyWeaponClassPartial  = hash("weaponClassPartial")  // f03623cb
	keyWeaponFull          = hash("weaponFull")          // af43a478
	keyWeaponPartial       = hash("weaponPartial")       // 1aef6814
	keyWeaponTierFull      = hash("weaponTierFull")      // 7f34bbac
	keyWeaponTierPartial   = hash("weaponTierPartial")   // 93339194
	keyVehicleClassFull    = hash("vehicleClassFull")    // 70c5e1ac
	keyVehicleClassPartial = hash("vehicleClassPartial") // b4eb878f
	keyVehicleFull         = hash("vehicleFull")         // e549b1bc
	keyVehiclePartial      = hash("vehiclePartial")      // c116a1e4
)

// Equipment classes (MP_EQUIPMENT_CLASS), as StringIDs the override entries carry.
const (
	ClassPowerUp   = "PowerUp"
	ClassEquipment = "Equipment"
	ClassGrenade   = "Grenade"
)

var classByHash = map[uint32]string{
	hash("PowerUp"):   ClassPowerUp,   // 7f5ec943
	hash("equipment"): ClassEquipment, // 12535627
	hash("grenade"):   ClassGrenade,   // 78476209
}

func classHash(c string) uint32 {
	for h, n := range classByHash {
		if n == c {
			return h
		}
	}
	return 0
}

// The pad's map type choices the equipment constructor (b1cdc4ba function 0x1d13) knows; any
// other value, "Any" included, gets no class.
var padTypeChoices = []string{"Power", "Base", "Grenade", "Any"}

// Pad visuals (CONFIRMED by the Library: GetHologramPreviewColor and HandleOverrideReceived).
const (
	GlowPowerUp      uint32 = 0x59cedc82
	GlowOther        uint32 = 0x1c491e84
	containerPowerUp        = "default"
	containerOther          = "basic"
)

// kitDefault is a pad family's kit script declared defaults, as the Library reads them from each kit
// script's declaration block (infinite-library 030b0e87, cmd/libtool/kit_defaults.go, CONFIRMED
// 2026-12-07): mp_equipment_placement (0a8ed92a) equipmentType=Base, equipmentPartial=Grappleshot;
// mp_powerup_placement (0d380ade) equipmentTypeFull=Power, equipmentFull="Active Camouflage";
// mp_grenade_placement (f039a040) declares nothing and requires mp_grenade_placement_base (97af9e95),
// which declares equipmentType=Grenade. The Library reads the kit's own block; the viewer has no kit
// script, so it takes the family from the kit property the map stores (padFamily) and the family's
// declared defaults here. Its exported kind table (docs/research/placed-kinds.json) can replace this
// through Options.KindOf when it lands.
type kitDefault struct {
	typ, itemKey, item, source string
}

var kitDefaults = map[string]kitDefault{
	"equipment": {"Base", "equipmentPartial", "Grappleshot", "kit script mp_equipment_placement (0a8ed92a)"},
	"powerup":   {"Power", "equipmentFull", "Active_Camouflage", "kit script mp_powerup_placement (0d380ade)"},
	"grenade":   {"Grenade", "", "", "kit script mp_grenade_placement_base (97af9e95), via mp_grenade_placement (f039a040)"},
}

// Options tunes Resolve. Both fields are optional.
type Options struct {
	// KindOf classifies a Forge type when the caller knows it (the Library's kit script walk);
	// ok=false falls back to the data rule above.
	KindOf func(forgeType uint32) (Kind, bool)
	// Vocabulary names StringIDs (item, class and channel choices): each word is tried as a bare
	// name and as "<property>_<word>".
	Vocabulary []string
}

// Pad is an equipment pad (equipment, power-up or grenade dispenser) after the rule.
type Pad struct {
	Family   string `json:"family"`   // "equipment" or "powerup"
	MapType  string `json:"mapType"`  // the map's (or kit's) equipmentType choice
	MapItem  uint32 `json:"mapItem"`  // the map's (or kit's) item StringID, 0 = none
	Channel  uint32 `json:"channel"`  // selectiveChannel StringID, 0 = none
	Class    string `json:"class"`    // final class, "" = None
	Item     uint32 `json:"item"`     // final item StringID, 0 = none
	ItemName string `json:"itemName"` // its name when the vocabulary knows it
	Random   bool   `json:"randomItem,omitempty"`
	// The look the placement script picks from the final class.
	Glow             uint32 `json:"glow"`
	Hologram         string `json:"hologram"`
	ContainerVariant string `json:"containerVariant"`
}

// Spawner is a weapon or vehicle spawner after the rule.
type Spawner struct {
	Class      uint32 `json:"class,omitempty"`
	Tier       uint32 `json:"tier,omitempty"`
	Channel    uint32 `json:"channel,omitempty"`
	Item       uint32 `json:"item,omitempty"` // 0: kit default, not in root[11]
	ItemName   string `json:"itemName,omitempty"`
	Overridden bool   `json:"overridden,omitempty"`
}

// Object is one placed object.
type Object struct {
	Index     int                  `json:"index"`
	ForgeType uint32               `json:"forgeType"`
	Pos       mapvar.Vec3          `json:"pos"` // the object's position, world frame, meters
	Kind      Kind                 `json:"kind"`
	MapProps  []mapvar.PropSetting `json:"mapProps,omitempty"`
	Pad       *Pad                 `json:"pad,omitempty"`
	Spawner   *Spawner             `json:"spawner,omitempty"`
	Steps     []string             `json:"steps"`
}

// Result is every placed object of a match.
type Result struct {
	// ModeApplied: a game variant was given and its overrides were applied; false means the
	// map props stand alone.
	ModeApplied bool         `json:"modeApplied"`
	Counts      map[Kind]int `json:"counts"`
	Objects     []Object     `json:"objects"`
}

// Resolve reads the map variant and (when non-nil) the engine game variant and resolves every
// placed object. A nil gameVariant leaves the map props standing and records it.
func Resolve(mapVariant, gameVariant []byte, opts Options) (*Result, error) {
	v, err := mapvar.Parse(mapVariant)
	if err != nil {
		return nil, fmt.Errorf("placed: map variant: %w", err)
	}
	over, err := mapvar.PropertyOverrides(mapVariant)
	if err != nil {
		return nil, fmt.Errorf("placed: map variant properties: %w", err)
	}
	var sets mapvar.AllItemOverrides
	modeApplied := gameVariant != nil
	if modeApplied {
		if sets, err = mapvar.AllItemOverrideSets(gameVariant); err != nil {
			return nil, fmt.Errorf("placed: game variant item sets: %w", err)
		}
	}
	return resolveObjects(v.Objects, over, sets, modeApplied, opts), nil
}

// resolveObjects is the rule on decoded inputs.
func resolveObjects(objs []mapvar.Object, over map[int][]mapvar.PropSetting, sets mapvar.AllItemOverrides, modeApplied bool, opts Options) *Result {
	names := newNames(opts.Vocabulary)
	// Seed each Forge type's kind and pad family from the objects whose root[11] entry names it.
	kindOfType := map[int32]Kind{}
	familyOfType := map[int32]string{}
	for _, o := range objs {
		set := over[o.Index]
		if k := kindOfSet(set); k != KindOther {
			kindOfType[o.TypeID] = k
		}
		if f := padFamily(set); f != "" {
			familyOfType[o.TypeID] = f
		}
	}
	res := &Result{ModeApplied: modeApplied, Counts: map[Kind]int{}}
	sorted := append([]mapvar.Object(nil), objs...)
	sort.Slice(sorted, func(a, b int) bool { return sorted[a].Index < sorted[b].Index })
	for _, o := range sorted {
		if o.DeletedAtStart { // the variant's script deletes it at round start (mapvar)
			continue
		}
		k, ok := Kind(""), false
		if opts.KindOf != nil {
			k, ok = opts.KindOf(uint32(o.TypeID))
		}
		if !ok {
			if k, ok = kindOfType[o.TypeID]; !ok {
				k = KindOther
			}
		}
		set := over[o.Index]
		row := Object{Index: o.Index, ForgeType: uint32(o.TypeID), Pos: o.Pos, Kind: k, MapProps: set}
		switch k {
		case KindPad:
			fam := padFamily(set)
			if fam == "" {
				fam = familyOfType[o.TypeID]
			}
			row.Pad, row.Steps = resolvePad(set, fam, sets.Equipment, names)
		case KindWeapon:
			row.Spawner, row.Steps = resolveWeapon(set, sets.Weapons, names)
		case KindVehicle:
			row.Spawner, row.Steps = resolveVehicle(set, sets.Vehicles, names)
		default:
			row.Steps = []string{`kind "other": no item override rule; map props stand`}
		}
		if !modeApplied {
			row.Steps = append(row.Steps, "no game variant: no overrides applied")
		}
		res.Counts[k]++
		res.Objects = append(res.Objects, row)
	}
	return res
}

// kindOfSet classifies one root[11] entry by the kit properties it carries.
func kindOfSet(set []mapvar.PropSetting) Kind {
	for _, s := range set {
		switch s.Key {
		case keyEquipmentType, keyEquipmentTypeFull, keyEquipmentFull, keyEquipmentPartial, keyEquipment, keyGrenade:
			return KindPad
		case keyWeaponClassFull, keyWeaponClassPartial, keyWeaponFull, keyWeaponPartial, keyWeaponTierFull, keyWeaponTierPartial:
			return KindWeapon
		case keyVehicleClassFull, keyVehicleClassPartial, keyVehicleFull, keyVehiclePartial:
			return KindVehicle
		}
	}
	return KindOther
}

// padFamily names the pad family a root[11] entry belongs to: equipmentTypeFull/equipmentFull
// mark power-up style pads, equipmentType/equipmentPartial/equipment equipment pads, and the
// grenade kit's own item property `Grenade` (78476209, which only the grenade kit declares) a
// grenade dispenser; "" when the entry names none of them.
func padFamily(set []mapvar.PropSetting) string {
	fam := ""
	for _, s := range set {
		switch s.Key {
		case keyEquipmentTypeFull, keyEquipmentFull:
			fam = "powerup"
		case keyEquipmentType, keyEquipmentPartial, keyEquipment:
			if fam == "" || fam == "grenade" {
				fam = "equipment"
			}
		case keyGrenade:
			if fam == "" {
				fam = "grenade"
			}
		}
	}
	return fam
}

// resolvePad applies the pad rule (the Library's resolvePlacedPad + resolvePad, in its order).
func resolvePad(set []mapvar.PropSetting, fam string, ov mapvar.EquipmentOverrides, names names) (*Pad, []string) {
	if fam == "" {
		fam = "equipment"
	}
	d := kitDefaults[fam]
	steps := []string{}
	p := &Pad{Family: fam}
	var typHash uint32
	typKey := ""
	if len(set) == 0 {
		p.MapType, p.MapItem = d.typ, 0
		if d.item != "" {
			p.MapItem = hash(d.itemKey + "_" + d.item)
		}
		steps = append(steps, fmt.Sprintf("kit default (no root[11] entry): type %q item %q from %s", d.typ, d.item, d.source))
	} else {
		var itemFull, itemPartial, itemBare uint32
		for _, s := range set {
			switch s.Key {
			case keyEquipmentType:
				typHash, typKey = s.Hash, "equipmentType"
			case keyEquipmentTypeFull:
				if typKey == "" {
					typHash, typKey = s.Hash, "equipmentTypeFull"
				}
			case keyEquipmentFull:
				itemFull = s.Hash
			case keyEquipmentPartial:
				itemPartial = s.Hash
			case keyEquipment:
				itemBare = s.Hash
			case keySelectiveChannel:
				if !isNoneChoice("selectiveChannel", s.Hash) {
					p.Channel = s.Hash
				}
			}
		}
		switch {
		case itemFull != 0:
			p.MapItem = itemFull
		case itemPartial != 0:
			p.MapItem = itemPartial
		default:
			p.MapItem = itemBare
		}
		if typKey == "" {
			p.MapType = d.typ
			steps = append(steps, fmt.Sprintf("type %q: not overridden in root[11], kit default from %s", d.typ, d.source))
		} else {
			p.MapType = padTypeOf(typKey, typHash)
		}
	}
	p.Item = p.MapItem

	// Step 1: map type -> class (b1cdc4ba 0x1d13); a value outside the three gets no class.
	class := ""
	switch p.MapType {
	case "Power":
		class = ClassPowerUp
	case "Base":
		class = ClassEquipment
	case "Grenade":
		class = ClassGrenade
	}
	steps = append(steps, fmt.Sprintf("map: type %q -> class %s", p.MapType, orNone(class)))

	// Step 2: the selective channel entry's class rewrite.
	var channelEntry *mapvar.EquipmentOverride
	if p.Channel != 0 {
		for i := range ov.PerChannel {
			if ov.PerChannel[i].ChannelKey == p.Channel {
				channelEntry = &ov.PerChannel[i]
				break
			}
		}
		if channelEntry != nil && channelEntry.EquipClass != 0 {
			nc := names.class(channelEntry.EquipClass)
			steps = append(steps, fmt.Sprintf("perChannel[%08x]: class %s -> %s", p.Channel, orNone(class), nc))
			class = nc
		}
	}

	// ProcessOverrideDataSet: forceRandomItem, then equipment, then the class retype.
	apply := func(label string, e *mapvar.EquipmentOverride) {
		if e.ForceRandom {
			p.Item, p.Random = 0, true
			steps = append(steps, label+": forceRandomItem -> explicit item forgotten, pad randomizes its class")
		}
		if e.Equipment != 0 {
			p.Item, p.Random = e.Equipment, false
			steps = append(steps, fmt.Sprintf("%s: equipment -> %s (item replaced)", label, names.name(e.Equipment)))
		}
		if e.EquipClass != 0 {
			nc := names.class(e.EquipClass)
			if nc != class {
				steps = append(steps, fmt.Sprintf("%s: equipClass -> %s (class retyped)", label, nc))
			}
			class = nc
		}
	}
	// Step 3: perClassOverrides[class] when the pad has a class.
	if class != "" {
		if h := classHash(class); h != 0 {
			for i := range ov.PerClass {
				if ov.PerClass[i].ClassKey == h {
					apply("perClass["+class+"]", &ov.PerClass[i])
					break
				}
			}
		}
	}
	// Step 4: the selective channel entry's full data set.
	if channelEntry != nil {
		apply(fmt.Sprintf("perChannel[%08x]", p.Channel), channelEntry)
	}
	// Step 5: globalOverrides.
	if ov.Global != nil {
		apply("global", ov.Global)
	}
	p.Class = class
	p.ItemName = names.item(p.Item)
	if class == ClassPowerUp {
		p.Glow, p.Hologram, p.ContainerVariant = GlowPowerUp, "Gold", containerPowerUp
	} else {
		p.Glow, p.Hologram, p.ContainerVariant = GlowOther, "Blue", containerOther
	}
	return p, steps
}

// padTypeOf names an equipmentType choice; an unknown choice prints as 8 hex digits (no class).
func padTypeOf(key string, h uint32) string {
	for _, c := range padTypeChoices {
		if hash(key+"_"+c) == h {
			return c
		}
	}
	return fmt.Sprintf("%08x", h)
}

// isNoneChoice reports the "<key>_none" choice (the "none" channel is no selective channel).
func isNoneChoice(key string, h uint32) bool { return h == 0 || h == hash(key+"_none") }

// resolveWeapon applies the weapon rule: perClass -> perTier -> perChannel, each matching entry
// overriding the item only when forceRandomWeapon && weapon != None.
func resolveWeapon(set []mapvar.PropSetting, ws mapvar.WeaponOverrideSets, names names) (*Spawner, []string) {
	sp := &Spawner{}
	steps := []string{}
	for _, s := range set {
		switch s.Key {
		case keyWeaponClassFull:
			sp.Class = s.Hash
		case keyWeaponClassPartial:
			if sp.Class == 0 {
				sp.Class = s.Hash
			}
		case keyWeaponTierFull:
			sp.Tier = s.Hash
		case keyWeaponTierPartial:
			if sp.Tier == 0 {
				sp.Tier = s.Hash
			}
		case keySelectiveChannel:
			sp.Channel = s.Hash
		case keyWeaponFull:
			sp.Item = s.Hash
		case keyWeaponPartial:
			if sp.Item == 0 {
				sp.Item = s.Hash
			}
		}
	}
	apply := func(label string, e mapvar.WeaponOverride) {
		if e.ForceRandom && e.Weapon != 0 {
			sp.Item, sp.Overridden = e.Weapon, true
			steps = append(steps, fmt.Sprintf("%s: forceRandomWeapon && weapon set -> item %s", label, names.name(e.Weapon)))
		} else {
			steps = append(steps, label+": entry does not force (forceRandomWeapon=false or weapon=None)")
		}
	}
	find := func(label string, key uint32, list []mapvar.WeaponOverride, byChannel bool) {
		for _, e := range list {
			k := e.ClassKey
			if byChannel {
				k = e.ChannelKey
			}
			if k == key {
				apply(label, e)
				return
			}
		}
		steps = append(steps, label+": no entry")
	}
	if sp.Class != 0 {
		find("perClass["+names.name(sp.Class)+"]", sp.Class, ws.PerClass, false)
	} else {
		steps = append(steps, "perClass: skipped (class not in root[11], kit default)")
	}
	if sp.Tier != 0 {
		find("perTier["+names.name(sp.Tier)+"]", sp.Tier, ws.PerTier, false)
	} else if len(ws.PerTier) > 0 {
		steps = append(steps, "perTier: skipped (tier not in root[11], kit default)")
	}
	if sp.Channel != 0 {
		find(fmt.Sprintf("perChannel[%08x]", sp.Channel), sp.Channel, ws.PerChannel, true)
	}
	sp.ItemName = names.item(sp.Item)
	return sp, steps
}

// resolveVehicle applies the vehicle rule: perClass -> perChannel (no per-tier set).
func resolveVehicle(set []mapvar.PropSetting, vs mapvar.VehicleOverrideSets, names names) (*Spawner, []string) {
	sp := &Spawner{}
	steps := []string{}
	for _, s := range set {
		switch s.Key {
		case keyVehicleClassFull:
			sp.Class = s.Hash
		case keyVehicleClassPartial:
			if sp.Class == 0 {
				sp.Class = s.Hash
			}
		case keySelectiveChannel:
			sp.Channel = s.Hash
		case keyVehicleFull:
			sp.Item = s.Hash
		case keyVehiclePartial:
			if sp.Item == 0 {
				sp.Item = s.Hash
			}
		}
	}
	apply := func(label string, e mapvar.VehicleOverride) {
		if e.ForceRandom && e.Vehicle != 0 {
			sp.Item, sp.Overridden = e.Vehicle, true
			steps = append(steps, fmt.Sprintf("%s: forceRandomVehicle && vehicle set -> item %s", label, names.name(e.Vehicle)))
		} else {
			steps = append(steps, label+": entry does not force (forceRandomVehicle=false or vehicle=None)")
		}
	}
	if sp.Class != 0 {
		found := false
		for _, e := range vs.PerClass {
			if e.ClassKey == sp.Class {
				apply("perClass["+names.name(sp.Class)+"]", e)
				found = true
				break
			}
		}
		if !found {
			steps = append(steps, "perClass["+names.name(sp.Class)+"]: no entry")
		}
	} else {
		steps = append(steps, "perClass: skipped (class not in root[11], kit default)")
	}
	if sp.Channel != 0 {
		found := false
		for _, e := range vs.PerChannel {
			if e.ChannelKey == sp.Channel {
				apply(fmt.Sprintf("perChannel[%08x]", sp.Channel), e)
				found = true
				break
			}
		}
		if !found {
			steps = append(steps, fmt.Sprintf("perChannel[%08x]: no entry", sp.Channel))
		}
	}
	sp.ItemName = names.item(sp.Item)
	return sp, steps
}

// names resolves StringIDs from the caller's vocabulary.
type names struct{ words []string }

func newNames(words []string) names { return names{words: words} }

// item names an item StringID stored bare or as one of the item properties' enum choices.
func (n names) item(h uint32) string {
	if h == 0 {
		return ""
	}
	for _, w := range n.words {
		ws := strings.ReplaceAll(w, " ", "_")
		if hash(w) == h || hash(ws) == h {
			return ws
		}
		for _, k := range []string{"equipmentFull", "equipmentPartial", "equipment", "weaponFull", "weaponPartial", "vehicleFull", "vehiclePartial"} {
			if hash(k+"_"+ws) == h {
				return ws
			}
		}
	}
	return ""
}

// name is item() or 8 hex digits.
func (n names) name(h uint32) string {
	if h == 0 {
		return "None"
	}
	if s := n.item(h); s != "" {
		return s
	}
	return fmt.Sprintf("%08x", h)
}

// class names a class StringID (canonical class names first).
func (n names) class(h uint32) string {
	if c, ok := classByHash[h]; ok {
		return c
	}
	return n.name(h)
}

func orNone(s string) string {
	if s == "" {
		return "None"
	}
	return s
}
