// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package meshbuild

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// TestForgeLightingSolitude checks the named Forge fields against the stored variant.
func TestForgeLightingSolitude(t *testing.T) {
	data := os.Getenv("IT3D_DATA_DIR")
	if data == "" {
		t.Skip("IT3D_DATA_DIR unset")
	}
	blob, err := os.ReadFile(filepath.Join(storedMatchesDir(t, data), "f2ea06cd-531c-4f30-ac15-fe5c1a41bbe1", "map.mvar"))
	if err != nil {
		t.Fatal(err)
	}
	v, err := mapvar.Parse(blob)
	if err != nil {
		t.Fatal(err)
	}
	l := v.Lighting
	if l == nil || l.SkyTint == nil || *l.SkyTint != (mapvar.ColorPick{Index: 66, Palette: 2}) || l.InscatterTint == nil || *l.InscatterTint != (mapvar.ColorPick{Index: 107, Palette: 2}) || l.VolumetricEnabled == nil || !*l.VolumetricEnabled || l.VolumetricDensity == nil || *l.VolumetricDensity < 0.00199 || *l.VolumetricDensity > 0.00201 || l.VolumetricNear == nil || *l.VolumetricNear != 1 || l.VolumetricFar == nil || *l.VolumetricFar != 60 {
		t.Fatalf("Solitude lighting: %+v", l)
	}
}

// TestForgeFogSolitude logs Solitude's variant "Lights & Atmosphere" options (root[1][39]) of
// its stored match, the fields the fog question names: 14 (a reported fog density, INFERRED
// name), 39 and 40 (reportedly a near/far range pair, UNVERIFIED). A census of every scalar
// field of the same struct follows, so the values carry their context. Read-only; the
// gamefiles test never asserts these values.
//
//	go test -tags gamefiles ./internal/meshbuild -run TestForgeFogSolitude -count=1 -v
func TestForgeFogSolitude(t *testing.T) {
	data := os.Getenv("IT3D_DATA_DIR")
	if data == "" {
		t.Skip("IT3D_DATA_DIR unset")
	}
	blob, err := os.ReadFile(filepath.Join(storedMatchesDir(t, data), "f2ea06cd-531c-4f30-ac15-fe5c1a41bbe1", "map.mvar"))
	if err != nil {
		t.Skip(err)
	}
	root, err := mapvar.DecodeRoot(blob)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	hdr, ok := root.Field(1)
	if !ok {
		t.Fatal("root[1] missing")
	}
	opts, ok := hdr.Field(39)
	if !ok || opts.Fields == nil {
		t.Fatal("root[1][39] missing")
	}
	for _, id := range []uint16{14, 39, 40} {
		f, ok := opts.Field(id)
		if !ok {
			t.Logf("field %d: absent", id)
			continue
		}
		if f.Fields != nil {
			var subs []string
			for _, k := range sortedFields(f) {
				subs = append(subs, fmt.Sprintf("%d:%s", k, describe(f.Fields[k])))
			}
			t.Logf("field %d: struct{%s}", id, join(subs))
			continue
		}
		t.Logf("field %d: %s", id, describe(f))
	}
	var census []string
	for _, id := range sortedFields(opts) {
		census = append(census, fmt.Sprintf("%d:%s", id, describe(opts.Fields[id])))
	}
	t.Logf("census of root[1][39] fields: %s", join(census))
}

// describe renders one scalar value of a decoded variant for logging.
func describe(v mapvar.Value) string {
	switch {
	case v.Fields != nil:
		return fmt.Sprintf("struct{%d fields}", len(v.Fields))
	case v.Items != nil:
		return fmt.Sprintf("list{%d items}", len(v.Items))
	case v.Str != "":
		return fmt.Sprintf("string %q", v.Str)
	case v.Float != 0:
		return fmt.Sprintf("float %g", v.Float)
	default:
		return fmt.Sprintf("int %d", v.Int)
	}
}

// sortedFields lists a struct's field ids, ascending.
func sortedFields(v mapvar.Value) []uint16 {
	out := make([]uint16, 0, len(v.Fields))
	for id := range v.Fields {
		out = append(out, id)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

// join renders a log list with spaces.
func join(parts []string) string {
	out := ""
	for i, p := range parts {
		if i > 0 {
			out += " "
		}
		out += p
	}
	return out
}

// storedMatchesDir is the match store of the data folder data: IT3D_MATCHES_DIR when set,
// else data\matches (store.ResolveMatchesDir, the app's own resolution).
func storedMatchesDir(t *testing.T, data string) string {
	t.Helper()
	dir, err := store.ResolveMatchesDir("", data)
	if err != nil {
		t.Fatal(err)
	}
	return dir
}