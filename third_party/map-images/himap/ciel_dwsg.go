// Package himap — ciel_dwsg.go : la lumiere du ciel d'une carte, lue dans son `dwsg`.
//
// LOCAL-CHANGE (infinite-theater-3d, onyx): new file.
//
// SOURCE (Library docs/research/dwsg-sky-atmosphere.md, section 1 « Dynamic Sky fields » ;
// docs/research/sky-consumer.md, section 0 « The surface sky term » ; offsets relatifs au bloc
// RACINE du `dwsg`, de 6280 octets, que brouillard.go localise deja) :
//
//	+0x68 drapeaux u32 (ignore)
//	+0x6C / +0x70 / +0x74 Static Tint RGB (3 f32)      +0x78 Static Tint Intensity (f32)
//	+0x7C / +0x80 / +0x84 Sky Tint RGB (3 f32)
//	+0x88 .. +0xC0 : cinq couleurs directionnelles du ciel, par triplets RGB f32 de 12 octets :
//	  +0x88 +Z   +0x94 +X   +0xA0 -X   +0xAC +Y   +0xB8 -Y
//	+0xC4 Sky Intensity (f32)  (l'« Sky Light Intensity » de Forge)
//
// Les valeurs sont des couleurs lineaires et des intensites : toute valeur NaN, infinie ou
// negative est refusee (ok=false), jamais remplacee par une valeur par defaut.
package himap

import (
	"fmt"
	"math"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

// CielDwsg : la lumiere du ciel d'une carte, telle qu'elle est stockee dans le bloc racine de
// son `dwsg`. Les couleurs sont lineaires, les intensites sans unite.
type CielDwsg struct {
	// StaticTint, StaticIntensity : la teinte et l'intensite de la lumiere cuite.
	// pvStaticLightingTint = staticTint x staticIntensity multiplie la lumiere des sondes.
	StaticTint      [3]float64
	StaticIntensity float64
	// SkyTint, SkyIntensity : la teinte et l'intensite du terme ciel.
	// pvSkyTint = skyTint x skyIntensity multiplie le terme ciel (Library sky-consumer.md).
	SkyTint      [3]float64
	SkyIntensity float64
	// SkyColors : les cinq couleurs directionnelles du ciel, dans l'ordre du tag : +Z, +X, -X,
	// +Y, -Y (axes monde Halo).
	SkyColors [5][3]float64
	// Atmosphere: the Dynamic Atmosphere and Atmospheric Scattering Fog blocks (atmosphere_dwsg.go);
	// AtmosphereLue false when the root block is too short to hold them.
	Atmosphere    AtmosphereDwsg
	AtmosphereLue bool
	// CVW: the CVW Light Controls block by export key (cvw_dwsg.go), the probe and sky multipliers
	// of character and first-person pixels; nil when the root block is too short to hold it.
	CVW map[string]any
	// Rampes : the Dynamic Sky block's three camera-distance ramps the deferred pass applies to
	// the indirect light (cbDeferredIndirectIrradianceConstants, filled by the CPU from these
	// fields as they are; Library probe-fill.md Round 5 section 4), each {near value, far value,
	// near distance, far distance}: "sky" (Sky Lighting Depth Scalar, +0xC8), "probe" (Probe
	// Lighting Depth Scalar, +0xD8), "master" (Indirect Lighting Master Scalar, +0xEC). Nil when
	// the root block is too short or a field is not finite. LOCAL-CHANGE (infinite-theater-3d,
	// onyx).
	Rampes map[string][4]float64
	// CameraFx: the Dynamic Camera FX block's exposure fields by export key (camerafx_dwsg.go);
	// nil when the root block is too short. LOCAL-CHANGE (infinite-theater-3d, onyx).
	CameraFx map[string]any
}

// rampesDwsg : the three ramps' offsets in the root block, each in the tag's order near value,
// near distance, far value, far distance (the fill reads s+0x84 near, s+0x8C far, s+0x88 near
// distance, s+0x90 far distance for the master scalar; the other two alike).
var rampesDwsg = []struct {
	cle string
	off int
}{{"sky", 0xC8}, {"probe", 0xD8}, {"master", 0xEC}}

// rampesFinBloc : the end of the master ramp's four fields.
const rampesFinBloc = 0xFC

// litRampesDwsg reads the three ramps as {near value, far value, near distance, far distance};
// nil when the block is short or a value is not finite.
func litRampesDwsg(raw []byte, a int) map[string][4]float64 {
	if a+rampesFinBloc > len(raw) {
		return nil
	}
	out := map[string][4]float64{}
	for _, r := range rampesDwsg {
		v := [4]float64{f32(raw, a+r.off), f32(raw, a+r.off+8), f32(raw, a+r.off+4), f32(raw, a+r.off+12)}
		for _, x := range v {
			if math.IsNaN(x) || math.IsInf(x, 0) {
				return nil
			}
		}
		out[r.cle] = v
	}
	return out
}

const (
	dwsgOffDrapeauxCiel   = 0x68 // drapeaux du bloc « Dynamic Sky » (ignore)
	dwsgOffTeinteStatique = 0x6C
	dwsgOffIntStatique    = 0x78
	dwsgOffTeinteCiel     = 0x7C
	dwsgOffCouleursCiel   = 0x88 // cinq triplets RGB f32, de 12 octets en 12 octets
	dwsgEcartCouleurCiel  = 12
	dwsgOffIntCiel        = 0xC4
	// cielFinBloc : la fin du bloc « Dynamic Sky » lu ici (le drapeau de +0x68 n'est lu que pour
	// la borne, jamais pour sa valeur).
	cielFinBloc = 0xC8
)

// CleCielGLB : la cle de `scenes[0].extras` qui porte la lumiere du ciel de la carte.
const CleCielGLB = "levelupSky"

// axesCiel : l'ordre des cinq couleurs directionnelles, comme il est ecrit dans l'export.
const axesCiel = "+Z,+X,-X,+Y,-Y"

// cielValide dit si v est un reel fini et non negatif (couleurs lineaires et intensites).
func cielValide(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0) && v >= 0
}

// litCielDwsg rend la lumiere du ciel d'un tag `dwsg` brut. ok=false quand une valeur est NaN,
// infinie ou negative (jamais de valeur par defaut) ; erreur si le tag n'est pas un `dwsg`
// dont le bloc racine tombe a la taille attendue.
func litCielDwsg(raw []byte) (CielDwsg, bool, error) {
	a, err := racineDe(raw, GroupeEtatDuMonde, dwsgTailleRacine)
	if err != nil {
		return CielDwsg{}, false, fmt.Errorf("himap: %s: %w", GroupeEtatDuMonde, err)
	}
	if a+cielFinBloc > len(raw) {
		return CielDwsg{}, false, fmt.Errorf("himap: %s: bloc racine court (%#x o)", GroupeEtatDuMonde, len(raw)-a)
	}
	c := CielDwsg{}
	valide := true
	triplet := func(o int) [3]float64 {
		out := [3]float64{f32(raw, o), f32(raw, o+4), f32(raw, o+8)}
		for _, v := range out {
			if !cielValide(v) {
				valide = false
			}
		}
		return out
	}
	echelle := func(o int) float64 {
		v := f32(raw, o)
		if !cielValide(v) {
			valide = false
		}
		return v
	}
	c.StaticTint = triplet(a + dwsgOffTeinteStatique)
	c.StaticIntensity = echelle(a + dwsgOffIntStatique)
	c.SkyTint = triplet(a + dwsgOffTeinteCiel)
	c.SkyIntensity = echelle(a + dwsgOffIntCiel)
	for k := 0; k < 5; k++ {
		c.SkyColors[k] = triplet(a + dwsgOffCouleursCiel + k*dwsgEcartCouleurCiel)
	}
	c.Atmosphere, c.AtmosphereLue = litAtmosphereDwsg(raw, a)
	if cvw, ok := litCvwDwsg(raw, a); ok {
		c.CVW = cvw
	}
	c.Rampes = litRampesDwsg(raw, a)
	if cfx, ok := litCameraFxDwsg(raw, a); ok {
		c.CameraFx = cfx
	}
	return c, valide, nil
}

// LitCielDwsg rend la lumiere du ciel de la carte native, lue du `dwsg` que designent ses
// sources de lumiere. ok=false si la carte n'a pas de `dwsg`, ou si une valeur est refusee
// (cf. litCielDwsg) ; erreur si aucun module ne porte son `dwsg` ou si la lecture echoue.
func LitCielDwsg(src SourcesLumiere) (CielDwsg, bool, error) {
	if src.EtatDuMonde == 0 {
		return CielDwsg{}, false, nil
	}
	if src.ModuleEtat == "" {
		return CielDwsg{}, false, fmt.Errorf("himap: %s %#x not found", GroupeEtatDuMonde, src.EtatDuMonde)
	}
	m, err := himodule.Open(src.ModuleEtat)
	if err != nil {
		return CielDwsg{}, false, err
	}
	defer func() { _ = m.Close() }()
	f, ok := entreeParID(m, GroupeEtatDuMonde, src.EtatDuMonde)
	if !ok {
		return CielDwsg{}, false, fmt.Errorf("himap: %s %#x absent from %s", GroupeEtatDuMonde, src.EtatDuMonde, src.ModuleEtat)
	}
	raw, err := m.Extract(f)
	if err != nil {
		return CielDwsg{}, false, err
	}
	return litCielDwsg(raw)
}

// extrasCiel rend la lumiere du ciel lue, sous la cle `levelupSky` ; nil sans ciel lu.
//
// Les champs sont tels que stockes : staticTint x staticIntensity multiplie la lumiere des
// sondes (pvStaticLightingTint), skyTint x skyIntensity multiplie le terme ciel (pvSkyTint) —
// cf. Library docs/research/sky-consumer.md.
func extrasCiel(c *CielDwsg) map[string]any {
	if c == nil {
		return nil
	}
	skyColors := make([][3]float64, len(c.SkyColors))
	copy(skyColors, c.SkyColors[:])
	out := map[string]any{
		"staticTint":      c.StaticTint[:],
		"staticIntensity": c.StaticIntensity,
		"skyTint":         c.SkyTint[:],
		"skyIntensity":    c.SkyIntensity,
		"skyColors":       skyColors,
		"axes":            axesCiel,
	}
	if c.AtmosphereLue {
		out["atmosphere"] = c.Atmosphere.Atmosphere
		out["scatteringFog"] = c.Atmosphere.BrouillardDiffusion
	}
	if c.CVW != nil {
		out["cvw"] = c.CVW
	}
	if c.Rampes != nil {
		rampes := map[string][]float64{}
		for k, v := range c.Rampes {
			rampes[k] = []float64{v[0], v[1], v[2], v[3]}
		}
		out["depthRamps"] = rampes
	}
	if c.CameraFx != nil {
		out["cameraFx"] = c.CameraFx
	}
	return out
}
