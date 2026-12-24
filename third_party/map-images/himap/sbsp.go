// Package himap lit, dans les archives .module d'une carte Halo Infinite, les
// BORNES MONDE (`world bounds x/y/z`) portées par chaque tag scenario_structure_bsp.
//
// POURQUOI. Le moteur quantifie la position répliquée d'un objet dans la boîte du
// BSP courant : au chargement de carte (FUN_140be9a14 / FUN_140be9b88) il précalcule
// pour chaque région de compression r et chaque niveau de précision L
//
//	W[r][L][axe] = min(26, ceilLog2(ceil(extent_axe / (2*q(L)))))   q(L) = 2^(16-L)/120
//
// et la position d'objet utilise L = 16 câblé au site d'appel, d'où
// W = min(26, ceilLog2(ceil(60*extent))). Ni les bornes ni les largeurs ne transitent
// par le film : elles ne se lisent que dans le module de la carte. Sans elles, un
// quantum décodé n'est PAS une coordonnée monde.
//
// HOW (robust to game builds). Field offsets move between builds, so the reader does not take
// them on trust. The own sbsp table (sbsp_layout.go) gives the root struct's tag-block fields in
// order; they are matched BY RANK with the TagBlocks of the tag's own struct table, and the real
// offset of the world bounds is deduced from the tag-block field before it. The deduction is
// accepted only if EVERY gap between tag-block fields up to that one is the same in the table and
// in the tag.
package himap

// LOCAL-CHANGE: user-visible strings translated to English.
// LOCAL-CHANGE (infinite-theater-3d, fix/own-sbsp): the embedded sbsp.xml layout and its walker
// are replaced by the own table of sbsp_layout.go, ported from The Library's copy of this package.

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"sort"

	"github.com/JGtm/halo-infinite-files-reader/himodule"
)

// Bounds est l'AABB monde d'un BSP, en unités monde, axe par axe.
type Bounds struct {
	Min [3]float64 `json:"min"`
	Max [3]float64 `json:"max"`
}

// Extent est l'étendue de l'axe ax.
func (b Bounds) Extent(ax int) float64 { return b.Max[ax] - b.Min[ax] }

// Valid signale une AABB exploitable (non dégénérée, non aberrante).
func (b Bounds) Valid() bool {
	for ax := 0; ax < 3; ax++ {
		e := b.Extent(ax)
		if !(e > 0) || math.IsNaN(e) || math.IsInf(e, 0) || e > 1e6 {
			return false
		}
	}
	return true
}

// PositionLevel est le niveau de précision câblé au site d'appel de la position
// d'objet répliquée (MOV R9D,0x10 en 1406d008a).
const PositionLevel = 16

// maxAxisWidth est le plafond moteur de la largeur d'un axe quantifié.
const maxAxisWidth = 26

// quantDivisor : q(L) = 2^(16-L)/120, donc à L=16 le pas de grille vaut 2*q = 1/60.
const quantDivisor = 120

// maxBinCount est le GARDE DE DÉBORDEMENT du remplisseur (`DAT_143cd975c` = 0x4a800000 =
// 2^22) : au-delà de ce nombre de casiers, `FUN_140be9b88` cesse de compter et fige la valeur
// (`MOV ECX,0x400000` en `140be9c16`), AVANT le `ceilLog2`.
//
// SANS EFFET SUR LE CATALOGUE ACTUEL, ET C'EST MESURÉ : au niveau 16 il se déclenche à une
// étendue de 69 905,1 unités monde, quand la plus grande étendue des 79 cartes est 2 707,4
// (`recharge`) — c'est pourquoi l'accord loi / catalogue est de 79 sur 79 sans lui. Il est
// modélisé quand même (D2 (3.4)) : un canevas Forge plus grand ferait diverger la loi EN
// SILENCE, et une loi incomplète est une loi fausse.
const maxBinCount = 4194304.0

// quantStepEpsilon est le second garde (`DAT_143cd837c` = 0x38d1b717 = 1e-4) : sous ce pas,
// les trois largeurs valent d'emblée 26 SANS que les bornes soient regardées
// (`MOV RAX,0x1a0000001a` en `140be9c62`). À cette loi cela vaut pour tout niveau >= 23 — donc
// jamais pour [PositionLevel], qui est 16. Modélisé pour la même raison que ci-dessus.
const quantStepEpsilon = 1e-4

// AxisWidths applique la loi du moteur (`FUN_140be9b88`) au niveau PositionLevel :
//
//	pas(L)   = 2^(16-L)/120                                  -> 1/120 au niveau 16
//	W[axe]   = min(26, ceilLog2(min(ceil(étendue/(2*pas)), 2^22)))
//	W[axe]   = 26 partout si pas < 1e-4
//
// soit, au niveau 16 et tant que le garde de débordement ne mord pas,
// W = min(26, ceilLog2(ceil(60*extent))).
//
// LA MÊME LOI VIT DANS LE DÉCODEUR (`film/internal/profile/loi_largeurs.go`) et les deux sont
// tenues égales par `TestLoiHimapEtLoiDuProfilSAccordent` : elles ne peuvent pas être
// centralisées — la couche `profile` est une FEUILLE, elle n'importe rien du dépôt (c'est sa
// promesse, `TestCoucheProfileEstUneFeuille`) — donc elles sont confrontées.
func (b Bounds) AxisWidths() [3]int {
	step := math.Exp2(float64(16-PositionLevel)) / float64(quantDivisor)
	if step < quantStepEpsilon {
		return [3]int{maxAxisWidth, maxAxisWidth, maxAxisWidth}
	}
	var w [3]int
	for ax := 0; ax < 3; ax++ {
		bins := math.Ceil(b.Extent(ax) / (2 * step))
		switch {
		case !(bins > 0): // AABB dégénérée ou NaN : zéro casier, donc zéro bit (ceilLog2(0) = 0)
			bins = 0
		case bins > maxBinCount:
			bins = maxBinCount
		}
		w[ax] = capWidth(ceilLog2(uint64(bins)))
	}
	return w
}

func capWidth(w int) int {
	if w > maxAxisWidth {
		return maxAxisWidth
	}
	return w
}

func ceilLog2(v uint64) int {
	if v <= 1 {
		return 0
	}
	n := 0
	for x := v - 1; x > 0; x >>= 1 {
		n++
	}
	return n
}

// BSP est un tag scenario_structure_bsp d'un module, avec ses bornes monde.
type BSP struct {
	// FileIndex est l'index de l'entrée dans le .module.
	FileIndex int
	// UncompSize est la taille décompressée du tag. ATTENTION : elle mesure la géométrie
	// compilée, PAS le rôle du BSP — ne jamais s'en servir pour désigner le BSP contre
	// lequel le moteur quantifie (cf. sbsp_region.go, `BSPQuantification`).
	UncompSize int
	// GlobalID est l'identifiant global du tag : la clé par laquelle le tag de niveau
	// (`levl`) le référence, donc celle qui permet de lire l'ordre des régions.
	GlobalID uint32
	// FieldOffset est l'offset RÉEL de `world bounds x` dans le root block (déduit).
	FieldOffset int
	Bounds      Bounds
}

// ReadModuleBSPBounds ouvre un .module et renvoie les bornes monde de tous ses tags
// sbsp, triés par taille décroissante.
//
// L'ORDRE N'EST PAS UN CRITÈRE DE CHOIX : pour obtenir le BSP de déquantification d'une
// carte, appeler `BSPQuantification` (sbsp_region.go), qui lit l'ordre des régions dans le
// tag de niveau. Retenir `[0]` a servi de fausses bornes à 20 entrées de catalogue.
func ReadModuleBSPBounds(modulePath string) ([]BSP, error) {
	m, err := himodule.Open(modulePath)
	if err != nil {
		return nil, err
	}
	defer func() { _ = m.Close() }()
	return bspBoundsFrom(m, modulePath)
}

// bspBoundsFrom lit les bornes des tags sbsp d'un module DÉJÀ ouvert (les gros modules
// pèsent plusieurs centaines de Mo : on ne les ouvre pas deux fois).
func bspBoundsFrom(m *himodule.Module, modulePath string) ([]BSP, error) {
	files := m.Files("sbsp")
	sort.Slice(files, func(i, j int) bool { return files[i].UncompSize > files[j].UncompSize })
	out := make([]BSP, 0, len(files))
	var firstErr error
	for _, f := range files {
		tag, err := m.Extract(f)
		if err != nil {
			if firstErr == nil {
				firstErr = fmt.Errorf("sbsp#%d: %w", f.Index, err)
			}
			continue
		}
		b, off, err := boundsFromTag(tag)
		if err != nil {
			if firstErr == nil {
				firstErr = fmt.Errorf("sbsp#%d: %w", f.Index, err)
			}
			continue
		}
		out = append(out, BSP{FileIndex: f.Index, UncompSize: f.UncompSize, GlobalID: f.GlobalID,
			FieldOffset: off, Bounds: b})
	}
	if len(out) == 0 {
		if firstErr != nil {
			return nil, firstErr
		}
		return nil, fmt.Errorf("%w in %s", ErrAucunTagSbsp, modulePath)
	}
	return out, nil
}

// ErrAucunTagSbsp : le module ne porte aucun tag scenario_structure_bsp.
//
// SENTINELLE ET NON MESSAGE, parce que ce n'est pas toujours une panne. `live_fire`
// (sgh_interlock) n'a AUCUN tag sbsp — exception instruite au §1 ter du handoff : sa geometrie
// n'est pas la ou celle des 26 autres cartes se trouve. Un producteur d'assets doit pouvoir
// distinguer « cette carte n'est pas cuisinable, on le sait » d'un echec de chaine, sinon son
// code de sortie ne veut plus rien dire et plus personne ne le lit.
var ErrAucunTagSbsp = errors.New("himap: no sbsp tag")

// ---------------- tag : header + struct-table ----------------

func u16(b []byte, o int) uint16 { return binary.LittleEndian.Uint16(b[o:]) }
func u32(b []byte, o int) int    { return int(binary.LittleEndian.Uint32(b[o:])) }
func i32(b []byte, o int) int    { return int(int32(binary.LittleEndian.Uint32(b[o:]))) }
func u64(b []byte, o int) int    { return int(binary.LittleEndian.Uint64(b[o:])) }
func f32(b []byte, o int) float64 {
	return float64(math.Float32frombits(binary.LittleEndian.Uint32(b[o:])))
}

type tagInfo struct {
	tag        []byte
	headerSize int
	// dataSize : taille de la section des donnees de tag, qui precede la section des donnees
	// de ressource (cf. blockAbsSection).
	dataSize   int
	deps       int
	dataBlocks int
	structs    int
	blockTab   int
	structTab  int
	// dataRefs (LOCAL-CHANGE (infinite-theater-3d)): the count of the data-reference table that
	// follows the struct table (0x14 o per entry, cf. donneesDuChamp).
	dataRefs int
}

// tagHeaderScan : bornes du balayage du couple (headerSize, dataSize) dans l'en-tête.
const (
	tagHeaderScanFrom = 0x28
	tagHeaderScanTo   = 0x80
	depEntrySize      = 0x18
	blockEntrySize    = 0x10
	structEntrySize   = 0x20
)

// tagCandidates énumère les positions plausibles du couple (headerSize, dataSize).
// La somme vaut la taille du tag, éventuellement augmentée d'une 3e section
// (certains sbsp, ex. ctf_bazaar, en portent une). L'ambiguïté est levée en aval par
// la validation structurelle.
func tagCandidates(tag []byte) []tagInfo {
	var out []tagInfo
	for _, withThird := range []bool{false, true} {
		for H := tagHeaderScanFrom; H <= tagHeaderScanTo && H+12 <= len(tag); H += 4 {
			hs, ds := u32(tag, H), u32(tag, H+4)
			if hs <= 0 || ds <= 0 || hs >= len(tag) {
				continue
			}
			sum := hs + ds
			if withThird {
				rs := u32(tag, H+8)
				if rs <= 0 {
					continue
				}
				sum += rs
			}
			if sum != len(tag) {
				continue
			}
			ti := tagInfo{
				tag:        tag,
				headerSize: hs,
				dataSize:   ds,
				deps:       u32(tag, H-0x20),
				dataBlocks: u32(tag, H-0x1C),
				structs:    u32(tag, H-0x18),
				dataRefs:   u32(tag, H-0x14), // LOCAL-CHANGE (infinite-theater-3d)
			}
			ti.blockTab = H + 0x18 + ti.deps*depEntrySize
			ti.structTab = ti.blockTab + ti.dataBlocks*blockEntrySize
			if ti.structs <= 0 || ti.dataBlocks <= 0 || ti.deps < 0 ||
				ti.structTab+ti.structs*structEntrySize > len(tag) {
				continue
			}
			out = append(out, ti)
		}
	}
	return out
}

func (ti tagInfo) blockAbs(idx int) (int, int) {
	b := ti.blockTab + idx*blockEntrySize
	size := u32(ti.tag, b)
	abs := u64(ti.tag, b+8)
	if u16(ti.tag, b+6) != 0 {
		abs += ti.headerSize
	}
	return abs, size
}

// Sections d'un data-block (u16 a +6 de son entree) : en-tete, donnees de tag, donnees de
// ressource. blockAbs ne distingue que la premiere des autres ; les constantes d'un materiau
// vivent dans la troisieme.
const sectionRessource = 2

// blockAbsSection est blockAbs pour un bloc qui peut vivre dans la section des donnees de
// ressource, placee apres l'en-tete et les donnees de tag.
func (ti tagInfo) blockAbsSection(idx int) (int, int) {
	abs, size := ti.blockAbs(idx)
	if u16(ti.tag, ti.blockTab+idx*blockEntrySize+6) == sectionRessource {
		abs += ti.dataSize
	}
	return abs, size
}

func boundsFromTag(tag []byte) (Bounds, int, error) {
	cands := tagCandidates(tag)
	if len(cands) == 0 {
		return Bounds{}, 0, fmt.Errorf("unrecognized tag header")
	}
	var last error
	for _, ti := range cands {
		b, off, err := boundsFromTagInfo(ti)
		if err == nil {
			return b, off, nil
		}
		last = err
	}
	return Bounds{}, 0, last
}

func boundsFromTagInfo(ti tagInfo) (Bounds, int, error) {
	rootBlock, err := rootBlockIndex(ti)
	if err != nil {
		return Bounds{}, 0, err
	}
	offs := rootTagBlockOffsets(ti, rootBlock)
	fieldOff, err := worldBoundsFieldOffset(offs)
	if err != nil {
		return Bounds{}, 0, err
	}
	rootAbs, rootSize := ti.blockAbs(rootBlock)
	if rootAbs < 0 || fieldOff+sbspWorldBoundsSize > rootSize || rootAbs+fieldOff+sbspWorldBoundsSize > len(ti.tag) {
		return Bounds{}, 0, fmt.Errorf("offset outside the root block")
	}
	base := rootAbs + fieldOff
	var b Bounds
	for ax := 0; ax < 3; ax++ {
		b.Min[ax] = f32(ti.tag, base+ax*8)
		b.Max[ax] = f32(ti.tag, base+ax*8+4)
	}
	return b, fieldOff, nil
}

// rootBlockIndex rend l'indice du bloc porté par la MainStruct (type 0) de la table de
// structures, ou une erreur si elle est absente / hors des bornes de la table de blocs.
func rootBlockIndex(ti tagInfo) (int, error) {
	for i := 0; i < ti.structs; i++ {
		b := ti.structTab + i*structEntrySize
		if u16(ti.tag, b+0x10) != 0 { // MainStruct
			continue
		}
		root := i32(ti.tag, b+0x14)
		if root < 0 || ti.blockTab+(root+1)*blockEntrySize > len(ti.tag) {
			break
		}
		return root, nil
	}
	return 0, fmt.Errorf("root block not found")
}

// rootTagBlockOffsets rend les field_offsets DISTINCTS des TagBlocks (type 1) référencés
// depuis le root block, triés croissant — the sequence matched against the own sbsp table's (sbsp_layout.go).
func rootTagBlockOffsets(ti tagInfo, rootBlock int) []int {
	var offs []int
	seen := map[int]bool{}
	for i := 0; i < ti.structs; i++ {
		b := ti.structTab + i*structEntrySize
		if u16(ti.tag, b+0x10) != 1 || i32(ti.tag, b+0x18) != rootBlock {
			continue
		}
		fo := u32(ti.tag, b+0x1C)
		if fo < 0 || fo >= 0x10000 || seen[fo] {
			continue
		}
		seen[fo] = true
		offs = append(offs, fo)
	}
	sort.Ints(offs)
	return offs
}

// worldBoundsFieldOffset deduces the offset of the world bounds in the tag's root block from
// their place in the own sbsp table: the table's last tag-block field BEFORE them, and the same
// gap carried from that field's counterpart in the tag.
//
// Carrying the gap is sound only if the root block's prefix kept its shape: hence the check of
// the gaps, rank by rank, up to the field after the bounds. Without it, a changed prefix would give
// a plausible offset and wrong bounds, with nothing to say so.
func worldBoundsFieldOffset(offs []int) (int, error) {
	if len(offs) > len(sbspRootBlocks) {
		return 0, fmt.Errorf("rank mismatch: the sbsp table has %d tag-block fields, the tag %d",
			len(sbspRootBlocks), len(offs))
	}
	k := -1
	for i, b := range sbspRootBlocks {
		if b.off < sbspWorldBoundsOff {
			k = i
		}
	}
	if k < 0 || k+1 >= len(offs) {
		return 0, fmt.Errorf("the world bounds are not between two tag-block fields")
	}
	for i := 0; i <= k; i++ {
		if sbspRootBlocks[i+1].off-sbspRootBlocks[i].off != offs[i+1]-offs[i] {
			return 0, fmt.Errorf("tag-blocks gap not preserved at rank %d", i)
		}
	}
	return offs[k] + (sbspWorldBoundsOff - sbspRootBlocks[k].off), nil
}
