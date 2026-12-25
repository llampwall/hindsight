// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package footstepsounds

import (
	"context"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"

	"github.com/llampwall/infinite-theater-3d/internal/announcer"
	"github.com/llampwall/infinite-theater-3d/internal/firstperson"
	"github.com/llampwall/infinite-theater-3d/internal/soundtags"
)

// TestChargeSounds reads the installed game's charge sounds: only the weapons that charge have one,
// each two build-up layers and a one-layer wind-down, the Plasma Pistol's first-person second layer
// the one that repeats while the trigger is held.
func TestChargeSounds(t *testing.T) {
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
	b := &builder{tags: ix, media: soundtags.NewMedia(ix, root), out: t.TempDir(), parsed: map[uint32]*announcer.Tag{},
		takes: map[uint32]Footstep{}, firstPerson: map[uint32]Footstep{}, written: map[uint32]Take{},
		res: &Result{Manifest: &Manifest{}, Silent: map[string][]string{}}, loops: map[uint32]bool{}}
	if err := b.charges(); err != nil {
		t.Fatal(err)
	}
	for key, c := range b.res.Manifest.Charges {
		t.Logf("%s: start %v held %v; stop %v", key, c.Start.Layers, c.Held, c.Stop.Layers)
		if c.StartFirstPerson != nil {
			t.Logf("  first person: start %v held %v", c.StartFirstPerson.Layers, c.HeldFirstPerson)
		}
		if c.StopFirstPerson != nil {
			t.Logf("  first person: stop %v", c.StopFirstPerson.Layers)
		}
	}
	t.Logf("silent: %v", b.res.Silent)
	for _, key := range []string{"hinf_plasma_pistol", "hinf_ravager"} {
		c := b.res.Manifest.Charges[key]
		if len(c.Start.Layers) != 2 || len(c.Stop.Layers) != 1 || c.StartFirstPerson == nil || c.StopFirstPerson == nil {
			t.Errorf("%s: %+v", key, c)
		}
	}
	if h := b.res.Manifest.Charges["hinf_plasma_pistol"].HeldFirstPerson; len(h) != 2 || h[0] == h[1] {
		t.Errorf("Plasma Pistol first-person held layers %v, want one of two", h)
	}
}