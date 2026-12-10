// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// fetch_prefetch.go - the early build step of a fetch the user asked for: once a match's chunk_00,
// stats and map variant are stored, its map mesh and variant layer are queued at Standard
// quality, so they build while the rest of the film downloads and decodes. Opening the match
// then finds them built, or joins the build in progress (the runner never starts a second build
// of a key it already holds).
//
// This is not the build-everything-at-startup step serve_startup.go retired: it concerns the one
// match being fetched, at Standard only, through the runner's single queue (EnqueueSpeculative: an
// Enqueue behind the builds already queued), and runs only from a fetch the user started in the
// app.
//
// The builds read the match's summary (match.json), which the decode writes after them. Until it
// exists they read the summary built from chunk_00 here (earlyMatches); this file never writes
// match.json. A build that fails is logged by its runner and left unrecorded (EnqueueSpeculative),
// so the open builds the layer as it does without this step.

import (
	"context"
	"errors"
	"log/slog"
	"sync"

	"github.com/JGtm/halo-infinite-film-decoder/decfilm"

	"github.com/llampwall/infinite-theater-3d/internal/build"
	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// earlyMatchSet holds, per store, the summaries of the matches being fetched whose chunk_00 has
// been read and whose decode has not written match.json yet. An entry is the summary header the
// decode will save (matchOfIdentity), completed with the map version the stored stats name.
type earlyMatchSet struct {
	mu sync.Mutex
	m  map[string]map[string]store.Match // store directory -> match id -> summary
}

// earlyMatches is the process's set; the runner's builds and the fetch's early step share it.
var earlyMatches = &earlyMatchSet{m: map[string]map[string]store.Match{}}

func (s *earlyMatchSet) put(root *store.Root, meta store.Match) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.m[root.Dir()] == nil {
		s.m[root.Dir()] = map[string]store.Match{}
	}
	s.m[root.Dir()][meta.MatchID] = meta
}

func (s *earlyMatchSet) get(root *store.Root, id string) (store.Match, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	meta, ok := s.m[root.Dir()][id]
	return meta, ok
}

// forget drops a match's entry once its fetch is over: its summary is stored, or the fetch failed.
func (s *earlyMatchSet) forget(root *store.Root, id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.m[root.Dir()], id)
}

func (s *earlyMatchSet) list(root *store.Root) []store.Match {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]store.Match, 0, len(s.m[root.Dir()]))
	for _, meta := range s.m[root.Dir()] {
		out = append(out, meta)
	}
	return out
}

// matchMetaForBuild is the summary a map or variant build reads: the stored one, or, for a
// match whose decode has not saved it yet, the one the fetch's early step built from chunk_00.
// The stored summary always wins.
func matchMetaForBuild(root *store.Root, id string) (store.Match, error) {
	meta, err := root.MatchMeta(id)
	if err != nil {
		if early, ok := earlyMatches.get(root, id); ok && errors.Is(err, store.ErrNotFound) {
			return early, nil
		}
		return store.Match{}, err
	}
	return meta, nil
}

type buildPrefetchKey struct{}

// withBuildPrefetch gives a fetch the step to run once the match's chunk_00, stats and variant
// are stored. A fetch whose context carries none (the command line's) starts no build.
func withBuildPrefetch(ctx context.Context, fn func(context.Context, string)) context.Context {
	return context.WithValue(ctx, buildPrefetchKey{}, fn)
}

func buildPrefetchFrom(ctx context.Context) func(context.Context, string) {
	fn, _ := ctx.Value(buildPrefetchKey{}).(func(context.Context, string))
	return fn
}

// earlyIdentity reads the match's identity from its stored chunk_00 alone (the film's other
// chunks may be missing or still downloading), by the same resolution a decode and a host's
// registration use (build.IdentityOfChunk0 over mapIdentityInput).
func earlyIdentity(root *store.Root, id string) (build.Chunk0Identity, error) {
	chunkDir, err := root.MatchChunksDir(id)
	if err != nil {
		return build.Chunk0Identity{}, err
	}
	chunk0, err := decfilm.ReadFilmChunk(chunkDir, 0)
	if err != nil {
		return build.Chunk0Identity{}, err
	}
	return build.IdentityOfChunk0(mapIdentityInput(root, id, "", ""), chunk0)
}

// prefetchBuilds is the early build step. It reads the match's identity from its chunk_00,
// records the summary header for the builds, then queues the map mesh and, for a match that has a
// map variant, its variant layer, both at Standard quality. Nothing here fails the fetch: a step
// that cannot go on logs why and returns.
func (h serverHandlers) prefetchBuilds(ctx context.Context, id string) {
	if h.jobs == nil {
		return
	}
	ident, err := earlyIdentity(h.root, id)
	if err != nil {
		slog.WarnContext(ctx, "build prefetch skipped: map not resolved from chunk_00", "match_id", id, "err", err)
		return
	}
	if ident.MapModule == "" {
		slog.WarnContext(ctx, "build prefetch skipped: no map module", "match_id", id)
		return
	}
	meta := h.root.CompleteMatch(matchOfIdentity(id, ident))
	earlyMatches.put(h.root, meta)
	mapKey := meshjobs.JobKey(meshKeyOf(meta), meshjobs.QualityStandard)
	mapState := h.jobs.EnqueueSpeculative(mapKey).State
	variantState := meshjobs.State("")
	if hasMatchMvar(h.root, id) {
		variantState = h.jobs.EnqueueSpeculative(variantJobKey(id, meshjobs.QualityStandard)).State
	}
	slog.InfoContext(ctx, "build prefetched", "match_id", id, "map_module", meta.MapModule, "map_job", mapKey,
		"map_state", mapState, "variant_state", variantState, "quality", meshjobs.QualityStandard)
}
