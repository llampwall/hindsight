// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
package replay

import "testing"

// TestBuildRoundClockRunsStopsRestarts: a clock that runs, stops and restarts (a round reset)
// produces one change point per actual change, never one per sample.
func TestBuildRoundClockRunsStopsRestarts(t *testing.T) {
	samples := []RoundClockSample{
		{T: 0, RemainingS: 300, LimitS: 300, Rate: 6}, // running
		{T: 1, RemainingS: 299, LimitS: 300, Rate: 6}, // still running: a change (RemainingS)
		{T: 2, RemainingS: 299, LimitS: 300, Rate: 6}, // no change: dropped
		{T: 3, RemainingS: 299, LimitS: 300, Rate: 1}, // paused: a change (Rate)
		{T: 4, RemainingS: 299, LimitS: 300, Rate: 1}, // still paused: dropped
		{T: 5, RemainingS: 299, LimitS: 300, Rate: 6}, // resumed: a change (Rate)
		{T: 6, RemainingS: 300, LimitS: 300, Rate: 6}, // round reset (restart): a change (RemainingS)
	}
	got := buildRoundClockSeries(samples)
	want := []RoundClockPoint{
		{T: 0, RemainingS: 300, LimitS: 300, Rate: 6},
		{T: 1, RemainingS: 299, LimitS: 300, Rate: 6},
		{T: 3, RemainingS: 299, LimitS: 300, Rate: 1},
		{T: 5, RemainingS: 299, LimitS: 300, Rate: 6},
		{T: 6, RemainingS: 300, LimitS: 300, Rate: 6},
	}
	if len(got) != len(want) {
		t.Fatalf("got %d points, want %d: %+v", len(got), len(want), got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("point %d: got %+v, want %+v", i, got[i], want[i])
		}
	}
}

// TestBuildRoundClockEmptyPublishesNothing: a film without the component (no samples) must not
// publish a RoundClock at all — the document root stays omitempty.
func TestBuildRoundClockEmptyPublishesNothing(t *testing.T) {
	if rc := BuildRoundClock(nil, nil); rc != nil {
		t.Fatalf("expected nil RoundClock for no samples, got %+v", rc)
	}
	if rc := BuildRoundClock([]RoundClockSample{}, []RoundClockSample{{T: 0, RemainingS: 60, LimitS: 60, Rate: 6}}); rc != nil {
		t.Fatalf("expected nil RoundClock when the round samples are empty even with overtime samples, got %+v", rc)
	}
}

// TestBuildRoundClockOvertimeSameShape: overtime folds the same way, independently of the round
// clock, and is absent when the caller supplies none.
func TestBuildRoundClockOvertimeSameShape(t *testing.T) {
	round := []RoundClockSample{{T: 0, RemainingS: 300, LimitS: 300, Rate: 6}}
	rc := BuildRoundClock(round, nil)
	if rc == nil || len(rc.Overtime) != 0 {
		t.Fatalf("expected an empty overtime series with no overtime samples, got %+v", rc)
	}
	overtime := []RoundClockSample{
		{T: 10, RemainingS: 60, LimitS: 60, Rate: 6},
		{T: 11, RemainingS: 59, LimitS: 60, Rate: 6},
	}
	rc = BuildRoundClock(round, overtime)
	if rc == nil || len(rc.Overtime) != 2 {
		t.Fatalf("expected 2 overtime points, got %+v", rc)
	}
}
