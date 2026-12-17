// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// LOCAL-CHANGE (infinite-theater-3d, onyx): plantes_niveaux.go, the coarser LOD levels of a plant
// mesh (onyx docs/PERFORMANCE.md 7.2 item 2), for the viewer's distance pick (levelBatch3d.ts).
//
// The rule is perf/lod-export's lod_niveaux.go (from infinite-library cmd/libtool lod.go
// recordsFor and bakedChoice): a mesh's LOD records each carry `lod flags` (@0x8C), and the record
// serves level k when bit k is set; a level no record serves draws nothing. A level whose records
// hold more triangles than today's record (chooseLOD) draws today's record instead. The
// placement's `lod Overrides` O[k] (already in extras.levelupPlant.starts) say where level k starts.
//
// Per plant mesh the export writes each distinct record set once, in object space, beside the
// finest mesh: geometry 0 is today's record (the instanced node's own mesh), geometry j >= 1 is
// Niveaux[j-1], and GeoNiveau[k] names the geometry level k draws (-1: nothing).
package himap

import (
	"fmt"
	"math/bits"
)

// niveauxParRangs maps every level a mesh's records serve (0 to the highest `lod flags` bit) to
// a geometry: 0 for today's record alone (rang choisi), j >= 1 for the j-th distinct other record
// set (Sets[j-1], record ranks), -1 when no record serves the level.
func niveauxParRangs(flags []uint16, tris []int, choisi int) (geo []int, sets [][]int) {
	haut := -1
	for _, f := range flags {
		if f != 0 {
			haut = max(haut, 15-bits.LeadingZeros16(f))
		}
	}
	vus := map[string]int{}
	for k := 0; k <= haut; k++ {
		rangs := choixCuit(flags, tris, choisi, k)
		switch {
		case len(rangs) == 0:
			geo = append(geo, -1)
		case len(rangs) == 1 && rangs[0] == choisi:
			geo = append(geo, 0)
		default:
			cle := fmt.Sprint(rangs)
			j, ok := vus[cle]
			if !ok {
				sets = append(sets, rangs)
				j = len(sets)
				vus[cle] = j
			}
			geo = append(geo, j)
		}
	}
	return geo, sets
}

// choixCuit is libtool bakedChoice: the level-k records when they hold no more triangles than
// today's record, else today's record.
func choixCuit(flags []uint16, tris []int, choisi, k int) []int {
	var lv []int
	n := 0
	if k >= 0 && k <= 15 {
		for i, f := range flags {
			if f&(1<<uint(k)) != 0 {
				lv = append(lv, i)
				n += tris[i]
			}
		}
	}
	if choisi >= 0 && n > tris[choisi] {
		return []int{choisi}
	}
	return lv
}

// NiveauxPlante returns a mesh's level geometries (niveauxParRangs) with each coarser set's
// records decoded with the game's normals. ok=false when the mesh has no readable LOD.
func (a *RuntimeGeoAsset) NiveauxPlante(meshIndex int) (geo []int, niveaux [][]*Mesh, ok bool) {
	flags, tris, rangChoisi, ok := a.rangsPlante(meshIndex)
	if !ok {
		return nil, nil, false
	}
	geo, sets := niveauxParRangs(flags, tris, rangChoisi)
	for _, s := range sets {
		var ms []*Mesh
		for _, r := range s {
			if m := a.MeshDuRang(meshIndex, r); m != nil {
				ms = append(ms, m)
			}
		}
		niveaux = append(niveaux, ms)
	}
	return geo, niveaux, true
}

// rangsPlante reads a mesh's LOD records without decoding them: each record's `lod flags`, its
// triangle count, and the rank of today's record (chooseLOD). ok=false when the mesh has no
// readable LOD.
func (a *RuntimeGeoAsset) rangsPlante(meshIndex int) (flags []uint16, tris []int, rangChoisi int, ok bool) {
	lods := a.lods(meshIndex)
	choisi, ok := a.chooseLOD(meshIndex)
	if !ok {
		return nil, nil, -1, false
	}
	flags = make([]uint16, len(lods))
	tris = make([]int, len(lods))
	rangChoisi = -1
	for k, l := range lods {
		if l.abs >= 0 && l.abs+lodStride <= len(a.info.tag) {
			flags[k] = u16(a.info.tag, l.abs+lodOffLodFlags)
		}
		if l.indexBuf < len(a.indexDescs) {
			tris[k] = a.indexDescs[l.indexBuf].Count / 3
		}
		if l.rang == choisi.rang {
			rangChoisi = k
		}
	}
	return flags, tris, rangChoisi, true
}

// ResumeNiveauxPlante sums up a mesh's levels without decoding any geometry, for the heavy-mesh
// rule (plantes_instanciees.go estLourde): fin is today's record's triangle count (what the merged
// map bakes), grossier says whether some level draws fewer triangles than it (resumeNiveaux).
func (a *RuntimeGeoAsset) ResumeNiveauxPlante(meshIndex int) (fin int, grossier bool, ok bool) {
	flags, tris, rangChoisi, ok := a.rangsPlante(meshIndex)
	if !ok || rangChoisi < 0 {
		return 0, false, false
	}
	fin, grossier = resumeNiveaux(flags, tris, rangChoisi)
	return fin, grossier, true
}

// resumeNiveaux: today's record's triangles, and whether a level the records serve draws fewer
// (a coarser record set, or nothing at all) under niveauxParRangs.
func resumeNiveaux(flags []uint16, tris []int, choisi int) (fin int, grossier bool) {
	fin = tris[choisi]
	geo, sets := niveauxParRangs(flags, tris, choisi)
	for _, g := range geo {
		switch {
		case g < 0:
			grossier = true
		case g > 0:
			n := 0
			for _, r := range sets[g-1] {
				n += tris[r]
			}
			if n < fin {
				grossier = true
			}
		}
	}
	return fin, grossier
}

// MeshDuRang decodes the LOD record of rank `rang` with the game's normals, like MeshAvecNormales
// does for today's record (perf/lod-export lod_niveaux.go).
func (a *RuntimeGeoAsset) MeshDuRang(meshIndex, rang int) *Mesh {
	lods := a.lods(meshIndex)
	if rang < 0 || rang >= len(lods) {
		return nil
	}
	m := a.meshDuLOD(meshIndex, lods[rang], DequantBrut)
	if m != nil {
		m.Normales = a.normales(lods[rang], len(m.Vertices))
	}
	return m
}

// ajouteNiveauxPlante fills a new plant group's coarser levels from niveaux (m.niveauxPlante),
// posed and wound exactly as its finest mesh (posePlanteObjet, the mirror's reversed winding).
func (m *MaillageMonde) ajouteNiveauxPlante(g *GroupePlante, in Instance) {
	if m.niveauxPlante == nil {
		return
	}
	geo, niveaux, ok := m.niveauxPlante(g.Cle)
	if !ok {
		return
	}
	g.GeoNiveau = geo
	g.Niveaux = make([]GroupeMaillage, len(niveaux))
	for j, ms := range niveaux {
		for _, mesh := range ms {
			g.Niveaux[j].ajoute(mesh, posePlanteObjet(in), 0)
		}
		if g.Miroir {
			inverseEnroulement(&g.Niveaux[j])
		}
	}
}

// inverseEnroulement reverses every triangle's winding (a mirrored group, plantes_instanciees.go).
func inverseEnroulement(g *GroupeMaillage) {
	for _, ix := range g.Indices {
		for t := 0; t+2 < len(ix); t += 3 {
			ix[t+1], ix[t+2] = ix[t+2], ix[t+1]
		}
	}
}
