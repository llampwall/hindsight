// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package placed

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

const (
	typeEquipPad  int32 = 0x1111
	typePowerPad  int32 = 0x2222
	typeAnyPad    int32 = 0x3333
	typeRack      int32 = 0x4444
	typeScenery   int32 = 0x5555
	typeDispenser int32 = 0x6666
)

func ps(key, val uint32) mapvar.PropSetting { return mapvar.PropSetting{Sub: 2, Key: key, Hash: val} }

func choice(key, c string) uint32 { return hash(key + "_" + c) }

var vocab = []string{"Grappleshot", "Repulsor", "Quantum Translocator", "Active Camouflage", "Overshield", "Thruster"}

// fixture: #0 equipment pad (Base, Repulsor), #1 power-up pad (Power, Overshield),
// #2 pad of type "Any" (Grappleshot), #3 an equipment pad of #0's Forge type with no root[11]
// entry (kit defaults), #4 scenery, #5 power pad on channel "alpha".
func fixture() ([]mapvar.Object, map[int][]mapvar.PropSetting) {
	objs := []mapvar.Object{
		{Index: 0, TypeID: typeEquipPad}, {Index: 1, TypeID: typePowerPad}, {Index: 2, TypeID: typeAnyPad},
		{Index: 3, TypeID: typeEquipPad}, {Index: 4, TypeID: typeScenery}, {Index: 5, TypeID: typePowerPad},
	}
	over := map[int][]mapvar.PropSetting{
		0: {ps(keyEquipmentPartial, choice("equipmentPartial", "Repulsor")), ps(keySelectiveChannel, choice("selectiveChannel", "none"))},
		1: {ps(keyEquipmentTypeFull, choice("equipmentTypeFull", "Power")), ps(keyEquipmentFull, choice("equipmentFull", "Overshield"))},
		2: {ps(keyEquipmentTypeFull, choice("equipmentTypeFull", "Any")), ps(keyEquipmentFull, choice("equipmentFull", "Grappleshot"))},
		5: {ps(keyEquipmentTypeFull, choice("equipmentTypeFull", "Power")), ps(keyEquipmentFull, choice("equipmentFull", "Overshield")),
			ps(keySelectiveChannel, hash("alpha"))},
	}
	return objs, over
}

func padOf(t *testing.T, r *Result, idx int) *Pad {
	t.Helper()
	for _, o := range r.Objects {
		if o.Index == idx {
			if o.Pad == nil {
				t.Fatalf("#%d: kind %s, not a pad", idx, o.Kind)
			}
			return o.Pad
		}
	}
	t.Fatalf("#%d missing", idx)
	return nil
}

func wantPad(t *testing.T, r *Result, idx int, class, item string, glow uint32, container string) {
	t.Helper()
	p := padOf(t, r, idx)
	if p.Class != class || p.ItemName != item || p.Glow != glow || p.ContainerVariant != container {
		t.Errorf("#%d: got class %q item %q glow %08x container %q, want %q %q %08x %q",
			idx, p.Class, p.ItemName, p.Glow, p.ContainerVariant, class, item, glow, container)
	}
}

func TestPlacedNoOverrides(t *testing.T) {
	objs, over := fixture()
	r := resolveObjects(objs, over, mapvar.AllItemOverrides{}, false, Options{Vocabulary: vocab})
	if r.ModeApplied {
		t.Fatal("ModeApplied with no game variant")
	}
	if r.Counts[KindPad] != 5 || r.Counts[KindOther] != 1 {
		t.Fatalf("counts %v", r.Counts)
	}
	wantPad(t, r, 0, ClassEquipment, "Repulsor", GlowOther, "basic")
	wantPad(t, r, 1, ClassPowerUp, "Overshield", GlowPowerUp, "default")
	if p := padOf(t, r, 0); p.Channel != 0 {
		t.Errorf("channel none read as %08x", p.Channel)
	}
}

func TestPlacedKitDefaults(t *testing.T) {
	objs, over := fixture()
	r := resolveObjects(objs, over, mapvar.AllItemOverrides{}, false, Options{Vocabulary: vocab})
	// #3 has no root[11] entry: its Forge type's family is equipment, so the kit's Base/Grappleshot.
	wantPad(t, r, 3, ClassEquipment, "Grappleshot", GlowOther, "basic")
}

func TestPlacedTypeAny(t *testing.T) {
	objs, over := fixture()
	r := resolveObjects(objs, over, mapvar.AllItemOverrides{}, true, Options{Vocabulary: vocab})
	p := padOf(t, r, 2)
	if p.MapType != "Any" {
		t.Fatalf("map type %q", p.MapType)
	}
	wantPad(t, r, 2, "", "Grappleshot", GlowOther, "basic")
}

func TestPlacedPerClassOverride(t *testing.T) {
	objs, over := fixture()
	sets := mapvar.AllItemOverrides{Equipment: mapvar.EquipmentOverrides{PerClass: []mapvar.EquipmentOverride{
		{ClassKey: classHash(ClassEquipment), Equipment: choice("equipmentPartial", "Thruster")},
	}}}
	r := resolveObjects(objs, over, sets, true, Options{Vocabulary: vocab})
	wantPad(t, r, 0, ClassEquipment, "Thruster", GlowOther, "basic")
	wantPad(t, r, 1, ClassPowerUp, "Overshield", GlowPowerUp, "default") // other class untouched
	wantPad(t, r, 2, "", "Grappleshot", GlowOther, "basic")              // no class: per-class skipped
}

func TestPlacedPerChannelOverride(t *testing.T) {
	objs, over := fixture()
	sets := mapvar.AllItemOverrides{Equipment: mapvar.EquipmentOverrides{PerChannel: []mapvar.EquipmentOverride{
		// An enum choice spells the display name's spaces as underscores (Library, CONFIRMED).
		{ChannelKey: hash("alpha"), Equipment: choice("equipmentFull", "Active_Camouflage")},
	}}}
	r := resolveObjects(objs, over, sets, true, Options{Vocabulary: vocab})
	wantPad(t, r, 5, ClassPowerUp, "Active_Camouflage", GlowPowerUp, "default")
	wantPad(t, r, 1, ClassPowerUp, "Overshield", GlowPowerUp, "default") // no channel
}

func TestPlacedGlobalOverride(t *testing.T) {
	objs, over := fixture()
	sets := mapvar.AllItemOverrides{Equipment: mapvar.EquipmentOverrides{Global: &mapvar.EquipmentOverride{ForceRandom: true}}}
	r := resolveObjects(objs, over, sets, true, Options{Vocabulary: vocab})
	for _, idx := range []int{0, 1, 2, 3, 5} {
		p := padOf(t, r, idx)
		if p.Item != 0 || !p.Random {
			t.Errorf("#%d: global forceRandom left item %08x random=%v", idx, p.Item, p.Random)
		}
	}
}

func TestPlacedEquipClassRetype(t *testing.T) {
	objs, over := fixture()
	// The channel entry retypes the power pad to Equipment: its look follows the class to blue.
	sets := mapvar.AllItemOverrides{Equipment: mapvar.EquipmentOverrides{PerChannel: []mapvar.EquipmentOverride{
		{ChannelKey: hash("alpha"), EquipClass: classHash(ClassEquipment)},
	}}}
	r := resolveObjects(objs, over, sets, true, Options{Vocabulary: vocab})
	wantPad(t, r, 5, ClassEquipment, "Overshield", GlowOther, "basic")
	// And a per-class entry retypes Base pads to PowerUp: gold.
	sets = mapvar.AllItemOverrides{Equipment: mapvar.EquipmentOverrides{PerClass: []mapvar.EquipmentOverride{
		{ClassKey: classHash(ClassEquipment), EquipClass: classHash(ClassPowerUp)},
	}}}
	r = resolveObjects(objs, over, sets, true, Options{Vocabulary: vocab})
	wantPad(t, r, 0, ClassPowerUp, "Repulsor", GlowPowerUp, "default")
}

func TestPlacedWeaponOverride(t *testing.T) {
	objs := []mapvar.Object{{Index: 0, TypeID: typeRack}}
	cls, br, sniper := hash("weaponClassPartial_rifle"), hash("weaponPartial_br"), hash("sniper")
	over := map[int][]mapvar.PropSetting{0: {ps(keyWeaponClassPartial, cls), ps(keyWeaponPartial, br)}}
	// An entry that does not force leaves the map's item; one that forces replaces it.
	sets := mapvar.AllItemOverrides{Weapons: mapvar.WeaponOverrideSets{PerClass: []mapvar.WeaponOverride{{ClassKey: cls, Weapon: sniper}}}}
	r := resolveObjects(objs, over, sets, true, Options{})
	if s := r.Objects[0].Spawner; r.Objects[0].Kind != KindWeapon || s.Item != br || s.Overridden {
		t.Fatalf("unforced entry: %+v", r.Objects[0])
	}
	sets.Weapons.PerClass[0].ForceRandom = true
	r = resolveObjects(objs, over, sets, true, Options{})
	if s := r.Objects[0].Spawner; s.Item != sniper || !s.Overridden {
		t.Fatalf("forced entry: %+v", s)
	}
}

// TestPlacedSampleMatch compares the rule on a real stored match against `libtool placed -json`
// (infinite-library 15758dab) on the same files: 270 objects; #175 translocator and #187 Active
// Camo PowerUp/gold; #176 Repulsor Equipment/blue; #95, #96, #98 Grappleshot type "Any" -> no
// class, blue/basic. Skipped when the match is not on this PC.
func TestPlacedSampleMatch(t *testing.T) {
	dir := filepath.Join(os.Getenv("LOCALAPPDATA"), "infinite-theater-3d", "data", "matches", "07157ce5-e26b-49eb-947d-f3005244d6db")
	mv, err := os.ReadFile(filepath.Join(dir, "map.mvar"))
	if err != nil {
		t.Skip("sample match not on this PC")
	}
	gv, err := os.ReadFile(filepath.Join(dir, "gamevariant", "engine", "Competitive.bin"))
	if err != nil {
		t.Skip("sample game variant not on this PC")
	}
	r, err := Resolve(mv, gv, Options{Vocabulary: vocab})
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Objects) != 270 || !r.ModeApplied {
		t.Fatalf("objects %d modeApplied %v", len(r.Objects), r.ModeApplied)
	}
	t.Logf("counts %v", r.Counts)
	wantPad(t, r, 175, ClassPowerUp, "Quantum_Translocator", GlowPowerUp, "default")
	wantPad(t, r, 187, ClassPowerUp, "Active_Camouflage", GlowPowerUp, "default")
	wantPad(t, r, 176, ClassEquipment, "Repulsor", GlowOther, "basic")
	for _, idx := range []int{95, 96, 98} {
		wantPad(t, r, idx, "", "Grappleshot", GlowOther, "basic")
		if p := padOf(t, r, idx); p.MapType != "Any" {
			t.Errorf("#%d map type %q, want Any", idx, p.MapType)
		}
	}
	// The grenade dispensers take class Grenade from their kit's declared default (infinite-library
	// 030b0e87: mp_grenade_placement_base 97af9e95 equipmentType="Grenade"); their glow stays blue.
	for _, idx := range []int{177, 178, 179, 256} {
		wantPad(t, r, idx, ClassGrenade, "", GlowOther, "basic")
	}
	for _, o := range r.Objects {
		if o.Pad != nil {
			t.Logf("#%d %08x %s class %q item %q glow %08x %s", o.Index, o.ForgeType, o.Pad.MapType, o.Pad.Class, o.Pad.ItemName, o.Pad.Glow, o.Pad.ContainerVariant)
		}
	}
}
