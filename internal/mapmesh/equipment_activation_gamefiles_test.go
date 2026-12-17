//go:build gamefiles

// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
package mapmesh

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

// TestEquipmentActivationClipsGameFiles: the Spartan build reads Active Camo's activation action
// (e0878928) from its eqip and bakes the rifle clip under the name the view asks for.
func TestEquipmentActivationClipsGameFiles(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	levels, err := himap.LevelsDir("pc")
	if err != nil {
		t.Skip(err)
	}
	a, err := himap.OuvreArsenal(root, filepath.Join(levels, "ctf_breaker", "ctf_breaker-rtx-new.module"))
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	ctx := context.Background()
	acts := equipmentActivations(ctx, a)
	for family, id := range acts {
		t.Logf("family %s -> %s", family, himap.NomEtiquette(id))
	}
	if acts["powerup_camo"] != 0xe0878928 {
		t.Fatalf("powerup_camo activation = %08x, want e0878928 (%d families read)", acts["powerup_camo"], len(acts))
	}
	m, err := a.ModeleAPeau(ctx, himap.ModeSpartan)
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]bool{}
	for _, c := range bodyAnimationClips(ctx, a, m.Noeuds, acts) {
		names[c.Nom] = true
	}
	n := 0
	for name := range names {
		if len(name) > 9 && name[len(name)-9:] == "#e0878928" {
			n++
			t.Logf("baked %s", name)
		}
	}
	if n < 12 || !names["combat:rifle:#e0878928"] {
		t.Errorf("combat:rifle:#e0878928 not baked (%d camo clips baked)", n)
	}
}