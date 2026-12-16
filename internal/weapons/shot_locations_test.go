// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"slices"
	"testing"
)

// The BR75's firing effect 54e44bf4: its third-person systems emit at 4372ce4c, ee18be86 and
// 7da24021, each location asked for once.
func TestSystemLocationsEachOnce(t *testing.T) {
	got := systemLocations([]IdleSystem{
		{Location: "ee18be86"}, {Location: "4372ce4c"}, {Location: "ee18be86"}, {Location: "7da24021"}, {Location: "not-hex"},
	})
	want := []uint32{0xee18be86, 0x4372ce4c, 0x7da24021}
	if !slices.Equal(got, want) {
		t.Fatalf("systemLocations = %x, want %x", got, want)
	}
}
