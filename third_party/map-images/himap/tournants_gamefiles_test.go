// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package himap

// LOCAL-CHANGE (onyx): new file.

import (
	"context"
	"math"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

// TestTurbineRechargeGamefiles: Recharge's Whirlpool Dam turbine (mach 7784cd68) resolves through
// the scenario path to two turning fans, b_fan_01 at 720 deg/s and b_fan_02 at 360 deg/s about
// Halo up (infinite-library recharge-turbine.md), each posed as its own mobile. Measured
// 2026-11-29: 720.000 and 360.000, pivots on the hub at z 7.05 and 7.92, 6,808 vertices per fan,
// 2,985 left static.
func TestTurbineRechargeGamefiles(t *testing.T) {
	racine, err := DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	mod := filepath.Join(racine, "pc", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module")
	geo, _ := GeometrySearchPathMonde(racine, mod)
	idx, err := NewModuleIndex(geo...)
	if err != nil {
		t.Fatal(err)
	}
	defer idx.Close()
	m, err := himodule.Open(mod)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = m.Close() }()
	placements, err := LitPlacementsScenario(m)
	if err != nil {
		t.Fatal(err)
	}
	var p *PlacementScenario
	for i := range placements {
		if placements[i].Tag == 0x7784cd68 {
			p = &placements[i]
		}
	}
	if p == nil {
		t.Fatal("turbine 7784cd68 not placed")
	}
	t.Logf("turbine at %v, multiplayer data %v", p.Position, p.DonneesMultiJoueur)
	mp := modeleDuPlacement(context.Background(), idx, p.Tag, p.Variante)
	if mp == nil || mp.tournant == nil {
		t.Fatalf("turbine: model %v, turning parts missing", mp != nil)
	}
	monde := &MaillageMonde{}
	monde.poseTournant(mp, *p)
	vitesses := map[string]float64{}
	for _, mb := range monde.Mobiles {
		tr := mb.Tour
		v := (tr.Angles[len(tr.Angles)-1] - tr.Angles[0]) / tr.Periode * 180 / math.Pi
		vitesses[tr.Os] = v
		t.Logf("%s %s: %.3f deg/s over %.3f s (%d keys), pivot %v axis %v, %d vertices", mb.Nom, tr.Os, v, tr.Periode, len(tr.Temps), tr.Pivot, tr.Axe, len(mb.Groupe.Sommets)/3)
		if math.Abs(tr.Axe[2]) < 0.999 {
			t.Errorf("%s: axis %v, want Halo up", tr.Os, tr.Axe)
		}
	}
	t.Logf("static part: %d vertices", len(monde.Structure.Sommets)/3)
	// The fan bones' names are not in the vocabularies (the Library found them by hashing
	// candidates), so the two are told apart by speed.
	var lent, rapide int
	for _, v := range vitesses {
		switch {
		case math.Abs(v-360) < 0.5:
			lent++
		case math.Abs(v-720) < 0.5:
			rapide++
		}
	}
	if len(vitesses) != 2 || lent != 1 || rapide != 1 {
		t.Errorf("speeds %v, want one fan at 720 and one at 360 deg/s", vitesses)
	}
}

// TestRotorRechargeGamefiles: Recharge's bottom-mid rotor (mach 7adcd834, behind the window frame
// at y -5.40) has no Rani; its "device_position" clip (00a16819) comes from jmad 8dcd2073, the
// parent of its model's graph 27f4e4b4. Measured 2026-12-10: three bones, each 9,360 deg over
// 1,350 frames at 30 fps (208 deg/s), about Halo y, the rotor's long axis (y -12.71 to -5.40).
func TestRotorRechargeGamefiles(t *testing.T) {
	racine, err := DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	mod := filepath.Join(racine, "pc", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module")
	geo, _ := GeometrySearchPathMonde(racine, mod)
	idx, err := NewModuleIndex(geo...)
	if err != nil {
		t.Fatal(err)
	}
	defer idx.Close()
	m, err := himodule.Open(mod)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = m.Close() }()
	placements, err := LitPlacementsScenario(m)
	if err != nil {
		t.Fatal(err)
	}
	var p *PlacementScenario
	for i := range placements {
		if placements[i].Tag == 0x7adcd834 {
			p = &placements[i]
		}
	}
	if p == nil {
		t.Fatal("rotor 7adcd834 not placed")
	}
	mp := modeleDuPlacement(context.Background(), idx, p.Tag, p.Variante)
	if mp == nil || mp.tournant == nil {
		t.Fatalf("rotor: model %v, turning parts missing", mp != nil)
	}
	if mp.tournant.graphe != 0x8dcd2073 {
		t.Errorf("graph %08x, want 8dcd2073", mp.tournant.graphe)
	}
	monde := &MaillageMonde{}
	monde.poseTournant(mp, *p)
	if len(monde.Mobiles) != 3 {
		t.Errorf("%d turning parts, want 3", len(monde.Mobiles))
	}
	for _, mb := range monde.Mobiles {
		tr := mb.Tour
		v := (tr.Angles[len(tr.Angles)-1] - tr.Angles[0]) / tr.Periode * 180 / math.Pi
		t.Logf("%s %s: %.3f deg/s over %.3f s (%d keys), pivot %v axis %v, %d vertices", mb.Nom, tr.Os, v, tr.Periode, len(tr.Temps), tr.Pivot, tr.Axe, len(mb.Groupe.Sommets)/3)
		if math.Abs(v-208) > 0.5 || math.Abs(tr.Periode-45) > 1e-6 {
			t.Errorf("%s: %.3f deg/s over %.3f s, want 208 over 45", tr.Os, v, tr.Periode)
		}
		if math.Abs(tr.Axe[1]) < 0.999 {
			t.Errorf("%s: axis %v, want Halo y", tr.Os, tr.Axe)
		}
	}
	t.Logf("static part: %d vertices", len(monde.Structure.Sommets)/3)
}
