package himap

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
	"image"
	"image/color"
	"image/png"
	"math"
	"testing"
)

func TestNomsHauteur(t *testing.T) {
	for i, n := range nomsHauteur {
		for _, item := range []struct {
			nom string
			h   uint32
		}{
			{"heightscale", n.echelle}, {"heightblendrange", n.plage}, {"heightaccumulation", n.accumulation},
		} {
			if item.h == 0 {
				continue
			}
			nom := [...]string{"layer1_", "layer2_", "layer3_", "layer4_"}[i] + item.nom
			if got := uint32(mapvar.LabelHash(nom)); got != item.h {
				t.Errorf("%s: %08x != %08x", nom, got, item.h)
			}
		}
	}
}

func TestLectureHauteurEtMatiere(t *testing.T) {
	c := make([]byte, 1024)
	pose := func(o int, v float32) { binary.LittleEndian.PutUint32(c[o:], math.Float32bits(v)) }
	pose(108, 1)
	pose(112, 1)
	pose(268, 0)
	pose(288, 0.9)
	pose(292, 1)
	pose(296, 1)
	pose(460, 0.03333)
	pose(464, 0.15)
	pose(472, 0)
	// The base is a degrade here (a control map, no color map): the constant roughness of its
	// family (layer1_base_roughness) is its matiere.
	// No layerN_enable_roughness / _metallic is declared: both layers mix their roughness and
	// metal (the shader without a switch is the game's default).
	p := ParametresShader{nomsCouches[0].controle: 116, nomsCouches[1].controle: 336, nomsCouches[1].opacite: 296, nomsHauteur[0].echelle: 108, nomsHauteur[0].accumulation: 112, nomsHauteur[1].echelle: 268, nomsHauteur[1].plage: 288, nomsHauteur[1].accumulation: 292, nomsMatiere[1][0]: 460, nomsMatiere[1][1]: 464, nomRugositeBase: 500}
	pose(500, 0.3) // layer1_base_roughness
	got := couchesDeNiveau(p, postprocessLu{constantes: c, textures: map[int]uint32{116: 2, 336: 3}})
	if got == nil || len(got.Couches) != 2 {
		t.Fatalf("couches %+v", got)
	}
	a, b := got.Couches[0], got.Couches[1]
	if a.Controle != 2 || a.Hauteur == nil || a.Hauteur.Echelle != 1 || a.Matiere == nil || a.Matiere.Blanc != float32(0.3) || a.Matiere.Noir != float32(0.3) {
		t.Fatalf("base controle %d hauteur %+v matiere %+v", a.Controle, a.Hauteur, a.Matiere)
	}
	// Layer 2's roughness is the control's blue times (white + black) + black.
	if b.Hauteur == nil || b.Hauteur.Plage != float32(0.9) || b.Hauteur.Accumulation != 1 || b.Matiere == nil || b.Matiere.Blanc != float32(0.18333) || b.Matiere.Noir != float32(0.15) {
		t.Fatalf("lecture %+v", b)
	}
	doc := &gltfDoc{}
	bin := &tamponGLB{}
	img := image.NewNRGBA(image.Rect(0, 0, 1, 1))
	copy(img.Pix, []byte{10, 20, 30, 40})
	g := &gltfMaterial{Extras: map[string]any{}}
	err := (&couchesGLB{}).applique(doc, bin, g, got, map[uint32]Texture{2: {Image: img}, 3: {Image: img}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(g.Extras)
	// No layer1_metallic here: the base metal is 0 (litMatiereBase).
	if !bytes.Contains(raw, []byte(`"hauteur":[0,0.9,1]`)) || !bytes.Contains(raw, []byte(`"matiere":[0.18333,0.15,0]`)) {
		t.Fatalf("export %s", raw)
	}
}

// TestNomsHauteurNiveau pins the coh height names (DXC traces of programs f0399499 (7e1afa31) and
// 7ac74a0a (3ee58c8d), 2026-11-25) to the murmur3 of their lowercase spellings.
func TestNomsHauteurNiveau(t *testing.T) {
	simple := func(nom string, h uint32) {
		if h == 0 {
			return
		}
		if got := uint32(mapvar.LabelHash(nom)); got != h {
			t.Errorf("%s: %08x != %08x", nom, got, h)
		}
	}
	simple("layer1_coh_texture_texture", nomHauteurCoh)
	simple("macro_coh_texture_texture", nomHauteurMacro)
	simple("layer1_height_scale", nomEchelleHauteurCoh)
	simple("macro_height_scale", nomEchelleHauteurMacro)
	simple("macro_normal_intensity", nomIntensiteHauteurMac)
	pre := [...]string{"", "layer2_", "layer3_", "layer4_"}
	for i := 1; i < 4; i++ {
		m := nomsHauteurNiveaux[i]
		simple(pre[i]+"height_offset", m.decalage)
		simple(pre[i]+"curvature_height_influence", m.courbure)
		simple(pre[i]+"occlusion_height_influence", m.occlusion)
		simple(pre[i]+"invertheightblend", m.inversion)
		simple(pre[i]+"invert_current_height", m.inversionCourante)
		simple(pre[i]+"previous_height_influence", m.precedente)
		simple(pre[i]+"occlude_macro", m.occludeMacro)
	}
}

// TestLectureHauteurNiveau : a level shader whose base layer carries no layer1_heightscale reads
// its height from a coh texture, in the macro variant (macro_height_scale + macro_coh_texture,
// shader 7e1afa31) and the coh variant (layer1_height_scale + layer1_coh_texture, 3ee58c8d and
// kin), with the layers' own blend settings.
func TestLectureHauteurNiveau(t *testing.T) {
	c := make([]byte, 1024)
	pose := func(o int, v float32) { binary.LittleEndian.PutUint32(c[o:], math.Float32bits(v)) }
	pose(12, 0.5) // height scale
	pose(16, 2)   // normal intensity
	pose(20, 1)   // layer2_heightscale
	pose(24, 0.9) // layer2_heightblendrange
	pose(28, 1)   // layer2_heightaccumulation
	pose(32, 0.1) // layer2_height_offset
	pose(36, 0.3) // layer2_curvature_height_influence
	pose(40, 0.4) // layer2_occlusion_height_influence
	pose(44, 1)   // inversion
	pose(48, 0.2) // layer2_previous_height_influence
	pose(52, 1)   // layer2_occlude_macro
	macro := ParametresShader{
		nomsCouches[0].controle: 116,
		nomEchelleHauteurMacro:   12,
		nomHauteurMacro:          100,
		nomIntensiteHauteurMac:   16,
		nomsCouches[1].controle:  336,
		nomsHauteur[1].echelle:   20, nomsHauteur[1].plage: 24, nomsHauteur[1].accumulation: 28,
		nomsHauteurNiveaux[1].decalage:        32,
		nomsHauteurNiveaux[1].courbure:        36,
		nomsHauteurNiveaux[1].occlusion:       40,
		nomsHauteurNiveaux[1].inversionCourante: 44,
		nomsHauteurNiveaux[1].precedente:       48,
		nomsHauteurNiveaux[1].occludeMacro:     52,
	}
	got := couchesDeNiveau(macro, postprocessLu{constantes: c, textures: map[int]uint32{116: 2, 100: 9, 336: 3}})
	if got == nil || len(got.Couches) != 2 {
		t.Fatalf("couches %+v", got)
	}
	// The base texture is the material's bitmap bound to the macro_coh_texture_texture register.
	if h := got.HauteurNiveau; h == nil || h.Variante != "macro" || h.Texture != 9 || h.Echelle != 0.5 || h.IntensiteNormale != 2 {
		t.Fatalf("hauteurNiveau %+v", h)
	}
	if l := got.Couches[1].Hauteur; l == nil || l.Echelle != 1 || l.Plage != 0.9 || l.Accumulation != 1 ||
		l.Decalage != 0.1 || l.Courbure != 0.3 || l.Occlusion != 0.4 || l.Inversion != 1 || l.Precedente != 0.2 || l.OccludeMacro != 1 {
		t.Fatalf("layer2 hauteur %+v", l)
	}
	// coh variant: layer1_height_scale + layer1_coh_texture, the inversion from
	// layer2_invertheightblend.
	coh := ParametresShader{
		nomsCouches[0].controle:         116,
		nomEchelleHauteurCoh:            12,
		nomHauteurCoh:                   100,
		nomsCouches[0].intensiteNormale: 16,
		nomsCouches[1].controle:         336,
		nomsHauteur[1].echelle:          20, nomsHauteur[1].plage: 24,
		nomsHauteurNiveaux[1].inversion: 44,
	}
	got = couchesDeNiveau(coh, postprocessLu{constantes: c, textures: map[int]uint32{116: 2, 100: 9, 336: 3}})
	if got == nil || len(got.Couches) != 2 {
		t.Fatalf("couches %+v", got)
	}
	if h := got.HauteurNiveau; h == nil || h.Variante != "coh" || h.Texture != 9 || h.Echelle != 0.5 || h.IntensiteNormale != 2 {
		t.Fatalf("hauteurNiveau %+v", h)
	}
	if l := got.Couches[1].Hauteur; l == nil || l.Inversion != 1 {
		t.Fatalf("layer2 hauteur %+v", l)
	}
	// The shaders declare the inversion and occlude_macro as `bool`, which materials store as the
	// integer 1 (b005f47a's layer2_invertHeightBlend): read as a float that is 1e-45, still set.
	binary.LittleEndian.PutUint32(c[44:], 1)
	got = couchesDeNiveau(coh, postprocessLu{constantes: c, textures: map[int]uint32{116: 2, 100: 9, 336: 3}})
	if l := got.Couches[1].Hauteur; l == nil || l.Inversion != 1 {
		t.Fatalf("integer bool inversion: %+v", l)
	}
	binary.LittleEndian.PutUint32(c[44:], 0)
	got = couchesDeNiveau(coh, postprocessLu{constantes: c, textures: map[int]uint32{116: 2, 100: 9, 336: 3}})
	if l := got.Couches[1].Hauteur; l == nil || l.Inversion != 0 {
		t.Fatalf("inversion off: %+v", l)
	}
	// A shader that declares neither scale keeps no height source at all.
	sans := couchesDeNiveau(ParametresShader{nomsCouches[0].controle: 116, nomsCouches[1].controle: 336}, postprocessLu{constantes: c, textures: map[int]uint32{116: 2, 336: 3}})
	if sans == nil || sans.HauteurNiveau != nil {
		t.Fatalf("hauteurNiveau %+v", sans)
	}
}

func TestNomsMatiere(t *testing.T) {
	noms := []string{"roughness_white", "roughness_black", "metallic"}
	for i := range nomsMatiere {
		for j, h := range nomsMatiere[i] {
			nom := [...]string{"layer1_", "layer2_", "layer3_", "layer4_"}[i] + noms[j]
			if got := uint32(mapvar.LabelHash(nom)); got != h {
				t.Errorf("%s : %08x != %08x", nom, got, h)
			}
		}
	}
}

// TestBaseRugositePente : when a shader declares both the layer-1 constant roughness
// (layer1_base_roughness) and the roughness pair (layer1_roughness_white/black), the pair is the
// surface's law (the game's formula, control x white + black) and the constant is only a default.
func TestBaseRugositePente(t *testing.T) {
	c := make([]byte, 1024)
	pose := func(o int, v float32) { binary.LittleEndian.PutUint32(c[o:], math.Float32bits(v)) }
	pose(108, 1)
	pose(112, 1)
	// layer1_roughness_white = 0.2 (a slope), layer1_roughness_black = 0.75 (an offset),
	// layer1_base_roughness = 0.3: the pair, not the constant, must win.
	pose(40, 0.2)
	pose(44, 0.75)
	pose(500, 0.3)
	p := ParametresShader{
		nomsCouches[0].controle: 116,
		nomsHauteur[0].echelle:  108, nomsHauteur[0].accumulation: 112,
		nomsMatiere[0][0]: 40, nomsMatiere[0][1]: 44,
		nomRugositeBase: 500,
	}
	got := couchesDeNiveau(p, postprocessLu{constantes: c, textures: map[int]uint32{116: 2}})
	if got == nil || len(got.Couches) != 1 {
		t.Fatalf("couches %+v", got)
	}
	m := got.Couches[0].Matiere
	if m == nil || m.Blanc != float32(0.95) || m.Noir != float32(0.75) {
		t.Fatalf("base matiere %+v (want Blanc=0.95, Noir=0.75)", m)
	}
}

// TestCanauxCohOpaque : the coh height texture is exported with an opaque alpha so no browser
// decoder premultiplies R/G/B (curvature, occlusion, height); a one-channel format repeats its
// channel on R, G, B.
func TestCanauxCohOpaque(t *testing.T) {
	src := image.NewNRGBA(image.Rect(0, 0, 1, 1))
	copy(src.Pix, []byte{170, 82, 99, 40})
	got := canauxCoh(Texture{Image: src})
	want := []byte{170, 82, 99, 255}
	if len(got.Pix) != 4 || got.Pix[0] != want[0] || got.Pix[1] != want[1] || got.Pix[2] != want[2] || got.Pix[3] != want[3] {
		t.Fatalf("4 canaux : %v != %v", got.Pix, want)
	}
	mono := image.NewNRGBA(image.Rect(0, 0, 1, 1))
	copy(mono.Pix, []byte{50, 0, 0, 0})
	gm := canauxCoh(Texture{Image: mono, Monocanal: true})
	if gm.Pix[0] != 50 || gm.Pix[1] != 50 || gm.Pix[2] != 50 || gm.Pix[3] != 255 {
		t.Fatalf("monocanal : %v", gm.Pix)
	}
}

func TestImagesHauteurConserventCanaux(t *testing.T) {
	src := image.NewNRGBA(image.Rect(0, 0, 1, 1))
	copy(src.Pix, []byte{170, 82, 99, 242})
	doc := &gltfDoc{}
	bin := &tamponGLB{}
	cg := &couchesGLB{images: map[cleImage]int{}}
	for _, cas := range []struct {
		role roleImage
		want color.NRGBA
	}{
		{imageMacroHauteur, color.NRGBA{82, 99, 242, 170}},
		{imageControleHauteur, color.NRGBA{242, 82, 170, 99}},
	} {
		index, err := cg.texture(doc, bin, cleImage{1, cas.role}, map[uint32]Texture{1: {Image: src}})
		if err != nil {
			t.Fatal(err)
		}
		v := doc.BufferViews[doc.Images[doc.Textures[index].Source].BufferView]
		im, err := png.Decode(bytes.NewReader(bytes.Join(bin.blocs, nil)[v.ByteOffset : v.ByteOffset+v.ByteLength]))
		if err != nil {
			t.Fatal(err)
		}
		got := color.NRGBAModel.Convert(im.At(0, 0)).(color.NRGBA)
		if got != cas.want {
			t.Errorf("role %v : %v != %v", cas.role, got, cas.want)
		}
	}
}
