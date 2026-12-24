// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"math"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/library"
)

// The exe's format table (0x143415358) row by row, as the Library's SOLVED entry lists it.
func TestTracerSwizzleRowsTable(t *testing.T) {
	cases := []struct {
		formats []int
		rows    [4][4]float32
		add     float32
	}{
		{[]int{1, 26, 44}, swizzleRRR1, 1},
		{[]int{2, 36}, swizzleRRRR, 0},
		{[]int{3, 45}, swizzleRRRG, 0},
		{[]int{27}, swizzleR000, 0},
		{[]int{32}, swizzleRRR0, 0},
		{[]int{43}, swizzle000R, 0},
		{[]int{0, 11, 14, 16, 37, 46, 49}, swizzleIdentity, 0},
	}
	for _, c := range cases {
		for _, f := range c.formats {
			rows, add := tracerSwizzleRows(f)
			if rows != c.rows || add != c.add {
				t.Errorf("format %d: rows %v add %v, want %v add %v", f, rows, add, c.rows, c.add)
			}
		}
	}
	if swizzleRRRG[3] != swzG || swizzleRRR1[3] != swz0 || swizzle000R[3] != swzR {
		t.Error("the alpha rows drifted from the exe's table")
	}
}

// Composed with the PNG's layout: the S7's r8 base (2) reads its one channel everywhere, as the view
// assumed; its bc7 palette (49) is the identity; an rrr1 base is opaque; an a8 bitmap reads alpha only.
func TestTracerTextureSwizzleOnThePNG(t *testing.T) {
	rrrr := tracerTextureSwizzle(2)
	if rrrr.Rows != [4][4]float32{swzR, swzR, swzR, swzR} || rrrr.Add != [4]float32{} {
		t.Errorf("r8_unorm_rrrr: %+v", rrrr)
	}
	if id := tracerTextureSwizzle(49); id.Rows != swizzleIdentity || id.Add != [4]float32{} {
		t.Errorf("bc7: %+v", id)
	}
	rrr1 := tracerTextureSwizzle(1)
	if rrr1.Rows != [4][4]float32{swzR, swzR, swzR, swz0} || rrr1.Add != [4]float32{0, 0, 0, 1} {
		t.Errorf("r8_unorm_rrr1: %+v", rrr1)
	}
	// bc4_unorm_000r: the GPU reads (r, 0, 0, 1), the rows put r in alpha alone.
	z := tracerTextureSwizzle(43)
	if z.Rows != [4][4]float32{swz0, swz0, swz0, swzR} || z.Add != [4]float32{} {
		t.Errorf("bc4_unorm_000r: %+v", z)
	}
	// bc4_snorm_rrrr (37) is not in the switch: identity on (r, 0, 0, 1).
	s := tracerTextureSwizzle(37)
	if s.Rows != [4][4]float32{swzR, swz0, swz0, swz0} || s.Add != [4]float32{0, 0, 0, 1} {
		t.Errorf("bc4_snorm_rrrr: %+v", s)
	}
	// a8 (identity): the PNG's R holds the alpha channel.
	a8 := tracerTextureSwizzle(0)
	if a8.Rows != [4][4]float32{swz0, swz0, swz0, swzR} || a8.Add != [4]float32{} {
		t.Errorf("a8_unorm: %+v", a8)
	}
	// rrrg on a two-channel PNG: alpha from G.
	if g := tracerTextureSwizzle(45); g.Rows != swizzleRRRG || g.Add != [4]float32{} {
		t.Errorf("bc5_unorm_rrrg: %+v", g)
	}
}

// manualExposure and exposureAmount at the bytes the shader declares (372f7b60: 48 and 52).
func TestTracerExposureFields(t *testing.T) {
	declared := map[uint32]int{
		library.ShaderConstantHash("manualExposure"): 48,
		library.ShaderConstantHash("exposureAmount"): 52,
	}
	words := func(manual uint32, amount float32) *library.TracerMaterial {
		w := make([]uint32, 16)
		w[12], w[13], w[14] = manual, math.Float32bits(amount), 1
		return &library.TracerMaterial{ConstantWords: w}
	}
	// 5bd7f9a7 tracer 1: register 3 = (0, 1, u1, 0).
	if m, a := tracerExposureFields(declared, words(0, 1)); m || a != 1 {
		t.Errorf("S7: manual %v amount %v", m, a)
	}
	if m, a := tracerExposureFields(declared, words(1, 0.25)); !m || a != 0.25 {
		t.Errorf("manual 0.25: manual %v amount %v", m, a)
	}
	if m, a := tracerExposureFields(map[uint32]int{}, words(1, 0.25)); m || a != 1 {
		t.Errorf("undeclared: manual %v amount %v", m, a)
	}
	if m, a := tracerExposureFields(declared, &library.TracerMaterial{}); m || a != 1 {
		t.Errorf("no constants: manual %v amount %v", m, a)
	}
}
