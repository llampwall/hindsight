// Package himap — bitmap.go : le tag `bitm` (texture) decode en image.
//
// CHAINE (lecture de `Gravemind2401/Reclaimer` `BitmapTag.cs` et de `TheHaloArchive/ekur`
// `ekur_texture`, verifiee sur nos modules) :
//
//	tag `bitm` -> bloc `bitmaps` (@0xD4, 40 o : largeur, hauteur, type, format)
//	pixels : EN LIGNE apres l'en-tete et les donnees du tag (petits bitmaps), ou dans les
//	ressources de l'entree, un niveau de mip par ressource, du plus petit au plus grand ;
//	une ressource peut elle-meme porter ses niveaux (bitmaps en tableau).
//
//	une ressource sans donnee propre (en-tete et donnees de tag seuls, mesure sur 8 bitmaps de
//	2026-11-21, 256x128 a 5120x2160) porte a son tour les niveaux comme ses propres ressources.
//
// Le niveau lu est le plus grand qui tient sous la cote demandee : une vue 3D n'a pas l'usage
// d'un 2048 x 2048, et decoder moins coute moins. Une ressource illisible (compagnon `_hd1`
// absent) fait descendre d'un niveau.
//
// Le decodage des pixels (table des formats, BC6H, pas de ligne de 256 octets des ressources)
// est celui du paquet bitmapdecode de ce module.
package himap

// LOCAL-CHANGE: user-visible strings translated to English.
// LOCAL-CHANGE (infinite-theater-3d): pixels decoded through ../bitmapdecode (BC6H, nine more
// formats, 256-byte row pitch of resource levels) and container resources descended into, ported
// from The Library's 2026-11-21 fixes.

import (
	"errors"
	"fmt"
	"image"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/bitmapdecode"
)

// GroupeBitmap : le groupe de tag des textures.
const GroupeBitmap = "bitm"

const (
	bitmOffBitmaps  = 0xD4
	bitmapStride    = 40
	bitmapOffLarg   = 0x00
	bitmapOffHaut   = 0x02
	bitmapOffFormat = 0x08
)

// Texture est un bitmap decode.
type Texture struct {
	Image *image.NRGBA
	// Monocanal : le format ne porte qu'un canal, recopie dans R, V et B (alpha a 255). C'est
	// alors R, et non A, qui porte un masque de decoupe.
	Monocanal bool
	// SRGB (LOCAL-CHANGE (infinite-theater-3d, onyx)): true when the bitmap curve is sRGB.
	SRGB bool
	// Blocs (LOCAL-CHANGE (infinite-theater-3d, onyx)): the game's own BC blocks of the level read
	// and every level below it (blocs_bc.go), read for a map build that passes them through;
	// nil otherwise.
	Blocs *BlocsBC
}

// ErrFormatBitmap signale un format de pixels que le decodeur ne lit pas.
var ErrFormatBitmap = errors.New("himap: unsupported bitmap format")

// enteteBitmap : le premier enregistrement du bloc `bitmaps` d'un tag. prof : le nombre de
// couches d'un tableau de textures (1 pour une texture simple).
type enteteBitmap struct{ larg, haut, prof, format, nombre, courbe int }

func litEnteteBitmap(tag []byte) (enteteBitmap, error) {
	for _, ti := range tagCandidates(tag) {
		rb, err := ti.rootBlockIndex()
		if err != nil {
			continue
		}
		c := ti.subBlockTarget(rb, bitmOffBitmaps)
		if c < 0 || c >= ti.dataBlocks {
			continue
		}
		abs, size := ti.blockAbs(c)
		if abs < 0 || size < bitmapStride || abs+size > len(tag) {
			continue
		}
		return enteteBitmap{
			larg:   int(u16(tag, abs+bitmapOffLarg)),
			haut:   int(u16(tag, abs+bitmapOffHaut)),
			prof:   max(int(u16(tag, abs+bitmapOffProf)), 1),
			format: int(u16(tag, abs+bitmapOffFormat)),
			nombre: size / bitmapStride,
			courbe: int(tag[abs+bitmapOffCourbe]),
		}, nil
	}
	return enteteBitmap{}, fmt.Errorf("himap: unreadable tag %s", GroupeBitmap)
}

// LitBitmap decode le premier bitmap d'un tag `bitm`, au plus grand niveau de mip dont le plus
// grand cote ne depasse pas `cote` (le plus petit niveau disponible sinon).
func LitBitmap(idx *ModuleIndex, id uint32, cote int) (Texture, error) {
	m, f, ok := idx.entree(id)
	if !ok || f.Group != GroupeBitmap {
		return Texture{}, fmt.Errorf("himap: bitmap %#x absent from the indexed modules", id)
	}
	brut, err := m.Extract(f)
	if err != nil {
		return Texture{}, err
	}
	// Le lecteur de tag refuse des octets en trop : les pixels en ligne restent hors de sa vue.
	tag := brut
	if n := f.HeaderSize + f.TagDataSize; n > 0 && n <= len(brut) {
		tag = brut[:n]
	}
	e, err := litEnteteBitmap(tag)
	if err != nil {
		return Texture{}, err
	}
	fm, ok := bitmapdecode.Lookup(e.format)
	if !ok {
		return Texture{}, fmt.Errorf("%w : %d", ErrFormatBitmap, e.format)
	}
	var t Texture
	if f.ActualResourceSize > 0 {
		t, err = decodeNiveau(f.Donnees(brut), e.larg, e.haut, fm, bitmapdecode.Tight, cote)
	} else {
		var niveaux []himodule.File
		niveaux, err = niveauxBitmap(m, f, e.nombre)
		if err != nil {
			return Texture{}, err
		}
		t, err = lisNiveaux(m, niveaux, e, fm, cote)
	}
	t.SRGB = courbeEnSRGB(e.courbe)
	return t, err
}

// niveauxBitmap rend les entrees des niveaux de mip du premier bitmap d'un tag `bitm` de `nombre`
// enregistrements dont les pixels vivent en ressources, du plus petit au plus grand. Pour un
// bitmap en tableau, la premiere ressource porte le premier bitmap et ses niveaux ; une ressource
// unique sans donnee propre (conteneur) les porte aussi.
func niveauxBitmap(m *himodule.Module, f himodule.File, nombre int) ([]himodule.File, error) {
	niveaux, err := m.Ressources(f)
	if err != nil || len(niveaux) == 0 {
		return niveaux, err
	}
	if nombre <= 1 && (len(niveaux) > 1 || !sansDonneePropre(niveaux[0])) {
		return niveaux, nil
	}
	if sous, err := m.Ressources(niveaux[0]); err == nil && len(sous) > 0 {
		return sous, nil
	}
	if nombre > 1 {
		return niveaux[:1], nil
	}
	return niveaux, nil
}

// sansDonneePropre dit si une entree ressource n'a que son en-tete et ses donnees de tag.
func sansDonneePropre(r himodule.File) bool {
	return r.HeaderSize > 0 && r.UncompSize <= r.HeaderSize+r.TagDataSize
}

// lisNiveaux parcourt les niveaux du plus grand au plus petit, garde le premier qui tient sous
// la cote et se decode ; le niveau k (en partant du haut) mesure larg>>k x haut>>k. Un niveau en
// ressource a ses lignes alignees sur 256 octets quand il en a la taille
// (bitmapdecode.Format.ResourceLayout).
func lisNiveaux(m *himodule.Module, niveaux []himodule.File, e enteteBitmap, f bitmapdecode.Format, cote int) (Texture, error) {
	derniere := fmt.Errorf("himap: bitmap without a readable level")
	for k := 0; k < len(niveaux); k++ {
		r := niveaux[len(niveaux)-1-k]
		l, h := max(e.larg>>k, 1), max(e.haut>>k, 1)
		if max(l, h) > cote && k < len(niveaux)-1 {
			continue
		}
		octets, err := m.Extract(r)
		if err != nil {
			derniere = err
			continue
		}
		d := r.Donnees(octets)
		t, err := decodeNiveau(d, l, h, f, f.ResourceLayout(len(d), l, h), cote)
		if err != nil {
			derniere = err
			continue
		}
		return t, nil
	}
	return Texture{}, derniere
}

// decodeNiveau decode le premier niveau de mip des octets (les niveaux suivants, s'il y en a,
// sont ignores), puis le reduit par moities jusqu'a la cote.
func decodeNiveau(octets []byte, l, h int, f bitmapdecode.Format, disp bitmapdecode.Layout, cote int) (Texture, error) {
	img, err := f.Decode(octets, l, h, disp)
	if err != nil {
		return Texture{}, fmt.Errorf("himap: decode %dx%d: %w", l, h, err)
	}
	for max(img.Rect.Dx(), img.Rect.Dy()) > cote && img.Rect.Dx() > 1 && img.Rect.Dy() > 1 {
		img = demiImage(img)
	}
	return Texture{Image: img, Monocanal: f.Mono()}, nil
}

// demiImage moyenne les pixels par carres de 2 x 2.
func demiImage(src *image.NRGBA) *image.NRGBA {
	l, h := src.Rect.Dx()/2, src.Rect.Dy()/2
	dst := image.NewNRGBA(image.Rect(0, 0, l, h))
	for y := 0; y < h; y++ {
		for x := 0; x < l; x++ {
			for c := 0; c < 4; c++ {
				s := 0
				for dy := 0; dy < 2; dy++ {
					for dx := 0; dx < 2; dx++ {
						s += int(src.Pix[(2*y+dy)*src.Stride+(2*x+dx)*4+c])
					}
				}
				dst.Pix[y*dst.Stride+x*4+c] = uint8(s / 4)
			}
		}
	}
	return dst
}
