// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

// firing_systems_gamefiles_test.go — every weapon's firing effect is exported with the particle
// systems the game data gives it. The S7 Sniper's cf6e9c21 (12 systems in its first LOD, the
// Library's GET /api/objects/00008594/effects) was exported with its two lights alone.

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

// TestFiringEffectSystemsFromGame — the weapons whose firing effect the schema 128 library wrote
// without a system: the S7 (00008594, cf6e9c21), 1d6cd029 (0000d526), 26a3092e (d13f3893),
// c3aef5b5 (0000b0fc), c7789529 (f705ecc1), fb6ee710 (f91d9f6a).
func TestFiringEffectSystemsFromGame(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	module := filepath.Join(root, "pc", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module")
	if _, err := os.Stat(module); err != nil {
		t.Skip(err)
	}
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Close() }()
	keys := []string{"00008594", "1d6cd029", "26a3092e", "c3aef5b5", "c7789529", "fb6ee710"}
	got, err := readShotEffects(context.Background(), a, root, module, t.TempDir(), keys)
	if err != nil {
		t.Fatal(err)
	}
	for _, k := range keys {
		w, ok := got.Weapons[k]
		if !ok {
			t.Errorf("%s: no shot", k)
			continue
		}
		e := got.Effects[w.Firing]
		t.Logf("%s firing %s: systems %d generators %d lights %d markers %v", k, w.Firing, len(e.Systems), len(e.Generators), len(e.Lights), keysOf(w.Markers))
		// d13f3893 has no particle system in the game data (its two generators draw it).
		if w.Firing != "" && len(e.Systems) == 0 && w.Firing != "d13f3893" {
			t.Errorf("%s: firing effect %s without a system", k, w.Firing)
		}
	}
}

func keysOf[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}
