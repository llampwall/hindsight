// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
//go:build gamefiles

package weaponicons

import "testing"

// TestWarpParamsFromGame pins the five `warp params[]` entries of `uihg 0000397e`
// (infinite-library docs/research/hud-warp.md section 1).
func TestWarpParamsFromGame(t *testing.T) {
	raw, err := NewTagReader().Tag(hudGlobalsTag)
	if err != nil {
		t.Fatal(err)
	}
	got, err := ReadHudWarps(raw)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]HudWarpParams{
		"34beb8f5": {Scale: [3]float64{0.36, 0.36, 0.08}, Center: [3]float64{0, 0, 0.15}, Offset: [3]float64{0, 0, 0.88}, Tess: [2]int{10, 10}, Enabled: true},
		"fe55f816": {Scale: [3]float64{0.875, 0.91, 0.71}, Center: [3]float64{0, 0, 0.15}, Offset: [3]float64{0, 0, 0.16}, Tess: [2]int{20, 20}, Descale: 0.0065, Enabled: true},
		"1ace7118": {Scale: [3]float64{0.875, 0.91, 0.71}, Center: [3]float64{0, 0, 0.15}, Offset: [3]float64{0, 0, 0.16}, Tess: [2]int{30, 30}, Enabled: true},
		"a05f60c6": {Scale: [3]float64{0.9, 1.1, 0.44}, Center: [3]float64{0, 0, 1}, Offset: [3]float64{0, 0, 1}, Tess: [2]int{30, 30}, Enabled: true},
		"e2d732b0": {Scale: [3]float64{0.98, 1, 0.44}, Center: [3]float64{0, 0, 1}, Offset: [3]float64{0, 0, 0.86}, Tess: [2]int{35, 35}, Enabled: true},
	}
	if len(got) != len(want) {
		t.Errorf("got %d entries, want %d: %+v", len(got), len(want), got)
	}
	for k, w := range want {
		if got[k] != w {
			t.Errorf("%s: got %+v, want %+v", k, got[k], w)
		}
	}
}
