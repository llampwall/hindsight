// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package build

import (
	"context"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// TestObjectivesOfCountsWhatNobodyOwns: the objective actions of a slot no player is found for are
// counted (kills are not objective actions), whether the death feed was read or not.
func TestObjectivesOfCountsWhatNobodyOwns(t *testing.T) {
	recs := []types.StatRecord{
		{TimeMS: 1000, Slot: 10, Comps: map[int]types.StatValue{2: {A: 1}, 21: {A: 1}, 22: {A: 2}}},
	}
	for name, deaths := range map[string][]types.Death{"no death": {}, "death feed unread": nil} {
		pont := replay.NouveauPontParManche(recs, deathInstants(deaths), nil, nil)
		got, unnamed := objectivesOf(context.Background(), "m", recs, deaths, decfilm.ObjectiveTypeFlag, pont)
		if len(got) != 0 || unnamed != 3 {
			t.Errorf("%s: %d identified, %d without a player; want 0 and 3", name, len(got), unnamed)
		}
	}
}
