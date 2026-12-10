// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

// dropwall_gamefiles_test.go — the deployed Drop Wall's model and shield material, read from the
// installed game into the library entry the view draws. Run inside
// scripts\gamefiles-slot.ps1 take/give, one at a time.

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

func TestDropWallFromGame(t *testing.T) {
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
	dir := t.TempDir()

	dw, err := readDropWall(context.Background(), a, root, module, dir, nil)
	if err != nil || dw == nil {
		t.Fatalf("drop wall: %+v, %v", dw, err)
	}
	// libtool material 7f25ce10 -shader: radius 1.5, pattern transform (10, 5).
	if dw.Scalars["radius"] != 1.5 {
		t.Errorf("radius %v, want 1.5", dw.Scalars["radius"])
	}
	if p, ok := dw.Textures["base_pattern_texture"]; !ok || p.Transform[0] != 10 || p.Transform[1] != 5 {
		t.Errorf("base pattern %+v", p)
	}
	t.Logf("textures %d anims %+v", len(dw.Textures), dw.Anims)

	raw, err := os.ReadFile(filepath.Join(dir, FileOf(dw.Model)))
	if err != nil {
		t.Fatal(err)
	}
	n := binary.LittleEndian.Uint32(raw[12:])
	var doc struct {
		Meshes []struct {
			Primitives []struct {
				Attributes map[string]int `json:"attributes"`
				Material   *int           `json:"material"`
			} `json:"primitives"`
		} `json:"meshes"`
		Materials []struct {
			Name   string         `json:"name"`
			Extras map[string]any `json:"extras"`
		} `json:"materials"`
		Accessors []struct {
			Min []float64 `json:"min"`
			Max []float64 `json:"max"`
		} `json:"accessors"`
	}
	if err := json.Unmarshal(raw[20:20+n], &doc); err != nil {
		t.Fatal(err)
	}
	if len(doc.Meshes) == 0 {
		t.Fatal("no meshes")
	}
	for i, m := range doc.Meshes {
		for _, p := range m.Primitives {
			name := ""
			if p.Material != nil {
				name = doc.Materials[*p.Material].Name
			}
			pos := doc.Accessors[p.Attributes["POSITION"]]
			_, uv1 := p.Attributes["TEXCOORD_1"]
			t.Logf("mesh %d material %q uv1 %v min %v max %v", i, name, uv1, pos.Min, pos.Max)
		}
	}
}
