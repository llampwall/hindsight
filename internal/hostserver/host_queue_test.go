// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package hostserver

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

const (
	queueMatchA = "00000000-0000-4000-8000-0000000000a1"
	queueMatchB = "00000000-0000-4000-8000-0000000000b2"
)

// blockedRunner is a runner whose builds wait until release is closed, so queued builds stay
// queued and their order can be read.
func blockedRunner(t *testing.T) *meshjobs.Runner {
	t.Helper()
	release := make(chan struct{})
	build := func(ctx context.Context, module, game, out string) (meshjobs.BuildResult, error) {
		select {
		case <-ctx.Done():
			return meshjobs.BuildResult{}, ctx.Err()
		case <-release:
		}
		return meshjobs.BuildResult{}, errors.New("not built in this test")
	}
	r, err := meshjobs.New(build, "", func(string) bool { return false })
	if err != nil {
		t.Fatal(err)
	}
	r.Start()
	t.Cleanup(func() {
		close(release)
		r.Stop(2 * time.Second)
	})
	return r
}

// queueHost is a host over a store with two registered matches (moda, modb) and the blocked
// runner, a build already running and two queued behind it.
func queueHost(t *testing.T) (*Host, *meshjobs.Runner) {
	t.Helper()
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for id, module := range map[string]string{queueMatchA: "moda", queueMatchB: "modb"} {
		if err := root.SaveMatchMeta(id, store.Match{MatchID: id, MapName: module, MapModule: module}); err != nil {
			t.Fatal(err)
		}
	}
	jobs := blockedRunner(t)
	x := &Host{h: serverHandlers{root: root, jobs: jobs}, jobs: jobs}
	jobs.Enqueue("running")
	for jobs.Snapshot("running").State != meshjobs.StateBuilding {
		time.Sleep(time.Millisecond)
	}
	jobs.Enqueue("first-in-line")
	jobs.Enqueue("second-in-line")
	return x, jobs
}

// A High request is a player waiting, so it goes ahead of the builds already queued; a
// Standard request is the host's synchronisation and queues behind them.
func TestPrepareHighGoesAheadOfTheQueue(t *testing.T) {
	x, jobs := queueHost(t)
	x.Prepare(queueMatchA, meshjobs.QualityStandard)
	if pos := jobs.Snapshot("moda").QueuePosition; pos != 3 {
		t.Fatalf("standard queue position = %d, want 3 (behind the queued builds)", pos)
	}
	st := x.Prepare(queueMatchB, meshjobs.QualityHigh)
	if pos := jobs.Snapshot(meshjobs.JobKey("modb", meshjobs.QualityHigh)).QueuePosition; pos != 1 {
		t.Fatalf("high queue position = %d, want 1 (ahead of the queued builds)", pos)
	}
	if st.State != StateQueued {
		t.Fatalf("Prepare answered %+v, want queued", st)
	}
}

// Cancel takes a queued build out of the queue and the match reads absent afterwards.
func TestCancelTakesAQueuedBuildOut(t *testing.T) {
	x, jobs := queueHost(t)
	x.Prepare(queueMatchA, meshjobs.QualityStandard)
	st := x.Cancel(queueMatchA, meshjobs.QualityStandard)
	if st.State != StateAbsent {
		t.Fatalf("after Cancel: %+v, want absent", st)
	}
	if got := jobs.Snapshot("moda").State; got == meshjobs.StateQueued {
		t.Fatalf("the module is still queued after Cancel")
	}
	// Asking again queues it again.
	if st := x.Prepare(queueMatchA, meshjobs.QualityStandard); st.State != StateQueued {
		t.Fatalf("Prepare after Cancel: %+v, want queued", st)
	}
}

// The libraries read absent until queued, building while one runs, unavailable without a game,
// and a running coatings setup reads as building.
func TestLibrariesStatus(t *testing.T) {
	x, jobs := queueHost(t)
	if st := x.LibrariesStatus(); st.State != StateAbsent {
		t.Fatalf("before PrepareLibraries: %+v, want absent", st)
	}
	jobs.Enqueue(meshjobs.JobRanks)
	if st := x.LibrariesStatus(); st.State != StateQueued {
		t.Fatalf("a library queued: %+v, want queued", st)
	}
	snaps := []meshjobs.Snapshot{{State: meshjobs.StateReady}, {State: meshjobs.StateAbsent}}
	if st := librariesStatus(snaps, false, true); st.State != StateBuilding {
		t.Fatalf("coatings setup running: %+v, want building", st)
	}
	if st := librariesStatus(snaps, true, true); st.State != StateUnavailable {
		t.Fatalf("no game: %+v, want unavailable even with a setup flag", st)
	}
	none := openTestHost(t, nil)
	if st := none.LibrariesStatus(); st.State != StateUnavailable {
		t.Fatalf("host without a game: %+v, want unavailable", st)
	}
}

// blockedHost is a host with one registered match on module whose runner is blocked.
func blockedHost(t *testing.T, module, id string) (*Host, *meshjobs.Runner) {
	t.Helper()
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := root.SaveMatchMeta(id, store.Match{MatchID: id, MapName: module, MapModule: module}); err != nil {
		t.Fatal(err)
	}
	jobs := blockedRunner(t)
	return &Host{h: serverHandlers{root: root, jobs: jobs}, jobs: jobs}, jobs
}

// waitBuildingModule waits until the runner is building module.
func waitBuildingModule(t *testing.T, jobs *meshjobs.Runner, module string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for jobs.Snapshot(module).State != meshjobs.StateBuilding {
		if time.Now().After(deadline) {
			t.Fatalf("%s never started building", module)
		}
		time.Sleep(time.Millisecond)
	}
}
