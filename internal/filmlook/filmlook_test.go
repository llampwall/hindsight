// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Copied from the Library (infinite-library): internal/filmlook/filmlook_test.go.

package filmlook

import (
	"encoding/binary"
	"reflect"
	"testing"
	"unicode/utf16"
)

// block builds a synthetic customization block with made-up ids at the documented offsets.
func block(gt string, team, seat int, pairs []Pair) []byte {
	d := make([]byte, blockSize)
	put := func(o int, v uint32) { binary.LittleEndian.PutUint32(d[o:], v) }
	put(0, uint32(len(pairs)))
	for i, p := range pairs {
		put(offPairs+8*i, p.Region)
		put(offPairs+8*i+4, p.Permutation)
	}
	put(offChest, 0xc1)
	put(offHelmetAttach, 0xc2)
	put(offHip, 0xc3)
	put(offWrist, 0xc4)
	put(offLeftShoulder, 0xc5)
	put(offRightShoulder, 0xc6)
	put(offArmorEmblem, 0xe1)
	put(offArmorEmblem+4, 0xe2)
	put(offArmorEmblem+8, 0xe3)
	put(offVisor, 0xa1)
	put(offVisorColor, 0xa2)
	for i := range 4 {
		put(offMythic+4*i, 0xf0+uint32(i))
	}
	put(offCoreBase, 0xb1)
	put(offCoating, 0xb2)
	put(offArmorFx, 0xb3)
	put(offNameplate, 0xd1)
	put(offNameplate+4, 0xd2)
	put(offStance, 0xd3)
	for i, u := range utf16.Encode([]rune(gt)) {
		binary.LittleEndian.PutUint16(d[offGamertag+2*i:], u)
	}
	put(offSlot, uint32(team)<<16|uint32(team)<<8|uint32(seat))
	return d
}

// body answers the 22 region pairs of a synthetic Spartan: regions 0x10 on, permutations 0x20 on,
// with the first permutation set to first.
func body(first uint32) []Pair {
	p := make([]Pair, 22)
	for i := range p {
		p[i] = Pair{0x10 + uint32(i), 0x20 + uint32(i)}
	}
	p[0].Permutation = first
	return p
}

var bodyPairs = body(0x20)

func TestFindReadsEveryField(t *testing.T) {
	chunk := append(append([]byte{1, 2, 3}, block("Fake Tag 1x", 1, 3, bodyPairs)...), 9, 9)
	got := Find(chunk)
	want := []Look{{
		Offset: 3, Gamertag: "Fake Tag 1x", Team: 1, Seat: 3, Regions: bodyPairs,
		ChestAttachment: 0xc1, HelmetAttachment: 0xc2, HipAttachment: 0xc3, WristAttachment: 0xc4,
		LeftShoulder: 0xc5, RightShoulder: 0xc6,
		ArmorEmblem: Emblem{0xe1, 0xe2, 0xe3}, Visor: 0xa1, VisorColor: 0xa2,
		MythicFx: [4]uint32{0xf0, 0xf1, 0xf2, 0xf3}, CoreBase: 0xb1, Coating: 0xb2, ArmorFx: 0xb3,
		Nameplate: Emblem{Theme: 0xd1, Palette: 0xd2}, Stance: 0xd3,
	}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("Find:\n got %+v\nwant %+v", got, want)
	}
}

func TestFindReadsTheWeaponTable(t *testing.T) {
	d := block("Fake Tag 2x", 0, 1, bodyPairs)
	put := func(o int, v uint32) { binary.LittleEndian.PutUint32(d[o:], v) }
	rec := func(i int, w Weapon) {
		r := offWeapons + weaponRecordSize*i
		put(r, w.Weap)
		put(r+0x04, w.Variant)
		put(r+0x08, w.Coating)
		put(r+0x0c, w.Emblem[0])
		put(r+0x10, w.Emblem[1])
		put(r+0x14, w.Emblem[2])
		put(r+0x18, w.KillEffect)
		put(r+0x1c, w.Charm)
		put(r+0x20, w.WeaponModel)
	}
	s7 := Weapon{Weap: 0x0a1992bc, Variant: 0x42c9679f, Coating: 0x11, Emblem: [3]uint32{0x21, 0x22, 0x23}, KillEffect: 0x31, Charm: 0x41, WeaponModel: 0x988a28d1}
	br := Weapon{Weap: 0x2b1824d5, Variant: 0x42c9679f, WeaponModel: NoWeaponModel}
	rec(0, s7)
	rec(1, Weapon{Weap: 0xffffffff, WeaponModel: NoWeaponModel}) // an empty slot
	rec(weaponRecords-1, br)
	got := Find(d)
	if len(got) != 1 {
		t.Fatalf("Find found %d blocks, want 1", len(got))
	}
	want := []Weapon{s7, br}
	if !reflect.DeepEqual(got[0].Weapons, want) {
		t.Fatalf("Weapons:\n got %+v\nwant %+v", got[0].Weapons, want)
	}
	if !got[0].Weapons[0].HasWeaponModel() || got[0].Weapons[1].HasWeaponModel() {
		t.Errorf("HasWeaponModel: S7 %v, BR %v; want true, false", got[0].Weapons[0].HasWeaponModel(), got[0].Weapons[1].HasWeaponModel())
	}
}

func TestFindRejectsNonBlocks(t *testing.T) {
	cases := map[string]func(d []byte){
		"too few regions":     func(d []byte) { binary.LittleEndian.PutUint32(d, minRegions-1) },
		"too many regions":    func(d []byte) { binary.LittleEndian.PutUint32(d, maxRegions+1) },
		"nonzero pad word":    func(d []byte) { d[4] = 1 },
		"zero region":         func(d []byte) { binary.LittleEndian.PutUint32(d[offPairs:], 0) },
		"special character":   func(d []byte) { binary.LittleEndian.PutUint16(d[offGamertag:], 0xffff) },
		"private use":         func(d []byte) { binary.LittleEndian.PutUint16(d[offGamertag:], 0xf8ff) },
		"repeated region":     func(d []byte) { binary.LittleEndian.PutUint32(d[offPairs+8:], 0x10) },
		"used spare slot":     func(d []byte) { d[offPairs+8*len(bodyPairs)] = 1 },
		"empty gamertag":      func(d []byte) { clear(d[offGamertag : offGamertag+32]) },
		"control character":   func(d []byte) { d[offGamertag] = 0x07 },
		"bytes after the end": func(d []byte) { d[offGamertag+30] = 'x' },
	}
	for name, spoil := range cases {
		d := block("FakeTag", 0, 2, bodyPairs)
		spoil(d)
		if got := Find(d); len(got) != 0 {
			t.Errorf("%s: Find found %d blocks, want 0", name, len(got))
		}
	}
	if got := Find(block("FakeTag", 0, 2, bodyPairs)[:blockSize-1]); len(got) != 0 {
		t.Errorf("truncated block: Find found %d blocks, want 0", len(got))
	}
}

func TestFindAcceptsAZeroPermutation(t *testing.T) {
	got := Find(block("ZeroPerm", 0, 1, body(0)))
	if len(got) != 1 || got[0].Regions[0] != (Pair{0x10, 0}) {
		t.Fatalf("Find = %+v, want one block whose first region has permutation 0", got)
	}
}

func TestFindAcceptsAFifteenCharacterGamertag(t *testing.T) {
	got := Find(block("ABCDEFGHIJKLMNO", 0, 0, bodyPairs))
	if len(got) != 1 || got[0].Gamertag != "ABCDEFGHIJKLMNO" {
		t.Fatalf("Find = %+v, want one block for the 15-character gamertag", got)
	}
	if got := Find(block("ABCDEFGHIJKLMNOP", 0, 0, bodyPairs)); len(got) != 0 {
		t.Errorf("16-character gamertag: Find found %d blocks, want 0", len(got))
	}
}

func TestPlayersKeepsTheLastBlockPerGamertag(t *testing.T) {
	first := block("PlayerAlpha", 1, 1, bodyPairs)
	other := block("PlayerBravo", 1, 2, bodyPairs)
	later := block("PlayerAlpha", 1, 1, body(0x99))
	got := Players(append(first, other...), later)
	if len(got) != 2 || got[0].Gamertag != "PlayerAlpha" || got[1].Gamertag != "PlayerBravo" {
		t.Fatalf("Players order = %+v, want PlayerAlpha then PlayerBravo", got)
	}
	if got[0].Regions[0].Permutation != 0x99 {
		t.Errorf("PlayerAlpha permutation = %#x, want the later block's 0x99", got[0].Regions[0].Permutation)
	}
}
