package himap

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"math"
	"testing"

	"github.com/JGtm/halo-infinite-files-reader/mapvar"
)

func constantesAvec(taille int, valeurs map[int]float32) []byte {
	b := make([]byte, taille)
	for o, v := range valeurs {
		binary.LittleEndian.PutUint32(b[o:], math.Float32bits(v))
	}
	return b
}

// TestEmissifDuShader : la table des deux shaders lumineux, les materiaux eteints et les shaders
// inconnus.
func TestEmissifDuShader(t *testing.T) {
	illum := constantesAvec(16, map[int]float32{0: 1, 4: 0.565, 8: 0, 12: 1})
	if e := emissifDuShader(0x779fc911, illum); e == nil || e.Couleur != [3]float32{1, 0.565, 0} || e.Force != 1 {
		t.Fatalf("illum_full : %+v", e)
	}
	// diffuse_emissive (LOCAL-CHANGE (infinite-theater-3d, onyx)): emissive_intensity at +236 times
	// emissive_amount at +240 clamped to [0, 1] (shbc 71008707). Aquarius' amber lamp material
	// 32fdf74b: intensity 80, amount 0.7, so 56; the swapped read gave 0.7. Its map is read by red.
	diffus := constantesAvec(256, map[int]float32{224: 0.991, 228: 0.761, 232: 0.292, 236: 80, 240: 0.7})
	if e := emissifDuShader(0x3c7906af, diffus); e == nil || math.Abs(float64(e.Force-56)) > 1e-4 || !e.CanalRouge {
		t.Fatalf("diffuse_emissive : %+v", e)
	}
	// An amount above 1 leaves the force at its intensity alone.
	plein := constantesAvec(256, map[int]float32{224: 1, 228: 1, 232: 1, 236: 3, 240: 2.9})
	if e := emissifDuShader(0x3c7906af, plein); e == nil || e.Force != 3 {
		t.Fatalf("diffuse_emissive amount > 1 : %+v", e)
	}
	eteint := constantesAvec(256, map[int]float32{224: 1, 228: 1, 232: 1, 236: 0, 240: 1})
	if e := emissifDuShader(0x3c7906af, eteint); e != nil {
		t.Fatalf("quantite nulle : %+v", e)
	}
	if e := emissifDuShader(0x3c7906af, illum); e != nil {
		t.Fatalf("constantes trop courtes : %+v", e)
	}
	if e := emissifDuShader(0x12345678, illum); e != nil {
		t.Fatalf("shader inconnu : %+v", e)
	}
	// LOCAL-CHANGE (infinite-theater-3d): illum, the BR75's light strip (Ekur's export).
	bande := constantesAvec(112, map[int]float32{0: 9, 12: 9, 32: 0, 36: 0.178, 40: 1, 44: 5})
	if e := emissifDuShader(shaderIllum, bande); e == nil || e.Couleur != [3]float32{0, 0.178, 1} || e.Force != 5 {
		t.Fatalf("illum : %+v", e)
	}
	if e := emissifDuShader(shaderIllum, constantesAvec(112, map[int]float32{32: 1, 36: 1, 40: 1})); e != nil {
		t.Fatalf("illum eteint : %+v", e)
	}
	// energie (LOCAL-CHANGE (infinite-theater-3d)): force seule, couleur dans la carte de teinte.
	energie := constantesAvec(96, map[int]float32{92: 20})
	if e := emissifDuShader(shaderEnergie, energie); e == nil || e.Couleur != [3]float32{1, 1, 1} || e.Force != 20 {
		t.Fatalf("energie : %+v", e)
	}
	if e := emissifDuShader(shaderEnergie, constantesAvec(96, map[int]float32{92: 0})); e != nil {
		t.Fatalf("energie eteinte : %+v", e)
	}
	if e := emissifDuShader(shaderEnergie, constantesAvec(92, nil)); e != nil {
		t.Fatalf("energie trop courte : %+v", e)
	}
}

// TestBitmapEmissifIllum (LOCAL-CHANGE (infinite-theater-3d)): illum's light is its color map.
func TestBitmapEmissifIllum(t *testing.T) {
	if got := bitmapEmissif(shaderIllum, map[int]uint32{0: 0xC, 48: 10098}); got != 0xC {
		t.Fatalf("illum : %#x", got)
	}
}

// TestBitmapEmissifEnergie (LOCAL-CHANGE (infinite-theater-3d)): the energy shader's tint map
// sits at its slot 68.
func TestBitmapEmissifEnergie(t *testing.T) {
	if got := bitmapEmissif(shaderEnergie, map[int]uint32{68: 0x2756, 32: 0x2772}); got != 0x2756 {
		t.Fatalf("energie : %#x", got)
	}
}

// TestEmissifParNoms (LOCAL-CHANGE (infinite-theater-3d)): the forms read by parameter names,
// with the layouts of Streets' holographic sign shader (6eb5a1b6) and neon shader (14f680a0).
func TestEmissifParNoms(t *testing.T) {
	enseigne := ParametresShader{nomScanlineMapTexture: 1, nomParallaxDepth: 52, nomEmissiveMapTexture: 0,
		nomEmissiveMap: 0, nomColorTint: 32, nomIntensity: 44, nomOpacity: 48}
	pp := postprocessLu{
		textures:   map[int]uint32{0: 0x96380e41, 64: 0xfb2438bd},
		transfos:   map[int]int{0: 1, 64: 5},
		constantes: constantesAvec(176, map[int]float32{16: 2, 20: 1, 24: 0.5, 32: 1, 36: 0.5, 40: 0.25, 44: 5, 48: 0.6}),
	}
	e := emissifParNoms(enseigne, pp)
	if e == nil || e.Couleur != [3]float32{1, 0.5, 0.25} || math.Abs(float64(e.Force-3)) > 1e-6 || e.Bitmap != 0x96380e41 || !e.Image {
		t.Fatalf("enseigne : %+v", e)
	}
	if e.Transfo == nil || *e.Transfo != (Transfo{Echelle: [2]float32{2, 1}, Decalage: [2]float32{0.5, 0}}) {
		t.Fatalf("transformation : %+v", e.Transfo)
	}
	// Without the names that tell the family apart, generic names light nothing.
	generique := ParametresShader{nomColorTint: 32, nomIntensity: 44, nomOpacity: 48, nomEmissiveMap: 0}
	if e := emissifParNoms(generique, pp); e != nil {
		t.Fatalf("shader generique : %+v", e)
	}
	neon := ParametresShader{nomBaseEmissiveDetailTexture: 4, nomBaseEmissiveDetailMap: 168,
		nomBaseEmissiveCouleurDetail: 224, nomBaseEmissiveIntensity: 236, nomBaseEmissiveAmount: 240}
	pn := postprocessLu{textures: map[int]uint32{4: 0xfd471219, 168: 0xec18d5b4}, transfos: map[int]int{168: -1},
		constantes: constantesAvec(304, map[int]float32{224: 0.745, 228: 0.018, 232: 0.745, 236: 120, 240: 1})}
	e = emissifParNoms(neon, pn)
	if e == nil || e.Force != 120 || e.Bitmap != 0xec18d5b4 || e.Image || e.Couleur[1] != 0.018 {
		t.Fatalf("neon : %+v", e)
	}
	// Dark: a zero intensity or a black color.
	pn.constantes = constantesAvec(304, map[int]float32{224: 1, 228: 1, 232: 1, 236: 0, 240: 1})
	if e := emissifParNoms(neon, pn); e != nil {
		t.Fatalf("neon eteint : %+v", e)
	}
	if e := emissifParNoms(nil, pn); e != nil {
		t.Fatalf("sans parametres : %+v", e)
	}
}

// TestEmissifQuantiteClamp (LOCAL-CHANGE (infinite-theater-3d, onyx)): the diffuse_emissive
// amount is clamped to [0, 1] before multiplying it in (the game does min(1, amount)); a negative
// amount darkens the light.
func TestEmissifQuantiteClamp(t *testing.T) {
	moitie := constantesAvec(256, map[int]float32{224: 1, 228: 1, 232: 1, 236: 0.5, 240: 0.7})
	if e := emissifDuShader(0x3c7906af, moitie); e == nil || math.Abs(float64(e.Force-0.35)) > 1e-6 {
		t.Fatalf("amount 0.5 : %+v", e)
	}
	negatif := constantesAvec(256, map[int]float32{224: 1, 228: 1, 232: 1, 236: 2, 240: -0.7})
	if e := emissifDuShader(0x3c7906af, negatif); e != nil {
		t.Fatalf("amount negatif : %+v", e)
	}
}

// TestMasqueCanalEmissionCourbe (LOCAL-CHANGE (infinite-theater-3d, onyx)): a channel mask keeps
// the value the game samples: raw on a curve-3 (linear view) bitmap, sRGB-decoded on a curve-5 one;
// the written grey is sRGB, so glTF's sRGB decode gives that value back.
func TestMasqueCanalEmissionCourbe(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, 1, 1))
	copy(img.Pix, []uint8{128, 40, 10, 255})
	lin := masqueCanalEmission(Texture{Image: img}, MasqueCanalR)
	if got, want := lin.Pix[0], lineaireVersSRGB(128.0/255); got != want || lin.Pix[1] != got || lin.Pix[2] != got {
		t.Fatalf("curve 3 : %v, want %d", lin.Pix[:4], want)
	}
	srgb := masqueCanalEmission(Texture{Image: img, SRGB: true}, MasqueCanalR)
	if srgb.Pix[0] != 128 {
		t.Fatalf("curve 5 : %v, want 128", srgb.Pix[:4])
	}
}

// TestEmissifParNomsSelfIllum (LOCAL-CHANGE (infinite-theater-3d, onyx)): the color +
// self-illumination family (0x3942d91f) is read by name; the intensity alone drives
// the light (no amount), the map masks it, and the family lights even where no other form does.
func TestEmissifParNomsSelfIllum(t *testing.T) {
	params := ParametresShader{nomSelfIllumMap: 0, nomSelfIllumMapSamp: 100, nomSelfIllumTint: 32,
		nomSelfIllumIntensity: 44}
	pp := postprocessLu{textures: map[int]uint32{100: 0x40e250b7},
		constantes: constantesAvec(48, map[int]float32{32: 0.2, 36: 0.4, 40: 0.9, 44: 5})}
	e := emissifParNoms(params, pp)
	if e == nil || e.Couleur != [3]float32{0.2, 0.4, 0.9} || e.Force != 5 || e.Bitmap != 0x40e250b7 {
		t.Fatalf("self-illum : %+v", e)
	}
	// No map bound: the light is still read (uniform), just without its mask.
	delete(pp.textures, 100)
	if o := emissifParNoms(params, pp); o == nil || o.Couleur != [3]float32{0.2, 0.4, 0.9} || o.Force != 5 || o.Bitmap != 0 {
		t.Fatalf("self-illum sans carte : %+v", o)
	}
	// Dark: a zero intensity leaves it out.
	pp2 := postprocessLu{constantes: constantesAvec(48, map[int]float32{32: 0.2, 36: 0.4, 40: 0.9, 44: 0})}
	if e := emissifParNoms(params, pp2); e != nil {
		t.Fatalf("self-illum eteinte : %+v", e)
	}
	// Without the family's required names it is not recognized at all.
	sans := ParametresShader{nomSelfIllumTint: 32, nomSelfIllumIntensity: 44}
	if e := emissifParNoms(sans, pp); e != nil {
		t.Fatalf("sans self_illum_map : %+v", e)
	}
}

// TestEmissifParNomsSelfIllumSi (LOCAL-CHANGE (infinite-theater-3d, onyx)): the si family
// (0x6e92ea13) is read by name: selfillum_map masks si_color x si_intensity (no amount); without
// the selfillum_map record it is not recognized at all.
func TestEmissifParNomsSelfIllumSi(t *testing.T) {
	params := ParametresShader{nomSelfillumMap: 1, nomSelfillumMapSamp: 32, nomSiColor: 80, nomSiIntensity: 92}
	pp := postprocessLu{textures: map[int]uint32{32: 0x9f79e62f},
		constantes: constantesAvec(128, map[int]float32{80: 0.2, 84: 0.4, 88: 0.9, 92: 5})}
	e := emissifParNoms(params, pp)
	if e == nil || e.Couleur != [3]float32{0.2, 0.4, 0.9} || e.Force != 5 || e.Bitmap != 0x9f79e62f {
		t.Fatalf("si self-illum : %+v", e)
	}
	// Without the selfillum_map record it is not recognized at all.
	sans := ParametresShader{nomSelfillumMapSamp: 32, nomSiColor: 80, nomSiIntensity: 92}
	if o := emissifParNoms(sans, pp); o != nil {
		t.Fatalf("sans selfillum_map : %+v", o)
	}
}

// TestEmissifParNomsSurfaceGlow (LOCAL-CHANGE (infinite-theater-3d)): the Inferno Bandit's lava,
// material 42b09267 (shader c1505561), with its own constants (libtool material 42b09267 -shader):
// si_color_tint (1, 1, 1) at +0, si_intensity 2 at +12, si_amount 0.87254906 at +16, the color map
// 7a30e2ec at slot 20 with its transform in register 2, surface_color_tint (1, 1, 1) at +48. The
// light is the color map times min(1, si_amount) x si_intensity, and its time function on +16 is
// carried as a force animation.
func TestEmissifParNomsSurfaceGlow(t *testing.T) {
	params := ParametresShader{nomSiColorTint: 0, nomSiIntensity: 12, nomSiAmount: 16, nomSurfaceColorMapSamp: 20,
		nomSurfaceColorMapTexture: 0, nomSurfaceColorTint: 48}
	pp := postprocessLu{textures: map[int]uint32{20: 0x7a30e2ec}, transfos: map[int]int{20: 2},
		constantes: constantesAvec(288, map[int]float32{0: 1, 4: 1, 8: 1, 12: 2, 16: 0.87254906, 32: 1, 36: 1,
			48: 1, 52: 1, 56: 1})}
	e := emissifParNoms(params, pp)
	if e == nil || e.Couleur != [3]float32{1, 1, 1} || e.Bitmap != 0x7a30e2ec || e.Image || e.Ecran {
		t.Fatalf("lava: %+v", e)
	}
	if want := float32(2 * 0.87254906); math.Abs(float64(e.Force-want)) > 1e-6 {
		t.Fatalf("lava force %v, want %v", e.Force, want)
	}
	if e.Transfo == nil || e.Transfo.Echelle != [2]float32{1, 1} || e.octets.quantite != 16 {
		t.Fatalf("lava transform / amount byte: %+v %+v", e.Transfo, e.octets)
	}
	// surface_color_tint multiplies the color; si_amount above 1 counts as 1.
	pp.constantes = constantesAvec(288, map[int]float32{0: 1, 4: 1, 8: 1, 12: 2, 16: 3, 32: 1, 36: 1,
		48: 0.5, 52: 1, 56: 0.25})
	e = emissifParNoms(params, pp)
	if e == nil || e.Couleur != [3]float32{0.5, 1, 0.25} || e.Force != 2 {
		t.Fatalf("lava tint / amount clamp: %+v", e)
	}
	// Without si_amount the family is not recognized (a shader with si_color_tint alone).
	sans := ParametresShader{nomSiColorTint: 0, nomSiIntensity: 12, nomSurfaceColorMapSamp: 20, nomSurfaceColorMapTexture: 0}
	if o := emissifParNoms(sans, pp); o != nil {
		t.Fatalf("without si_amount: %+v", o)
	}
}

// TestBordureEnseigne (LOCAL-CHANGE (infinite-theater-3d, onyx)): shader 6eb5a1b6's light takes
// min(1, opacity) and its border mask (slot 108, transform register 8, min_value +104,
// border_edge_intensity by name); another shader of the same form is left as the form read it.
func TestBordureEnseigne(t *testing.T) {
	params := ParametresShader{nomScanlineMapTexture: 1, nomParallaxDepth: 52, nomEmissiveMapTexture: 0,
		nomEmissiveMap: 0, nomColorTint: 32, nomIntensity: 44, nomOpacity: 48, nomBorderEdgeIntensity: 120}
	pp := postprocessLu{
		textures: map[int]uint32{0: 0x96380e41, 64: 0xfb2438bd, enseigneEmplacementBord: 0x0349ff8d},
		transfos: map[int]int{0: 1, 64: 5, enseigneEmplacementBord: 8},
		constantes: constantesAvec(176, map[int]float32{16: 1, 20: 1, 32: 0.25, 36: 0.22, 44: 1000, 48: 3,
			enseigneOctetMinValue: 0.02, 120: 0.5, 128: 0.25, 132: 0.5, 136: 0, 140: 0.5}),
	}
	e := bordureEnseigne(shaderEnseigneHolo, emissifParNoms(params, pp), params, pp)
	if e == nil || e.Force != 1000 {
		t.Fatalf("clamped light: %+v", e)
	}
	b := e.Bordure
	want := BordureEmissive{Bitmap: 0x0349ff8d, Transfo: Transfo{Echelle: [2]float32{0.25, 0.5}, Decalage: [2]float32{0, 0.5}}, Plancher: 0.02, IntensiteBord: 0.5}
	if b == nil || *b != want {
		t.Fatalf("border: %+v", b)
	}
	// LOCAL-CHANGE (infinite-theater-3d): enable_stereoscopic (+148) off, so the picture goes out as
	// its RGB; on, its alpha is read and the RGB-only write does not apply.
	if !e.ImageRGB {
		t.Fatal("stereoscopic off: want ImageRGB")
	}
	stereo := postprocessLu{textures: pp.textures, constantes: constantesAvec(176, map[int]float32{32: 1, 44: 1000, 48: 1, enseigneOctetStereo: 1})}
	if o := bordureEnseigne(shaderEnseigneHolo, emissifParNoms(params, stereo), params, stereo); o == nil || o.ImageRGB {
		t.Fatalf("stereoscopic on: %+v", o)
	}
	// Another shader of the same form: unclamped, no border.
	if o := bordureEnseigne(0x67a9c589, emissifParNoms(params, pp), params, pp); o == nil || o.Force != 3000 || o.Bordure != nil {
		t.Fatalf("other shader: %+v", o)
	}
	// No border texture bound: the clamp still applies, no mask.
	delete(pp.textures, enseigneEmplacementBord)
	if o := bordureEnseigne(shaderEnseigneHolo, emissifParNoms(params, pp), params, pp); o == nil || o.Force != 1000 || o.Bordure != nil {
		t.Fatalf("unbound border: %+v", o)
	}
	// A non-positive opacity darkens the light.
	pp.constantes = constantesAvec(176, map[int]float32{32: 1, 44: 1000, 48: -1})
	if o := bordureEnseigne(shaderEnseigneHolo, &Emissif{Couleur: [3]float32{1, 1, 1}, Force: -1000, octets: cibleEmissive{intensite: 44, quantite: 48}}, params, pp); o != nil {
		t.Fatalf("dark sign: %+v", o)
	}
}

// TestEcritGLBEmissifBordure (LOCAL-CHANGE (infinite-theater-3d, onyx)): the sign's border mask
// goes out as a texture reference on TEXCOORD_1 with its transform, color space and floor terms.
func TestEcritGLBEmissifBordure(t *testing.T) {
	g := gltfMaterial{Extras: map[string]any{}}
	mask := image.NewNRGBA(image.Rect(0, 0, 2, 2))
	e := ecrivainMateriaux{doc: &gltfDoc{}, bin: &tamponGLB{}, m: &MaillageMonde{TexturesCouches: map[uint32]Texture{0x0349ff8d: {Image: mask, SRGB: true}}}}
	bord := &BordureEmissive{Bitmap: 0x0349ff8d, Transfo: Transfo{Echelle: [2]float32{0.25, 0.5}, Decalage: [2]float32{0, 0.5}}, Plancher: 0.02, IntensiteBord: 0.5}
	e.appliqueImages(&g, Materiau{Emissif: &Emissif{Couleur: [3]float32{0.25, 0.22, 0}, Force: 1000, Image: true, Bordure: bord}}, false)
	x, ok := g.Extras["emissionBordure"].(map[string]any)
	if !ok {
		t.Fatalf("extras: %+v", g.Extras)
	}
	if tex, _ := x["texture"].(int); tex < 0 || x["texCoord"] != jeuUVBordure || x["srgb"] != true ||
		x["scale"] != [2]float32{0.25, 0.5} || x["offset"] != [2]float32{0, 0.5} || x["minValue"] != float32(0.02) || x["borderIntensity"] != float32(0.5) {
		t.Fatalf("emissionBordure: %+v", x)
	}
	// An unread border texture writes no reference.
	g = gltfMaterial{Extras: map[string]any{}}
	e.m.TexturesCouches = map[uint32]Texture{}
	e.couches = couchesGLB{}
	e.appliqueImages(&g, Materiau{Emissif: &Emissif{Couleur: [3]float32{1, 1, 0}, Force: 5, Bordure: bord}}, false)
	if _, ok := g.Extras["emissionBordure"]; ok {
		t.Fatalf("unread border: %+v", g.Extras)
	}
}

// TestEcritGLBEnseigneImageRGB (LOCAL-CHANGE (infinite-theater-3d)): an additive sign whose shader
// never weighs its light by the picture's alpha (Emissif.ImageRGB) writes the picture's RGB as it is
// (imageEmissionEcran); any other additive emitter keeps its alpha folded in (imageEmissionAlpha).
func TestEcritGLBEnseigneImageRGB(t *testing.T) {
	const pic = 0x96380e41
	for _, c := range []struct {
		rgb  bool
		want roleImage
	}{{true, imageEmissionEcran}, {false, imageEmissionAlpha}} {
		img := image.NewNRGBA(image.Rect(0, 0, 2, 2))
		e := ecrivainMateriaux{doc: &gltfDoc{}, bin: &tamponGLB{}, m: &MaillageMonde{TexturesCouches: map[uint32]Texture{pic: {Image: img, SRGB: true}}}}
		g := gltfMaterial{Extras: map[string]any{}}
		e.appliqueImages(&g, Materiau{Melange: MelangeAdditif, Emissif: &Emissif{Couleur: [3]float32{1, 0.64, 0.53}, Force: 5, Bitmap: pic, Image: true, ImageRGB: c.rgb}}, false)
		if _, ok := e.couches.images[cleImage{pic, c.want}]; !ok || len(e.couches.images) != 1 {
			t.Fatalf("ImageRGB %v: images %+v, want role %d", c.rgb, e.couches.images, c.want)
		}
	}
}

// TestCouleurFoisAlpha (LOCAL-CHANGE (infinite-theater-3d)): a see-through emitter's picture.
func TestCouleurFoisAlpha(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, 2, 1))
	copy(img.Pix, []uint8{200, 100, 50, 255, 200, 100, 50, 0})
	got := couleurFoisAlpha(Texture{Image: img})
	if !bytes.Equal(got.Pix, []uint8{200, 100, 50, 255, 0, 0, 0, 255}) {
		t.Fatalf("pixels : %v", got.Pix)
	}
	if got := couleurFoisAlpha(Texture{Image: img, Monocanal: true}); !bytes.Equal(got.Pix, []uint8{200, 100, 50, 255, 200, 100, 50, 255}) {
		t.Fatalf("monocanal : %v", got.Pix)
	}
}

// TestCouleurOpaque (LOCAL-CHANGE (infinite-theater-3d, onyx)): an opaque emitter's picture keeps
// its RGB whatever its alpha (01f8ba5a reads the emissive map's RGB only); written as JPEG, a pixel
// of alpha 32 (Recharge's Elevator screen's line art) keeps its brightness instead of RGB x alpha.
func TestCouleurOpaque(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, 16, 16))
	for i := 0; i < len(img.Pix); i += 4 {
		copy(img.Pix[i:], []uint8{120, 160, 200, 32})
	}
	got := couleurOpaque(img)
	if !bytes.Equal(got.Pix[:8], []uint8{120, 160, 200, 255, 120, 160, 200, 255}) {
		t.Fatalf("pixels: %v", got.Pix[:8])
	}
	if img.Pix[3] != 32 {
		t.Fatal("the source was changed")
	}
	full := image.NewNRGBA(image.Rect(0, 0, 1, 1))
	copy(full.Pix, []uint8{1, 2, 3, 255})
	if couleurOpaque(full) != full {
		t.Fatal("an opaque picture is copied")
	}
	// A sub-image (its stride wider than its row) keeps its own pixels.
	sub := img.SubImage(image.Rect(4, 4, 6, 5)).(*image.NRGBA)
	if g := couleurOpaque(sub); g.Rect.Dx() != 2 || !bytes.Equal(g.Pix[:4], []uint8{120, 160, 200, 255}) {
		t.Fatalf("sub-image: %v %v", g.Rect, g.Pix)
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, couleurOpaque(img), &jpeg.Options{Quality: qualiteJPEG}); err != nil {
		t.Fatal(err)
	}
	dec, err := jpeg.Decode(&buf)
	if err != nil {
		t.Fatal(err)
	}
	if r, _, _, _ := dec.At(8, 8).RGBA(); r>>8 < 110 {
		t.Fatalf("JPEG red %d, want about 120 (RGB x alpha would be 15)", r>>8)
	}
}

// TestEmissifImageEcranSeulOpaque (LOCAL-CHANGE (infinite-theater-3d, onyx)): only a screen's
// picture is written opaque (imageEmissionEcran); any other opaque emitter keeps imageCouleur's
// write, byte for byte the JPEG of the image with its alpha (Streets' neon signs, fa04e237, read
// their detail map's red and green, and bitmap 4483f670 hides unrelated red and blue under it).
func TestEmissifImageEcranSeulOpaque(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, 16, 16))
	for i := 0; i < len(img.Pix); i += 4 {
		copy(img.Pix[i:], []uint8{120, 160, 200, 32})
	}
	ecrit := func(ecran bool) []byte {
		t.Helper()
		e := ecrivainMateriaux{doc: &gltfDoc{}, bin: &tamponGLB{}, m: &MaillageMonde{TexturesCouches: map[uint32]Texture{7: {Image: img}}}}
		g := gltfMaterial{Extras: map[string]any{}}
		e.appliqueImages(&g, Materiau{Emissif: &Emissif{Couleur: [3]float32{1, 0.5, 0}, Force: 5, Image: true, Bitmap: 7, Ecran: ecran}}, false)
		if len(e.doc.imagesDifferees) != 1 {
			t.Fatalf("ecran %v: %d images", ecran, len(e.doc.imagesDifferees))
		}
		b, err := e.doc.imagesDifferees[0].encode()
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	rouge := func(b []byte) uint32 {
		dec, err := jpeg.Decode(bytes.NewReader(b))
		if err != nil {
			t.Fatal(err)
		}
		r, _, _, _ := dec.At(8, 8).RGBA()
		return r >> 8
	}
	if r := rouge(ecrit(true)); r < 110 {
		t.Fatalf("screen: red %d, want about 120", r)
	}
	autre := ecrit(false)
	var avant bytes.Buffer
	if err := jpeg.Encode(&avant, img, &jpeg.Options{Quality: qualiteJPEG}); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(autre, avant.Bytes()) {
		t.Fatal("another emitter's picture changed")
	}
	if r := rouge(autre); r > 25 {
		t.Fatalf("another emitter: red %d, want about 15 (RGB x alpha, as before)", r)
	}
}

// TestEcritGLBEmissifImage (LOCAL-CHANGE (infinite-theater-3d)): a picture emitter is flagged in
// its extras.
func TestEcritGLBEmissifImage(t *testing.T) {
	g := gltfMaterial{Extras: map[string]any{}}
	e := ecrivainMateriaux{doc: &gltfDoc{}, bin: &tamponGLB{}, m: &MaillageMonde{}}
	e.appliqueImages(&g, Materiau{Emissif: &Emissif{Couleur: [3]float32{1, 1, 0}, Force: 5, Image: true}}, false)
	if g.Extras["emissionImage"] != true || g.EmissiveFactor == nil {
		t.Fatalf("extras : %+v", g)
	}
	g = gltfMaterial{Extras: map[string]any{}}
	e.appliqueImages(&g, Materiau{Emissif: &Emissif{Couleur: [3]float32{1, 1, 0}, Force: 5}}, false)
	if _, ok := g.Extras["emissionImage"]; ok {
		t.Fatalf("masque : %+v", g.Extras)
	}
}

// TestEcritGLBEmissif : couleur ramenee dans [0, 1], excedent dans la force, extension declaree
// une fois ; une force de 1 n'ecrit pas d'extension.
func TestEcritGLBEmissif(t *testing.T) {
	m := &MaillageMonde{
		Structure: GroupeMaillage{Sommets: []float32{0, 0, 0, 1, 0, 0, 0, 1, 0}, Indices: map[uint32][]uint32{1: {0, 1, 2}, 2: {0, 2, 1}}},
		Materiaux: map[uint32]Materiau{
			1: {ID: 1, Emissif: &Emissif{Couleur: [3]float32{2, 1, 0}, Force: 10}},
			2: {ID: 2, Emissif: &Emissif{Couleur: [3]float32{0, 0.5, 1}, Force: 1}},
		},
	}
	var buf bytes.Buffer
	if err := EcritGLB(&buf, m, "test", nil); err != nil {
		t.Fatal(err)
	}
	b := buf.Bytes()
	lenJSON := int(binary.LittleEndian.Uint32(b[12:]))
	var doc struct {
		ExtUsed   []string `json:"extensionsUsed"`
		Materials []struct {
			Name       string      `json:"name"`
			Emissive   *[3]float32 `json:"emissiveFactor"`
			Extensions struct {
				Strength *struct {
					Value float32 `json:"emissiveStrength"`
				} `json:"KHR_materials_emissive_strength"`
			} `json:"extensions"`
		} `json:"materials"`
	}
	if err := json.Unmarshal(bytes.TrimRight(b[20:20+lenJSON], " "), &doc); err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, x := range doc.ExtUsed {
		if x == extEmissiveStrength {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("extensionsUsed : %v", doc.ExtUsed)
	}
	for _, g := range doc.Materials {
		switch g.Name {
		case "mat_00000001":
			if g.Emissive == nil || *g.Emissive != [3]float32{1, 0.5, 0} || g.Extensions.Strength == nil || g.Extensions.Strength.Value != 20 {
				t.Fatalf("materiau 1 : %+v", g)
			}
		case "mat_00000002":
			if g.Emissive == nil || *g.Emissive != [3]float32{0, 0.5, 1} || g.Extensions.Strength != nil {
				t.Fatalf("materiau 2 : %+v", g)
			}
		}
	}
}

func TestPochoirDuShader(t *testing.T) {
	params := ParametresShader{0x9d5cd716: 16, 0xb4d4ff02: 28}
	b := constantesAvec(32, map[int]float32{16: 0.2, 20: 0.4, 24: 0.8, 28: 0.6})
	p := pochoirDuShader(0xc0b84a6a, params, b)
	if p == nil || p.Couleur != [3]float32{0.2, 0.4, 0.8} || p.Opacite != 0.6 {
		t.Fatalf("pochoir : %+v", p)
	}
	if pochoirDuShader(0, params, b) != nil || pochoirDuShader(0xc0b84a6a, nil, b) != nil || pochoirDuShader(0xc0b84a6a, params, b[:20]) != nil {
		t.Fatal("pochoir illisible accepte")
	}
}

func TestExtrasPochoir(t *testing.T) {
	g := materiauGLTF(1, map[uint32]Materiau{1: {Pochoir: &Pochoir{Couleur: [3]float32{0.2, 0.4, 0.8}, Opacite: 0.6}}})
	b, err := json.Marshal(g.Extras)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(b, []byte(`"pochoir":{"couleur":[0.2,0.4,0.8],"opacite":0.6}`)) {
		t.Fatalf("extras : %s", b)
	}
}

// TestEcritGLBEmissifCanalMasque verifies that a coated material's channel-masked emitter
// (Emissif.CanalMasque) writes emissiveFactor, KHR_materials_emissive_strength, and a greyscale
// sRGB PNG emissiveTexture carrying only the selected channel(s) so glTF's component-wise RGB
// multiply does not zero out channels when the mask lives in Blue (e.g. Plasma Grenade Mask1.B).
func TestEcritGLBEmissifCanalMasque(t *testing.T) {
	// 3x1 mask texture: pixel 0 has R=255 (ignored), pixel 1 has B=128 (~0.502 linear -> sRGB 188),
	// pixel 2 has B=255 (1.0 -> sRGB 255).
	mask := image.NewNRGBA(image.Rect(0, 0, 3, 1))
	copy(mask.Pix, []uint8{
		255, 0, 0, 255,
		0, 0, 128, 255,
		0, 0, 255, 255,
	})
	m := &MaillageMonde{
		Structure: GroupeMaillage{
			Sommets: []float32{0, 0, 0, 1, 0, 0, 0, 1, 0},
			UV:      [NJeuxUV][]float32{{0, 0, 1, 0, 0, 1}},
			Indices: map[uint32][]uint32{0x9c640d6b: {0, 1, 2}},
		},
		Materiaux: map[uint32]Materiau{
			0x9c640d6b: {
				ID:     0x9c640d6b,
				Shader: 0x4dac018a,
				Surface: &SurfaceDure{
					MasqueB: 0xe2501b95,
				},
				Emissif: &Emissif{
					Couleur:     [3]float32{1, 0, 1},
					Force:       200,
					Bitmap:      0xe2501b95,
					CanalMasque: MasqueCanalB,
				},
			},
		},
		TexturesCouches: map[uint32]Texture{
			0xe2501b95: {Image: mask},
		},
	}
	var buf bytes.Buffer
	if err := EcritGLB(&buf, m, "test", nil); err != nil {
		t.Fatal(err)
	}
	b := buf.Bytes()
	lenJSON := int(binary.LittleEndian.Uint32(b[12:]))
	var doc gltfDoc
	if err := json.Unmarshal(bytes.TrimRight(b[20:20+lenJSON], " "), &doc); err != nil {
		t.Fatal(err)
	}
	binData := b[20+lenJSON+8:]
	if len(doc.Materials) != 1 {
		t.Fatalf("materials count = %d", len(doc.Materials))
	}
	g := doc.Materials[0]
	if g.EmissiveFactor == nil || *g.EmissiveFactor != [3]float32{1, 0, 1} {
		t.Fatalf("emissiveFactor = %+v, want [1 0 1]", g.EmissiveFactor)
	}
	stMap, _ := g.Extensions[extEmissiveStrength].(map[string]any)
	if stVal, _ := stMap["emissiveStrength"].(float64); stVal != 200 {
		t.Fatalf("emissiveStrength = %v, want 200", stMap)
	}
	if g.EmissiveTexture == nil || g.EmissiveTexture.TexCoord != 0 {
		t.Fatalf("emissiveTexture = %+v", g.EmissiveTexture)
	}
	imgMeta := doc.Images[doc.Textures[g.EmissiveTexture.Index].Source]
	if imgMeta.MimeType != mimePNG {
		t.Fatalf("mime = %s, want PNG", imgMeta.MimeType)
	}
	bv := doc.BufferViews[imgMeta.BufferView]
	decoded, err := png.Decode(bytes.NewReader(binData[bv.ByteOffset : bv.ByteOffset+bv.ByteLength]))
	if err != nil {
		t.Fatal(err)
	}
	checkGrey := func(x int, want uint8) {
		r, gr, bl, a := decoded.At(x, 0).RGBA()
		r8, g8, b8, a8 := uint8(r>>8), uint8(gr>>8), uint8(bl>>8), uint8(a>>8)
		if r8 != want || g8 != want || b8 != want || a8 != 255 {
			t.Fatalf("px(%d,0) = (%d,%d,%d,%d), want (%d,%d,%d,255)", x, r8, g8, b8, a8, want, want, want)
		}
	}
	checkGrey(0, 0)
	checkGrey(1, 188) // linear 128/255 = 0.50196 -> IEC sRGB 188
	checkGrey(2, 255)
}

// TestEmissifStyleGardeShader verifies that nomsEmissifSlot hashes match `slot_k_emissive_intensity`
// and that shaderDeclareEmissifSlot gates palette emissive strictly on declared shader parameters.
func TestEmissifStyleGardeShader(t *testing.T) {
	for k, h := range nomsEmissifSlot {
		want := uint32(mapvar.LabelHash(fmt.Sprintf("slot_%d_emissive_intensity", k)))
		if h != want {
			t.Fatalf("nomsEmissifSlot[%d] = 0x%08x, want 0x%08x", k, h, want)
		}
	}
	if shaderDeclareEmissifSlot(nil) || shaderDeclareEmissifSlot(ParametresShader{nomEmissiveIntensity: 192}) {
		t.Fatalf("non-slot shader must not qualify for coated palette emissive")
	}
	if !shaderDeclareEmissifSlot(ParametresShader{nomsEmissifSlot[6]: 1248}) {
		t.Fatalf("shader declaring slot_6_emissive_intensity must qualify")
	}
}

// TestEmissifHoloTabletop (LOCAL-CHANGE, onyx, infinite-library 96c132f) verifies shdv 8d92ecba's
// decoded fields (MasqueVert, Opacite, scanline remap) and GLB export for both alpha-blended holo
// overlays (top-level unlit extra + PNG linear-green coverage mask) and additive emitters
// (top-level additive extra + black base), leaving real glass untouched.
func TestEmissifHoloTabletop(t *testing.T) {
	holoParams := ParametresShader{
		nomScanlineMapTexture: 1, nomParallaxDepth: 48, nomEmissiveMapTexture: 0,
		nomEmissiveMap: 20, nomColorTint: 0, nomIntensity: 12, nomOpacity: 16,
		nomScanlineRemapWhite: 96, nomScanlineRemapBlack: 100,
	}
	pp := postprocessLu{
		textures: map[int]uint32{20: 0x74f728df},
		transfos: map[int]int{20: 2},
		constantes: constantesAvec(128, map[int]float32{
			0: 0.06, 4: 0.42, 8: 1.0, 12: 3.0, 16: 0.8,
			32: 1, 36: 1, 96: 1.0, 100: 0.0,
		}),
	}
	e := emissifParNoms(holoParams, pp)
	if e == nil || !e.MasqueVert || math.Abs(float64(e.Opacite-0.8)) > 1e-6 || math.Abs(float64(e.Force-2.4)) > 1e-5 {
		t.Fatalf("emissifParNoms holo: %+v", e)
	}

	img := image.NewNRGBA(image.Rect(0, 0, 2, 1))
	copy(img.Pix, []uint8{0, 0, 0, 255, 180, 180, 180, 255})
	m := &MaillageMonde{
		Structure: GroupeMaillage{
			Sommets: []float32{0, 0, 0, 1, 0, 0, 0, 1, 0},
			UV:      [NJeuxUV][]float32{{0, 0, 1, 0, 0, 1}},
			Indices: map[uint32][]uint32{1: {0, 1, 2}, 2: {0, 1, 2}, 3: {0, 1, 2}},
		},
		Materiaux: map[uint32]Materiau{
			1: {ID: 1, Melange: MelangeAlpha, Emissif: e},
			2: {ID: 2, Melange: MelangeAdditif, Emissif: &Emissif{Couleur: [3]float32{0, 0.5, 1}, Force: 5, Opacite: 1, Bitmap: 0x74f728df}},
			3: {ID: 3, Melange: MelangeAlpha, Verre: true},
		},
		TexturesCouches: map[uint32]Texture{0x74f728df: {Image: img}},
	}
	var buf bytes.Buffer
	if err := EcritGLB(&buf, m, "test", nil); err != nil {
		t.Fatal(err)
	}
	b := buf.Bytes()
	lenJSON := int(binary.LittleEndian.Uint32(b[12:]))
	var doc gltfDoc
	if err := json.Unmarshal(bytes.TrimRight(b[20:20+lenJSON], " "), &doc); err != nil {
		t.Fatal(err)
	}
	binData := b[20+lenJSON+8:]
	byName := map[string]gltfMaterial{}
	for _, g := range doc.Materials {
		byName[g.Name] = g
	}

	// 1: alpha_blend holo -> black base, opacity in baseColorFactor[3], top-level unlit extra, PNG coverage alpha.
	m1 := byName["mat_00000001"]
	if m1.AlphaMode != "BLEND" || m1.PBR.BaseColorFactor[0] != 0 || m1.PBR.BaseColorFactor[1] != 0 || m1.PBR.BaseColorFactor[2] != 0 ||
		math.Abs(float64(m1.PBR.BaseColorFactor[3]-0.8)) > 1e-6 {
		t.Fatalf("holo base: %+v", m1.PBR)
	}
	if m1.PBR.BaseColorTexture == nil || m1.EmissiveTexture == nil || m1.PBR.BaseColorTexture.Index != m1.EmissiveTexture.Index {
		t.Fatalf("holo textures should share PNG mask: base=%+v em=%+v", m1.PBR.BaseColorTexture, m1.EmissiveTexture)
	}
	if m1.Extras["unlit"] != true || m1.Extras["textures"] != nil {
		t.Fatalf("holo extras: %+v", m1.Extras)
	}
	imgMeta := doc.Images[doc.Textures[m1.EmissiveTexture.Index].Source]
	if imgMeta.MimeType != mimePNG {
		t.Fatalf("holo mime: %s, want PNG", imgMeta.MimeType)
	}
	bv := doc.BufferViews[imgMeta.BufferView]
	decoded, err := png.Decode(bytes.NewReader(binData[bv.ByteOffset : bv.ByteOffset+bv.ByteLength]))
	if err != nil {
		t.Fatal(err)
	}
	if _, _, _, a0 := decoded.At(0, 0).RGBA(); a0 != 0 {
		t.Fatalf("black pixel alpha=%d, want 0", a0)
	}
	if _, _, _, a1 := decoded.At(1, 0).RGBA(); a1 == 0 || a1 == 0xFFFF {
		t.Fatalf("sRGB 180 pixel linear alpha=%d, want partial coverage", a1)
	}

	// 2: additive emitter -> black base, top-level additive extra.
	m2 := byName["mat_00000002"]
	if m2.PBR.BaseColorFactor != [4]float32{0, 0, 0, 0} {
		t.Fatalf("additive base: %+v", m2.PBR.BaseColorFactor)
	}
	if m2.Extras["additive"] != true || m2.Extras["textures"] != nil {
		t.Fatalf("additive extras: %+v", m2.Extras)
	}

	// 3: real glass -> keeps translucent placeholder untouched.
	m3 := byName["mat_00000003"]
	if m3.PBR.BaseColorFactor != [4]float32{0.6, 0.8, 1, 0.25} || m3.Extras["vitre"] != true {
		t.Fatalf("glass altered: %+v", m3)
	}
}
