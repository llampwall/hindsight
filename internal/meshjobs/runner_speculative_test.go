// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package meshjobs

import (
	"errors"
	"testing"
	"time"
)

// TestRunnerSpeculativeFailureIsNotRecorded: a speculative build that fails is logged and leaves
// the module absent, as if never tried, so a later request builds it; the same failure after a
// request has joined the build is recorded like any other.
func TestRunnerSpeculativeFailureIsNotRecorded(t *testing.T) {
	f := newFakeStore(t)
	f.fail["moda"] = errors.New("boom: moda")
	r := runnerOf(t, f)
	r.Start()
	defer r.Stop(2 * time.Second)

	r.EnqueueSpeculative("moda")
	waitState(t, r, "moda", StateAbsent)
	if s := r.Snapshot("moda"); s.Error != "" {
		t.Fatalf("a speculative failure was recorded: %+v", s)
	}
	// The request that comes later builds it, and it succeeds.
	r.EnqueueFirst("moda")
	waitState(t, r, "moda", StateReady)

	f.mu.Lock()
	f.fail["modb"] = errors.New("boom: modb")
	f.delay = 50 * time.Millisecond
	f.mu.Unlock()
	r.EnqueueSpeculative("modb")
	r.EnqueueFirst("modb") // a request joins the speculative build
	waitState(t, r, "modb", StateFailed)

	f.mu.Lock()
	f.fail["modc"] = errors.New("boom: modc")
	f.mu.Unlock()
	r.EnqueueSpeculative("modc")
	r.Enqueue("modc") // so does an ordinary request
	waitState(t, r, "modc", StateFailed)
}

// TestRunnerSpeculativeIsAnOrdinaryBackgroundBuild: it queues behind the builds already queued,
// joins a build already queued, builds once, and reads ready when it succeeds.
func TestRunnerSpeculativeIsAnOrdinaryBackgroundBuild(t *testing.T) {
	f := newFakeStore(t)
	f.delay = 30 * time.Millisecond
	r := runnerOf(t, f)
	r.Start()
	defer r.Stop(2 * time.Second)

	r.Enqueue("moda")
	r.EnqueueSpeculative("modb")
	r.EnqueueSpeculative("modb")
	r.Enqueue("modc")
	if s := r.Snapshot("modb"); s.State != StateQueued && s.State != StateBuilding {
		t.Fatalf("modb = %+v", s)
	}
	waitState(t, r, "modc", StateReady)
	waitState(t, r, "modb", StateReady)
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.builds["modb"] != 1 || f.builds["moda"] != 1 || f.builds["modc"] != 1 {
		t.Fatalf("builds = %v, want one each", f.builds)
	}
}

// TestRunnerCancelledSpeculativeBuildForgetsItsMark: a speculative module taken out of the queue
// and asked for again by a request fails as a recorded failure, not as a speculative one.
func TestRunnerCancelledSpeculativeBuildForgetsItsMark(t *testing.T) {
	f := newFakeStore(t)
	f.delay = 60 * time.Millisecond
	r := runnerOf(t, f)
	r.Start()
	defer r.Stop(2 * time.Second)

	r.Enqueue("moda") // runs first, so modb stays queued
	r.EnqueueSpeculative("modb")
	if !r.Cancel("modb") {
		t.Fatal("the queued speculative module was not cancelled")
	}
	f.mu.Lock()
	f.fail["modb"] = errors.New("boom: modb")
	f.mu.Unlock()
	r.Enqueue("modb")
	waitState(t, r, "modb", StateFailed)
}
