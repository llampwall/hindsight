// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"math"
	"os"
	"path/filepath"
	"testing"
)

// The property keys and enum values `libtool mvar props` names on Recharge's map variant.
func TestIntroPropKeys(t *testing.T) {
	cases := map[string]uint32{
		"order":            0xa5029614,
		"cameraType":       0xed9f319c,
		"blendTime":        0x88ea2b06,
		"duration":         0x2c7a8c41,
		"hFOV":             0x31a57ee2,
		"FStop":            0xe42c4ee8,
		"fadeType":         0xcf14583c,
		"cameraType_End":   0x121aa19e,
		"cameraType_Start": 0x1d21cc60,
		"fadeType_none":    0x877dfdb2,
	}
	for name, want := range cases {
		if got := introPropKey(name); got != want {
			t.Errorf("introPropKey(%q) = %08x, want %08x", name, got, want)
		}
	}
}

// Recharge's ranked map variant (SHA-256 8F4A065C6992...) as the Library decoded it: three
// Start/End pairs #95/#94, #96/#99, #97/#98. Skipped where the stored match is absent.
func TestIntroCamerasRecharge(t *testing.T) {
	path := filepath.Join("..", "..", "data", "matches", "512155b9-5833-4ba5-8c4e-81b8353ac85e", "map.mvar")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Skipf("stored Recharge match absent: %v", err)
	}
	cams, err := introCamerasOf(raw)
	if err != nil {
		t.Fatal(err)
	}
	want := []struct {
		index int
		typ   string
		pos   [3]float64
	}{
		{95, "start", [3]float64{18.730, 0.083, 0.413}},
		{94, "end", [3]float64{18.978, 1.096, 3.621}},
		{96, "start", [3]float64{24.646, 8.699, 2.786}},
		{99, "end", [3]float64{24.646, 8.700, 3.086}},
		{97, "start", [3]float64{11.420, 19.542, 1.224}},
		{98, "end", [3]float64{11.328, 20.263, -0.196}},
	}
	if len(cams) != len(want) {
		t.Fatalf("got %d cameras, want %d: %+v", len(cams), len(want), cams)
	}
	for i, w := range want {
		c := cams[i]
		if c.Index != w.index || c.Type != w.typ {
			t.Errorf("camera %d: #%d %s, want #%d %s", i, c.Index, c.Type, w.index, w.typ)
		}
		for k := range 3 {
			if math.Abs(c.Pos[k]-w.pos[k]) > 0.001 {
				t.Errorf("camera %d pos = %v, want %v", i, c.Pos, w.pos)
				break
			}
		}
		if c.HFov != 90 || c.FocusDistance != 10 || c.FStop != 8 {
			t.Errorf("camera %d lens = %g/%g/%g, want 90/10/8", i, c.HFov, c.FocusDistance, c.FStop)
		}
		wantBlend := 0.0
		if w.typ == "end" {
			wantBlend = 5
		}
		if c.BlendS != wantBlend || c.HoldS != 0 {
			t.Errorf("camera %d blend/hold = %g/%g, want %g/0", i, c.BlendS, c.HoldS, wantBlend)
		}
	}
}
