// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package meshjobs

import (
	"context"
	"errors"
	"testing"
	"time"
)

// gatedRunner is a runner whose builds block until the test closes the gate, so queued modules
// stay queued.
func gatedRunner(t *testing.T) (*Runner, chan struct{}) {
	t.Helper()
	gate := make(chan struct{})
	build := func(ctx context.Context, module, game, out string) (BuildResult, error) {
		select {
		case <-ctx.Done():
			return BuildResult{}, ctx.Err()
		case <-gate:
		}
		return BuildResult{}, errors.New("not built in this test")
	}
	r, err := New(build, "", func(string) bool { return false })
	if err != nil {
		t.Fatal(err)
	}
	r.Start()
	t.Cleanup(func() {
		close(gate)
		r.Stop(2 * time.Second)
	})
	return r, gate
}

// TestExclusive: with a busy active build nothing runs and nothing is dropped; otherwise the
// dropped modules leave the queue (and the runner no longer counts them as accepted work), the
// others keep their order, and fn sees the active module.
func TestExclusive(t *testing.T) {
	r, _ := gatedRunner(t)
	r.Enqueue("a")
	waitBuilding(t, r, "a")
	r.Enqueue("keep")
	r.Enqueue("drop")

	ran := r.Exclusive(func(string) bool { return true }, func(active string) bool { return active == "a" }, func(string) {
		t.Error("fn ran while the active build is busy")
	})
	if ran {
		t.Fatal("Exclusive ran over a busy build")
	}
	if s := r.Snapshot("drop"); s.State != StateQueued {
		t.Fatalf("drop = %s, want still queued after a refused Exclusive", s.State)
	}

	var seen string
	ran = r.Exclusive(func(m string) bool { return m == "drop" }, func(string) bool { return false }, func(active string) { seen = active })
	if !ran || seen != "a" {
		t.Fatalf("Exclusive = %v with active %q, want true and a", ran, seen)
	}
	if s := r.Snapshot("drop"); s.State != StateAbsent {
		t.Fatalf("drop = %s, want absent", s.State)
	}
	if s := r.Snapshot("keep"); s.State != StateQueued || s.QueuePosition != 1 {
		t.Fatalf("keep = %s at %d, want queued first", s.State, s.QueuePosition)
	}
	if _, total := r.Progress(); total != 2 {
		t.Fatalf("accepted total = %d, want 2 (a and keep)", total)
	}
}

// TestExclusiveKeepsTheAwaitedHead: taking an awaited module out of the queue gives its place
// back, so the next awaited module still goes ahead of the background ones.
func TestExclusiveKeepsTheAwaitedHead(t *testing.T) {
	r, _ := gatedRunner(t)
	r.Enqueue("run")
	waitBuilding(t, r, "run")
	r.Enqueue("bg")
	r.EnqueueFirst("u1")
	r.Exclusive(func(m string) bool { return m == "u1" }, func(string) bool { return false }, func(string) {})
	r.EnqueueFirst("u2")
	if s := r.Snapshot("u2"); s.QueuePosition != 1 {
		t.Fatalf("u2 at %d, want 1", s.QueuePosition)
	}
	if s := r.Snapshot("bg"); s.QueuePosition != 2 {
		t.Fatalf("bg at %d, want 2", s.QueuePosition)
	}
}

// With nothing running, fn runs and sees no active module.
func TestExclusiveIdle(t *testing.T) {
	r, _ := gatedRunner(t)
	seen := "unset"
	if !r.Exclusive(func(string) bool { return false }, func(string) bool { return true }, func(active string) { seen = active }) || seen != "" {
		t.Fatalf("idle Exclusive: active %q", seen)
	}
}
