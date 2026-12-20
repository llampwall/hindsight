// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, 2026-11-29.
package himap

import (
	"encoding/binary"
	"image"
	"testing"
)

// eauConstantes builds a water material's constants array at the 0278b76b $Globals bytes.
func eauConstantes() []byte {
	c := constantesAvec(688, map[int]float32{
		544: 0.1, 548: 0.2, 552: 0.3, // fog_color_top
		560: 0.02, 564: 0.04, 568: -0.5, // fog_color_btm (a negative channel reads 0)
		592: 0.25, 596: 0.1, 600: 0.8, 604: 0.6, 608: 0.4, 612: 0.3, // fog_blend_scale .. fog_top_down_modifier
		332: 0.05,         // water_roughness
		436: 0.02, 452: 3, // water_refraction_scale, refraction_disocclude_distance
		20: 0.5, 24: -0.25, // waterLayer1_scrolling
		48: 4, 52: 8, 56: 0.5, 60: 0, // waterLayer1_normal_texture_transform
		228: 0.7, // foamOpacity
	})
	binary.LittleEndian.PutUint32(c[328:], 1) // use_geonormal
	return c
}

// presqueF32: a and b agree to 1e-6, element by element.
func presqueF32(a, b []float32) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if d := a[i] - b[i]; d > 1e-6 || d < -1e-6 {
			return false
		}
	}
	return true
}

// TestEauDuShader: Live Fire's forward water (0278b76b) reads its fog, roughness, refraction,
// foam and normal fields and textures at the DXIL's $Globals bytes; any other shader, or a
// constants array too short for the fog fields, is not water.
func TestEauDuShader(t *testing.T) {
	pp := postprocessLu{
		constantes: eauConstantes(),
		textures:   map[int]uint32{40: 0xaaaa0001, 168: 0xaaaa0002, 528: 0xaaaa0003, 999: 0xaaaa0009},
	}
	e := eauDuShader(0x0278b76b, pp)
	if e == nil {
		t.Fatal("eauDuShader: 0278b76b is not read as water")
	}
	if e.Couleurs["fog_color_top"] != [3]float32{0.1, 0.2, 0.3} || e.Couleurs["fog_color_btm"] != [3]float32{0.02, 0.04, 0} {
		t.Fatalf("fog colors %v %v", e.Couleurs["fog_color_top"], e.Couleurs["fog_color_btm"])
	}
	for nom, want := range map[string]float32{
		"fog_blend_scale": 0.25, "fog_blend_bias": 0.1, "fog_cloudiness": 0.8, "fog_opacity": 0.6,
		"fog_opacity_blend": 0.4, "fog_top_down_modifier": 0.3, "water_roughness": 0.05,
		"water_refraction_scale": 0.02, "refraction_disocclude_distance": 3, "foamOpacity": 0.7,
		"use_geonormal": 1, "reflection_fresnel_power": 0,
	} {
		if got, ok := e.Valeurs[nom]; !ok || got != want {
			t.Errorf("%s = %v (%v), want %v", nom, got, ok, want)
		}
	}
	if e.Vecteurs["waterLayer1_scrolling"] != [2]float32{0.5, -0.25} {
		t.Errorf("waterLayer1_scrolling %v", e.Vecteurs["waterLayer1_scrolling"])
	}
	if e.Textures["waterLayer1_normal_texture"] != 0xaaaa0001 || e.Textures["foamMapLarge_texture"] != 0xaaaa0002 ||
		e.Textures["occlusion_opacity_mask_texture"] != 0xaaaa0003 || len(e.Textures) != 3 {
		t.Fatalf("textures %v", e.Textures)
	}
	if tr := e.Transforms["waterLayer1_normal_texture"]; tr.Echelle != [2]float32{4, 8} || tr.Decalage != [2]float32{0.5, 0} {
		t.Errorf("normal transform %+v", tr)
	}
	if _, ok := e.Transforms["occlusion_opacity_mask_texture"]; ok {
		t.Error("the occlusion mask declares no transform")
	}
	if c := e.couleurBase(); !presqueF32(c[:], []float32{0.03, 0.06, 0.075}) {
		t.Errorf("couleurBase %v", c)
	}
	if eauDuShader(0x1e9e7a91, pp) != nil {
		t.Error("Recharge's pool film shader 1e9e7a91 read as water")
	}
	if eauDuShader(0x0278b76b, postprocessLu{constantes: make([]byte, 600)}) != nil {
		t.Error("a constants array short of the fog fields read as water")
	}
}

// TestEauShadersForge (LOCAL-CHANGE (infinite-theater-3d), 2026-12-20): the Forge Water Plane
// shader 8d3213b7 (material fb66e945) reads the water layout as is; fd9cd8a5, which lacks
// vista_fade_distance, reads every field from byte 368 on 16 bytes lower; and the surface table no
// longer takes waterLayer1_normal_texture (0x03157fae, register 40) for an albedo.
func TestEauShadersForge(t *testing.T) {
	pp := postprocessLu{constantes: eauConstantes(), textures: map[int]uint32{40: 0x2dd8bc65, 528: 0x00016aef}}
	e := eauDuShader(0x8d3213b7, pp)
	if e == nil || e.Couleurs["fog_color_top"] != [3]float32{0.1, 0.2, 0.3} || e.Textures["waterLayer1_normal_texture"] != 0x2dd8bc65 {
		t.Fatalf("8d3213b7 water %+v", e)
	}
	if (Materiau{ID: 0x11, Shader: 0x8d3213b7, PasseTransparente: true, Melange: MelangeAlpha}).Vitre() {
		t.Error("8d3213b7 reads as glass")
	}

	// fd9cd8a5: the same values written 16 bytes lower from byte 368.
	c := make([]byte, 688)
	copy(c[:352], pp.constantes[:352])
	copy(c[352:], pp.constantes[368:])
	f := eauDuShader(0xfd9cd8a5, postprocessLu{constantes: c, textures: map[int]uint32{40: 0x2dd8bc65, 512: 0x00016aef}})
	if f == nil {
		t.Fatal("fd9cd8a5 is not read as water")
	}
	for nom, want := range map[string]float32{"fog_top_down_modifier": 0.3, "water_roughness": 0.05, "refraction_disocclude_distance": 3, "foamOpacity": 0.7} {
		if f.Valeurs[nom] != want {
			t.Errorf("fd9cd8a5 %s = %v, want %v", nom, f.Valeurs[nom], want)
		}
	}
	if f.Couleurs["fog_color_btm"] != [3]float32{0.02, 0.04, 0} || f.Textures["occlusion_opacity_mask_texture"] != 0x00016aef {
		t.Errorf("fd9cd8a5 fog %v textures %v", f.Couleurs["fog_color_btm"], f.Textures)
	}
	if _, ok := f.Vecteurs["vista_fade_distance"]; ok {
		t.Error("fd9cd8a5 declares no vista_fade_distance")
	}
	if eauDuShader(0xfd9cd8a5, postprocessLu{constantes: make([]byte, 599)}) != nil {
		t.Error("fd9cd8a5: an array short of fog_top_down_modifier (596) read as water")
	}

	if s := couchesParNoms(ParametresShader{0x03157fae: 40}, postprocessLu{textures: map[int]uint32{40: 0x2dd8bc65}}); s != nil {
		t.Errorf("waterLayer1_normal_texture read as a surface %+v", s)
	}
}

// TestEauPasVitre: a water material drawn in the transparent pass without layers is not glass
// (the placeholder that mirrored Live Fire's sky); the same material of another shader still is.
func TestEauPasVitre(t *testing.T) {
	eau := Materiau{ID: 0x11, Shader: 0x0278b76b, PasseTransparente: true, Melange: MelangeAlpha}
	if eau.Vitre() {
		t.Error("water reads as glass")
	}
	autre := eau
	autre.Shader = 0x12345678
	if !autre.Vitre() {
		t.Error("a layerless transparent-pass material of another shader no longer reads as glass")
	}
}

// TestEauGLB: the GLB writes a water material opaque, without extras.vitre, with extras.eau
// carrying its fields and its bound textures as glTF texture indices.
func TestEauGLB(t *testing.T) {
	pp := postprocessLu{constantes: eauConstantes(), textures: map[int]uint32{40: 0xaaaa0001, 196: 0xaaaa0004}}
	id := uint32(0x5eaa0001)
	mat := Materiau{ID: id, Shader: 0x0278b76b, PasseTransparente: true, Melange: MelangeAlpha, Eau: eauDuShader(0x0278b76b, pp)}
	tri := []float32{0, 0, 0, 1, 0, 0, 0, 1, 0}
	img := image.NewNRGBA(image.Rect(0, 0, 2, 2))
	m := &MaillageMonde{
		Materiaux:       map[uint32]Materiau{id: mat},
		TexturesCouches: map[uint32]Texture{0xaaaa0001: {Image: img}}, // 0xaaaa0004 unread: left out
	}
	m.Structure = GroupeMaillage{Sommets: tri, Indices: map[uint32][]uint32{id: {0, 1, 2}}}
	doc, _, err := documentGLB(m, "test", nil)
	if err != nil {
		t.Fatal(err)
	}
	var g *gltfMaterial
	for i := range doc.Materials {
		if doc.Materials[i].Name == "mat_5eaa0001" {
			g = &doc.Materials[i]
		}
	}
	if g == nil {
		t.Fatal("no water material in the GLB")
	}
	if g.AlphaMode != "OPAQUE" || g.Extras["vitre"] != nil {
		t.Fatalf("water alpha %s vitre %v", g.AlphaMode, g.Extras["vitre"])
	}
	if !presqueF32(g.PBR.BaseColorFactor[:], []float32{0.03, 0.06, 0.075, 1}) || g.PBR.RoughnessFactor != 0.05 {
		t.Errorf("stand-in color %v roughness %v", g.PBR.BaseColorFactor, g.PBR.RoughnessFactor)
	}
	eau, ok := g.Extras["eau"].(map[string]any)
	if !ok {
		t.Fatalf("extras.eau %T", g.Extras["eau"])
	}
	tex := eau["textures"].(map[string]int)
	if _, ok := tex["waterLayer1_normal_texture"]; !ok || len(tex) != 1 {
		t.Errorf("eau textures %v", tex)
	}
	if v := eau["values"].(map[string]float32)["fog_cloudiness"]; v != 0.8 {
		t.Errorf("fog_cloudiness %v", v)
	}
	if xf := eau["transforms"].(map[string][4]float32)["waterLayer1_normal_texture"]; xf != [4]float32{4, 8, 0.5, 0} {
		t.Errorf("transform %v", xf)
	}
}
