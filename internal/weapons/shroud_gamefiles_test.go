// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

// shroud_gamefiles_test.go — the Shroud Screen's deployed bubble material, read from the installed
// game into the library entry the view draws. Run inside
// scripts\gamefiles-slot.ps1 take/give, one at a time.

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

func TestShroudFromGame(t *testing.T) {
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
	dir := t.TempDir()

	g, err := readShroud(context.Background(), a, root, module, dir)
	if err != nil || g == nil {
		t.Fatalf("shroud: %+v, %v", g, err)
	}
	if g.Material != "c3214bb8" || g.Shader != "5137930f" {
		t.Errorf("identity: material %s shader %s", g.Material, g.Shader)
	}
	// shroud-screen.md section 3.1's live static values.
	if g.ACThreshold != 0.3 || g.Contrast != 70 || g.DissolvePow != 0.4 {
		t.Errorf("ac_threshold %v contrast %v dissolvePow %v, want 0.3 70 0.4", g.ACThreshold, g.Contrast, g.DissolvePow)
	}
	if g.FresnelAlphaExponent != 1.5 || g.FresnelIntensity != 15 {
		t.Errorf("fresnel exponent %v intensity %v, want 1.5 15", g.FresnelAlphaExponent, g.FresnelIntensity)
	}
	if g.AlphaEdgeSteepness != 4 || g.AlphaEdgePow != 4 {
		t.Errorf("alpha edge steepness %v pow %v, want 4 4", g.AlphaEdgeSteepness, g.AlphaEdgePow)
	}
	if g.DissolveInput != shroudDissolveInput {
		t.Errorf("dissolveInput %#x, want %#x", g.DissolveInput, shroudDissolveInput)
	}
	// Section 2.2: DissolveTexture samples bitm 215a8ad8, DissolveTexture2 samples bitm 13dc0fcc.
	if g.Dissolve.File == "" || g.Dissolve2.File == "" {
		t.Errorf("dissolve textures: %+v / %+v", g.Dissolve, g.Dissolve2)
	}
	for _, tx := range []ShroudTexture{g.MidMask, g.MidPattern, g.BGMask, g.FGMask, g.FGPattern, g.MidPatternB,
		g.FadeTexture, g.Dissolve, g.Dissolve2, g.LinesTexture, g.LinesMask, g.WorldPosDist} {
		if tx.File == "" {
			t.Errorf("missing texture file for a bound slot: %+v", tx)
			continue
		}
		if _, err := os.Stat(filepath.Join(dir, tx.File)); err != nil {
			t.Errorf("%s: %v", tx.File, err)
		}
	}
	if len(g.Functions) != 12 {
		t.Errorf("functions: %d, want 12", len(g.Functions))
	}
	// Addendum A.3: bloc 26b5e988 blk6+0x08 = 0.25 (INFERRED seconds).
	if g.FormationSeconds < 0.2499 || g.FormationSeconds > 0.2501 {
		t.Errorf("formationSeconds = %v, want 0.25", g.FormationSeconds)
	}
	// Addendum B: the deploy burst (effe 6e724bd2) carries the hex-panel shell (prt3 e66f1245,
	// shdv 84b96a4d, ProgramRadial) and its bubble-sized companion mesh (shdv 83b64e1a,
	// ProgramSprite). The effect (effe 6e724bd2) also carries other materials this fork already
	// lays out from their declared parameters (e2ec040c, b8c2d808, 06f7d457, dd100af8: the derived-
	// layout fallback, not new to this change) and one it structurally cannot (e5202c36, logged and
	// skipped, shroud-screen.md Addendum B.2): this test only asserts the shell shader itself.
	if g.ShellEffect == nil || len(g.ShellEffect.Systems) == 0 {
		t.Fatalf("shell effect: %+v", g.ShellEffect)
	}
	if g.ShellEffect.Effect != "6e724bd2" {
		t.Errorf("shell effect id %q, want 6e724bd2", g.ShellEffect.Effect)
	}
	var sawShell bool
	for _, s := range g.ShellEffect.Systems {
		if s.Render.Shader == "84b96a4d" {
			sawShell = true
			if s.Render.Program != "radial" {
				t.Errorf("84b96a4d program %q, want radial", s.Render.Program)
			}
		}
	}
	if !sawShell {
		t.Error("shell effect: no system on shader 84b96a4d (the hex-panel shell)")
	}
}
