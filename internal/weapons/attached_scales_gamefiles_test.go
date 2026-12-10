// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

// attached_scales_gamefiles_test.go — every weapon projectile's, grenade projectile's and grenade
// equipment's attachment scales, read from the installed game. IT3D_SCALES_DUMP=<file> writes the
// table there (the view's functionValue then says what each scale resolves to).

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

func TestAttachedScalesFromGame(t *testing.T) {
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
	t.Cleanup(func() { _ = a.Close() })
	keys := []string{shockKey}
	if raw, err := os.ReadFile(os.Getenv("IT3D_WEAPON_INDEX")); err == nil {
		var idx struct {
			Weapons []string `json:"weapons"`
		}
		if json.Unmarshal(raw, &idx) == nil && len(idx.Weapons) > 0 {
			keys = idx.Weapons
		}
	}
	tab, err := readShotEffects(t.Context(), a, root, module, t.TempDir(), keys)
	if err != nil {
		t.Fatal(err)
	}
	w := tab.Weapons[shockKey]
	if w.FlightScales == nil || len(w.FlightScales.Effects) == 0 || w.FlightScales.Effects[0].Effect != "9f69be2d" {
		t.Errorf("shock rifle projectile attachment scales %+v", w.FlightScales)
	}
	if out := os.Getenv("IT3D_SCALES_DUMP"); out != "" {
		b, err := json.Marshal(tab)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(out, b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
}
