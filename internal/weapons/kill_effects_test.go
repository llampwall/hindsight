// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import "testing"

func TestKillEffectClassAddsTheCatalogOnce(t *testing.T) {
	got := KillEffectClass([]uint32{0x5b137ece, 0x299292e8})
	if len(got) != 40 || got[0] != 0x5b137ece || got[1] != 0x299292e8 {
		t.Fatalf("class: %d ids, first %08x %08x; want the 2 listed first, then the 38 other catalog items", len(got), got[0], got[1])
	}
	have := map[uint32]bool{}
	for _, id := range got {
		if have[id] {
			t.Fatalf("%08x twice", id)
		}
		have[id] = true
	}
	for _, id := range []uint32{0x66295a3c, 0x9a449882} {
		if !have[id] {
			t.Errorf("%08x (a 2024 HCS kill effect with no ocgd record) missing", id)
		}
	}
}
