// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package footstepsounds

import (
	"context"
	"encoding/binary"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"

	"github.com/llampwall/infinite-theater-3d/internal/announcer"
	"github.com/llampwall/infinite-theater-3d/internal/firstperson"
	"github.com/llampwall/infinite-theater-3d/internal/soundtags"
)

// TestSlideScrapeIsTwoLayers pins why the slide scrape plays two takes at once. Its third-person
// event 3cc1fc91 is defined in two banks (sbnk 822abfa6, the tag's own, and 2753a81f, which holds
// the takes), but both definitions are the same two actions: two Play actions (0x0403) on two
// different containers, 158e2b1a and 1c5cf8be, each 250 ms delayed. So the layering is the game's,
// not a duplicate bank read twice, and the build keeps both layers.
func TestSlideScrapeIsTwoLayers(t *testing.T) {
	ctx := context.Background()
	root, module, err := firstperson.ResolveModule(ctx, firstperson.Options{})
	if err != nil {
		t.Skipf("no installed game: %v", err)
	}
	paths, err := himap.GeometrySearchPathMonde(root, module)
	if err != nil {
		t.Fatal(err)
	}
	ix, err := himap.NewModuleIndex(paths...)
	if err != nil {
		t.Fatal(err)
	}
	defer ix.Close()
	media := soundtags.NewMedia(ix, root)
	const event = 0x3cc1fc91
	want := []uint32{0x158e2b1a, 0x1c5cf8be}
	for _, tag := range []uint32{0x822abfa6, 0x2753a81f} {
		bk, err := media.Bank(tag)
		if err != nil {
			t.Fatalf("bank tag %08x: %v", tag, err)
		}
		ev, ok := bk.Objects[event]
		if !ok || len(ev.Body) < 1 {
			t.Fatalf("bank tag %08x: no event %08x", tag, event)
		}
		var targets []uint32
		for i := 0; i < int(ev.Body[0]) && 5+4*i <= len(ev.Body); i++ {
			a, ok := bk.Objects[binary.LittleEndian.Uint32(ev.Body[1+4*i:])]
			if !ok || len(a.Body) < 6 {
				t.Fatalf("bank tag %08x: action %d not in the bank", tag, i)
			}
			if typ := binary.LittleEndian.Uint16(a.Body); typ != 0x0403 {
				t.Errorf("bank tag %08x: action %d type %04x, want Play 0403", tag, i, typ)
			}
			targets = append(targets, binary.LittleEndian.Uint32(a.Body[2:]))
		}
		if len(targets) != len(want) || targets[0] != want[0] || targets[1] != want[1] {
			t.Errorf("bank tag %08x: Play targets %08x, want %08x", tag, targets, want)
		}
	}
	b := &builder{tags: ix, media: media, out: t.TempDir(), parsed: map[uint32]*announcer.Tag{}, takes: map[uint32]Footstep{},
		firstPerson: map[uint32]Footstep{}, written: map[uint32]Take{}, loops: map[uint32]bool{},
		res: &Result{Manifest: &Manifest{}, Silent: map[string][]string{}}}
	f, err := b.soundTakes(tagID(feetIDs["default"][slide]))
	if err != nil {
		t.Fatal(err)
	}
	if len(f.Takes) != 3 || len(f.Layers) != 2 {
		t.Errorf("default slide: %d takes, %d layers; want 3 takes in 2 layers", len(f.Takes), len(f.Layers))
	}
	if len(f.Delays) != 2 || f.Delays[0] != 250 || f.Delays[1] != 250 {
		t.Errorf("default slide delays %v, want [250 250]", f.Delays)
	}
	// The first-person slide: the scrape (1cbdecf2) and the slide_into (e4d8c41c), three takes each
	// (libtool sound a7ce4b18 60bc97de).
	if err := b.firstPersonMovement(); err != nil {
		t.Fatal(err)
	}
	fp := b.res.Manifest.FeetFirstPerson["default"][slide]
	into := b.res.Manifest.MovementFirstPerson[slideInto]
	t.Logf("first-person scrape: %d takes, layers %v, delays %v; slide_into: %d takes, layers %v, delays %v",
		len(fp.Takes), fp.Layers, fp.Delays, len(into.Takes), into.Layers, into.Delays)
	for _, tk := range append(append([]Take{}, fp.Takes...), into.Takes...) {
		t.Logf("  take %s %d ms gain %.1f dB delay %d ms", tk.File, tk.DurationMs, tk.GainDB, tk.DelayMs)
	}
	if len(fp.Takes) != 3 || len(into.Takes) != 3 {
		t.Errorf("first-person slide: scrape %d takes, slide_into %d; want 3 and 3", len(fp.Takes), len(into.Takes))
	}
	// slide_into and the four grenade throw foley sounds (version 21), nothing else.
	if n := len(b.res.Manifest.MovementFirstPerson); n != 5 {
		t.Errorf("first-person movement: %d entries, want slide_into and the 4 throw foley", n)
	}
	// The throw foley's own event is authored far under its world event (libtool sound 272a6f97:
	// "SFX Player Event Name" -8 dB at the node against +16 dB).
	for _, tk := range b.res.Manifest.MovementFirstPerson[throwFoley0B].Takes {
		if tk.GainDB > -7.9 || tk.GainDB < -8.1 {
			t.Errorf("first-person throw_foley_f0b take %s at %.1f dB, want -8.0", tk.File, tk.GainDB)
		}
	}
	if len(b.res.Manifest.MovementFirstPerson[throwFoley0B].Takes) != 3 {
		t.Errorf("first-person throw_foley_f0b: %d takes, want 3", len(b.res.Manifest.MovementFirstPerson[throwFoley0B].Takes))
	}
}
