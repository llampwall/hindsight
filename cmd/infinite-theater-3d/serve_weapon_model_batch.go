// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// serve_weapon_model_batch.go builds a match's weapon models together, starting when the match's
// spartans are first served (the earliest point that knows each player's film weapon models): one
// background batch per kind (first person, firstperson.BuildWeaponModelRigs; third person,
// weapons.BuildWeaponModels), each with one arsenal open, the two kinds side by side. A request
// for a pair a batch is building waits for that build instead of starting a second one; a cached
// pair answers from its file without coming here. The files are the ones the per-request builds
// wrote (same names, same WeaponModelRevision).
package main

import (
	"context"
	"fmt"
	"errors"
	"log/slog"
	"net/http"
	"path/filepath"
	"runtime"
	"sync"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/armor"
	"github.com/llampwall/infinite-theater-3d/internal/firstperson"
	"github.com/llampwall/infinite-theater-3d/internal/parallel"
	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/internal/texcompress"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"
)

// weaponModelKind names which build a pair goes through.
type weaponModelKind int

const (
	weaponModelFirstPerson weaponModelKind = iota
	weaponModelThirdPerson
)

func (k weaponModelKind) String() string {
	if k == weaponModelFirstPerson {
		return "first-person"
	}
	return "third-person"
}

// weaponModelBuildFunc builds pairs of one kind (results in the pairs' order: the rig file name
// for first person, the GLB path for third person, or the pair's error). err is the batch's own.
type weaponModelBuildFunc func(ctx context.Context, mapKey string, pairs []weapons.WeaponModelPair) ([]string, []error, error)

// weaponModelBuild is one pair's build in flight; done closes once file and err are set.
type weaponModelBuild struct {
	done chan struct{}
	file string
	err  error
}

// weaponModelBatcher holds the pairs being built, per kind, and starts the batches.
type weaponModelBatcher struct {
	mu       sync.Mutex
	inFlight map[weaponModelKind]map[string]*weaponModelBuild
	build    map[weaponModelKind]weaponModelBuildFunc
	// cached says whether a pair of a kind already has a cached answer (file or marker).
	cached func(kind weaponModelKind, p weapons.WeaponModelPair) bool
	// matches holds each match's pairs, from its first start (status); failed the pairs whose last
	// build failed (an error, not a weapon model the game lacks: that one is a cached marker).
	matches map[string][]weapons.WeaponModelPair
	failed  map[weaponModelKind]map[string]bool
}

// newWeaponModelBatcher builds through the game builders over data directory dataDir.
func newWeaponModelBatcher(dataDir string) *weaponModelBatcher {
	// The builds share the KTX2 encode cache every library job uses (serve_jobs.go): a rig's arm
	// textures and a weapon's own textures are already there from the libraries, so only the
	// weapon model's own images encode. The cache is content-addressed: the same bytes come back.
	encodeCache := func(ctx context.Context) context.Context {
		return texcompress.WithEncodeCache(ctx, filepath.Join(dataDir, "cache", "ktx2"))
	}
	return &weaponModelBatcher{
		inFlight: map[weaponModelKind]map[string]*weaponModelBuild{},
		build: map[weaponModelKind]weaponModelBuildFunc{
			weaponModelFirstPerson: func(ctx context.Context, mapKey string, pairs []weapons.WeaponModelPair) ([]string, []error, error) {
				ctx = encodeCache(ctx)
				in := make([]firstperson.WeaponModelRigPair, len(pairs))
				for i, p := range pairs {
					in[i] = firstperson.WeaponModelRigPair{Weapon: p.Weapon, Record: weapons.WeaponModelRecordFor(p.Weapon), Model: p.WeaponModel, Key: p.Key()}
				}
				res, err := firstperson.BuildWeaponModelRigs(ctx, firstperson.Options{DataDir: dataDir, Map: mapKey}, in)
				files, errs := make([]string, len(res)), make([]error, len(res))
				for i, r := range res {
					files[i], errs[i] = r.File, r.Err
				}
				return files, errs, err
			},
			weaponModelThirdPerson: func(ctx context.Context, mapKey string, pairs []weapons.WeaponModelPair) ([]string, []error, error) {
				ctx = encodeCache(ctx)
				res, err := weapons.BuildWeaponModels(ctx, weapons.WeaponModelOptions{DataDir: dataDir, Map: mapKey}, pairs)
				files, errs := make([]string, len(res)), make([]error, len(res))
				for i, r := range res {
					files[i], errs[i] = r.Path, r.Err
				}
				return files, errs, err
			},
		},
		cached: func(kind weaponModelKind, p weapons.WeaponModelPair) bool {
			if kind == weaponModelFirstPerson {
				_, ok, _ := firstperson.WeaponModelRigFile(dataDir, p.Key())
				return ok
			}
			_, ok, _ := weapons.WeaponModelFile(dataDir, p)
			return ok
		},
	}
}

// weaponModelBuildContext is the context a batch runs under: not the request's (a batch outlives
// the request that started it and other requests wait on it), capped at GOMAXPROCS, since the
// match's load waits on it (the app lowers GOMAXPROCS while its libraries build).
func weaponModelBuildContext() context.Context {
	return parallel.WithWorkerCap(context.Background(), max(1, runtime.GOMAXPROCS(0)))
}

// start registers every pair of kind not cached and not in flight and builds them in one batch in
// the background; it returns at once. A pair already in flight keeps its build.
func (b *weaponModelBatcher) start(kind weaponModelKind, mapKey string, pairs []weapons.WeaponModelPair) {
	b.mu.Lock()
	todo, builds := b.registerLocked(kind, pairs)
	b.mu.Unlock()
	if len(todo) > 0 {
		go b.run(kind, mapKey, todo, builds)
	}
}

// registerLocked adds an in-flight build for each pair of kind not cached and not in flight.
func (b *weaponModelBatcher) registerLocked(kind weaponModelKind, pairs []weapons.WeaponModelPair) ([]weapons.WeaponModelPair, []*weaponModelBuild) {
	m := b.inFlight[kind]
	if m == nil {
		m = map[string]*weaponModelBuild{}
		b.inFlight[kind] = m
	}
	var todo []weapons.WeaponModelPair
	var builds []*weaponModelBuild
	for _, p := range pairs {
		if _, ok := m[p.Key()]; ok || b.cached(kind, p) {
			continue
		}
		e := &weaponModelBuild{done: make(chan struct{})}
		m[p.Key()] = e
		todo = append(todo, p)
		builds = append(builds, e)
	}
	return todo, builds
}

// run builds todo and settles each pair's build, then drops them from the in-flight table (the
// cache answers from then on).
func (b *weaponModelBatcher) run(kind weaponModelKind, mapKey string, todo []weapons.WeaponModelPair, builds []*weaponModelBuild) {
	t0 := time.Now()
	files, errs, err := b.build[kind](weaponModelBuildContext(), mapKey, todo)
	failed := 0
	for i, e := range builds {
		switch {
		case err != nil && (i >= len(files) || (files[i] == "" && errs[i] == nil)):
			e.err = err
		case i < len(files):
			e.file, e.err = files[i], errs[i]
		default:
			e.err = fmt.Errorf("weapon model batch: no result for %s", todo[i].Key())
		}
		if e.err != nil && !errors.Is(e.err, firstperson.ErrNoWeaponModelRig) && !errors.Is(e.err, weapons.ErrNoWeaponModel) {
			failed++
			slog.Warn("weapon model not built; its file is built again when asked for", "kind", kind.String(), "pair", todo[i].Key(), "err", e.err)
		}
	}
	b.mu.Lock()
	if b.failed == nil {
		b.failed = map[weaponModelKind]map[string]bool{}
	}
	if b.failed[kind] == nil {
		b.failed[kind] = map[string]bool{}
	}
	for i, p := range todo {
		if b.inFlight[kind][p.Key()] == builds[i] {
			delete(b.inFlight[kind], p.Key())
		}
		e := builds[i]
		b.failed[kind][p.Key()] = e.err != nil && !errors.Is(e.err, firstperson.ErrNoWeaponModelRig) && !errors.Is(e.err, weapons.ErrNoWeaponModel)
	}
	b.mu.Unlock()
	for _, e := range builds {
		close(e.done)
	}
	slog.Info("weapon model batch done", "kind", kind.String(), "pairs", len(todo), "failed_or_absent", failed,
		"took", time.Since(t0).Round(time.Millisecond), "err", err)
}

// wait answers pair of kind: the in-flight build's result when a batch is building it, else a
// build of its own (one pair, through the same table, so a second request waits on it too). ctx is
// the request's: it ends the wait, never the build.
func (b *weaponModelBatcher) wait(ctx context.Context, kind weaponModelKind, mapKey string, p weapons.WeaponModelPair) (string, error) {
	b.mu.Lock()
	e, ok := b.inFlight[kind][p.Key()]
	if !ok {
		todo, builds := b.registerLocked(kind, []weapons.WeaponModelPair{p})
		if len(todo) == 0 {
			// Cached since the caller looked: build the one pair, which answers from the cache.
			b.mu.Unlock()
			files, errs, err := b.build[kind](ctx, mapKey, []weapons.WeaponModelPair{p})
			if err != nil {
				return "", err
			}
			return files[0], errs[0]
		}
		e = builds[0]
		go b.run(kind, mapKey, todo, builds)
	}
	b.mu.Unlock()
	select {
	case <-e.done:
		return e.file, e.err
	case <-ctx.Done():
		return "", ctx.Err()
	}
}

// matchWeaponModelPairs lists the distinct (weapon, weapon model) pairs the players' film weapon
// tables name (each weapon coating with a weapon model).
func matchWeaponModelPairs(s armor.Spartans) []weapons.WeaponModelPair {
	seen := map[string]bool{}
	var out []weapons.WeaponModelPair
	for _, pl := range s.Players {
		for _, c := range pl.WeaponCoatings {
			if c.WeaponModel == "" {
				continue
			}
			p, ok := weapons.ParseWeaponModelKey(c.ModelKey + "@model-" + c.WeaponModel)
			if !ok || seen[p.Key()] {
				continue
			}
			seen[p.Key()] = true
			out = append(out, p)
		}
	}
	return out
}

// startMatchWeaponModels starts the match's weapon model batches, both kinds, when the server has a
// batcher and a map key to build from.
func (h serverHandlers) startMatchWeaponModels(s armor.Spartans) {
	if h.weaponModels == nil || h.weapKeys.Map == "" {
		return
	}
	pairs := matchWeaponModelPairs(s)
	h.weaponModels.startMatch(s.MatchID, h.weapKeys.Map, pairs)
}

// startMatch records match id's pairs (status) and starts both kinds' batches.
func (b *weaponModelBatcher) startMatch(id, mapKey string, pairs []weapons.WeaponModelPair) {
	b.mu.Lock()
	if b.matches == nil {
		b.matches = map[string][]weapons.WeaponModelPair{}
	}
	b.matches[id] = pairs
	b.mu.Unlock()
	if len(pairs) == 0 {
		return
	}
	b.start(weaponModelFirstPerson, mapKey, pairs)
	b.start(weaponModelThirdPerson, mapKey, pairs)
}

// weaponModelBuildsStatus is a match's weapon model builds, both kinds counted: Total pairs times
// two; Done cached (a file, or a marker for a weapon model the game lacks); Failed whose last build
// failed; Running in a batch now. Total - Done - Failed - Running are not started (a pair whose
// build was never asked for).
type weaponModelBuildsStatus struct {
	Known   bool `json:"known"`
	Total   int  `json:"total"`
	Done    int  `json:"done"`
	Failed  int  `json:"failed"`
	Running int  `json:"running"`
}

// status counts match id's pairs; Known false when no batch was started for it.
func (b *weaponModelBatcher) status(id string) weaponModelBuildsStatus {
	b.mu.Lock()
	defer b.mu.Unlock()
	pairs, ok := b.matches[id]
	if !ok {
		return weaponModelBuildsStatus{}
	}
	st := weaponModelBuildsStatus{Known: true, Total: 2 * len(pairs)}
	for _, kind := range []weaponModelKind{weaponModelFirstPerson, weaponModelThirdPerson} {
		for _, p := range pairs {
			switch {
			case b.cached(kind, p): // first: a pair of a running batch is done once its file is there
				st.Done++
			case b.inFlight[kind][p.Key()] != nil:
				st.Running++
			case b.failed[kind][p.Key()]:
				st.Failed++
			}
		}
	}
	return st
}

// handleMatchWeaponModelBuilds answers GET /api/matches/{id}/weapon-model-builds with the match's
// weapon model build status (weaponModelBuildsStatus). A match no batch was started for (its
// spartans not read yet) is read and started here, so the viewer can wait on this alone.
func (h serverHandlers) handleMatchWeaponModelBuilds(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !store.MatchIDValid(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid match id"})
		return
	}
	if h.weaponModels == nil || h.weapKeys.Map == "" {
		writeJSON(w, http.StatusOK, weaponModelBuildsStatus{Known: true})
		return
	}
	if st := h.weaponModels.status(id); st.Known {
		writeJSON(w, http.StatusOK, st)
		return
	}
	meta, err := h.root.MatchMeta(id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "match_not_found", "id": id})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	h.startMatchWeaponModels(matchSpartans(h.root, id, h.labelCat, meta.Players, time.Now()))
	writeJSON(w, http.StatusOK, h.weaponModels.status(id))
}
