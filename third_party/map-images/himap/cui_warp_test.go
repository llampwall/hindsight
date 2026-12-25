// LOCAL-CHANGE (infinite-theater-3d): carried from the Library's mapextractor/internal/himap by
// tools/sync-library-himap.mjs at CuiLayoutSolverRevision (see third_party/README.md); do not edit.
package himap

import (
	"math"
	"testing"
)

// The two entries Hindsight draws with (uihg 0000397e warp params [4] e2d732b0, the shield screen,
// and [1] fe55f816, the mode screens; its model/hudWarp.ts), and [0] for the worked example.
var (
	warpShield = CuiWarp{Scale: [3]float64{0.98, 1, 0.44}, Center: [3]float64{0, 0, 1}, Offset: [3]float64{0, 0, 0.86}}
	warpMode   = CuiWarp{Scale: [3]float64{0.875, 0.91, 0.71}, Center: [3]float64{0, 0, 0.15}, Offset: [3]float64{0, 0, 0.16}, Descale: 0.0065}
	warp0      = CuiWarp{Scale: [3]float64{0.36, 0.36, 0.08}, Center: [3]float64{0, 0, 0.15}, Offset: [3]float64{0, 0, 0.88}}
)

// TestLayoutWarp pins the cases Hindsight's hudWarp.test.ts pins, so the two implementations
// agree, plus docs/research/hud-warp.md's worked example for preset 0 and the ultrawide rule.
func TestLayoutWarp(t *testing.T) {
	near := func(name string, got, want, tol float64) {
		t.Helper()
		if math.Abs(got-want) > tol {
			t.Errorf("%s = %.4f, want %.4f (within %g)", name, got, want, tol)
		}
	}
	for _, w := range []CuiWarp{warpShield, warpMode} {
		x, y := w.Warp(0, 0)
		near("center x", x, 0, 1e-9)
		near("center y", y, 0, 1e-9)
	}
	x, _ := warpShield.Warp(1e-4, 0)
	near("shield slope x", x/1e-4, 0.7877, 0.0005)
	_, y := warpShield.Warp(0, 1e-4)
	near("shield slope y", y/1e-4, 0.7719, 0.0005)
	x1, y1 := warpShield.Warp(0.4, 0.8)
	x2, y2 := warpShield.Warp(-0.4, 0.8)
	near("mirror x", x2, -x1, 1e-9)
	near("mirror y", y2, y1, 1e-9)
	_, midY := warpShield.WarpPoint(1920, 162, 3840, 2160)
	_, endY := warpShield.WarpPoint(1450, 162, 3840, 2160)
	near("shield line middle y", midY, 287.8, 0.5)
	if d := midY - endY; d <= 5 || d >= 12 {
		t.Errorf("shield line bends %.2f px between middle and end, want 5..12", d)
	}
	bx, by := warpMode.WarpPoint(1920, 2000, 3840, 2160)
	near("score bar x", bx, 1920, 1e-6)
	near("score bar y", by, 1946.2, 0.5)
	x16, _ := warpMode.WarpPoint(1000, 1080, 1920, 1080)
	xWide, _ := warpMode.WarpPoint(1000+300, 1080, 2520, 1080)
	near("wide view x", xWide-300, x16, 1e-6)
	for _, c := range []struct{ in, want float64 }{{0.25, 0.238}, {0.5, 0.484}, {1, 1.042}} {
		x, _ := warp0.Warp(c.in, 0)
		near("preset 0 worked example", x, c.want, 0.0015)
	}
	// The ultrawide descale: none at 16:9; at 21:9 the z terms shrink by 1 - (r - 1) x 0.0065.
	if w := warpMode.AtAspect(16.0 / 9); w != warpMode {
		t.Errorf("AtAspect(16:9) changed the entry: %+v", w)
	}
	w := warpMode.AtAspect(21.0 / 9)
	k := 1 - (21.0/16-1)*0.0065
	near("21:9 scale z", w.Scale[2], 0.71*k, 1e-12)
	near("21:9 offset z", w.Offset[2], 0.16*k, 1e-12)
	// A warped quad: corners in order, the box holding them.
	c, b := warpMode.WarpQuad(1600, 900, 200, 100, 1920, 1080)
	for _, p := range c {
		if p[0] < b[0]-1e-9 || p[0] > b[0]+b[2]+1e-9 || p[1] < b[1]-1e-9 || p[1] > b[1]+b[3]+1e-9 {
			t.Errorf("corner %v outside box %v", p, b)
		}
	}
	if !(c[0][0] < c[1][0] && c[0][1] < c[3][1]) {
		t.Errorf("corners %v not in top-left, top-right, bottom-right, bottom-left order", c)
	}
}
