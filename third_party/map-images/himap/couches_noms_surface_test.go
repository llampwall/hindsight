// Package himap — couches_noms_surface_test.go : reconnaissance des surfaces par noms,
// familles de shaders partageant les memes cartes de normale et de controle.
package himap

import (
	"encoding/binary"
	"math"
	"testing"
)

// Noms des familles surface_* (couleur teinte par constante) et de sa variante sans teinte :
// meme normale et meme carte de controle, seule la carte de couleur distingue les familles.
const (
	surfNomCouleurTeinte = 0x9d92f94d
	surfNomTeinte        = 0xf6746e7b
	surfNomCouleur       = 0x82303557
	surfNomNormale       = 0xd014dac9
	surfNomControle      = 0x255bb2ea
)

// TestSurfaceCouleurSansTeinte : un shader dont la famille porte une carte de couleur SANS
// teinte ne doit pas etre reconnu par la carte de controle partagee avec la famille teinte,
// qui le classait degrade aux couleurs nulles. C'est une couche couleur : la carte de
// couleur porte la teinte (blanc), normale et controle suivent en secondaires.
func TestSurfaceCouleurSansTeinte(t *testing.T) {
	params := ParametresShader{surfNomCouleur: 16, surfNomNormale: 48, surfNomControle: 80}
	pp := postprocessLu{textures: map[int]uint32{16: 0x100, 48: 0x101, 80: 0x102}}
	got := couchesParNoms(params, pp)
	if got == nil || got.JeuUV != jeuUVDiffus || len(got.Couches) != 1 {
		t.Fatalf("surface %+v", got)
	}
	k := got.Couches[0]
	if k.Sorte != CoucheCouleur || k.Bitmap != 0x100 || k.Transfo != transfoNeutre {
		t.Fatalf("couche couleur %+v", k)
	}
	if k.Teinte != [3]float32{1, 1, 1} {
		t.Fatalf("teinte %+v", k.Teinte)
	}
	if k.Normale != 0x101 || k.Controle != 0x102 {
		t.Fatalf("secondaires %+v", k)
	}
}

// TestSurfaceCouleurAvecTeinte : la famille teinte est reconnue par sa propre carte de
// couleur, teinte lue dans les constantes, normale et controle en secondaires.
func TestSurfaceCouleurAvecTeinte(t *testing.T) {
	params := ParametresShader{surfNomCouleurTeinte: 0, surfNomTeinte: 4, surfNomNormale: 44, surfNomControle: 84}
	c := make([]byte, 68)
	for i, f := range []float32{0.5, 0.6, 0.7} {
		binary.LittleEndian.PutUint32(c[4+4*i:], math.Float32bits(f))
	}
	pp := postprocessLu{textures: map[int]uint32{0: 0x200, 44: 0x201, 84: 0x202}, constantes: c}
	got := couchesParNoms(params, pp)
	if got == nil || got.JeuUV != jeuUVDiffus || len(got.Couches) != 1 {
		t.Fatalf("surface %+v", got)
	}
	k := got.Couches[0]
	if k.Sorte != CoucheCouleur || k.Bitmap != 0x200 {
		t.Fatalf("couche couleur %+v", k)
	}
	if k.Teinte != [3]float32{0.5, 0.6, 0.7} {
		t.Fatalf("teinte %+v", k.Teinte)
	}
	if k.Normale != 0x201 || k.Controle != 0x202 {
		t.Fatalf("secondaires %+v", k)
	}
}

// LOCAL-CHANGE (infinite-theater-3d, onyx): shader family 0x20277774 (couches_noms.go, Deadlock's
// 48 materials) is Breaker's frigate hull template without layer 5 (infinite-library
// breaker-frigate-shader.md section 10): its base is a gradient on base_control_map (alias
// 0xc077e7ba) indexed by green, never register 0 (0xeadd04e2, the macro mask) read as albedo.
// The registers are the frigate's: 0 the macro mask, 240 the control, 212 the normal, 276/288/304
// the top/mid/bottom colors.
func TestSurfaceDeadlock20277774(t *testing.T) {
	params := ParametresShader{0xeadd04e2: 0, 0xc077e7ba: 240, 0x87794a55: 212, 0x17986f67: 276, 0x997879ce: 288, 0x9e4aff11: 304}
	constantes := make([]byte, 320)
	binary.LittleEndian.PutUint32(constantes[276:], math.Float32bits(0.13))
	pp := postprocessLu{textures: map[int]uint32{0: 0xa8e6906b, 240: 0xb0b0b0b0, 212: 0x04a6e0e8}, constantes: constantes}
	got := couchesParNoms(params, pp)
	if got == nil || got.JeuUV != jeuUVDiffus || len(got.Couches) != 1 {
		t.Fatalf("surface %+v", got)
	}
	k := got.Couches[0]
	if k.Sorte != CoucheDegrade || !k.IndiceVert || k.Bitmap != 0xb0b0b0b0 || k.Controle != 0xb0b0b0b0 {
		t.Fatalf("gradient layer %+v", k)
	}
	if k.Normale != 0x04a6e0e8 || k.Haut[0] != 0.13 {
		t.Fatalf("normal or top color %+v", k)
	}
	// The macro mask alone (no control bound) is no albedo.
	delete(pp.textures, 240)
	if got := couchesParNoms(params, pp); got != nil && got.Couches[0].Bitmap == 0xa8e6906b {
		t.Fatalf("macro mask read as a color: %+v", got)
	}
}

// LOCAL-CHANGE (infinite-theater-3d, onyx): the tests below ported from infinite-library 7129581.
// Noms des familles Forge de Deadlock dont les shaders vivent dans pc/globals/forge
// (couches_noms.go, sonde_deadlock_shaders_absents_gamefiles_test.go). Les octets sont ceux
// mesures sur les shaders reels : couleur au registre 0, normale 0x87794a55 au registre de
// chaque famille ; 0x03157fae au registre 40 sans normale ; nomMasqueMacro au registre 4.
const (
	dangleB08FC105 = 0xb08fc105
	dangle8D570384 = 0x8d570384
	dangleC9E584DF = 0xc9e584df
	dangle2299728D = 0x2299728d
	dangle206FFBCC = 0x206ffbcc
	dangle03157FAE = 0x03157fae
	dangleNormale  = 0x87794a55
)

// TestSurfaceDanglingForgeFamilies : chaque famille de shaders dangles de btb_drydock lit sa
// carte de couleur (et sa normale quand le shader en lie une). Avant ces entrees, aucun de ces
// materiaux n'avait de couche : le bake les classait « no layers, no base-color map ».
func TestSurfaceDanglingForgeFamilies(t *testing.T) {
	cas := []struct {
		nomCouleur uint32
		regCouleur int
		regNormale int // -1 : aucune normale liee
		bitmap     uint32
	}{
		{dangleB08FC105, 0, 228, 0x1da60e05}, // eeb3ba7b, 8446ea58
		{dangle8D570384, 0, 228, 0x530cfe61}, // 7fb123b3
		{dangleC9E584DF, 0, 180, 0xd0c4e00e}, // d4e4e79d
		{dangle2299728D, 0, 228, 0xba1313f2}, // 2a05e731
		{dangle206FFBCC, 0, 292, 0x2b9fc2ca}, // 90eea5f1
	}
	for _, c := range cas {
		params := ParametresShader{c.nomCouleur: c.regCouleur}
		textures := map[int]uint32{c.regCouleur: c.bitmap}
		if c.regNormale >= 0 {
			params[dangleNormale] = c.regNormale
			textures[c.regNormale] = 0xeb0b8206
		}
		got := couchesParNoms(params, postprocessLu{textures: textures})
		if got == nil || got.JeuUV != jeuUVDiffus || len(got.Couches) != 1 {
			t.Fatalf("parametre %08x : surface %+v", c.nomCouleur, got)
		}
		k := got.Couches[0]
		if k.Sorte != CoucheCouleur || k.Bitmap != c.bitmap || k.Teinte != [3]float32{1, 1, 1} {
			t.Fatalf("parametre %08x : couche couleur %+v", c.nomCouleur, k)
		}
		if c.regNormale >= 0 && k.Normale != 0xeb0b8206 {
			t.Fatalf("parametre %08x : normale %+v", c.nomCouleur, k)
		}
		if c.regNormale < 0 && k.Normale != 0 {
			t.Fatalf("parametre %08x : normale inattendue %+v", c.nomCouleur, k)
		}
	}
}

// TestSurfaceDanglingAliasesMemesTextures : les shaders de ces familles declarent PLUSIEURS
// noms au meme registre 0 (b08fc105 et 2299728d chez eeb3ba7b, 8446ea58, 7fb123b3, d4e4e79d).
// Deux entrees distinctes peuvent donc se reconnaitre sur le meme materiau ; elles doivent
// donner la MEME couche (meme registre, meme normale) quel que soit celle qui prime.
func TestSurfaceDanglingAliasesMemesTextures(t *testing.T) {
	params := ParametresShader{dangleB08FC105: 0, dangle2299728D: 0, dangleNormale: 228}
	pp := postprocessLu{textures: map[int]uint32{0: 0x1da60e05, 228: 0xeb0b8206}}
	got := couchesParNoms(params, pp)
	if got == nil || len(got.Couches) != 1 {
		t.Fatalf("surface %+v", got)
	}
	k := got.Couches[0]
	if k.Sorte != CoucheCouleur || k.Bitmap != 0x1da60e05 || k.Normale != 0xeb0b8206 {
		t.Fatalf("couche %+v", k)
	}
}

// TestSurfaceDanglingGabaritNiveauPrime : un shader de niveau qui declare aussi nomMasqueMacro
// (56f99882 en lie une, 0ca769f9, au registre 48) lit le gabarit de niveau, pas le masque comme
// carte de couleur : le masque devient la Masque de la surface, la couleur reste celle de la
// couche 1.
func TestSurfaceDanglingGabaritNiveauPrime(t *testing.T) {
	params := ParametresShader{nomMasqueMacro: 48, 0xebbbce3b: 176} // couche 1 couleur du gabarit
	pp := postprocessLu{textures: map[int]uint32{48: 0x0ca769f9, 176: 0xe8ce8d01}}
	got := couchesParNoms(params, pp)
	if got == nil || got.JeuUV != jeuUVNiveau || len(got.Couches) != 1 {
		t.Fatalf("surface %+v", got)
	}
	if got.Masque != 0x0ca769f9 {
		t.Fatalf("masque %08x", got.Masque)
	}
	k := got.Couches[0]
	if k.Sorte != CoucheCouleur || k.Bitmap != 0xe8ce8d01 {
		t.Fatalf("couche 1 %+v", k)
	}
}

// TestSurfaceDanglingMasqueSansTextureNul : un shader qui DECLARE nomMasqueMacro sans que le
// materiau ne lie sa texture ne se reconnait pas sur cette entree (une entree couleur exige sa
// texture), comme pour toute autre entree de la liste.
func TestSurfaceDanglingMasqueSansTextureNul(t *testing.T) {
	params := ParametresShader{nomMasqueMacro: 4}
	pp := postprocessLu{textures: map[int]uint32{}}
	if got := couchesParNoms(params, pp); got != nil {
		t.Fatalf("surface inattendue %+v", got)
	}
}

// TestSurfaceMasqueMacroSeulPasCouleur : le masque macro seul, meme lie, n'est pas lu comme une
// carte de couleur (pas d'entree attrape-tout : sur la plupart des shaders il est un masque).
func TestSurfaceMasqueMacroSeulPasCouleur(t *testing.T) {
	params := ParametresShader{nomMasqueMacro: 4}
	pp := postprocessLu{textures: map[int]uint32{4: 0x8694d1fa}}
	if got := couchesParNoms(params, pp); got != nil && len(got.Couches) > 0 && got.Couches[0].Bitmap == 0x8694d1fa {
		t.Fatalf("masque macro lu comme couleur : %+v", got)
	}
}
