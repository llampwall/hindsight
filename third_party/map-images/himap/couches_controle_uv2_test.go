package himap

import (
	"encoding/binary"
	"encoding/json"
	"image"
	"math"
	"strings"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// LOCAL-CHANGE (infinite-theater-3d, onyx): the base layer's second control map
// (couches_hauteur.go controleUV2ParNoms, infinite-library detail-layer-dxil.md section 6).

func TestNomsControleUV2(t *testing.T) {
	for nom, h := range map[string]uint32{"layer1_control_map_uv2_texture": nomControleUV2, "layer1_height_offset": nomDecalageHauteurC1} {
		if got := uint32(mapvar.LabelHash(nom)); got != h {
			t.Errorf("%s: %08x != %08x", nom, got, h)
		}
	}
}

func TestControleUV2ParNoms(t *testing.T) {
	c := make([]byte, 256)
	binary.LittleEndian.PutUint32(c[200:], math.Float32bits(0.25))
	// A rohg base (control map only, at 116), the second control map at 4, the macro mask at 8.
	params := ParametresShader{nomsCouches[0].controle: 116, nomControleUV2: 4, nomDecalageHauteurC1: 200, nomMasqueMacro: 8}
	pp := postprocessLu{constantes: c, textures: map[int]uint32{116: 2, 4: 0xd52f9d7e, 8: 6}}
	got := couchesDeNiveau(params, pp)
	if got == nil || len(got.Couches) != 1 {
		t.Fatalf("couches %+v", got)
	}
	u := got.Couches[0].ControleUV2
	if u == nil || u.Bitmap != 0xd52f9d7e || u.DecalageHauteur != 0.25 || u.Transfo != transfoNeutre {
		t.Fatalf("controle uv2 %+v", u)
	}

	// Not bound by the material: off, even when the shader's placeholder default is applied (the
	// defaults kept are the detail map's and the coh textures' only).
	nu := postprocessLu{constantes: c, textures: map[int]uint32{116: 2, 8: 6}}
	appliqueDefautsShader(nu, params, defautsDetail(DefautsShader{nomControleUV2: 0x00002d61, nomDetailNnhgMap: 0xcb7d485d}))
	if g := couchesDeNiveau(params, nu); g == nil || g.Couches[0].ControleUV2 != nil {
		t.Fatalf("unbound: %+v", g)
	}
	// Without a primary control map there is nothing to cross-fade: off.
	if g := controleUV2ParNoms(ParametresShader{nomDecalageHauteurC1: 200}, pp, lecteurConstantes(c)); g != nil {
		t.Fatalf("undeclared: %+v", g)
	}
	// Undeclared offset: 0.
	if g := controleUV2ParNoms(ParametresShader{nomControleUV2: 4}, pp, lecteurConstantes(c)); g == nil || g.DecalageHauteur != 0 {
		t.Fatalf("no offset: %+v", g)
	}

	// The export: the second map as imageControleHauteur (raw blue in its alpha), the mask with its
	// game red (imageMacroHauteur), and the gradient index flag of a rohg base.
	img := image.NewNRGBA(image.Rect(0, 0, 1, 1))
	copy(img.Pix, []byte{10, 20, 30, 40})
	cg := &couchesGLB{}
	g := &gltfMaterial{Extras: map[string]any{}}
	if err := cg.applique(&gltfDoc{}, &tamponGLB{}, g, got, map[uint32]Texture{2: {Image: img}, 0xd52f9d7e: {Image: img}, 6: {Image: img}}, nil); err != nil {
		t.Fatal(err)
	}
	tex, ok := cg.images[cleImage{0xd52f9d7e, imageControleHauteur}]
	if !ok {
		t.Fatalf("second control image not written: %v", cg.images)
	}
	if _, ok := cg.images[cleImage{6, imageMacroHauteur}]; !ok {
		t.Fatalf("mask without its red: %v", cg.images)
	}
	raw, _ := json.Marshal(g.Extras)
	want := `"controleUV2":{"decalage":[0,0],"decalageHauteur":0.25,"echelle":[1,1],"indice":true,"texture":` + itoa(tex) + `}`
	if !strings.Contains(string(raw), want) {
		t.Fatalf("export %s, want %s", raw, want)
	}

	// A material whose second map was not read keeps none.
	g2 := &gltfMaterial{Extras: map[string]any{}}
	if err := (&couchesGLB{}).applique(&gltfDoc{}, &tamponGLB{}, g2, got, map[uint32]Texture{2: {Image: img}, 6: {Image: img}}, nil); err != nil {
		t.Fatal(err)
	}
	if raw, _ := json.Marshal(g2.Extras); strings.Contains(string(raw), "controleUV2") {
		t.Fatalf("unread map exported: %s", raw)
	}
}

func TestExportControleUV2(t *testing.T) {
	u := &ControleUV2{Transfo: Transfo{Echelle: [2]float32{2, 2}, Decalage: [2]float32{0.5, 0}}, DecalageHauteur: -0.5}
	if got := exportControleUV2(u, 3, false); got["texture"] != 3 || got["indice"] != nil || got["decalageHauteur"] != float32(-0.5) {
		t.Errorf("couleur base: %v", got)
	}
	if got := exportControleUV2(u, 3, true); got["indice"] != true {
		t.Errorf("degrade base: %v", got)
	}
}

func itoa(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}
