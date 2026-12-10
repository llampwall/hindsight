// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, ported from The Library's
// mapextractor/internal/himap/camera_fx.go (infinite-library 250aee0, 2026-11-22).
// Package himap — camera_fx.go : les reglages de camera (`cfxs`) AU-DELA du bloc d'exposition
// (exposition.go).
//
// Preuve des offsets et types (TestCensusCameraFX, census_camera_fx_gamefiles_test.go) : les 33
// `cfxs` de l'installation ont une racine de 1288 octets et n'ont pas de bloc de structure.
//
// Preuve des NOMS (TestCfxsPostProcessShaders, cfxs_names_gamefiles_test.go : lecture du
// metadata de reflection de chaque programme `shbc`, puis listings DXC de la famille de
// post-traitement, %TEMP%\infinite-library-dxc\) :
//   - rayon et intensite SSAO : la famille GTAO `87c73800` porte `cbGroundTruthAOConstants`
//     (`maxRadiusWorldDistance` @120, `minRadiusWorldDistance` @124, `outerWorldRadius` @208 :
//     le rayon de l'occlusion est une DISTANCE DANS LE MONDE, en metres dans l'unite du jeu) et
//     `cbGTAOTemporalFilterConstants` (`finalIntensity` @80, borne a 0-1). CONTREDIT par la
//     disposition Z-15 (`cfxs.xml`, voir le bloom ci-dessous) : +0x034 y est « prevent fluctuation
//     time range » du bloc d'exposition et +0x03C « sensitivity (0-1) » de l'auto-exposition ; ces
//     deux noms restent donc INFERES et douteux (docs/SOLVED.md, « Bloom »).
//   - LUT : `cbPostprocessColorGradingParameters` (famille `d8d54cf5`) porte
//     `psLutParameters[8]` (echelle + index de texture chacun) et `psLutLerp`. +0x120 est une LUT
//     de gradation confirmee (cube 32x32x32). +0x218 N'EST PAS confirmee : son bitm est une
//     texture 1280x720 de profondeur 1 (resolution ecran), pas un cube — le listing statique ne
//     prouve pas qu'elle alimente `psLutParameters[4]` plutot qu'une autre passe (voir lut.go).
//   - auto-emission : le vocabulaire du moteur pour cet effet est `self_illum`
//     (`self_illum_intensity`, `self_illum_tint` de `cbPerViewConstants`, famille `3942d91f`).
//   - aucun cbuffer ne miroite la racine `cfxs` telle quelle : la correspondance exacte
//     offset -> membre n'est pas prouvable, seulement le sens de chaque champ.
//
// BLOOM (docs/SOLVED.md, « Bloom »). Disposition Z-15/Halo-Infinite-Tag-Editor `cfxs.xml`
// (citee, non reprise) : apres le bloc d'exposition (+0x10..+0x37), l'auto-exposition (+0x38),
// deux fonctions (+0x40, +0x5C, 0x1C octets chacune : drapeaux, puis une donnee de 0x18), puis six
// blocs de bloom, chacun ouvert par ses drapeaux u16 (bit 0 « use default (ignore these values) »,
// bit 4 « fixed ») et 2 octets de bourrage. Les offsets tombent juste sur l'installation : la
// reference `efex` mesuree a +0x100 est « effect exposure override », la reference `bitm` a
// +0x120 la « color grading texture », et le triplet +0x0D4 porte une couleur (0.65, 0.83, 1 sur
// Behemoth). Les deux lectures anterieures (+0x0BC « seuil », +0x0D4 « intensite ») etaient
// fausses : ce sont l'intensite de la grande couche et le rouge de la teinte.
//
//	+0x078 highlight bloom          drapeaux, +0x07C valeur (puis changement max, vitesse)
//	+0x088 highlight bloom threshold drapeaux, +0x08C valeur
//	+0x098 ambient (inherent) bloom drapeaux, +0x09C valeur
//	+0x0A8 bloom intensity          drapeaux, +0x0AC valeur
//	+0x0B8 layer intensity          drapeaux, +0x0BC grande, +0x0C0 moyenne, +0x0C4 petite
//	+0x0D0 tint color               drapeaux, +0x0D4 R, +0x0D8 G, +0x0DC B
//
// Ce que lit le jeu (listings DXC, %TEMP%\infinite-library-dxc\bloom\) : la passe d'extraction
// `31771cf3` (shdv 1e3a9778) fait out = (k + ps_scale.y) * c, k = ps_scale.x (m - ps_scale.z) / m
// quand m = max(r, g, b) depasse ps_scale.z, 0 sinon ; la passe de combinaison `49cc8f57`
// (shdv e66c7407) fait (ps_intensity.x L0 + .y L1 + .z L2) * ps_scale.xyz + L3. Champs CONFIRMES
// par le listing : un eclat, un seuil sur le canal max, un terme ambiant, trois poids de couche,
// une teinte RGB. Correspondance champ -> constante INFEREE des noms (eclat -> ps_scale.x, ambiant
// -> .y, seuil -> .z ; couches grande/moyenne/petite -> ps_intensity.xyz ; teinte x intensite ->
// ps_scale.xyz) : le moteur assemble les cbuffers a l'execution.
//
// « Use default » : les globals du jeu (`matg`) nomment un `cfxs` par defaut (0000005d sur
// l'installation, une reference typee `cfxs` du `matg` 000024a6) ; un bloc au drapeau leve prend
// la valeur de ce `cfxs` (INFERE : le sens de « default »). Quand le bloc du defaut est lui-meme
// « use default » (le seuil, sur 32 des 33), la valeur stockee est gardee faute de mieux.
//
//	Cfxs +0x034 rayon SSAO f32 (0.033 a 0.5 ; nom douteux, voir ci-dessus)
//	     +0x03C intensite SSAO f32 (0 a 1 ; nom douteux)
//	     +0x100 reference 28 octets (groupe efex, « effect exposure override » selon Z-15)
//	     +0x120 reference 28 octets (groupe bitm, par defaut bba3c6c3, LUT de gradation : un cube
//	            32x32x32, confirme — lut.go)
//	     +0x178 echelle d'auto-emission f32 (1 sur les 33 ; nom infere)
//	     +0x218 reference 28 octets (groupe bitm, par defaut 00404fb1, LUT de gradation NON
//	            CONFIRMEE : ce bitm est une texture 1280x720 de profondeur 1, pas un cube ; peut
//	            etre un vignettage/lens-dirt plutot qu'une LUT — lut.go, docs/SOLVED.md)
package himap

import (
	"fmt"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

const (
	cfxsOffSsaoradius    = 0x034
	cfxsOffSsaointensite = 0x03C
	cfxsOffPostEffet     = 0x100
	cfxsOffLUT1          = 0x120
	cfxsOffAutoEmission  = 0x178
	cfxsOffLUT2          = 0x218
	// cfxsFinCameraFX : la fin de la partie du bloc racine lue ici.
	cfxsFinCameraFX = cfxsOffLUT2 + refOffGlobalID + 4

	// Les blocs de bloom (disposition Z-15, voir l'en-tete) : l'offset de leurs drapeaux ; leurs
	// valeurs suivent a +4.
	cfxsOffBloomEclat     = 0x078
	cfxsOffBloomSeuil     = 0x088
	cfxsOffBloomAmbiant   = 0x098
	cfxsOffBloomIntensite = 0x0A8
	cfxsOffBloomCouches   = 0x0B8
	cfxsOffBloomTeinte    = 0x0D0
	// cfxsOffValeurBloc : l'ecart entre les drapeaux d'un bloc et sa premiere valeur.
	cfxsOffValeurBloc = 4

	// GroupeGlobaux : les globals du jeu, qui nomment le `cfxs` par defaut.
	GroupeGlobaux = "matg"
)

// BlocParDefaut : le bit « use default (ignore these values) » des drapeaux d'un bloc de `cfxs`.
const BlocParDefaut uint16 = 1 << 0

// Les provenances d'une valeur de bloom resolue (ReglagesBloom.Source).
const (
	// BloomDuNiveau : le bloc du `cfxs` de la carte porte ses propres valeurs.
	BloomDuNiveau = "level"
	// BloomDuDefaut : le bloc est « use default » et le `cfxs` par defaut des globals le porte.
	BloomDuDefaut = "default"
	// BloomStocke : le bloc est « use default » sans defaut lisible (ou au bloc lui-meme par
	// defaut) : la valeur stockee est gardee, le defaut du moteur n'etant pas connu.
	BloomStocke = "stored"
)

// ReglagesBloom : les six blocs de bloom d'un `cfxs`, resolus contre le `cfxs` par defaut.
type ReglagesBloom struct {
	Eclat     float64    // +0x07C highlight bloom
	Seuil     float64    // +0x08C highlight bloom threshold
	Ambiant   float64    // +0x09C ambient (inherent) bloom
	Intensite float64    // +0x0AC bloom intensity
	Couches   [3]float64 // +0x0BC grande, moyenne, petite couche
	Teinte    [3]float64 // +0x0D4 teinte RGB
	// Source : la provenance de chaque bloc (BloomDuNiveau, BloomDuDefaut, BloomStocke), par cle
	// d'extra ("highlight", "threshold", "ambient", "intensity", "layers", "tint").
	Source map[string]string
	// Defaut : le `cfxs` par defaut lu (0 : aucun).
	Defaut uint32
}

// ReglagesCameraFX : la partie du bloc racine d'un `cfxs` au-dela de l'exposition, telle qu'elle
// est stockee (le bloom, resolu). Les offsets et types sont fixes par le census ; les noms,
// confirmes par les listings DXC sauf ceux marques inferes (voir l'en-tete).
type ReglagesCameraFX struct {
	Ssaoradius      float64 // +0x034, nom douteux (voir l'en-tete)
	Ssaointensite   float64 // +0x03C, nom douteux
	AutoEmission    float64 // +0x178, echelle du self_illum des materiaux (infere)
	LUT1            uint32  // +0x120, LUT de gradation confirmee (reference bitm, 0 : vide)
	LUT2            uint32  // +0x218, reference bitm (0 : vide) ; usage LUT non confirme (lut.go)
	PostEffet       uint32  // +0x100, reference efex (0 : vide)
	Bloom           ReglagesBloom
	ReglagesLumiere uint32 // le `LigS` lu
	ReglagesCamera  uint32 // le `cfxs` lu
	// LOCAL-CHANGE (infinite-theater-3d, onyx): the deferred reflection block
	// (camera_fx_reflections.go), resolved like the bloom; nil without one.
	Reflexions *ReglagesReflexions
}

// CleCameraFXGLB : la cle de `scenes[0].extras` qui porte les reglages de camera de la carte.
const CleCameraFXGLB = "levelupCameraFX"

// extrasCameraFX rend les reglages de camera tels que stockes, le bloom resolu sous "bloom"
// (eclat, seuil, ambiant, intensite, couches grande/moyenne/petite, teinte, provenance de chaque
// bloc) ; nil sans reglages lus.
func extrasCameraFX(r *ReglagesCameraFX) map[string]any {
	if r == nil {
		return nil
	}
	b := r.Bloom
	return map[string]any{
		"ssaoRadius": r.Ssaoradius, "ssaoIntensity": r.Ssaointensite,
		"selfIllumination": r.AutoEmission,
		"lut1":             r.LUT1, "lut2": r.LUT2, "postEffect": r.PostEffet,
		"bloom": map[string]any{
			"highlight": b.Eclat, "threshold": b.Seuil, "ambient": b.Ambiant, "intensity": b.Intensite,
			"layers": b.Couches[:], "tint": b.Teinte[:], "source": b.Source, "defaultCfxs": b.Defaut,
		},
		// LOCAL-CHANGE (infinite-theater-3d, onyx): the deferred reflection block.
		"reflections": extrasReflexionsCamera(r.Reflexions),
	}
}

// blocsBloom : les six blocs de bloom tels que stockes, avec leurs drapeaux.
type blocsBloom struct {
	drapeaux [6]uint16 // eclat, seuil, ambiant, intensite, couches, teinte
	valeurs  ReglagesBloom
}

// clesBloom : la cle d'extra de chaque bloc, dans l'ordre de blocsBloom.drapeaux.
var clesBloom = [6]string{"highlight", "threshold", "ambient", "intensity", "layers", "tint"}

// litBlocsBloom lit les six blocs de bloom du bloc racine qui commence a `a` (taille verifiee par
// l'appelant).
func litBlocsBloom(raw []byte, a int) blocsBloom {
	var b blocsBloom
	offs := [6]int{cfxsOffBloomEclat, cfxsOffBloomSeuil, cfxsOffBloomAmbiant, cfxsOffBloomIntensite,
		cfxsOffBloomCouches, cfxsOffBloomTeinte}
	for i, o := range offs {
		b.drapeaux[i] = u16(raw, a+o)
	}
	v := func(o, k int) float64 { return f32(raw, a+o+cfxsOffValeurBloc+4*k) }
	b.valeurs.Eclat = v(cfxsOffBloomEclat, 0)
	b.valeurs.Seuil = v(cfxsOffBloomSeuil, 0)
	b.valeurs.Ambiant = v(cfxsOffBloomAmbiant, 0)
	b.valeurs.Intensite = v(cfxsOffBloomIntensite, 0)
	for k := range 3 {
		b.valeurs.Couches[k] = v(cfxsOffBloomCouches, k)
		b.valeurs.Teinte[k] = v(cfxsOffBloomTeinte, k)
	}
	return b
}

// resoutBloom rend le bloom du niveau, chaque bloc « use default » pris au `cfxs` par defaut
// quand celui-ci le porte (defaut nil : aucun lisible), sa valeur stockee sinon.
func resoutBloom(niveau blocsBloom, defaut *blocsBloom, idDefaut uint32) ReglagesBloom {
	out := niveau.valeurs
	out.Source = map[string]string{}
	if defaut != nil {
		out.Defaut = idDefaut
	}
	for i, cle := range clesBloom {
		switch {
		case niveau.drapeaux[i]&BlocParDefaut == 0:
			out.Source[cle] = BloomDuNiveau
		case defaut != nil && defaut.drapeaux[i]&BlocParDefaut == 0:
			out.Source[cle] = BloomDuDefaut
			copieBlocBloom(&out, defaut.valeurs, i)
		default:
			out.Source[cle] = BloomStocke
		}
	}
	return out
}

// copieBlocBloom copie le bloc i (ordre de clesBloom) de src dans dst.
func copieBlocBloom(dst *ReglagesBloom, src ReglagesBloom, i int) {
	switch i {
	case 0:
		dst.Eclat = src.Eclat
	case 1:
		dst.Seuil = src.Seuil
	case 2:
		dst.Ambiant = src.Ambiant
	case 3:
		dst.Intensite = src.Intensite
	case 4:
		dst.Couches = src.Couches
	case 5:
		dst.Teinte = src.Teinte
	}
}

// racineCfxs rend le debut du bloc racine d'un tag `cfxs`, verifie assez long pour cette lecture.
func racineCfxs(raw []byte) (int, error) {
	ti, err := meilleurTagInfo(raw)
	if err != nil {
		return 0, fmt.Errorf("himap: %s : %w", GroupeReglagesCamera, err)
	}
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return 0, err
	}
	a, taille := ti.blockAbs(racine)
	if cfxsFinCameraFX > taille || a+taille > len(raw) {
		return 0, fmt.Errorf("himap: %s : bloc racine de %#x o", GroupeReglagesCamera, taille)
	}
	return a, nil
}

// litCameraFXCfxs decode la partie d'un tag `cfxs` au-dela du bloc d'exposition ; le bloom y est
// tel que stocke (chaque bloc de provenance BloomDuNiveau ou BloomStocke, sans defaut).
func litCameraFXCfxs(raw []byte) (ReglagesCameraFX, error) {
	a, err := racineCfxs(raw)
	if err != nil {
		return ReglagesCameraFX{}, err
	}
	return ReglagesCameraFX{
		Ssaoradius:    f32(raw, a+cfxsOffSsaoradius),
		Ssaointensite: f32(raw, a+cfxsOffSsaointensite),
		AutoEmission:  f32(raw, a+cfxsOffAutoEmission),
		LUT1:          idReference(raw, a+cfxsOffLUT1),
		LUT2:          idReference(raw, a+cfxsOffLUT2),
		PostEffet:     idReference(raw, a+cfxsOffPostEffet),
		Bloom:         resoutBloom(litBlocsBloom(raw, a), nil, 0),
		// LOCAL-CHANGE (infinite-theater-3d, onyx): the deferred reflection block, as stored.
		Reflexions: func() *ReglagesReflexions { r := litReflexions(raw, a); return &r }(),
	}, nil
}

// cfxsDesGlobaux rend le GlobalID du `cfxs` que nomme un tag `matg` : sa premiere reference typee
// de ce groupe (le GlobalID suivi, refOffGroupe octets plus loin, du fourCC `cfxs` a l'envers) ;
// 0 sans reference.
func cfxsDesGlobaux(matg []byte) uint32 {
	for o := 0; o+refOffGroupe+4 <= len(matg); o += 4 {
		if groupeInverse(matg[o+refOffGroupe:o+refOffGroupe+4]) != GroupeReglagesCamera {
			continue
		}
		if id := uint32(u32(matg, o)); id != 0 && id != referenceVide {
			return id
		}
	}
	return 0
}

// cfxsParDefaut cherche, dans les modules donnes, le `matg` des globals et le `cfxs` qu'il nomme ;
// ok=false quand aucun module ne porte de `matg` nommant un `cfxs` lisible.
// LOCAL-CHANGE (infinite-theater-3d, onyx): the raw-bytes lookup moved to cfxsParDefautBrut, so
// the compensation reader (exposition_compensation.go) can read the default `cfxs`'s function too.
func cfxsParDefaut(modules []string) (uint32, blocsBloom, bool) {
	id, raw, ok := cfxsParDefautBrut(modules)
	if !ok {
		return 0, blocsBloom{}, false
	}
	a, err := racineCfxs(raw)
	if err != nil {
		return 0, blocsBloom{}, false
	}
	return id, litBlocsBloom(raw, a), true
}

// cfxsParDefautBrut rend l'identifiant et les octets du `cfxs` par defaut des globals
// (cfxsParDefaut) ; ok=false quand aucun module ne porte de `matg` nommant un `cfxs` extractible.
func cfxsParDefautBrut(modules []string) (uint32, []byte, bool) {
	for _, c := range modules {
		m, err := himodule.Open(c)
		if err != nil {
			continue
		}
		fs := m.Files(GroupeGlobaux)
		var matg []byte
		if len(fs) > 0 {
			matg, err = m.Extract(fs[0])
		}
		_ = m.Close()
		if len(fs) == 0 || err != nil {
			continue
		}
		id := cfxsDesGlobaux(matg)
		if id == 0 {
			continue
		}
		raw, err := extraitDeModules(modules, GroupeReglagesCamera, id)
		if err != nil {
			return 0, nil, false
		}
		return id, raw, true
	}
	return 0, nil, false
}

// LitCameraFX rend les reglages de camera de la structure jouee d'une carte, lus du `LigS` que
// designent ses sources de lumiere puis de son `cfxs`, le bloom resolu contre le `cfxs` par
// defaut des globals (cfxsParDefaut). ErrSansExposition quand la structure ne nomme aucun `LigS`
// ou que celui-ci ne nomme aucun `cfxs` ; erreur quand un tag nomme est absent des modules ou
// illisible.
func LitCameraFX(src SourcesLumiere) (ReglagesCameraFX, error) {
	cam, raw, err := cfxsOf(src)
	if err != nil {
		return ReglagesCameraFX{}, err
	}
	r, err := litCameraFXCfxs(raw)
	if err != nil {
		return ReglagesCameraFX{}, err
	}
	a, _ := racineCfxs(raw) // lu sans erreur par litCameraFXCfxs
	var defaut *blocsBloom
	idDefaut, d, ok := cfxsParDefaut(src.ModulesReglages)
	if ok {
		defaut = &d
	}
	r.Bloom = resoutBloom(litBlocsBloom(raw, a), defaut, idDefaut)
	// LOCAL-CHANGE (infinite-theater-3d, onyx): the deferred reflection block, resolved the same way.
	refl := resoutReflexions(litReflexions(raw, a), reflexionsDefaut(src.ModulesReglages))
	r.Reflexions = &refl
	r.ReglagesLumiere, r.ReglagesCamera = src.ReglagesLumiere, cam
	return r, nil
}
