// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// LOCAL-CHANGE (infinite-theater-3d, projectile-loops): new file. The looping sounds an object
// attaches: the records of the shared object base's attachments block (root +0x248, 208-byte
// records) whose type (+0x04) is an `lsnd`, with the marker (+0xc0) and the primary scale (+0xc8),
// the layout ReadWeaponChargeSound and PlacedObjectEffects read. CONFIRMED by the Library's tag read
// (2026-12-25): the SPNKr's rocket proj 267e2ad4 (and 368ea9f2) attaches lsnd 73d08a7c and 7fef284d
// (entries 1 and 3, marker audio1, scale alive); the Plasma Grenade's four projectiles attach lsnd
// f6b7cc8d (entry 1, no scale).
package library

import "fmt"

// SoundLoopAttachment is one looping sound an object attaches: the sound tag, the marker it plays
// at and the primary scale function (StringIDs; 0 when the record names none).
type SoundLoopAttachment struct {
	Sound        uint32
	Marker       uint32
	PrimaryScale uint32
}

// ReadObjectSoundLoops returns, in record order, every attachment of the decompressed object tag
// `tag` (GlobalID id, any object group: proj, weap, ...) whose type is a looping sound.
func ReadObjectSoundLoops(id uint32, tag []byte) ([]SoundLoopAttachment, error) {
	n, err := newTagNavigator(tag)
	if err != nil {
		return nil, fmt.Errorf("library: object %08x: %w", id, err)
	}
	r, err := n.root()
	if err != nil {
		return nil, fmt.Errorf("library: object %08x: %w", id, err)
	}
	if size := len(n.bytes(r)); size < weapOffAttachments+weapAttachmentSize {
		return nil, fmt.Errorf("library: object %08x: root of %d bytes, too short for the shared object base", id, size)
	}
	att, na, err := n.records(r, weapOffAttachments, weapAttachmentSize)
	if err != nil {
		return nil, fmt.Errorf("library: object %08x attachments: %w", id, err)
	}
	var out []SoundLoopAttachment
	for k := 0; k < na; k++ {
		o := k * weapAttachmentSize
		s, g := tagRef(att, o+weapAttachOffType)
		if s == 0 || g != groupSoundLoop {
			continue
		}
		out = append(out, SoundLoopAttachment{Sound: s, Marker: uint32(u32(att, o+weapAttachOffMarker)), PrimaryScale: uint32(u32(att, o+weapAttachOffPrimary))})
	}
	return out, nil
}
