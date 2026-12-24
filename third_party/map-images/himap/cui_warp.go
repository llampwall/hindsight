// LOCAL-CHANGE (infinite-theater-3d): carried from the Library's mapextractor/internal/himap by
// tools/sync-library-himap.mjs at CuiLayoutSolverRevision (see third_party/README.md); do not edit.
// Package himap — cui_warp.go: the HUD warp, the ellipsoid cast every FUI HUD quad is drawn
// through (docs/research/hud-warp.md). The values are one `uihg` `warp params[]` entry, which the
// caller reads and passes as a CuiWarp, so the math needs no game reader. Depends only on the
// standard library.
package himap

import "math"

// CuiWarp is one uihg `warp params[]` entry's values.
type CuiWarp struct {
	// Scale, Center and Offset are the ellipsoid scale, ellipsoid center and output offset.
	Scale, Center, Offset [3]float64
	// TessellationX and TessellationY are the entry's tessellation counts (the cells a quad is
	// drawn as). The math here does not use them: WarpQuad samples each edge finer.
	TessellationX, TessellationY int
	// Descale is "warp descale in ultrawide factor" (AtAspect).
	Descale float64
	// Enabled is the entry's `enabled` flag (flags bit 0). The math here does not consult it: a
	// caller skips the warp for a disabled entry.
	Enabled bool
}

// AtAspect is the entry as the screen holds it at a display aspect: the screen's WarpDataName
// setter (0x141537d70) multiplies the ellipsoid scale z, center z and output offset z by
// 1 - (aspect / (16/9) - 1) x descale when the descale is above 0 and the aspect wider than 16:9
// (the ultrawide descale).
func (w CuiWarp) AtAspect(aspect float64) CuiWarp {
	r := aspect / (16.0 / 9.0)
	if w.Descale <= 0 || r <= 1 {
		return w
	}
	k := 1 - (r-1)*w.Descale
	w.Scale[2] *= k
	w.Center[2] *= k
	w.Offset[2] *= k
	return w
}

// Warp casts a device position (x right, y up, -1..1) onto the ellipsoid and back, the FUI vertex
// program's rule (docs/research/hud-warp.md section 2): d = normalize(x/sx, y/sy, 1/sz), the far
// hit t of the unit sphere around the center, the point t*d re-projected from the output offset.
// With no real root the point is left where it was. cameraMatrix is taken as the identity (OPEN
// there).
func (w CuiWarp) Warp(x, y float64) (float64, float64) {
	d := [3]float64{x / w.Scale[0], y / w.Scale[1], 1 / w.Scale[2]}
	l := math.Sqrt(d[0]*d[0] + d[1]*d[1] + d[2]*d[2])
	dir := [3]float64{d[0] / l, d[1] / l, d[2] / l}
	o := [3]float64{-w.Center[0], -w.Center[1], -w.Center[2]}
	b := 2 * (dir[0]*o[0] + dir[1]*o[1] + dir[2]*o[2])
	k := o[0]*o[0] + o[1]*o[1] + o[2]*o[2] - 1
	disc := b*b - 4*k
	if disc <= 0 {
		return x, y
	}
	t := (math.Sqrt(disc) - b) / 2
	h := [3]float64{t * dir[0], t * dir[1], t * dir[2]}
	z := h[2] - w.Offset[2]
	return (h[0] - w.Offset[0]) / z, (h[1] - w.Offset[1]) / z
}

// WarpPoint maps a display point (pixels, y down) through the warp. The device position is taken
// over the canvas as the solver lays it (the display's height, centered across, 16:9 wide), so on
// a 16:9 display it is the whole display (INFERRED mapping; Hindsight's warpCanvasToView agrees).
func (w CuiWarp) WarpPoint(px, py, resW, resH float64) (float64, float64) {
	half := resH * 16 / 9 / 2
	cx := resW / 2
	wx, wy := w.Warp((px-cx)/half, 1-2*py/resH)
	return cx + wx*half, (1 - wy) * resH / 2
}

// WarpQuad is a display rectangle (x, y, width, height in pixels) pushed through the warp: its
// four corners (top left, top right, bottom right, bottom left) and the bounding box of its
// border, x, y, width, height (the edges bend between the corners; the edge walk samples each at
// 17 points, finer than the program's tessellation).
func (w CuiWarp) WarpQuad(x, y, wd, ht, resW, resH float64) (corners [4][2]float64, box [4]float64) {
	for i, p := range [][2]float64{{x, y}, {x + wd, y}, {x + wd, y + ht}, {x, y + ht}} {
		corners[i][0], corners[i][1] = w.WarpPoint(p[0], p[1], resW, resH)
	}
	minX, minY, maxX, maxY := math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
	for i := 0; i <= 16; i++ {
		f := float64(i) / 16
		for _, p := range [][2]float64{{x + f*wd, y}, {x + f*wd, y + ht}, {x, y + f*ht}, {x + wd, y + f*ht}} {
			qx, qy := w.WarpPoint(p[0], p[1], resW, resH)
			minX, maxX = math.Min(minX, qx), math.Max(maxX, qx)
			minY, maxY = math.Min(minY, qy), math.Max(maxY, qy)
		}
	}
	return corners, [4]float64{minX, minY, maxX - minX, maxY - minY}
}
