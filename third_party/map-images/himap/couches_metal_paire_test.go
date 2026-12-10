// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// LOCAL-CHANGE (infinite-theater-3d, onyx): a layer's metal pair (couches_hauteur.go
// litMatiereCouleur, metalBlancNoir).
package himap

import (
	"encoding/binary"
	"math"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

func TestNomsMetalBlancNoir(t *testing.T) {
	for i, n := range nomsMatiere {
		p := nomsMetalBlancNoir[n[0]]
		for j, suffix := range []string{"_metallic_white", "_metallic_black"} {
			nom := "layer" + string(rune('1'+i)) + suffix
			if got := uint32(mapvar.LabelHash(nom)); got != p[j] {
				t.Errorf("%s: %08x != %08x", nom, got, p[j])
			}
		}
	}
}

// Recharge's Platform ring 7f0a91af (shader 423f2050): layer1_roughness_white 0.15627706,
// _black 0.18982685, layer1_metallic_white 0, _black 1 (libtool material 7f0a91af).
func TestMatiereCouleurPaireMetal(t *testing.T) {
	c := make([]byte, 256)
	put := func(o int, v float32) { binary.LittleEndian.PutUint32(c[o:], math.Float32bits(v)) }
	put(140, 0.15627706)
	put(144, 0.18982685)
	put(156, 0)
	put(160, 1)
	n := nomsMatiere[0]
	p := nomsMetalBlancNoir[n[0]]
	params := ParametresShader{n[0]: 140, n[1]: 144, p[0]: 156, p[1]: 160}
	m := litMatiereCouleur(n, params, lecteurConstantes(c))
	if m == nil || m.Metal != 1 || m.Noir != float32(0.18982685) || math.Abs(float64(m.Blanc)-0.3461039) > 1e-6 {
		t.Fatalf("matiere %+v", m)
	}
	// A nonzero metallic_white cannot be a constant: the roughness is remapped, the metal stays the
	// raw control channel.
	put(156, 0.5)
	if m := litMatiereCouleur(n, params, lecteurConstantes(c)); m == nil || !m.MetalBrut || m.Noir != float32(0.18982685) {
		t.Fatalf("metallic_white 0.5: %+v", m)
	}
	// No metal pair: the roughness is still remapped, the metal raw.
	if m := litMatiereCouleur(n, ParametresShader{n[0]: 140, n[1]: 144}, lecteurConstantes(c)); m == nil || !m.MetalBrut {
		t.Fatalf("no pair: %+v", m)
	}
	// No roughness pair: the raw control channels.
	if m := litMatiereCouleur(n, ParametresShader{p[0]: 156, p[1]: 160}, lecteurConstantes(c)); m != nil {
		t.Fatalf("no roughness pair: %+v", m)
	}
}

func TestNomsMetalRemap(t *testing.T) {
	for i, n := range nomsMatiere {
		p := nomsMetalRemap[n[0]]
		for j, suffix := range []string{"_metallic_remap_white", "_metallic_remap_black"} {
			nom := "layer" + string(rune('1'+i)) + suffix
			if got := uint32(mapvar.LabelHash(nom)); got != p[j] {
				t.Errorf("%s: %08x != %08x", nom, got, p[j])
			}
		}
	}
}

// Live Fire's hallway floor b8438144 (shader 3e65bef5): its layer 1 is a color layer whose shader
// declares layer1_metallic_remap_white/black, not layer1_metallic_white/black, and
// layer1_roughness_white 0.18, _black 0.40. The game's roughness is red x 0.18 + 0.40
// (infinite-library livefire-ground-squares.md, 2026-12-04, CONFIRMED); it drew the raw red.
func TestMatiereCouleurNomsRemap(t *testing.T) {
	c := make([]byte, 256)
	put := func(o int, v float32) { binary.LittleEndian.PutUint32(c[o:], math.Float32bits(v)) }
	put(140, 0.18)
	put(144, 0.40)
	put(156, 0)
	put(160, 1)
	n := nomsMatiere[0]
	r := nomsMetalRemap[n[0]]
	params := ParametresShader{n[0]: 140, n[1]: 144, r[0]: 156, r[1]: 160}
	m := litMatiereCouleur(n, params, lecteurConstantes(c))
	if m == nil || m.Noir != float32(0.40) || math.Abs(float64(m.Blanc)-0.58) > 1e-6 {
		t.Fatalf("matiere %+v", m)
	}
	// The remap pair is the metal pair: metallic_remap_white 0 gives the constant metallic_remap_black.
	if m.MetalBrut || m.Metal != 1 {
		t.Fatalf("metal %+v", m)
	}
	// p50 of d1410145's red: 0.459 -> 0.483 (the viewer's mix(Noir, Blanc, red)).
	if got := m.Noir + (m.Blanc-m.Noir)*0.459; math.Abs(float64(got)-0.48262) > 1e-4 {
		t.Fatalf("p50 roughness %v", got)
	}
	// A nonzero metallic_remap_white: roughness remapped, metal raw.
	put(156, 0.3)
	if m := litMatiereCouleur(n, params, lecteurConstantes(c)); m == nil || !m.MetalBrut || m.Noir != float32(0.40) {
		t.Fatalf("metallic_remap_white 0.3: %+v", m)
	}
}
