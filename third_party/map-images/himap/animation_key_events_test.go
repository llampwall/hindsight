// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package himap

import "testing"

// TestDecodeKeyEvents: the 4-byte member +0x10 records (type u16, frame u16) of the CTF flag's draw
// `relaxed/any/any/any/ready_initial` (jmad 34bf179a [48]: allow_sprint_interrupt on frame 25,
// allow_interruption on 28, `libtool clipkeys`), written by hand.
func TestDecodeKeyEvents(t *testing.T) {
	b := []byte{52, 0, 25, 0, 6, 0, 28, 0}
	got := decodeKeyEvents(b, 2)
	if len(got) != 2 {
		t.Fatalf("got %d events, want 2", len(got))
	}
	if got[0].Name() != "allow_sprint_interrupt" || got[0].Frame != 25 {
		t.Errorf("event 0 = %s on %d, want allow_sprint_interrupt on 25", got[0].Name(), got[0].Frame)
	}
	if got[1].Name() != "allow_interruption" || got[1].Frame != 28 {
		t.Errorf("event 1 = %s on %d, want allow_interruption on 28", got[1].Name(), got[1].Frame)
	}
	if n := (ClipKeyEvent{Type: 1}).Name(); n != "primary_keyframe" {
		t.Errorf("type 1 = %s, want primary_keyframe", n)
	}
	if n := (ClipKeyEvent{Type: 999}).Name(); n != "type 999" {
		t.Errorf("type 999 = %s", n)
	}
	if decodeKeyEvents(b[:6], 2) != nil || decodeKeyEvents(nil, 0) != nil {
		t.Error("a short or empty block must give no events")
	}
}
