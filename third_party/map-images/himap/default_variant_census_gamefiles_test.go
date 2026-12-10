// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package himap

// LOCAL-CHANGE (onyx, fix/default-variant): new file.

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

// TestDefaultVariantCensusGamefiles lists, per native map (IT3D_CENSUS_MAP, default
// sgh_interlock), the scenario objects whose drawn sections change when the variant resolves by
// the game's three steps (variantePosee + varianteDuMode) instead of the named variant only
// (varianteDuPlacement: nil, each region's first permutation, for a 0 or missing name), and how
// many regions take the missing-permutation fallback. Multiplayer placements (drawn through the
// map variant, not posePlacements) are counted apart. IT3D_CENSUS_OUT writes the list to a file.
func TestDefaultVariantCensusGamefiles(t *testing.T) {
	racine, err := DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	carte := os.Getenv("IT3D_CENSUS_MAP")
	if carte == "" {
		carte = "sgh_interlock"
	}
	mod := filepath.Join(racine, "pc", "levels", "multi", carte, carte+"-rtx-new.module")
	geo, _ := GeometrySearchPathMonde(racine, mod)
	idx, err := NewModuleIndex(geo...)
	if err != nil {
		t.Fatal(err)
	}
	defer idx.Close()
	m, err := himodule.Open(mod)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = m.Close() }()
	placements, err := LitPlacementsScenario(m)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	type cle struct {
		tag, variante uint32
		mp            bool
	}
	compte := map[cle]int{}
	for _, p := range placements {
		compte[cle{p.Tag, p.Variante, p.DonneesMultiJoueur}]++
	}
	cles := make([]cle, 0, len(compte))
	for c := range compte {
		cles = append(cles, c)
	}
	sort.Slice(cles, func(i, j int) bool {
		if compte[cles[i]] != compte[cles[j]] {
			return compte[cles[i]] > compte[cles[j]]
		}
		return cles[i].tag < cles[j].tag
	})
	var lignes []string
	objets, poses, objetsMP, posesMP, replis := map[uint32]bool{}, 0, map[uint32]bool{}, 0, 0
	for _, c := range cles {
		octets, err := idx.Extract(c.tag)
		if err != nil {
			continue
		}
		id, groupe, ok := RefModeleVehicule(ctx, idx, octets)
		if !ok || groupe != GroupeMode {
			continue
		}
		a := ouvreAsset(ctx, idx, id, groupe)
		if a == nil {
			continue
		}
		regions, _ := ModeRegions(a.info.tag)
		avant := varianteDuPlacement(ctx, idx, octets, c.variante)
		brute, repli := variantePosee(ctx, idx, octets, c.variante)
		apres, manquantes := brute, 0
		if repli && len(brute) > 0 {
			apres, manquantes = sansPermutationsManquantes(regions, brute)
		}
		replis += manquantes
		if slices.Equal(maillagesDuMode(a.info.tag, avant), maillagesDuMode(a.info.tag, apres)) && manquantes == 0 {
			continue
		}
		var diffs []string
		for _, r := range regions {
			pA, okA := permutationDeLaRegion(r, avant)
			pB, okB := permutationDeLaRegion(r, apres)
			_, nommee := brute[r.Name]
			_, garde := apres[r.Name]
			repliR := nommee && !garde
			if okA != okB || pA.Name != pB.Name || repliR {
				diffs = append(diffs, fmt.Sprintf("%08x: %08x -> %08x(ok=%v fallback=%v)", r.Name, pA.Name, pB.Name, okB, repliR))
			}
		}
		if len(diffs) == 0 {
			continue
		}
		if c.mp {
			objetsMP[c.tag], posesMP = true, posesMP+compte[c]
		} else {
			objets[c.tag], poses = true, poses+compte[c]
		}
		lignes = append(lignes, fmt.Sprintf("CHANGE %s %08x variant %08x mp=%v x%d mode %08x +0x70 %08x: %s", carte, c.tag,
			c.variante, c.mp, compte[c], id, varianteParDefautObjet(octets), strings.Join(diffs, "; ")))
	}
	total := fmt.Sprintf("CENSUS %s: scenario (non-multiplayer) %d object tags / %d placements change; multiplayer %d tags / %d placements; %d region fallbacks (missing permutation)",
		carte, len(objets), poses, len(objetsMP), posesMP, replis)
	lignes = append(lignes, total)
	// The S7 pad comes through its Forge kit (kits_forge.go modeleObjetKit), not a placement: log
	// what the kit path now resolves for it.
	if octets, err := idx.Extract(0xfca8a400); err == nil {
		v, repli := variantePosee(ctx, idx, octets, 0)
		lignes = append(lignes, fmt.Sprintf("PAD fca8a400 kit variant %v (fallback step %v)", v, repli))
	}
	for _, l := range lignes {
		t.Log(l)
	}
	if out := os.Getenv("IT3D_CENSUS_OUT"); out != "" {
		if err := os.WriteFile(out, []byte(strings.Join(lignes, "\n")+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}
