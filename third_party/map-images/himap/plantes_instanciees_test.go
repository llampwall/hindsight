// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// LOCAL-CHANGE (infinite-theater-3d, onyx): tests for plantes_instanciees.go.
package himap

import (
	"encoding/binary"
	"math"
	"testing"
)

func instancePlanteTest(rtgo uint32, mesh, index int) Instance {
	in := Instance{Index: index, MeshIndex: mesh, Scale: [3]float64{1, 1, 1},
		Forward: [3]float64{1, 0, 0}, Left: [3]float64{0, 1, 0}, Up: [3]float64{0, 0, 1}}
	binary.LittleEndian.PutUint32(in.MeshRef[refOffGlobalID:], rtgo)
	return in
}

func TestChoisitPlantesSeuilEtCategorie(t *testing.T) {
	const plante, mur, rare = 0x5ce3f978, 0x386fcb20, 0x78fa0598
	bsp := BSPInstances{GlobalID: 0x9ef5277f}
	for i := 0; i < SeuilPlantesInstanciees; i++ { // mesh 1: exactly the threshold, kept
		bsp.Instances = append(bsp.Instances, instancePlanteTest(plante, 1, len(bsp.Instances)))
	}
	for i := 0; i < SeuilPlantesInstanciees-1; i++ { // mesh 2: one short, stays baked
		bsp.Instances = append(bsp.Instances, instancePlanteTest(plante, 2, len(bsp.Instances)))
	}
	for i := 0; i < 40; i++ { // not foliage, placed 40 times: instanced too (BuildFormat 133)
		bsp.Instances = append(bsp.Instances, instancePlanteTest(mur, 0, len(bsp.Instances)))
	}
	for i := 0; i < 10; i++ { // not foliage, placed 10 times: stays baked
		bsp.Instances = append(bsp.Instances, instancePlanteTest(rare, 1, len(bsp.Instances)))
	}
	supprimee := instancePlanteTest(plante, 1, len(bsp.Instances))
	supprimee.Flags2 = FlagQuickDeleted
	bsp.Instances = append(bsp.Instances, supprimee)

	lus := map[uint32]int{}
	tab := ChoisitPlantes(bsp, func(id uint32) uint32 {
		lus[id]++
		if id == plante {
			return CategorieFeuillage
		}
		return 0x12345678
	}, nil)
	cleMur, clePlante := ClePlante{RTGO: mur, Mesh: 0}, ClePlante{RTGO: plante, Mesh: 1}
	if len(tab.Cles) != 2 || tab.Cles[0] != cleMur || tab.Cles[1] != clePlante {
		t.Fatalf("keys %v, want %08x/0 and %08x/1", tab.Cles, mur, plante)
	}
	if tab.Total() != SeuilPlantesInstanciees+40 {
		t.Fatalf("total %d, want %d (deleted placement skipped)", tab.Total(), SeuilPlantesInstanciees+40)
	}
	if !tab.Feuillage[clePlante] || tab.Feuillage[cleMur] {
		t.Fatalf("foliage %v, want only the plant", tab.Feuillage)
	}
	if lus[plante] != 1 || lus[mur] != 1 || lus[rare] != 1 {
		t.Fatalf("category read %v, want once per rtgo", lus)
	}
	if !tab.Contient(bsp.Instances[0]) || tab.Contient(bsp.Instances[SeuilPlantesInstanciees]) {
		t.Fatal("Contient disagrees with the table")
	}
	if got := tab.Instances[clePlante][3]; got.SBSP != 0x9ef5277f || got.SBSPIndex != 3 {
		t.Fatalf("identity %08x/%d, want 9ef5277f/3", got.SBSP, got.SBSPIndex)
	}
}

// TestChoisitPlantesLourdes: a mesh placed fewer than 16 times goes instanced when its finest level
// holds SeuilTrianglesLourd+ triangles and it has a coarser level; a light one, one with no coarser
// level and one whose levels are unreadable stay baked; the 16+ rule is unchanged.
func TestChoisitPlantesLourdes(t *testing.T) {
	const lourd, leger, plat, illisible, mur = 0x78fa0598, 0x11111111, 0x22222222, 0x33333333, 0x386fcb20
	bsp := BSPInstances{GlobalID: 0x9ef5277f}
	place := func(rtgo uint32, n int) {
		for i := 0; i < n; i++ {
			bsp.Instances = append(bsp.Instances, instancePlanteTest(rtgo, 1, len(bsp.Instances)))
		}
	}
	place(lourd, 10)
	place(leger, 10)
	place(plat, 10)
	place(illisible, 10)
	place(mur, SeuilPlantesInstanciees)
	type resume struct {
		fin          int
		grossier, ok bool
	}
	resumes := map[uint32]resume{
		lourd:     {22200, true, true},
		leger:     {SeuilTrianglesLourd - 1, true, true},
		plat:      {23336, false, true},
		illisible: {0, false, false},
		mur:       {10, false, true},
	}
	var demandes []ClePlante
	tab := ChoisitPlantes(bsp, func(uint32) uint32 { return 0 }, func(c ClePlante) (int, bool, bool) {
		demandes = append(demandes, c)
		r := resumes[c.RTGO]
		return r.fin, r.grossier, r.ok
	})
	want := []ClePlante{{RTGO: leger}, {RTGO: plat}, {RTGO: illisible}, {RTGO: mur}, {RTGO: lourd}}
	for i := range want {
		want[i].Mesh = 1
	}
	if len(demandes) != 4 || demandes[0] != want[0] || demandes[1] != want[1] || demandes[2] != want[2] || demandes[3] != want[4] {
		t.Fatalf("asked %v, want the four meshes under the count in rtgo order", demandes)
	}
	cleLourd, cleMur := ClePlante{RTGO: lourd, Mesh: 1}, ClePlante{RTGO: mur, Mesh: 1}
	if len(tab.Cles) != 2 || tab.Cles[0] != cleMur || tab.Cles[1] != cleLourd {
		t.Fatalf("keys %v, want %v and %v", tab.Cles, cleMur, cleLourd)
	}
	if len(tab.Instances[cleLourd]) != 10 || tab.Total() != 10+SeuilPlantesInstanciees {
		t.Fatalf("heavy placements %d, total %d", len(tab.Instances[cleLourd]), tab.Total())
	}
}

// TestResumeNiveaux: today's record's triangles and whether a level draws fewer (a coarser set, or
// nothing); a mesh whose every level draws today's record has no coarser level.
func TestResumeNiveaux(t *testing.T) {
	cas := []struct {
		flags    []uint16
		tris     []int
		choisi   int
		fin      int
		grossier bool
	}{
		{[]uint16{0b001, 0b010, 0b100}, []int{22200, 5000, 392}, 0, 22200, true}, // three ranked levels
		{[]uint16{0b111}, []int{20000}, 0, 20000, false},                         // one record serves every level
		{[]uint16{0b001}, []int{20000}, 0, 20000, false},                         // a single level
		{[]uint16{0b011, 0b000}, []int{9000, 100}, 0, 9000, false},               // the other record serves no level
		{[]uint16{0b001, 0b100}, []int{9000, 300}, 0, 9000, true},                // level 1 draws nothing
	}
	for i, c := range cas {
		fin, grossier := resumeNiveaux(c.flags, c.tris, c.choisi)
		if fin != c.fin || grossier != c.grossier {
			t.Errorf("case %d: (%d, %v), want (%d, %v)", i, fin, grossier, c.fin, c.grossier)
		}
	}
}

// The instance matrix must place a vertex where the merged map bakes it: LocalToWorld, then the
// glTF axes (x, z, -y).
func TestChoisitPlantesMatriceCommeLaCuisson(t *testing.T) {
	in := instancePlanteTest(0x1406c289, 1, 0)
	s, c := math.Sincos(0.7)
	in.Forward, in.Left = [3]float64{c, s, 0}, [3]float64{-s, c, 0}
	in.Scale = [3]float64{1.3, 1.3, 1.3}
	in.Position = [3]float64{10, -4, 2.5}
	in.LODOverrides = []float32{0, 3.5, 9}
	bsp := BSPInstances{}
	for i := 0; i < SeuilPlantesInstanciees; i++ {
		bsp.Instances = append(bsp.Instances, in)
	}
	tab := ChoisitPlantes(bsp, func(uint32) uint32 { return CategorieFeuillage }, nil)
	p := tab.Instances[tab.Cles[0]][0]
	if len(p.Debuts) != 3 || p.Debuts[1] != 3.5 {
		t.Fatalf("lod starts %v", p.Debuts)
	}
	local := [3]float64{0.4, -1.2, 2}
	w := in.LocalToWorld(local)
	want := [3]float64{w[0], w[2], -w[1]}
	lg := [3]float64{local[0], local[2], -local[1]} // the object-space vertex in glTF axes
	m := p.Matrice
	for r := 0; r < 3; r++ {
		got := float64(m[r])*lg[0] + float64(m[4+r])*lg[1] + float64(m[8+r])*lg[2] + float64(m[12+r])
		if math.Abs(got-want[r]) > 1e-4 {
			t.Fatalf("row %d: %v, want %v", r, got, want[r])
		}
	}
}

func meshPlanteTest() *Mesh {
	return &Mesh{Vertices: [][3]float64{{0, 0, 0}, {1, 0, 0}, {0, 2, 0.5}}, Triangles: [][3]int{{0, 1, 2}},
		Parts: []PartMaillage{{Materiau: 0, Debut: 0, Compte: 1}}}
}

func posePlanteTest(rtgo uint32, index int, miroir bool) Instance {
	in := instancePlanteTest(rtgo, 1, index)
	c, s := math.Cos(0.7), math.Sin(0.7)
	in.Forward, in.Left, in.Up = [3]float64{c, s, 0}, [3]float64{-s, c, 0}, [3]float64{0, 0, 1}
	in.Scale = [3]float64{1.5, 1.5, 1.5}
	if miroir {
		in.Scale[1] = -1.5
	}
	in.Position = [3]float64{10, -4, 3}
	in.AABBMin, in.AABBMax = [3]float64{-100, -100, -100}, [3]float64{100, 100, 100}
	in.Materiaux = []uint32{0xabc}
	return in
}

// TestRoutePlanteQuitteLaFusion: a table placement leaves the merge, and its instance (object-space
// mesh placed by the written TRS) draws the merged map's world vertices with the same winding, for a
// plain and a mirrored pose.
func TestRoutePlanteQuitteLaFusion(t *testing.T) {
	const plante, mur = 0x5ce3f978, 0x386fcb20
	tab := TablePlantes{Instances: map[ClePlante][]InstancePlante{{RTGO: plante, Mesh: 1}: nil}}
	mesh := meshPlanteTest()
	m := &MaillageMonde{}
	for i, miroir := range []bool{false, true} {
		if !m.routePlante(tab, mesh, posePlanteTest(plante, i, miroir), false, false, 0x9ef5277f) {
			t.Fatalf("placement %d stayed in the merge", i)
		}
	}
	if m.routePlante(tab, mesh, posePlanteTest(mur, 2, false), false, false, 0) {
		t.Fatal("a mesh outside the table left the merge")
	}
	if m.routePlante(tab, mesh, posePlanteTest(plante, 3, false), false, true, 0) {
		t.Fatal("a placement the game does not draw on screen left the merge")
	}
	if m.Structure.Triangles() != 0 || len(m.Plantes) != 2 || m.TrianglesPlantes() != 2 {
		t.Fatalf("structure %d triangles, %d plant groups, %d plant triangles; want 0, 2, 2",
			m.Structure.Triangles(), len(m.Plantes), m.TrianglesPlantes())
	}
	gltf := func(v [3]float64) [3]float64 { return [3]float64{v[0], v[2], -v[1]} }
	for _, p := range m.Plantes {
		if len(p.Instances) != 1 || p.Instances[0].SBSP != 0x9ef5277f {
			t.Fatalf("group %+v: want one placement of sbsp 9ef5277f", p.Cle)
		}
		var baked GroupeMaillage
		baked.ajoute(mesh, p.poses[0], MargeBornageInstance)
		tr, q, s := trsPlante(p.Instances[0].Matrice)
		place := func(o [3]float64) [3]float64 {
			v := [3]float64{o[0] * float64(s[0]), o[1] * float64(s[1]), o[2] * float64(s[2])}
			qv := [3]float64{float64(q[0]), float64(q[1]), float64(q[2])}
			w := float64(q[3])
			c1 := [3]float64{qv[1]*v[2] - qv[2]*v[1] + w*v[0], qv[2]*v[0] - qv[0]*v[2] + w*v[1], qv[0]*v[1] - qv[1]*v[0] + w*v[2]}
			c2 := [3]float64{qv[1]*c1[2] - qv[2]*c1[1], qv[2]*c1[0] - qv[0]*c1[2], qv[0]*c1[1] - qv[1]*c1[0]}
			return [3]float64{v[0] + 2*c2[0] + float64(tr[0]), v[1] + 2*c2[1] + float64(tr[1]), v[2] + 2*c2[2] + float64(tr[2])}
		}
		pi, bi := p.Maillage.Indices[0xabc], baked.Indices[0xabc]
		if len(pi) != 3 || len(bi) != 3 {
			t.Fatalf("indices %v / %v", pi, bi)
		}
		for k := 0; k < 3; k++ {
			o := int(pi[k]) * 3
			got := place(gltf([3]float64{float64(p.Maillage.Sommets[o]), float64(p.Maillage.Sommets[o+1]), float64(p.Maillage.Sommets[o+2])}))
			b := int(bi[k]) * 3
			want := gltf([3]float64{float64(baked.Sommets[b]), float64(baked.Sommets[b+1]), float64(baked.Sommets[b+2])})
			for a := 0; a < 3; a++ {
				if math.Abs(got[a]-want[a]) > 1e-4 {
					t.Fatalf("mirror %v corner %d: instance %v, merged %v", p.Miroir, k, got, want)
				}
			}
		}
	}
}

// TestPassesCountInstancedGroups: the native texture choice counts an instanced group once per
// placement at its area factor, and the proxy-shell removal reaches its finest mesh and its levels.
func TestPassesCountInstancedGroups(t *testing.T) {
	const mur = 0x386fcb20
	tab := TablePlantes{Instances: map[ClePlante][]InstancePlante{{RTGO: mur, Mesh: 1}: nil}}
	m := &MaillageMonde{}
	for i := 0; i < 2; i++ { // two placements of one group, scale 1.5
		if !m.routePlante(tab, meshPlanteTest(), posePlanteTest(mur, i, false), false, false, 0) {
			t.Fatal("placement stayed in the merge")
		}
	}
	if len(m.Plantes) != 1 || m.Plantes[0].Feuillage {
		t.Fatalf("groups %d (foliage %v), want one non-foliage group", len(m.Plantes), len(m.Plantes) > 0 && m.Plantes[0].Feuillage)
	}
	one, _ := airesMateriau([]*GroupeMaillage{&m.Plantes[0].Maillage}, 0xabc, 0)
	got, _ := m.airesPlantes(0xabc, 0)
	if want := one * 2 * 2.25; one <= 0 || math.Abs(got-want) > 1e-9 {
		t.Fatalf("instanced world area %v, want %v (2 placements x 1.5^2)", got, want)
	}
	m.Plantes[0].Niveaux = []GroupeMaillage{{Indices: map[uint32][]uint32{0xabc: {0, 1, 2}}}}
	m.Materiaux = map[uint32]Materiau{0xabc: {Shader: shaderProxyAtlas}}
	if n := m.retireProxysAtlas(); n != 2 || len(m.Plantes[0].Maillage.Indices) != 0 || len(m.Plantes[0].Niveaux[0].Indices) != 0 {
		t.Fatalf("removed %d triangles, left %v / %v; want 2 and none", n, m.Plantes[0].Maillage.Indices, m.Plantes[0].Niveaux[0].Indices)
	}
}

// TestAjoutePlantesNoeudInstancie: a plant group becomes one instanced node with its table in the extras.
func TestAjoutePlantesNoeudInstancie(t *testing.T) {
	tab := TablePlantes{Instances: map[ClePlante][]InstancePlante{{RTGO: 0x5ce3f978, Mesh: 1}: nil}}
	m := &MaillageMonde{}
	for i := 0; i < 3; i++ {
		in := posePlanteTest(0x5ce3f978, i, false)
		in.LODOverrides = []float32{0, 20, 60}
		m.routePlante(tab, meshPlanteTest(), in, true, false, 7)
	}
	doc := &gltfDoc{}
	ajoutePlantes(doc, &tamponGLB{}, m.Plantes, nil, func(uint32, int) int { return 0 })
	if len(doc.Nodes) != 1 || doc.Nodes[0].Name != NoeudPlanteDecorPrefixe || doc.Nodes[0].Extensions[extInstancing] == nil {
		t.Fatalf("nodes %+v", doc.Nodes)
	}
	ex := doc.Nodes[0].Extras["levelupPlant"].(map[string]any)
	if st := ex["starts"].([][]float32); len(st) != 3 || st[2][2] != 60 {
		t.Fatalf("starts %v", st)
	}
	if f, ok := ex["foliage"].(bool); !ok || f {
		t.Fatalf("foliage %v, want false (the table names no plant)", ex["foliage"])
	}
	if len(doc.ExtUsed) != 1 {
		t.Fatalf("extensionsUsed %v", doc.ExtUsed)
	}
}
