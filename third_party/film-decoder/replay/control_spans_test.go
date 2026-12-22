// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
package replay

import (
	"slices"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// controlChange is a known change of place 2.
func controlChange(ts uint64, buttons uint8, trigger bool) types.ControlInputChange {
	return types.ControlInputChange{Index: 2, TimestampUS: ts, Buttons: buttons, Trigger: trigger}
}

// TestControlRuns: one span per held bit, closed by its release or by an unknown passage; a change of
// something else (crouch) neither splits nor closes it.
func TestControlRuns(t *testing.T) {
	got := controlRuns([]types.ControlInputChange{
		controlChange(100, 0, false),
		controlChange(200, types.ControlFlag3, false),
		controlChange(300, types.ControlFlag3|types.ControlButtonCrouch, true),
		controlChange(400, types.ControlFlag3, false),
		{Index: 2, TimestampUS: 500, Unknown: true},
		controlChange(900, 0, true),
		{Index: 2, TimestampUS: 950, Unknown: true},
	})
	want := []controlRun{
		{2, controlSpanAltMode, 200, 500}, {2, controlSpanTrigger, 300, 400}, {2, controlSpanTrigger, 900, 950},
	}
	if !slices.Equal(got, want) {
		t.Fatalf("runs\n got %+v\nwant %+v", got, want)
	}
}

// TestControlSpansOfLife: a run is cut to the life, loses its time in a vehicle, and a place nobody holds
// publishes nothing.
func TestControlSpansOfLife(t *testing.T) {
	p := contexteDeTest(course(5000, func(int64) (float64, float64) { return 1, 0 }))
	p.montees[7] = [][2]int{{20, 29}} // 2.0 s to 3.0 s
	end := p.cinematiqueDe(0).fin()
	got := p.controlSpans([]controlRun{
		{2, controlSpanAltMode, 1_000_000, 60_000_000},
		{2, controlSpanTrigger, 3_500_000, 4_200_000},
		{5, controlSpanTrigger, 3_500_000, 4_200_000},
		{2, controlSpanTrigger, 50_000_000, 51_000_000},
	})
	want := []ControlSpan{
		{Slot: 7, Kind: controlSpanAltMode, T0: 10, T1: 20, Ms0: 1000, Ms1: 2000},
		{Slot: 7, Kind: controlSpanAltMode, T0: 30, T1: int(end / 100), Ms0: 3000, Ms1: end},
		{Slot: 7, Kind: controlSpanTrigger, T0: 35, T1: 42, Ms0: 3500, Ms1: 4200},
	}
	if !slices.Equal(got, want) {
		t.Fatalf("spans\n got %+v\nwant %+v", got, want)
	}
}

// TestFactsCarryControlBits: the facts file gives back the raw flag and the trigger, alone and together.
func TestFactsCarryControlBits(t *testing.T) {
	in := []types.ControlInputChange{
		controlChange(100, types.ControlFlag3, false), controlChange(200, 0, true),
		controlChange(300, types.ControlButtonsKnown, true), {Index: 2, TimestampUS: 400, Unknown: true},
	}
	w := &gwriter{}
	encodeBoutonsDeControle(w, in, types.ControlInputStats{Scanned: true})
	got, st := decodeBoutonsDeControle(&greader{b: w.b})
	if !slices.Equal(got, in) || !st.Scanned {
		t.Fatalf("facts\n got %+v\nwant %+v", got, in)
	}
}
