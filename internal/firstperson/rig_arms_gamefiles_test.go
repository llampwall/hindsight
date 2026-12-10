// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package firstperson

import (
	"context"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestRigArmsKeptRaw: a first-person rig's arm materials are in its mesh's keep list
// (SurfacesBrutesDe), read and after the memo's export copy, so PaintableGLB never marks them
// rigWeapon and the viewer can hide the built-in arms under the player's arm pieces (Jordan's
// prosthetic forearms, 2026-12-03: the schema-17 library marked all of them weapon).
func TestRigArmsKeptRaw(t *testing.T) {
	ctx := context.Background()
	a := fpArsenal(t)
	weapons, _ := a.ArmesPremierePersonne()
	if len(weapons) == 0 {
		t.Skip("no weapons")
	}
	s := weapons[0]
	r, err := a.RigPremierePersonne(ctx, s.Arme, nil)
	if err != nil {
		t.Skip(err)
	}
	const defaultArm = 0x0b162dfe // the default armor's arm material (bras.json default piece)
	keep := r.Modele.Maillage.SurfacesBrutesDe
	used := map[uint32]bool{}
	for id := range r.Modele.Maillage.Structure.Indices {
		used[id] = true
	}
	t.Logf("read: keep=%d used=%d armUsed=%v armKept=%v", len(keep), len(used), used[defaultArm], keep[defaultArm])
	if !keep[defaultArm] {
		t.Errorf("read: the default arm material %08x is not in the keep list", defaultArm)
	}
	again, err := a.RigPremierePersonne(ctx, s.Arme, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("second read: keep=%d armKept=%v", len(again.Modele.Maillage.SurfacesBrutesDe), again.Modele.Maillage.SurfacesBrutesDe[defaultArm])
	if !again.Modele.Maillage.SurfacesBrutesDe[defaultArm] {
		t.Errorf("second read: the default arm material %08x is not in the keep list", defaultArm)
	}
	memo := &rigMemo{entry: map[cleFull]*rigInFlight{}}
	modeleID, err := a.ModeleArmePremierePersonne(ctx, s)
	if err != nil {
		t.Fatal(err)
	}
	shared, err := memo.get(rigKey{mode: s.Mode, graphe: s.Graphe, modele: modeleID}, func() (*himap.RigPremierePersonne, error) {
		return a.RigPremierePersonne(ctx, s.Arme, nil)
	})
	if err != nil {
		t.Fatal(err)
	}
	clone := shared.Modele.ClonePourExport()
	t.Logf("memo clone: keep=%d armKept=%v", len(clone.Maillage.SurfacesBrutesDe), clone.Maillage.SurfacesBrutesDe[defaultArm])
	if !clone.Maillage.SurfacesBrutesDe[defaultArm] {
		t.Errorf("memo clone: the default arm material %08x is not in the keep list", defaultArm)
	}
}
