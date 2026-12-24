// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"
)

// TestResolveWeaponFilePrefersVehicleLibrary: a vehicle model the vehicle library holds is served
// from it even when the weapons folder keeps an older copy, and a model only the vehicle library
// holds resolves through the bundle route too (2026-12-08: stale data\weapons vehicle GLBs shadowed
// the rebuilt ones, and the bundle answered 404 for the Shade base).
func TestResolveWeaponFilePrefersVehicleLibrary(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	write := func(dir, name string) string {
		t.Helper()
		full := filepath.Join(root.Dir(), dir, name)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(dir), 0o644); err != nil {
			t.Fatal(err)
		}
		return full
	}
	library, err := filepath.Rel(root.Dir(), weapons.LibraryBuildDir(root.Dir()))
	if err != nil {
		t.Fatal(err)
	}
	write(library, "fe32c0f4.glb")
	wantVehicle := write("vehicles", "fe32c0f4.glb")
	onlyVehicle := write("vehicles", "c52938d3.glb")
	weaponFx := write(library, "fx-ec0613d1.png")
	alphaFx := write(library, "fx-00003b45-a8.png")
	write("vehicles", "fx-ec0613d1.png")
	vehicleFx := write("vehicles", "fx-3fe2316f.png")

	for _, tc := range []struct{ entry, want string }{
		{"weapons/fe32c0f4.glb", wantVehicle},
		{"weapons/c52938d3.glb", onlyVehicle},
		// A vehicle's shield textures: the weapons folder's copy first, else the vehicles folder's.
		{"weapons/fx-ec0613d1.png", weaponFx},
		{"weapons/fx-3fe2316f.png", vehicleFx},
		// A shield generator's alpha-only texture.
		{"weapons/fx-00003b45-a8.png", alphaFx},
	} {
		got, ok := resolveBundleEntry(root, tc.entry)
		if !ok || got != tc.want {
			t.Errorf("%s: got %q (ok=%v), want %q", tc.entry, got, ok, tc.want)
		}
	}
}
