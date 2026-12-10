// Package himap : masque de nuages declare par l'etat du monde.
package himap

// LOCAL-CHANGE: user-visible strings translated to English.

import (
	"bytes"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"math"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

// Ciel porte le masque monocanal des nuages, s'il existe.
type Ciel struct {
	Masque          *image.Gray
	IntensiteSoleil *float64
	// LOCAL-CHANGE (infinite-theater-3d): variant sky and uninterpreted mvar fields.
	ForgeColor                 *[3]float64
	ForgeField23, ForgeField27 *float64
	// LOCAL-CHANGE (infinite-theater-3d, onyx): CouleurCiel, dwsgOffRefCiel, dwsgOffCouleurCiel and
	// couleurCielRacine ported from infinite-library e8dcb1d.
	// CouleurCiel : teinte RGB lineaire au root dwsg +0x17c8 (dwsgOffCouleurCiel), juste apres
	// une reference de tag `bitm` non resolue a +0x1794 (dwsgOffRefCiel). INFEREE "couleur de
	// ciel" par sa position (juste apres une reference de texture, jamais un fog/scalaire seul)
	// et son profil (toujours proche du blanc, teinte decalee, jamais une couleur saturee ou
	// sombre) ; PAS confirmee par un rendu ou une capture du jeu. CONFIRMEE (gamefiles, 2026-11-22,
	// branche `research/dwsg-structs`) : non nulle sur 5 dwsg de cartes natives (Recharge
	// `sgh_blueprint`, `forest`, `catalyst`, `ctf_breaker`, `btb_exiled`), nulle sur les 2 dwsg de
	// canevas Forge vierges testes (`fo11_blank`, `fo09_academy` — le canevas de Vacance). Les
	// cartes Forge (Solitude, Empyrean, Vacance) partagent le dwsg VIDE de leur canevas : ce champ
	// NE PEUT PAS expliquer leur ciel/brume propres, qui restent portes ailleurs (root[1][39] du
	// `.mvar, non resolu — voir SOLVED.md "Forge sky and atmosphere").
	CouleurCiel *[3]float64
	// LOCAL-CHANGE (infinite-theater-3d, onyx): the dwsg global cubemap, the level's painted sky.
	// CubeID is the dwsg root's `bitm` reference (refCielRacine); Cube its six linear faces
	// when the reference resolves through the module index, nil otherwise.
	CubeID uint32
	Cube   *[CubeFaceCount]*FaceLineaire
}

// dwsgOffRefCiel: the dwsg root's tag reference (28 bytes), group `bitm` CONFIRMED (gamefiles,
// 2026-11-22) on 8 dwsg (6 native maps, 2 blank Forge canvases): the GlobalID at
// dwsgOffRefCiel+8, the group FourCC at dwsgOffRefCiel+0x14. LOCAL-CHANGE (infinite-theater-3d,
// onyx): the reference is now tried through the module index (LitFacesCubeLineaireIdx) and, when
// it resolves, published as `ciel.cubemap`; the cube lives in the map module's `ds` sibling,
// which GeometrySearchPath now includes (decoder sweep, 2026-11-29: Streets 0xcd20a3d8, Recharge
// 0x791e27b2; Live Fire's slot is empty), and a failed lookup leaves the sky as it is today.
const dwsgOffRefCiel = 0x1794

// dwsgOffCouleurCiel : couleur de ciel (3 x f32, lineaire), immediatement apres dwsgOffRefCiel
// (0x1c o : dwsgOffRefCiel + 0x1c = dwsgOffCouleurCiel).
const dwsgOffCouleurCiel = 0x17c8

// couleurCielRacine lit la couleur de ciel d'un bloc racine dwsg deja localise (ses octets
// propres, pas le tag entier) ; nil si le bloc est trop court ou la couleur nulle (canevas vide).
func couleurCielRacine(racine []byte) *[3]float64 {
	if len(racine) < dwsgOffCouleurCiel+12 {
		return nil
	}
	c := [3]float64{f32(racine, dwsgOffCouleurCiel), f32(racine, dwsgOffCouleurCiel+4), f32(racine, dwsgOffCouleurCiel+8)}
	if c[0] == 0 && c[1] == 0 && c[2] == 0 {
		return nil
	}
	return &c
}

// refCielRacine reads the dwsg root's global-cubemap bitm reference: the u32 at
// dwsgOffRefCiel+8; 0 when the block is too short or the reference is 0 or 0xFFFFFFFF (none).
func refCielRacine(racine []byte) uint32 {
	if len(racine) < dwsgOffRefCiel+12 {
		return 0
	}
	id := uint32(u32(racine, dwsgOffRefCiel+8))
	if id == 0 || id == 0xFFFFFFFF {
		return 0
	}
	return id
}

// LitCiel lit le bloc Panning Cloud Settings du dwsg nomme par le scenario.
func LitCiel(src SourcesLumiere, racine, module string) (*Ciel, error) {
	if src.EtatDuMonde == 0 {
		return nil, nil
	}
	m, err := himodule.Open(src.ModuleEtat)
	if err != nil {
		return nil, err
	}
	defer m.Close()
	f, ok := entreeParID(m, GroupeEtatDuMonde, src.EtatDuMonde)
	if !ok {
		return nil, fmt.Errorf("dwsg %#x missing", src.EtatDuMonde)
	}
	ti, err := tagDeEntree(m, f)
	if err != nil {
		return nil, err
	}
	id, err := masqueCiel(ti)
	if err != nil {
		return nil, err
	}
	ciel := &Ciel{}
	if soleil, err := litSoleilDwsg(ti.tag); err == nil && soleil.Drapeaux&(SoleilRemplacePrincipal|SoleilIntensite) == SoleilRemplacePrincipal|SoleilIntensite && !math.IsNaN(soleil.Intensite) && !math.IsInf(soleil.Intensite, 0) && soleil.Intensite >= 0 {
		ciel.IntensiteSoleil = &soleil.Intensite
	}
	if r, err := ti.rootBlockIndex(); err == nil {
		if abs, n := ti.blockAbs(r); abs >= 0 && n >= 0 && abs+n <= len(ti.tag) {
			bloc := ti.tag[abs : abs+n]
			ciel.CouleurCiel = couleurCielRacine(bloc)
			// LOCAL-CHANGE (infinite-theater-3d, onyx): the global cubemap reference, next door.
			ciel.CubeID = refCielRacine(bloc)
		}
	}
	if id == 0 && ciel.CubeID == 0 {
		return ciel, nil
	}
	// The module index is shared by the cloud mask and the cubemap lookups; it is built when
	// either reference is non-zero.
	chemins, err := GeometrySearchPath(racine, module)
	var idx *ModuleIndex
	if err == nil {
		idx, err = NewModuleIndex(chemins...)
	}
	if err != nil {
		// The mask path keeps today's behavior (the error propagates); a lookup that only the
		// cube reference needs cannot resolve leaves the cube nil and the sky on its color.
		if id == 0 {
			return ciel, nil
		}
		return ciel, err
	}
	defer idx.Close()
	if id != 0 {
		tex, err := LitBitmap(idx, id, 512)
		if err != nil {
			return ciel, err
		}
		img := image.NewGray(tex.Image.Bounds())
		for y := img.Rect.Min.Y; y < img.Rect.Max.Y; y++ {
			for x := img.Rect.Min.X; x < img.Rect.Max.X; x++ {
				img.SetGray(x, y, color.Gray{Y: tex.Image.NRGBAAt(x, y).R})
			}
		}
		ciel.Masque = img
	}
	if ciel.CubeID != 0 {
		// A lookup or decode failure leaves the cube nil; the sky's color and mask stand.
		if _, faces, err := LitFacesCubeLineaireIdx(idx, ciel.CubeID); err == nil {
			ciel.Cube = &faces
		}
	}
	return ciel, nil
}

// masqueCiel lit la premiere texture du bloc de nuages panoramiques.
func masqueCiel(ti tagInfo) (uint32, error) {
	const champ = 0x177c
	const taille = 0x40
	root, err := ti.rootBlockIndex()
	if err != nil {
		return 0, err
	}
	abs, n := ti.blockAbs(root)
	if champ+compteTagBlock+4 > n || abs+n > len(ti.tag) {
		return 0, fmt.Errorf("dwsg root truncated")
	}
	count := u32(ti.tag, abs+champ+compteTagBlock)
	if count == 0 {
		return 0, nil
	}
	b := ti.subBlockTarget(root, champ)
	if b < 0 {
		return 0, fmt.Errorf("clouds block missing")
	}
	off, size := ti.blockAbs(b)
	if size != count*taille || off < 0 || off+size > len(ti.tag) {
		return 0, fmt.Errorf("clouds block truncated")
	}
	return idReference(ti.tag, off+0x24), nil
}

// cielCubeMaxSide: the sky cubemap's faces are bounded to this side before publication, the
// same way a reflection probe's faces are (glb_reflection_hdr.go's reduit).
const cielCubeMaxSide = 512

// ajouteCubemapCiel publishes the level's sky cubemap into the buffer the way a reflection
// probe's linear faces are (ajouteFacesLineaires), each face bounded to cielCubeMaxSide; nil
// when the cube is absent, which leaves the scene extras without a `cubemap` key.
func ajouteCubemapCiel(doc *gltfDoc, bin *tamponGLB, cube *[CubeFaceCount]*FaceLineaire) map[string]any {
	if cube == nil {
		return nil
	}
	reduits := [CubeFaceCount]*FaceLineaire{}
	for i, f := range *cube {
		if f != nil {
			reduits[i] = f.reduit(cielCubeMaxSide)
		}
	}
	return ajouteFacesLineaires(doc, bin, reduits)
}

// EcritGLBCiel ajoute le ciel aux extras de scene sans dupliquer le soleil.
func EcritGLBCiel(w io.Writer, m *MaillageMonde, generateur string, extras map[string]any, ciel *Ciel) error {
	doc, bin, err := documentGLB(m, generateur, extras)
	if err != nil {
		return err
	}
	if ciel != nil {
		v := map[string]any{}
		if ciel.IntensiteSoleil != nil && (m.Soleil == nil || !m.Soleil.AvecIntensite) {
			v["sunIntensity"] = *ciel.IntensiteSoleil
		}
		if ciel.CouleurCiel != nil {
			v["color"] = *ciel.CouleurCiel
		}
		if ciel.ForgeColor != nil || ciel.ForgeField23 != nil || ciel.ForgeField27 != nil {
			forge := map[string]any{}
			if ciel.ForgeColor != nil {
				forge["color"] = *ciel.ForgeColor
			}
			if ciel.ForgeField23 != nil {
				forge["field23"] = *ciel.ForgeField23
			}
			if ciel.ForgeField27 != nil {
				forge["field27"] = *ciel.ForgeField27
			}
			v["forge"] = forge
		}
		if ciel.Masque != nil {
			var b bytes.Buffer
			if err := png.Encode(&b, ciel.Masque); err != nil {
				return err
			}
			v["cloudTexture"] = ajouteImage(doc, bin, b.Bytes(), mimePNG)
		}
		// LOCAL-CHANGE (infinite-theater-3d, onyx): the global cubemap, when it resolved.
		if cm := ajouteCubemapCiel(doc, bin, ciel.Cube); cm != nil {
			v["cubemap"] = cm
		}
		if doc.Scenes[0].Extras == nil {
			doc.Scenes[0].Extras = map[string]any{}
		}
		doc.Scenes[0].Extras["ciel"] = v
	}
	roots := make([]int, len(doc.Nodes))
	for i := range roots {
		roots[i] = i
	}
	return termineGLB(w, doc, bin, roots)
}
