// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_forgeprobes.go — backfills a stored Forge match's light probes (lightprobes.blob) and\n// reflection cubes (cubemap.blob).
//
// A map published on a Forge canvas carries its own baked light probes, fetched beside its
// map.mvar when the match is fetched (fetchArtifacts). A match stored before that fetch existed
// has the variant but not the probes, so its world mesh draws with the canvas's. When such a
// match's world mesh is picked or built, its probes are fetched once through the same discovery
// call (haloapi.Client.MapFiles); forgeProbesPending then rebuilds the stored mesh with them.

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"sync"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/haloapi"
	"github.com/llampwall/infinite-theater-3d/internal/meshbuild"
	"github.com/llampwall/infinite-theater-3d/internal/store"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// forgeProbesClient is the Halo API client a backfill fetches with; an error (signed out,
// offline) skips the backfill quietly. Tests replace it.
var forgeProbesClient = func(ctx context.Context, root *store.Root) (*haloapi.Client, error) {
	api, _, err := apiClient(ctx, root.Dir())
	return api, err
}

// forgeProbesTimeout bounds one backfill, so a slow service delays a match open by at most that.
const forgeProbesTimeout = 20 * time.Second

// forgeProbesTried holds the matches whose backfill ran in this process (fetched, absent or
// failed): each is tried at most once per run.
var forgeProbesTried = struct {
	sync.Mutex
	ids map[string]bool
}{ids: map[string]bool{}}

// backfillForgeProbesFor backfills the probes of the stored match the Forge world mesh `key` is
// built from (forgeMeshMatch), when that match lacks them.
func backfillForgeProbesFor(ctx context.Context, root *store.Root, key string) {
	if m, ok := forgeMeshMatch(root, key); ok {
		backfillForgeProbes(ctx, root, m)
	}
}

// backfillForgeProbes fetches the light probes of the Forge map a stored match was played on and
// writes them beside its map.mvar, when the match has the variant but not the probes. It returns
// whether the probes were written. It runs at most once per match per process; a failure logs a
// warning and the mesh builds with the canvas's probes as before.
func backfillForgeProbes(ctx context.Context, root *store.Root, m store.Match) bool {
	needProbes, needCubes := !hasMatchForgeProbes(root, m.MatchID), !hasMatchForgeCubes(root, m.MatchID)
	if !meshbuild.IsForgeCanvas(m.MapModule) || !store.MatchIDValid(m.MatchID) || !hasMatchMvar(root, m.MatchID) || (!needProbes && !needCubes) {
		return false
	}
	forgeProbesTried.Lock()
	if forgeProbesTried.ids[m.MatchID] {
		forgeProbesTried.Unlock()
		return false
	}
	forgeProbesTried.ids[m.MatchID] = true
	forgeProbesTried.Unlock()

	// The map's asset id and version come from the match's stored stats, as fetchArtifacts
	// reads them (matchFacts).
	raw, err := os.ReadFile(variantPath(root, m.MatchID, "stats-full.json"))
	if err != nil {
		slog.Warn("forge probes backfill: no stored match stats", "id", m.MatchID, "err", err)
		return false
	}
	_, mapID, mapVersion, _, err := matchFacts(raw)
	if err != nil || mapID == "" {
		slog.Warn("forge probes backfill: no map asset in the match stats", "id", m.MatchID, "err", err)
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, forgeProbesTimeout)
	defer cancel()
	api, err := forgeProbesClient(ctx, root)
	if err != nil || api == nil {
		slog.Info("forge probes backfill skipped: no Halo API client", "id", m.MatchID, "err", err)
		return false
	}
	files, err := api.MapFiles(ctx, mapID, mapVersion)
	if err != nil {
		slog.Warn("forge probes backfill failed, the canvas's probes stay", "id", m.MatchID, "map", mapID, "version", mapVersion, "err", err)
		return false
	}
	wrote := false
	if needCubes {
		// A map whose listing has no cubemap.blob gets an empty one, so later runs know it was
		// asked (hasMatchForgeCubes) and the readers treat it as none.
		if files.CubemapsErr != nil {
			slog.Warn("forge cubemaps backfill failed, captured probes stay", "id", m.MatchID, "map", mapID, "err", files.CubemapsErr)
		} else if err = root.WriteFile(variantPath(root, m.MatchID, haloapi.CubemapsFile), files.Cubemaps); err != nil {
			slog.Warn("forge cubemaps backfill: write failed", "id", m.MatchID, "err", err)
		} else {
			wrote = len(files.Cubemaps) > 0
			slog.Info("forge cubemaps backfilled", "id", m.MatchID, "map", mapID, "version", mapVersion, "bytes", len(files.Cubemaps))
		}
	}
	if !needProbes {
		return wrote
	}
	err = files.LightProbesErr
	if err == nil && files.LightProbes == nil {
		err = errors.New("the map has no light probes")
	}
	if err != nil {
		slog.Warn("forge probes backfill failed, the canvas's probes stay", "id", m.MatchID, "map", mapID, "version", mapVersion, "err", err)
		return wrote
	}
	if err = root.WriteFile(variantPath(root, m.MatchID, himap.FichierSondesForge), files.LightProbes); err != nil {
		slog.Warn("forge probes backfill: write failed", "id", m.MatchID, "err", err)
		return wrote
	}
	slog.Info("forge probes backfilled", "id", m.MatchID, "map", mapID, "version", mapVersion, "bytes", len(files.LightProbes))
	return true
}

// hasMatchForgeCubes reports whether a stored match holds its Forge map's cubemap.blob, fetched
// beside its map.mvar; an empty file means the map was asked and has none.
func hasMatchForgeCubes(root *store.Root, id string) bool {
	_, err := os.Stat(variantPath(root, id, haloapi.CubemapsFile))
	return err == nil
}
