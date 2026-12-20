// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package firstperson

import (
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

// TestWeaponModelRigRounds — a round holds at most one pair per weapon (the forced regions are per
// weapon on the arsenal), and a weapon's pair with no forced region comes in its first round.
func TestWeaponModelRigRounds(t *testing.T) {
	pl := func(i int, weap uint32, force bool) weaponModelRigPlan {
		p := weaponModelRigPlan{i: i, src: himap.SourcesArme{Arme: weap}, force: himap.VarianteModele{}}
		if force {
			p.force[1] = 2
		}
		return p
	}
	rounds := weaponModelRigRounds([]weaponModelRigPlan{pl(0, 0xa, true), pl(1, 0xb, true), pl(2, 0xa, false), pl(3, 0xa, true)})
	if len(rounds) != 3 {
		t.Fatalf("rounds: %d, want 3", len(rounds))
	}
	for r, round := range rounds {
		seen := map[uint32]bool{}
		for _, p := range round {
			if seen[p.src.Arme] {
				t.Fatalf("round %d holds weapon %x twice", r, p.src.Arme)
			}
			seen[p.src.Arme] = true
		}
	}
	if rounds[0][0].i != 2 {
		t.Fatalf("first round starts with plan %d, want the unforced 2", rounds[0][0].i)
	}
}

// TestWeaponModelRigOrder — the dispatch takes the first job of every round before any second one.
func TestWeaponModelRigOrder(t *testing.T) {
	r := func(n int) []weaponModelRigPlan { return make([]weaponModelRigPlan, n) }
	got := weaponModelRigOrder([][]weaponModelRigPlan{r(3), r(1), r(2)})
	want := []int{0, 3, 4, 1, 5, 2}
	if len(got) != len(want) {
		t.Fatalf("order %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("order %v, want %v", got, want)
		}
	}
}