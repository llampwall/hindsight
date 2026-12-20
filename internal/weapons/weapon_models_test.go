// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestWeaponModelKeyRoundTrip(t *testing.T) {
	p := WeaponModelPair{Weapon: 0x0a1992bc, WeaponModel: 0x988a28d1}
	if p.Key() != "0a1992bc@model-988a28d1" {
		t.Fatalf("key %q", p.Key())
	}
	if q, ok := ParseWeaponModelKey(p.Key()); !ok || q != p {
		t.Fatalf("parse %v %v", q, ok)
	}
	for _, bad := range []string{"0a1992bc", "0a1992bc@model-", "0a1992bc@988a28d1", "0A1992BC@model-988a28d1",
		"0a1992bc@model-988a28d1x", "zz1992bc@model-988a28d1"} {
		if _, ok := ParseWeaponModelKey(bad); ok {
			t.Errorf("%q parsed", bad)
		}
	}
	if ModelKeyValid(p.Key()) {
		t.Errorf("a weapon model key is not a library model key")
	}
}

func TestWeaponModelFileCache(t *testing.T) {
	data := t.TempDir()
	p := WeaponModelPair{Weapon: 0x2b1824d5, WeaponModel: 0x18a893e1}
	if _, ok, _ := WeaponModelFile(data, p); ok {
		t.Fatal("empty cache answered")
	}
	dir := WeaponModelDir(data)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(noWeaponModelFile(dir, p.Key()), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := WeaponModelFile(data, p); !ok || !errors.Is(err, ErrNoWeaponModel) {
		t.Fatalf("marker: %v %v", err, ok)
	}
	if err := os.WriteFile(filepath.Join(dir, FileOf(p.Key())), []byte("glb"), 0o644); err != nil {
		t.Fatal(err)
	}
	if path, ok, err := WeaponModelFile(data, p); !ok || err != nil || filepath.Base(path) != "2b1824d5@model-18a893e1.glb" {
		t.Fatalf("glb: %q %v %v", path, err, ok)
	}
}
