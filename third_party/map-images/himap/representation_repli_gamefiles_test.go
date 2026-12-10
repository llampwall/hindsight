// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package himap

// LOCAL-CHANGE (infinite-theater-3d, onyx): census of the placed objects whose RepresentationID
// matches no record of their food (or who carry none), on the variant of IT3D_FORGE_MVAR: what the
// old first-reference rule (modeleParType, variant nil) drew for them against the game's rule
// (RepresentationRetenue: Default Representation, then record 0; Crate Variant, then the object's
// default model variant).

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

func TestRepresentationRepliSolitude(t *testing.T) {
	racine, err := DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	path := os.Getenv("IT3D_FORGE_MVAR")
	if path == "" {
		t.Skip("IT3D_FORGE_MVAR not set")
	}
	blob, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	v, err := mapvar.Parse(blob)
	if err != nil {
		t.Fatal(err)
	}
	canvas := filepath.Join(racine, "pc", "levels", "multi", "fo11_blank", "fo11_blank-rtx-new.module")
	chemins, err := GeometrySearchPathMonde(racine, canvas)
	if err != nil {
		t.Fatal(err)
	}
	idx, err := NewModuleIndex(chemins...)
	if err != nil {
		t.Fatal(err)
	}
	defer idx.Close()
	forge, err := himodule.Open(cheminDefinitionsForge(racine))
	if err != nil {
		t.Fatal(err)
	}
	defer forge.Close()
	ctx := t.Context()
	foods := map[uint32]himodule.File{}
	for _, f := range forge.Files("food") {
		foods[f.GlobalID] = f
	}
	ancien := modeleParType(ctx, v.Objects, idx, forge)
	assets := map[uint32]*RuntimeGeoAsset{}
	dessin := func(ref refModele, variante VarianteModele) []int {
		a, ok := assets[ref.id]
		if !ok {
			a = ouvreAsset(ctx, idx, ref.id, ref.groupe)
			assets[ref.id] = a
		}
		if a == nil {
			return nil
		}
		return lisModelePose(a, ref.groupe, variante).maillages
	}
	repli, differents, nommesDifferents := 0, 0, 0
	for i, o := range v.Objects {
		f, ok := foods[uint32(o.TypeID)]
		if !ok {
			continue
		}
		food, err := forge.Extract(f)
		if err != nil {
			continue
		}
		refs := refsRepresentations(food)
		if o.RepresentationID != nil {
			if id, nomme := refs[*o.RepresentationID]; nomme {
				// A named record: does the object's default model variant (+0x70), taken when the
				// Crate Variant names none the model carries, change what it draws?
				groupe, _, _ := idx.Lookup(id)
				if groupe == GroupeRtgo || groupe == GroupeMode {
					continue
				}
				objet, err := idx.Extract(id)
				if err != nil {
					continue
				}
				ref, ok := modeleDuHlmt(ctx, idx, objet)
				if !ok || varianteDuPlacement(ctx, idx, objet, variantesRepresentations(food)[*o.RepresentationID]) != nil {
					continue
				}
				if defaut := varianteDuPlacement(ctx, idx, objet, varianteParDefautObjet(objet)); defaut != nil {
					if avant, apres := dessin(ref, nil), dessin(ref, defaut); !slices.Equal(avant, apres) {
						nommesDifferents++
						t.Logf("NAMED-DIFF object %d type %08x rep %08x object %08x variant %08x: meshes %v -> %v",
							i, uint32(o.TypeID), uint32(*o.RepresentationID), id, varianteParDefautObjet(objet), avant, apres)
					}
				}
				continue
			}
		}
		repli++
		vieux, aVieux := ancien[o.TypeID]
		nom, ok := RepresentationRetenue(food, o.RepresentationID)
		if !ok {
			t.Logf("object %d type %08x: no representation record (old %08x)", i, uint32(o.TypeID), vieux.id)
			continue
		}
		id := refs[int32(nom)]
		groupe, _, _ := idx.Lookup(id)
		nouveau := refModele{id: id, groupe: groupe}
		var variante VarianteModele
		var nomVariante uint32
		if groupe != GroupeRtgo && groupe != GroupeMode {
			objet, err := idx.Extract(id)
			if err != nil {
				t.Logf("object %d: unreadable object tag %08x", i, id)
				continue
			}
			if nouveau, ok = modeleDuHlmt(ctx, idx, objet); !ok {
				t.Logf("object %d: object tag %08x has no model", i, id)
				continue
			}
			for _, n := range []uint32{variantesRepresentations(food)[int32(nom)], varianteParDefautObjet(objet)} {
				if n == 0 {
					continue
				}
				if variante = varianteDuPlacement(ctx, idx, objet, n); variante != nil {
					nomVariante = n
					break
				}
			}
		}
		avant := []int(nil)
		if aVieux {
			avant = dessin(vieux, nil)
		}
		apres := dessin(nouveau, variante)
		if aVieux && vieux.id == nouveau.id && slices.Equal(avant, apres) {
			continue
		}
		differents++
		rep := "none"
		if o.RepresentationID != nil {
			rep = fmt.Sprintf("%08x", uint32(*o.RepresentationID))
		}
		t.Logf("DIFF object %d type %08x rep %s: old %s %08x meshes %v | game record %08x object %08x -> %s %08x variant %08x meshes %v",
			i, uint32(o.TypeID), rep, vieux.groupe, vieux.id, avant, nom, id, nouveau.groupe, nouveau.id, nomVariante, apres)
	}
	t.Logf("objects %d, fallback %d, differing %d; named records changed by the default model variant %d",
		len(v.Objects), repli, differents, nommesDifferents)
}
