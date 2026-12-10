// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, 2026-11-29. The film shaders' decoded alpha
// (film_alpha.go).
package himap

import (
	"encoding/binary"
	"image"
	"math"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// TestFilmAlphaNoms pins the film alpha's parameter names to the murmur3 of their spellings.
func TestFilmAlphaNoms(t *testing.T) {
	for nom, h := range map[string]uint32{
		"alpha_map_texture": nomCarteAlpha,
		"alpha_Scale":       nomAlphaEchelle, "alpha_Bias": nomAlphaBiais, "alpha_Density": nomAlphaDensite,
		"alpha_scale": nomAlphaEchelleMin, "alpha_bias": nomAlphaBiaisMin, "alpha_density": nomAlphaDensiteMin,
	} {
		if got := uint32(mapvar.LabelHash(nom)); got != h {
			t.Errorf("%s: %08x != %08x", nom, got, h)
		}
	}
}

// rouge: a 2x2 image whose red is `r` (the alpha map's channel), its alpha full.
func rouge(r ...uint8) *image.NRGBA {
	im := image.NewNRGBA(image.Rect(0, 0, 2, 2))
	for i := range 4 {
		im.Pix[4*i], im.Pix[4*i+3] = r[i%len(r)], 255
	}
	return im
}

// TestFilmAlphaCouverture: the coverage is the mean of saturate(alpha_Scale x red + alpha_Bias)
// over the alpha map (the depth fade left out). 1c0890f9's values (scale 1, bias 0, density 0,
// dam-pool-film.md) give its alpha map's red mean; c780a68e's (scale 0.4442) at its map's mean red
// 69.8/255 give 0.12; a bias of 1 covers fully, like a surface the game draws solid.
func TestFilmAlphaCouverture(t *testing.T) {
	for _, c := range []struct {
		nom  string
		a    AlphaFilm
		im   *image.NRGBA
		want float64
	}{
		{"1c0890f9", AlphaFilm{Echelle: 1}, rouge(66, 197, 117, 90), (66 + 197 + 117 + 90) / 4.0 / 255},
		{"c780a68e", AlphaFilm{Echelle: 0.4442, Densite: 0.05}, rouge(70), 0.4442 * 70 / 255},
		{"full", AlphaFilm{Echelle: 1, Biais: 1}, rouge(10), 1},
		{"negative", AlphaFilm{Echelle: 1, Biais: -1}, rouge(200), 0},
	} {
		got, ok := c.a.couverture(Texture{Image: c.im})
		if !ok || math.Abs(got-c.want) > 1e-6 {
			t.Errorf("%s: %v %v, want %v", c.nom, got, ok, c.want)
		}
	}
	if _, ok := (AlphaFilm{Echelle: 1}).couverture(Texture{}); ok {
		t.Error("coverage of an unread map")
	}
}

// TestFilmAlphaParNoms: a film shader's material reads its alpha map and three scalars by name,
// in either spelling; another shader, or a material without its alpha map, reads none. Once the
// map's textures are read, the coverage is set and decides the film (FilmDegrade).
func TestFilmAlphaParNoms(t *testing.T) {
	c := make([]byte, 288)
	put := func(o int, v float32) { binary.LittleEndian.PutUint32(c[o:], math.Float32bits(v)) }
	put(268, 0.25) // alpha_Bias, 2abae03b's own byte
	put(272, 0.5)  // alpha_Scale
	put(276, 0.05) // alpha_Density
	pp := postprocessLu{constantes: c, textures: map[int]uint32{192: 0xf82cb0bf}}
	params := ParametresShader{nomCarteAlpha: 192, nomAlphaBiais: 268, nomAlphaEchelleMin: 272, nomAlphaDensite: 276}
	a := alphaFilmParNoms(0x2abae03b, params, pp)
	if a == nil || *a != (AlphaFilm{Carte: 0xf82cb0bf, Echelle: 0.5, Biais: 0.25, Densite: 0.05}) {
		t.Fatalf("alpha %+v", a)
	}
	if alphaFilmParNoms(0x71ea41c5, params, pp) != nil {
		t.Error("a shader outside shadersAlphaFilm reads a film alpha")
	}
	if alphaFilmParNoms(0x2abae03b, params, postprocessLu{constantes: c, textures: map[int]uint32{}}) != nil {
		t.Error("a material without its alpha map reads a film alpha")
	}
	delete(params, nomAlphaDensite)
	if alphaFilmParNoms(0x2abae03b, params, pp) != nil {
		t.Error("a film alpha without alpha_Density")
	}

	m := &MaillageMonde{
		Materiaux: map[uint32]Materiau{
			1: {ID: 1, Shader: 0x2abae03b, Melange: MelangeAlpha, Couches: &Couches{Couches: []Couche{{Sorte: CoucheDegrade}}}, AlphaFilm: a},
			2: {ID: 2, Shader: 0x2abae03b, Melange: MelangeAlpha, Couches: &Couches{Couches: []Couche{{Sorte: CoucheDegrade}}}, AlphaFilm: &AlphaFilm{Carte: 7, Echelle: 1, Biais: 1}},
		},
		TexturesCouches: map[uint32]Texture{0xf82cb0bf: {Image: rouge(102)}, 7: {Image: rouge(5)}},
	}
	m.calculeCouverturesFilms()
	film, plein := m.Materiaux[1], m.Materiaux[2]
	if film.CouvertureFilm == nil || math.Abs(float64(*film.CouvertureFilm)-(0.5*102/255+0.25)) > 1e-6 || !film.FilmDegrade() || film.Opaque() {
		t.Errorf("film: coverage %v film %v opaque %v", film.CouvertureFilm, film.FilmDegrade(), film.Opaque())
	}
	if plein.CouvertureFilm == nil || *plein.CouvertureFilm != 1 || plein.FilmDegrade() || !plein.Opaque() {
		t.Errorf("full cover: coverage %v film %v opaque %v", plein.CouvertureFilm, plein.FilmDegrade(), plein.Opaque())
	}
}

// TestEmetteurAlphaGLB (LOCAL-CHANGE (infinite-theater-3d, onyx), 2026-11-29): an alpha-blended
// emitter (blend 3) writes its picture with its own alpha (PNG, imageCouleurAlpha) for the
// viewer's normal blend; an additive one keeps the picture with its alpha folded into the color
// (JPEG, imageEmissionAlpha), what an additive blend adds.
func TestEmetteurAlphaGLB(t *testing.T) {
	for _, c := range []struct {
		melange ModeMelange
		mime    string
	}{{MelangeAlpha, mimePNG}, {MelangeAlphaPremultiplie, mimePNG}, {MelangeAdditif, mimeJPEG}} {
		const bitmap = 0x11
		mat := Materiau{ID: 0x22, Melange: c.melange, Emissif: &Emissif{Couleur: [3]float32{1, 1, 1}, Force: 2, Bitmap: bitmap}}
		m := &MaillageMonde{Materiaux: map[uint32]Materiau{mat.ID: mat}, TexturesCouches: map[uint32]Texture{bitmap: {Image: alphaUni(90)}}}
		doc := &gltfDoc{}
		e := ecrivainMateriaux{doc: doc, bin: &tamponGLB{}, m: m, rangs: map[matKey]int{}}
		g := doc.Materials[e.rang(mat.ID)]
		if e.err != nil || g.EmissiveTexture == nil {
			t.Fatalf("blend %d: no emissive texture: %v", c.melange, e.err)
		}
		if got := doc.Images[doc.Textures[g.EmissiveTexture.Index].Source].MimeType; got != c.mime {
			t.Errorf("blend %d: picture %s, want %s", c.melange, got, c.mime)
		}
	}
}
