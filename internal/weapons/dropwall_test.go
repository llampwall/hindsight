// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"encoding/binary"
	"math"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

func TestDropWallConstantsAndAnims(t *testing.T) {
	c := make([]byte, dropWallGlobalsMin)
	put := func(off int, v float32) { binary.LittleEndian.PutUint32(c[off:], math.Float32bits(v)) }
	put(16, 1.5)       // radius (libtool material 7f25ce10: c[1].x = 1.5)
	put(64, 0.9301112) // primary_col.r
	dw := decodeDropWallConstants(c)
	if dw.Scalars["radius"] != 1.5 || dw.Colors["primary_col"][0] != 0.9301112 {
		t.Fatalf("constants: radius %v primary %v", dw.Scalars["radius"], dw.Colors["primary_col"])
	}
	per := himap.FonctionJeu{Min: 0, Max: 1, Periodiques: []himap.Periodique{{Onde: 1, Frequence: 2, Min: 0, Max: 1}}}
	anims := decodeDropWallAnims([]himap.ParametreAnime{
		{Sorte: himap.AnimeDecalageY, Octet: 240, Periode: 4, Fonction: per}, // detail mask offset.v
		{Sorte: himap.AnimeDecalageX, Octet: 240, Entree: 0x4926f1be, Fonction: per},
		{Sorte: himap.AnimeValeur, Octet: 20, Fonction: per},
	})
	if len(anims) != 1 || anims[0].Target != "detail_background_mask_texture" || anims[0].Component != 3 || anims[0].Period != 4 {
		t.Fatalf("anims: %+v", anims)
	}
}

// TestShadeShieldLayout: fdae8e4d (the Shade Turret's plates) reads the drop wall's fields 16
// bytes earlier and has no exposure multiplier (libtool material cb5263ec -shader).
func TestShadeShieldLayout(t *testing.T) {
	lay := shieldLayouts[0xfdae8e4d]
	c := make([]byte, dropWallGlobalsMin+lay.shift)
	put := func(off int, v float32) { binary.LittleEndian.PutUint32(c[off:], math.Float32bits(v)) }
	put(0, 1.5)         // radius, c[0].x
	put(48, 0.83879924) // primary_col.r, c[3].x
	put(96, 0.3116883)  // background_alpha, c[6].x
	put(524, 1)         // damageMaskOverallIntensity, c[32].w
	dw := decodeShieldConstants(c, lay)
	if dw.Scalars["radius"] != 1.5 || dw.Colors["primary_col"][0] != 0.83879924 || dw.Scalars["background_alpha"] != 0.3116883 ||
		dw.Scalars["damageMaskOverallIntensity"] != 1 {
		t.Fatalf("constants: %+v %+v", dw.Scalars, dw.Colors)
	}
	if dw.Scalars["noonExposureMult"] != 1 || dw.Scalars["midnightExposureMult"] != 1 {
		t.Fatalf("exposure multiplier must be 1 on fdae8e4d: %+v", dw.Scalars)
	}
	per := himap.FonctionJeu{Min: 0, Max: 1, Periodiques: []himap.Periodique{{Onde: 1, Frequence: 2, Min: 0, Max: 1}}}
	anims := decodeShieldAnims([]himap.ParametreAnime{
		{Sorte: himap.AnimeDecalageY, Octet: 224, Fonction: per}, // fn0: detail mask offset.v
		{Sorte: himap.AnimeDecalageX, Octet: 480, Fonction: per}, // fn4: distortion noise 2 offset.u
	}, lay)
	if len(anims) != 2 || anims[0].Target != "detail_background_mask_texture" || anims[1].Target != "distortion_noise_2_texture" {
		t.Fatalf("anims: %+v", anims)
	}
}
