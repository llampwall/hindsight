// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

import (
	"context"
	"slices"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

// TestHandIKGame — the left hand's IK on the installed game (the Library's coverage-jmad-ik-sets.md,
// 2026-12-24): the flag 2a392328 (hammer, ctf) carries left_hand_spartan and takes the IK in combat
// only (crouch ctf selects the empty set, sprint none); the BR75 2b1824d5 (rifle) in combat and
// crouch, never in sprint.
func TestHandIKGame(t *testing.T) {
	ctx := context.Background()
	root, module := heldModule(t)
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Close() }()
	got := readHandIK(ctx, a, []string{"2a392328", "2b1824d5"})
	flag, br := got["2a392328"], got["2b1824d5"]
	t.Logf("flag %+v br %+v", flag, br)
	if !slices.Contains(flag.Modes, "combat") || slices.Contains(flag.Modes, "crouch") || slices.Contains(flag.Modes, "sprint") {
		t.Errorf("flag modes %v, want combat and neither crouch nor sprint", flag.Modes)
	}
	if flag.Marker.P == [3]float64{} {
		t.Errorf("flag left_hand_spartan marker %v, want the marker", flag.Marker)
	}
	if !slices.Contains(br.Modes, "combat") || !slices.Contains(br.Modes, "crouch") || slices.Contains(br.Modes, "sprint") {
		t.Errorf("BR75 modes %v, want combat and crouch, not sprint", br.Modes)
	}
}
