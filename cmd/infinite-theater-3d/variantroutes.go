// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/llampwall/infinite-theater-3d/internal/mapmesh"
	"github.com/llampwall/infinite-theater-3d/internal/meshbuild"
	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

const variantPrefix = "variant:"

func variantJobID(key string) (string, bool) {
	id, ok := strings.CutPrefix(key, variantPrefix)
	return id, ok && store.MatchIDValid(id)
}

// variantJobKey is a match variant's build key for a texture quality: variant:<id> for standard,
// variant:<id>.high for high (a separate job from standard).
func variantJobKey(id string, quality meshjobs.Quality) string {
	return variantPrefix + meshjobs.JobKey(id, quality)
}

// variantGLBName is a match variant's layer file for a texture quality: variant.glb for
// standard, variant.high.glb for high (a separate file, so a standard build stays valid beside
// a high one).
func variantGLBName(quality meshjobs.Quality) string {
	if quality == meshjobs.QualityHigh {
		return "variant.high.glb"
	}
	return "variant.glb"
}

func variantPath(root *store.Root, id, name string) string {
	// A derived document is read as this decoder revision's file, else the plain name
	// (store.MatchDocPath, docrev.go).
	if derivedDocs[name] {
		p, _ := root.MatchDocPath(id, name)
		return p
	}
	meta, _ := root.MatchMetaPath(id)
	return filepath.Join(filepath.Dir(meta), name)
}

// sharedVariantPath identifies the published layer by its effective mode filters.
// An unknown version must never match the discovery service's "latest" fallback.
func sharedVariantPath(root *store.Root, asset, version, mode string, quality meshjobs.Quality) string {
	if asset == "" || version == "" || mode == "" {
		return ""
	}
	filters, err := json.Marshal(mapmesh.ModeFilters(mode))
	if err != nil {
		return ""
	}
	h := sha256.Sum256([]byte(fmt.Sprintf("%q:%q:%q:%s", asset, version, quality, filters)))
	return filepath.Join(root.Dir(), "variant-cache", "shared", fmt.Sprintf("%x.glb", h))
}

// contentVariantPath identifies a layer by its build inputs themselves (the map key, the mode and
// its filters, the quality and the map variant file's bytes), for a match whose map variant has no
// published version to key on (an imported film with no stats, a "latest" version). Equal inputs
// build equal layers, so the key can never hand one map's layer to another.
func contentVariantPath(root *store.Root, module, mode string, quality meshjobs.Quality, mvar []byte) string {
	if module == "" || len(mvar) == 0 {
		return ""
	}
	filters, err := json.Marshal(mapmesh.ModeFilters(mode))
	if err != nil {
		return ""
	}
	h := sha256.New()
	_, _ = fmt.Fprintf(h, "%q:%q:%q:%s:", module, mode, quality, filters)
	_, _ = h.Write(mvar)
	return filepath.Join(root.Dir(), "variant-cache", "shared", fmt.Sprintf("mvar-%x.glb", h.Sum(nil)))
}

// variantSharedKeys memoizes variantSharedGLB per store, match and quality: the inputs are the
// match's fetched files (match.json, stats, chunk_00, map.mvar), which never change once fetched,
// and the state route is polled while a layer builds. Only a formed key is kept, so a match still
// being fetched is asked again.
var variantSharedKeys sync.Map

// variantSharedGLB is where a match's variant layer lives in the shared cache under the data
// directory (variant-cache\shared): by its map variant's asset, version and mode filters
// (sharedVariantPath, the key the cache already used), else by its build inputs
// (contentVariantPath). "" when neither can be formed (no summary, no map variant file).
func variantSharedGLB(root *store.Root, id string, quality meshjobs.Quality) string {
	memo := root.MatchesDir() + "|" + id + "|" + string(quality)
	if p, ok := variantSharedKeys.Load(memo); ok {
		return p.(string)
	}
	meta, err := matchMetaForBuild(root, id)
	if err != nil {
		return ""
	}
	// The mode filters follow the mode the match DECLARES, never its display name.
	mode := matchDeclaration(root, id).Mode.Mode
	p := ""
	var payload matchPayload
	if stats, err := os.ReadFile(variantPath(root, id, "stats-full.json")); err == nil && json.Unmarshal(stats, &payload) == nil &&
		meta.MapAssetID == payload.Info.Map.ID && payload.Info.Map.Version != "latest" {
		p = sharedVariantPath(root, payload.Info.Map.ID, payload.Info.Map.Version, mode, quality)
	}
	if p == "" {
		if mvar, err := os.ReadFile(variantPath(root, id, "map.mvar")); err == nil {
			p = contentVariantPath(root, meta.MapModule, mode, quality, mvar)
		}
	}
	if p != "" {
		variantSharedKeys.Store(memo, p)
	}
	return p
}

// variantLayerFiles are the GLB a match's variant layer is served and judged from, and its
// ray-index sidecar beside it. The shared cache is the home of every layer; a match folder's own
// variant[.high].glb (the layout before 2026-12-04, when every match kept a copy) is still used
// while the cache has no current entry, so an existing match opens without a rebuild. Nothing
// here moves or removes the old files.
func variantLayerFiles(root *store.Root, id string, quality meshjobs.Quality) (glb, bvh string) {
	legacyGLB, legacyBVH := variantPath(root, id, variantGLBName(quality)), variantPath(root, id, variantBVHName(quality))
	shared := variantSharedGLB(root, id, quality)
	if shared == "" {
		return legacyGLB, legacyBVH
	}
	sharedBVH := strings.TrimSuffix(shared, ".glb") + ".bvh"
	if glbVariantCurrent(shared) {
		return shared, sharedBVH
	}
	if glbVariantCurrent(legacyGLB) {
		adoptLegacyVariant(legacyGLB, legacyBVH, shared, sharedBVH)
		return legacyGLB, legacyBVH
	}
	if _, err := os.Stat(shared); err != nil {
		if _, err := os.Stat(legacyGLB); err == nil {
			return legacyGLB, legacyBVH // outdated either way: report the file there is
		}
	}
	return shared, sharedBVH
}

// variantAdoptions are the shared layers an adoption is copying right now (one copy per layer,
// however often the state route is polled meanwhile).
var variantAdoptions sync.Map

// adoptLegacyVariant copies a match folder's current layer (and its sidecar, when that is not
// older than the layer) into the shared cache in the background, so the next open of any match
// on that map variant reads the cache and the match folder's copy is no longer needed. The
// match folder's files are only read. A build of the same layer and the copy never overlap
// (variantBuildLocks), and a cache entry that became current meanwhile is left alone.
func adoptLegacyVariant(legacyGLB, legacyBVH, shared, sharedBVH string) {
	if _, busy := variantAdoptions.LoadOrStore(shared, struct{}{}); busy {
		return
	}
	inBackground(func() {
		defer variantAdoptions.Delete(shared)
		lock, _ := variantBuildLocks.LoadOrStore(filepath.Clean(shared), &sync.Mutex{})
		lock.(*sync.Mutex).Lock()
		defer lock.(*sync.Mutex).Unlock()
		if glbVariantCurrent(shared) || !glbVariantCurrent(legacyGLB) {
			return
		}
		if err := store.WriteCopyAtomic(shared, legacyGLB); err != nil {
			slog.Warn("variant layer not adopted into the shared cache", "from", legacyGLB, "err", err)
			return
		}
		glbInfo, gerr := os.Stat(legacyGLB)
		bvhInfo, berr := os.Stat(legacyBVH)
		if gerr == nil && berr == nil && !bvhInfo.ModTime().Before(glbInfo.ModTime()) {
			// Copied after the layer, so its time is later than the copied layer's: still fresh.
			if err := store.WriteCopyAtomic(sharedBVH, legacyBVH); err != nil {
				slog.Warn("variant ray index not adopted into the shared cache", "from", legacyBVH, "err", err)
			}
		}
		slog.Info("variant layer adopted into the shared cache", "from", legacyGLB, "to", shared)
	})
}

// variantBuildDest is where a variant job writes the layer: the shared cache, or the match
// folder for a match no cache key can be formed for.
func variantBuildDest(root *store.Root, id string, quality meshjobs.Quality) string {
	if shared := variantSharedGLB(root, id, quality); shared != "" {
		return shared
	}
	return variantPath(root, id, variantGLBName(quality))
}

// variantBuildLocks serializes builds per output file: two matches on the same map variant share
// one output, and the second finds it built instead of building it again.
var variantBuildLocks sync.Map

func buildMatchVariant(ctx context.Context, root *store.Root, id, game, out string, quality meshjobs.Quality) (meshjobs.BuildResult, error) {
	lock, _ := variantBuildLocks.LoadOrStore(filepath.Clean(out), &sync.Mutex{})
	lock.(*sync.Mutex).Lock()
	defer lock.(*sync.Mutex).Unlock()
	if glbVariantCurrent(out) {
		if info, err := os.Stat(out); err == nil {
			return meshjobs.BuildResult{Bytes: info.Size()}, nil
		}
	}
	meta, err := matchMetaForBuild(root, id)
	if err != nil {
		return meshjobs.BuildResult{}, err
	}
	if meta.MapModule == "" {
		return meshjobs.BuildResult{}, fmt.Errorf("no map module for match %s", id)
	}
	// The mode filters follow the mode the match DECLARES, never its display name.
	mode := matchDeclaration(root, id).Mode.Mode
	// A layer is keyed by what it is built from (the map variant's asset and version, or its file's
	// bytes; the mode's filters; the quality) and judged current by the builder's own revision
	// stamps (BuildFormat, VariantRevision), never by the app build: a new exe with unchanged inputs
	// and an unchanged builder serves the layer it has. The per-exe copies this replaced
	// (variant-cache\<sha of the exe and the inputs>.glb, before 2026-12-05) missed on every package.
	var payload matchPayload
	stats, statsErr := os.ReadFile(variantPath(root, id, "stats-full.json"))
	if statsErr == nil && json.Unmarshal(stats, &payload) == nil &&
		meta.MapAssetID == payload.Info.Map.ID && payload.Info.Map.Version != "latest" {
		shared := sharedVariantPath(root, payload.Info.Map.ID, payload.Info.Map.Version, mode, quality)
		if shared != "" && shared != out && glbVariantCurrent(shared) {
			if err := root.WriteCopy(out, shared); err == nil {
				if info, err := os.Stat(out); err == nil {
					return meshjobs.BuildResult{Bytes: info.Size()}, nil
				}
			}
		}
	}
	opts := meshbuild.BuildVariantOptions{Map: meta.MapModule, Mvar: variantPath(root, id, "map.mvar"), GameRoot: game, Mode: mode, Quality: quality}
	summary, err := meshbuild.BuildVariant(ctx, opts, out, nil)
	if err != nil {
		return meshjobs.BuildResult{}, err
	}
	if statsErr == nil && meta.MapAssetID == payload.Info.Map.ID && payload.Info.Map.Version != "latest" {
		if shared := sharedVariantPath(root, payload.Info.Map.ID, payload.Info.Map.Version, mode, quality); shared != "" && shared != out {
			if err := root.WriteCopy(shared, out); err != nil {
				slog.Warn("shared variant cache write failed", "err", err)
			}
		}
	}
	return meshjobs.BuildResult{Bytes: summary.Bytes, Triangles: summary.Triangles}, nil
}

func (h serverHandlers) variantMatch(w http.ResponseWriter, r *http.Request) (string, bool) {
	id := r.PathValue("id")
	if !store.MatchIDValid(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid match id"})
		return "", false
	}
	_, err := h.root.MatchMeta(id)
	if errors.Is(err, store.ErrNotFound) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "match_not_found", "id": id})
		return "", false
	}
	if err != nil {
		slog.Error("match meta", "id", id, "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal_error"})
		return "", false
	}
	return id, true
}

func (h serverHandlers) variantHasMvar(w http.ResponseWriter, id string) bool {
	if hasMatchMvar(h.root, id) {
		return true
	}
	_, err := os.Stat(variantPath(h.root, id, "map.mvar"))
	if !errors.Is(err, os.ErrNotExist) {
		slog.Error("stat map variant", "id", id, "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal_error"})
		return false
	}
	writeJSON(w, http.StatusNotFound, map[string]string{"error": "variant_no_mvar", "id": id})
	return false
}

func (h serverHandlers) handleVariant(w http.ResponseWriter, r *http.Request) {
	id, ok := h.variantMatch(w, r)
	if !ok {
		return
	}
	quality, ok := meshQualityFromRequest(w, r)
	if !ok {
		return
	}
	name := variantGLBName(quality)
	glb, _ := variantLayerFiles(h.root, id, quality)
	f, err := os.Open(glb)
	if errors.Is(err, os.ErrNotExist) {
		if h.variantHasMvar(w, id) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "variant_not_built", "id": id})
		}
		return
	}
	if err != nil {
		slog.Error("open variant", "id", id, "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal_error"})
		return
	}
	defer f.Close()
	serveRevalidated(w, r, name, f)
}

func (h serverHandlers) handleVariantState(w http.ResponseWriter, r *http.Request) {
	id, ok := h.variantMatch(w, r)
	if !ok {
		return
	}
	quality, ok := meshQualityFromRequest(w, r)
	if !ok {
		return
	}
	glb, _ := variantLayerFiles(h.root, id, quality)
	if _, err := os.Stat(glb); errors.Is(err, os.ErrNotExist) && !h.variantHasMvar(w, id) {
		return
	}
	if h.jobs == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "builds_unavailable"})
		return
	}
	writeJSON(w, http.StatusOK, meshStateJSON(h.jobs.Snapshot(variantJobKey(id, quality))))
}

func (h serverHandlers) handleVariantBuild(w http.ResponseWriter, r *http.Request) {
	if !originAllowed(r) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "origin_not_allowed"})
		return
	}
	id, ok := h.variantMatch(w, r)
	if !ok {
		return
	}
	quality, ok := meshQualityFromRequest(w, r)
	if !ok {
		return
	}
	if !h.variantHasMvar(w, id) {
		return
	}
	if h.jobs == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "builds_unavailable"})
		return
	}
	key := variantJobKey(id, quality)
	var snap meshjobs.Snapshot
	if r.URL.Query().Get("background") == "1" {
		snap = h.jobs.Enqueue(key)
	} else {
		snap = h.jobs.EnqueueFirst(key)
	}
	status := http.StatusAccepted
	if snap.Ready() {
		status = http.StatusOK
	}
	writeJSON(w, status, meshStateJSON(snap))
}

func (h serverHandlers) handleVariantCancel(w http.ResponseWriter, r *http.Request) {
	if !originAllowed(r) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "origin_not_allowed"})
		return
	}
	id, ok := h.variantMatch(w, r)
	if !ok {
		return
	}
	quality, ok := meshQualityFromRequest(w, r)
	if !ok {
		return
	}
	if h.jobs == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "builds_unavailable"})
		return
	}
	key := variantJobKey(id, quality)
	if !h.jobs.Cancel(key) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "build_not_running"})
		return
	}
	writeJSON(w, http.StatusOK, meshStateJSON(h.jobs.Snapshot(key)))
}
