// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"math"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
)

func TestProLifeStatsSkipsGaps(t *testing.T) {
	// 50 ms frames. 0->2: 3 units in 100 ms (30 u/s, moving); 2->3 still; a 2 s gap before
	// frame 50, whose 40 units are not travelled; 50->52: 3-4-5 horizontal plus 12 up.
	pts := []replay.Point{
		{T: 0, X: 0, Y: 0},
		{T: 2, X: 3, Y: 0},
		{T: 3, X: 3, Y: 0},
		{T: 50, X: 43, Y: 0, G: 2000},
		{T: 52, X: 46, Y: 4, Z: 12},
	}
	s := lifeStatsOf(pts, 0, 60, 50)
	near := func(name string, got, want float64) {
		t.Helper()
		if math.Abs(got-want) > 1e-6 {
			t.Errorf("%s = %v, want %v", name, got, want)
		}
	}
	near("PathH", s.PathH, 3+5)
	near("Path3D", s.Path3D, 3+13)
	near("GapS", s.GapS, 2)
	near("MovingS", s.MovingS, 0.1+0.1)
	near("MaxSpeedH", s.MaxSpeedH, 50) // 5 units in 100 ms
	near("AliveS", s.AliveS, 3)
	if s.Gaps != 1 || s.StartMs != 0 || s.EndMs != 3000 {
		t.Errorf("gaps %d start %d end %d", s.Gaps, s.StartMs, s.EndMs)
	}
}

func TestProZoomAtShot(t *testing.T) {
	tr := &replay.Track{StartFrame: 10, EndFrame: 100, Points: []replay.Point{{T: 10}, {T: 20, S: 1}, {T: 80}}}
	if lvl, ok := zoomAtShot(tr, 25, 50); !ok || lvl != 1 {
		t.Errorf("frame 25: %d %v, want 1 true", lvl, ok)
	}
	if _, ok := zoomAtShot(tr, 60, 50); ok {
		t.Error("frame 60: point 40 frames (2 s) old should be unknown")
	}
	if _, ok := zoomAtShot(tr, 5, 50); ok {
		t.Error("frame 5 is before the life")
	}
	if lvl, ok := zoomAtShot(tr, 85, 50); !ok || lvl != 0 {
		t.Errorf("frame 85: %d %v, want 0 true", lvl, ok)
	}
}

func TestProValidationJoin(t *testing.T) {
	a, b := &ledgerPlayer{XUID: "1"}, &ledgerPlayer{XUID: "2"}
	events := []ledgerEvent{
		{Kind: "kill", Actor: a, Target: b},
		{Kind: "kill", Actor: a, Target: b},
		{Kind: "death", Actor: b},
		{Kind: "death", Actor: b},
		{Kind: "lifeEnd", Actor: a},
		{Kind: "shot", Actor: a},
	}
	rows := proValidationRows("m", events, map[string]proKD{"1": {Kills: 2}, "2": {Deaths: 3}})
	if len(rows) != 2 {
		t.Fatalf("rows = %d", len(rows))
	}
	if r := rows[0]; r["xuid"] != "1" || r["kills_ours"] != "2" || r["kills_service"] != "2" || r["deaths_ours"] != "0" {
		t.Errorf("row 1 = %v", r)
	}
	if r := rows[1]; r["deaths_ours"] != "2" || r["deaths_service"] != "3" {
		t.Errorf("row 2 = %v", r)
	}
	if got := proValidationSummary(rows); got != "2 player rows: kills agree 2 (100.0%), deaths agree 1 (50.0%), both 1 (50.0%)" {
		t.Errorf("summary = %q", got)
	}
}
