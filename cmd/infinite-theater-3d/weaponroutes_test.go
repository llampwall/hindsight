// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// weaponroutes_test.go — the weapon library routes: the index, a model file, the build and the
// state. The weapons job is driven by the same mesh build runner as the map builds, so a build
// and a state request share its queue. The fake build writes the index and a model file, so the
// routes transition not-built -> building -> built exactly as the mesh routes do.

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"
)

// weaponTestRunner wires a Runner whose fake build, for the weapons job only, writes the
// library's index.json and one model GLB into the store (so the state reports ready once done).
// It honours its context. Map modules are left unbuilt (the fake only handles the weapons job).
func weaponTestRunner(t *testing.T, root *store.Root) *meshjobs.Runner {
	t.Helper()
	var mu sync.Mutex
	done := false
	ready := func(module string) bool {
		if module == meshjobs.JobWeapons {
			mu.Lock()
			defer mu.Unlock()
			return done
		}
		return false
	}
	build := func(ctx context.Context, module, game, out string) (meshjobs.BuildResult, error) {
		if module != meshjobs.JobWeapons {
			return meshjobs.BuildResult{}, context.Canceled
		}
		select {
		case <-ctx.Done():
			return meshjobs.BuildResult{}, ctx.Err()
		case <-time.After(10 * time.Millisecond):
		}
		dir := weapons.LibraryBuildDir(root.Dir())
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return meshjobs.BuildResult{}, err
		}
		if err := os.WriteFile(filepath.Join(dir, "index.json"), []byte(`{"schema":1}`), 0o644); err != nil {
			return meshjobs.BuildResult{}, err
		}
		if err := os.WriteFile(filepath.Join(dir, "2b1824d5.glb"), []byte("glTF-model-bytes"), 0o644); err != nil {
			return meshjobs.BuildResult{}, err
		}
		mu.Lock()
		done = true
		mu.Unlock()
		return meshjobs.BuildResult{Bytes: 16}, nil
	}
	r, err := meshjobs.New(build, "", ready)
	if err != nil {
		t.Fatal(err)
	}
	r.SetDest(func(module string) string { return weapons.LibraryBuildDir(root.Dir()) })
	r.Start()
	t.Cleanup(func() { r.Stop(2 * time.Second) })
	return r
}

// weaponTestHandlers builds a serverHandlers whose weapon catalog names map "moda".
func weaponTestHandlers(t *testing.T, root *store.Root, jobs *meshjobs.Runner) serverHandlers {
	t.Helper()
	return newServerHandlers(root, "", jobs, weapons.Catalog{Map: "moda"}, testLabelCatalog)
}

// TestWeaponModelKeyOf — a bare model file name is a key; a coating, banner or effect file, or
// a malformed name, is not.
func TestWeaponModelKeyOf(t *testing.T) {
	for file, wantKey := range map[string]string{
		"2b1824d5.glb":              "2b1824d5",
		"coating-f56ee213.json":     "",
		"banner-2b1824d5-cloth.png": "",
		"swatch-0b000001.png":       "",
		"notakey.glb":               "",
		"no-extension":              "",
	} {
		key, ok := weaponModelKeyOf(file)
		if wantKey == "" {
			if ok {
				t.Errorf("weaponModelKeyOf(%q) = %q, true; want not a model key", file, key)
			}
			continue
		}
		if !ok || key != wantKey {
			t.Errorf("weaponModelKeyOf(%q) = %q, %v; want %q, true", file, key, ok, wantKey)
		}
	}
}

// TestWeaponModelRoute_PrioritizesMissingKey — a GET for a weapon model the library has not
// built yet moves that key to the front of the weapons jobs' dispatch order (Runner.
// Prioritize), on JobWeapons (the ranked setup build) and JobWeaponsFull (the rest of the
// catalog) alike, read back here through PriorityFromContext at each job's own start.
func TestWeaponModelRoute_PrioritizesMissingKey(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	seenPriority := map[string][]string{}
	jobs, err := meshjobs.New(func(ctx context.Context, module, game, out string) (meshjobs.BuildResult, error) {
		mu.Lock()
		seenPriority[module] = append([]string(nil), meshjobs.PriorityFromContext(ctx)...)
		mu.Unlock()
		return meshjobs.BuildResult{}, nil
	}, "", func(string) bool { return false })
	if err != nil {
		t.Fatal(err)
	}
	jobs.Start()
	t.Cleanup(func() { jobs.Stop(time.Second) })
	h := weaponTestHandlers(t, root, jobs)

	// Not-yet-built: the route answers 404 and records the key as a priority.
	rec := get(t, h, "/api/weapons/2b1824d5.glb", nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", rec.Code)
	}
	jobs.Enqueue(meshjobs.JobWeapons)
	jobs.Enqueue(meshjobs.JobWeaponsFull)
	deadline := time.Now().Add(2 * time.Second)
	for func() bool { mu.Lock(); defer mu.Unlock(); return len(seenPriority) != 2 }() && time.Now().Before(deadline) {
		time.Sleep(2 * time.Millisecond)
	}
	mu.Lock()
	defer mu.Unlock()
	for _, module := range []string{meshjobs.JobWeapons, meshjobs.JobWeaponsFull} {
		if p := seenPriority[module]; len(p) != 1 || p[0] != "2b1824d5" {
			t.Fatalf("priority seen by %s = %v, want [2b1824d5]", module, p)
		}
	}
}

// TestWeaponIndexNotBuilt — before a build, GET /api/weapons is a JSON 404 naming
// weapons_not_built.
func TestWeaponIndexNotBuilt(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h := weaponTestHandlers(t, root, nil)
	rec := get(t, h, "/api/weapons", nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("index status = %d, want 404; body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "weapons_not_built") {
		t.Fatalf("body = %s, want weapons_not_built", rec.Body.String())
	}
}

// TestWeaponBuildThenServe — POST build answers 202; the state route transitions to ready; the
// index is then served; a model file is served with its GLB bytes; a second POST answers 200.
func TestWeaponBuildThenServe(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	jobs := weaponTestRunner(t, root)
	h := weaponTestHandlers(t, root, jobs)

	rec := postMesh(t, h, "/api/weapons/build", nil)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("build status = %d, want 202; body=%s", rec.Code, rec.Body.String())
	}
	// Wait for ready.
	waitMeshReady(t, h, "/api/weapons/state")

	// The index is now served.
	idx := get(t, h, "/api/weapons", nil)
	if idx.Code != http.StatusOK || !strings.Contains(idx.Body.String(), `"schema"`) {
		t.Fatalf("index = %d %s, want 200 schema", idx.Code, idx.Body.String())
	}
	// A model file is served with its bytes.
	model := get(t, h, "/api/weapons/2b1824d5.glb", nil)
	if model.Code != http.StatusOK || !strings.Contains(model.Body.String(), "glTF-model-bytes") {
		t.Fatalf("model = %d %s, want 200 glTF bytes", model.Code, model.Body.String())
	}
	// A second build answers 200 ready.
	rec2 := postMesh(t, h, "/api/weapons/build", nil)
	if rec2.Code != http.StatusOK {
		t.Fatalf("second build status = %d, want 200 (ready); body=%s", rec2.Code, rec2.Body.String())
	}
	if !strings.Contains(rec2.Body.String(), `"ready"`) {
		t.Fatalf("second build body = %s, want ready", rec2.Body.String())
	}
}

// TestWeaponBuildOriginCheck — a POST from a non-loopback Origin is refused with 403; a
// loopback Origin is allowed.
func TestWeaponBuildOriginCheck(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	jobs := weaponTestRunner(t, root)
	h := weaponTestHandlers(t, root, jobs)

	rec := postMesh(t, h, "/api/weapons/build", map[string]string{"Origin": "https://evil.example.com"})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("cross-origin build status = %d, want 403; body=%s", rec.Code, rec.Body.String())
	}
	for _, o := range []string{"http://localhost:8177", "http://127.0.0.1:8177", "http://[::1]:8177"} {
		r2 := postMesh(t, h, "/api/weapons/build", map[string]string{"Origin": o})
		if r2.Code == http.StatusForbidden {
			t.Fatalf("loopback origin %s refused with 403", o)
		}
	}
}

// TestWeaponModelKeyValidation — a model path that is not a well-formed model key is a JSON 404,
// and a path that would escape the weapons folder is refused (it is a 404, not a file read).
func TestWeaponModelKeyValidation(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h := weaponTestHandlers(t, root, nil)

	// A non-GLB name is not a model key.
	bad := get(t, h, "/api/weapons/notakey", nil)
	if bad.Code != http.StatusNotFound || !strings.Contains(bad.Body.String(), "weapon_model_not_available") {
		t.Fatalf("non-key = %d %s, want 404 weapon_model_not_available", bad.Code, bad.Body.String())
	}
	// A path escape is refused: the decoded segment is not a model key.
	escape := get(t, h, "/api/weapons/..%2fsecret.glb", nil)
	if escape.Code != http.StatusNotFound {
		t.Fatalf("escape = %d, want 404", escape.Code)
	}
}

// TestWeaponCoatingFiles — the coating files (coatings.json, coating-<style>.json,
// swatch-<gradient>.png, the spartanpieces contract) are served from the weapons folder with
// their content type; a coating name that is not a file is a JSON 404.
func TestWeaponCoatingFiles(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h := weaponTestHandlers(t, root, nil)
	dir := weapons.LibraryBuildDir(root.Dir())
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	files := map[string]string{
		"coatings.json":         `{"schema":2}`,
		"coating-f56ee213.json": `{"style":"f56ee213"}`,
		"swatch-0b000001.png":   "png-bytes",
	}
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for name, body := range files {
		rec := get(t, h, "/api/weapons/"+name, nil)
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), body) {
			t.Fatalf("%s = %d %s, want 200 bytes", name, rec.Code, rec.Body.String())
		}
	}
	if ct := get(t, h, "/api/weapons/coating-f56ee213.json", nil).Header().Get("Content-Type"); ct != "application/json" {
		t.Errorf("coating content type = %q", ct)
	}
	if ct := get(t, h, "/api/weapons/swatch-0b000001.png", nil).Header().Get("Content-Type"); ct != "image/png" {
		t.Errorf("swatch content type = %q", ct)
	}
	// A coating name that matches the whitelist but has no file is a 404.
	missing := get(t, h, "/api/weapons/coating-ffffffff.json", nil)
	if missing.Code != http.StatusNotFound {
		t.Fatalf("missing coating = %d, want 404", missing.Code)
	}
}

// TestWeaponStateNoMap — with no map key in the catalog (a fresh install), the state still
// reports the job (the startup build resolves its own map); the build is 409.
func TestWeaponStateNoMap(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h := newServerHandlers(root, "", weaponTestRunner(t, root), weapons.Catalog{}, testLabelCatalog)

	rec := get(t, h, "/api/weapons/state", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"absent"`) {
		t.Fatalf("no-map state = %d %s, want 200 absent", rec.Code, rec.Body.String())
	}
	rec2 := postMesh(t, h, "/api/weapons/build", nil)
	if rec2.Code != http.StatusConflict {
		t.Fatalf("no-map build = %d, want 409", rec2.Code)
	}
}

// TestWeaponBuildUnavailable — with no runner, state and build are 503.
func TestWeaponBuildUnavailable(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h := newServerHandlers(root, "", nil, weapons.Catalog{Map: "moda"}, testLabelCatalog)

	rec := get(t, h, "/api/weapons/state", nil)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("no-runner state = %d, want 503", rec.Code)
	}
	rec2 := postMesh(t, h, "/api/weapons/build", nil)
	if rec2.Code != http.StatusServiceUnavailable {
		t.Fatalf("no-runner build = %d, want 503", rec2.Code)
	}
}

// TestWeaponStateTransitions — the state route shows the lifecycle: absent before a build,
// ready after one (with the byte summary).
func TestWeaponStateTransitions(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	jobs := weaponTestRunner(t, root)
	h := weaponTestHandlers(t, root, jobs)

	rec := get(t, h, "/api/weapons/state", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"absent"`) {
		t.Fatalf("pre-build state = %d %s, want 200 absent", rec.Code, rec.Body.String())
	}
	postMesh(t, h, "/api/weapons/build", nil)
	body := waitMeshReady(t, h, "/api/weapons/state")
	if !strings.Contains(body, `"weapons"`) {
		t.Fatalf("ready state missing key: %s", body)
	}
}

func TestVehicleRouteFallback(t *testing.T) {
	root := meshTestStore(t)
	dir := filepath.Join(root.Dir(), "vehicles")
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "fe32c0f4.glb"), []byte("vehicle"), 0644); err != nil {
		t.Fatal(err)
	}
	h := serverHandlers{root: root}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/weapons/{file}", h.handleWeaponModel)
	get := func() *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "/api/weapons/fe32c0f4.glb", nil)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		return w
	}
	if w := get(); w.Code != 200 || w.Body.String() != "vehicle" {
		t.Fatalf("fallback: %d %q", w.Code, w.Body.String())
	}
	dir = weapons.LibraryBuildDir(root.Dir())
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "fe32c0f4.glb"), []byte("old"), 0644); err != nil {
		t.Fatal(err)
	}
	// The vehicle library wins over a stale copy in the weapons folder (ae21186f).
	if w := get(); w.Code != 200 || w.Body.String() != "vehicle" {
		t.Fatalf("precedence: %d %q, want the vehicle library's file", w.Code, w.Body.String())
	}
}
