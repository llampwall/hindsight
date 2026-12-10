// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

import (
	"context"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestNavpointMarkersGame — the objective navpoints' anchors (Library objective-navpoint.md
// section 6): the flag's render model carries two chud_nav_point instances on its node 1 (0.596 and
// 0.950 above it, in that order), the Oddball's one at its node 0; the Spartan's chud_nav_point is
// on b_pedestal and its head on b_head.
func TestNavpointMarkersGame(t *testing.T) {
	ctx := context.Background()
	root, module := heldModule(t)
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Close() }()
	got := readNavpointMarkers(ctx, a, []string{"2a392328", "0017592c"})
	flag, ball := got["2a392328"], got["0017592c"]
	t.Logf("flag %v ball %v", flag, ball)
	if len(flag) != 2 || flag[0][1] >= flag[1][1] || flag[0][1] < 0.3 {
		t.Errorf("flag chud_nav_point %v, want two instances, the first the lower and above 0.3", flag)
	}
	if len(ball) != 1 {
		t.Errorf("ball chud_nav_point %v, want one instance", ball)
	}
	markers, err := readBodyMarkers(ctx, root, module, nil)
	if err != nil {
		t.Fatal(err)
	}
	for name, bone := range map[string]string{"chud_nav_point": "b_pedestal", "head": "b_head"} {
		ms := markers[name]
		if len(ms) != 1 || ms[0].Bone != bone {
			t.Errorf("Spartan %s: %+v, want one instance on %s", name, ms, bone)
			continue
		}
		t.Logf("Spartan %s: bone %s p %v q %v", name, ms[0].Bone, ms[0].Position, ms[0].Rotation)
	}
}
