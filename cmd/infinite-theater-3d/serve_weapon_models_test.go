// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/firstperson"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"
)

// TestWeaponModelRoute serves a cached weapon model GLB, and answers a pair the game lacks (its
// cached marker) with a clear 404 naming weapon_model, never the weapon's default model.
func TestWeaponModelRoute(t *testing.T) {
	root := meshTestStore(t)
	dir := weapons.WeaponModelDir(root.Dir())
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "2b1824d5@model-18a893e1.glb"), []byte("hammer"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "0a1992bc@model-18a893e1.nomodel"), nil, 0644); err != nil {
		t.Fatal(err)
	}
	// The default model is there too: a missing weapon model must not fall back to it.
	if err := os.MkdirAll(weapons.LibraryBuildDir(root.Dir()), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(weapons.LibraryBuildDir(root.Dir()), "0a1992bc.glb"), []byte("default"), 0644); err != nil {
		t.Fatal(err)
	}
	h := serverHandlers{root: root}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/weapons/{file}", h.handleWeaponModel)
	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		return w
	}
	if w := get("/api/weapons/2b1824d5@model-18a893e1.glb"); w.Code != 200 || w.Body.String() != "hammer" {
		t.Fatalf("cached weapon model: %d %q", w.Code, w.Body.String())
	}
	w := get("/api/weapons/0a1992bc@model-18a893e1.glb")
	if w.Code != 404 || !strings.Contains(w.Body.String(), `"weapon_model":"18a893e1"`) ||
		!strings.Contains(w.Body.String(), "weapon_model_not_found") {
		t.Fatalf("missing weapon model: %d %s", w.Code, w.Body.String())
	}
	// An uncached pair with no map key is refused, not built and not the default model.
	if w := get("/api/weapons/0a1992bc@model-8b762ab0.glb"); w.Code != http.StatusConflict {
		t.Fatalf("uncached without a map: %d %s", w.Code, w.Body.String())
	}
}

// TestFirstPersonWeaponModelRoute — GET /api/first-person/<weap>@model-<hex>.glb serves the cached
// rig the pair's note names, answers 404 weapon_model_not_found for a marked pair, and never the
// default rig.
func TestFirstPersonWeaponModelRoute(t *testing.T) {
	root := meshTestStore(t)
	dir := firstperson.LibraryBuildDir(root.Dir())
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	rig := "rig-0123456789abcdef.glb"
	for name, body := range map[string]string{rig: "fp-hammer", "2b1824d5@model-18a893e1.rig": rig, "0a1992bc@model-18a893e1.nomodel": ""} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	h := newTestHandlers(root, nil)
	if rec := get(t, h, "/api/first-person/2b1824d5@model-18a893e1.glb", nil); rec.Code != 200 || rec.Body.String() != "fp-hammer" {
		t.Fatalf("cached rig: %d %q", rec.Code, rec.Body.String())
	}
	if rec := get(t, h, "/api/first-person/0a1992bc@model-18a893e1.glb", nil); rec.Code != 404 || !strings.Contains(rec.Body.String(), "weapon_model_not_found") {
		t.Fatalf("marked pair: %d %s", rec.Code, rec.Body.String())
	}
}
