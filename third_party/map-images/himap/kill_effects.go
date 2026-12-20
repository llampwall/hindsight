// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// LOCAL-CHANGE (infinite-theater-3d, 2026-12-20): the weapon kill effects of the customization
// globals, listed in third_party/README.md.

package himap

import (
	"errors"
	"fmt"
	"sort"
)

// Layout of the kill effect block of the customization globals (`ocgd`), CONFIRMED by the
// Library (docs/SOLVED.md "Kill Effect decoded; ocgd +0x88's 33 effe references confirmed"):
//
//	ocgd root +0x88: 56-byte records, a tagRef of group `effe` at +0x1c
//
// The tagRef's GlobalID sits 8 bytes into it (+0x24), as the weapon record's object reference at
// +0x20 is read at +0x28 (weapon_models.go): CONFIRMED by TestKillEffectsCheck (33 ids, the three
// kill effects 343ac86b's film names among them). The caller reads each id as an `effe`
// (internal/weapons kill_effects.go).
const (
	ocgdOffEffetsMort    = 0x88
	effetMortStride      = 56
	effetMortOffTagRefID = 0x1c + 8
)

// LitEffetsDeMort reads the `effe` GlobalIDs of a decompressed `ocgd` tag's kill effect records
// (root +0x88), in record order, zero ids left out.
func LitEffetsDeMort(ocgd []byte) ([]uint32, error) {
	ti, err := meilleurTagInfo(ocgd)
	if err != nil {
		return nil, fmt.Errorf("himap: ocgd header: %w", err)
	}
	offs, cibles, err := ti.rootBlockRefs()
	if err != nil {
		return nil, err
	}
	for i, o := range offs {
		if o != ocgdOffEffetsMort {
			continue
		}
		abs, taille := ti.blockAbs(cibles[i])
		if abs < 0 || taille%effetMortStride != 0 || abs+taille > len(ti.tag) {
			return nil, fmt.Errorf("himap: ocgd kill effect block of %d bytes", taille)
		}
		var out []uint32
		for r := 0; r < taille/effetMortStride; r++ {
			if id := uint32(u32(ti.tag, abs+r*effetMortStride+effetMortOffTagRefID)); id != 0 && id != 0xffffffff {
				out = append(out, id)
			}
		}
		return out, nil
	}
	return nil, fmt.Errorf("himap: no block at ocgd root +%#x", ocgdOffEffetsMort)
}

// EffetsDeMort reads the weapon kill effects of the arsenal's customization globals (the first
// readable `ocgd` of the geometry index, lowest GlobalID first), once each. The caller reads each
// as an effect; an id that is not one fails there.
func (a *Arsenal) EffetsDeMort() ([]uint32, error) {
	ids := a.geo.EntreesDuGroupe(groupeCustomisation)
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	var errs []error
	for _, id := range ids {
		tag, err := a.geo.Extract(id)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		raw, err := LitEffetsDeMort(tag)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		seen := map[uint32]bool{}
		var out []uint32
		for _, e := range raw {
			if !seen[e] {
				seen[e] = true
				out = append(out, e)
			}
		}
		return out, nil
	}
	return nil, errors.Join(append([]error{fmt.Errorf("himap: no readable %q tag", groupeCustomisation)}, errs...)...)
}
