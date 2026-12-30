// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

// charms_gamefiles_test.go — a stored match's equipped charm, read from the installed game into
// the charm GLB and the weapon's "charm" marker frame the view hangs it at. Run inside
// gamefiles-slot.ps1 take/give, one at a time.

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"testing"

	"github.com/JGtm/halo-infinite-files-reader/mapvar"
	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/JGtm/halo-infinite-map-images/library"

	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
)

func TestCharmsFromGame(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	module := filepath.Join(root, "pc", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module")
	if _, err := os.Stat(module); err != nil {
		t.Skip(err)
	}
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Close() }()

	// One stored match whose player equips "War Hero" (201-201-382c5bbe, TagId 42cdacc0) on the BR.
	data := t.TempDir()
	write := func(rel, body string) {
		p := filepath.Join(data, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("matches/m1/customization/1.json", `{"WeaponCores":{"WeaponCores":[{"CoreId":"br","CoreType":"WeaponBR","Themes":[
		{"IsEquipped":true,"ThemePath":"t.json","WeaponCharmPath":"Inventory/Weapon/Charms/201-201-382c5bbe.json"}]}]}}`)
	write("gamecms/inventory/weapon/charms/201-201-382c5bbe.json", `{"TagId":1120775360,"CommonData":{"Type":"WeaponCharm"}}`)

	dir := t.TempDir()
	paths, err := himap.GeometrySearchPathMonde(root, module)
	if err != nil {
		t.Fatal(err)
	}
	gm, err := library.OpenModules(paths...)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gm.Close() }()
	b := &libraryBuild{modelWriter: modelWriter{a: a, dir: dir}, dataDir: data, paths: paths, gm: gm, announce: func(string) {}, idx: &Index{WeapKeys: []string{"2b1824d5"}}}
	if err := b.round(t.Context(), "Charms", b.charmPasses(t.Context()), &Result{}); err != nil {
		t.Fatal(err)
	}
	ci := b.idx.Charms
	model := ci.Models["42cdacc0"]
	if model == "" {
		t.Fatalf("War Hero not built: %+v", ci)
	}
	glb, err := os.ReadFile(filepath.Join(dir, model+".glb"))
	if err != nil {
		t.Fatalf("charm GLB: %v", err)
	}
	// The War Hero's mode 1d08c5bb is skinned over root, link and charm (libtool tag): the GLB keeps them.
	var doc struct {
		Skins []struct {
			Joints []int `json:"joints"`
		} `json:"skins"`
		Nodes []struct {
			Name        string    `json:"name"`
			Translation []float64 `json:"translation"`
		} `json:"nodes"`
	}
	jl := binary.LittleEndian.Uint32(glb[12:])
	if err := json.Unmarshal(glb[20:20+jl], &doc); err != nil {
		t.Fatal(err)
	}
	if len(doc.Skins) != 1 || len(doc.Skins[0].Joints) != 3 {
		t.Fatalf("charm GLB not skinned over 3 bones: %+v", doc.Skins)
	}
	for _, j := range doc.Skins[0].Joints {
		t.Logf("bone %q translation %v", doc.Nodes[j].Name, doc.Nodes[j].Translation)
	}
	t.Logf("charm model %s, markers %+v", model, ci.Markers)
}

// TestCharmCollisionFromGame: the War Hero charm (bloc c19bbd36) reads its phmo 60512f87's gun
// proxy hull and charm sphere as libtool phmo 60512f87 prints them (15 vertices, 17 planes,
// convex radius 0.0072589, sphere radius 0.008, pair {3, 0}).
func TestCharmCollisionFromGame(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	module := filepath.Join(root, "pc", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module")
	if _, err := os.Stat(module); err != nil {
		t.Skip(err)
	}
	paths, err := himap.GeometrySearchPathMonde(root, module)
	if err != nil {
		t.Fatal(err)
	}
	gm, err := library.OpenModules(paths...)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gm.Close() }()
	c, err := gm.ObjectChain(0xc19bbd36, "bloc")
	if err != nil {
		t.Fatal(err)
	}
	if id := gm.ModelPhysics(c.Model); id != 0x60512f87 {
		t.Fatalf("hlmt %08x physics %08x, want 60512f87", c.Model, id)
	}
	cc, ok := charmCollision(context.Background(), gm, 0xc19bbd36)
	if !ok {
		t.Fatal("no collision")
	}
	t.Logf("hull node %d r %.7f %d vertices %d planes; sphere node %d c %v r %.4f; pair %v",
		cc.HullNode, cc.HullRadius, len(cc.Vertices), len(cc.Planes), cc.SphereNode, cc.SphereCenter, cc.SphereRadius, cc.Pair)
	if len(cc.Vertices) != 15 || len(cc.Planes) != 17 || math.Abs(cc.HullRadius-0.0072589) > 1e-6 ||
		math.Abs(cc.SphereRadius-0.008) > 1e-6 || !cc.Pair || cc.HullNode != 0 || cc.SphereNode != 2 {
		t.Fatalf("collision %+v", cc)
	}
}

// TestOpaqueCharmKeepsItsSurface: the energy sword charm "Slice of Strife" (bloc ab4d9fad) draws its
// whole hilt, chain and blade. Its two shaders (41bbd6ad, 9d1387c5) name their color map as a foliage
// shader names its leaf atlas, but never clip; its color map's alpha is near 0 over the hilt and chain,
// so the leaf atlas rule left nothing of them and a sliver of the blade.
func TestOpaqueCharmKeepsItsSurface(t *testing.T) {
	const bloc = 0xab4d9fad
	parts := map[uint32]string{0x7c04c7a0: "hilt and chain", 0xb3d0f253: "blade"}
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	module := filepath.Join(root, "pc", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module")
	if _, err := os.Stat(module); err != nil {
		t.Skip(err)
	}
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Close() }()
	paths, err := himap.GeometrySearchPathMonde(root, module)
	if err != nil {
		t.Fatal(err)
	}
	gm, err := library.OpenModules(paths...)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gm.Close() }()
	// What tells them apart in the game's own shader tables: a leaf shader declares a clip threshold.
	ix, done, err := openIndex(t.Context(), paths...)
	if err != nil {
		t.Fatal(err)
	}
	defer done()
	clip := uint32(mapvar.LabelHash("ac_threshold"))
	for shader, want := range map[uint32]bool{0x4fd62060: true, 0x669c3e5e: true, 0x41bbd6ad: false, 0x9d1387c5: false, 0xc1505561: false} {
		raw, err := ix.Extract(shader)
		if err != nil {
			t.Errorf("shader %08x: %v", shader, err)
			continue
		}
		params, err := himap.LitParametresShader(raw)
		if err != nil {
			t.Errorf("shader %08x: %v", shader, err)
			continue
		}
		_, got := params[clip]
		_, atlas := params[0xca775400]
		t.Logf("shader %08x: %d parameters, declares a clip threshold %v, names a leaf atlas %v", shader, len(params), got, atlas)
		if got != want {
			t.Errorf("shader %08x declares a clip threshold: %v, want %v", shader, got, want)
		}
	}
	c, err := gm.ObjectChain(bloc, "bloc")
	if err != nil {
		t.Fatal(err)
	}
	m, _, err := a.ObjetMonte(t.Context(), himap.ModeleMonte{Hlmt: c.Model, Mode: c.RenderModel, Variante: c.Variant}, nil)
	if err != nil {
		t.Fatal(err)
	}
	for id, name := range parts {
		if len(m.Structure.Indices[id]) == 0 {
			t.Fatalf("%s: no triangles of material %08x", name, id)
		}
		kept := cutKeeps(m, id)
		t.Logf("%s (material %08x, shader %08x): %.1f%% of its surface is drawn", name, id, m.Materiaux[id].Shader, 100*kept)
		if kept < 0.999 {
			t.Errorf("%s: only %.1f%% of its surface is drawn", name, 100*kept)
		}
	}

	dir := t.TempDir()
	if _, err := buildCharmModel(t.Context(), a, gm, weaponicons.CharmObject{Bloc: bloc}, dir); err != nil {
		t.Fatal(err)
	}
	glb, err := os.ReadFile(filepath.Join(dir, AttachmentKey(bloc)+".glb"))
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Materials []struct {
			Name      string `json:"name"`
			AlphaMode string `json:"alphaMode"`
		} `json:"materials"`
	}
	if err := json.Unmarshal(glb[20:20+binary.LittleEndian.Uint32(glb[12:])], &doc); err != nil {
		t.Fatal(err)
	}
	if len(doc.Materials) != len(parts) {
		t.Errorf("%d materials in the GLB, want %d", len(doc.Materials), len(parts))
	}
	for _, mat := range doc.Materials {
		t.Logf("GLB material %s alphaMode %q", mat.Name, mat.AlphaMode)
		if mat.AlphaMode == "MASK" || mat.AlphaMode == "BLEND" {
			t.Errorf("GLB material %s goes out %s, want opaque", mat.Name, mat.AlphaMode)
		}
	}
}

// cutKeeps is the share of material id's surface its cutout leaves: each triangle's area, by the
// part of it (center and three points toward its corners) whose cut texture alpha reaches the
// threshold. 1 without a cut.
func cutKeeps(m *himap.MaillageMonde, id uint32) float64 {
	cut := m.Materiaux[id].Decoupe
	if cut == nil {
		return 1
	}
	tex, ok := m.Masques[cut.Bitmap]
	if !ok || tex.Image == nil || tex.Monocanal {
		return 1
	}
	g, img := &m.Structure, tex.Image
	w, h := img.Bounds().Dx(), img.Bounds().Dy()
	texel := func(v float64, n int) int { return min(int((v-math.Floor(v))*float64(n)), n-1) }
	var area, kept float64
	for ix := g.Indices[id]; len(ix) >= 3; ix = ix[3:] {
		var p [3][3]float64
		var uv [3][2]float64
		for k := range 3 {
			for j := range 3 {
				p[k][j] = float64(g.Sommets[3*int(ix[k])+j])
			}
			for j := range 2 {
				uv[k][j] = float64(g.UV[0][2*int(ix[k])+j])
			}
		}
		var e, f [3]float64
		for j := range 3 {
			e[j], f[j] = p[1][j]-p[0][j], p[2][j]-p[0][j]
		}
		s := math.Hypot(math.Hypot(e[1]*f[2]-e[2]*f[1], e[2]*f[0]-e[0]*f[2]), e[0]*f[1]-e[1]*f[0]) / 2
		in := 0
		points := [][3]float64{{1. / 3, 1. / 3, 1. / 3}, {.6, .2, .2}, {.2, .6, .2}, {.2, .2, .6}}
		for _, b := range points {
			u := b[0]*uv[0][0] + b[1]*uv[1][0] + b[2]*uv[2][0]
			v := b[0]*uv[0][1] + b[1]*uv[1][1] + b[2]*uv[2][1]
			if float32(img.NRGBAAt(texel(u, w), texel(v, h)).A)/255 >= cut.Seuil {
				in++
			}
		}
		area += s
		kept += s * float64(in) / float64(len(points))
	}
	if area == 0 {
		return 0
	}
	return kept / area
}
