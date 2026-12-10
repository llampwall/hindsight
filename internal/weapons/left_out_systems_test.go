// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"reflect"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

func TestLeftOutSystems(t *testing.T) {
	read := []himap.SystemeParticules{
		{Event: 0, Index: 0},
		{Event: 0, Index: 2},
		{Event: 1, Index: 0},
	}
	lib := []library.ParticleSystem{
		{Event: 0, Index: 0},
		{Event: 0, Index: 1},
		{Event: 0, Index: 2},
		{Event: 1, Index: 0},
		{Event: 1, Index: 1},
	}
	got := leftOutSystems(read, lib)
	want := []library.ParticleSystem{lib[1], lib[4]}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("leftOutSystems = %+v, want %+v", got, want)
	}
	// himap read none: every Library system is left out, in the Library's order.
	got = leftOutSystems(nil, lib)
	if !reflect.DeepEqual(got, lib) {
		t.Fatalf("leftOutSystems(none read) = %+v, want all %+v", got, lib)
	}
	// the Library read none: nothing to add.
	if got := leftOutSystems(read, nil); got != nil {
		t.Fatalf("leftOutSystems(empty Library) = %+v, want none", got)
	}
}
