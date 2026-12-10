// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// LOCAL-CHANGE (onyx): the effects the scenario places (levl root +0x1f0), read for the level
// effects the map draws (Recharge's Dam pool, effe 52dcca45). Layout from infinite-library
// docs/research/dam-pool-film.md, "Everything in the pit": 0xe4-byte records, the position at
// +0x0c, two effe references at +0x38 and +0x54.

package himap

import (
	"fmt"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

const (
	levlOffEffets    = 0x1f0
	effetTaille      = 0xe4
	effetOffPosition = 0x0c
	// The orientation follows the position, as in the lights' records (+0x04, +0x10). Read on
	// Recharge (TestEffetsScenarioRecharge): 52dcca45 (-5.649, 1.5707964, 0), 6d4e3b65 (0, π/2, 0),
	// radians with an exact π/2. +0x24 reads 1.0, likely the scale (not read).
	effetOffOrient = 0x18
	// effetOffFlags: the placement's flags (Z-15 levl.xml "effect placements": name +0x00, guid
	// +0x04, lighting variant +0x08, position +0x0c, facing +0x18, scale +0x24, flags +0x28, bsp
	// policy +0x2a, editor folder +0x2c, scale A/B overrides +0x30/+0x34, effect +0x38, tag graph
	// output +0x54). The order is anchored by the position, facing, scale and the two references
	// this reader already confirms.
	effetOffFlags      = 0x28
	effetOffReference1 = 0x38
	effetOffReference2 = 0x54
	// EffetNePasCreer: flags bit 0, "Don't create automatically": the effect is placed but only
	// started by the game or a script, never at the map's start.
	EffetNePasCreer = 1 << 0
)

// EffetScenario is one effect the scenario places.
type EffetScenario struct {
	// Effets are the two effe tag ids (+0x38, +0x54); 0 for an empty reference.
	Effets [2]uint32
	// Position in game units (+0x0c).
	Position [3]float64
	// Orientation, three angles in radians (+0x18), in the lights' convention (Lumiere.Orientation).
	Orientation [3]float64
	// Drapeaux are the placement's flags (+0x28, u16; EffetNePasCreer).
	Drapeaux uint16
}

// LitEffetsScenario reads the placed effects of the map module's scenario. Records without any
// effect are left out.
func LitEffetsScenario(cheminModuleCarte string) ([]EffetScenario, error) {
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
		return nil, fmt.Errorf("himap: %s : %w", groupeScenario, err)
	}
	abs, n, err := blocEffetsScenario(ti)
	if err != nil || n == 0 {
		return nil, err
	}
	var out []EffetScenario
	for i := 0; i < n; i++ {
		if e, ok := effetDe(ti.tag, abs+i*effetTaille); ok {
			out = append(out, e)
		}
	}
	return out, nil
}

// blocEffetsScenario returns where the effects block's records start and how many there are.
func blocEffetsScenario(ti tagInfo) (abs, n int, err error) {
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return 0, 0, err
	}
	rabs, rtaille := ti.blockAbs(racine)
	if levlOffEffets+compteTagBlock+4 > rtaille {
		return 0, 0, fmt.Errorf("himap: %s : root block of %#x bytes", groupeScenario, rtaille)
	}
	n = int(u32(ti.tag, rabs+levlOffEffets+compteTagBlock))
	cible := ti.subBlockTarget(racine, levlOffEffets)
	if n == 0 || cible < 0 {
		return 0, 0, nil
	}
	abs, taille := ti.blockAbs(cible)
	if taille != n*effetTaille || abs+taille > len(ti.tag) {
		return 0, 0, fmt.Errorf("himap: %s : %d effects over %#x bytes, %#x bytes expected each", groupeScenario, n, taille, effetTaille)
	}
	return abs, n, nil
}

func effetDe(tag []byte, o int) (EffetScenario, bool) {
	e := EffetScenario{Effets: [2]uint32{idReference(tag, o+effetOffReference1), idReference(tag, o+effetOffReference2)}}
	if e.Effets[0] == 0 && e.Effets[1] == 0 {
		return EffetScenario{}, false
	}
	e.Drapeaux = u16(tag, o+effetOffFlags)
	for k := 0; k < 3; k++ {
		e.Position[k] = float64(f32(tag, o+effetOffPosition+4*k))
		e.Orientation[k] = float64(f32(tag, o+effetOffOrient+4*k))
	}
	return e, true
}
