// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/armor"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"
)

// TestWeaponModelBatchSharesBuilds — the match's pairs build in one batch per kind; a request for
// a pair the batch is building waits for it (no second build); a request for a pair outside the
// batch builds it alone.
func TestWeaponModelBatchSharesBuilds(t *testing.T) {
	release := make(chan struct{})
	var mu sync.Mutex
	built := map[weaponModelKind][]string{}
	var calls atomic.Int32
	cachedSet := map[string]bool{}
	fake := func(kind weaponModelKind) weaponModelBuildFunc {
		return func(ctx context.Context, mapKey string, pairs []weapons.WeaponModelPair) ([]string, []error, error) {
			calls.Add(1)
			<-release
			files, errs := make([]string, len(pairs)), make([]error, len(pairs))
			mu.Lock()
			for i, p := range pairs {
				built[kind] = append(built[kind], p.Key())
				files[i] = kind.String() + "/" + p.Key()
				cachedSet[kind.String()+p.Key()] = true
			}
			mu.Unlock()
			return files, errs, nil
		}
	}
	b := &weaponModelBatcher{
		inFlight: map[weaponModelKind]map[string]*weaponModelBuild{},
		build:    map[weaponModelKind]weaponModelBuildFunc{weaponModelFirstPerson: fake(weaponModelFirstPerson), weaponModelThirdPerson: fake(weaponModelThirdPerson)},
		cached: func(kind weaponModelKind, p weapons.WeaponModelPair) bool {
			mu.Lock()
			defer mu.Unlock()
			return cachedSet[kind.String()+p.Key()]
		},
	}
	s := armor.Spartans{Players: []armor.Spartan{
		{WeaponCoatings: []armor.WeaponCoating{{ModelKey: "0a1992bc", WeaponModel: "988a28d1"}, {ModelKey: "6acdc44d", WeaponModel: "0a5f63ab"}, {ModelKey: "2b1824d5"}}},
		{WeaponCoatings: []armor.WeaponCoating{{ModelKey: "0a1992bc", WeaponModel: "988a28d1"}}},
	}}
	pairs := matchWeaponModelPairs(s)
	if len(pairs) != 2 {
		t.Fatalf("pairs: %v", pairs)
	}
	b.start(weaponModelFirstPerson, "m", pairs)
	b.start(weaponModelThirdPerson, "m", pairs)
	b.start(weaponModelFirstPerson, "m", pairs) // a second spartans read: already in flight
	if got := calls.Load(); got > 2 {
		t.Fatalf("builds started: %d, want 2", got)
	}
	got := make(chan string, 1)
	go func() {
		f, err := b.wait(context.Background(), weaponModelFirstPerson, "m", pairs[0])
		if err != nil {
			t.Error(err)
		}
		got <- f
	}()
	time.Sleep(20 * time.Millisecond)
	// A pair whose file is there counts as done while its batch still runs.
	b.mu.Lock()
	b.matches = map[string][]weapons.WeaponModelPair{"m1": pairs}
	b.mu.Unlock()
	mu.Lock()
	cachedSet[weaponModelFirstPerson.String()+pairs[1].Key()] = true
	mu.Unlock()
	if st := b.status("m1"); st.Done != 1 || st.Running != 3 {
		t.Fatalf("status of a running batch: %+v, want 1 done and 3 running", st)
	}
	close(release)
	if f := <-got; f != "first-person/0a1992bc@model-988a28d1" {
		t.Fatalf("waited file: %q", f)
	}
	// Both batches settle and leave nothing in flight.
	deadline := time.Now().Add(2 * time.Second)
	for {
		b.mu.Lock()
		n := len(b.inFlight[weaponModelFirstPerson]) + len(b.inFlight[weaponModelThirdPerson])
		b.mu.Unlock()
		if n == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("still in flight: %d", n)
		}
		time.Sleep(5 * time.Millisecond)
	}
	if calls.Load() != 2 {
		t.Fatalf("builds: %d, want 2 (one batch per kind)", calls.Load())
	}
	mu.Lock()
	if len(built[weaponModelFirstPerson]) != 2 || len(built[weaponModelThirdPerson]) != 2 {
		t.Fatalf("built: %v", built)
	}
	mu.Unlock()
	// The status route's counts: both kinds of both pairs built.
	b.mu.Lock()
	b.matches = map[string][]weapons.WeaponModelPair{"m1": pairs}
	b.mu.Unlock()
	if st := b.status("m1"); !st.Known || st.Total != 4 || st.Done != 4 || st.Running != 0 || st.Failed != 0 {
		t.Fatalf("status: %+v", st)
	}
	if st := b.status("other"); st.Known {
		t.Fatalf("unknown match: %+v", st)
	}
	// A pair outside any batch builds on its own request.
	other := weapons.WeaponModelPair{Weapon: 0x2b1824d5, WeaponModel: 0x18a893e1}
	if f, err := b.wait(context.Background(), weaponModelThirdPerson, "m", other); err != nil || f != "third-person/2b1824d5@model-18a893e1" {
		t.Fatalf("own build: %q %v", f, err)
	}
}
