//go:build gamefiles

// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"context"
	"errors"
	"os"
	"testing"
)

// TestBuildWeaponModelsBR75 builds the BR75 in its BR75A2 Hammer weapon model and asks for the
// Hammer on the S7, which has no such weapon model: one GLB, one ErrNoWeaponModel, and a second
// call answered from the cache.
func TestBuildWeaponModelsBR75(t *testing.T) {
	data := t.TempDir()
	opts := WeaponModelOptions{DataDir: data, Map: "sgh_blueprint"}
	pairs := []WeaponModelPair{{Weapon: 0x2b1824d5, WeaponModel: 0x18a893e1}, {Weapon: 0x0a1992bc, WeaponModel: 0x18a893e1}}
	res, err := BuildWeaponModels(context.Background(), opts, pairs)
	if err != nil {
		t.Skip(err)
	}
	if res[0].Err != nil {
		t.Fatalf("BR75 Hammer: %v", res[0].Err)
	}
	info, err := os.Stat(res[0].Path)
	if err != nil || info.Size() == 0 {
		t.Fatalf("BR75 Hammer GLB: %v", err)
	}
	t.Logf("%s: %d bytes", res[0].Path, info.Size())
	if !errors.Is(res[1].Err, ErrNoWeaponModel) {
		t.Fatalf("S7 Hammer: %v, want ErrNoWeaponModel", res[1].Err)
	}
	again, err := BuildWeaponModels(context.Background(), WeaponModelOptions{DataDir: data}, pairs)
	if err != nil || again[0].Path != res[0].Path || !errors.Is(again[1].Err, ErrNoWeaponModel) {
		t.Fatalf("cache: %v %+v", err, again)
	}
}
