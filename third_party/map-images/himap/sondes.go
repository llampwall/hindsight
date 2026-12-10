// Package himap — sondes.go : la lumiere cuite d'une carte, une grille de sondes d'irradiance.
//
// Le jeu n'a pas de lightmaps : sa lumiere indirecte (rebonds, ciel) est echantillonnee sur des
// grilles de sondes, region par region, une texture d'irradiance par region (schema DDGI).
//
// SOURCE : le tag `stlm` que le scenario donne a la structure jouee (niveau.go), dans le module
// `pc` de sa geometrie (definition `stlm.xml` du depot
// Z-15/Halo-Infinite-Tag-Editor, egale a la build courante ; verifiee sur Recharge : pas
// d'enregistrement fois nombre egal a la taille de chaque bloc) :
//
//	racine +0x10 : bloc « Probe regions », 0x5C o par region :
//	  +0x04 6 x f32 : bornes en axes Halo, par paires (xmin, xmax, ymin, ymax, zmin, zmax)
//	  +0x1C / +0x20 / +0x24 : nombre de sondes en X, Y, Z
//	  +0x28 : priorite (les regions emboitees, plus petites, ont la plus haute)
//	  +0x2C / +0x30 : rayon de fondu horizontal / vertical
//	  +0x34 : rang de la premiere texture de la region dans le `bitm` des sondes
//	  +0x38 : « VSM bitmap index », rang de sa texture de moments (-1 : aucune)
//	  +0x3C : « Z-offset bitmap index » (-1 : aucune) ; +0x40 : « Z spacing for Z-offsets »
//	  (LOCAL-CHANGE (onyx) : +0x38..+0x40 lus, porte d'infinite-library c0332be5)
//	racine +0x24 : reference du `bitm` des sondes (GlobalID a +8 de la reference)
//
// Le `bitm` des sondes porte trois textures 3D par region ; seule la premiere, l'irradiance, est
// lue : flottants R11G11B10, (nx * TuileSonde) x (ny * TuileSonde) x nz texels, une tuile carree
// par sonde rangee X d'abord, chaque tranche Z a la suite. Une tuile est un octaedre de
// TuileSonde-2 texels bordes d'un texel qui recopie le bord interieur ; une sonde enfouie dans un
// mur vaut zero partout. LOCAL-CHANGE (onyx) : la texture de moments de visibilite, au rang
// +0x38, est lue aussi : RG16F (format 52 ; R distance moyenne, G son carre moyen),
// (nx * TuileMoments) x (ny * TuileMoments) x nz, meme rangement et meme repere que l'irradiance,
// octaedre de TuileMoments-2 texels borde d'un texel (HaloInfinite.exe 0x140afdff4, 0x140afe45c ;
// docs/research/native-probe-moments.md de la Library).
//
// REPERE DE L'OCTAEDRE : le codage usuel, AXES MONDE HALO. Le texel (i, j) de l'interieur, en
// (u, v) = ((i + 0,5) / 6, (j + 0,5) / 6) * 2 - 1, est la direction (u, v, 1 - |u| - |v|),
// repliee sous l'equateur ((1 - |v|) sgn u, (1 - |u|) sgn v) : le centre de la tuile regarde +Z
// (le haut), i croissant +X, j croissant +Y, et la sonde y occupe le bloc de lignes y : c'est le
// repere que LitSondes REND. La MEMOIRE de la texture suit le V du GPU, l'inverse sur Y (sonde y au
// bloc ny-1-y, lignes de tuile vers -Y) : le lecteur retourne chaque tranche Z (retourneTranches).
// Mesure, pas suppose : TestSondesOrientation (sondes_gamefiles_test.go) et, dans la Library,
// TestSondesMiroirY (docs/research/native-probe-moments.md).
// LOCAL-CHANGE (onyx) : le retournement des tranches, porte d'infinite-library c0332be5.
//
// PLACE DES SONDES : au centre des cellules d'une boite decoupee en n par axe, la sonde i a
// min + (i + 0,5) (max - min) / n. Mesure : TestSondesEspacement.
package himap

// LOCAL-CHANGE: user-visible strings translated to English.

import (
	"fmt"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

// GroupeLumiereStatique : le groupe de tag de la lumiere cuite d'une structure.
const GroupeLumiereStatique = "stlm"

const (
	stlmOffRegions  = 0x10
	stlmOffBitmaps  = 0x24 // reference de tag : GlobalID a refOffGlobalID
	regionTaille    = 0x5C
	regionOffBornes = 0x04
	regionOffNombre = 0x1C
	regionOffPrio   = 0x28
	regionOffFondu  = 0x2C
	regionOffTex    = 0x34
	regionOffVSM    = 0x38 // LOCAL-CHANGE (onyx)
	regionOffDecalZ = 0x3C // LOCAL-CHANGE (onyx)
	regionOffPasZ   = 0x40 // LOCAL-CHANGE (onyx)
	bitmapOffProf   = 0x04

	// TuileSonde : le cote, en texels, de la tuile d'une sonde (octaedre de 6 et sa bordure).
	TuileSonde = 8
	// octetsIrradiance : un texel R11G11B10 flottant.
	octetsIrradiance = 4
	// TuileMoments : le cote, en texels, de la tuile de moments d'une sonde (octaedre de 14 et
	// sa bordure). LOCAL-CHANGE (onyx).
	TuileMoments = 16
	// octetsMoment : un texel RG16F.
	octetsMoment = 4
	// formatMoments : le format `bitm` de la texture de moments.
	formatMoments = 52
)

// RegionSondes : une grille de sondes et son irradiance.
type RegionSondes struct {
	// Min, Max : la boite de la region, axes monde Halo ; les sondes sont au centre de ses
	// cellules (cf. l'en-tete).
	Min, Max [3]float64
	// Nombre : sondes par axe (X, Y, Z).
	Nombre   [3]int
	Priorite int
	// FonduXY, FonduZ : la largeur, depuis le bord, ou la region cede a celle de dessous.
	FonduXY, FonduZ float64
	// Irradiance : les texels R11G11B10 de la region, tels que le jeu les stocke (cf. en-tete).
	Irradiance []byte
	// SkyVis (LOCAL-CHANGE (onyx)) : la vue du ciel de la region, les texels bruts r8_unorm du
	// rang debuts[i]+1 du `bitm` des sondes : meme dimensions et rangement que l'irradiance (une
	// tuile 8x8 par sonde), un octet par texel. Nil quand le rang est absent ou incoherent : une
	// carte ancienne ou atypique se lit quand meme, sans cette donnee.
	SkyVis []byte
	// Moments (LOCAL-CHANGE (onyx)) : les texels RG16F des moments de visibilite (distance
	// moyenne, carre moyen), une tuile de TuileMoments par sonde au rangement et au repere de
	// l'irradiance ; nil si la region n'en porte pas ou si sa texture ne tombe pas a la taille de
	// sa grille.
	Moments []byte
	// BiaisNormal (LOCAL-CHANGE (onyx)) : le `m_normalBias` que le jeu calcule pour la region,
	// min(1, 0,1 x la plus petite cellule) (cf. BiaisNormalSondes).
	BiaisNormal float64
}

// BiaisNormalSondes rend le `m_normalBias` d'une region (AirprobeRegionGPUData +60), tel que
// HaloInfinite.exe le calcule (0x140afe916..0x140afe958) : 0,1 fois la plus petite des trois
// cellules (etendue / nombre de sondes), plafonne a 1, en flottants 32 bits. pasZ, s'il est
// positif, remplace la cellule Z : c'est le cas d'une region a texture de decalages Z, ou le jeu
// prend le « Z spacing for Z-offsets » du tag (0x140afeb2d). LOCAL-CHANGE (onyx), porte
// d'infinite-library c0332be5.
func BiaisNormalSondes(min, max [3]float64, n [3]int, pasZ float64) float64 {
	var c [3]float32
	for k := range c {
		c[k] = (float32(max[k]) - float32(min[k])) / float32(n[k])
	}
	if pasZ > 0 {
		c[2] = float32(pasZ)
	}
	m := c[2]
	if c[1] < m {
		m = c[1]
	}
	if c[0] < m {
		m = c[0]
	}
	b := m * float32(0.1)
	if b > 1 {
		b = 1
	}
	return float64(b)
}

// rangsRegion : les rangs, dans le `bitm` des sondes, des textures d'une region (-1 : aucune), et
// le pas Z de ses decalages (cf. l'en-tete). LOCAL-CHANGE (onyx).
type rangsRegion struct {
	irradiance, vsm, decalZ int
	pasZ                    float64
}

// SondesLumiere : les regions de sondes d'une carte, dans l'ordre du tag.
type SondesLumiere struct {
	Regions []RegionSondes
}

// LitSondes rend les sondes du `stlm` de la structure jouee (SourcesLumiereDe). ok=false si la
// structure n'a pas de `stlm` ou si le tag n'a aucune region ; erreur si le tag est absent du
// module, si la lecture echoue ou si une texture ne tombe pas a la taille de sa grille.
func LitSondes(s SourcesLumiere) (SondesLumiere, bool, error) {
	if s.LumiereStatique == 0 {
		return SondesLumiere{}, false, nil
	}
	m, err := himodule.Open(s.ModuleStructure)
	if err != nil {
		return SondesLumiere{}, false, err
	}
	defer func() { _ = m.Close() }()
	ti, err := tagLumiereStatique(m, s.LumiereStatique)
	if err != nil {
		return SondesLumiere{}, false, err
	}
	regions, rangs, idBitmap, err := litRegionsSondes(ti)
	if err != nil || len(regions) == 0 {
		return SondesLumiere{}, false, err
	}
	if err := litIrradiances(m, idBitmap, regions, rangs); err != nil {
		return SondesLumiere{}, false, err
	}
	// LOCAL-CHANGE (onyx) : la vue du ciel du rang de l'irradiance + 1, toleree sur les regions
	// qui n'en ont pas (une carte sans ce rang se lit quand meme).
	litVisibiliteCiel(m, idBitmap, regions, rangs)
	return SondesLumiere{Regions: regions}, true, nil
}

// tagLumiereStatique rend le `stlm` `id` du module.
func tagLumiereStatique(m *himodule.Module, id uint32) (tagInfo, error) {
	f, ok := entreeParID(m, GroupeLumiereStatique, id)
	if !ok {
		return tagInfo{}, fmt.Errorf("himap: %s %#x absent from the module", GroupeLumiereStatique, id)
	}
	ti, err := tagDeEntree(m, f)
	if err != nil {
		return tagInfo{}, fmt.Errorf("himap: %s %#x: %w", GroupeLumiereStatique, id, err)
	}
	return ti, nil
}

// tagDeEntree extrait une entree et rend son tag, sans les donnees en ligne qui le suivent.
func tagDeEntree(m *himodule.Module, f himodule.File) (tagInfo, error) {
	brut, err := m.Extract(f)
	if err != nil {
		return tagInfo{}, err
	}
	if n := f.HeaderSize + f.TagDataSize; n > 0 && n <= len(brut) {
		brut = brut[:n]
	}
	return meilleurTagInfo(brut)
}

// litRegionsSondes decode le bloc des regions ; rend aussi, par region, les rangs de ses
// textures, et le GlobalID du `bitm` des sondes.
func litRegionsSondes(ti tagInfo) ([]RegionSondes, []rangsRegion, uint32, error) {
	tag := ti.tag
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return nil, nil, 0, err
	}
	rabs, rtaille := ti.blockAbs(racine)
	if stlmOffBitmaps+refOffGlobalID+4 > rtaille {
		return nil, nil, 0, fmt.Errorf("himap: %s: root block of %#x bytes", GroupeLumiereStatique, rtaille)
	}
	n := u32(tag, rabs+stlmOffRegions+compteTagBlock)
	cible := ti.subBlockTarget(racine, stlmOffRegions)
	if n == 0 || cible < 0 {
		return nil, nil, 0, nil
	}
	abs, taille := ti.blockAbs(cible)
	if taille != n*regionTaille || abs+taille > len(tag) {
		return nil, nil, 0, fmt.Errorf("himap: %s: %d regions over %#x bytes, %#x bytes expected each",
			GroupeLumiereStatique, n, taille, regionTaille)
	}
	regions := make([]RegionSondes, n)
	rangs := make([]rangsRegion, n)
	for i := range regions {
		o := abs + i*regionTaille
		r := &regions[i]
		for k := 0; k < 3; k++ {
			r.Min[k] = f32(tag, o+regionOffBornes+8*k)
			r.Max[k] = f32(tag, o+regionOffBornes+8*k+4)
			r.Nombre[k] = i32(tag, o+regionOffNombre+4*k)
			if r.Nombre[k] <= 0 || r.Max[k] < r.Min[k] {
				return nil, nil, 0, fmt.Errorf("himap: %s: region %d inconsistent (%v probes, %v..%v)",
					GroupeLumiereStatique, i, r.Nombre, r.Min, r.Max)
			}
		}
		r.Priorite = i32(tag, o+regionOffPrio)
		r.FonduXY, r.FonduZ = f32(tag, o+regionOffFondu), f32(tag, o+regionOffFondu+4)
		// LOCAL-CHANGE (onyx) : les rangs de moments et de decalages Z, et le biais normal.
		rangs[i] = rangsRegion{
			irradiance: i32(tag, o+regionOffTex), vsm: i32(tag, o+regionOffVSM),
			decalZ: i32(tag, o+regionOffDecalZ), pasZ: f32(tag, o+regionOffPasZ),
		}
		pasZ := 0.0
		if rangs[i].decalZ >= 0 {
			pasZ = rangs[i].pasZ
		}
		r.BiaisNormal = BiaisNormalSondes(r.Min, r.Max, r.Nombre, pasZ)
	}
	return regions, rangs, uint32(u32(tag, rabs+stlmOffBitmaps+refOffGlobalID)), nil
}

// litIrradiances lit, pour chaque region, sa premiere texture dans le `bitm` des sondes (rang
// `rangs[i].irradiance`) et verifie ses dimensions contre la grille ; puis ses moments (rang
// `rangs[i].vsm`, le champ du tag et non « premiere + 2 »), laisses a nil s'ils manquent ou ne
// tombent pas juste : l'irradiance suffit a eclairer (LOCAL-CHANGE (onyx)).
func litIrradiances(m *himodule.Module, id uint32, regions []RegionSondes, rangs []rangsRegion) error {
	f, ok := entreeParID(m, GroupeBitmap, id)
	if !ok {
		return fmt.Errorf("himap: probe bitmap %#x absent from the module", id)
	}
	ti, err := tagDeEntree(m, f)
	if err != nil {
		return fmt.Errorf("himap: probe bitmap: %w", err)
	}
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return err
	}
	c := ti.subBlockTarget(racine, bitmOffBitmaps)
	if c < 0 {
		return fmt.Errorf("himap: probe bitmap without a textures block")
	}
	babs, btaille := ti.blockAbs(c)
	res, err := m.Ressources(f)
	if err != nil {
		return err
	}
	if len(res) != btaille/bitmapStride {
		return fmt.Errorf("himap: probe bitmap: %d textures, %d resources", btaille/bitmapStride, len(res))
	}
	for i := range regions {
		r := &regions[i]
		k := rangs[i].irradiance
		if k < 0 || k >= len(res) {
			return fmt.Errorf("himap: region %d: texture %d outside the %d of the bitmap", i, k, len(res))
		}
		o := babs + k*bitmapStride
		l, h, p := int(u16(ti.tag, o+bitmapOffLarg)), int(u16(ti.tag, o+bitmapOffHaut)), int(u16(ti.tag, o+bitmapOffProf))
		if l != r.Nombre[0]*TuileSonde || h != r.Nombre[1]*TuileSonde || p != r.Nombre[2] {
			return fmt.Errorf("himap: region %d: texture %dx%dx%d for %v probes", i, l, h, p, r.Nombre)
		}
		brut, err := m.Extract(res[k])
		if err != nil {
			return fmt.Errorf("himap: region %d: %w", i, err)
		}
		d := res[k].Donnees(brut)
		if len(d) != l*h*p*octetsIrradiance {
			return fmt.Errorf("himap: region %d: %d bytes of irradiance, %d expected", i, len(d), l*h*p*octetsIrradiance)
		}
		// LOCAL-CHANGE (onyx) : dans le repere du jeu (cf. retourneTranches).
		r.Irradiance = retourneTranches(d, l*octetsIrradiance, h, p)
		r.Moments = momentsNatifs(m, ti, babs, res, rangs[i].vsm, r.Nombre)
	}
	return nil
}

// momentsNatifs lit la texture de moments de rang k (cf. l'en-tete), retournee comme
// l'irradiance ; nil si le rang manque, si son format n'est pas RG16F ou si elle ne tombe pas a
// la taille de la grille. LOCAL-CHANGE (onyx), porte d'infinite-library c0332be5.
func momentsNatifs(m *himodule.Module, ti tagInfo, babs int, res []himodule.File, k int, n [3]int) []byte {
	if k < 0 || k >= len(res) {
		return nil
	}
	o := babs + k*bitmapStride
	if int(u16(ti.tag, o+bitmapOffFormat)) != formatMoments {
		return nil
	}
	l, h, p := int(u16(ti.tag, o+bitmapOffLarg)), int(u16(ti.tag, o+bitmapOffHaut)), int(u16(ti.tag, o+bitmapOffProf))
	if l != n[0]*TuileMoments || h != n[1]*TuileMoments || p != n[2] {
		return nil
	}
	brut, err := m.Extract(res[k])
	if err != nil {
		return nil
	}
	d := res[k].Donnees(brut)
	if len(d) != l*h*p*octetsMoment {
		return nil
	}
	return retourneTranches(d, l*octetsMoment, h, p)
}

// retourneTranches rend une copie de la texture 3D dont chaque tranche Z a ses lignes dans
// l'ordre inverse. La memoire d'une texture de sondes suit le V du GPU : le jeu adresse la sonde y
// au bloc de lignes ny-1-y (m_gridToUVWScale = (1, -1, 1) / n, HaloInfinite.exe 0x140afe79f) et
// une ligne de tuile croissante va vers -Y. Retournee, la tranche a la sonde y au bloc y et ses
// lignes de tuile croissant vers +Y, le repere de l'en-tete et celui des tuiles du blob Forge
// (sondes_forge.go, deja juste, non retourne). LOCAL-CHANGE (onyx), porte d'infinite-library
// c0332be5 (docs/research/native-probe-moments.md).
func retourneTranches(d []byte, ligne, h, p int) []byte {
	out := make([]byte, len(d))
	for z := 0; z < p; z++ {
		tranche := z * h * ligne
		for j := 0; j < h; j++ {
			copy(out[tranche+j*ligne:tranche+(j+1)*ligne], d[tranche+(h-1-j)*ligne:tranche+(h-j)*ligne])
		}
	}
	return out
}

// litVisibiliteCiel lit, pour chaque region, sa deuxieme texture dans le `bitm` des sondes (rang
// `debuts[i]+1`) : la vue du ciel, un octet par texel (r8_unorm), aux dimensions de l'irradiance.
// LOCAL-CHANGE (onyx). Une region dont le rang est absent ou dont la texture ne tombe pas a la
// taille de sa grille garde SkyVis nil : une carte ancienne ou atypique se lit quand meme, sans
// cette donnee (pas d'erreur, pas de carte ecartee).
func litVisibiliteCiel(m *himodule.Module, id uint32, regions []RegionSondes, rangs []rangsRegion) {
	f, ok := entreeParID(m, GroupeBitmap, id)
	if !ok {
		return
	}
	ti, err := tagDeEntree(m, f)
	if err != nil {
		return
	}
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return
	}
	c := ti.subBlockTarget(racine, bitmOffBitmaps)
	if c < 0 {
		return
	}
	babs, btaille := ti.blockAbs(c)
	res, err := m.Ressources(f)
	if err != nil {
		return
	}
	if len(res) != btaille/bitmapStride {
		return
	}
	for i := range regions {
		r := &regions[i]
		k := rangs[i].irradiance + 1
		if k < 0 || k >= len(res) {
			continue // pas de rang de vue du ciel pour cette region (carte ancienne ou atypique)
		}
		o := babs + k*bitmapStride
		l, h, p := int(u16(ti.tag, o+bitmapOffLarg)), int(u16(ti.tag, o+bitmapOffHaut)), int(u16(ti.tag, o+bitmapOffProf))
		// Meme grille que l'irradiance (comme la verification du rang debuts[i], cf. litIrradiances).
		if l != r.Nombre[0]*TuileSonde || h != r.Nombre[1]*TuileSonde || p != r.Nombre[2] {
			continue
		}
		brut, err := m.Extract(res[k])
		if err != nil {
			continue
		}
		d := res[k].Donnees(brut)
		// r8_unorm : un octet par texel (cf. l'en-tete).
		if len(d) != l*h*p {
			continue
		}
		// Meme memoire que l'irradiance, meme retournement (cf. retourneTranches).
		r.SkyVis = retourneTranches(d, l, h, p)
	}
}

// entreeParID cherche l'entree d'un groupe par son GlobalID.
func entreeParID(m *himodule.Module, groupe string, id uint32) (himodule.File, bool) {
	for _, f := range m.Files(groupe) {
		if f.GlobalID == id {
			return f, true
		}
	}
	return himodule.File{}, false
}
