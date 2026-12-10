// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package footstepsounds

import (
	"context"
	"math"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"

	"github.com/llampwall/infinite-theater-3d/internal/announcer"
	"github.com/llampwall/infinite-theater-3d/internal/firstperson"
	"github.com/llampwall/infinite-theater-3d/internal/soundtags"
)

// TestBusPathExamples pins the bus-path totals the infinite-library's TestBusPathExamples (merge
// 10043e6a) reads for four sounds: the BR75's third- and first-person fire, the Shock Rifle's
// reload foley and the acoustic-zone ambience loop. The total is the first media's whole path to
// the master bus (wwise.BusPath.TotalDB), the level the game's hierarchy sets for it.
func TestBusPathExamples(t *testing.T) {
	root, module, err := firstperson.ResolveModule(context.Background(), firstperson.Options{})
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
	cases := []struct {
		name  string
		sound uint32
		event func(*announcer.Tag) (uint32, uint32, bool)
		want  float64
	}{
		{"BR75 third-person fire (snd! 1c21348c)", 0x1c21348c, soundtags.Event, -5.0},
		{"BR75 first-person fire (snd! 1c21348c)", 0x1c21348c, soundtags.FirstPersonEvent, -5.3},
		{"Shock Rifle reload foley (snd! d0b19180)", 0xd0b19180, soundtags.Event, -9.0},
		{"acoustic-zone ambience loop (lsnd 4cf2a686)", 0x4cf2a686, soundtags.LoopEvent, -24.0},
	}
	for _, c := range cases {
		raw, err := ix.Extract(c.sound)
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
			continue
		}
		tag, err := announcer.ParseTag(raw)
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
			continue
		}
		event, bankTag, ok := c.event(tag)
		if !ok {
			t.Errorf("%s: no event", c.name)
			continue
		}
		bk, err := media.Bank(bankTag)
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
			continue
		}
		ids := media.EventMedia(bk, event)
		if len(ids) == 0 {
			t.Errorf("%s: no media", c.name)
			continue
		}
		p := media.EventMediaMix(bk, event)[ids[0]].Path
		t.Logf("%s: node %+.2f, bus %08x %+.2f, master %08x, total %+.2f dB (want %+.1f)", c.name, p.NodeDB, p.Bus, p.BusDB, p.Master, p.TotalDB(), c.want)
		if !p.Reached() || math.Abs(p.TotalDB()-c.want) > 0.05 {
			t.Errorf("%s: total %+.2f dB (master %08x), want %+.1f", c.name, p.TotalDB(), p.Master, c.want)
		}
	}
}
