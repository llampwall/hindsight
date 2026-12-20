// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"math"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/internal/callouts"
)

func TestProReportCalloutOf(t *testing.T) {
	square := func(x0, y0, s float64) [][2]float64 {
		return [][2]float64{{x0, y0}, {x0 + s, y0}, {x0 + s, y0 + s}, {x0, y0 + s}}
	}
	zones := []callouts.Zone{
		{EN: "Big", Polygon: square(0, 0, 10), ZBottom: 0, ZTop: 5},
		{EN: "Small", Polygon: square(2, 2, 2), ZBottom: 0, ZTop: 5},
		{EN: "Upper", Polygon: square(0, 0, 10), ZBottom: 5, ZTop: 9},
	}
	cases := []struct {
		p    proPoint
		want string
	}{
		{proPoint{1, 1, 1}, "Big"},
		{proPoint{3, 3, 1}, "Small"}, // the smallest overlapping zone wins
		{proPoint{1, 1, 7}, "Upper"}, // the z slice picks the floor
		{proPoint{11, 1, 1}, "(none)"},
		{proPoint{1, 1, 10}, "(none)"},
	}
	for _, c := range cases {
		if got := proCalloutOf(zones, c.p); got != c.want {
			t.Errorf("%+v: got %s, want %s", c.p, got, c.want)
		}
	}
	tri := [][2]float64{{0, 0}, {4, 0}, {0, 4}}
	if !proInPolygon(tri, 1, 1) || proInPolygon(tri, 3, 3) {
		t.Fatal("triangle test")
	}
}

func TestProReportSpeedOf(t *testing.T) {
	// 33 ms frames: 30 frames is 0.99 s.
	pts := []replay.Point{
		{T: 0, X: 0, Y: 0},
		{T: 30, X: 2, Y: 0},          // 2.02 wu/s: kept, moving
		{T: 60, X: 2, Y: 0.1},        // 0.10 wu/s: kept, standing
		{T: 90, X: 50, Y: 0.1},       // 48 wu/s: over the cap, removed
		{T: 300, X: 60, Y: 0, G: 50}, // after a gap: skipped, 0.05 s gap
		{T: 330, X: 61, Y: 0},        // 1.01 wu/s: kept, moving
	}
	s := proSpeedOf(pts, 33, 10, 0.5)
	near := func(a, b float64) bool { return math.Abs(a-b) < 1e-6 }
	if !near(s.ObservedS, 2.97) || !near(s.Dist, 3.1) || !near(s.MovingS, 1.98) || !near(s.MovingDist, 3) {
		t.Fatalf("kept = %+v", s)
	}
	if s.CappedSegment != 1 || !near(s.CappedDist, 48) || !near(s.CappedS, 0.99) || !near(s.GapS, 0.05) {
		t.Fatalf("removed = %+v", s)
	}
	mean, moving, share := proSpeedMeans(s)
	if !near(mean, 3.1/2.97) || !near(moving, 3/1.98) || !near(share, 1.98/2.97) {
		t.Fatalf("means %v %v %v", mean, moving, share)
	}
}

func TestProReportCalibPixel(t *testing.T) {
	// himap.CalageDuRendu: x = X0 + (px+0.5)*MPP, y = Y0 - (py+0.5)*MPP.
	c := proCalib{X0: -10, Y0: 30, MPP: 0.04}
	px, py := c.pixel(-10+(12+0.5)*0.04, 30-(7+0.5)*0.04)
	if math.Abs(px-12) > 1e-9 || math.Abs(py-7) > 1e-9 {
		t.Fatalf("pixel = %v, %v", px, py)
	}
	// North (larger y) is up: a larger y gives a smaller row.
	_, a := c.pixel(0, 10)
	_, b := c.pixel(0, 11)
	if b >= a {
		t.Fatal("y is not flipped")
	}
}
