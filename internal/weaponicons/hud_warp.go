// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weaponicons

import (
	"encoding/binary"
	"fmt"
	"math"
)

// The HUD's warp (the curved visor every CUI screen is drawn through) is tag data: the HUD globals
// `uihg 0000397e`, block `warp params[]` (infinite-library docs/research/hud-warp.md sections 1
// and 5). A screen names its entry by string id (`warpdataname`): the shield bar screen
// `9299c419` names e2d732b0, the HUD root `e23fce0c` and the mode screens name fe55f816.
const (
	hudGlobalsTag = 0x0000397e
	// warpParamsField is the `warp params` tag block field's offset in the uihg root: the Z-15
	// `uihg.xml` fields summed from `microtexture warp x` (+0xec, as `libtool tag 0000397e` reads
	// it) through `parallax params` (+0x1ec, 20 bytes).
	warpParamsField = 0x200
	// warpParamsStride is one entry: name +0x00, ellipsoid scale +0x04, ellipsoid center +0x10,
	// output offset +0x1c, tessellation X +0x28 and Y +0x2c (int32), warp descale in ultrawide
	// factor +0x30, flags +0x34 (bit 0 enabled), 3 bytes pad.
	warpParamsStride = 0x38
)

// HudWarpParams is one `warp params[]` entry as reticle-screens.json serves it (Warps, keyed by
// the entry's name as 8 hex digits).
type HudWarpParams struct {
	Scale  [3]float64 `json:"scale"`
	Center [3]float64 `json:"center"`
	Offset [3]float64 `json:"offset"`
	// Tess is the grid each widget quad is cut into (tessellation X, Y).
	Tess [2]int `json:"tess"`
	// Descale is "warp descale in ultrawide factor": on a view wider than 16:9 the screen's
	// WarpDataName setter (0x141537d70) scales the z terms by 1 - (aspect / (16/9) - 1) x Descale.
	Descale float64 `json:"descale"`
	Enabled bool    `json:"enabled"`
}

// ReadHudWarps reads every entry of the HUD globals' `warp params[]` block, by name.
func ReadHudWarps(tag []byte) (map[string]HudWarpParams, error) {
	w, err := openWeapTag(tag)
	if err != nil {
		return nil, err
	}
	root, err := w.rootBlock()
	if err != nil {
		return nil, err
	}
	blk := w.childBlock(root, warpParamsField)
	if blk < 0 {
		return nil, fmt.Errorf("uihg: no warp params block at root +%#x", warpParamsField)
	}
	a, s := w.blockAbs(blk)
	if a < 0 || s == 0 || s%warpParamsStride != 0 || a+s > len(tag) {
		return nil, fmt.Errorf("uihg: warp params block %d is %d bytes at %d, not whole %#x-byte entries", blk, s, a, warpParamsStride)
	}
	f32 := func(o int) float64 {
		return roundF32(float64(math.Float32frombits(binary.LittleEndian.Uint32(tag[o:]))))
	}
	vec := func(o int) [3]float64 { return [3]float64{f32(o), f32(o + 4), f32(o + 8)} }
	out := map[string]HudWarpParams{}
	for x := a; x+warpParamsStride <= a+s; x += warpParamsStride {
		name := binary.LittleEndian.Uint32(tag[x:])
		out[fmt.Sprintf("%08x", name)] = HudWarpParams{
			Scale:   vec(x + 0x04),
			Center:  vec(x + 0x10),
			Offset:  vec(x + 0x1c),
			Tess:    [2]int{int(int32(binary.LittleEndian.Uint32(tag[x+0x28:]))), int(int32(binary.LittleEndian.Uint32(tag[x+0x2c:])))},
			Descale: f32(x + 0x30),
			Enabled: tag[x+0x34]&1 != 0,
		}
	}
	return out, nil
}

// readHudWarpsFrom extracts the HUD globals and reads their warp entries.
func readHudWarpsFrom(extract func(uint32) ([]byte, error)) (map[string]HudWarpParams, error) {
	raw, err := extract(hudGlobalsTag)
	if err != nil {
		return nil, fmt.Errorf("uihg %08x: %w", hudGlobalsTag, err)
	}
	w, err := ReadHudWarps(raw)
	if err != nil {
		return nil, fmt.Errorf("uihg %08x: %w", hudGlobalsTag, err)
	}
	return w, nil
}
