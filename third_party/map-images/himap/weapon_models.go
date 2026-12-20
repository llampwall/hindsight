// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// LOCAL-CHANGE (infinite-theater-3d): new file. The weapon models (the game menu's "Weapon Model",
// the item that changes a weapon's geometry: The Surgeon, Corpsewrap, Inferno Bandit) of the
// customization globals, ported from the Library's theme reader (infinite-library
// weapons_custom.go, readObjectRecords / readWeaponKits, which calls these records "model kits";
// docs/SOLVED.md "Weapon customization"), and the build of a weapon in one weapon model
// (ArmeWeaponModel). The menu's "Weapon Kit" is a different item.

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
//	weapon theme: model variant +0x4, weapon core (`ocuw`) +0x2c, weapon models +0x54
//	weapon model: 28 bytes (name StringID +0, the permutation it draws +4, render model region
//	  StringIDs +8, a block of u32)
const (
	groupeCustomisation = "ocgd"

	ocgdOffArmes         = 0x60
	enregArmeStride      = 80
	enregArmeOffObjet    = 0x28
	enregArmeOffThemes   = 0x3c
	themeArmeOffVariant  = 0x4
	themeArmeOffNoyau    = 0x2c
	themeArmeOffModeles  = 0x54
	modeleArmeStride     = 28
	modeleArmeOffPerm    = 4
	modeleArmeOffRegions = 8
)

// ErrSansWeaponModel: the weapon has no weapon model of that name (no customization record, or a
// record whose themes list no such weapon model).
var ErrSansWeaponModel = errors.New("himap: no such weapon model")

// WeaponModel is one weapon model of a weapon theme: the permutation it draws on each render
// model region it lists.
type WeaponModel struct {
	Nom         uint32
	Permutation uint32
	Regions     []uint32
}

// Variante is the region -> permutation map the weapon model draws over the weapon's own variant.
func (w WeaponModel) Variante() VarianteModele {
	v := VarianteModele{}
	for _, r := range w.Regions {
		v[r] = w.Permutation
	}
	return v
}

// ThemeArme is one theme of a weapon record: its model variant, its weapon core and its weapon
// models.
type ThemeArme struct {
	Variante     uint32
	Noyau        uint32
	WeaponModels []WeaponModel
}

// EnregistrementArme is one weapon record of the customization globals: the weapon object (a
// `weap` GlobalID) and its themes.
type EnregistrementArme struct {
	Objet  uint32
	Themes []ThemeArme
}

// WeaponModel returns the weapon model named `nom` of the record's themes, in theme order.
func (e EnregistrementArme) WeaponModel(nom uint32) (WeaponModel, bool) {
	for _, th := range e.Themes {
		for _, w := range th.WeaponModels {
			if w.Nom == nom {
				return w, true
			}
		}
	}
	return WeaponModel{}, false
}

// LitEnregistrementsArmes reads the weapon records of a decompressed `ocgd` tag (root +0x60)
// with every theme's weapon models.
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
	if stride < themeArmeOffModeles+tagBlockCountOffset+4 {
		return nil
	}
	out := make([]ThemeArme, 0, n)
	for k := 0; k < n; k++ {
		th := abs + k*stride
		t := ThemeArme{Variante: uint32(u32(ti.tag, th+themeArmeOffVariant)), Noyau: uint32(u32(ti.tag, th+themeArmeOffNoyau))}
		modeles := ti.subBlockTarget(bloc, k*stride+themeArmeOffModeles)
		if modeles >= 0 {
			mAbs, mTaille := ti.blockAbs(modeles)
			for q := 0; mAbs >= 0 && (q+1)*modeleArmeStride <= mTaille; q++ {
				rec := mAbs + q*modeleArmeStride
				wm := WeaponModel{Nom: uint32(u32(ti.tag, rec)), Permutation: uint32(u32(ti.tag, rec+modeleArmeOffPerm))}
				if rb := ti.subBlockTarget(modeles, q*modeleArmeStride+modeleArmeOffRegions); rb >= 0 {
					rAbs, rTaille := ti.blockAbs(rb)
					for j := 0; rAbs >= 0 && (j+1)*4 <= rTaille; j++ {
						wm.Regions = append(wm.Regions, uint32(u32(ti.tag, rAbs+j*4)))
					}
				}
				t.WeaponModels = append(t.WeaponModels, wm)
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

// WeaponModelDeLArme returns weapon model `modele` of weapon `arme`, named by its `weap`
// GlobalID or its theme's weapon core (`ocuw`) GlobalID. A weapon model StringID is shared
// across weapons (the same name is Skulltaker on the S7 and Corpsewrap on the BR75), so the pair
// is always the key. ErrSansWeaponModel when the weapon has no such weapon model.
func WeaponModelDeLArme(recs []EnregistrementArme, arme, modele uint32) (WeaponModel, error) {
	for _, e := range recs {
		match := e.Objet == arme
		for _, th := range e.Themes {
			match = match || th.Noyau == arme
		}
		if !match {
			continue
		}
		if w, ok := e.WeaponModel(modele); ok {
			return w, nil
		}
	}
	return WeaponModel{}, fmt.Errorf("%w: weapon %08x weapon model %08x", ErrSansWeaponModel, arme, modele)
}

// ArmeWeaponModel is Arme in weapon model `modele`: its permutation drawn on every region it
// lists, over the weapon's default variant and its sight's forced regions (ForceRegions), each
// only where the render model carries that permutation (avecRegionsForcees). ErrSansWeaponModel
// when the weapon has no such weapon model; never the default model silently.
func (a *Arsenal) ArmeWeaponModel(ctx context.Context, weap, modele uint32) (*MaillageMonde, error) {
	return a.ArmeWeaponModelDe(ctx, weap, weap, modele)
}

// ErrRegionsAbsentes (LOCAL-CHANGE, infinite-theater-3d): a weapon drawn in another weapon's
// record's weapon model lacks, in its own render model, a region or permutation that weapon model
// draws. Never drawn with the other weapon's mesh.
var ErrRegionsAbsentes = errors.New("himap: weapon model regions absent from the render model")

// ArmeWeaponModelDe (LOCAL-CHANGE, infinite-theater-3d) is ArmeWeaponModel with the weapon model
// read from weapon `enreg`'s customization record and drawn on weapon `weap`'s own render model
// (the ranked Bandit Evo wears the M392's record). When enreg differs from weap, every region the
// weapon model lists must carry its permutation in weap's render model: ErrRegionsAbsentes names
// the ones that do not.
func (a *Arsenal) ArmeWeaponModelDe(ctx context.Context, weap, enreg, modele uint32) (*MaillageMonde, error) {
	recs, err := a.EnregistrementsArmes()
	if err != nil {
		return nil, err
	}
	w, err := WeaponModelDeLArme(recs, enreg, modele)
	if err != nil {
		return nil, err
	}
	if enreg != weap {
		if manquent, err := a.RegionsAbsentes(ctx, weap, w); err != nil {
			return nil, err
		} else if len(manquent) > 0 {
			return nil, fmt.Errorf("%w: weapon %08x weapon model %08x (record %08x): regions %08x lack permutation %08x",
				ErrRegionsAbsentes, weap, modele, enreg, manquent, w.Permutation)
		}
	}
	force := VarianteModele{}
	for r, p := range a.regionsForcees[weap] {
		force[r] = p
	}
	for r, p := range w.Variante() {
		force[r] = p
	}
	return a.objetVarianteForce(ctx, weap, GroupeArme, varianteDefaut, force)
}

// RegionsAbsentes (LOCAL-CHANGE, infinite-theater-3d) returns the regions weapon model `w` lists
// that weapon `weap`'s render model (its `mode`) lacks, or has without w's permutation.
func (a *Arsenal) RegionsAbsentes(ctx context.Context, weap uint32, w WeaponModel) ([]uint32, error) {
	raw, err := a.geo.Extract(weap)
	if err != nil {
		return nil, fmt.Errorf("weapon %08x: %w", weap, err)
	}
	ref, groupe, ok := RefModeleVehicule(ctx, a.geo, raw)
	if !ok || groupe != GroupeMode {
		return nil, fmt.Errorf("weapon %08x: unreadable model reference", weap)
	}
	return a.regionsAbsentesDuMode(weap, ref, w)
}

// RegionsAbsentesPremierePersonne (LOCAL-CHANGE, infinite-theater-3d) is RegionsAbsentes for the
// model the weapon's first-person rig draws (modeleDeLArme: the third-person model when the
// first-person block names it, else the first-person block's own `mode`).
func (a *Arsenal) RegionsAbsentesPremierePersonne(ctx context.Context, src SourcesArme, w WeaponModel) ([]uint32, error) {
	return a.regionsAbsentesDuMode(src.Arme, src.Mode, w)
}

// regionsAbsentesDuMode is RegionsAbsentes over render model `ref`.
func (a *Arsenal) regionsAbsentesDuMode(weap, ref uint32, w WeaponModel) ([]uint32, error) {
	tag, err := a.geo.Extract(ref)
	if err != nil {
		return nil, fmt.Errorf("weapon %08x: model %08x: %w", weap, ref, err)
	}
	regions, err := ModeRegions(tag)
	if err != nil {
		return nil, err
	}
	have := map[uint32]bool{}
	for _, r := range regions {
		for _, p := range r.Permutations {
			if p.Name == w.Permutation {
				have[r.Name] = true
			}
		}
	}
	var out []uint32
	for _, r := range w.Regions {
		if !have[r] {
			out = append(out, r)
		}
	}
	return out, nil
}