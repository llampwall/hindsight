// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

// tracer_look_gamefiles_test.go — tracers read back through Hindsight's own reader (tracer.go's
// material constants, tracer_look.go's exposure fields and swizzles) against the Library's
// `libtool tracer` values for the same tags (2026-12-24). One named test per process, inside the
// game-files slot.

import (
	"context"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/JGtm/halo-infinite-map-images/library"
)

// libTracer is one tracer as `libtool tracer <id>` printed it: its shader, the material constant
// registers, and its bitmaps with their format words.
type libTracer struct {
	shader  string
	regs    [][4]float32
	bitmaps map[string]int
	manual  bool
	amount  float32
}

// u1: a register component whose bits are the integer 1 (libtool prints it u1).
var u1 = math.Float32frombits(1)

var libTracers = map[string][]libTracer{
	// The S7.
	"5bd7f9a7": {
		{"f46f7843", [][4]float32{{0, 0, 0, 0}, {0, 2, 0.25, 0}, {0, 1, u1, 0}}, map[string]int{"8ca5c40d": 11}, false, 1},
		{"372f7b60", [][4]float32{{0, 0, 0, 0}, {0, 0, 0, 0}, {0, 2, 0.25, 0}, {0, 1, u1, 0}}, map[string]int{"5828aa9d": 2, "82482d69": 49}, false, 1},
	},
	// The three tracers that set manualExposure.
	"48dd3828": {{"5cc5474f", [][4]float32{{0, 0, 0, 0}, {1, 0, 0, 0}, {0, 1, 0, 0}, {0, 2, 0.25, 0}, {u1, 0.5, u1, 0}}, map[string]int{"f5b061bf": 16, "d167e95e": 49}, true, 0.5}},
	"bb2fc9a9": {{"5cc5474f", [][4]float32{{0, 0, 0, 0}, {1, 0, 0, 0}, {0, 1, 0, 0}, {0, 2, 0.25, 0}, {u1, 0.5, u1, 0}}, map[string]int{"c3e1ae05": 16, "63b14858": 49}, true, 0.5}},
	"b1b9157e": {
		{"fa21b3fb", [][4]float32{{0.25, 0, 0, 0}, {0, 0, 1, 0}, {0, 2, 0.25, 0}, {u1, 0.25, 0, 0}}, map[string]int{"f032d4b3": 49}, true, 0.25},
		{"bb7cb7da", [][4]float32{{1, 0, 0, 0}, {0, 0, 1, 0}, {0, 2, 0.25, 0}}, map[string]int{"f032d4b3": 49}, false, 1},
	},
	// Two more shaders: 15c6e58d with the rrr1 base, 0b9fb3b8 and fa21b3fb.
	"0000d4cf": {
		{"fa21b3fb", [][4]float32{{0.1, 0, 0, 0}, {0, 0, 1, 0}, {0, 2, 0.25, 0}, {0, 1, u1, 0}}, map[string]int{"000043cd": 14}, false, 1},
		{"0b9fb3b8", [][4]float32{{0, 0, 0, 0}, {1, 0, 0, 0}, {0, 2, 0.25, 0}, {0, 1, u1, 0}}, map[string]int{"a5595108": 16}, false, 1},
		{"15c6e58d", [][4]float32{{0, 0, 0, 0}, {1, 0, 0, 0}, {1, 1, 0.86274517, 0}, {0, 1, 0, 0}, {0, 0, 0, 0}, {1, 1, 0, 0}, {0, 1, 0, 0}, {0, 0, 1, 0}, {0, 2, 0.25, 0}, {0, 1, u1, 0}},
			map[string]int{"0000251c": 1, "ce314215": 2, "000043cd": 14, "000040ba": 14}, false, 1},
		{"0b9fb3b8", [][4]float32{{0, 0, 0, 0}, {1, 0, 0, 0}, {0, 2, 0.25, 0}, {0, 1, u1, 0}}, map[string]int{"000043cd": 14}, false, 1},
	},
}

func TestTracerLookReadBack(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	module := filepath.Join(root, "pc", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module")
	if _, err := os.Stat(module); err != nil {
		t.Skip(err)
	}
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Close() }()
	paths, err := himap.GeometrySearchPathMonde(root, module)
	if err != nil {
		t.Fatal(err)
	}
	gm, err := library.OpenModules(paths...)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gm.Close() }()
	w := effectWriter{a: a, gm: gm, dir: t.TempDir(), written: map[string]bool{}}
	for tag, want := range libTracers {
		var id uint32
		if _, err := fmt.Sscanf(tag, "%x", &id); err != nil {
			t.Fatal(err)
		}
		ts, err := gm.TracerSystem(id)
		if err != nil {
			t.Errorf("%s: not read: %v", tag, err)
			continue
		}
		if len(ts.Tracers) != len(want) {
			t.Errorf("%s: %d tracers, the Library %d", tag, len(ts.Tracers), len(want))
			continue
		}
		// The raw layout: the material constants word for word against libtool's registers.
		for k, tr := range ts.Tracers {
			l := want[k]
			if tr.Material == nil {
				t.Errorf("%s tracer %d: no material", tag, k)
				continue
			}
			if got := fmt.Sprintf("%08x", tr.Material.Shader); got != l.shader {
				t.Errorf("%s tracer %d: shader %s, the Library %s", tag, k, got, l.shader)
			}
			var lw []uint32
			for _, r := range l.regs {
				for _, c := range r {
					lw = append(lw, math.Float32bits(c))
				}
			}
			if fmt.Sprint(tr.Material.ConstantWords) != fmt.Sprint(lw) {
				t.Errorf("%s tracer %d: constant words %v, the Library %v", tag, k, tr.Material.ConstantWords, lw)
			}
			manual, amount := tracerExposure(gm, tr.Material)
			t.Logf("%s tracer %d shader %s: manualExposure %v exposureAmount %v (the Library %v %v)", tag, k, l.shader, manual, amount, l.manual, l.amount)
			if manual != l.manual || amount != l.amount {
				t.Errorf("%s tracer %d: manual %v amount %v, the Library %v %v", tag, k, manual, amount, l.manual, l.amount)
			}
		}
		// The export: each written texture's swizzle from its bitmap's format, the Library's format.
		out, err := w.tracers(context.Background(), gm, 0, []library.EffectPart{{ID: id, Group: library.GroupTracer}})
		if err != nil {
			t.Errorf("%s: export: %v", tag, err)
			continue
		}
		for k, st := range out {
			t.Logf("%s exported tracer %d: manualExposure %v exposureAmount %v", tag, k, st.ManualExposure, st.ExposureAmount)
			for _, tex := range []*IdleTexture{st.Texture, st.Palette} {
				if tex == nil {
					continue
				}
				bitmap := strings.TrimSuffix(strings.TrimPrefix(tex.File, "fx-"), ".png")
				format, known := -1, false
				for _, l := range want {
					if f, ok := l.bitmaps[bitmap]; ok {
						format, known = f, true
					}
				}
				t.Logf("%s exported tracer %d %s bitm %s (Library format %d): swizzle %+v", tag, k, tex.Name, bitmap, format, tex.Swizzle)
				if !known {
					t.Errorf("%s exported tracer %d: bitm %s is not in the Library's list", tag, k, bitmap)
					continue
				}
				if wantS := tracerTextureSwizzle(format); tex.Swizzle == nil || *tex.Swizzle != wantS {
					t.Errorf("%s exported tracer %d bitm %s: swizzle %+v, want %+v (format %d)", tag, k, bitmap, tex.Swizzle, wantS, format)
				}
			}
		}
		if len(out) != len(want) {
			t.Logf("%s: %d of %d tracers exported (a bitmap the writer cannot convert leaves its tracer out)", tag, len(out), len(want))
		}
	}
}
