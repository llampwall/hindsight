// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// LOCAL-CHANGE (infinite-theater-3d, onyx): plantes_instanciees.go, the repeated meshes a map draws
// as instances (onyx docs/PERFORMANCE.md section 7.2, "the instanced route"). The plants came first
// (BuildFormat 128); since BuildFormat 133 every repeated mesh goes, whatever its category, and the
// "plant" names (Plante, plante* nodes, extras.levelupPlant) stand for any instanced mesh.
//
// Which meshes: a (rtgo, mesh) that the structure places at least SeuilPlantesInstanciees times,
// and (since BuildFormat 157) one placed fewer times that is heavy: its finest level holds at least
// SeuilTrianglesLourd triangles and it has a coarser level (estLourde), so it gets the distance pick.
// The rtgo `asset category name` is still read, to tell the plants apart (Feuillage): the viewer
// leaves the plants out of its ray index as before, and gives every other instanced mesh its rays.
// The category is the rtgo root's StringID at +0x18C (infinite-library
// mapextractor/internal/himap/lod_census.go AssetCategory, CONFIRMED there against the `atcg`
// 0724cf67 record names); foliage_decorators is murmur3 f5d153f3 (libtool about).
//
// This file names the instanced meshes and builds their instance table (pose as a glTF matrix, the
// instance's `lod Overrides` switch distances, its game identity), and the world collection
// (maillage_monde.go) routes their placements out of `structure`/`decor` into GroupePlante: one
// object-space mesh per (mesh, family, mirror, material list) and its placements.
// glb_plantes.go writes them as instanced nodes, the finest level as the node's mesh and the coarser
// levels as extra meshes (plantes_niveaux.go).
package himap

import (
	"fmt"
	"math"
	"sort"
)

// rtgoOffCategorieAsset is the rtgo root's `asset category name` StringID.
const rtgoOffCategorieAsset = 0x18C

// CategorieFeuillage is the StringID of the asset category `foliage_decorators`.
const CategorieFeuillage uint32 = 0xf5d153f3

// SeuilPlantesInstanciees is the fewest placements a mesh needs to go instanced (7.2 item 1); a
// mesh placed fewer times stays baked into the merged map.
const SeuilPlantesInstanciees = 16

// SeuilTrianglesLourd is the fewest finest-level triangles (per placement) that send a mesh placed
// fewer than SeuilPlantesInstanciees times to the instanced route anyway, when it has a coarser
// level: baked at its finest level it costs the merged map that many triangles at every distance,
// instanced it gets the game's distance pick (onyx docs/PERFORMANCE.md sections 14 and 15; on
// Aquarius such meshes hold about 6.5 M finest triangles of the merged map, libtool lod -rank).
const SeuilTrianglesLourd = 4000

// estLourde is the heavy-mesh rule: a mesh whose finest level holds at least SeuilTrianglesLourd
// triangles and that has a coarser level (resumeNiveaux) goes instanced whatever its count.
func estLourde(fin int, grossier bool) bool {
	return grossier && fin >= SeuilTrianglesLourd
}

// CategorieAsset returns the rtgo root's `asset category name` StringID, 0 when unreadable.
func (a *RuntimeGeoAsset) CategorieAsset() uint32 {
	r, err := a.info.rootBlockIndex()
	if err != nil {
		return 0
	}
	abs, size := a.info.blockAbs(r)
	if abs < 0 || size < rtgoOffCategorieAsset+4 || abs+rtgoOffCategorieAsset+4 > len(a.info.tag) {
		return 0
	}
	return uint32(u32(a.info.tag, abs+rtgoOffCategorieAsset))
}

// ClePlante names one plant mesh: its rtgo tag (GlobalID) and the mesh index in it.
type ClePlante struct {
	RTGO uint32
	Mesh int
}

// InstancePlante is one placement of a plant mesh.
type InstancePlante struct {
	// Matrice is the pose (Instance.LocalToWorld) as a column-major glTF matrix in glTF axes.
	Matrice [16]float32
	// Debuts are the instance's `lod Overrides`: Debuts[k] is where level k starts (scale already
	// in, Debuts[0] = 0). Empty when the instance carries none.
	Debuts []float32
	// SBSP and SBSPIndex name the placement in the game: the sbsp tag and the index in its
	// `instanced geometry instances` block.
	SBSP      uint32
	SBSPIndex int
	// Miroir: the pose turns space inside out (the merged map reverses the winding for it).
	Miroir bool
}

// TablePlantes is every mesh a structure draws as instances, with its placements.
type TablePlantes struct {
	Cles      []ClePlante // sorted by rtgo, then mesh
	Instances map[ClePlante][]InstancePlante
	// Feuillage: the mesh's rtgo is in the asset category foliage_decorators.
	Feuillage map[ClePlante]bool
}

// Total is the number of placements in the table.
func (t TablePlantes) Total() int {
	n := 0
	for _, v := range t.Instances {
		n += len(v)
	}
	return n
}

// Contient says whether an instance of the structure is one of the table's placements (the world
// collection leaves those out of `structure` and `decor`).
func (t TablePlantes) Contient(in Instance) bool {
	_, ok := t.Instances[ClePlante{RTGO: in.RuntimeGeoID(), Mesh: in.MeshIndex}]
	return ok
}

// ChoisitPlantes builds the instanced table of a structure: every (rtgo, mesh) placed at least
// SeuilPlantesInstanciees times, and every one placed fewer times that is heavy (estLourde).
// categorie returns an rtgo's asset category StringID (0 when the tag is unreadable), read once per
// rtgo, for Feuillage. niveaux sums up a mesh's levels (RuntimeGeoAsset.ResumeNiveauxPlante); it is
// asked once per mesh under the count, in rtgo then mesh order, and nil leaves the heavy rule out.
// Skipped like the world collection skips them (ParcourtInstances): placements deleted in editing
// and custom shadow casters.
func ChoisitPlantes(bsp BSPInstances, categorie func(rtgo uint32) uint32, niveaux func(ClePlante) (fin int, grossier bool, ok bool)) TablePlantes {
	parCle := map[ClePlante][]InstancePlante{}
	cats := map[uint32]uint32{}
	for _, in := range bsp.Instances {
		if in.QuickDeleted() || in.ProjecteurOmbre() {
			continue
		}
		id := in.RuntimeGeoID()
		if _, vu := cats[id]; !vu {
			cats[id] = categorie(id)
		}
		k := ClePlante{RTGO: id, Mesh: in.MeshIndex}
		parCle[k] = append(parCle[k], InstancePlante{
			Matrice:   *matriceGLTF(in),
			Debuts:    in.LODOverrides,
			SBSP:      bsp.GlobalID,
			SBSPIndex: in.Index,
			Miroir:    in.miroir(),
		})
	}
	t := TablePlantes{Instances: map[ClePlante][]InstancePlante{}, Feuillage: map[ClePlante]bool{}}
	var rares []ClePlante
	for k, v := range parCle {
		if len(v) < SeuilPlantesInstanciees {
			rares = append(rares, k)
			continue
		}
		t.Cles = append(t.Cles, k)
	}
	if niveaux != nil {
		trieCles(rares) // one rtgo's meshes in a row: the caller can keep its asset open between them
		for _, k := range rares {
			if fin, grossier, ok := niveaux(k); ok && estLourde(fin, grossier) {
				t.Cles = append(t.Cles, k)
			}
		}
	}
	for _, k := range t.Cles {
		t.Instances[k] = parCle[k]
		t.Feuillage[k] = cats[k.RTGO] == CategorieFeuillage
	}
	trieCles(t.Cles)
	return t
}

// trieCles sorts keys by rtgo, then mesh.
func trieCles(c []ClePlante) {
	sort.Slice(c, func(i, j int) bool {
		if c[i].RTGO != c[j].RTGO {
			return c[i].RTGO < c[j].RTGO
		}
		return c[i].Mesh < c[j].Mesh
	})
}

// GroupePlante is one mesh drawn as instances: its finest level in object space (Halo axes,
// material GlobalIDs of the placements' material list) and its placements. Placements are split by
// family (structure or decor, as the merged map would have put them), by mirror (a mirrored group's
// winding is reversed in object space, so the placement's own mirror turns it back to the merged
// map's world winding) and by material list.
type GroupePlante struct {
	Cle       ClePlante
	Decor     bool
	Miroir    bool
	Feuillage bool // a plant (foliage_decorators): left out of the viewer's ray index
	Maillage  GroupeMaillage
	Instances []InstancePlante
	// GeoNiveau[k] is the geometry level k draws (0: Maillage, j >= 1: Niveaux[j-1], -1: nothing);
	// Niveaux are the coarser record sets in object space (plantes_niveaux.go). Empty when the
	// mesh's levels are unknown: the viewer then draws Maillage at every distance.
	GeoNiveau []int
	Niveaux   []GroupeMaillage
	// poses are the placements themselves, for the merged map's probe choice (glb_plantes.go).
	poses []Instance
}

// posePlanteObjet is the identity pose with the placement's material list: the mesh as the rtgo
// holds it.
func posePlanteObjet(in Instance) Instance {
	inf := math.Inf(1)
	return Instance{Scale: [3]float64{1, 1, 1}, Forward: [3]float64{1, 0, 0}, Left: [3]float64{0, 1, 0},
		Up: [3]float64{0, 0, 1}, AABBMin: [3]float64{-inf, -inf, -inf}, AABBMax: [3]float64{inf, inf, inf},
		Materiaux: in.Materiaux, MeshIndex: in.MeshIndex}
}

// toutDansBoite says whether every vertex of m placed by in lies inside the placement's world box
// widened by marge: then the merged map keeps every triangle (GroupeMaillage.ajoute), and the
// instance draws exactly what it baked. A placement that would lose triangles stays baked.
func toutDansBoite(m *Mesh, in Instance, marge float64) bool {
	lo := [3]float64{in.AABBMin[0] - marge, in.AABBMin[1] - marge, in.AABBMin[2] - marge}
	hi := [3]float64{in.AABBMax[0] + marge, in.AABBMax[1] + marge, in.AABBMax[2] + marge}
	for _, s := range m.Vertices {
		if !dansBoite(in.LocalToWorld(s), lo, hi) {
			return false
		}
	}
	return true
}

// ajoutePlante adds one placement of an instanced mesh (sbsp: the placing structure's GlobalID).
func (m *MaillageMonde) ajoutePlante(mesh *Mesh, in Instance, estDecor, feuillage bool, sbsp uint32) {
	cle := ClePlante{RTGO: in.RuntimeGeoID(), Mesh: in.MeshIndex}
	miroir := in.miroir()
	k := fmt.Sprintf("%08x/%d/%t/%t/%v", cle.RTGO, cle.Mesh, estDecor, miroir, in.Materiaux)
	if m.indexPlantes == nil {
		m.indexPlantes = map[string]int{}
	}
	i, ok := m.indexPlantes[k]
	if !ok {
		g := GroupePlante{Cle: cle, Decor: estDecor, Miroir: miroir, Feuillage: feuillage}
		g.Maillage.ajoute(mesh, posePlanteObjet(in), 0)
		if miroir {
			inverseEnroulement(&g.Maillage)
		}
		m.ajouteNiveauxPlante(&g, in)
		i = len(m.Plantes)
		m.indexPlantes[k] = i
		m.Plantes = append(m.Plantes, g)
	}
	g := &m.Plantes[i]
	g.Maillage.Instances++
	g.poses = append(g.poses, in)
	g.Instances = append(g.Instances, InstancePlante{Matrice: *matriceGLTF(in), Debuts: in.LODOverrides,
		SBSP: sbsp, SBSPIndex: in.Index, Miroir: miroir})
}

// TrianglesPlantes is the number of triangles the instanced placements draw (what left the merge).
func (m *MaillageMonde) TrianglesPlantes() int {
	n := 0
	for i := range m.Plantes {
		n += m.Plantes[i].Maillage.Triangles() * len(m.Plantes[i].Instances)
	}
	return n
}

// routePlante takes a placement of the table out of the merge (true) when the game draws it on
// screen and every vertex stays inside its world box; otherwise the caller bakes it as before.
func (m *MaillageMonde) routePlante(t TablePlantes, mesh *Mesh, in Instance, estDecor, horsPasse bool, sbsp uint32) bool {
	if horsPasse || !t.Contient(in) {
		return false
	}
	pi := m.assombrit(in)
	if !toutDansBoite(mesh, pi, MargeBornageInstance) {
		return false
	}
	m.ajoutePlante(mesh, pi, estDecor, t.Feuillage[ClePlante{RTGO: in.RuntimeGeoID(), Mesh: in.MeshIndex}], sbsp)
	return true
}

// groupesPlantes returns every geometry the instanced groups write (each finest mesh and its coarser
// levels), for the passes that drop materials from every group (proxy_atlas.go, decal.go).
func (m *MaillageMonde) groupesPlantes() []*GroupeMaillage {
	var out []*GroupeMaillage
	for i := range m.Plantes {
		out = append(out, &m.Plantes[i].Maillage)
		for j := range m.Plantes[i].Niveaux {
			out = append(out, &m.Plantes[i].Niveaux[j])
		}
	}
	return out
}
