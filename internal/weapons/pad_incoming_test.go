// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestPadIncomingOf: the pair keeps the effects that decode, reads fx_root on the pad device, and is
// nil when neither decodes.
func TestPadIncomingOf(t *testing.T) {
	m := himap.TransformeIdentite()
	m.Trans = [3]float64{0, 0, 0.25}
	markers := func(tag, name uint32) (himap.Transforme, bool) {
		if tag != weaponPadDevice || name != padEffectMarker {
			return himap.Transforme{}, false
		}
		return m, true
	}
	got := padIncomingOf(func(hex string) bool { return hex == "a20750b2" }, markers)
	if got == nil || got.Power != "a20750b2" || got.Other != "" || !got.MarkerFound || got.Frame.Origin != [3]float64{0, 0, 0.25} {
		t.Fatalf("padIncomingOf = %+v", got)
	}
	if got.Frame.X != [3]float64{1, 0, 0} || got.Frame.Z != [3]float64{0, 0, 1} {
		t.Fatalf("frame axes = %+v", got.Frame)
	}
	if padIncomingOf(func(string) bool { return false }, markers) != nil {
		t.Fatal("no decodable effect: want nil")
	}
}
