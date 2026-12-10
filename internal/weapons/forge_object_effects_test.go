// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"math"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

// TestForgeObjectFrame composes an object turned 90 degrees about up (forward +Y), scaled 2 on its
// forward axis, with a marker 1 unit forward and 3 up: the effect sits at the object plus (0, 2, 3)
// and its X axis is the object's forward, 2 long when the attachment takes the object's scale (flags
// bit 1), 1 long when it does not (the marker still moves with the scale).
func TestForgeObjectFrame(t *testing.T) {
	in := himap.InstanceForge(mapvar.Object{Pos: mapvar.Vec3{X: 10, Y: 20, Z: 30}, Forward: mapvar.Vec3{Y: 1}, Up: mapvar.Vec3{Z: 1}, Scale: &mapvar.Vec3{X: 2, Y: 1, Z: 1}})
	m := himap.TransformeIdentite()
	m.Trans = [3]float64{1, 0, 3}
	f := frameOf(in, m, true)
	near := func(a, b [3]float64) bool {
		for i := range a {
			if math.Abs(a[i]-b[i]) > 1e-9 {
				return false
			}
		}
		return true
	}
	if !near(f.Origin, [3]float64{10, 22, 33}) || !near(f.X, [3]float64{0, 2, 0}) || !near(f.Y, [3]float64{-1, 0, 0}) || !near(f.Z, [3]float64{0, 0, 1}) {
		t.Fatalf("frame %+v", f)
	}
	u := frameOf(in, m, false)
	if !near(u.Origin, [3]float64{10, 22, 33}) || !near(u.X, [3]float64{0, 1, 0}) || !near(u.Y, [3]float64{-1, 0, 0}) || !near(u.Z, [3]float64{0, 0, 1}) {
		t.Fatalf("unscaled frame %+v", u)
	}
}

// TestForgeAttachmentApplies pins the game's gate (Library forge-objects.md, dig M-variant): no
// usable model variant gets every attachment; an empty list is every variant; a list only the
// variants it names (the Solitude lift's size variant ac734dc8 is in none of bloc e15ba42b's lists).
func TestForgeAttachmentApplies(t *testing.T) {
	all := library.EffectAttachment{Effect: 1}
	listed := library.EffectAttachment{Effect: 1, Variants: []uint32{0xa82ba7b2}}
	none := library.ForgeModelVariant{}
	lift := library.ForgeModelVariant{Name: 0xac734dc8, Index: 39, Valid: true}
	mapLift := library.ForgeModelVariant{Name: 0xa82ba7b2, Index: 37, Valid: true}
	if !attachmentApplies(none, all) || !attachmentApplies(none, listed) {
		t.Error("an object with no usable model variant gets every attachment")
	}
	if !attachmentApplies(lift, all) {
		t.Error("an attachment with no variant names applies to every variant")
	}
	if attachmentApplies(lift, listed) {
		t.Error("an unmatched variant list is not created")
	}
	if !attachmentApplies(mapLift, listed) {
		t.Error("a listed variant gets the attachment")
	}
}

// TestForgeAttachmentAlwaysOn pins the game's gate (exe 0x1405fbbc4): primary scale 0 (the FX
// objects, flags 0x08) or flags bit 0 is always on; a primary scale with flags 0 (the Zone Capture
// Plate's plate_active 48cdbd43) is gated by its function and not exported; the secondary scale
// gates nothing.
func TestForgeAttachmentAlwaysOn(t *testing.T) {
	if !attachmentAlwaysOn(library.EffectAttachment{Effect: 0xbe3a4833, Flags: 0x08}) {
		t.Fatal("primary scale 0 is always on")
	}
	if !attachmentAlwaysOn(library.EffectAttachment{PrimaryScale: 0x99, SecondScale: 0x48cdbd43, Flags: 0x05}) {
		t.Fatal("always create is always on")
	}
	if attachmentAlwaysOn(library.EffectAttachment{Effect: 0x68594f53, PrimaryScale: 0x48cdbd43}) {
		t.Fatal("function-gated attachment exported")
	}
}

// TestEffectLoopOfEvents: the event schedule comes from the systems' and parts' own events.
func TestEffectLoopOfEvents(t *testing.T) {
	pe := &library.ParticleEffect{Systems: []library.ParticleSystem{
		{Event: 0, EventDelay: [2]float32{4, 8}, EventDuration: [2]float32{2, 2}},
		{Event: 3, EventDelay: [2]float32{0.5, 1.5}, EventDuration: [2]float32{2, 2}},
	}}
	l := effectLoopOf(pe)
	if l.Parallel || len(l.Events) != 4 || l.Events[3].Delay != [2]float32{0.5, 1.5} || l.Events[0].Duration != [2]float32{2, 2} {
		t.Fatalf("loop %+v", l)
	}
	pe.LodFlags = library.LodEventsParallel
	if !effectLoopOf(pe).Parallel {
		t.Fatal("parallel flag lost")
	}
}
