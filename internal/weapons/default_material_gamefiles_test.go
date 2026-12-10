// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

import (
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestDefaultMaterialImpactSlotFromGame pins the impact a material effects table names when its
// slots disagree on the default material: the Vestige Carbine's foot 7a02ddde names 6e5416f7 in
// slot 15 (the impact, footSlotDetonation) and the bounce scuff 75e80f36 in slots 19, 24 and 25.
// The weapon was dropped from the shot table ("default material: effects 6e5416f7 and 75e80f36"),
// so the view drew its shots with the stand-in muzzle light.
func TestDefaultMaterialImpactSlotFromGame(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	paths, err := himap.GeometrySearchPathMonde(root, filepath.Join(root, "pc", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module"))
	if err != nil {
		t.Fatal(err)
	}
	ix, err := himap.NewModuleIndex(paths...)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ix.Close() })
	raw, err := ix.Extract(0x7a02ddde)
	if err != nil {
		t.Fatal(err)
	}
	id, err := readDefaultMaterialEffect(raw)
	if err != nil {
		t.Fatal(err)
	}
	if id != 0x6e5416f7 {
		t.Errorf("impact %08x, 6e5416f7 expected", id)
	}
}
