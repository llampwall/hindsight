// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_jobs.go — the mesh build runner's wiring for `serve`: which output each job writes,
// whether it is on disk, and the build each job runs (map meshes, per-match variant layers,
// the weapon library, the first-person library), all through one queue.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"sync"

	"github.com/llampwall/infinite-theater-3d/internal/backdrop"
	"github.com/llampwall/infinite-theater-3d/internal/firstperson"
	"github.com/llampwall/infinite-theater-3d/internal/mapmesh"
	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/parallel"
	"github.com/llampwall/infinite-theater-3d/internal/rankicons"
	"github.com/llampwall/infinite-theater-3d/internal/safefs"
	"github.com/llampwall/infinite-theater-3d/internal/spartanpieces"
	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/internal/texcompress"
	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"
)

// jobModuleReady is the runner's own readiness check: it reports whether a module's output
// is on disk (a map's mesh file, or a library's index, or a match's variant layer) in the
// current build format (a map and variant GLB records its build format in asset.extras; a
// library index carries its schema): an output in an older format is not ready, so the
// existing build flow rebuilds it after an app upgrade. The startup step and the runner
// use it, so a build whose output is already on disk and current is never queued by
// either.
func jobModuleReady(root *store.Root, module string) bool {
	module, quality := meshjobs.SplitQuality(module)
	if id, ok := recodeJobID(module); ok {
		return recodeReady(root, id)
	}
	if id, ok := variantJobID(module); ok {
		p, _ := variantLayerFiles(root, id, quality)
		if _, err := os.Stat(p); err != nil {
			return false
		}
		return glbVariantCurrent(p)
	}
	switch module {
	case meshjobs.JobVehicles:
		return weapons.VehiclesReady(root.Dir())
	case meshjobs.JobWeaponsFull:
		// The full library is due while the weapons index is not complete (the ranked-only
		// setup build left it partial); a complete index (no "partial" field, as every
		// pre-change library has) is ready.
		return coatingLibraryReady(root.Dir(), meshjobs.JobWeapons) && !weapons.WeaponsLibraryPartial(root.Dir())
	case meshjobs.JobFirstPersonFull:
		// The full library is due while the first-person index is not complete (the
		// ranked-only setup build left it partial); a complete index (no "partial" field,
		// as every pre-change library has) is ready.
		return coatingLibraryReady(root.Dir(), meshjobs.JobFirstPerson) && !firstperson.FirstPersonLibraryPartial(root.Dir())
	case meshjobs.JobWeapons, meshjobs.JobFirstPerson, meshjobs.JobSpartanPieces:
		return coatingLibraryReady(root.Dir(), module)
	case meshjobs.JobWeaponIcons:
		return weaponicons.SetReady(root.Dir())
	case meshjobs.JobHudIcons:
		return weaponicons.HudSetReady(root.Dir())
	case meshjobs.JobRanks:
		return rankicons.SetReady(root.Dir())
	case meshjobs.JobBackdrop:
		return backdrop.SetReady(root.Dir())
	case meshjobs.JobAnnouncer:
		return announcerReady(root.Dir())
	}
	p, err := root.MeshPath(module, quality)
	if err != nil {
		return false
	}
	if _, err := os.Stat(p); err != nil {
		return false
	}
	return glbMapCurrent(p, module) && !forgeProbesPending(root, module, p)
}

// jobModuleOutdated reports whether a module's output is on disk in an older build
// format: the file is present, its recorded build format (the map and variant GLB's
// asset.extras buildFormat, the library index's schema) is not the current one, so the
// runner shows "outdated" (the viewer reads it as an update) and the build flow rebuilds
// it in place.
func jobModuleOutdated(root *store.Root, module string) bool {
	module, quality := meshjobs.SplitQuality(module)
	if id, ok := recodeJobID(module); ok {
		// A document behind the decoder is not ready (recodeReady answered false for it),
		// so it is the module's "outdated" state: the runner reports it as an update to be
		// rebuilt, and the build flow re-codes it in place. A match with no document at all
		// is not "outdated" (there is nothing to re-code): absent, as for every other job.
		p, err := root.MatchReplayPath(id)
		if err != nil {
			return false
		}
		if _, err := os.Stat(p); err != nil {
			return false
		}
		return !recodeReady(root, id)
	}
	if id, ok := variantJobID(module); ok {
		p, _ := variantLayerFiles(root, id, quality)
		if _, err := os.Stat(p); err != nil {
			return false
		}
		return !glbVariantCurrent(p)
	}
	switch module {
	case meshjobs.JobWeapons, meshjobs.JobFirstPerson, meshjobs.JobSpartanPieces:
		return coatingLibraryOutdated(root.Dir(), module)
	}
	p, err := root.MeshPath(module, quality)
	if err != nil {
		return false
	}
	if _, err := os.Stat(p); err != nil {
		return false
	}
	return !glbMapCurrent(p, module) || forgeProbesPending(root, module, p)
}

func mapMaterialCurrent(module string, extras map[string]any) bool {
	return module != "ctf_breaker" || fmt.Sprint(extras[mapmesh.BreakerMaterialRevisionKey]) == fmt.Sprint(mapmesh.BreakerMaterialRevision)
}

// glbVariantCurrent says whether a variant GLB records the current build format and the
// current Forge variant revision (mapmesh.VariantRevision).
func glbVariantCurrent(path string) bool {
	if !glbFormatCurrent(path) {
		return false
	}
	extras, err := texcompress.AssetExtras(path)
	return err == nil && fmt.Sprint(extras[mapmesh.VariantRevisionKey]) == fmt.Sprint(mapmesh.VariantRevision)
}

func glbMapCurrent(path, module string) bool {
	if !glbFormatCurrent(path) {
		return false
	}
	if module != "ctf_breaker" {
		return true
	}
	extras, err := texcompress.AssetExtras(path)
	return err == nil && mapMaterialCurrent(module, extras)
}

// glbFormatCurrent says whether the GLB at path records the current build format in its
// asset.extras (mapmesh.BuildFormat, written by every map and variant build): a header-
// only read (the GLB's JSON chunk, never the binary chunk). A GLB without the field
// (built before versioning) that lists KHR_texture_basisu in extensionsUsed is format 2 —
// the KTX2 pass added it — and so is not current since format 3 (mapmesh.UpgradeFile brings
// it up in place); without it it is one of the pre-format-2 PNG GLBs.
func glbFormatCurrent(path string) bool {
	extras, err := texcompress.AssetExtras(path)
	if err != nil {
		return false
	}
	if v, ok := extras[mapmesh.BuildFormatKey]; ok {
		return fmt.Sprint(v) == fmt.Sprint(mapmesh.BuildFormat)
	}
	basisu, err := texcompress.UsesBasisu(path)
	return err == nil && basisu && mapmesh.BuildFormat == 2
}

// coatingLibraryOutdated says whether one of the three coating libraries' index is on disk
// but missing a field the view reads: the normal build job rebuilds it. A library of another
// revision is not this one, so it is absent, never outdated (internal/librev).
func coatingLibraryOutdated(dataDir, module string) bool {
	dir, ok := coatingLibraryDir(dataDir, module)
	if !ok {
		return false
	}
	raw, err := os.ReadFile(filepath.Join(dir, "index.json"))
	if err != nil {
		return false
	}
	return !coatingLibraryIndexCurrent(raw, module)
}

// staleSuffix marks a library folder the startup moved aside because its index no longer
// matches the Ekur export: the normal build job rebuilds the library over the folder name,
// and the old folder is removed once the new build succeeds. The suffix is never a valid
// library file name, so a stray marker left behind is inert (never served, never re-queued).
const staleSuffix = ".stale"

// coatingLibraryReady is the readiness of the three coating libraries (weapons,
// first-person, spartan-pieces): the index is present, it is in the current build format
// (coatingLibraryIndexCurrent), and its recorded Ekur stamp matches the current export
// (or the current export is absent, which never downgrades a library). A library without a
// recorded stamp (built before stamps existed) is ready only when no export is available:
// an export that appears later rebuilds it.
func coatingLibraryReady(dataDir, module string) bool {
	stamp, ok := recordedEkurStamp(dataDir, module)
	if !ok || !libraryIndexCurrent(dataDir, module) {
		return false
	}
	cur, ok := currentEkurStamp(dataDir)
	if !ok {
		return false
	}
	if cur == "" {
		return true
	}
	return stamp == cur
}

// ekurStampCache holds the current export's stamp per data directory, computed once per
// process: readiness runs on every build-state poll (under the runner's lock), and reading a
// full export's tens of thousands of names each time would stall it. An export change takes
// effect at the next start, which is also when stale libraries are moved aside, or right
// away when the in-app coatings setup wrote it (forgetEkurStamps).
var ekurStampCache sync.Map // export folder ("" for none) -> ekurStampEntry

type ekurStampEntry struct {
	stamp string
	ok    bool
}

// forgetEkurStamps drops every cached export stamp: the coatings setup calls it once it has
// swapped a new export into <data>/ekur, so readiness sees the new stamp without a restart.
func forgetEkurStamps() {
	ekurStampCache.Range(func(k, _ any) bool {
		ekurStampCache.Delete(k)
		return true
	})
}

// currentEkurStamp is the stamp of the export EkurDir resolves for dataDir: "" with true
// when no valid export is set (never a downgrade), false when the export cannot be read.
func currentEkurStamp(dataDir string) (string, bool) {
	// Resolving the folder is cheap (five stats); listing it is what the cache saves.
	dir := spartanpieces.EkurDir(dataDir)
	if dir == "" {
		return "", true
	}
	if v, hit := ekurStampCache.Load(dir); hit {
		e := v.(ekurStampEntry)
		return e.stamp, e.ok
	}
	e := ekurStampEntry{ok: true}
	stamp, err := spartanpieces.EkurStamp(dir)
	if err != nil {
		slog.Warn("current ekur stamp could not be read", "err", err)
		e.ok = false
	}
	e.stamp = stamp
	ekurStampCache.Store(dir, e)
	return e.stamp, e.ok
}

// recordedEkurStamp reads the "ekur_stamp" field of a coating library's index.json; false
// when the index is absent or unreadable.
func recordedEkurStamp(dataDir, module string) (string, bool) {
	dir, ok := coatingLibraryDir(dataDir, module)
	if !ok {
		return "", false
	}
	raw, err := os.ReadFile(filepath.Join(dir, "index.json"))
	if err != nil {
		return "", false
	}
	var idx struct {
		EkurStamp string `json:"ekur_stamp"`
	}
	if err := json.Unmarshal(raw, &idx); err != nil {
		return "", false
	}
	return idx.EkurStamp, true
}

// libraryIndexCurrent says whether a coating library's index is in the current build
// format: its schema is exactly the library's current one (bumped when the build output changes;
// a higher number is a newer build's output, as wrong for this one as an older one's) and it
// carries every field the view reads from it (for the weapon library, weapons.IndexCurrent). An
// index without a schema (built before schema versioning) is not current.
func libraryIndexCurrent(dataDir, module string) bool {
	dir, ok := coatingLibraryDir(dataDir, module)
	if !ok {
		return false
	}
	raw, err := os.ReadFile(filepath.Join(dir, "index.json"))
	if err != nil {
		return false
	}
	return coatingLibraryIndexCurrent(raw, module)
}

// coatingLibraryIndexCurrent is libraryIndexCurrent over an index already read.
func coatingLibraryIndexCurrent(raw []byte, module string) bool {
	var idx struct {
		Schema int `json:"schema"`
	}
	if err := json.Unmarshal(raw, &idx); err != nil {
		return false
	}
	if module == meshjobs.JobSpartanPieces {
		return idx.Schema >= coatingLibrarySchema(module)
	}
	if idx.Schema != coatingLibrarySchema(module) {
		return false
	}
	switch module {
	case meshjobs.JobWeapons:
		return weapons.IndexCurrent(raw)
	}
	return true
}

// coatingLibrarySchema is the current index schema of one of the three coating libraries.
func coatingLibrarySchema(module string) int {
	switch module {
	case meshjobs.JobWeapons:
		return weapons.SchemaCurrent
	case meshjobs.JobFirstPerson:
		return firstperson.SchemaFirstPerson
	case meshjobs.JobSpartanPieces:
		return spartanpieces.SchemaPieces
	}
	return 0
}

// glbModule says whether a job key (quality suffix included) builds one map or variant GLB, the
// outputs mapmesh.BuildFormat stamps (the libraries, icons and sounds are folders).
func glbModule(key string) bool {
	module, _ := meshjobs.SplitQuality(key)
	if _, ok := recodeJobID(module); ok {
		return false
	}
	if _, ok := variantJobID(module); ok {
		return true
	}
	switch module {
	case meshjobs.JobVehicles, meshjobs.JobWeapons, meshjobs.JobWeaponsFull, meshjobs.JobFirstPerson, meshjobs.JobFirstPersonFull, meshjobs.JobSpartanPieces,
		meshjobs.JobWeaponIcons, meshjobs.JobHudIcons, meshjobs.JobRanks, meshjobs.JobBackdrop, meshjobs.JobAnnouncer:
		return false
	}
	return true
}

// meshJobsFor wires the mesh build runner to the store: the ready callback reports whether a
// module's output is on disk (a map's mesh file, or the weapon library's index), the
// destination maps a module to its output file, and the builder runs the real map build for a
// map module and the real weapon-library build for the weapons job. The weapons job shares the
// runner's queue with the map builds, so it never runs beside one.
func meshJobsFor(root *store.Root, gameRoot string, weaponKeys weapons.Catalog) (*meshjobs.Runner, error) {
	ready := func(module string) bool { return jobModuleReady(root, module) }
	dest := meshJobDest(root)
	r, err := meshjobs.New(crossProcessBuild(root, meshJobBuild(root, weaponKeys, dest)), gameRoot, ready)
	if err != nil {
		return nil, err
	}
	r.SetDest(dest)
	r.SetOutdated(func(module string) bool { return jobModuleOutdated(root, module) })
	r.SetOnQueue(noteQueuedBuild(root))
	return r, nil
}

// mapMeshBuild and variantBuild are the map and match-variant builders a job reaches with its
// module and quality (variables so a test can see what a job key reaches them with).
var (
	mapMeshBuild = buildMapMesh
	variantBuild = buildMatchVariant
)

// meshJobDest maps a job key (quality suffix included) to its output file or folder.
func meshJobDest(root *store.Root) func(string) string {
	return func(module string) string {
		module, quality := meshjobs.SplitQuality(module)
		if id, ok := recodeJobID(module); ok {
			p, _ := root.MatchReplayWritePath(id)
			return p
		}
		if id, ok := variantJobID(module); ok {
			return variantBuildDest(root, id, quality)
		}
		switch module {
		case meshjobs.JobVehicles:
			return filepath.Join(root.Dir(), "vehicles")
		case meshjobs.JobWeapons, meshjobs.JobWeaponsFull:
			return weapons.LibraryBuildDir(root.Dir())
		case meshjobs.JobFirstPerson, meshjobs.JobFirstPersonFull:
			return firstperson.LibraryBuildDir(root.Dir())
		case meshjobs.JobSpartanPieces:
			return filepath.Join(root.Dir(), "spartan-pieces")
		case meshjobs.JobWeaponIcons:
			return weaponicons.OutDir(root.Dir())
		case meshjobs.JobHudIcons:
			return weaponicons.HudOutDir(root.Dir())
		case meshjobs.JobRanks:
			return rankicons.OutDir(root.Dir())
		case meshjobs.JobBackdrop:
			return backdrop.OutDir(root.Dir())
		case meshjobs.JobAnnouncer:
			return soundsDir(root.Dir())
		}
		p, err := root.MeshPath(module, quality)
		if err != nil {
			return module + ".glb"
		}
		return p
	}
}

// meshJobBuild is the runner's builder: a job key (`<module>` or `<module>.high`) is split into
// its module and texture quality once, here. From a9612b0a (2026-11-21) to 2026-11-30 the key
// was stripped before the quality was read, so every High map and variant was built at the
// standard texture sizes into its .high file (Live Fire's High file: no image over 512).
func meshJobBuild(root *store.Root, weaponKeys weapons.Catalog, dest func(string) string) meshjobs.Builder {
	return func(ctx context.Context, key, game, out string) (meshjobs.BuildResult, error) {
		module, quality := meshjobs.SplitQuality(key)
		if id, ok := recodeJobID(module); ok {
			// A match's document re-decode: the stored film is decoded again by the current
			// decoder, in a child process (recodeInProcess -> recodeInChild), so the decoder's
			// memory guard stops the child, not the server. The child's progress lines reach
			// the runner's reporter; a failure leaves the stored document in place.
			result, err := recodeInProcess(ctx, root, id)
			if err != nil {
				noteRecodeFailed(id, err)
				noteRedone("match document re-decode failed", module, err.Error())
				slog.Warn("match re-code failed, serving the stored document", "id", id, "err", err)
			}
			return result, err
		}
		if glbModule(key) && module != "ctf_breaker" {
			// A map or variant GLB of format 2 or 3 is upgraded in place (images realigned,
			// format 2's geometry encoded). Breaker is left to the full build: its material
			// revision comes from reading the game.
			if s, ok, err := mapmesh.UpgradeFile(ctx, dest(key)); ok {
				return meshjobs.BuildResult{Bytes: s.Bytes, Triangles: s.Triangles}, err
			}
		}
		// Every build shares the KTX2 encode cache under the store: the library jobs share image
		// content across models (the first-person rigs' arm textures, the weapons in both weapon
		// libraries), and a map or variant rebuild (a BuildFormat bump, a changed export) gets its
		// unchanged images back instead of encoding all of them again. Maps were kept off it until
		// 2026-11-29 to save disk (about the size of their textures once more); Streets' rebuild
		// then spent 91 s re-encoding 1,839 images when 66 materials had changed.
		ctx = texcompress.WithEncodeCache(ctx, filepath.Join(root.Dir(), "cache", "ktx2"))
		if id, ok := variantJobID(module); ok {
			result, err := variantBuild(ctx, root, id, game, out, quality)
			if err != nil {
				slog.Warn("variant build failed", "id", id, "err", err)
			}
			return result, err
		}
		switch module {
		case meshjobs.JobVehicles:
			result, err := weapons.BuildVehicles(backgroundWorkersCtx(ctx), game, root.Dir(), weaponKeys.Map)
			return meshjobs.BuildResult{Bytes: result.Bytes}, err
		case meshjobs.JobWeapons:
			return buildWeaponLibrary(ctx, root, game, weaponKeys)
		case meshjobs.JobWeaponsFull:
			return buildWeaponLibraryFull(backgroundWorkersCtx(ctx), root, game, weaponKeys)
		case meshjobs.JobFirstPerson:
			return buildFirstPersonLibrary(ctx, root, game)
		case meshjobs.JobFirstPersonFull:
			return buildFirstPersonLibraryFull(backgroundWorkersCtx(ctx), root, game)
		case meshjobs.JobSpartanPieces:
			return buildSpartanPieceLibrary(ctx, root, game)
		case meshjobs.JobWeaponIcons:
			return buildWeaponIcons(ctx, root, game)
		case meshjobs.JobHudIcons:
			return buildHudIcons(ctx, root, game)
		case meshjobs.JobRanks:
			return buildRanks(ctx, root, game)
		case meshjobs.JobBackdrop:
			return buildBackdrop(ctx, root, game)
		case meshjobs.JobAnnouncer:
			return buildAnnouncer(ctx, root, game)
		}
		return mapMeshBuild(ctx, root, module, game, out, quality)
	}
}

// backgroundWorkersCtx caps a background job's pools at half the cores: weapons-full,
// first-person-full and the vehicles run after setup, while the viewer may be watching a
// film, so smooth playback outranks finishing them fast (parallel.WorkersFor reads the cap).
// The setup jobs keep every core.
func backgroundWorkersCtx(ctx context.Context) context.Context {
	n := runtime.NumCPU() / 2
	if n < 1 {
		n = 1
	}
	return parallel.WithWorkerCap(ctx, n)
}

// buildWeaponLibrary runs the setup weapons build into the store's weapons folder: it writes
// only the ranked weapons' models (the setup screen waits for this job), leaving the rest of
// the catalog to JobWeaponsFull. It is the weapons job's body in the mesh build runner.
func buildWeaponLibrary(ctx context.Context, root *store.Root, gameRoot string, keys weapons.Catalog) (meshjobs.BuildResult, error) {
	return buildWeaponLibraryWith(ctx, root, gameRoot, keys, true)
}

// buildWeaponLibraryFull runs the complete weapon library build (JobWeaponsFull, queued after
// setup) into the same weapons folder: no Only, so it rewrites the ranked models and adds the
// rest of the catalog, and recomputes the coatings table over every model. That is why it is a
// full build, not a build of the missing keys only. It first caches the charm files stored
// matches name but never fetched (backfillCharms), so its charm scan builds them; it runs in
// the background after setup, so that network wait holds no match open.
func buildWeaponLibraryFull(ctx context.Context, root *store.Root, gameRoot string, keys weapons.Catalog) (meshjobs.BuildResult, error) {
	backfillCharms(ctx, root)
	return buildWeaponLibraryWith(ctx, root, gameRoot, keys, false)
}

func buildWeaponLibraryWith(ctx context.Context, root *store.Root, gameRoot string, keys weapons.Catalog, rankedOnly bool) (meshjobs.BuildResult, error) {
	// The startup catalog names only the map: discover the game's weapon roster from it, as
	// build-weapons does. Without this the build wrote only the extras (body, grenades).
	if len(keys.Keys) == 0 {
		cat, err := weapons.Discover(ctx, keys.Map, gameRoot)
		if err != nil {
			restoreStaleCoatingLibrary(root.Dir(), meshjobs.JobWeapons)
			return meshjobs.BuildResult{}, fmt.Errorf("weapon roster: %w", err)
		}
		keys = cat
	}
	// The setup build writes only the ranked weapons' models (a ranked key the catalog does
	// not carry is logged and not built); the full build writes the whole catalog.
	var only []string
	if rankedOnly {
		only = weapons.RankedForCatalog(ctx, keys.Keys)
	}
	result, err := weapons.Build(ctx, weapons.Options{Catalog: keys, GameRoot: gameRoot, DataDir: root.Dir(), Only: only}, nil)
	if err == nil && result.Built == 0 {
		err = errors.New("weapon library build wrote no weapon model")
	}
	if err != nil {
		// Shared with the setup build on purpose: by the time the full build runs the
		// .stale folder is gone (the setup build removed or restored it), so these are no-ops
		// today, but they keep the failure trade-off (a stale library still renders; a
		// missing one renders nothing) if the queue order ever changes.
		restoreStaleCoatingLibrary(root.Dir(), meshjobs.JobWeapons)
		return meshjobs.BuildResult{}, err
	}
	removeStaleCoatingLibrary(root.Dir(), meshjobs.JobWeapons)
	return meshjobs.BuildResult{Bytes: result.Bytes, Triangles: 0}, nil
}

// buildFirstPersonLibrary runs the setup first-person build into the store's first-person
// folder: it writes only the ranked weapons' rigs (the setup screen waits for this job),
// leaving the rest of the game's roster to JobFirstPersonFull. It is the first-person
// job's body in the mesh build runner.
func buildFirstPersonLibrary(ctx context.Context, root *store.Root, gameRoot string) (meshjobs.BuildResult, error) {
	return buildFirstPersonLibraryWith(ctx, root, gameRoot, weapons.RankedKeys)
}

// buildFirstPersonLibraryFull runs the complete first-person library build
// (JobFirstPersonFull, queued after setup) into the same first-person folder: no Only, so
// it rewrites the ranked rigs and adds the rest of the roster, and leaves the index
// complete.
func buildFirstPersonLibraryFull(ctx context.Context, root *store.Root, gameRoot string) (meshjobs.BuildResult, error) {
	return buildFirstPersonLibraryWith(ctx, root, gameRoot, nil)
}

func buildFirstPersonLibraryWith(ctx context.Context, root *store.Root, gameRoot string, only []string) (meshjobs.BuildResult, error) {
	result, err := firstperson.Build(ctx, firstperson.Options{Map: firstMapModule(root), GameRoot: gameRoot, DataDir: root.Dir(), Only: only}, nil)
	if err != nil {
		restoreStaleCoatingLibrary(root.Dir(), meshjobs.JobFirstPerson)
		return meshjobs.BuildResult{}, err
	}
	removeStaleCoatingLibrary(root.Dir(), meshjobs.JobFirstPerson)
	return meshjobs.BuildResult{Bytes: result.Bytes, Triangles: 0}, nil
}

// buildSpartanPieceLibrary runs the Spartan armor piece library build into the
// store's spartan-pieces folder, opening the module index of the first map in the
// store (any installed map's index covers the game's globals, where the Spartan
// lives). It is the spartan-pieces job's body in the mesh build runner.
func buildSpartanPieceLibrary(ctx context.Context, root *store.Root, gameRoot string) (meshjobs.BuildResult, error) {
	result, err := spartanpieces.Build(ctx, spartanpieces.Options{Map: firstMapModule(root), GameRoot: gameRoot, DataDir: root.Dir()}, nil)
	if err != nil {
		restoreStaleCoatingLibrary(root.Dir(), meshjobs.JobSpartanPieces)
		return meshjobs.BuildResult{}, err
	}
	removeStaleCoatingLibrary(root.Dir(), meshjobs.JobSpartanPieces)
	return meshjobs.BuildResult{Bytes: result.Bytes, Triangles: result.Triangles}, nil
}

// buildWeaponIcons runs the weapon-icon build into the store's data directory. It is the
// weapon-icons job's body in the mesh build runner.
func buildWeaponIcons(ctx context.Context, root *store.Root, gameRoot string) (meshjobs.BuildResult, error) {
	entries, n, err := weaponicons.Build(ctx, gameRoot, root.Dir())
	if err != nil {
		return meshjobs.BuildResult{}, err
	}
	slog.InfoContext(ctx, "weapon icons built", "entries", entries, "bytes", n)
	return meshjobs.BuildResult{Bytes: int64(n), Triangles: 0}, nil
}

// buildHudIcons runs the HUD equipment/grenade icon build into the store's data directory.
// It is the hud-icons job's body in the mesh build runner.
func buildHudIcons(ctx context.Context, root *store.Root, gameRoot string) (meshjobs.BuildResult, error) {
	files, named, n, err := weaponicons.BuildHud(ctx, gameRoot, root.Dir())
	if err != nil {
		return meshjobs.BuildResult{}, err
	}
	slog.InfoContext(ctx, "hud icons built", "files", files, "named", named, "bytes", n)
	return meshjobs.BuildResult{Bytes: int64(n), Triangles: 0}, nil
}

// buildRanks runs the rank badge build into the store's data directory. It is the
// ranks job's body in the mesh build runner.
func buildRanks(ctx context.Context, root *store.Root, gameRoot string) (meshjobs.BuildResult, error) {
	files, n, err := rankicons.Build(ctx, gameRoot, root.Dir())
	if err != nil {
		return meshjobs.BuildResult{}, err
	}
	slog.InfoContext(ctx, "rank badges built", "files", files, "bytes", n)
	return meshjobs.BuildResult{Bytes: int64(n), Triangles: 0}, nil
}

// buildBackdrop runs the home backdrop build into the store's data directory. It is the
// backdrop job's body in the mesh build runner.
func buildBackdrop(ctx context.Context, root *store.Root, gameRoot string) (meshjobs.BuildResult, error) {
	files, n, err := backdrop.Build(ctx, gameRoot, root.Dir())
	if err != nil {
		return meshjobs.BuildResult{}, err
	}
	slog.InfoContext(ctx, "ring backdrop built", "files", files, "bytes", n)
	return meshjobs.BuildResult{Bytes: int64(n), Triangles: 0}, nil
}

// moveStaleCoatingLibrary moves the folders a stale coating library's build paints
// (coatingLibraryPainted) aside, each to <name>.stale, replacing any older one, so the normal build
// job makes them again. A rename to a folder target that already exists fails on Windows, so the
// older .stale is removed first. A removal that hits a symlink or junction is refused: the log says
// so and the folder stays in place (a stray .stale is inert: never served, never re-queued, and it
// replaces the older one on the next stale startup). It logs one line per folder. A stale library
// read from the old folder stays there, and is served until the new one is built.
func moveStaleCoatingLibrary(dataDir, module string) {
	for _, dir := range coatingLibraryPainted(dataDir, module) {
		if _, err := os.Lstat(dir); err != nil {
			continue
		}
		stale := dir + staleSuffix
		// Removing the older .stale first (and on Windows, even when the rename would fail
		// over an existing target) is what makes the replacement happen.
		if err := removeTreeRefusingSymlinks(stale, "previous stale library"); err != nil {
			slog.Warn("stale library not replaced", "folder", dir, "err", err)
		}
		if err := os.Rename(dir, stale); err != nil {
			slog.Warn("stale library not moved", "folder", dir, "err", err)
			continue
		}
		slog.Info("coating library stale: moved aside, rebuild queued", "folder", dir)
	}
}

// removeStaleCoatingLibrary removes a stale library's folders after its rebuild succeeded. A
// refusal to follow a symlink or junction leaves one in place (it is inert, and the next
// stale startup replaces it), logged.
func removeStaleCoatingLibrary(dataDir, module string) {
	for _, dir := range coatingLibraryPainted(dataDir, module) {
		stale := dir + staleSuffix
		if _, err := os.Lstat(stale); err != nil {
			continue
		}
		if err := removeTreeRefusingSymlinks(stale, "stale library"); err != nil {
			slog.Warn("stale library left in place", "folder", stale, "err", err)
		} else {
			slog.Info("stale library removed after rebuild", "folder", stale)
		}
	}
}

// restoreStaleCoatingLibrary puts a stale library's folders back when its rebuild failed: a stale
// library still renders (only some coatings are out of date), an absent one renders nothing.
// The failed build's partial folder is removed first (refusing symlinks and junctions); if
// that is refused, or no .stale folder exists, nothing is moved.
func restoreStaleCoatingLibrary(dataDir, module string) {
	for _, dir := range coatingLibraryPainted(dataDir, module) {
		stale := dir + staleSuffix
		if _, err := os.Lstat(stale); err != nil {
			continue
		}
		if err := removeTreeRefusingSymlinks(dir, "failed library build"); err != nil {
			slog.Warn("stale library not restored", "folder", dir, "err", err)
			continue
		}
		if err := os.Rename(stale, dir); err != nil {
			slog.Warn("stale library not restored", "folder", dir, "err", err)
			continue
		}
		slog.Warn("library rebuild failed: previous library restored", "folder", dir)
	}
}

// removeTreeRefusingSymlinks removes path (a library folder set aside by the startup) and
// everything under it, refusing to follow a symlink or a directory junction: any reparse
// point found in the walk leaves the tree untouched and its own error says so. It is the
// only code that deletes a .stale folder, and it never deletes anything outside it. The
// removal itself is safefs.RemoveTree, shared with the coatings setup.
func removeTreeRefusingSymlinks(path, what string) error {
	return safefs.RemoveTree(path, what)
}

// firstMapModule is the first map module key in the store, or "" when the store holds no
// match: the module index any installed map opens covers the game's weapons and globals.
func firstMapModule(root *store.Root) string {
	ms, err := root.ListMatches()
	if err != nil || len(ms) == 0 {
		return ""
	}
	return ms[0].MapModule
}
