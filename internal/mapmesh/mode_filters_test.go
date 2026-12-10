// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package mapmesh

import (
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// TestModeFilters: each declared mode activates its own labels; Slayer and an undeclared mode
// none. The neutral flag stand (ctf_neutral) is never activated: nothing declared tells One Flag
// from CTF.
func TestModeFilters(t *testing.T) {
	h := mapvar.LabelHash
	cases := []struct {
		mode     string
		includes []int32
		excludes []int32
	}{
		{decfilm.ModeSlayer, nil, nil},
		{"", nil, nil},
		{"Ranked:CTF 5 Captures", nil, nil}, // a display name decides nothing
		{decfilm.ModeCTF, []int32{h("ctf_include")}, []int32{h("ctf_exclude")}},
		{decfilm.ModeStrongholds, []int32{h("strongholds_include")}, []int32{h("strongholds_exclude")}},
		{decfilm.ModeOddball, []int32{h("oddball_include")}, []int32{h("oddball_exclude")}},
		{decfilm.ModeKOTH, []int32{mapvar.LabelHashHillInclude}, nil},
		{decfilm.ModeTotalControl, []int32{h("totalcontrol_include")}, []int32{h("totalcontrol_exclude")}},
	}
	for _, c := range cases {
		f := ModeFilters(c.mode)
		if len(f.Inclus) != len(c.includes) || len(f.Exclus) != len(c.excludes) {
			t.Errorf("%q: includes %v excludes %v", c.mode, f.Inclus, f.Exclus)
			continue
		}
		for _, l := range c.includes {
			if !f.Inclus[l] {
				t.Errorf("%q: include %d missing", c.mode, l)
			}
		}
		for _, l := range c.excludes {
			if !f.Exclus[l] {
				t.Errorf("%q: exclude %d missing", c.mode, l)
			}
		}
	}
}

// TestModesWithout: Solitude's Flag Delivery Plates (#2528, #2525) carry ctf_include and
// flag_delivery: every mode but CTF lacks them, Slayer ("") among them; an unlabeled object is
// created in every mode.
func TestModesWithout(t *testing.T) {
	plate := mapvar.Object{Labels: []int32{mapvar.LabelHash("ctf_include"), mapvar.LabelHash("flag_delivery")}}
	got := ModesWithout(plate)
	if len(got) != len(modeLabelStems) || got[0] != "" {
		t.Fatalf("plate absent in %v", got)
	}
	for _, m := range got {
		if m == decfilm.ModeCTF {
			t.Fatalf("plate absent in CTF: %v", got)
		}
	}
	if got := ModesWithout(mapvar.Object{}); got != nil {
		t.Fatalf("unlabeled object absent in %v", got)
	}
	if ModeKey(decfilm.ModeSlayer) != "" || ModeKey(decfilm.ModeCTF) != decfilm.ModeCTF {
		t.Fatalf("mode keys: %q %q", ModeKey(decfilm.ModeSlayer), ModeKey(decfilm.ModeCTF))
	}
}
