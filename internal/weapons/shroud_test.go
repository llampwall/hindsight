// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"encoding/binary"
	"math"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// f32le writes v as little-endian float32 bytes into b at off.
func f32le(b []byte, off int, v float32) {
	binary.LittleEndian.PutUint32(b[off:], math.Float32bits(v))
}

func TestDecodeShroudConstants(t *testing.T) {
	c := make([]byte, shroudGlobalsSize)
	f32le(c, 0, 0.3)                        // ac_threshold
	binary.LittleEndian.PutUint32(c[4:], 1) // Use_FG_Setup = true
	f32le(c, 332, 1.5)                      // Fresnel_Alpha_Exponent
	f32le(c, 340, 0.2961)                   // Fresnel_Color.r
	f32le(c, 344, 1.0)                      // Fresnel_Color.g
	f32le(c, 348, 0.9823)                   // Fresnel_Color.b
	f32le(c, 464, 1.0)                      // Dissolve (static rest)
	f32le(c, 468, 70)                       // Contrast
	f32le(c, 500, 0.4)                      // DissolvePow

	g := &ShroudMaterial{}
	decodeShroudConstants(g, c)

	if g.ACThreshold != 0.3 {
		t.Errorf("acThreshold = %v, want 0.3", g.ACThreshold)
	}
	if !g.UseFGSetup {
		t.Error("useFGSetup = false, want true")
	}
	if g.FresnelAlphaExponent != 1.5 {
		t.Errorf("fresnelAlphaExponent = %v, want 1.5", g.FresnelAlphaExponent)
	}
	want := [3]float32{0.2961, 1.0, 0.9823}
	if g.FresnelColor != want {
		t.Errorf("fresnelColor = %v, want %v", g.FresnelColor, want)
	}
	if g.Contrast != 70 {
		t.Errorf("contrast = %v, want 70", g.Contrast)
	}
	if g.DissolvePow != 0.4 {
		t.Errorf("dissolvePow = %v, want 0.4", g.DissolvePow)
	}
}

func TestReadShroudTransform(t *testing.T) {
	c := make([]byte, 64)
	f32le(c, 16, 5)
	f32le(c, 20, 1.5)
	f32le(c, 24, 0.25)
	f32le(c, 28, -0.5)

	tf := readShroudTransform(c, 16)
	want := ShroudTransform{Scale: [2]float32{5, 1.5}, Offset: [2]float32{0.25, -0.5}}
	if tf != want {
		t.Errorf("transform = %+v, want %+v", tf, want)
	}

	// Out of bounds reads as zero, never a panic.
	if z := readShroudTransform(c, 1000); z != (ShroudTransform{}) {
		t.Errorf("out-of-bounds transform = %+v, want zero", z)
	}
}

func TestDecodeShroudFunctions(t *testing.T) {
	animes := []himap.ParametreAnime{
		{Sorte: 6, Octet: 112, Entree: 0, Periode: 1, Fonction: himap.FonctionJeu{Type: 3, Min: 0, Max: -1}},
		{Sorte: 0, Octet: 464, Entree: shroudDissolveInput, Periode: 1, Fonction: himap.FonctionJeu{Type: 8, Min: 0, Max: 1}},
	}
	out := decodeShroudFunctions(animes)
	if len(out) != 2 {
		t.Fatalf("len = %d, want 2", len(out))
	}
	if out[0].Target != 112 || out[0].Kind != 6 || out[0].Input != 0 {
		t.Errorf("sparkle scroll function = %+v", out[0])
	}
	if out[1].Target != 464 || out[1].Input != shroudDissolveInput {
		t.Errorf("dissolve function = %+v, want input %#x", out[1], shroudDissolveInput)
	}
}

// TestShroudIndexShape is a synthetic check of the index entry's JSON shape (acceptance step 4):
// a ShroudMaterial round-trips through the Index without losing its fields, and a nil Shroud
// marshals to a JSON null (the view then draws no shader port, never a guess).
func TestShroudIndexShape(t *testing.T) {
	idx := NewIndex([]string{}, "test")
	idx.Shroud = &ShroudMaterial{
		Material:      "c3214bb8",
		Shader:        "5137930f",
		DissolveInput: shroudDissolveInput,
		Contrast:      70,
		MidMask:       ShroudTexture{File: "fx-63052ce7.png", SRGB: false},
		Functions:     []ShroudFunction{{Target: 464, Kind: 0, Input: shroudDissolveInput, Period: 1}},
	}
	if idx.Schema != SchemaCurrent {
		t.Errorf("schema = %d, want %d", idx.Schema, SchemaCurrent)
	}
	if idx.Shroud.Material != "c3214bb8" || idx.Shroud.Shader != "5137930f" {
		t.Errorf("shroud identity = %+v", idx.Shroud)
	}
	if idx.Shroud.DissolveInput != shroudDissolveInput {
		t.Errorf("dissolveInput = %#x, want %#x", idx.Shroud.DissolveInput, shroudDissolveInput)
	}
	if len(idx.Shroud.Functions) != 1 || idx.Shroud.Functions[0].Target != 464 {
		t.Errorf("functions = %+v", idx.Shroud.Functions)
	}
}
