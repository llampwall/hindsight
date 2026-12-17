// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"testing"

	"github.com/JGtm/halo-infinite-map-images/library"
)

func TestCamoPartOf(t *testing.T) {
	cm := &library.ColorModulation{ID: 0xfa9b5489, Flags: 1, Functions: []library.ColorModulationFunction{
		{Input: 0xc14aac55, Function: library.MappingFunction{Type: 8, Min: 0, Max: 1}},
		{Input: 0xc14aac55, Function: library.MappingFunction{Type: 8, Min: 1, Max: 0}},
	}}
	// An event with no particle system starts at its own delay; one eventStarts times keeps that start.
	p := library.EffectPart{Event: 4, ID: 0xfa9b5489, Group: "cmoe", Delay: [2]float32{1.1, 1.1}, Duration: [2]float32{2, 2}}
	got := camoPartOf(cm, p, map[int]float32{0: 0})
	if got.Cmoe != "fa9b5489" || got.Start != 1.1 || got.Duration != 2 || got.Input != "c14aac55" || !got.Children ||
		got.RangeInput != "" || got.Amount.Max != 1 || got.Gate == nil || got.Gate.Min != 1 {
		t.Errorf("camo part %+v", got)
	}
	if got := camoPartOf(cm, p, map[int]float32{4: 0.5}); got.Start != 0.5 {
		t.Errorf("start %v, want the event's 0.5", got.Start)
	}
}
