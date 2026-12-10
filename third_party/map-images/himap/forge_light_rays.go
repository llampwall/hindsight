// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// LOCAL-CHANGE (infinite-theater-3d, onyx): new file.

// Package himap — forge_light_rays.go: a Forge light's god-ray cone, resolved from the choice
// its bag names (RaysLumiere, forge_lumieres.go) to the `licn` tag it draws, turned into a
// ConeLumiere the same renderer the level's own placed cones use draws (cones.go, glb_cones.go).
//
// THE CHOICE -> LICN TABLE lives in `forg` tag 0x51 (globals-rtx-new.module), root +0x1DC: a
// table of 0x20-byte records, each a `licn` TagReference (+0x00, GlobalID +0x08) paired with the
// choice StringId (+0x1C) the bag's field 14 stores (CatalogueConesForge's probe, 2026-11-24:
// entry 8 maps choice 0x9e8739fa -> licn 0xa7b63f8a, "Light Rays [Static]").
//
// SIZES AND FADES (2026-12-04): the cone's width, length and camera fades are the light's own bag
// fields, raw world units, each its registered default when left out (mapvar.LightRays: .15 / .16
// default 4 / 2, .25 / .26 default 15 / 35, .36 / .37 default 5 / 1; CONFIRMED from the Forge
// light serializer 0x14330d058). Until 2026-12-04 the sizes were x10 and the fades the panel's
// printed 150 / 350 / 5 / 1 for every cone, matched to the panel's x10 display.
package himap

import (
	"fmt"
	"path/filepath"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

const (
	forgeRaysGlobalsID       = 0x51
	forgeRaysOffChoices      = 0x1DC
	forgeRaysChoiceEntry     = 0x20
	forgeRaysChoiceOffString = 0x1C
)

// CatalogueRaysForge reads the Forge light-ray cone choice table from `forg` tag 0x51 in
// `any/globals/globals-rtx-new.module`: a map from a choice StringId (RaysLumiere.Choice) to the
// `licn` tag GlobalID it draws.
func CatalogueRaysForge(deployRoot string) (map[uint32]uint32, error) {
	m, err := himodule.Open(filepath.Join(deployRoot, "any", "globals", "globals-rtx-new.module"))
	if err != nil {
		return nil, err
	}
	defer func() { _ = m.Close() }()
	for _, f := range m.Files("forg") {
		if f.GlobalID != forgeRaysGlobalsID {
			continue
		}
		raw, err := m.Extract(f)
		if err != nil {
			return nil, err
		}
		return catalogueRaysForgeDeTag(raw)
	}
	return nil, fmt.Errorf("himap: forg tag %08x not found", forgeRaysGlobalsID)
}

func catalogueRaysForgeDeTag(raw []byte) (map[uint32]uint32, error) {
	return catalogueChoixForgeDeTag(raw, forgeRaysOffChoices, GroupeCone)
}

// forgeGobosOffChoices (LOCAL-CHANGE (infinite-theater-3d, onyx, fix/forge-light-obb)): the
// "forge gobo definitions" block of `forg` 0x51, six tag blocks (0x14 each) before the light-cone
// choice table (+0x1DC). The Z-15 forg.xml order is gobo definitions, intensity function
// definitions, area screen effects, weather effects, patchy fog bitmaps, cloud bitmaps, lens
// flares, light cones, but its labels from "lens flares" on sit one block late: libtool's "forge
// lens flares" rows are the `licn` cone table at +0x1DC (entry 8 0x9e8739fa -> a7b63f8a, entry 9
// "Cloudy Wide" 0xc5b5c0db -> e023e9a3) and its "forge light cones" rows hold `ligr` tags. Same
// 0x20-byte record as the cone table: a `GobS` reference at +0x00 and the choice StringId at
// +0x1C (libtool tag 00000051: entry 17, "Craig" 0xc55779fd -> GobS 486a62b8).
const forgeGobosOffChoices = forgeRaysOffChoices - 6*0x14

// CatalogueGobosForge (LOCAL-CHANGE (infinite-theater-3d, onyx)) reads the Forge gobo choice
// table: a map from a light bag's .11 choice StringId to the `GobS` GlobalID it projects.
func CatalogueGobosForge(deployRoot string) (map[uint32]uint32, error) {
	m, err := himodule.Open(filepath.Join(deployRoot, "any", "globals", "globals-rtx-new.module"))
	if err != nil {
		return nil, err
	}
	defer func() { _ = m.Close() }()
	for _, f := range m.Files("forg") {
		if f.GlobalID != forgeRaysGlobalsID {
			continue
		}
		raw, err := m.Extract(f)
		if err != nil {
			return nil, err
		}
		return catalogueChoixForgeDeTag(raw, forgeGobosOffChoices, GroupeGobos)
	}
	return nil, fmt.Errorf("himap: forg tag %08x not found", forgeRaysGlobalsID)
}

// catalogueChoixForgeDeTag reads one of forg 0x51's choice tables (0x20-byte records: a tag
// reference of group `groupe` at +0x00, the choice StringId at +0x1C) at root offset `off`.
func catalogueChoixForgeDeTag(raw []byte, off int, groupe string) (map[uint32]uint32, error) {
	ti, err := meilleurTagInfo(raw)
	if err != nil {
		return nil, err
	}
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return nil, err
	}
	out := map[uint32]uint32{}
	blk, n, err := childBlock(ti, racine, off, forgeRaysChoiceEntry)
	if err != nil {
		return nil, fmt.Errorf("himap: forg %s choices: %w", groupe, err)
	}
	if n == 0 {
		return out, nil
	}
	abs, _ := ti.blockAbs(blk)
	for k := range n {
		o := abs + k*forgeRaysChoiceEntry
		ref := readTagRef(ti.tag, o)
		choice := uint32(u32(ti.tag, o+forgeRaysChoiceOffString))
		if ref.ID != 0 && ref.ID != nullGlobalID && ref.Group == groupe && choice != 0 {
			out[choice] = ref.ID
		}
	}
	return out, nil
}

// ConesDesLumieresForge builds a ConeLumiere for every placed light whose bag names a god-ray
// cone (Lumiere.Rays), resolved through cat (CatalogueRaysForge); a choice the catalog does not
// name is skipped, as is a cone of no intensity or size. The cone takes the light's own color
// (RaysLumiere carries none of its own; white when the light has none either) and the bag's own
// camera fades (see the package header). An inactive light (Lumiere.Forge.Active false) keeps
// its cone: the switch turns off the light, not its rays (INFERRED, forge_lumieres.go).
func ConesDesLumieresForge(lumieres []Lumiere, cat map[uint32]uint32) []ConeLumiere {
	var out []ConeLumiere
	for _, l := range lumieres {
		r := l.Rays
		if r == nil {
			continue
		}
		licn, ok := cat[r.Choice]
		if !ok {
			continue
		}
		if !(r.Intensity > 0) || !(r.Width > 0) || !(r.Length > 0) {
			continue
		}
		couleur := l.Couleur
		if couleur == ([3]float64{}) {
			// LOCAL-CHANGE (onyx, fix/forge-light-decode): lcColor = palette x .29 x f(t), the parent's
			// Brightness cancelling (0x1422b8960), and a black palette color draws no cone
			// (0x1422b8996..0x1422b89d6; Library forge-light-bag.md aaf54e36). White stays only for a
			// light whose color did not resolve (no game data for that case).
			if l.Forge != nil && l.Forge.ColorSet {
				continue
			}
			couleur = [3]float64{1, 1, 1}
		}
		out = append(out, ConeLumiere{
			Position: l.Position, Direction: DirectionProjecteur(l.Orientation),
			Licn: licn, Couleur: couleur, Intensite: r.Intensity,
			Longueur: r.Length, Largeur: r.Width,
			Proche: [2]float64{r.NearFadeStart, r.NearFadeEnd},
			Loin:   [2]float64{r.FadeStart, r.FadeEnd},
		})
	}
	return out
}
