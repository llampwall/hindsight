// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, 2026-12-05. The glass shader's opacity and
// color (verre_opacite.go).
package himap

import (
	"encoding/binary"
	"encoding/json"
	"math"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// TestVerreOpaciteNoms pins the glass parameter names to the murmur3 of their spellings.
func TestVerreOpaciteNoms(t *testing.T) {
	for nom, h := range map[string]uint32{
		"base_opacity": nomVerreOpacite, "base_far_opacity": nomVerreOpaciteLoin,
		"base_depth_fade_start": nomVerreFonduDebut, "base_depth_fade_end": nomVerreFonduFin,
		"base_opacity_exponent": nomVerreExposant, "base_color": nomVerreCouleurBase,
	} {
		if got := uint32(mapvar.LabelHash(nom)); got != h {
			t.Errorf("%s: %08x != %08x", nom, got, h)
		}
	}
}

// TestVerreOpaciteParNoms: a 71ea41c5 material reads its opacity recipe and color from the
// $Globals layout of program 49b7ba22 (Aquarius's dcaf1700 values); another shader, or a material
// missing one parameter, reads none. The GLB writes it under extras.verre.
func TestVerreOpaciteParNoms(t *testing.T) {
	c := make([]byte, 212)
	put := func(o int, v float32) { binary.LittleEndian.PutUint32(c[o:], math.Float32bits(v)) }
	put(0, 0.7)
	put(4, 0.9)
	put(8, 0)
	put(12, 2)
	put(16, 1)
	put(20, 0.15896086)
	put(24, 0.17788847)
	put(28, 0.17788847)
	pp := postprocessLu{constantes: c}
	params := ParametresShader{
		nomVerreOpacite: 0, nomVerreOpaciteLoin: 4, nomVerreFonduDebut: 8, nomVerreFonduFin: 12,
		nomVerreExposant: 16, nomVerreCouleurBase: 20,
	}
	v := verreOpaciteParNoms(0x71ea41c5, params, pp)
	want := VerreOpacite{Proche: 0.7, Loin: 0.9, FonduDebut: 0, FonduFin: 2, Exposant: 1, Couleur: [3]float32{0.15896086, 0.17788847, 0.17788847}}
	if v == nil || *v != want {
		t.Fatalf("glass %+v", v)
	}
	if verreOpaciteParNoms(0x2abae03b, params, pp) != nil {
		t.Error("a shader outside shadersVerreOpacite reads a glass opacity")
	}
	delete(params, nomVerreFonduFin)
	if verreOpaciteParNoms(0x71ea41c5, params, pp) != nil {
		t.Error("a glass opacity without base_depth_fade_end")
	}

	g := materiauGLTF(1, map[uint32]Materiau{1: {ID: 1, Shader: 0x71ea41c5, Melange: MelangeAlpha, VerreOpacite: v}})
	b, err := json.Marshal(g.Extras["verre"])
	if err != nil || string(b) != `{"proche":0.7,"loin":0.9,"fonduDebut":0,"fonduFin":2,"exposant":1,"couleur":[0.15896086,0.17788847,0.17788847]}` {
		t.Errorf("extras.verre %s %v (vitre %v)", b, err, g.Extras["vitre"])
	}
}

// TestVerreSurfaceParNoms: the surface scalars at their level-glass.md offsets (Recharge 4faa9c4f's
// roughness 0.369/0.02 and metal 1), the control map's bitmap and transform; names pinned to murmur3.
func TestVerreSurfaceParNoms(t *testing.T) {
	for nom, h := range map[string]uint32{
		"base_roughness_white": nomVerreRugBlanc, "base_roughness_black": nomVerreRugNoir,
		"base_metallic_white": nomVerreMetalBlanc, "base_metallic_black": nomVerreMetalNoir,
		"custom_FPower": nomVerreFPuissance, "base_streaks_opacity": nomVerreStries,
		"base_control_map_texture": nomVerreControle, "base_streaks_control_map_texture": nomVerreCarteStrie,
	} {
		if got := uint32(mapvar.LabelHash(nom)); got != h {
			t.Errorf("%s: %08x != %08x", nom, got, h)
		}
	}
	c := make([]byte, 212)
	put := func(o int, v float32) { binary.LittleEndian.PutUint32(c[o:], math.Float32bits(v)) }
	put(160, 0.5)
	put(164, 0.369)
	put(168, 0.02)
	put(172, 1)
	put(176, 0)
	put(188, 5)
	pp := postprocessLu{constantes: c, textures: map[int]uint32{100: 0xabc}}
	params := ParametresShader{
		nomVerreStries: 160, nomVerreRugBlanc: 164, nomVerreRugNoir: 168, nomVerreMetalBlanc: 172,
		nomVerreMetalNoir: 176, nomVerreFPuissance: 188, nomVerreControle: 100,
	}
	s := verreSurfaceParNoms(params, pp, lecteurConstantes(c))
	if s == nil || s.RugBlanc != 0.369 || s.RugNoir != 0.02 || s.MetalBlanc != 1 || s.FPuissance != 5 || s.Stries != 0.5 || s.Controle != 0xabc || s.CarteStries != 0 {
		t.Fatalf("surface %+v", s)
	}
	v := &VerreOpacite{Surface: s}
	if b := v.bitmaps(); len(b) != 1 || b[0] != 0xabc {
		t.Errorf("bitmaps %x", b)
	}
	delete(params, nomVerreFPuissance)
	if verreSurfaceParNoms(params, pp, lecteurConstantes(c)) != nil {
		t.Error("a surface without custom_FPower")
	}
}
