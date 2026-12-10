// Package himap — maillage_variante_representation.go : le modele que pose un objet de variante
// selon la representation que son placement choisit parmi celles de son type.
package himap

// LOCAL-CHANGE: user-visible strings translated to English.

import (
	"context"
	"fmt"
	"log/slog"
	"slices"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// cleRepresentation identifie la representation d'un type Forge.
type cleRepresentation struct{ typeID, nom int32 }

// refsRepresentations lit les blocs de representations du tag food.
func refsRepresentations(tag []byte) map[int32]uint32 {
	out := map[int32]uint32{}
	for _, ti := range tagCandidates(tag) {
		offs, blocks, err := ti.rootBlockRefs()
		if err != nil {
			continue
		}
		for i, off := range offs {
			if off != 0x34 && off != 0x48 {
				continue
			}
			start, size := ti.blockAbs(blocks[i])
			if start < 0 || size < 0 || start+size > len(tag) || size%0x5c != 0 {
				continue
			}
			for pos := start; pos < start+size; pos += 0x5c {
				ref := pos + 0x2c
				if uint32(u32(tag, pos+0x18)) == 0x7274676f {
					ref = pos + 0x0c
				}
				out[int32(u32(tag, pos))] = uint32(u32(tag, ref))
			}
		}
		return out
	}
	return out
}

// variantesRepresentations (LOCAL-CHANGE (infinite-theater-3d)) reads, for each object
// representation of a food (its +0x34 block: a `bloc`, `scen` or `mach` the object spawns as
// when placed dynamic), the model variant it draws (StringID at record +0x04). Measured on the
// floor rectangle (2f7d8192): its dynamic representation 0bf1df9c names variant 1f7947cf, which
// its `hlmt` (4a137f08) maps to the permutation of the same name, the one drawn with the Forge
// style material (701ac153), where permutation 0 is a fixed orange (2ec996ef). The switches
// (c32c7958) and screens (d568d27a) name the same variant.
func variantesRepresentations(tag []byte) map[int32]uint32 {
	out := map[int32]uint32{}
	for _, ti := range tagCandidates(tag) {
		offs, blocks, err := ti.rootBlockRefs()
		if err != nil {
			continue
		}
		for i, off := range offs {
			if off != 0x34 {
				continue
			}
			start, size := ti.blockAbs(blocks[i])
			if start < 0 || size < 0 || start+size > len(tag) || size%0x5c != 0 {
				continue
			}
			for pos := start; pos < start+size; pos += 0x5c {
				if v := uint32(u32(tag, pos+0x04)); v != 0 && v != 0xbcbcbcbc && v != 0xffffffff {
					out[int32(u32(tag, pos))] = v
				}
			}
		}
		return out
	}
	return out
}

// palettesRepresentations (LOCAL-CHANGE (infinite-theater-3d)) reads, for each `rtgo`
// representation of a food, the palette (`rtmp`) its record names (FieldReference at +0x44,
// GlobalID there, group tag at +0x50). One `rtgo` serves several representations that differ
// only by palette: Eroded Terrain E's (-329379567) ten representations share rtgo 98c04a0d and
// name eight palettes; the first palette after the `rtgo` is only the "Default" one's.
func palettesRepresentations(tag []byte) map[int32]uint32 {
	out := map[int32]uint32{}
	for _, ti := range tagCandidates(tag) {
		offs, blocks, err := ti.rootBlockRefs()
		if err != nil {
			continue
		}
		for i, off := range offs {
			if off != 0x34 && off != 0x48 {
				continue
			}
			start, size := ti.blockAbs(blocks[i])
			if start < 0 || size < 0 || start+size > len(tag) || size%0x5c != 0 {
				continue
			}
			for pos := start; pos < start+size; pos += 0x5c {
				if uint32(u32(tag, pos+0x18)) != 0x7274676f || uint32(u32(tag, pos+0x50)) != 0x72746d70 {
					continue
				}
				if id := uint32(u32(tag, pos+0x44)); id != 0 && id != 0xffffffff {
					out[int32(u32(tag, pos))] = id
				}
			}
		}
		return out
	}
	return out
}

// paletteDeRepresentation (LOCAL-CHANGE (infinite-theater-3d)) reads the material list of the
// palette a representation names, and the style it gives its materials (styleDePalette); an empty
// slot (0xffffffff) keeps the material of `defaut` (the type's first palette) at that rank. nil
// when the palette has no readable list.
func paletteDeRepresentation(ctx context.Context, idx *ModuleIndex, id uint32, defaut []uint32) ([]uint32, uint32) {
	tag, err := idx.Extract(id)
	if err != nil {
		slog.WarnContext(ctx, "unreadable representation palette", "rtmp", fmt.Sprintf("%08x", id), "err", err)
		return nil, 0
	}
	estMateriau := func(h uint32) bool { g, _, _ := idx.Lookup(h); return g == GroupeMateriau }
	return combleTrous(listeMateriauxPaletteTrous(tag, estMateriau), defaut), styleDePalette(tag)
}

// combleTrous fills each empty slot (0xffffffff) of `mats` in place with `defaut`'s material of
// the same rank, 0 (the unknown material) past its end; nil stays nil.
func combleTrous(mats, defaut []uint32) []uint32 {
	for i, m := range mats {
		if m == 0xffffffff {
			mats[i] = 0
			if i < len(defaut) {
				mats[i] = defaut[i]
			}
		}
	}
	return mats
}

// modelesDesRepresentations ouvre le modele de chaque representation demandee ; `assets` met les
// modeles ouverts en commun avec modelesDesTypes.
func modelesDesRepresentations(ctx context.Context, objets []mapvar.Object, idx *ModuleIndex, forge *himodule.Module, assets map[uint32]*RuntimeGeoAsset) *representationsVariante {
	foods := map[uint32]himodule.File{}
	for _, f := range forge.Files("food") {
		foods[f.GlobalID] = f
	}
	// LOCAL-CHANGE (infinite-theater-3d, onyx): each object's representation resolves by the
	// game's rule (RepresentationRetenue: its own record, else the Default Representation, else
	// record 0), so an object whose id matches no record gets the record the game takes.
	tags := map[int32][]byte{}
	retenues := map[cleObjetRepresentation]int32{}
	demandes := map[int32]map[int32]bool{}
	for _, o := range objets {
		cle := cleObjet(o)
		if _, vu := retenues[cle]; vu {
			continue
		}
		tag, vu := tags[o.TypeID]
		if !vu {
			if food, ok := foods[uint32(o.TypeID)]; ok {
				tag, _ = forge.Extract(food)
			}
			tags[o.TypeID] = tag
		}
		nom, ok := RepresentationRetenue(tag, o.RepresentationID)
		if tag == nil || !ok {
			continue
		}
		retenues[cle] = int32(nom)
		if demandes[o.TypeID] == nil {
			demandes[o.TypeID] = map[int32]bool{}
		}
		demandes[o.TypeID][int32(nom)] = true
		if o.RepresentationID != nil {
			demandes[o.TypeID][*o.RepresentationID] = true
		}
	}
	out := &representationsVariante{modeles: map[cleRepresentation]*modeleVariante{}, retenues: retenues}
	for ty, noms := range demandes {
		tag, food := tags[ty], foods[uint32(ty)]
		palettes := palettesRepresentations(tag)   // LOCAL-CHANGE (infinite-theater-3d)
		variantes := variantesRepresentations(tag) // LOCAL-CHANGE (infinite-theater-3d)
		for nom, id := range refsRepresentations(tag) {
			if !noms[nom] {
				continue
			}
			groupe, _, ok := idx.Lookup(id)
			if !ok {
				continue
			}
			ref := refModele{id: id, groupe: groupe}
			var variante VarianteModele // LOCAL-CHANGE (infinite-theater-3d)
			repli := false              // LOCAL-CHANGE (onyx, fix/default-variant)
			if groupe != GroupeRtgo && groupe != GroupeMode {
				objet, err := idx.Extract(id)
				if err != nil {
					continue
				}
				ref, ok = modeleDuHlmt(ctx, idx, objet)
				if !ok {
					continue
				}
				// LOCAL-CHANGE (infinite-theater-3d): the model variant the representation names
				// (Crate Variant +0x04), else the object's default model variant (root +0x70).
				// LOCAL-CHANGE (onyx, fix/default-variant): with neither, the hlmt's variants[0]
				// (variantes_modele.go variantePosee, the game's three steps).
				variante, repli = variantePosee(ctx, idx, objet, variantes[nom])
			}
			a, deja := assets[ref.id]
			if !deja {
				a = ouvreAsset(ctx, idx, ref.id, ref.groupe)
				assets[ref.id] = a
			}
			if a == nil {
				continue
			}
			variante = varianteDuMode(a, ref.groupe, variante, repli) // LOCAL-CHANGE (onyx, fix/default-variant)
			mv := &modeleVariante{modelePose: lisModelePose(a, ref.groupe, variante), ombre: map[int]bool{}}
			for _, k := range mv.maillages {
				mv.ombre[k] = horsPasseVisible(a, k)
			}
			if ref.groupe == GroupeRtgo {
				mv.materiaux, mv.stylePalette, mv.sansPalette = paletteDuType(ctx, idx, forge, food, ref.id)
				// LOCAL-CHANGE (infinite-theater-3d): the representation's own palette, and the
				// style it gives its materials (the slots it leaves to the type's palette too).
				if pal, ok := palettes[nom]; ok && ref.id == id {
					if mats, style := paletteDeRepresentation(ctx, idx, pal, mv.materiaux); mats != nil {
						mv.materiaux, mv.stylePalette, mv.sansPalette = mats, style, false
					}
				}
				// LOCAL-CHANGE (infinite-theater-3d): placed by the type's own pivot, the `mode`
				// permutation of the same representation, of the `rtgo`'s size (origine_forge.go).
				mv.origine = origineDuRtgo(a, mv.maillages, modesDuFood(ctx, idx, tag, assets, uint32(nom)))
			}
			out.modeles[cleRepresentation{ty, nom}] = mv
		}
	}
	return out
}

// cleObjetRepresentation (LOCAL-CHANGE (infinite-theater-3d, onyx)) identifies a placed object's
// type and RepresentationID (sansID when it carries none).
type cleObjetRepresentation struct {
	typeID int32
	rep    int64
}

const sansID = int64(-1) << 40

func cleObjet(o mapvar.Object) cleObjetRepresentation {
	c := cleObjetRepresentation{typeID: o.TypeID, rep: sansID}
	if o.RepresentationID != nil {
		c.rep = int64(*o.RepresentationID)
	}
	return c
}

// representationsVariante (LOCAL-CHANGE (infinite-theater-3d, onyx)): the model of each
// representation record read, and the record name each placed (type, RepresentationID) resolves to
// by the game's rule.
type representationsVariante struct {
	modeles  map[cleRepresentation]*modeleVariante
	retenues map[cleObjetRepresentation]int32
}

// selectionRepresentation gives a placed object its representation's model. An object whose
// RepresentationID names no record (or that carries none) takes the record the game takes
// (RepresentationRetenue); the type's model `defaut` stays when that record draws the same
// geometry (it carries the type's telescoping), or when the type has no readable record. repli
// is true for every object whose own id named no record.
func selectionRepresentation(o mapvar.Object, defaut *modeleVariante, reps *representationsVariante) (*modeleVariante, bool) {
	if reps == nil {
		return defaut, true
	}
	if o.RepresentationID != nil {
		if mv := reps.modeles[cleRepresentation{o.TypeID, *o.RepresentationID}]; mv != nil {
			return mv, false
		}
	}
	nom, ok := reps.retenues[cleObjet(o)]
	if !ok {
		return defaut, true
	}
	mv := reps.modeles[cleRepresentation{o.TypeID, nom}]
	if mv == nil || memeDessin(mv, defaut) {
		return defaut, true
	}
	return mv, true
}

// memeDessin reports whether two models draw the same meshes of the same geometry.
func memeDessin(a, b *modeleVariante) bool {
	return a != nil && b != nil && a.asset == b.asset && slices.Equal(a.maillages, b.maillages)
}
