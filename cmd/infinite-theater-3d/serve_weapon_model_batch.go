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
	"log/slog"
	"runtime"
	"sync"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/armor"
	"github.com/llampwall/infinite-theater-3d/internal/firstperson"
	"github.com/llampwall/infinite-theater-3d/internal/parallel"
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
}

// newWeaponModelBatcher builds through the game builders over data directory dataDir.
func newWeaponModelBatcher(dataDir string) *weaponModelBatcher {
	return &weaponModelBatcher{
		inFlight: map[weaponModelKind]map[string]*weaponModelBuild{},
		build: map[weaponModelKind]weaponModelBuildFunc{
			weaponModelFirstPerson: func(ctx context.Context, mapKey string, pairs []weapons.WeaponModelPair) ([]string, []error, error) {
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

// weaponModelBuildContext is the context a batch runs under: not the request's (a batch outlives the request
// that started it and other requests wait on it), with half the cores, as the background library
// builds take, since a viewer may be loading or playing beside it.
func weaponModelBuildContext() context.Context {
	n := runtime.GOMAXPROCS(0) / 2
	if n < 1 {
		n = 1
	}
	return parallel.WithWorkerCap(context.Background(), n)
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
		if e.err != nil {
			failed++
		}
	}
	b.mu.Lock()
	for i, p := range todo {
		if b.inFlight[kind][p.Key()] == builds[i] {
			delete(b.inFlight[kind], p.Key())
		}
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
	if len(pairs) == 0 {
		return
	}
	h.weaponModels.start(weaponModelFirstPerson, h.weapKeys.Map, pairs)
	h.weaponModels.start(weaponModelThirdPerson, h.weapKeys.Map, pairs)
}
