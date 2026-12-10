// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

// sight_gamefiles_test.go — each weapon's zoom from its sight, read from the installed game and
// checked against the infinite-library's TestScopeChain table (docs/research/scope-zoom.md,
// "Per weapon", commit dcb8ea0f).

import (
	"math"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

func TestSightZoomFromGame(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	module := filepath.Join(root, "pc", "levels", "multi", "ctf_aquarius", "ctf_aquarius-rtx-new.module")
	if _, err := os.Stat(module); err != nil {
		t.Skip(err)
	}
	paths, err := himap.GeometrySearchPathMonde(root, module)
	if err != nil {
		t.Fatal(err)
	}
	ix, err := himap.NewModuleIndex(paths...)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = ix.Close() }()
	for _, w := range []struct {
		name, key, west, screen string
		mags, levelSec          []float64
		in, out, fov            float64
		hide                    bool
	}{
		{"Shock Rifle", "1a22fee6", "787b7a8e", "3cbf72d9", []float64{3}, []float64{0}, 0.1, 0.1, 0, true},
		{"S7", "0a1992bc", "0040d6f6", "9ff17183", []float64{5, 10}, []float64{0, 0.5}, 0.1, 0.1, 0.65, true},
		{"BR75", "2b1824d5", "00395385", "a5bbf481", []float64{2.5}, []float64{0}, 0.1, 0.1, 0.65, true},
		{"Commando", "608c5b19", "f0ff46dd", "0cebbdc9", []float64{2}, []float64{0}, 0.1, 0.1, 0.65, true},
		{"Skewer", "0d20c469", "e1b3b538", "87ba81a2", []float64{3, 5}, nil, 0.1, 0.1, 0, true},
		{"Stalker", "2cf2bfd1", "d201c85a", "c52fe01c", []float64{3, 6}, []float64{0.2, 0.2}, 0.1, 0.1, 0, true},
		{"Bandit 6acdc44d", "6acdc44d", "9b219167", "7fab055c", []float64{1.6}, nil, 0, 0, 0, true},
		{"Vestige Carbine", "3e070217", "132bc734", "e98499a5", []float64{2}, nil, 0.1, 0.1, 0, true},
		{"Bandit 2fb21c87", "2fb21c87", "a0d560a8", "148ef8dc", []float64{1.4}, nil, 0, 0, 0, false},
	} {
		r, err := reticleRangeOfKey(ix, w.key)
		if err != nil {
			t.Errorf("%s %s: %v", w.name, w.key, err)
			continue
		}
		t.Logf("%s %s: mags %v zoomed %v sight %+v", w.name, w.key, r.Magnifications, r.Zoomed, r.Sight)
		near := func(a, b float64) bool { return math.Abs(a-b) < 1e-3 }
		if r.Sight == nil || r.Sight.West != w.west || r.Sight.Screen != w.screen {
			t.Errorf("%s: sight %+v, want west %s screen %s", w.name, r.Sight, w.west, w.screen)
			continue
		}
		if !slices.EqualFunc(r.Magnifications, w.mags, near) {
			t.Errorf("%s: mags %v, want %v", w.name, r.Magnifications, w.mags)
		}
		if w.levelSec != nil && !slices.EqualFunc(r.Sight.LevelSeconds, w.levelSec, near) {
			t.Errorf("%s: level seconds %v, want %v", w.name, r.Sight.LevelSeconds, w.levelSec)
		}
		if w.in > 0 && (!near(r.Sight.AdsIn, w.in) || !near(r.Sight.AdsOut, w.out) || !near(r.Sight.FovScale, w.fov)) {
			t.Errorf("%s: ads %g/%g fov %g, want %g/%g %g", w.name, r.Sight.AdsIn, r.Sight.AdsOut, r.Sight.FovScale, w.in, w.out, w.fov)
		}
		if r.Sight.HideWeapon != w.hide {
			t.Errorf("%s: hide weapon in ADS %v, want %v", w.name, r.Sight.HideWeapon, w.hide)
		}
	}
}
