// Package himap — lumieres.go : les lumieres posees d'une carte (lampes, projecteurs).
//
// LOCAL-CHANGE: the scenario's generic light definitions (+0x628) and each BSP's
// light-index block select active lights. The stlm runtime lights are the fallback when
// the scenario indexes none. Both use 0x2A8-byte records.
// INFERRED: +0x44 is near begin and +0xBC is the ramp width; the shader applies
// clamp((distance - begin) / width, 0, 1)^3. Library d992cb0 documents the evidence.
//
// AXE D'UN PROJECTEUR (DirectionProjecteur) : vers le bas (-Z) a orientation nulle, puis incline
// par le deuxieme angle autour de X, puis tourne du premier autour de Z ; le troisieme tourne le
// faisceau sur lui-meme (sans effet sur un cone rond). Mesure sur Recharge, rayons contre la
// geometrie : 64 des 74 projecteurs au deuxieme angle nul ont un plafond a moins de 15 cm au-dessus
// d'eux, quels que soient le premier et le troisieme angle. Le sens de l'inclinaison n'est PAS
// tranche : sur les 21 projecteurs inclines, les huit variantes (axe X ou Y, signe, roulis
// d'abord ou non) font jeu egal ; la variante retenue est la plus plausible.
//
// LOCAL-CHANGE: include the static type-4 sun for export alongside the dynamic sun.
// Energy is converted to the viewer lighting units by the renderer.
package himap

// LOCAL-CHANGE: English errors, scenario light gating and near-window fields (Library d992cb0).
// INFERRED: near attenuation is the width of the ramp beginning at near begin.

import (
	"fmt"
	"math"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

const (
	stlmOffLumieres         = 0x44
	levlOffLumieres         = 0x628
	levlLumiereChampIndices = 0x3c
	lumOffDebutProche       = 0x44
	lumOffLargeurProche     = 0xbc
	lumiereTaille           = 0x2A8
	lumOffPosition          = 0x04
	lumOffOrient            = 0x10
	lumOffActive            = 0x1C
	lumOffType              = 0x24
	lumOffCouleur           = 0x28
	lumOffEnergie           = 0x34
	lumOffPortee            = 0x40
	lumOffConeInt           = 0x124
	lumOffConeExt           = 0x128
	// lumOffBrouillard : "Fog Intensity", the share of the light the volumetric fog scatters
	// (brouillard.go). Offset counted back from the inner cone in the Z-15 stlm.xml layout (seven
	// floats above +0x124: "Fog Intensity", "Particle Intensity", "Minimum Roughness", the plane
	// width and height, the area radius and length); measured on ui/mainmenu_sn05 (2026-11-22):
	// 0 on 91 of the 204 lights, 1 on 44, 7 on character_key, and "Particle Intensity" (+0x10C)
	// reads 1 on all 34 lights near the stand. infinite-library 2f213ca.
	lumOffBrouillard = 0x108
	// LOCAL-CHANGE (infinite-theater-3d): the rest of the shared light parameters, offsets counted in
	// the Z-15 stlm.xml order from the anchors read above (Source Energy +0x34, Far Attenuation
	// +0x40, Near Attenuation +0xBC, Fog Intensity +0x108, the cones +0x124/+0x128, the Gobos
	// reference +0x1E4): "Dimmer" after "Baked Indirect Intensity Scalar", "Far Begin" after the
	// Outer Attenuation Function, "Minimum Roughness" and the area radius and length after
	// "Particle Intensity", and the "Attenuation flags", "Specular Contribution" and "Diffuse
	// Contribution" bytes ahead of "Minimum Gobo Resolution" and the Gobos reference.
	lumOffGradateur     = 0x3c
	lumOffDebutLointain = 0xe8
	lumOffRugositeMin   = 0x110
	lumOffRayonAire     = 0x11c
	lumOffLongueurAire  = 0x120
	lumOffDrapeauxAtten = 0x1de
	lumOffSpeculaire    = 0x1df
	lumOffDiffuse       = 0x1e0
	// LOCAL-CHANGE (infinite-theater-3d, onyx/nit-light): what the exe's per-frame light update
	// 0x1404a933c reads besides Energy and Dimmer (infinite-library SOLVED.md "The lamp's color",
	// 2026-12-01): the Intensity Function's data (+0x60), the Dimmer's function data (+0xA4) and the
	// two words it tests before reading the Dimmer as it is (+0x94, +0x98), and the Intensity
	// Function's input period (+0x20C: the input is divided by it when above 0.0001).
	lumOffFonctionIntensite = 0x60
	lumOffEntreesGradateur  = 0x94
	lumOffFonctionGradateur = 0xa4
	lumOffPeriodeIntensite  = 0x20c
	// LOCAL-CHANGE (onyx fix/placed-lights): Camera Distance Fade Start / End (levl record
	// +0xF8/+0xFC; a Forge light's `ligh` +0xE8/+0xEC): the light update 0x1404a9b48 fades the color
	// out linearly between them and skips the light past the end (CONFIRMED, Library SOLVED.md
	// "The light record, field by field"; the distance is to the camera, INFERRED).
	lumOffFonduCameraDebut = 0xf8
	lumOffFonduCameraFin   = 0xfc
	// LOCAL-CHANGE (onyx fix/native-lamp-shadows): the record's shadow switches (CONFIRMED, Library
	// indirect-scale.md "Lamp specular and lamp shadows", dig Q-lampspec): the light update
	// 0x1404a9b48 sets the runtime static shadow when +0x158 == 1 (0x1404aa08c) and the dynamic
	// shadow when +0x159 == 1 (0x1404aa0d5), each further gated by the light tag's quality mask
	// (+0xC0 / +0xC2, 0x1404b39a8, not applied here). +0x164 ORs into the static flag only on the
	// path at 0x1404aa8da that jumps into the Forge code 0x1422b911c, so it is not read for a
	// native light (INFERRED: the tested stack byte is the Forge case; Streets #153 has +0x164 = 1
	// and is dynamic-only in the Library's read).
	lumOffOmbreStatique  = 0x158
	lumOffOmbreDynamique = 0x159
)

// FonduCameraForge (LOCAL-CHANGE, onyx fix/placed-lights) is the Forge light tag's (`ligh
// 8650bc28`, every Forge light's) Camera Distance Fade Start / End, +0xE8 / +0xEC (CONFIRMED,
// `libtool tag 8650bc28`: 55 and 65 world units).
var FonduCameraForge = [2]float64{55, 65}

// TypeLumiere : l'enum du moteur.
type TypeLumiere int

// Types de lumiere du moteur.
const (
	LumiereOmni TypeLumiere = iota
	LumiereProjecteur
	LumiereDirectionnelle
	LumierePlane
	LumiereSoleil
)

// Lumiere : une lumiere posee et active.
type Lumiere struct {
	Position    [3]float64
	Orientation [3]float64
	Type        TypeLumiere
	Couleur     [3]float64
	Energie     float64
	Portee      float64
	// ConeInterieur, ConeExterieur : en degrees, pour un projecteur.
	ConeInterieur, ConeExterieur float64
	// LOCAL-CHANGE (infinite-theater-3d, onyx/nit-light): what the exe makes of these, in game units
	// (CONFIRMED, infinite-library SOLVED.md "Near window", 2026-12-01): the runtime light fill
	// 0x1404b3134 reads the shared parameters at record +0x20 and the GPU record builder 0x1405b24a4
	// writes beginAttenuationScale = 1 / max(+0xE8 - +0x44, 0.0001), offset = -(+0x44) x scale, and
	// the far window from start = +0xBC (clamped to the end) and end = +0x40 (Portee), each times the
	// instance's scale (1 for a placed light, INFERRED). So DebutProche (+0x44) is the near window's
	// start, DebutLointain (+0xE8) its END, and LargeurProche (+0xBC) the far window's START (the
	// Z-15 order's names put on these offsets do not match their use).
	DebutProche, LargeurProche float64
	// Brouillard : "Fog Intensity", the light's share in the volumetric fog (brouillard.go).
	Brouillard float64
	// LOCAL-CHANGE (infinite-theater-3d): Gradateur "Dimmer", DebutLointain "Far Begin",
	// RugositeMin "Minimum Roughness", RayonAire/LongueurAire the area light's radius and length,
	// DrapeauxAtten the "Attenuation flags" byte, Speculaire/Diffuse the "Specular Contribution"
	// and "Diffuse Contribution" switches (stlm.xml order, see the offsets).
	Gradateur, DebutLointain, RugositeMin, RayonAire, LongueurAire float64
	DrapeauxAtten                                                  uint8
	Speculaire, Diffuse                                            bool
	// Gobos (LOCAL-CHANGE, onyx, infinite-library 76c8ae9): the `GobS` projected by the light (gobo.go), 0 for none.
	Gobos uint32
	// Haut (LOCAL-CHANGE, onyx, fix/forge-light-cones): the light's own up axis, Halo axes, unit,
	// the roll of its gobo (the game's spot shadow camera 0x1405dd814 looks along the light's
	// forward with up = its runtime +0x38). nil when not read (native lights: the viewer keeps
	// world up).
	Haut *[3]float64
	// Rays (LOCAL-CHANGE (infinite-theater-3d)): a Forge light's god-ray cone, read from the
	// variant's own object bag (mapvar.LightRays, forge_lumieres.go); nil for a light without
	// one, including every light read from the game's own records.
	Rays *RaysLumiere
	// Forge (LOCAL-CHANGE (infinite-theater-3d, onyx)): a Forge light's switch and shadow flags
	// (ForgeLampe, forge_lumieres.go); nil for every light read from the game's own records.
	Forge *ForgeLampe
	// LOCAL-CHANGE (infinite-theater-3d, onyx/nit-light): the Intensity Function (record +0x60) when
	// it is not the constant 1, nil otherwise, and its input period (+0x20C, 0: none); GradateurDirect
	// when the exe reads Gradateur as it is (its function a plain constant, +0x94 and +0x98 zero).
	// Only the scenario's lights carry them (litLumieresScenario, `fonctionsLumiere`).
	Intensite        *FonctionJeu
	PeriodeIntensite float64
	GradateurDirect  bool
	// FonduCamera (LOCAL-CHANGE, onyx fix/placed-lights): the Camera Distance Fade start and end,
	// world units (lumOffFonduCameraDebut; FonduCameraForge for a Forge light); end 0: none.
	FonduCamera [2]float64
	// OmbreStatique, OmbreDynamique (LOCAL-CHANGE, onyx fix/native-lamp-shadows): the record's
	// static and dynamic shadow switches, byte +0x158 / +0x159 == 1 (lumOffOmbreStatique). A Forge
	// light carries its own in Forge (ForgeLampe).
	OmbreStatique, OmbreDynamique bool
}

// FacteurEnergie (LOCAL-CHANGE (infinite-theater-3d, onyx/nit-light)): what the exe's per-frame
// update 0x1404a933c multiplies Energy by apart from a time-driven Intensity Function (CONFIRMED,
// infinite-library SOLVED.md "The lamp's color"): color = Color x f x Energy x D, with f the
// Intensity Function mapped min + (max - min) v, and D from the Dimmer: 1 above 0.94, 0 below 0.06.
// A constant function with min = max gives f = min whatever v is. Terms the data does not settle
// stay at 1: a constant whose min and max differ, a Dimmer read through its function, and a Dimmer
// between 0.06 and 0.94 (0.01 x 3.03^(10 d - 5) by the call at 0x1404a9ac0, its argument order
// INFERRED). None of these occur on Streets.
func (l Lumiere) FacteurEnergie() float64 {
	k := 1.0
	if f := l.Intensite; f != nil && f.Type == fonctionConstante && f.Min == f.Max {
		k = float64(f.Min)
	}
	if l.GradateurDirect && l.Gradateur < 0.06 {
		return 0
	}
	return k
}

// fonctionsLumiere (LOCAL-CHANGE (infinite-theater-3d, onyx/nit-light)) reads a scenario light's
// Intensity Function and Dimmer function from the block's data (`donnees`, keyed by the offset in
// the block; `rel` is the record's own offset there, `o` its absolute offset in the tag).
func fonctionsLumiere(l *Lumiere, tag []byte, o, rel int, donnees map[int][]byte) {
	if f, ok := litFonctionJeu(donnees[rel+lumOffFonctionIntensite]); ok && !(f.Type == fonctionConstante && f.Min == 1 && f.Max == 1) {
		l.Intensite = &f
		l.PeriodeIntensite = f32(tag, o+lumOffPeriodeIntensite)
	}
	fd, ok := litFonctionJeu(donnees[rel+lumOffFonctionGradateur])
	l.GradateurDirect = ok && fd.Type == fonctionConstante && u32(tag, o+lumOffEntreesGradateur) == 0 && u32(tag, o+lumOffEntreesGradateur+4) == 0
}

// DirectionProjecteur : l'axe du faisceau, unitaire, en axes Halo (cf. l'en-tete).
func DirectionProjecteur(orientation [3]float64) [3]float64 {
	lacet, tangage := orientation[0], -orientation[1]
	// (0, 0, -1) incline autour de X : (0, sin t, -cos t) ; puis tourne autour de Z.
	y, z := math.Sin(tangage), -math.Cos(tangage)
	return [3]float64{-y * math.Sin(lacet), y * math.Cos(lacet), z}
}

// FaisceauNatif (LOCAL-CHANGE, infinite-theater-3d fix/spot-beam-rule) is a native light record's
// beam in Halo axes (+z up) from its stored triple o (record +0x10/+0x14/+0x18):
// (sin o[1], cos o[1] sin o[2], -cos o[1] cos o[2]). o[0] does not move the beam, it rolls the
// light's up axis. CONFIRMED by the Library's new-decoder-manager from the exe (0x1404a8568,
// 0x140501c24, 0x1406e8ec4, 0x1405931e0, 0x1404a9ee9) and Recharge #76 6ac6b9b6, #115 79d83694,
// #145 37e914cb and #63 9db5e79f. DirectionProjecteur, which read o[0] as a yaw, stays for the
// Forge lights (their triple is built by its inverse, orientationDeDirection) and the baked sun.
func FaisceauNatif(o [3]float64) [3]float64 {
	sb, cb := math.Sincos(o[1])
	sc, cc := math.Sincos(o[2])
	return [3]float64{sb, cb * sc, -cb * cc}
}

// AxeLumiere (LOCAL-CHANGE, fix/spot-beam-rule): the beam a light publishes, FaisceauNatif for a
// native light, DirectionProjecteur for a Forge light (see FaisceauNatif).
func AxeLumiere(l Lumiere) [3]float64 {
	if l.Forge != nil {
		return DirectionProjecteur(l.Orientation)
	}
	return FaisceauNatif(l.Orientation)
}

// LitLumieres reads active scenario-indexed lights, falling back to the baked lights
// when the structure has no indexed lights; also retain the baked sun when indexed lights exist.
func LitLumieres(s SourcesLumiere) ([]Lumiere, error) {
	if s.ModuleCarte != "" && s.BSP != 0 {
		ls, indexed, err := LitLumieresScenario(s.ModuleCarte, s.BSP)
		if err != nil {
			return nil, err
		}
		if indexed > 0 {
			baked, err := litLumieresStatiques(s)
			if err != nil {
				return nil, err
			}
			for _, l := range baked {
				if l.Type == LumiereSoleil {
					return append([]Lumiere{l}, ls...), nil
				}
			}
			return ls, nil
		}
	}
	return litLumieresStatiques(s)
}

// litLumieresStatiques reads the baked light block.
func litLumieresStatiques(s SourcesLumiere) ([]Lumiere, error) {
	if s.LumiereStatique == 0 {
		return nil, nil
	}
	m, err := himodule.Open(s.ModuleStructure)
	if err != nil {
		return nil, err
	}
	defer func() { _ = m.Close() }()
	ti, err := tagLumiereStatique(m, s.LumiereStatique)
	if err != nil {
		return nil, err
	}
	return litBlocLumieres(ti)
}

// LitLumieresScenario reads active indexed lights and returns the indexed count.
func LitLumieresScenario(cheminModuleCarte string, bsp uint32) ([]Lumiere, int, error) {
	m, err := himodule.Open(cheminModuleCarte)
	if err != nil {
		return nil, 0, err
	}
	defer func() { _ = m.Close() }()
	levls := m.Files(groupeScenario)
	if len(levls) != 1 {
		return nil, 0, fmt.Errorf("himap: %d %s tags in %s (1 expected)", len(levls), groupeScenario, cheminModuleCarte)
	}
	ti, err := tagDeEntree(m, levls[0])
	if err != nil {
		return nil, 0, fmt.Errorf("himap: %s : %w", groupeScenario, err)
	}
	return litLumieresScenario(ti, bsp)
}

func litLumieresScenario(ti tagInfo, bsp uint32) ([]Lumiere, int, error) {
	indices, err := indicesLumieresStructure(ti, bsp)
	if err != nil || len(indices) == 0 {
		return nil, 0, err
	}
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return nil, 0, err
	}
	rabs, rtaille := ti.blockAbs(racine)
	if levlOffLumieres+compteTagBlock+4 > rtaille {
		return nil, 0, fmt.Errorf("himap: %s : root block of %#x bytes", groupeScenario, rtaille)
	}
	n := u32(ti.tag, rabs+levlOffLumieres+compteTagBlock)
	cible := ti.subBlockTarget(racine, levlOffLumieres)
	if n == 0 || cible < 0 {
		return nil, 0, fmt.Errorf("himap: %s : %d lights indexed, no lights", groupeScenario, len(indices))
	}
	abs, taille := ti.blockAbs(cible)
	if taille != n*lumiereTaille || abs+taille > len(ti.tag) {
		return nil, 0, fmt.Errorf("himap: %s : %d lights over %#x bytes, %#x bytes expected each", groupeScenario, n, taille, lumiereTaille)
	}
	var out []Lumiere
	donnees := ti.donneesDuChamp(cible) // LOCAL-CHANGE (infinite-theater-3d, onyx/nit-light): the lights' functions.
	for _, i := range indices {
		if i >= n {
			return nil, 0, fmt.Errorf("himap: %s : light index %d of %d", groupeScenario, i, n)
		}
		if l, ok := lumiereDe(ti.tag, abs+i*lumiereTaille); ok {
			fonctionsLumiere(&l, ti.tag, abs+i*lumiereTaille, i*lumiereTaille, donnees)
			out = append(out, l)
		}
	}
	return out, len(indices), nil
}

func indicesLumieresStructure(ti tagInfo, bsp uint32) ([]int, error) {
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return nil, err
	}
	rabs, _ := ti.blockAbs(racine)
	n := u32(ti.tag, rabs+levlChampStructures+compteTagBlock)
	cible := ti.subBlockTarget(racine, levlChampStructures)
	if n == 0 || cible < 0 {
		return nil, nil
	}
	abs, _ := ti.blockAbs(cible)
	for k := 0; k < n; k++ {
		o := abs + k*levlStrideStructure
		if idReference(ti.tag, o+levlStructureOffBSP) != bsp || u32(ti.tag, o+levlStructureChampLum+compteTagBlock) == 0 {
			continue
		}
		l := ti.subBlockTarget(cible, k*levlStrideStructure+levlStructureChampLum)
		if l < 0 {
			return nil, fmt.Errorf("himap: %s : structure %d has no light block", groupeScenario, k)
		}
		labs, ltaille := ti.blockAbs(l)
		if ltaille < levlStrideLumiere {
			return nil, fmt.Errorf("himap: %s : light block for structure %d has %#x bytes", groupeScenario, k, ltaille)
		}
		ni := u32(ti.tag, labs+levlLumiereChampIndices+compteTagBlock)
		bi := ti.subBlockTarget(l, levlLumiereChampIndices)
		if ni == 0 || bi < 0 {
			return nil, nil
		}
		iabs, itaille := ti.blockAbs(bi)
		if itaille != 2*ni || iabs+itaille > len(ti.tag) {
			return nil, fmt.Errorf("himap: %s : %d light indices over %#x bytes", groupeScenario, ni, itaille)
		}
		out := make([]int, ni)
		for i := range out {
			out[i] = int(u16(ti.tag, iabs+2*i))
		}
		return out, nil
	}
	return nil, nil
}

func litBlocLumieres(ti tagInfo) ([]Lumiere, error) {
	tag := ti.tag
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return nil, err
	}
	rabs, rtaille := ti.blockAbs(racine)
	if stlmOffLumieres+compteTagBlock+4 > rtaille {
		return nil, fmt.Errorf("himap: %s: root block of %#x bytes", GroupeLumiereStatique, rtaille)
	}
	n := u32(tag, rabs+stlmOffLumieres+compteTagBlock)
	cible := ti.subBlockTarget(racine, stlmOffLumieres)
	if n == 0 || cible < 0 {
		return nil, nil
	}
	abs, taille := ti.blockAbs(cible)
	if taille != n*lumiereTaille || abs+taille > len(tag) {
		return nil, fmt.Errorf("himap: %s: %d lights over %#x bytes, %#x bytes expected each",
			GroupeLumiereStatique, n, taille, lumiereTaille)
	}
	var out []Lumiere
	for i := 0; i < n; i++ {
		if l, ok := lumiereDe(tag, abs+i*lumiereTaille); ok {
			out = append(out, l)
		}
	}
	return out, nil
}

// lumiereDe reads one active light.
func lumiereDe(tag []byte, o int) (Lumiere, bool) {
	t := i32(tag, o+lumOffType)
	if tag[o+lumOffActive] == 0 {
		return Lumiere{}, false
	}
	l := Lumiere{
		Type: TypeLumiere(t), Energie: f32(tag, o+lumOffEnergie), Portee: f32(tag, o+lumOffPortee),
		ConeInterieur: f32(tag, o+lumOffConeInt), ConeExterieur: f32(tag, o+lumOffConeExt),
		DebutProche: f32(tag, o+lumOffDebutProche), LargeurProche: f32(tag, o+lumOffLargeurProche),
		Brouillard: f32(tag, o+lumOffBrouillard),
		Gradateur:  f32(tag, o+lumOffGradateur), DebutLointain: f32(tag, o+lumOffDebutLointain),
		RugositeMin: f32(tag, o+lumOffRugositeMin), RayonAire: f32(tag, o+lumOffRayonAire),
		LongueurAire: f32(tag, o+lumOffLongueurAire), DrapeauxAtten: tag[o+lumOffDrapeauxAtten],
		Speculaire: tag[o+lumOffSpeculaire] != 0, Diffuse: tag[o+lumOffDiffuse] != 0,
		FonduCamera: [2]float64{f32(tag, o+lumOffFonduCameraDebut), f32(tag, o+lumOffFonduCameraFin)},
		// LOCAL-CHANGE (onyx fix/native-lamp-shadows): the shadow switches, == 1 as the exe compares.
		OmbreStatique: tag[o+lumOffOmbreStatique] == 1, OmbreDynamique: tag[o+lumOffOmbreDynamique] == 1,
	}
	// LOCAL-CHANGE (onyx fix/placed-lights): a spot whose outer cone is 360 degrees (within 0.0001
	// rad) runs as an omni (CONFIRMED, the fill 0x1404b321c..0x1404b326b).
	if l.Type == LumiereProjecteur && math.Abs(l.ConeExterieur*math.Pi/180-2*math.Pi) <= 0.0001 {
		l.Type = LumiereOmni
	}
	// LOCAL-CHANGE (onyx, infinite-library 76c8ae9): Gobos tag reference (+0x1E4, gobo.go); 0 if none.
	if g := o + lumOffGobos + refOffGlobalID; g+refOffGroupe+4 <= len(tag) &&
		groupeInverse(tag[g+refOffGroupe:g+refOffGroupe+4]) == GroupeGobos {
		if id := uint32(u32(tag, g)); id != nullGlobalID {
			l.Gobos = id
		}
	}
	for k := 0; k < 3; k++ {
		l.Position[k] = f32(tag, o+lumOffPosition+4*k)
		l.Orientation[k] = f32(tag, o+lumOffOrient+4*k)
		l.Couleur[k] = f32(tag, o+lumOffCouleur+4*k)
	}
	return l, true
}
