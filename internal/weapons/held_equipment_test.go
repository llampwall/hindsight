// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"encoding/binary"
	"reflect"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// leName returns the little-endian 4 bytes of a marker name's StringID.
func leName(t *testing.T, name string) [4]byte {
	t.Helper()
	var b [4]byte
	binary.LittleEndian.PutUint32(b[:], uint32(mapvar.LabelHash(name)))
	return b
}

// TestHeldFromSofa — a sofa's attached object with no secondary parent marker stays on its default
// one, carried and used alike (the Grappleshot's l_lower_arm); with one, it is carried on the
// default and used at the secondary; a default marker the view does not know reads nothing.
func TestHeldFromSofa(t *testing.T) {
	id := func(name string) uint32 { return uint32(mapvar.LabelHash(name)) }
	cases := []struct {
		in   sofaAttach
		want HeldEquipment
		ok   bool
	}{
		{sofaAttach{parent: id("l_lower_arm")}, HeldEquipment{Carried: "l_lower_arm", Use: "l_lower_arm"}, true},
		{sofaAttach{parent: id("knockback_attach")}, HeldEquipment{Carried: "knockback_attach", Use: "knockback_attach"}, true},
		// The Threat Sensor (sofa a0ed8dfc): on left_grip, no secondary, shown by its animation
		// (visibility 1): used there, never carried there.
		{sofaAttach{parent: id("left_grip"), visibility: sofaVisibleByAnimation}, HeldEquipment{Use: "left_grip"}, true},
		// Visible by default (2) or always (0): stays, carried and used alike.
		{sofaAttach{parent: id("left_grip"), visibility: 2}, HeldEquipment{Carried: "left_grip", Use: "left_grip"}, true},		{sofaAttach{parent: id("backpack"), secondary: id("left_grip")}, HeldEquipment{Carried: "backpack", Use: "left_grip"}, true},
		{sofaAttach{parent: id("equipment"), secondary: 0x12345678}, HeldEquipment{Carried: "equipment"}, true},
		{sofaAttach{parent: 0x12345678}, HeldEquipment{}, false},
		{sofaAttach{}, HeldEquipment{}, false},
	}
	for _, c := range cases {
		got, ok := heldFromSofa(c.in)
		if ok != c.ok || got != c.want {
			t.Errorf("heldFromSofa(%+v) = %+v %v, want %+v %v", c.in, got, ok, c.want, c.ok)
		}
	}
}

// TestPickupsOf — a family's pickups, sorted; none for an unknown family.
func TestPickupsOf(t *testing.T) {
	families := map[uint32]string{0x8c77ffe7: "grapple", 0x273fe0eb: "grapple", 0x7ca85adc: "repulsor"}
	if got := pickupsOf(families, "grapple"); !reflect.DeepEqual(got, []uint32{0x273fe0eb, 0x8c77ffe7}) {
		t.Errorf("grapple pickups = %x", got)
	}
	if got := pickupsOf(families, "thruster"); len(got) != 0 {
		t.Errorf("thruster pickups = %x", got)
	}
}

// TestHeldEquipmentScan —the word scan finds the distinct wanted StringIDs on 4-byte-aligned
// little-endian words, in order of first occurrence; an unaligned occurrence does not count.
func TestHeldEquipmentScan(t *testing.T) {
	a := leName(t, "equipment")
	b := leName(t, "backpack")
	wanted := map[uint32]string{
		uint32(mapvar.LabelHash("equipment")): "equipment",
		uint32(mapvar.LabelHash("backpack")):  "backpack",
	}

	// one name
	one := append([]byte{}, a[:]...)
	if got := scanMarkerNames(one, wanted); !reflect.DeepEqual(got, []string{"equipment"}) {
		t.Errorf("one = %v, want [equipment]", got)
	}

	// two names
	two := append(append([]byte{}, a[:]...), b[:]...)
	if got := scanMarkerNames(two, wanted); !reflect.DeepEqual(got, []string{"equipment", "backpack"}) {
		t.Errorf("two = %v, want [equipment backpack]", got)
	}

	// none: a word that is not a wanted name
	var none [4]byte
	binary.LittleEndian.PutUint32(none[:], 0x12345678)
	if got := scanMarkerNames(none[:], wanted); len(got) != 0 {
		t.Errorf("none = %v, want empty", got)
	}

	// an unaligned occurrence must not count: the name's bytes at offset 1
	unaligned := append([]byte{0}, a[:]...)
	unaligned = append(unaligned, 0, 0, 0, 0)
	if got := scanMarkerNames(unaligned, wanted); len(got) != 0 {
		t.Errorf("unaligned = %v, want empty", got)
	}

	// a distinct name found twice counts once
	twice := append(append(append([]byte{}, a[:]...), a[:]...), b[:]...)
	if got := scanMarkerNames(twice, wanted); !reflect.DeepEqual(got, []string{"equipment", "backpack"}) {
		t.Errorf("twice = %v, want [equipment backpack]", got)
	}
}
