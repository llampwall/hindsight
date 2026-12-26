// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// LOCAL-CHANGE (infinite-theater-3d, projectile-loops): new file.
package library

import (
	"encoding/binary"
	"testing"
)

// TestReadObjectSoundLoops: every lsnd attachment is read in record order with its marker and
// scale; an effect attachment is left out.
func TestReadObjectSoundLoops(t *testing.T) {
	root := make([]byte, weapOffAttachments+0x200)
	putBlockCount(root, weapOffAttachments, 4)
	att := make([]byte, 4*weapAttachmentSize)
	putTagRef(att, weapAttachOffType, 0x22222222, groupEffect)
	putTagRef(att, weapAttachmentSize+weapAttachOffType, 0x73d08a7c, groupSoundLoop)
	binary.LittleEndian.PutUint32(att[weapAttachmentSize+weapAttachOffMarker:], 0xaaaa0001)
	binary.LittleEndian.PutUint32(att[weapAttachmentSize+weapAttachOffPrimary:], 0xbbbb0002)
	putTagRef(att, 3*weapAttachmentSize+weapAttachOffType, 0x7fef284d, groupSoundLoop)
	binary.LittleEndian.PutUint32(att[3*weapAttachmentSize+weapAttachOffMarker:], 0xaaaa0001)
	tag := synthTag([][]byte{root, att}, synthStruct{typ: 1, target: 1, parent: 0, field: weapOffAttachments})
	got, err := ReadObjectSoundLoops(1, tag)
	if err != nil {
		t.Fatal(err)
	}
	want := []SoundLoopAttachment{{Sound: 0x73d08a7c, Marker: 0xaaaa0001, PrimaryScale: 0xbbbb0002}, {Sound: 0x7fef284d, Marker: 0xaaaa0001}}
	if len(got) != len(want) {
		t.Fatalf("got %d loops %+v, want %d", len(got), got, len(want))
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("loop %d: got %+v, want %+v", i, got[i], want[i])
		}
	}
}
