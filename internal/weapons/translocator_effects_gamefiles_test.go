// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestTranslocatorEffectsFromGame pins the Quantum Translocator's read (translocator_effects.go):
// the carried eqip a1344fc2's block names anchor bloc 8d85ecff, whose attachments 6f791d23 and
// c225d16f sit at marker c510bc96 (0.5 u above the anchor's origin); the anchor initiate teleport
// effect c0a24219 at marker 794a44d7, the owner complete teleport effect 3649792e and the active effect
// 86f92e61 draw; the owner initiate effect daae8d7e (a screen effect, a lens flare and a sound) does not.
func TestTranslocatorEffectsFromGame(t *testing.T) {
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
	tab, err := readShotEffects(t.Context(), a, root, module, t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	tl := tab.Translocator
	if tl == nil {
		t.Fatal("no translocator read")
	}
	// The active effect's markers on the Spartan body: fx_root on b_pelvis, fx_leg on the four leg
	// bones (decoder: 9e243f89 is murmur3("fx_leg")).
	markers, err := readBodyMarkers(t.Context(), root, module, nil)
	if err != nil {
		t.Fatal(err)
	}
	if fr := markers["fx_root"]; len(fr) != 1 || fr[0].Bone != "b_pelvis" {
		t.Errorf("fx_root %+v, want one instance on b_pelvis", fr)
	}
	var legs []string
	for _, m := range markers["fx_leg"] {
		legs = append(legs, m.Bone)
	}
	sort.Strings(legs)
	if strings.Join(legs, " ") != "b_l_calf b_l_thigh b_r_calf b_r_thigh" {
		t.Errorf("fx_leg bones %v", legs)
	}
	t.Logf("fx_root %+v fx_leg %+v", markers["fx_root"], markers["fx_leg"])
	if tl.ActiveLocations["54b94882"] != "fx_root" || tl.ActiveLocations["9e243f89"] != "fx_leg" || len(tl.ActiveLocations) != 2 {
		t.Errorf("active locations %v, want replace -> fx_root, 9e243f89 -> fx_leg", tl.ActiveLocations)
	}
	t.Logf("%+v", *tl)
	if tl.Anchor != "8d85ecff" || tl.AnchorModel != "82d04d34" {
		t.Errorf("anchor %s model %s, want 8d85ecff 82d04d34", tl.Anchor, tl.AnchorModel)
	}
	if len(tl.AnchorEffects) != 2 || tl.AnchorEffects[0].Effect != "6f791d23" || tl.AnchorEffects[1].Effect != "c225d16f" {
		t.Errorf("anchor effects %+v", tl.AnchorEffects)
	}
	if m, ok := tl.AnchorMarkers["c510bc96"]; !ok || m[1] < 0.49 || m[1] > 0.51 {
		t.Errorf("anchor attachment marker %v (%v)", m, ok)
	}
	if _, ok := tl.AnchorMarkers["794a44d7"]; !ok || tl.AnchorInitiateMarker != "794a44d7" {
		t.Errorf("anchor initiate marker %q missing", tl.AnchorInitiateMarker)
	}
	for role, want := range map[string]string{"anchorInitiateTeleport": "c0a24219", "ownerCompleteTeleport": "3649792e", "active": "86f92e61"} {
		if tl.Roles[role] != want {
			t.Errorf("role %s = %q, want %s", role, tl.Roles[role], want)
		}
		if _, ok := tab.Effects[want]; !ok {
			t.Errorf("effect %s not in the table", want)
		}
	}
	if _, ok := tl.Roles["ownerInitiateTeleport"]; ok {
		t.Errorf("owner initiate teleport (no drawable part) kept")
	}
	if tl.Roles["ready"] != "6556d75e" || tl.ReadyMarker != "c510bc96" || tl.ReadySound != "21f887fe" {
		t.Errorf("ready effect %q marker %s sound %s", tl.Roles["ready"], tl.ReadyMarker, tl.ReadySound)
	}
	if tl.ActivationTime != 0.6 || tl.Warmup != 0.2 || tl.Cooldown != 3 {
		t.Errorf("times %g %g %g, want 0.6 0.2 3", tl.ActivationTime, tl.Warmup, tl.Cooldown)
	}
	// The markers' frames: the anchor's fx_root turned about the model's up (GLB y), its
	// damage_location's x turned up (about GLB z), the Spartan's fx_root within 1.3 degrees of its model.
	if q := tl.AnchorMarkerRotations["c510bc96"]; q[1] < 0.70 || q[3] < 0.70 {
		t.Errorf("anchor fx_root rotation %v", q)
	}
	if q := tl.AnchorMarkerRotations["794a44d7"]; q[2] < 0.70 || q[3] < 0.70 {
		t.Errorf("anchor damage_location rotation %v", q)
	}
	if q := tl.OwnerMarkerRotation; q == nil || q[3] < 0.999 {
		t.Errorf("owner fx_root rotation %v", q)
	}
	// The carrier shell: efge e55a25f8 of the active effect, shader f8c345aa, additive, its three
	// textures (06fda633, 0349ff8d, 2347623f) and its constants by name (infinite-library translocator.md).
	sh := tl.ActiveShell
	if sh == nil {
		t.Fatal("no active shell")
	}
	sb, _ := json.Marshal(sh)
	t.Logf("active shell: %s", sb)
	if sh.Generator != "e55a25f8" || sh.Shader != "f8c345aa" || sh.Blend != 9 || len(sh.Textures) != 3 {
		t.Errorf("shell %s shader %s blend %d textures %d", sh.Generator, sh.Shader, sh.Blend, len(sh.Textures))
	}
	if v := sh.Floats["strobeBrightness"]; len(v) != 1 || v[0] != 400 {
		t.Errorf("strobeBrightness %v, want 400", v)
	}
	if v := sh.Floats["glitchLinesTexture_texture_transform"]; len(v) != 4 || v[0] != 8 || v[1] != 2 {
		t.Errorf("glitch transform %v, want (8, 2, ...)", v)
	}
	if sh.Ints["glitchTextureProjection"] != 5 || sh.Ints["distortTextureProjection"] != 4 {
		t.Errorf("projections glitch %d distort %d, want 5 and 4", sh.Ints["glitchTextureProjection"], sh.Ints["distortTextureProjection"])
	}
	// The beacon-out screen effect: sefc 0d2f4837 of the active effect, mat 86fdd6cb on 7a97d680, its
	// stored $Globals by name, its four textures and its eight animated parameters (decoder, round 5).
	sc := tl.ActiveScreen
	if sc == nil {
		t.Fatal("no active screen effect")
	}
	scb, _ := json.Marshal(sc)
	t.Logf("active screen: %s", scb)
	if sc.Screen != "0d2f4837" || sc.Material != "86fdd6cb" || sc.Shader != "7a97d680" || len(sc.Textures) != 4 {
		t.Errorf("screen %s material %s shader %s textures %d", sc.Screen, sc.Material, sc.Shader, len(sc.Textures))
	}
	if v := sc.Values["alpha_mult"]; len(v) != 1 || v[0] != 12 {
		t.Errorf("alpha_mult %v, want 12", v)
	}
	if v := sc.Values["UV_Center"]; len(v) != 2 || v[0] != 0.5 || v[1] != 0.5 {
		t.Errorf("UV_Center %v, want (0.5, 0.5)", v)
	}
	if v := sc.Transforms["Texture01_texture"]; v[0] != 17 || v[1] != 0.85 {
		t.Errorf("Texture01 transform %v, want (17, 0.85, ...)", v)
	}
	if !sc.Flags["Text01_PolarUVs"] || !sc.Flags["Tex01_UVDistortion"] || sc.Flags["Albedo_Mult_Vignette"] {
		t.Errorf("flags %v", sc.Flags)
	}
	var targets []string
	for _, f := range sc.Functions {
		targets = append(targets, fmt.Sprintf("%s/%d", f.Target, f.Kind))
	}
	want := "Texture01_texture/6 Texture02_texture/6 UV_Distort_01_texture/6 UV_Distort_01_texture/5 Texture02_mult/0 Texture01_mult/0 Final_Mult/0 Texture01_color/1"
	if got := strings.Join(targets, " "); got != want {
		t.Errorf("functions %s, want %s", got, want)
	}
	if tl.OwnerMarker != "c510bc96" || tl.OwnerMarkerOffset == nil {
		t.Errorf("owner marker %s offset %v", tl.OwnerMarker, tl.OwnerMarkerOffset)
	}
	// The tether 1b533148: efge 42ac664b's three beam generators, from location 66917cbd to its
	// secondary location `child` (4d3e4062), each with its base and alpha maps (their shaders declare no
	// palette).
	if tl.Roles["teleportTether"] != "1b533148" {
		t.Fatalf("tether role %q", tl.Roles["teleportTether"])
	}
	var names []string
	for _, g := range tab.Effects["1b533148"].Generators {
		if g.Kind != "beam" || g.Beam == nil {
			continue
		}
		names = append(names, g.Name)
		b, _ := json.Marshal(g)
		t.Logf("tether beam %s: %s", g.Name, b)
		if g.SecondaryLocation != "4d3e4062" || g.Location != "66917cbd" {
			t.Errorf("beam %s locations %s -> %s", g.Name, g.Location, g.SecondaryLocation)
		}
		if g.Beam.Textures["baseMap"].File == "" || g.Beam.Textures["alphaMap"].File == "" {
			t.Errorf("beam %s textures %v", g.Name, g.Beam.Textures)
		}
	}
	if strings.Join(names, ",") != "0c9507ce,b611694c,773643c4" {
		t.Errorf("tether beams %v, want 0c9507ce,b611694c,773643c4", names)
	}
}
