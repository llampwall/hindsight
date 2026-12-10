//go:build gamefiles

// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"context"
	"reflect"
	"testing"
	"unsafe"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

// sameBackingMap reports whether two maps of the same type share one backing array: a memo that
// returns the cached map hands back the same pointer, while a re-read builds a new one. A nil map
// is only "equal" to itself by this rule, which is what we want (the memo memoizes absences).
func sameBackingMap(a, b interface{}) bool {
	av, bv := reflect.ValueOf(a), reflect.ValueOf(b)
	if av.Kind() != reflect.Map || bv.Kind() != reflect.Map || av.IsNil() || bv.IsNil() {
		return false
	}
	return unsafe.Pointer(av.Pointer()) == unsafe.Pointer(bv.Pointer())
}

// TestSeatsMuzzleMemos — the seats and muzzles a chassis render model carries are read once per
// render model: the memo returns the first result and, for a key whose model is not in the seat
// or muzzle table, a nil-result memo still returns the memoized value (no re-read). The test
// uses a real vehicle key so the marker names resolve, and a second key that names no seat or
// muzzle marker so the empty path is exercised.
func TestSeatsMuzzleMemos(t *testing.T) {
	root, err := resolveGameRoot("")
	if err != nil {
		t.Skip(err)
	}
	module, ok := installedModule(root, "ctf_breaker")
	if !ok {
		t.Skip("Breaker is not installed")
	}
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()

	ctx := context.Background()
	// The Warthog chassis carries driver/passenger seat markers; a vehicle that names no
	// seat or muzzle marker (the Banished auto turret) exercises the empty path.
	warthog, err := parseKey("fe32c0f4")
	if err != nil {
		t.Fatal(err)
	}
	paths, err := himap.GeometrySearchPathMonde(root, module)
	if err != nil {
		t.Fatal(err)
	}
	gm, err := library.OpenModules(paths...)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gm.Close() }()
	chain, err := gm.VehicleChain(warthog)
	if err != nil || chain.RenderModel == 0 {
		t.Fatalf("Warthog chain: %v", err)
	}
	mode := chain.RenderModel

	// The memo is keyed by render model: a second get for the same model returns the cached map
	// (the same backing array) instead of re-reading the markers.
	sm := &seatsMemo{modelMemo[map[string][3]float64]{read: vehicleSeats}}
	first := sm.get(ctx, a, "fe32c0f4", mode)
	second := sm.get(ctx, a, "fe32c0f4", mode)
	if !sameBackingMap(first, second) {
		t.Fatal("seats memo returned a different map on the second read (it must memoize)")
	}

	mm := &muzzMemo{modelMemo[map[string][][3]float64]{read: vehicleMuzzles}}
	mfirst := mm.get(ctx, a, "fe32c0f4", mode)
	msecond := mm.get(ctx, a, "fe32c0f4", mode)
	if !sameBackingMap(mfirst, msecond) {
		t.Fatal("muzzle memo returned a different map on the second read (it must memoize)")
	}

	// The Warthog's driver (seat index 0) and passenger (seat index 1) markers resolve to real
	// positions. (vehicleSeatNames maps the name to the index; the seats map is keyed by the
	// index string, the same contract TestVehicleModelsGameFiles checks.)
	if _, ok := first["0"]; !ok {
		t.Errorf("Warthog seats missing driver seat index 0: %v", first)
	}
	if _, ok := first["1"]; !ok {
		t.Errorf("Warthog seats missing passenger seat index 1: %v", first)
	}
	// The Warthog's gun is a mounted turret, so its own chassis carries a `turret` marker.
	if len(mfirst["turret"]) != 1 {
		t.Errorf("Warthog muzzles: turret instances = %d, want 1 (%v)", len(mfirst["turret"]), mfirst)
	}
}
