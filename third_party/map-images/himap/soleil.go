// Package himap — soleil.go : la direction du soleil d'une carte, lue dans le jeu.
//
// SOURCE. Le soleil que le jeu affiche est decrit par le tag `dwsg` (« dynamic world state
// globals ») que nomme le scenario de la carte (niveau.go), dans un module `any` : bloc
// « Dynamic Suns » (champ TagBlock a root+0x54),
// premier enregistrement de 0x34 octets :
//
//	+0x00 drapeaux u16 (bits ci-dessous)      +0x04 couleur (3 x f32, lineaire)
//	+0x14 intensite f32                       +0x20 angle horaire f32 (degres)
//	+0x24 latitude f32 (degres)               +0x28 azimut f32 (degres)
//	+0x2C saison f32
//
// Le bit « Override Primary Sun » remplace la lumiere « Sun » cuite dans le `stlm` : celle-ci
// n'est pas le soleil vu en jeu, elle n'est pas lue ici.
//
// CONVENTION: see DirectionSoleil (LOCAL-CHANGE, onyx): yaw and pitch are read directly, as
// the Forge panel shows them. Only Recharge is checked against the game.
//
// HOUR ANGLE AND SEASON (DirectionSoleilJeu, LOCAL-CHANGE, onyx): CONFIRMED in the executable
// (infinite-library docs/research/sun-intensity-fill.md section 6, 2026-11-27,
// 0x1405db374 then 0x140501c24, called by 0x1408e56c0 which fills pvSunDirection; the formula
// was verified by emulating that code): the hour angle h rotates the sun, from
// DirectionSoleil's direction D, toward the horizontal H = (-cos Yaw, -sin Yaw, 0),
// perpendicular to D: cos h * D + sin h * H; the season s, dimensionless, is added to the
// vertical component before normalizing. With h = s = 0 (Recharge) it is exactly
// DirectionSoleil. No game capture has yet checked a map where h or s is nonzero
// (infinite-library docs/research/sun-season-hour-census.md).
package himap

// LOCAL-CHANGE: user-visible strings translated to English.

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

// GroupeEtatDuMonde : le groupe de tag des « dynamic world state globals ».
const GroupeEtatDuMonde = "dwsg"

const (
	dwsgOffSoleils   = 0x54 // champ TagBlock « Dynamic Suns » du bloc racine
	soleilTaille     = 0x34
	soleilOffDrap    = 0x00
	soleilOffCouleur = 0x04
	soleilOffIntens  = 0x14
	soleilOffHeure   = 0x20
	soleilOffLat     = 0x24
	soleilOffAzimut  = 0x28
	soleilOffSaison  = 0x2C
	// compteTagBlock : le nombre d'elements d'un champ TagBlock vit a +0x10 du champ.
	compteTagBlock = 0x10
)

// Bits du champ de drapeaux d'un soleil dynamique.
const (
	SoleilRemplacePrincipal uint16 = 1 << 0
	SoleilCouleur           uint16 = 1 << 1
	SoleilIntensite         uint16 = 1 << 2
	SoleilHeure             uint16 = 1 << 5
	SoleilLatitude          uint16 = 1 << 6
	SoleilAzimut            uint16 = 1 << 7
	SoleilSaison            uint16 = 1 << 8

	// soleilPosition : les bits sans lesquels la position du soleil n'est pas decrite.
	soleilPosition = SoleilRemplacePrincipal | SoleilHeure | SoleilLatitude | SoleilAzimut | SoleilSaison
)

// ParametresSoleil : le premier soleil dynamique d'un `dwsg`, tel qu'il est stocke.
type ParametresSoleil struct {
	Drapeaux     uint16
	Couleur      [3]float64
	Intensite    float64
	AngleHoraire float64
	Latitude     float64
	Azimut       float64
	Saison       float64
}

// Soleil : le soleil d'une carte. Direction est unitaire, en axes monde Halo (x, y, z ; z en
// haut), et pointe de la scene VERS le soleil. Couleur et Intensite ne sont renseignees que si
// le `dwsg` les porte (AvecCouleur, AvecIntensite).
type Soleil struct {
	Direction     [3]float64
	Couleur       [3]float64
	AvecCouleur   bool
	Intensite     float64
	AvecIntensite bool
}

// litParametresSoleil decode un enregistrement « Dynamic Suns » de 0x34 octets.
func litParametresSoleil(b []byte) (ParametresSoleil, error) {
	if len(b) < soleilTaille {
		return ParametresSoleil{}, fmt.Errorf("himap: dynamic sun truncated (%d bytes)", len(b))
	}
	f := func(o int) float64 { return float64(math.Float32frombits(binary.LittleEndian.Uint32(b[o:]))) }
	return ParametresSoleil{
		Drapeaux:     binary.LittleEndian.Uint16(b[soleilOffDrap:]),
		Couleur:      [3]float64{f(soleilOffCouleur), f(soleilOffCouleur + 4), f(soleilOffCouleur + 8)},
		Intensite:    f(soleilOffIntens),
		AngleHoraire: f(soleilOffHeure),
		Latitude:     f(soleilOffLat),
		Azimut:       f(soleilOffAzimut),
		Saison:       f(soleilOffSaison),
	}, nil
}

// DirectionSoleil returns the unit direction TOWARD the sun, in Halo world axes.
//
// LOCAL-CHANGE (onyx, 2026-11-25): the stored fields are read directly, not through solar
// geometry. The Forge Light & Atmosphere panel shows +0x28 as "Sun Yaw" (a compass bearing) and
// +0x24 as "Sun Pitch" (Library docs/reference/forge-haze, Recharge: yaw 250, pitch 28). The yaw
// counts from a zero 90 degrees before world +X: world yaw (from +X toward +Y) = azimut + 90. The
// pitch counts from the zenith: elevation = 90 - latitude. Recharge (28, 250) gives yaw 340,
// elevation 62, matched against Jordan's game frame of the Control Room (the floor's sun patch
// under the skylight, 2026-11-25). The solar-geometry reading it replaces (yaw 160, elevation
// 85.44, a sun almost at the zenith) cannot light the Control Room stairs the game lights.
func DirectionSoleil(latitude, azimut float64) [3]float64 {
	rad := math.Pi / 180
	yaw, el := (azimut+90)*rad, (90-latitude)*rad
	return [3]float64{math.Cos(el) * math.Cos(yaw), math.Cos(el) * math.Sin(yaw), math.Sin(el)}
}

// DirectionSoleilJeu returns the unit direction TOWARD the sun exactly as the game computes
// it, from the hour angle (+0x20, degrees), the Pitch (+0x24), the Yaw (+0x28) and the season
// (+0x2C, dimensionless): see the file header and infinite-library
// docs/research/sun-intensity-fill.md section 6. With D = DirectionSoleil(Pitch, Yaw) and
// H = (-cos Yaw, -sin Yaw, 0) (unit, perpendicular to D):
//
//	v = cos(h) * D + sin(h) * H ;  v.z += s ;  direction = v / |v|
//
// cos h * D + sin h * H is already unit: the normalization runs only when s != 0, so that
// h = s = 0 gives exactly DirectionSoleil (Recharge). ok=false when v is null (the game
// returns NaNs there).
//
// LOCAL-CHANGE, onyx: ported from infinite-library c7c009d, which traced the executable's own
// computation; identical convention to the DirectionSoleil above.
func DirectionSoleilJeu(heure, latitude, azimut, saison float64) ([3]float64, bool) {
	d := DirectionSoleil(latitude, azimut)
	if heure == 0 && saison == 0 {
		return d, true
	}
	rad := math.Pi / 180
	ch, sh := math.Cos(heure*rad), math.Sin(heure*rad)
	cy, sy := math.Cos(azimut*rad), math.Sin(azimut*rad)
	v := [3]float64{ch*d[0] - sh*cy, ch*d[1] - sh*sy, ch*d[2] + saison}
	if saison != 0 {
		n := math.Sqrt(v[0]*v[0] + v[1]*v[1] + v[2]*v[2])
		if n == 0 || math.IsNaN(n) || math.IsInf(n, 0) {
			return [3]float64{}, false
		}
		v = [3]float64{v[0] / n, v[1] / n, v[2] / n}
	}
	return v, true
}

// Soleil rend le soleil decrit par ces parametres. ok=false quand le `dwsg` ne decrit pas la
// position du soleil (un bit de soleilPosition absent), quand le soleil est eteint (intensite
// declaree nulle ou negative) ou sous l'horizon : jamais de valeur par defaut. La direction
// applique l'angle horaire et la saison (DirectionSoleilJeu, LOCAL-CHANGE, onyx).
func (p ParametresSoleil) Soleil() (Soleil, bool) {
	if p.Drapeaux&soleilPosition != soleilPosition {
		return Soleil{}, false
	}
	dir, ok := DirectionSoleilJeu(p.AngleHoraire, p.Latitude, p.Azimut, p.Saison)
	if !ok {
		return Soleil{}, false
	}
	s := Soleil{Direction: dir}
	if s.Direction[2] <= 0 {
		return Soleil{}, false
	}
	if p.Drapeaux&SoleilIntensite != 0 {
		if p.Intensite <= 0 {
			return Soleil{}, false
		}
		s.Intensite, s.AvecIntensite = p.Intensite, true
	}
	if p.Drapeaux&SoleilCouleur != 0 {
		s.Couleur, s.AvecCouleur = p.Couleur, true
	}
	return s, true
}

// ErrSansSoleil : le `dwsg` de la carte ne porte aucun soleil dynamique.
var ErrSansSoleil = errors.New("himap: no dynamic sun")

// LitParametresSoleil lit le premier soleil dynamique du `dwsg` `id` (SourcesLumiere.EtatDuMonde)
// d'un module `any`. ErrSansSoleil si id vaut 0 ou si le bloc de soleils est vide ; erreur si le
// tag est absent du module.
func LitParametresSoleil(cheminModuleAny string, id uint32) (ParametresSoleil, error) {
	if id == 0 {
		return ParametresSoleil{}, ErrSansSoleil
	}
	m, err := himodule.Open(cheminModuleAny)
	if err != nil {
		return ParametresSoleil{}, err
	}
	defer func() { _ = m.Close() }()
	f, ok := entreeParID(m, GroupeEtatDuMonde, id)
	if !ok {
		return ParametresSoleil{}, fmt.Errorf("himap: %s %#x absent from %s", GroupeEtatDuMonde, id, cheminModuleAny)
	}
	raw, err := m.Extract(f)
	if err != nil {
		return ParametresSoleil{}, err
	}
	return litSoleilDwsg(raw)
}

// litSoleilDwsg navigue du bloc racine d'un tag `dwsg` a son premier soleil dynamique.
func litSoleilDwsg(raw []byte) (ParametresSoleil, error) {
	ti, err := meilleurTagInfo(raw)
	if err != nil {
		return ParametresSoleil{}, fmt.Errorf("himap: %s: %w", GroupeEtatDuMonde, err)
	}
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return ParametresSoleil{}, err
	}
	rabs, rtaille := ti.blockAbs(racine)
	if dwsgOffSoleils+compteTagBlock+4 > rtaille {
		return ParametresSoleil{}, fmt.Errorf("himap: %s: root block of %#x bytes", GroupeEtatDuMonde, rtaille)
	}
	cible := ti.subBlockTarget(racine, dwsgOffSoleils)
	if cible < 0 || u32(raw, rabs+dwsgOffSoleils+compteTagBlock) == 0 {
		return ParametresSoleil{}, ErrSansSoleil
	}
	abs, taille := ti.blockAbs(cible)
	n := u32(raw, rabs+dwsgOffSoleils+compteTagBlock)
	if taille != n*soleilTaille || abs+taille > len(raw) {
		return ParametresSoleil{}, fmt.Errorf("himap: %s: %d suns over %#x bytes, %#x bytes expected each",
			GroupeEtatDuMonde, n, taille, soleilTaille)
	}
	return litParametresSoleil(raw[abs : abs+soleilTaille])
}

// LitSoleil rend le soleil d'une carte native, lu du `dwsg` que designent ses sources de lumiere.
// ok=false si la carte n'a pas de soleil (aucun `dwsg`, ou cf. ParametresSoleil.Soleil) ; erreur
// si aucun module ne porte son `dwsg` ou si la lecture echoue.
func LitSoleil(src SourcesLumiere) (Soleil, bool, error) {
	if src.EtatDuMonde == 0 {
		return Soleil{}, false, nil
	}
	if src.ModuleEtat == "" {
		return Soleil{}, false, fmt.Errorf("himap: %s %#x not found", GroupeEtatDuMonde, src.EtatDuMonde)
	}
	p, err := LitParametresSoleil(src.ModuleEtat, src.EtatDuMonde)
	if errors.Is(err, ErrSansSoleil) {
		return Soleil{}, false, nil
	}
	if err != nil {
		return Soleil{}, false, err
	}
	s, ok := p.Soleil()
	return s, ok, nil
}
