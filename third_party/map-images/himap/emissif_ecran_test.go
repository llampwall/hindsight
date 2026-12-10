// Package himap — emissif_ecran_test.go : the screens family (shader 170fd0e8) light, synthetic
// constants (no game files): its force is the intensity alone, its amount is a clamped blend
// weight, its picture is on UV2 and its scanline term is read (DXIL 01f8ba5a).

package himap

import (
	"encoding/binary"
	"math"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// f32A met une valeur f32 a l'octet o d'un tableau de constantes (grandi s'il faut).
func f32A(c *[]byte, o int, v float32) {
	for len(*c) < o+4 {
		*c = append(*c, 0)
	}
	binary.LittleEndian.PutUint32((*c)[o:], math.Float32bits(v))
}

// paramsEcran : the declared parameter bytes of a screens-family material (shader 170fd0e8).
func paramsEcran() ParametresShader {
	p := ParametresShader{
		nomBaseEmissiveMapTexture: 0, // required to pick the form
		nomBaseEmissiveColorTint:  48,
		nomBaseEmissiveIntensity:  64,
		nomBaseEmissiveAmount:     68,
		nomBaseEmissiveMap:        28, // sampler entry: byte = postprocess slot
		nomBaseScanlinePanning:    72,
		nomBaseScanlineWhite:      76,
		nomBaseScanlineBlack:      80,
	}
	return p
}

// constantesEcran : the constants of paramsEcran, laid out at the declared bytes.
func constantesEcran() []byte {
	var c []byte
	// The emissive map's transform, register 0 (bytes 0..16): scale (2, 0.5), offset (0.25, 0.75).
	f32A(&c, 0, 2)
	f32A(&c, 4, 0.5)
	f32A(&c, 8, 0.25)
	f32A(&c, 12, 0.75)
	f32A(&c, 48, 0.2) // base_emissive_color_tint.rgb
	f32A(&c, 52, 0.4)
	f32A(&c, 56, 0.6)
	f32A(&c, 64, 30)   // base_emissive_intensity
	f32A(&c, 68, 2)    // base_emissive_amount: clamped to 1
	f32A(&c, 72, 0.05) // base_scanline_panning_speed
	f32A(&c, 76, 0.8)  // base_scanline_remap_white
	f32A(&c, 80, 0.1)  // base_scanline_remap_black
	return c
}

func ppEcran(constantes []byte, avecScanline bool) postprocessLu {
	pp := postprocessLu{
		textures:   map[int]uint32{28: 0xAAAA1111},
		transfos:   map[int]int{28: 0},
		constantes: constantes,
	}
	if avecScanline {
		pp.textures[ecranEmplacementScanline] = 0xBBBB2222
		pp.transfos[ecranEmplacementScanline] = -1
	}
	return pp
}

// TestEmissifEcranControle : the screens family reads its control map at slot 68 with its own
// transform (01f8ba5a: base_control_map_texture at offset 68, sampled on UV0, 650-656), and every
// texture the light samples is listed for the build to read (Emissif.bitmaps). Before this, the
// build read the scanline's id but never its bitmap, so the export dropped it on every screen.
func TestEmissifEcranControle(t *testing.T) {
	c := constantesEcran()
	// The control map's transform, register 6 (bytes 96..112): scale (4, 4), offset (0.5, 0).
	f32A(&c, 96, 4)
	f32A(&c, 100, 4)
	f32A(&c, 104, 0.5)
	f32A(&c, 108, 0)
	pp := ppEcran(c, true)
	pp.textures[ecranEmplacementControle] = 0xCCCC3333
	pp.transfos[ecranEmplacementControle] = 6
	e := emissifParNoms(paramsEcran(), pp)
	if e == nil || e.Controle == nil {
		t.Fatalf("lumiere %v, pas de carte de controle lue", e)
	}
	if e.Controle.Bitmap != 0xCCCC3333 || e.Controle.Transfo.Echelle != [2]float32{4, 4} || e.Controle.Transfo.Decalage != [2]float32{0.5, 0} {
		t.Fatalf("controle %+v", e.Controle)
	}
	if got := e.bitmaps(); len(got) != 3 || got[0] != 0xAAAA1111 || got[1] != 0xBBBB2222 || got[2] != 0xCCCC3333 {
		t.Fatalf("bitmaps %08x, attendu image, scanline, controle", got)
	}
	// Undeclared roughness remap: the red channel as it is (white 1, black 0).
	if e.Controle.RugositeBlanc != 1 || e.Controle.RugositeNoir != 0 {
		t.Fatalf("remap par defaut %+v", e.Controle)
	}
	// No control map bound: cb is 1 (nil), and the list holds what is bound.
	sans := emissifParNoms(paramsEcran(), ppEcran(constantesEcran(), false))
	if sans == nil || sans.Controle != nil {
		t.Fatalf("sans controle : %+v", sans)
	}
	if got := sans.bitmaps(); len(got) != 1 || got[0] != 0xAAAA1111 {
		t.Fatalf("bitmaps %08x, attendu l'image seule", got)
	}
	// A sign's border mask is listed too.
	b := &Emissif{Bitmap: 1, Bordure: &BordureEmissive{Bitmap: 2}}
	if got := b.bitmaps(); len(got) != 2 || got[1] != 2 {
		t.Fatalf("bitmaps %v, attendu l'image et la bordure", got)
	}
}

// TestEmissifEcranRugosite : the control map carries the surface's roughness remap,
// base_roughness_white and base_roughness_black (01f8ba5a:198-199, roughness = r x white + black).
func TestEmissifEcranRugosite(t *testing.T) {
	c := constantesEcran()
	f32A(&c, 84, 0.6)  // base_roughness_white
	f32A(&c, 88, 0.05) // base_roughness_black
	params := paramsEcran()
	params[nomBaseRoughnessWhite] = 84
	params[nomBaseRoughnessBlack] = 88
	pp := ppEcran(c, false)
	pp.textures[ecranEmplacementControle] = 0xCCCC3333
	pp.transfos[ecranEmplacementControle] = -1
	e := emissifParNoms(params, pp)
	if e == nil || e.Controle == nil {
		t.Fatalf("lumiere %v, pas de carte de controle lue", e)
	}
	if e.Controle.RugositeBlanc != 0.6 || e.Controle.RugositeNoir != 0.05 {
		t.Fatalf("remap %+v, attendu blanc 0.6, noir 0.05", e.Controle)
	}
}

// TestEmissifEcranNoms : the screens family's light (01f8ba5a: the force is the intensity, the
// amount a clamped blend weight, the picture on UV2, the scanline term read).
func TestEmissifEcranNoms(t *testing.T) {
	c := constantesEcran()
	e := emissifParNoms(paramsEcran(), ppEcran(c, true))
	if e == nil {
		t.Fatal("la famille ecran ne donne aucune lumiere")
	}
	if !e.Ecran || e.JeuBitmap != jeuUVNiveau {
		t.Fatalf("ecran %v jeu %d, attendu ecran sur UV2", e.Ecran, e.JeuBitmap)
	}
	if math.Abs(float64(e.Force-30)) > 1e-4 {
		t.Fatalf("force %v, attendu 30 (l'intensite seule, pas x quantite)", e.Force)
	}
	if math.Abs(float64(e.Montant-1)) > 1e-4 {
		t.Fatalf("montant %v, attendu 1 (quantite 2 bornee a 1)", e.Montant)
	}
	for k, v := range [3]float32{0.2, 0.4, 0.6} {
		if math.Abs(float64(e.Couleur[k]-v)) > 1e-4 {
			t.Fatalf("couleur[%d] %v, attendu %v", k, e.Couleur[k], v)
		}
	}
	if e.Bitmap != 0xAAAA1111 || e.Transfo == nil {
		t.Fatalf("bitmap %08x transfo %v", e.Bitmap, e.Transfo)
	}
	if e.Transfo.Echelle != [2]float32{2, 0.5} || e.Transfo.Decalage != [2]float32{0.25, 0.75} {
		t.Fatalf("transfo %+v", e.Transfo)
	}
	s := e.Scanline
	if s == nil {
		t.Fatal("pas de scanline lue")
	}
	if s.Bitmap != 0xBBBB2222 || s.Transfo != transfoNeutre {
		t.Fatalf("scanline %+v", s)
	}
	if math.Abs(float64(s.Panning-0.05)) > 1e-4 || math.Abs(float64(s.Blanc-0.8)) > 1e-4 || math.Abs(float64(s.Noir-0.1)) > 1e-4 {
		t.Fatalf("scanline panning %v blanc %v noir %v", s.Panning, s.Blanc, s.Noir)
	}
}

// TestEmissifEcranSansScanline : without a bound scanline texture the scan term is nil (the
// engine samples its default white picture, so the scan is remap white plus black).
func TestEmissifEcranSansScanline(t *testing.T) {
	e := emissifParNoms(paramsEcran(), ppEcran(constantesEcran(), false))
	if e == nil {
		t.Fatal("la famille ecran ne donne aucune lumiere")
	}
	if e.Scanline != nil {
		t.Fatalf("scanline %+v, attendu nil", e.Scanline)
	}
	if !e.Ecran || e.Montant != 1 || math.Abs(float64(e.Force-30)) > 1e-4 {
		t.Fatalf("ecran %v force %v montant %v", e.Ecran, e.Force, e.Montant)
	}
}

// TestEmissifEcranDefauts : the undeclared scanline names keep their game defaults (panning 0,
// remap white 1, remap black 0): the unpanned picture itself.
func TestEmissifEcranDefauts(t *testing.T) {
	p := paramsEcran()
	delete(p, nomBaseScanlinePanning)
	delete(p, nomBaseScanlineWhite)
	delete(p, nomBaseScanlineBlack)
	e := emissifParNoms(p, ppEcran(constantesEcran(), true))
	if e == nil || e.Scanline == nil {
		t.Fatalf("lumiere %v, scanline %v", e, e.Scanline)
	}
	if e.Scanline.Panning != 0 || e.Scanline.Blanc != 1 || e.Scanline.Noir != 0 {
		t.Fatalf("scanline %+v, attendu les defauts du jeu", e.Scanline)
	}
}

// TestEmissifNeonToujoursMultiplicatif : the non-screen forms keep their old rule (the clamped
// amount multiplies the force; no blend weight, no UV2).
func TestEmissifNeonToujoursMultiplicatif(t *testing.T) {
	p := ParametresShader{
		nomBaseEmissiveDetailTexture: 0, // required to pick the neon form
		nomBaseEmissiveCouleurDetail: 48,
		nomBaseEmissiveIntensity:     64,
		nomBaseEmissiveAmount:        68,
		nomBaseEmissiveDetailMap:     28,
	}
	var c []byte
	f32A(&c, 48, 0.7)
	f32A(&c, 52, 0.02)
	f32A(&c, 56, 0.7)
	f32A(&c, 64, 120)
	f32A(&c, 68, 3) // clamped to 1
	pp := postprocessLu{
		textures:   map[int]uint32{28: 0xCC18D5B4},
		transfos:   map[int]int{28: -1},
		constantes: c,
	}
	e := emissifParNoms(p, pp)
	if e == nil {
		t.Fatal("la famille neon ne donne aucune lumiere")
	}
	if e.Ecran || e.JeuBitmap != 0 || e.Montant != 0 || e.Scanline != nil {
		t.Fatalf("ecran %v jeu %d montant %v scanline %v", e.Ecran, e.JeuBitmap, e.Montant, e.Scanline)
	}
	if math.Abs(float64(e.Force-120)) > 1e-3 {
		t.Fatalf("force %v, attendu 120 (120 x min(1, 3))", e.Force)
	}
}

// TestEmissifEcranNomsResolus : the scanline parameter hashes are murmur3 of the $Globals names
// (01f8ba5a reflection, lines 79-115).
func TestEmissifEcranNomsResolus(t *testing.T) {
	for nom, h := range map[string]uint32{
		"base_scanline_panning_speed": nomBaseScanlinePanning,
		"base_scanline_remap_white":   nomBaseScanlineWhite,
		"base_scanline_remap_black":   nomBaseScanlineBlack,
		"base_roughness_white":        nomBaseRoughnessWhite,
		"base_roughness_black":        nomBaseRoughnessBlack,
	} {
		if got := uint32(mapvar.LabelHash(nom)); got != h {
			t.Fatalf("%s : %08x, attendu %08x", nom, got, h)
		}
	}
}
