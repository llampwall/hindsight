package himap

import (
	"encoding/binary"
	"math"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// LOCAL-CHANGE (infinite-theater-3d, onyx): the macro control map (couches_macrocontrole.go).

func TestNomsMacroControle(t *testing.T) {
	for nom, h := range map[string]uint32{
		"macro_control_map_texture_textureindex": nomMacroControle,
		"macro_roughness_intensity":              nomMacroRugosite,
		"macro_occlusion_intensity":              nomMacroOcclusion,
		"macro_metallic_intensity":               nomMacroMetallique,
	} {
		if got := uint32(mapvar.LabelHash(nom)); got != h {
			t.Errorf("%s: %08x != %08x", nom, got, h)
		}
	}
}

func TestMacroControleParNoms(t *testing.T) {
	// mat_97b12522's constants (shader e0ef557f): c[4] = 0.2 0 1 1, the map at byte 36.
	c := make([]byte, 256)
	for i, v := range []float32{0.2, 0, 1} {
		binary.LittleEndian.PutUint32(c[64+4*i:], math.Float32bits(v))
	}
	params := ParametresShader{nomsCouches[0].controle: 116, nomMacroControle: 36, nomMacroRugosite: 64, nomMacroOcclusion: 68, nomMacroMetallique: 72}
	pp := postprocessLu{constantes: c, textures: map[int]uint32{116: 2, 36: 0xf8b5de22}}
	got := couchesDeNiveau(params, pp)
	if got == nil || got.MacroControle == nil {
		t.Fatalf("couches %+v", got)
	}
	if m := got.MacroControle; m.Bitmap != 0xf8b5de22 || m.Rugosite != 0.2 || m.Occlusion != 0 || m.Metal != 1 || m.Transfo != transfoNeutre {
		t.Fatalf("macro control %+v", m)
	}
	// Not bound by the material: none.
	if g := couchesDeNiveau(params, postprocessLu{constantes: c, textures: map[int]uint32{116: 2}}); g == nil || g.MacroControle != nil {
		t.Fatalf("unbound: %+v", g)
	}
}
