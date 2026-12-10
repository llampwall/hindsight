// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

import (
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestUncompressedSpriteArrayFromGame pins a weapon whose firing effect samples an uncompressed
// texture array: the Skewer (0d20c469) and its 112e6ca9 sprites (512x512x4 b8g8r8a8_unorm). The
// layer reader refused uncompressed arrays ("unsupported bitmap format : 11") and the weapon was
// left out of the shot table, with nine others on the same bitmap.
func TestUncompressedSpriteArrayFromGame(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	module := filepath.Join(root, "pc", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module")
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = a.Close() })
	tab, err := readShotEffects(t.Context(), a, root, module, t.TempDir(), []string{"0d20c469"})
	if err != nil {
		t.Fatal(err)
	}
	w, ok := tab.Weapons["0d20c469"]
	if !ok {
		t.Fatal("the Skewer is not in the shot table")
	}
	t.Logf("skewer firing %s impact %s", w.Firing, w.Impact)
}
