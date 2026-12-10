// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package himap

// LOCAL-CHANGE (onyx): new file.

import (
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// TestFilmsRechargeGamefiles: Recharge's six Whirlpool films (shaders 1e9e7a91, 2abae03b) are
// alpha-blended and carry their film alpha recipe (film_alpha.go AlphaFilm), without which they go
// out opaque and draw a black disc over the pool (Jordan, 2026-11-29). It logs which spelling of each
// alpha parameter the shaders declare.
func TestFilmsRechargeGamefiles(t *testing.T) {
	racine, err := DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	mod := filepath.Join(racine, "pc", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module")
	mats, _ := CheminsMateriaux(racine, mod)
	idxMat, err := NewModuleIndex(mats...)
	if err != nil {
		t.Fatal(err)
	}
	defer idxMat.Close()
	geo, _ := GeometrySearchPathMonde(racine, mod)
	idxGeo, err := NewModuleIndex(geo...)
	if err != nil {
		t.Fatal(err)
	}
	defer idxGeo.Close()
	noms := []string{"alpha_map_texture", "alpha_map", "alpha_Scale", "alpha_scale", "alpha_Bias", "alpha_bias",
		"alpha_Density", "alpha_density", "alphaScale", "alphaBias", "alphaDensity", "alpha_map_texture_transform"}
	for _, sh := range []uint32{0x1e9e7a91, 0x2abae03b} {
		tag, err := idxGeo.Extract(sh)
		if err != nil {
			t.Errorf("shader %08x: %v", sh, err)
			continue
		}
		params, err := LitParametresShader(tag)
		if err != nil {
			t.Errorf("shader %08x: %v", sh, err)
			continue
		}
		t.Logf("shader %08x: %d parameters", sh, len(params))
		for _, n := range noms {
			if o, ok := params[uint32(mapvar.LabelHash(n))]; ok {
				t.Logf("  %-28s %08x at %d", n, uint32(mapvar.LabelHash(n)), o)
			}
		}
	}
	films := []uint32{0xc780a68e, 0x1c0890f9, 0xb24f0c0d, 0xe2c2a563, 0x2504045d, 0x73646d1c}
	table, _ := LitMateriaux(idxMat, idxGeo, films)
	for _, id := range films {
		m, ok := table[id]
		if !ok {
			t.Errorf("material %08x not read", id)
			continue
		}
		t.Logf("material %08x shader %08x blend %d layers %v alphaFilm %+v", id, m.Shader, m.Melange, m.Couches != nil, m.AlphaFilm)
		if m.Melange != MelangeAlpha && m.Melange != MelangeAlphaPremultiplie {
			t.Errorf("material %08x: blend %d, want alpha", id, m.Melange)
		}
		if m.AlphaFilm == nil {
			t.Errorf("material %08x: no film alpha recipe", id)
			continue
		}
		// The bound alpha map is the one the Library read (dam-pool-film.md).
		if want, ok := map[uint32]uint32{0xc780a68e: 0x47b6f222, 0x1c0890f9: 0xf82cb0bf}[id]; ok && m.AlphaFilm.Carte != want {
			t.Errorf("material %08x: alpha map %08x, want %08x", id, m.AlphaFilm.Carte, want)
		}
	}
}
