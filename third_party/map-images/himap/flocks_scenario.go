// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, ported from infinite-library
// mapextractor/internal/himap/flocks_scenario.go.

// Package himap — flocks_scenario.go: the flocks (ambient creature herds) a level places.
//
// SOURCE: the `levl` flock block, root +0x538 (infinite-library level_refs.go's census table).
// Records of 0x174 bytes:
//
//	+0x24 reference `flck` (tagRef of 0x1C bytes, GlobalID at +0x2C)
//	+0x74 sub-block TagBlock: first point (0x2C bytes) carries the flock's position; the rest
//	      of the sub-block carries flight data, not decoded here
//
// First point of the sub-block (0x2C bytes):
//
//	+0x08 position (3 f32, Halo axes)
//	+0x14 extra value (1 f32; read, not interpreted)
//
// The `flck` tag itself carries the creature reference (`crea`, "Creature Asset") and optionally
// a proxy scenery object (`scen`, "Proxy Object Asset"). These references are read from the
// `flck` tag (carteFlck), not from the level record; the reference is not at a fixed offset in
// the tag, so every tag-reference word is scanned and classified by the group its target carries.
//
// Evidence (infinite-library, pinned 2026-11-26 on the installed build): 13 levels place flocks,
// 79 flocks total (forest 18, fo06_deepsea 15, ctf_breaker 12, ridgeline 8, btb_highpower 7,
// btb_fragmentation 5, sgh_streets 5, btb_drydock 3, academy_tutorial 3, sgh_interlock 3,
// ctf_bazaar 2, fo08_wetland 2, va_launchsite 2).
//
// LitFlocksScenario gives the map build the positions to place these herds in the world
// (drawing them is a later step).
package himap

import (
	"fmt"
	"os"
	"path/filepath"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

const (
	levlOffFlocks     = 0x538
	flockTaille       = 0x174
	flockOffReference = 0x24
	flockOffPoints    = 0x74
	pointFlockTaille  = 0x2c
	pointOffPosition  = 0x08
	pointOffExtra     = 0x14
)

// FlockScenario is one flock a level places.
type FlockScenario struct {
	// Flck is the GlobalID of the `flck` tag (record +0x24); 0 for an empty reference.
	Flck uint32
	// Creature is the GlobalID of the `crea` tag the `flck` tag references ("Creature Asset");
	// 0 when the `flck` tag has no `crea` reference.
	Creature uint32
	// ProxyObject is the GlobalID of the `scen` tag the `flck` tag references ("Proxy Object
	// Asset"); 0 when it has none.
	ProxyObject uint32
	// Position is the flock's position (first point of the sub-block, +0x08); (0,0,0) when the
	// sub-block is absent.
	Position [3]float64
	// Extra is the first point's extra value (sub-block +0x14); read, not interpreted.
	Extra float64
}

// LitFlocksScenario returns the flocks placed by the scenario of the map module
// `cheminModuleCarte`, in record order. Records without a `flck` reference are left out.
func LitFlocksScenario(cheminModuleCarte string) ([]FlockScenario, error) {
	m, err := himodule.Open(cheminModuleCarte)
	if err != nil {
		return nil, err
	}
	defer func() { _ = m.Close() }()
	levls := m.Files(groupeScenario)
	if len(levls) != 1 {
		return nil, fmt.Errorf("himap: %d %s tags in %s (1 expected)", len(levls), groupeScenario, cheminModuleCarte)
	}
	ti, err := tagDeEntree(m, levls[0])
	if err != nil {
		return nil, fmt.Errorf("himap: %s: %w", groupeScenario, err)
	}
	abs, n, err := blocFlocksScenario(ti)
	if err != nil || n == 0 {
		return nil, err
	}
	carte, err := carteFlck(cheminModuleCarte)
	if err != nil {
		return nil, err
	}
	cible := cibleBlocFlocks(ti)
	out := make([]FlockScenario, 0, n)
	for i := 0; i < n; i++ {
		o := abs + i*flockTaille
		flckID := idReference(ti.tag, o+flockOffReference)
		if flckID == 0 {
			continue
		}
		f := FlockScenario{Flck: flckID}
		if c, ok := carte[flckID]; ok {
			f.Creature = c.Creature
			f.ProxyObject = c.ProxyObject
		}
		if blocPoints := ti.subBlockTarget(cible, flockOffPoints+i*flockTaille); blocPoints >= 0 {
			pabs, ptaille := ti.blockAbs(blocPoints)
			if pointFlockTaille <= ptaille {
				for k := 0; k < 3; k++ {
					f.Position[k] = f32(ti.tag, pabs+pointOffPosition+4*k)
				}
				f.Extra = f32(ti.tag, pabs+pointOffExtra)
			}
		}
		out = append(out, f)
	}
	return out, nil
}

// blocFlocksScenario returns where the flock block's records start and how many there are; 0
// records when the level places none.
func blocFlocksScenario(ti tagInfo) (abs, n int, err error) {
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return 0, 0, err
	}
	rabs, rtaille := ti.blockAbs(racine)
	if levlOffFlocks+compteTagBlock+4 > rtaille {
		return 0, 0, fmt.Errorf("himap: %s: root block of %#x bytes", groupeScenario, rtaille)
	}
	n = int(u32(ti.tag, rabs+levlOffFlocks+compteTagBlock))
	cible := ti.subBlockTarget(racine, levlOffFlocks)
	if n == 0 || cible < 0 {
		return 0, 0, nil
	}
	abs, taille := ti.blockAbs(cible)
	if taille != n*flockTaille || abs+taille > len(ti.tag) {
		return 0, 0, fmt.Errorf("himap: %s: %d flocks over %#x bytes, %#x bytes expected each", groupeScenario, n, taille, flockTaille)
	}
	return abs, n, nil
}

// cibleBlocFlocks returns the data block index of the flock records (the target of root
// field +0x538).
func cibleBlocFlocks(ti tagInfo) int {
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return -1
	}
	return ti.subBlockTarget(racine, levlOffFlocks)
}

// infoFlck holds the `crea` and `scen` references a `flck` tag carries.
type infoFlck struct {
	Creature    uint32
	ProxyObject uint32
}

// carteFlck builds, for every `flck` tag of the deploy, its `crea` and `scen` references. The
// `flck` tags live in the level's own `any` module, or in an `any/globals` module for tags shared
// by several levels. The reference is not at a fixed offset in the tag: every tag-reference word
// (28 bytes) is scanned and classified by the group its target carries, in two passes: (1)
// collect every `crea` and `scen` GlobalID of the deploy, (2) for every `flck` tag, scan its
// references and classify them.
func carteFlck(cheminModuleCarte string) (map[uint32]infoFlck, error) {
	racine, ok := racineDepot(cheminModuleCarte)
	if !ok {
		return nil, fmt.Errorf("himap: no deploy root for %s", cheminModuleCarte)
	}
	var chemins []string
	err := filepath.Walk(racine, func(p string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return nil
		}
		if filepath.Ext(p) == ".module" {
			chemins = append(chemins, p)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	// Pass 1: every crea and scen GlobalID of the deploy.
	creaIDs := map[uint32]bool{}
	scenIDs := map[uint32]bool{}
	for _, chemin := range chemins {
		m, err := himodule.Open(chemin)
		if err != nil {
			continue
		}
		for _, f := range m.Files("crea") {
			creaIDs[f.GlobalID] = true
		}
		for _, f := range m.Files("scen") {
			scenIDs[f.GlobalID] = true
		}
		_ = m.Close()
	}

	// Pass 2: for every flck tag, scan its references and classify.
	out := map[uint32]infoFlck{}
	for _, chemin := range chemins {
		m, err := himodule.Open(chemin)
		if err != nil {
			continue
		}
		for _, f := range m.Files("flck") {
			if _, deja := out[f.GlobalID]; deja {
				continue
			}
			ti, err := tagDeEntree(m, f)
			if err != nil {
				continue
			}
			info := infoFlck{}
			for k := 0; k+0x1c <= len(ti.tag); k += 0x1c {
				if u32(ti.tag, k+refOffGlobalID) == int(referenceVide) {
					continue
				}
				rid := idReference(ti.tag, k)
				if rid == 0 {
					continue
				}
				if creaIDs[rid] {
					if info.Creature == 0 {
						info.Creature = rid
					}
				} else if scenIDs[rid] {
					if info.ProxyObject == 0 {
						info.ProxyObject = rid
					}
				}
			}
			out[f.GlobalID] = info
		}
		_ = m.Close()
	}
	return out, nil
}
