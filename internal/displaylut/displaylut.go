// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package displaylut reads the game's display-output LUT from the install: the HDR Output LUT
// `ad580ea4` that the SDR grade bake samples after the DWS grade, in PQ code (psLutParameters[4]).
//
// Source (Library docs/research/livefire-look-audit.md section 1, rows 5 and 6, CONFIRMED there):
// every SDR bake program (`4da4b508`, `440d4785`, `9a0acf2f`) samples psLutParameters[2] then [4];
// the fill `0x1405fe2b8` binds there the rasterizer globals' (`rasg 0000005c` +0xa0, element 0)
// Reference Rendering Transform `fb095bd9` (the identity, max deviation 0.0009, skipped) and HDR
// Output LUT `ad580ea4` (+0x3c), a 33^3 r10g10b10a2_unorm cube in pc\globals\globals-rtx-new.module.
// It is a global asset, the same on every map, so it is read once per process from the user's own
// install and never written to the data folder or shipped.
package displaylut

import (
	"fmt"
	"path/filepath"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// HDROutputLUT is the `bitm` of the rasterizer globals' HDR Output LUT (rasg 0000005c +0xa0
// element 0, +0x3c).
const HDROutputLUT = 0xad580ea4

// moduleRel is the module that carries it, relative to the deploy root.
const moduleRel = "pc/globals/globals-rtx-new.module"

// Cube is a decoded n x n x n LUT: RGBA float32 in storage order (R on X, G on Y, B on Z, slices
// one after the other), the texel values as stored (PQ code in, PQ code out).
type Cube struct {
	Size int
	RGBA []float32
}

// ReadHDROutput reads the HDR Output LUT from the install at gameRoot (empty auto-detects it).
func ReadHDROutput(gameRoot string) (Cube, error) {
	root := gameRoot
	if root == "" {
		r, err := himap.DeployRoot()
		if err != nil {
			return Cube{}, err
		}
		root = r
	}
	idx, err := himap.NewModuleIndex(filepath.Join(root, moduleRel))
	if err != nil {
		return Cube{}, fmt.Errorf("open globals module: %w", err)
	}
	defer func() { _ = idx.Close() }()
	lut, err := himap.LitLUT(idx, HDROutputLUT)
	if err != nil {
		return Cube{}, fmt.Errorf("decode HDR Output LUT %08x: %w", uint32(HDROutputLUT), err)
	}
	n := lut.Taille[0]
	if n < 2 || lut.Taille[1] != n || lut.Taille[2] != n || len(lut.Lineaire) != n*n*n*4 {
		return Cube{}, fmt.Errorf("HDR Output LUT %08x: %v %s is not a cube", uint32(HDROutputLUT), lut.Taille, lut.Format)
	}
	return Cube{Size: n, RGBA: lut.Lineaire}, nil
}

// Sample reads the cube at (r, g, b) in [0, 1]^3 with the bake's own coordinate rule, 0.5 + e (c -
// 0.5) with e = (n - 1)/n, trilinear (the hardware filter the bake's SampleLevel uses).
func (c Cube) Sample(r, g, b float64) [3]float64 {
	n := c.Size
	pos := func(v float64) (int, float64) {
		v = min(max(v, 0), 1) * float64(n-1)
		i := min(int(v), n-2)
		return i, v - float64(i)
	}
	x, fx := pos(r)
	y, fy := pos(g)
	z, fz := pos(b)
	var out [3]float64
	for dz := 0; dz < 2; dz++ {
		for dy := 0; dy < 2; dy++ {
			for dx := 0; dx < 2; dx++ {
				w := (1 - fx + float64(dx)*(2*fx-1)) * (1 - fy + float64(dy)*(2*fy-1)) * (1 - fz + float64(dz)*(2*fz-1))
				i := (((z+dz)*n+(y+dy))*n + (x + dx)) * 4
				for k := range 3 {
					out[k] += w * float64(c.RGBA[i+k])
				}
			}
		}
	}
	return out
}
