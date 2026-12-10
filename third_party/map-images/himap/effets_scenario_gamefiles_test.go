//go:build gamefiles

// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package himap

import (
	"math"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

// TestEffetsScenarioRecharge: Recharge's scenario places the Dam pool's effect 52dcca45 and
// 6d4e3b65 in the pit, and b1f7ea04 at the three ceiling fixtures (infinite-library
// dam-pool-film.md). It logs the 52dcca45 record's first 0x40 bytes as floats, to check the
// orientation field.
func TestEffetsScenarioRecharge(t *testing.T) {
	levels, err := LevelsDir("pc")
	if err != nil {
		t.Skip(err)
	}
	chemin := filepath.Join(levels, "sgh_blueprint", "sgh_blueprint-rtx-new.module")
	effets, err := LitEffetsScenario(chemin)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("%d placed effects", len(effets))
	near := func(p [3]float64, x, y, z float64) bool {
		return math.Abs(p[0]-x) < 0.01 && math.Abs(p[1]-y) < 0.01 && math.Abs(p[2]-z) < 0.01
	}
	// Both references of these records name the same effect.
	var pool, jet, fixtures int
	for _, e := range effets {
		id := e.Effets[0]
		switch {
		case id == 0x52dcca45 && near(e.Position, 8.448, -5.168, 1.734):
			pool++
			t.Logf("52dcca45 at %v, orientation %v, refs %08x", e.Position, e.Orientation, e.Effets)
		case id == 0x6d4e3b65 && near(e.Position, 8.487, -5.232, 2.206):
			jet++
			t.Logf("6d4e3b65 at %v, orientation %v", e.Position, e.Orientation)
		case id == 0xb1f7ea04 && (near(e.Position, 8.29, -2.68, 5.59) || near(e.Position, 11.00, -5.49, 5.58) || near(e.Position, 8.81, -7.86, 5.59)):
			fixtures++
		}
	}
	if pool != 1 || jet != 1 || fixtures != 3 {
		t.Fatalf("52dcca45 %d, 6d4e3b65 %d, b1f7ea04 in the pit %d (want 1, 1, 3)", pool, jet, fixtures)
	}

	// The raw record, for the orientation check.
	m, err := himodule.Open(chemin)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = m.Close() }()
	ti, err := tagDeEntree(m, m.Files(groupeScenario)[0])
	if err != nil {
		t.Fatal(err)
	}
	abs, n, err := blocEffetsScenario(ti)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < n; i++ {
		o := abs + i*effetTaille
		if idReference(ti.tag, o+effetOffReference1) != 0x52dcca45 && idReference(ti.tag, o+effetOffReference2) != 0x52dcca45 {
			continue
		}
		for k := 0; k < 0x40; k += 4 {
			t.Logf("+%#02x  %08x  %g", k, uint32(u32(ti.tag, o+k)), f32(ti.tag, o+k))
		}
	}
}
