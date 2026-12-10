// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package theater_test

import (
	"bytes"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"os/exec"
	"sort"
	"strings"
	"testing"
)

// frozenSurface is the exported symbols the package promises. A symbol may be added; one in this
// list must stay.
var frozenSurface = []string{
	"BuildFormat", "Config", "Credentials", "ErrAlreadyOpen", "ErrBuilding", "ErrGameNotFound", "ErrMapUnknown", "Host", "Host.Cancel", "Host.Close",
	"Host.Handler", "Host.LibrariesStatus", "Host.Prepare", "Host.PrepareLibraries", "Host.Register", "Host.RemoveMap", "Host.RemoveMatch",
	"Host.Status", "Host.Usage", "KillCause", "KillCauses", "MapUsage", "Match", "Open", "Quality", "QualityHigh", "QualityStandard", "StateAbsent", "StateBuilding", "StateFailed",
	"StateOutdated", "StateQueued", "StateReady", "StateUnavailable", "Status", "Usage", "VariantRevision",
}

// exportedSurface lists the exported symbols of the package's non-test files, methods as
// Type.Method.
func exportedSurface(t *testing.T) []string {
	t.Helper()
	fset := token.NewFileSet()
	pkgs, err := parser.ParseDir(fset, ".", func(fi os.FileInfo) bool { return !strings.HasSuffix(fi.Name(), "_test.go") }, 0)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, pkg := range pkgs {
		for _, f := range pkg.Files {
			for _, decl := range f.Decls {
				switch d := decl.(type) {
				case *ast.FuncDecl:
					if !d.Name.IsExported() {
						continue
					}
					if d.Recv == nil {
						out = append(out, d.Name.Name)
						continue
					}
					recv := d.Recv.List[0].Type
					if star, ok := recv.(*ast.StarExpr); ok {
						recv = star.X
					}
					if id, ok := recv.(*ast.Ident); ok && id.IsExported() {
						out = append(out, id.Name+"."+d.Name.Name)
					}
				case *ast.GenDecl:
					for _, spec := range d.Specs {
						switch s := spec.(type) {
						case *ast.TypeSpec:
							if s.Name.IsExported() {
								out = append(out, s.Name.Name)
							}
						case *ast.ValueSpec:
							for _, n := range s.Names {
								if n.IsExported() {
									out = append(out, n.Name)
								}
							}
						}
					}
				}
			}
		}
	}
	sort.Strings(out)
	return out
}

// TestContractSurfaceOnlyGrows: no symbol of the frozen list is gone.
func TestContractSurfaceOnlyGrows(t *testing.T) {
	have := map[string]bool{}
	for _, name := range exportedSurface(t) {
		have[name] = true
	}
	for _, name := range frozenSurface {
		if !have[name] {
			t.Errorf("exported symbol %s was removed from the package", name)
		}
	}
}

// TestContractDependencies: the package pulls in no window code and nothing under cmd/, and
// neither it nor the host's own file calls build.Build, which stops the whole process when the
// decoder runs out of memory.
func TestContractDependencies(t *testing.T) {
	out, err := exec.Command("go", "list", "-deps", ".").Output()
	if err != nil {
		t.Fatalf("go list -deps: %v", err)
	}
	for _, dep := range strings.Fields(string(out)) {
		if strings.Contains(dep, "webview") || strings.Contains(dep, "/cmd/") || strings.HasSuffix(dep, "/cmd") {
			t.Errorf("the package depends on %s", dep)
		}
	}
	for _, file := range []string{"theater.go", "../internal/hostserver/host.go"} {
		src, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(src, []byte("build.Build(")) {
			t.Errorf("%s calls build.Build", file)
		}
	}
}
