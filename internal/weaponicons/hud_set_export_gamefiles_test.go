// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weaponicons

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

// TestHudSetForPaint writes the HUD set the offline HUD painter reads (tools/hud-paint.mjs,
// docs/hud-paint.md): reticle-screens.json with every bitmap it names (the reticle and scope
// screens, the weapon corner's layout record and atlases, the HUD warps) and the HUD fonts, built
// from the install by the same code the app's HUD set build runs. It only writes: the content checks
// live in TestReticleScreensFromGame. The folder is HUD_SET_OUT, else web/test-output/hud-set
// (gitignored: the files are game-derived and never committed).
func TestHudSetForPaint(t *testing.T) {
	out := os.Getenv("HUD_SET_OUT")
	if out == "" {
		out = filepath.Join("..", "..", "web", "test-output", "hud-set")
	}
	if err := os.MkdirAll(out, 0o755); err != nil {
		t.Fatal(err)
	}
	ix := buildIndex("")
	n, bytes, err := buildReticleScreens(context.Background(), ix, out)
	if err != nil {
		t.Fatalf("reticle screens: %v", err)
	}
	fw, ft, err := buildHudFonts(context.Background(), ix, out)
	if err != nil {
		t.Fatalf("hud fonts: %v", err)
	}
	abs, _ := filepath.Abs(out)
	t.Logf("HUD set at %s: %d files (%d bytes), fonts %d (%d bytes)", abs, n, bytes, fw, ft)
}
