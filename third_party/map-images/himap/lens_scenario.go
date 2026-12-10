// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, ported from infinite-library
// mapextractor/internal/himap/lens_scenario.go.

// Package himap — lens_scenario.go: the lens flares a level scenario (`levl`) places.
//
// SOURCE: the level tag's lens-flare block, root +0x1B4 (infinite-library level_refs.go's census
// table; docs/research/coverage-maps-nonobject-scope.md): 0x88 bytes per record, one `lens` tag
// reference at record +0x58. Layout, pinned by infinite-library 2026-11-26 against the installed
// Recharge, Aquarius and Bazaar (its lens_scenario_gamefiles_test.go):
//
//	+0x0C position (3 f32, Halo axes)
//	+0x18 orientation (3 f32, radians, same convention as the lights' Orientation, lumieres.go)
//	+0x58 reference `lens`
//
// Evidence (infinite-library, pinned 2026-11-26 on the installed build): Recharge (sgh_blueprint)
// places 91 lens flares, va_behemoth 106, ctf_illusion 13. Every decoded position is finite and
// inside the bounding box of that level's placed effects and lights padded by 20 units. The
// median distance to the nearest placed light: Recharge 0.022, va_behemoth 0.30, ctf_illusion
// 3.09 units; to the nearest placed effect: 1.79, 2.97, 3.37.
//
// LitLensFlaresScenario gives the map build the positions to place these flares in the world
// (drawing them is a later step: this file decodes the placements only, not the `lens` tag's own
// fields).
package himap

import (
	"fmt"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

const (
	levlOffLenses    = 0x1b4
	lensTaille       = 0x88
	lensOffPosition  = 0x0c
	lensOffOrient    = 0x18
	lensOffReference = 0x58
)

// LensFlareScenario is one lens flare a level scenario places.
type LensFlareScenario struct {
	// Lens is the GlobalID of the `lens` tag (record +0x58); 0 for an empty reference.
	Lens uint32
	// Position in game units (record +0x0C).
	Position [3]float64
	// Orientation, three angles in radians (record +0x18), in the lights' convention
	// (Lumiere.Orientation, lumieres.go).
	Orientation [3]float64
}

// LitLensFlaresScenario returns the lens flares placed by the scenario of the map module
// `cheminModuleCarte`, in record order. Records without a `lens` reference are left out.
func LitLensFlaresScenario(cheminModuleCarte string) ([]LensFlareScenario, error) {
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
	abs, n, err := blocLensFlaresScenario(ti)
	if err != nil || n == 0 {
		return nil, err
	}
	out := make([]LensFlareScenario, 0, n)
	for i := 0; i < n; i++ {
		out = append(out, lensFlareDe(ti.tag, abs+i*lensTaille))
	}
	return out, nil
}

// blocLensFlaresScenario returns where the lens-flare block's records start and how many there
// are; 0 records when the level places none.
func blocLensFlaresScenario(ti tagInfo) (abs, n int, err error) {
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return 0, 0, err
	}
	rabs, rtaille := ti.blockAbs(racine)
	if levlOffLenses+compteTagBlock+4 > rtaille {
		return 0, 0, fmt.Errorf("himap: %s: root block of %#x bytes", groupeScenario, rtaille)
	}
	n = int(u32(ti.tag, rabs+levlOffLenses+compteTagBlock))
	cible := ti.subBlockTarget(racine, levlOffLenses)
	if n == 0 || cible < 0 {
		return 0, 0, nil
	}
	abs, taille := ti.blockAbs(cible)
	if taille != n*lensTaille || abs+taille > len(ti.tag) {
		return 0, 0, fmt.Errorf("himap: %s: %d lens flares over %#x bytes, %#x bytes expected each", groupeScenario, n, taille, lensTaille)
	}
	return abs, n, nil
}

// lensFlareDe reads the record at o; Lens is 0 for an empty reference (extrasLensFlares, the GLB
// writer, leaves such a record out).
func lensFlareDe(tag []byte, o int) LensFlareScenario {
	l := LensFlareScenario{Lens: idReference(tag, o+lensOffReference)}
	for k := 0; k < 3; k++ {
		l.Position[k] = f32(tag, o+lensOffPosition+4*k)
		l.Orientation[k] = f32(tag, o+lensOffOrient+4*k)
	}
	return l
}
