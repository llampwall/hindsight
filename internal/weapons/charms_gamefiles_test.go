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

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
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
	ci := readCharms(context.Background(), a, root, module, dir, data, []string{"2b1824d5"}, nil)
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
