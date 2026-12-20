// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Copied from the Library (infinite-library): internal/filmlook/filmlook.go (written to be vendored).

// Package filmlook reads each player's Spartan customization out of a Halo Infinite theater film:
// the armor regions and permutations, attachments, armor emblem, visor, coating, armor and mythic
// effects, the nameplate emblem, the stance, the gamertag and the player's team and seat.
//
// The film writes one customization block per player at each spawn into the gameplay chunks, at
// no fixed alignment. Find scans one decompressed chunk for every block; Players keeps one block
// per gamertag across chunks. The package takes decompressed chunk bytes, does no I/O, keeps no
// global state and uses the standard library only, so other programs can vendor it.
//
// Every id is the game's own 32-bit value as the film stores it (little-endian): TagIds for
// attachments, StringIDs for regions, permutations, emblem themes, visors, coatings, stances and
// effects, and the palette's ConfigurationId. Mapping an id to an item is the caller's job; the
// GameCMS item files carry the same values (RegionData, TagId, StyleId, ColorVariant, FxIds,
// ThemeName, AvailableConfigurations, StanceId).
package filmlook

import (
	"encoding/binary"
	"unicode/utf16"
)

// Pair is one armor region and the permutation the player wears on it. The body type and the
// prosthetics show up here too, as the permutations of the body regions.
type Pair struct {
	Region      uint32
	Permutation uint32
}

// Emblem is an emblem theme StringID with its palette ConfigurationId and, for the armor emblem,
// the core's emblem LocationId. A zero Theme means no emblem.
type Emblem struct {
	Theme    uint32
	Palette  uint32
	Location uint32
}

// Look is one player's customization block.
type Look struct {
	// Offset is the block's byte offset in the chunk it was read from.
	Offset   int
	Gamertag string
	// Team and Seat are bytes 2 and 0 of the block's slot word: in a 4v4 the two teams are 0 and
	// 1, the seats 0 to 3. In free-for-all Team is the player's index and Seat is 255.
	Team, Seat int

	Regions []Pair

	// Attachment TagIds; zero when the slot is empty.
	ChestAttachment  uint32
	HelmetAttachment uint32
	HipAttachment    uint32
	WristAttachment  uint32
	LeftShoulder     uint32
	RightShoulder    uint32

	ArmorEmblem Emblem
	// Visor is the VisorId; VisorColor is the visor item's ColorVariant, the value that names
	// the visor item.
	Visor, VisorColor uint32
	// MythicFx holds the mythic effect's FxIds; all zero without one.
	MythicFx [4]uint32
	// CoreBase is the base permutation of the equipped core, which names the core.
	CoreBase uint32
	// Coating is the coating StyleId. Coatings with the same look share it across cores.
	Coating uint32
	// ArmorFx is the armor effect's FxId; zero without one.
	ArmorFx uint32

	// Weapons is the player's weapon table, one record per weapon the table lists (empty slots
	// left out), in the table's order; nil when it lists none.
	Weapons []Weapon

	// Nameplate is the emblem and palette of the player's nameplate (Location is zero).
	Nameplate Emblem
	Stance    uint32
}

// NoWeaponModel is the weapon model StringID of a record whose weapon wears its default model.
const NoWeaponModel = 0xffffffff

// Weapon is one record of a player's weapon table (block +0x14c, 24 records of 0x24 bytes, the
// same weapon order for every player). Library docs/research/film-weapon-handling.md section 21.
type Weapon struct {
	// Weap is the weapon's `weap` TagId (CONFIRMED).
	Weap uint32
	// Variant is the variant StringID (INFERRED; 42c9679f "default").
	Variant uint32
	// Coating is the weapon coating StringID (INFERRED).
	Coating uint32
	// Emblem is the weapon emblem's three words at +0x0c to +0x14 (INFERRED).
	Emblem [3]uint32
	// KillEffect is the kill effect's `effe` TagId (CONFIRMED).
	KillEffect uint32
	// Charm is the charm's `ocad` TagId (CONFIRMED).
	Charm uint32
	// WeaponModel is the weapon model StringID, NoWeaponModel for the default model (CONFIRMED).
	// It means something only inside its own weapon's model list: the key is (Weap, WeaponModel).
	WeaponModel uint32
}

// HasWeaponModel says whether the record names a weapon model other than the default.
func (w Weapon) HasWeaponModel() bool { return w.WeaponModel != NoWeaponModel && w.WeaponModel != 0 }

// Byte offsets from the block's region count word.
const (
	offPairs = 8
	// The block has room for 30 pairs. minRegions and maxRegions bound the count a block may
	// list: every Spartan lists its whole body, and real blocks list 22 to 26 regions, while
	// stray bytes that pass the other checks list very few or fill every slot.
	pairCapacity     = 30
	minRegions       = 16
	maxRegions       = 28
	offChest         = 248
	offHelmetAttach  = 252
	offHip           = 256
	offWrist         = 260
	offLeftShoulder  = 264
	offRightShoulder = 268
	offArmorEmblem   = 272
	offVisor         = 284
	offVisorColor    = 296
	offMythic        = 300
	offCoreBase      = 316
	offCoating       = 320
	offArmorFx       = 324
	offWeapons       = 0x14c
	weaponRecords    = 24
	weaponRecordSize = 0x24
	offNameplate     = 1840
	offStance        = 1848
	offGamertag      = 1852
	// gamertagUnits is the field's size in UTF-16 code units. A gamertag holds at most 15
	// characters, so a zero unit always ends it inside the field.
	gamertagUnits = 16
	offSlot       = 1888
	blockSize     = 1892
)

func u32(d []byte, o int) uint32 { return binary.LittleEndian.Uint32(d[o:]) }

// gamertag reads the 32-byte UTF-16LE gamertag field at o. It answers false unless the field holds
// 1 to 15 code units that can appear in a gamertag, then only zero bytes up to its end.
func gamertag(d []byte, o int) (string, bool) {
	var u []uint16
	end := false
	for i := range gamertagUnits {
		c := binary.LittleEndian.Uint16(d[o+2*i:])
		switch {
		case end:
			if c != 0 {
				return "", false
			}
		case c == 0:
			end = true
		case c < 0x20 || c == 0x7f || c >= 0xd800 && c <= 0xf8ff || c >= 0xfff0:
			// Controls, surrogates, private use and specials never appear in a gamertag; other
			// bytes that pass the region checks by chance carry them.
			return "", false
		default:
			u = append(u, c)
		}
	}
	if len(u) == 0 || !end {
		return "", false
	}
	return string(utf16.Decode(u)), true
}

// at parses the block whose region count word is at b, or answers false when the bytes there are
// not a customization block: a region count from minRegions to maxRegions, a zero word, that many
// pairs with nonzero distinct regions (a permutation may be zero), zeros in the unused pair slots,
// and a valid gamertag.
func at(d []byte, b int) (Look, bool) {
	if b < 0 || b+blockSize > len(d) {
		return Look{}, false
	}
	c := int(u32(d, b))
	if c < minRegions || c > maxRegions || u32(d, b+4) != 0 {
		return Look{}, false
	}
	pairs := make([]Pair, c)
	seen := make(map[uint32]bool, c)
	for i := range c {
		p := Pair{u32(d, b+offPairs+8*i), u32(d, b+offPairs+8*i+4)}
		if p.Region == 0 || seen[p.Region] {
			return Look{}, false
		}
		seen[p.Region] = true
		pairs[i] = p
	}
	for o := b + offPairs + 8*c; o < b+offChest; o += 4 {
		if u32(d, o) != 0 {
			return Look{}, false
		}
	}
	gt, ok := gamertag(d, b+offGamertag)
	if !ok {
		return Look{}, false
	}
	slot := u32(d, b+offSlot)
	l := Look{
		Offset: b, Gamertag: gt, Team: int(slot >> 16 & 0xff), Seat: int(slot & 0xff),
		Regions:          pairs,
		ChestAttachment:  u32(d, b+offChest),
		HelmetAttachment: u32(d, b+offHelmetAttach),
		HipAttachment:    u32(d, b+offHip),
		WristAttachment:  u32(d, b+offWrist),
		LeftShoulder:     u32(d, b+offLeftShoulder),
		RightShoulder:    u32(d, b+offRightShoulder),
		ArmorEmblem:      Emblem{u32(d, b+offArmorEmblem), u32(d, b+offArmorEmblem+4), u32(d, b+offArmorEmblem+8)},
		Visor:            u32(d, b+offVisor),
		VisorColor:       u32(d, b+offVisorColor),
		CoreBase:         u32(d, b+offCoreBase),
		Coating:          u32(d, b+offCoating),
		ArmorFx:          u32(d, b+offArmorFx),
		Nameplate:        Emblem{Theme: u32(d, b+offNameplate), Palette: u32(d, b+offNameplate+4)},
		Stance:           u32(d, b+offStance),
	}
	for i := range l.MythicFx {
		l.MythicFx[i] = u32(d, b+offMythic+4*i)
	}
	l.Weapons = weaponTable(d, b+offWeapons)
	return l, true
}

// weaponTable reads the weapon table at o, leaving out the empty slots (a zero or ffffffff weap).
func weaponTable(d []byte, o int) []Weapon {
	var out []Weapon
	for i := range weaponRecords {
		r := o + weaponRecordSize*i
		w := Weapon{
			Weap: u32(d, r), Variant: u32(d, r+0x04), Coating: u32(d, r+0x08),
			Emblem:     [3]uint32{u32(d, r+0x0c), u32(d, r+0x10), u32(d, r+0x14)},
			KillEffect: u32(d, r+0x18), Charm: u32(d, r+0x1c), WeaponModel: u32(d, r+0x20),
		}
		if w.Weap == 0 || w.Weap == 0xffffffff {
			continue
		}
		out = append(out, w)
	}
	return out
}

// Find answers every customization block in one decompressed chunk, in file order. A block that
// passes the checks is skipped over whole, so blocks never overlap.
func Find(chunk []byte) []Look {
	var out []Look
	for b := 0; b+blockSize <= len(chunk); b++ {
		if l, ok := at(chunk, b); ok {
			out = append(out, l)
			b += blockSize - 1
		}
	}
	return out
}

// Players answers one look per gamertag across a film's decompressed chunks, given in film order:
// the last block read for a gamertag wins, and the answer lists gamertags in the order they first
// appear.
func Players(chunks ...[]byte) []Look {
	index := map[string]int{}
	var out []Look
	for _, c := range chunks {
		for _, l := range Find(c) {
			if i, ok := index[l.Gamertag]; ok {
				out[i] = l
				continue
			}
			index[l.Gamertag] = len(out)
			out = append(out, l)
		}
	}
	return out
}
