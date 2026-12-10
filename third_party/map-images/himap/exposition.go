// Package himap — exposition.go : l'exposition de la camera d'une carte, lue dans le jeu.
//
// SOURCE. Chaque structure du scenario (niveau.go) nomme, dans sa variante d'eclairage, un tag de
// reglages d'eclairage `LigS` ; celui-ci nomme ses reglages de camera `cfxs` (« camera fx
// settings »), dont le premier bloc est l'exposition. Dispositions de Z-15/Halo-Infinite-Tag-Editor
// (`Tag_Structures/LigS.xml`, `cfxs.xml`, citees, non reprises), offsets du bloc racine (en-tete de
// 0x10 octets compris) :
//
//	LigS +0x18 reference des reglages de camera (`cfxs`)
//	cfxs +0x10 drapeaux u16 (bits ci-dessous)   +0x14 exposition f32
//	     +0x18 changement maximal f32           +0x1C vitesse de melange f32 (0-1)
//	     +0x20 minimum f32                      +0x24 maximum f32
//	     +0x28 luminosite d'ecran de l'exposition automatique f32
//	     +0x2C decalage d'exposition f32        +0x30 decalage du ciel f32 (« stops »)
//
// Mesure sur l'installation (census_exposure_gamefiles_test.go) : les 33 `cfxs` ont une racine de
// 1288 octets ; aucun ne leve « use default » ; tous levent « fixed » (bits 4 et 6), 44 des 57
// structures « auto-adjust target ». L'exposition et ses bornes vont de -5 a 5 : des stops
// (log2), comme le decalage du ciel que la disposition nomme en stops.
package himap

import (
	"errors"
	"fmt"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

// Les groupes des reglages d'eclairage et de camera.
const (
	GroupeReglagesLumiere = "LigS"
	GroupeReglagesCamera  = "cfxs"
)

const (
	ligsOffCamera = 0x18

	cfxsOffDrapeaux   = 0x10
	cfxsOffExposition = 0x14
	cfxsOffChangement = 0x18
	cfxsOffMelange    = 0x1C
	cfxsOffMinimum    = 0x20
	cfxsOffMaximum    = 0x24
	cfxsOffLumAuto    = 0x28
	cfxsOffDecalage   = 0x2C
	cfxsOffCiel       = 0x30
	// cfxsFinExposition : la fin du bloc d'exposition lu ici.
	cfxsFinExposition = 0x34
)

// Bits des drapeaux du bloc d'exposition (noms de la disposition Z-15).
const (
	// ExpositionParDefaut : « use default (ignore these values) ».
	ExpositionParDefaut uint16 = 1 << 0
	// ExpositionChangementRelatif : « maximum change is relative ».
	ExpositionChangementRelatif uint16 = 1 << 1
	// ExpositionCibleAuto : « auto-adjust target ».
	ExpositionCibleAuto uint16 = 1 << 2
	// ExpositionFixe : « fixed ».
	ExpositionFixe uint16 = 1 << 4
)

// ReglagesExposition : le bloc d'exposition d'un `cfxs`, tel qu'il est stocke.
type ReglagesExposition struct {
	Drapeaux        uint16
	Exposition      float64
	ChangementMax   float64
	VitesseMelange  float64
	Minimum         float64
	Maximum         float64
	LuminositeAuto  float64
	Decalage        float64
	DecalageCiel    float64
	ReglagesLumiere uint32 // le `LigS` lu
	ReglagesCamera  uint32 // le `cfxs` lu
	// LOCAL-CHANGE (infinite-theater-3d, onyx): the level's exposure compensation curve,
	// resolved against the globals' default `cfxs` (exposition_compensation.go) ; nil when
	// unreadable.
	Compensation *CompensationExposition
	// LOCAL-CHANGE (infinite-theater-3d, onyx fix/exp-meter): the auto exposure sensitivity
	// (`auto_exposure_sensitivity`, flags +0x38, value +0x3C), resolved against the globals'
	// default `cfxs` when its "use default" bit is set; nil when unreadable. The game's exposure
	// update blends it into the view state (+0x5b8, 0x140596ca8 at 0x14059702a..0x140597096) and
	// the meter's cbuffer fill copies it to cbCalcExposureParameters.brightnessSensitivity
	// (0x140595c54..0x140595c5e), the strength of the meter's mean-against-geometric-mean term.
	Sensibilite *float64
}

// LOCAL-CHANGE (onyx fix/exp-meter): the auto exposure sensitivity block of a `cfxs` root.
const (
	cfxsOffSensibiliteDrapeaux = 0x38
	cfxsOffSensibilite         = 0x3C
)

// sensibiliteCfxs reads a `cfxs` root's auto exposure sensitivity block: its flags and value.
func sensibiliteCfxs(raw []byte) (uint16, float64, bool) {
	ti, err := meilleurTagInfo(raw)
	if err != nil {
		return 0, 0, false
	}
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return 0, 0, false
	}
	a, taille := ti.blockAbs(racine)
	if cfxsOffSensibilite+4 > taille || a+taille > len(raw) {
		return 0, 0, false
	}
	return u16(raw, a+cfxsOffSensibiliteDrapeaux), f32(raw, a+cfxsOffSensibilite), true
}

// resoutSensibilite: the level's sensitivity, or the default `cfxs`'s when the level's block sets
// "use default" (the exe takes the fallback record's block at 0x1422d0a36..0x1422d0a53) and the
// default is readable.
func resoutSensibilite(raw []byte, modules []string) *float64 {
	drapeaux, v, ok := sensibiliteCfxs(raw)
	if !ok {
		return nil
	}
	if drapeaux&BlocParDefaut != 0 {
		if _, brut, ok := cfxsParDefautBrut(modules); ok {
			if _, d, ok := sensibiliteCfxs(brut); ok {
				v = d
			}
		}
	}
	return &v
}

// Declaree dit si le bloc porte ses propres valeurs : faux quand le drapeau « use default » est
// leve, le jeu ignorant alors les valeurs du bloc.
func (r ReglagesExposition) Declaree() bool { return r.Drapeaux&ExpositionParDefaut == 0 }

// CleExpositionGLB : la cle de `scenes[0].extras` qui porte l'exposition de la carte.
const CleExpositionGLB = "levelupExposure"

// extrasExposition rend `{"exposure", "offset", "min", "max" (tels que stockes, en stops : les
// bornes vont de -5 a 5 et le decalage du ciel voisin est nomme en stops), "autoTarget" (le bit
// « auto-adjust target »), "compensation" (la courbe resolue, extrasCompensation)}` ; nil sans
// exposition declaree.
func extrasExposition(r *ReglagesExposition) map[string]any {
	if r == nil || !r.Declaree() {
		return nil
	}
	m := map[string]any{
		"exposure": r.Exposition, "offset": r.Decalage, "min": r.Minimum, "max": r.Maximum,
		"autoTarget": r.Drapeaux&ExpositionCibleAuto != 0,
		// LOCAL-CHANGE: preserve the camera adaptation inputs and flags for the viewer.
		"flags": r.Drapeaux, "maxChange": r.ChangementMax, "blendSpeed": r.VitesseMelange,
		"targetLuminance": r.LuminositeAuto, "skyOffset": r.DecalageCiel,
	}
	// LOCAL-CHANGE (infinite-theater-3d, onyx): the level's exposure compensation curve,
	// exported for the viewer (exposition_compensation.go).
	if c := extrasCompensation(r.Compensation); c != nil {
		m["compensation"] = c
	}
	// LOCAL-CHANGE (onyx fix/exp-meter): the meter's brightnessSensitivity (resoutSensibilite).
	if r.Sensibilite != nil {
		m["sensitivity"] = *r.Sensibilite
	}
	return m
}

// extrasEclairage rend les extras de scene de la lumiere du jeu : le soleil (CleSoleilGLB) et
// l'exposition (CleExpositionGLB) ; une table vide sans l'un ni l'autre.
func extrasEclairage(m *MaillageMonde) map[string]any {
	scene := extrasSoleil(m.Soleil)
	if scene == nil {
		scene = map[string]any{}
	}
	if e := extrasExposition(m.Exposition); e != nil {
		scene[CleExpositionGLB] = e
	}
	// LOCAL-CHANGE (onyx): the level's camera settings past the exposure (infinite-library 0ba73ed).
	if c := extrasCameraFX(m.CameraFX); c != nil {
		scene[CleCameraFXGLB] = c
	}
	// LOCAL-CHANGE (onyx): the level's volumetric fog (brouillard.go).
	if f := extrasBrouillard(m.Brouillard); f != nil {
		// The terrain the fog measures height from, when its terrain gate is on (terrain_hauteurs.go).
		if t, ok := f["terrainFog"].(map[string]any); ok && m.Brouillard.TerrainOn && m.HauteursTerrain != nil {
			t["heights"] = extrasHauteursTerrain(m.HauteursTerrain)
		}
		scene[CleBrouillardGLB] = f
	}
	// LOCAL-CHANGE (onyx): the level's depth fog (brouillard_profondeur.go).
	if f := extrasBrouillardProfondeur(m.Brouillard); f != nil {
		scene[CleBrouillardProfondeurGLB] = f
	}
	// LOCAL-CHANGE (onyx, feat/god-rays): the level's crepuscular rays (rayons_crepusculaires.go).
	if r := extrasRayons(m.Brouillard); r != nil {
		scene[CleRayonsGLB] = r
	}
	// LOCAL-CHANGE (onyx): the level's dynamic sky light (ciel_dwsg.go).
	if c := extrasCiel(m.CielDwsg); c != nil {
		scene[CleCielGLB] = c
	}
	return scene
}

// ErrSansExposition : la carte ne nomme aucun reglage de camera.
var ErrSansExposition = errors.New("himap: aucun reglage d'exposition")

// litCameraLigS rend le `cfxs` que nomme un tag `LigS` (0 : aucun).
func litCameraLigS(raw []byte) (uint32, error) {
	ti, err := meilleurTagInfo(raw)
	if err != nil {
		return 0, fmt.Errorf("himap: %s : %w", GroupeReglagesLumiere, err)
	}
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return 0, err
	}
	abs, taille := ti.blockAbs(racine)
	if ligsOffCamera+refOffGlobalID+4 > taille || abs+taille > len(raw) {
		return 0, fmt.Errorf("himap: %s : bloc racine de %#x o", GroupeReglagesLumiere, taille)
	}
	return idReference(raw, abs+ligsOffCamera), nil
}

// litExpositionCfxs decode le bloc d'exposition d'un tag `cfxs`.
func litExpositionCfxs(raw []byte) (ReglagesExposition, error) {
	ti, err := meilleurTagInfo(raw)
	if err != nil {
		return ReglagesExposition{}, fmt.Errorf("himap: %s : %w", GroupeReglagesCamera, err)
	}
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return ReglagesExposition{}, err
	}
	a, taille := ti.blockAbs(racine)
	if cfxsFinExposition > taille || a+taille > len(raw) {
		return ReglagesExposition{}, fmt.Errorf("himap: %s : bloc racine de %#x o", GroupeReglagesCamera, taille)
	}
	return ReglagesExposition{
		Drapeaux:       u16(raw, a+cfxsOffDrapeaux),
		Exposition:     f32(raw, a+cfxsOffExposition),
		ChangementMax:  f32(raw, a+cfxsOffChangement),
		VitesseMelange: f32(raw, a+cfxsOffMelange),
		Minimum:        f32(raw, a+cfxsOffMinimum),
		Maximum:        f32(raw, a+cfxsOffMaximum),
		LuminositeAuto: f32(raw, a+cfxsOffLumAuto),
		Decalage:       f32(raw, a+cfxsOffDecalage),
		DecalageCiel:   f32(raw, a+cfxsOffCiel),
	}, nil
}

// LitExposition rend le bloc d'exposition de la structure jouee d'une carte, lu du `LigS` que
// designent ses sources de lumiere puis de son `cfxs`. ErrSansExposition quand la structure ne
// nomme aucun `LigS` ou que celui-ci ne nomme aucun `cfxs` ; erreur quand un tag nomme est absent
// des modules ou illisible.
// cfxsOf : le cfxs que nomme le LigS de la carte, son GlobalID et ses octets.
// LOCAL-CHANGE (infinite-theater-3d, onyx): ported from The Library's exposition.go (85a64c2),
// shared by camera_fx.go and lut.go.
func cfxsOf(src SourcesLumiere) (uint32, []byte, error) {
	if src.ReglagesLumiere == 0 {
		return 0, nil, ErrSansExposition
	}
	raw, err := extraitDeModules(src.ModulesReglages, GroupeReglagesLumiere, src.ReglagesLumiere)
	if err != nil {
		return 0, nil, err
	}
	cam, err := litCameraLigS(raw)
	if err != nil {
		return 0, nil, err
	}
	if cam == 0 {
		return 0, nil, ErrSansExposition
	}
	raw, err = extraitDeModules(src.ModulesReglages, GroupeReglagesCamera, cam)
	if err != nil {
		return cam, nil, err
	}
	return cam, raw, nil
}

// LOCAL-CHANGE (infinite-theater-3d, onyx): read through cfxsOf (shared with camera_fx.go and
// lut.go) and resolve the level's compensation curve against the globals' default `cfxs`
// (exposition_compensation.go), ported from The Library's LitExposition (85a64c2).
func LitExposition(src SourcesLumiere) (ReglagesExposition, error) {
	cam, raw, err := cfxsOf(src)
	if err != nil {
		return ReglagesExposition{}, err
	}
	r, err := litExpositionCfxs(raw)
	if err != nil {
		return ReglagesExposition{}, err
	}
	r.ReglagesLumiere, r.ReglagesCamera = src.ReglagesLumiere, cam
	// The compensation curve: an unreadable function leaves it out, never the exposure.
	if _, comp, err := fonctionsCfxs(raw); err == nil {
		var defaut *FonctionCfxs
		var idDefaut uint32
		if comp.ParDefaut() {
			if id, brut, ok := cfxsParDefautBrut(src.ModulesReglages); ok {
				if _, d, err := fonctionsCfxs(brut); err == nil {
					defaut, idDefaut = &d, id
				}
			}
		}
		c := resoutCompensation(comp, cam, defaut, idDefaut)
		r.Compensation = &c
	}
	r.Sensibilite = resoutSensibilite(raw, src.ModulesReglages)
	return r, nil
}

// extraitDeModules extrait le tag `id` du groupe `groupe` du premier des modules qui le porte.
func extraitDeModules(chemins []string, groupe string, id uint32) ([]byte, error) {
	for _, c := range chemins {
		m, err := himodule.Open(c)
		if err != nil {
			continue
		}
		f, ok := entreeParID(m, groupe, id)
		if !ok {
			_ = m.Close()
			continue
		}
		raw, err := m.Extract(f)
		_ = m.Close()
		return raw, err
	}
	return nil, fmt.Errorf("himap: %s %#x absent de %d modules", groupe, id, len(chemins))
}
