// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// LOCAL-CHANGE (infinite-theater-3d): new file. The weapon model kits of the customization
// globals, ported from the Library's theme kit reader (infinite-library weapons_custom.go,
// readObjectRecords / readWeaponKits, docs/SOLVED.md "Weapon customization"), and the build of a
// weapon in one kit (ArmeKit).

package himap

import (
	"context"
	"errors"
	"fmt"
	"sort"
)

// Layout of the weapon side of the customization globals (`ocgd`), CONFIRMED by the Library:
//
//	ocgd root +0x60: weapon records, 80 bytes (the weapon object's GlobalID +0x28, themes +0x3c)
//	weapon theme: model variant +0x4, weapon core (`ocuw`) +0x2c, model kits +0x54
//	model kit: 28 bytes (name StringID +0, the permutation it draws +4, render model region
//	  StringIDs +8, a block of u32)
const (
	groupeCustomisation = "ocgd"

	ocgdOffArmes        = 0x60
	enregArmeStride     = 80
	enregArmeOffObjet   = 0x28
	enregArmeOffThemes  = 0x3c
	themeArmeOffVariant = 0x4
	themeArmeOffNoyau   = 0x2c
	themeArmeOffKits    = 0x54
	kitArmeStride       = 28
	kitArmeOffPerm      = 4
	kitArmeOffRegions   = 8
)

// ErrSansKit: the weapon has no model kit of that name (no customization record, or a record
// whose themes list no such kit).
var ErrSansKit = errors.New("himap: no such weapon kit")

// KitArme is one model kit of a weapon theme: the permutation it draws on each render model
// region it lists.
type KitArme struct {
	Nom         uint32
	Permutation uint32
	Regions     []uint32
}

// Variante is the region -> permutation map the kit draws over the weapon's own variant.
func (k KitArme) Variante() VarianteModele {
	v := VarianteModele{}
	for _, r := range k.Regions {
		v[r] = k.Permutation
	}
	return v
}

// ThemeArme is one theme of a weapon record: its model variant, its weapon core and its kits.
type ThemeArme struct {
	Variante uint32
	Noyau    uint32
	Kits     []KitArme
}

// EnregistrementArme is one weapon record of the customization globals: the weapon object (a
// `weap` GlobalID) and its themes.
type EnregistrementArme struct {
	Objet  uint32
	Themes []ThemeArme
}

// Kit returns the kit named `nom` of the record's themes, in theme order.
func (e EnregistrementArme) Kit(nom uint32) (KitArme, bool) {
	for _, th := range e.Themes {
		for _, k := range th.Kits {
			if k.Nom == nom {
				return k, true
			}
		}
	}
	return KitArme{}, false
}

// LitEnregistrementsArmes reads the weapon records of a decompressed `ocgd` tag (root +0x60)
// with every theme's kits.
func LitEnregistrementsArmes(ocgd []byte) ([]EnregistrementArme, error) {
	ti, err := meilleurTagInfo(ocgd)
	if err != nil {
		return nil, fmt.Errorf("himap: ocgd header: %w", err)
	}
	offs, cibles, err := ti.rootBlockRefs()
	if err != nil {
		return nil, err
	}
	for i, o := range offs {
		if o != ocgdOffArmes {
			continue
		}
		bloc := cibles[i]
		abs, taille := ti.blockAbs(bloc)
		if abs < 0 || taille%enregArmeStride != 0 || abs+taille > len(ti.tag) {
			return nil, fmt.Errorf("himap: ocgd weapon records block of %d bytes", taille)
		}
		var out []EnregistrementArme
		for r := 0; r < taille/enregArmeStride; r++ {
			rec := abs + r*enregArmeStride
			e := EnregistrementArme{Objet: uint32(u32(ti.tag, rec+enregArmeOffObjet))}
			e.Themes = litThemesArme(ti, ti.subBlockTarget(bloc, r*enregArmeStride+enregArmeOffThemes),
				u32(ti.tag, rec+enregArmeOffThemes+tagBlockCountOffset))
			out = append(out, e)
		}
		return out, nil
	}
	return nil, fmt.Errorf("himap: no block at ocgd root +%#x", ocgdOffArmes)
}

// litThemesArme reads `n` theme records of block `bloc` (stride = block size / count).
func litThemesArme(ti tagInfo, bloc, n int) []ThemeArme {
	if bloc < 0 || n <= 0 {
		return nil
	}
	abs, taille := ti.blockAbs(bloc)
	if abs < 0 || taille%n != 0 || abs+taille > len(ti.tag) {
		return nil
	}
	stride := taille / n
	if stride < themeArmeOffKits+tagBlockCountOffset+4 {
		return nil
	}
	out := make([]ThemeArme, 0, n)
	for k := 0; k < n; k++ {
		th := abs + k*stride
		t := ThemeArme{Variante: uint32(u32(ti.tag, th+themeArmeOffVariant)), Noyau: uint32(u32(ti.tag, th+themeArmeOffNoyau))}
		kits := ti.subBlockTarget(bloc, k*stride+themeArmeOffKits)
		if kits >= 0 {
			kAbs, kTaille := ti.blockAbs(kits)
			for q := 0; kAbs >= 0 && (q+1)*kitArmeStride <= kTaille; q++ {
				rec := kAbs + q*kitArmeStride
				kit := KitArme{Nom: uint32(u32(ti.tag, rec)), Permutation: uint32(u32(ti.tag, rec+kitArmeOffPerm))}
				if rb := ti.subBlockTarget(kits, q*kitArmeStride+kitArmeOffRegions); rb >= 0 {
					rAbs, rTaille := ti.blockAbs(rb)
					for j := 0; rAbs >= 0 && (j+1)*4 <= rTaille; j++ {
						kit.Regions = append(kit.Regions, uint32(u32(ti.tag, rAbs+j*4)))
					}
				}
				t.Kits = append(t.Kits, kit)
			}
		}
		out = append(out, t)
	}
	return out
}

// EnregistrementsArmes reads the weapon records of the arsenal's customization globals (the
// first readable `ocgd` of the geometry index, lowest GlobalID first).
func (a *Arsenal) EnregistrementsArmes() ([]EnregistrementArme, error) {
	ids := a.geo.EntreesDuGroupe(groupeCustomisation)
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	var errs []error
	for _, id := range ids {
		tag, err := a.geo.Extract(id)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		recs, err := LitEnregistrementsArmes(tag)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		return recs, nil
	}
	return nil, errors.Join(append([]error{fmt.Errorf("himap: no readable %q tag", groupeCustomisation)}, errs...)...)
}

// KitDeLArme returns kit `kit` of weapon `arme`, named by its `weap` GlobalID or its theme's
// weapon core (`ocuw`) GlobalID. A kit StringID is shared across weapons (the same name is
// Skulltaker on the S7 and Corpsewrap on the BR75), so the pair is always the key. ErrSansKit
// when the weapon has no such kit.
func KitDeLArme(recs []EnregistrementArme, arme, kit uint32) (KitArme, error) {
	for _, e := range recs {
		match := e.Objet == arme
		for _, th := range e.Themes {
			match = match || th.Noyau == arme
		}
		if !match {
			continue
		}
		if k, ok := e.Kit(kit); ok {
			return k, nil
		}
	}
	return KitArme{}, fmt.Errorf("%w: weapon %08x kit %08x", ErrSansKit, arme, kit)
}

// ArmeKit is Arme in model kit `kit`: the kit's permutation drawn on every region it lists, over
// the weapon's default variant and its sight's forced regions (ForceRegions), each only where the
// render model carries that permutation (avecRegionsForcees). ErrSansKit when the weapon has no
// such kit; never the default model silently.
func (a *Arsenal) ArmeKit(ctx context.Context, weap, kit uint32) (*MaillageMonde, error) {
	recs, err := a.EnregistrementsArmes()
	if err != nil {
		return nil, err
	}
	k, err := KitDeLArme(recs, weap, kit)
	if err != nil {
		return nil, err
	}
	force := VarianteModele{}
	for r, p := range a.regionsForcees[weap] {
		force[r] = p
	}
	for r, p := range k.Variante() {
		force[r] = p
	}
	return a.objetVarianteForce(ctx, weap, GroupeArme, varianteDefaut, force)
}
