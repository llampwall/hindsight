// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package mapmesh

import (
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

func TestActivationClipName(t *testing.T) {
	n := himap.NomAnimation
	camo := uint32(0xe0878928)
	cases := []struct {
		labels [himap.NiveauxModes]uint32
		want   string
	}{
		{[himap.NiveauxModes]uint32{n("combat"), n("rifle"), n("any"), n("any"), camo}, "combat:rifle:#e0878928"},
		{[himap.NiveauxModes]uint32{n("any"), n("any"), n("any"), n("any"), 0x99f9e4fd}, "any:any:#99f9e4fd"},
		// a weapon type or set level other than `any` is not a class entry
		{[himap.NiveauxModes]uint32{n("combat"), n("rifle"), n("assault_rifle"), n("any"), camo}, ""},
		{[himap.NiveauxModes]uint32{n("combat"), n("rifle"), n("any"), n("camo"), camo}, ""},
	}
	for _, c := range cases {
		if got := activationClipName(c.labels); got != c.want {
			t.Errorf("activationClipName(%x) = %q, want %q", c.labels, got, c.want)
		}
	}
}
