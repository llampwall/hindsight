// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_weapons.go — the weapon-library routes: the index, a model file, and the build/state
// pair. The weapons job shares the mesh build runner's queue with the map builds, so it never
// runs beside one; the Origin loopback check and the state JSON are the mesh routes' own.

import (
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/spartanpieces"
	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"
)

// weaponCatalogFor resolves the weapon catalog the server builds: the --map flag when given,
// otherwise the first map module in the store (any installed map's index covers the game's
// weapons). It is resolved once at startup, off the game disk.
func weaponCatalogFor(root *store.Root, mapKey string) weapons.Catalog {
	if mapKey == "" {
		// ListMatchesNow: a match index that needs a large rebuild (thousands of folders on a
		// hard drive) rebuilds in the background instead of holding the startup; any stored
		// match's module serves meanwhile.
		ms, _, err := root.ListMatchesNow()
		if err == nil && ms == nil {
			mapKey = anyStoredMapModule(root)
		} else if err == nil && len(ms) > 0 && ms[0].MapModule != "" {
			mapKey = ms[0].MapModule
		}
	}
	return weapons.Catalog{Map: mapKey}
}

// anyStoredMapModule is the map module of the first stored match a few summary reads find, for
// the startup while the match index rebuilds; "" when none of them names one.
func anyStoredMapModule(root *store.Root) string {
	entries, err := os.ReadDir(root.MatchesDir())
	if err != nil {
		return ""
	}
	tried := 0
	for _, e := range entries {
		if !e.IsDir() || !store.MatchIDValid(e.Name()) {
			continue
		}
		if m, err := root.MatchMeta(e.Name()); err == nil && m.MapModule != "" {
			return m.MapModule
		}
		if tried++; tried >= 20 {
			break
		}
	}
	return ""
}

// handleWeaponIndex answers GET /api/weapons with the weapon library's index.json. Before the
// library is built it is a JSON 404 naming weapons_not_built.
func (h serverHandlers) handleWeaponIndex(w http.ResponseWriter, r *http.Request) {
	path := filepath.Join(weapons.LibraryDir(h.root.Dir()), "index.json")
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "weapons_not_built"})
		return
	}
	if err != nil {
		slog.Error("read weapon index", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(raw)
}

// handleWeaponModel answers GET /api/weapons/{file} with one library file: a model GLB
// (range-capable), a coating file (coatings.json, coating-<style>.json, swatch-<gradient>.png,
// the spartanpieces contract beside the Spartan piece routes) or a team banner image
// (banner-<key>-cloth.png, banner-<key>-emblem<rank>.png). A missing file is a JSON 404.
// resolveWeaponFile resolves file to the full path of one weapon-library file (a coating, banner
// or effect file, or a model GLB), saying whether it is a well-formed library name that stays
// inside the weapons folder. The GET route and the bundle route both resolve a name through it.
func resolveWeaponFile(root *store.Root, file string) (string, bool) {
	dir := weapons.LibraryDir(root.Dir())
	if weapons.EffectFile(file) {
		// A vehicle model's shield textures (weapons/vehicle_shields.go) are written beside it in
		// <data>\vehicles: served from there when the weapons folder holds no such file.
		if full, ok := joinInside(dir, file); ok {
			if info, err := os.Stat(full); err == nil && !info.IsDir() {
				return full, true
			}
		}
		if vehicle, ok := joinInside(filepath.Join(root.Dir(), "vehicles"), file); ok {
			if info, err := os.Stat(vehicle); err == nil && !info.IsDir() {
				return vehicle, true
			}
		}
	}
	if weapons.CoatingFile(file) || weapons.BannerFile(file) || weapons.EffectFile(file) {
		return joinInside(dir, file)
	}
	key := strings.TrimSuffix(file, ".glb")
	if !strings.HasSuffix(file, ".glb") || !weapons.ModelKeyValid(key) {
		return "", false
	}
	// The vehicle library (<data>\vehicles, its own vehicleSchema) is the source of every vehicle
	// model it holds. It wins over the weapons folder, which can still hold copies from before the
	// split (2026-12-08: Nov 23 vehicle GLBs in data\weapons shadowed the rebuilt ones, and the
	// bundle route, which never looked in vehicles, answered 404 for the Shade base c52938d3).
	if vehicle, ok := joinInside(filepath.Join(root.Dir(), "vehicles"), weapons.FileOf(key)); ok {
		if info, err := os.Stat(vehicle); err == nil && !info.IsDir() {
			return vehicle, true
		}
	}
	return joinInside(dir, weapons.FileOf(key))
}

// weaponNotFound is the JSON 404 a weapon file answer with: a coating, banner or effect file
// names the coating, a model file names the key.
func weaponNotFound(file string) map[string]string {
	if weapons.CoatingFile(file) || weapons.BannerFile(file) || weapons.EffectFile(file) {
		return map[string]string{"error": "coating_not_available", "file": file}
	}
	return map[string]string{"error": "weapon_model_not_available", "key": strings.TrimSuffix(file, ".glb")}
}

func (h serverHandlers) handleWeaponModel(w http.ResponseWriter, r *http.Request) {
	file := r.PathValue("file")
	if pair, ok := weaponModelPairOf(file); ok {
		h.serveWeaponModelPair(w, r, file, pair)
		return
	}
	full, ok := resolveWeaponFile(h.root, file)
	if !ok {
		writeJSON(w, http.StatusNotFound, weaponNotFound(file))
		return
	}
	// LOCAL-CHANGE (infinite-theater-3d): a model the viewer wants but the library has not
	// built yet moves to the front of the weapons job's dispatch order (Runner.Prioritize),
	// so the match the viewer actually opened gets its own weapons first. Harmless when the
	// job is not running, not queued, or already past this key. Both weapons jobs take the
	// key (whichever is queued or running takes it): the setup build (JobWeapons) builds the
	// ranked models, JobWeaponsFull the rest of the catalog.
	if key, isModel := weaponModelKeyOf(file); isModel && h.jobs != nil {
		if _, err := os.Stat(full); err != nil {
			h.jobs.Prioritize(meshjobs.JobWeapons, key)
			h.jobs.Prioritize(meshjobs.JobWeaponsFull, key)
		}
	}
	h.serveWeaponFile(w, r, file, full, weaponNotFound(file))
}

// weaponModelPairOf is the (weapon, weapon model) pair of a weapon model file name
// ("<weapon key>@model-<hex>.glb", internal/weapons/weapon_models.go), and whether file is one.
func weaponModelPairOf(file string) (weapons.WeaponModelPair, bool) {
	if !strings.HasSuffix(file, ".glb") {
		return weapons.WeaponModelPair{}, false
	}
	return weapons.ParseWeaponModelKey(strings.TrimSuffix(file, ".glb"))
}

// weaponModelNotFound is the JSON 404 for a weapon model the game does not have for that weapon.
func weaponModelNotFound(pair weapons.WeaponModelPair) map[string]string {
	return map[string]string{"error": "weapon_model_not_found", "weapon": fmt.Sprintf("%08x", pair.Weapon),
		"weapon_model": fmt.Sprintf("%08x", pair.WeaponModel)}
}

// serveWeaponModelPair answers GET /api/weapons/<weapon key>@model-<hex>.glb: the weapon drawn in
// that weapon model, built on the first request and cached (weapons.BuildWeaponModels). A weapon
// model the weapon does not have is a clear 404 (weapon_model_not_found), never the default model.
func (h serverHandlers) serveWeaponModelPair(w http.ResponseWriter, r *http.Request, file string, pair weapons.WeaponModelPair) {
	path, cached, err := weapons.WeaponModelFile(h.root.Dir(), pair)
	if !cached {
		if h.weapKeys.Map == "" {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "no_map_module"})
			return
		}
		if h.weaponModels != nil {
			// The match's batch may be building it (serve_weapon_model_batch.go): wait for that.
			path, err = h.weaponModels.wait(r.Context(), weaponModelThirdPerson, h.weapKeys.Map, pair)
		} else {
			res, berr := weapons.BuildWeaponModels(r.Context(), weapons.WeaponModelOptions{DataDir: h.root.Dir(), Map: h.weapKeys.Map},
				[]weapons.WeaponModelPair{pair})
			if berr != nil {
				slog.Error("build weapon model", "key", pair.Key(), "err", berr)
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": berr.Error()})
				return
			}
			path, err = res[0].Path, res[0].Err
		}
	}
	if errors.Is(err, weapons.ErrNoWeaponModel) {
		writeJSON(w, http.StatusNotFound, weaponModelNotFound(pair))
		return
	}
	if err != nil {
		slog.Error("build weapon model", "key", pair.Key(), "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	h.serveWeaponFile(w, r, file, path, weaponModelNotFound(pair))
}

// weaponModelKeyOf is the weapon key of a model file name (a bare "<key>.glb", not a coating,
// banner or effect file), and whether file is one.
func weaponModelKeyOf(file string) (string, bool) {
	if weapons.CoatingFile(file) || weapons.BannerFile(file) || weapons.EffectFile(file) {
		return "", false
	}
	key := strings.TrimSuffix(file, ".glb")
	if !strings.HasSuffix(file, ".glb") || !weapons.ModelKeyValid(key) {
		return "", false
	}
	return key, true
}

// serveWeaponFile serves one resolved library file (range-capable); a missing file or a
// directory is the JSON 404 notFound.
func (h serverHandlers) serveWeaponFile(w http.ResponseWriter, r *http.Request, file, full string, notFound map[string]string) {
	info, err := os.Stat(full)
	if err != nil || info.IsDir() {
		writeJSON(w, http.StatusNotFound, notFound)
		return
	}
	f, err := os.Open(full)
	if err != nil {
		if os.IsNotExist(err) {
			writeJSON(w, http.StatusNotFound, notFound)
			return
		}
		slog.Error("open weapon library file", "err", err, "file", file)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", spartanpieces.FileType(file))
	serveLibraryContent(w, r, file, info, f)
}

// contentAddressed: a library file named by the SHA-256 of its bytes (texture-<64 hex>.<ext>,
// firstperson.textureFile), whose name changes whenever its bytes do.
var contentAddressed = regexp.MustCompile(`^texture-[0-9a-f]{64}\.[a-z0-9]+$`)

// serveLibraryContent answers a weapon, first-person or Spartan piece library file so the page's
// HTTP cache can keep it: a content-addressed name is immutable; any other is revalidated on each
// use (no-cache) against its ETag (size and write time) and Last-Modified, a 304 instead of the
// file again. Without them every use downloaded the file in full: pkg95's repeat open of Solitude
// fetched six weapon effect images and two first-person textures twice each (2026-12-04), one of
// them 4.3 MB in 0.2 s, because two loaders asked for it.
func serveLibraryContent(w http.ResponseWriter, r *http.Request, name string, info os.FileInfo, f io.ReadSeeker) {
	if contentAddressed.MatchString(name) {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}
	w.Header().Set("ETag", fmt.Sprintf(`"%x-%x"`, info.Size(), info.ModTime().UnixNano()))
	http.ServeContent(w, r, name, info.ModTime(), f)
}

// handleWeaponBuild answers POST /api/weapons/build: it starts or joins the weapon library
// build and answers 202 with the state JSON. A non-loopback Origin is refused with 403. A build
// is refused when the catalog has no map key (no map in the store and no --map flag).
func (h serverHandlers) handleWeaponBuild(w http.ResponseWriter, r *http.Request) {
	if !originAllowed(r) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "origin_not_allowed"})
		return
	}
	if h.weapKeys.Map == "" {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "no_map_module"})
		return
	}
	if h.jobs == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "builds_unavailable"})
		return
	}
	snap := h.jobs.Enqueue(meshjobs.JobWeapons)
	status := http.StatusAccepted
	if snap.Ready() {
		status = http.StatusOK
	}
	writeJSON(w, status, meshStateJSON(snap))
}

// handleWeaponState answers GET /api/weapons/state with the weapon library build state. It
// reports the job even when the route's catalog has no map key (a fresh install with no match
// stored): the startup build resolves the first installed map itself, and the home screen's
// first-start progress follows it here.
func (h serverHandlers) handleWeaponState(w http.ResponseWriter, r *http.Request) {
	if h.jobs == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "builds_unavailable"})
		return
	}
	writeJSON(w, http.StatusOK, meshStateJSON(h.jobs.Snapshot(meshjobs.JobWeapons)))
}
