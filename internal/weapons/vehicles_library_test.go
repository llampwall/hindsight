// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"testing"
)

// The weapon build makes no vehicle (they are their own job, BuildVehicles), and tailSteps counts
// every step it announces after the weapon models.
func TestWeaponsBuildExcludesVehicles(t *testing.T) {
	f, err := parser.ParseFile(token.NewFileSet(), "library.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	found, steps := false, 0
	for _, d := range f.Decls {
		fn, ok := d.(*ast.FuncDecl)
		if !ok || (fn.Name.Name != "Build" && fn.Name.Name != "readTagFields") {
			continue
		}
		found = found || fn.Name.Name == "Build"
		ast.Inspect(fn.Body, func(n ast.Node) bool {
			if c, ok := n.(*ast.CallExpr); ok {
				if id, ok := c.Fun.(*ast.Ident); ok && (id.Name == "buildVehicleModels" || id.Name == "BuildVehicles") {
					t.Error("weapon build still builds vehicles")
				} else if ok && id.Name == "announce" {
					steps++
				}
			}
			return true
		})
	}
	if !found || tailSteps != steps {
		t.Fatalf("Build found=%v, tailSteps=%d, steps announced=%d", found, tailSteps, steps)
	}
}

func TestVehiclesReady(t *testing.T) {
	stamp := func(schema int) string { return fmt.Sprintf(`{"schema":%d,"generator":%q}`, schema, vehicleGenerator) }
	dir := t.TempDir()
	if VehiclesReady(dir) {
		t.Fatal("missing stamp accepted")
	}
	path := filepath.Join(dir, "vehicles")
	if err := os.MkdirAll(path, 0755); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		data string
		want bool
	}{{stamp(vehicleSchema), true}, {stamp(vehicleSchema - 1), false}, {`{"schema":0}`, false}, {`broken`, false}} {
		if err := os.WriteFile(filepath.Join(path, "index.json"), []byte(tc.data), 0644); err != nil {
			t.Fatal(err)
		}
		if got := VehiclesReady(dir); got != tc.want {
			t.Fatalf("%s: %v", tc.data, got)
		}
	}
}
