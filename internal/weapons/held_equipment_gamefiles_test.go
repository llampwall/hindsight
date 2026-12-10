// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// heldModule is the map module the held-equipment reads open (the globals come with it).
func heldModule(t *testing.T) (root, module string) {
	t.Helper()
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	return root, filepath.Join(root, "pc", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module")
}

// TestHeldGrappleFromSofaGame — the Grappleshot's pickups (273fe0eb, 8c77ffe7) are not paired by
// the energy catalog; their sofa (ec68a5d8, 8a7a9190) names l_lower_arm as the default parent
// marker of its attached Grapple Shot scenery, with no secondary marker: the device sits on the
// left lower arm whenever it is attached. The Repulsor's sofa (6845f2b3) reads knockback_attach
// through the same path. The Spartan carries l_lower_arm, and readHeldEquipment writes the grapple.
func TestHeldGrappleFromSofaGame(t *testing.T) {
	ctx := context.Background()
	root, module := heldModule(t)
	ix, err := moduleIndex(ctx, root, module)
	if err != nil {
		t.Fatal(err)
	}
	defer closeModuleIndex(ctx, ix)

	want := map[uint32]HeldEquipment{
		0x273fe0eb: {Carried: "l_lower_arm", Use: "l_lower_arm"},
		0x8c77ffe7: {Carried: "l_lower_arm", Use: "l_lower_arm"},
		0x7ca85adc: {Carried: "knockback_attach", Use: "knockback_attach"},
	}
	for pickup, w := range want {
		got, ok := readSofaHeld(ctx, ix, pickup)
		if !ok || got != w {
			t.Errorf("pickup %08x: %+v %v, want %+v", pickup, got, ok, w)
		}
	}

	markers, err := readBodyMarkers(ctx, root, module, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(markers["l_lower_arm"]) == 0 {
		t.Fatalf("the Spartan has no l_lower_arm marker")
	}
	for _, m := range markers["l_lower_arm"] {
		t.Logf("l_lower_arm: bone %s region %q perm %q p %v q %v", m.Bone, m.Region, m.Permutation, m.Position, m.Rotation)
	}

	held, err := readHeldEquipment(ctx, root, module, map[string]string{"grapple": "273fe0eb", "repulsor": "7ca85adc", "thruster": "430dda48"})
	if err != nil {
		t.Fatal(err)
	}
	if g := held["grapple"]; g != (HeldEquipment{Model: "273fe0eb", Carried: "l_lower_arm", Use: "l_lower_arm"}) {
		t.Errorf("held grapple = %+v", g)
	}
	// The Repulsor keeps the energy path's reading (unchanged by the sofa read).
	if r := held["repulsor"]; r != (HeldEquipment{Model: "7ca85adc", Carried: "equipment", Use: "knockback_attach"}) {
		t.Errorf("held repulsor = %+v", r)
	}
	t.Logf("held thruster = %+v (present %v)", held["thruster"], held["thruster"] != HeldEquipment{})
}

// TestHeldSensorHiddenUntilUseGame — the Threat Sensor's sofa a0ed8dfc parents its scenery on
// left_grip with no secondary marker and visibility behavior 1 (shown by its animation): the
// family is used at left_grip and never carried there (it drew in the first-person left hand the
// whole match while its schema-118 placement read carried left_grip).
func TestHeldSensorHiddenUntilUseGame(t *testing.T) {
	ctx := context.Background()
	root, module := heldModule(t)
	ix, err := moduleIndex(ctx, root, module)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := ix.Extract(0xa0ed8dfc)
	if err != nil {
		t.Fatal(err)
	}
	s, err := readSofaAttach(raw)
	closeModuleIndex(ctx, ix)
	if err != nil {
		t.Fatal(err)
	}
	if s.visibility != sofaVisibleByAnimation || s.secondary != 0 {
		t.Errorf("sofa a0ed8dfc: visibility %d secondary %08x, want %d and 0", s.visibility, s.secondary, sofaVisibleByAnimation)
	}
	held, err := readHeldEquipment(ctx, root, module, map[string]string{"sensor": "72199cba", "repulsor": "7ca85adc"})
	if err != nil {
		t.Fatal(err)
	}
	if h := held["sensor"]; h.Use != "left_grip" || h.Carried == "left_grip" {
		t.Errorf("held sensor = %+v, want used at left_grip and not carried there", h)
	}
	if r := held["repulsor"]; r.Carried != "knockback_attach" || r.Use != "knockback_attach" {
		t.Errorf("held repulsor = %+v, want carried and used at knockback_attach", r)
	}
	t.Logf("held sensor = %+v, repulsor = %+v", held["sensor"], held["repulsor"])
}

// TestHeldGrappleModelsGame — logs what the Grappleshot's device is drawn from: the render model
// of the sofa's attached scenery (1240bd6e) against the pickup's (273fe0eb), the markers each
// carries, and the first-person arms' l_lower_arm. Read-only, for the record.
func TestHeldGrappleModelsGame(t *testing.T) {
	ctx := context.Background()
	root, module := heldModule(t)
	ix, gm, err := openEffectModules(ctx, true, root, module)
	if err != nil {
		t.Fatal(err)
	}
	defer closeModuleIndex(ctx, ix)
	if gm == nil {
		t.Skip("library readers unavailable")
	}
	defer func() { _ = gm.Close() }()
	modes := map[string]uint32{}
	for _, o := range []struct {
		id    uint32
		group string
	}{{0x1240bd6e, "scen"}, {0x273fe0eb, "eqip"}, {0x8c77ffe7, "eqip"}, {0x547e170b, "scen"}, {0x7ca85adc, "eqip"}} {
		chain, err := gm.ObjectChain(o.id, o.group)
		if err != nil {
			t.Logf("%s %08x: %v", o.group, o.id, err)
			continue
		}
		t.Logf("%s %08x: render model %08x", o.group, o.id, chain.RenderModel)
		modes[fmt.Sprintf("%s %08x", o.group, o.id)] = chain.RenderModel
	}
	names := map[uint32]string{}
	for name, id := range spartanBodyMarkers {
		names[id] = name
	}
	names[markerGadgetAttach] = "gadget_attach(14ac4d3b)"
	for _, id := range []uint32{modes["scen 1240bd6e"], modes["eqip 273fe0eb"], 0x30fbe794, 0x00003a73} {
		if id == 0 {
			continue
		}
		raw, err := ix.Extract(id)
		if err != nil {
			t.Logf("mode %08x: %v", id, err)
			continue
		}
		nodes, _ := himap.ModeNodes(raw)
		groups, err := himap.MarqueursDuMode(raw)
		if err != nil {
			t.Logf("mode %08x markers: %v", id, err)
			continue
		}
		for _, g := range groups {
			name := names[g.Nom]
			if name == "" {
				name = fmt.Sprintf("%08x", g.Nom)
			}
			for _, in := range g.Instances {
				bone := ""
				if in.Noeud >= 0 && in.Noeud < len(nodes) {
					bone = himap.NomDuNoeud(nodes[in.Noeud].Name)
				}
				t.Logf("mode %08x marker %s: bone %s p %v q %v", id, name, bone, in.Translation, in.Rotation)
			}
		}
	}
}
