// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package library

import (
	"encoding/binary"
	"testing"
)

// TestReadWeaponChargeSound: the charge sound is the looping sound attached with primary_charged; a
// loop on another scale and an effect on this one are not it.
func TestReadWeaponChargeSound(t *testing.T) {
	if got := HashName("primary_charged"); got != ChargeScale {
		t.Fatalf("primary_charged hashes to %08x", got)
	}
	root := make([]byte, weapOffAttachments+0x200)
	putBlockCount(root, weapOffAttachments, 3)
	att := make([]byte, 3*weapAttachmentSize)
	putTagRef(att, weapAttachOffType, 0x11111111, groupSoundLoop)
	putTagRef(att, weapAttachmentSize+weapAttachOffType, 0x22222222, groupEffect)
	binary.LittleEndian.PutUint32(att[weapAttachmentSize+weapAttachOffPrimary:], ChargeScale)
	putTagRef(att, 2*weapAttachmentSize+weapAttachOffType, 0x61056194, groupSoundLoop)
	tag := synthTag([][]byte{root, att}, synthStruct{typ: 1, target: 1, parent: 0, field: weapOffAttachments})
	if got, err := ReadWeaponChargeSound(1, tag); err != nil || got != 0 {
		t.Fatalf("no loop on the scale: got %08x, %v", got, err)
	}
	binary.LittleEndian.PutUint32(att[2*weapAttachmentSize+weapAttachOffPrimary:], ChargeScale)
	tag = synthTag([][]byte{root, att}, synthStruct{typ: 1, target: 1, parent: 0, field: weapOffAttachments})
	if got, err := ReadWeaponChargeSound(1, tag); err != nil || got != 0x61056194 {
		t.Fatalf("got %08x, %v; want 61056194", got, err)
	}
}
