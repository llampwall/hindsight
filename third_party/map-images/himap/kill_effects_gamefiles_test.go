//go:build gamefiles

// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// LOCAL-CHANGE (infinite-theater-3d): new file, the check of kill_effects.go.

package himap

import (
	"fmt"
	"path/filepath"
	"testing"
)

// TestKillEffectsCheck reads the customization globals' kill effects: the Library counted 33
// records (docs/SOLVED.md "Kill Effect decoded"), and the three kill effects match 343ac86b's film
// names (`about` 299292e8, 55cb821a, a6189f16: group effe, referenced by 1 ocgd) are among them.
func TestKillEffectsCheck(t *testing.T) {
	racine, err := DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	levels, err := LevelsDir("pc")
	if err != nil {
		t.Skip(err)
	}
	a, err := OuvreArsenal(racine, filepath.Join(levels, "sgh_blueprint", "sgh_blueprint-rtx-new.module"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Close() }()
	ids, err := a.EffetsDeMort()
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("%d kill effects", len(ids))
	if len(ids) < 30 || len(ids) > 33 {
		t.Errorf("kill effects = %d, want the Library's 33 records (fewer when ids repeat)", len(ids))
	}
	have := map[string]bool{}
	for _, id := range ids {
		have[fmt.Sprintf("%08x", id)] = true
	}
	for _, want := range []string{"299292e8", "55cb821a", "a6189f16"} {
		if !have[want] {
			t.Errorf("kill effect %s missing", want)
		}
	}
}
