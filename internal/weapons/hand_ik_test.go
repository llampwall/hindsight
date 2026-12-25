// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"slices"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

// spartanLikeGraph is a graph shaped like jmad 6514a7e3's rows (the Library's
// coverage-jmad-ik-sets.md, 2026-12-24): set 0 holds the left-hand point, set 1 holds none.
func spartanLikeGraph() *himap.GrapheAnimation {
	h := himap.NomAnimation
	node := func(level int, labels ...string) himap.NoeudIK {
		n := himap.NoeudIK{Niveau: level, Jeu: -1}
		for i, l := range labels {
			n.Etiquettes[i] = h(l)
		}
		return n
	}
	with := func(n himap.NoeudIK, set int) himap.NoeudIK { n.Jeu = set; return n }
	return &himap.GrapheAnimation{
		PointsIK: []himap.PointIK{
			{Source: h("right_hand"), Destination: h("right_hand_spartan"), Attache: himap.AttacheArmePrimaire},
			{Source: markerLeftHand, Destination: markerLeftHandSpartan, Attache: himap.AttacheArmePrimaire},
		},
		JeuxIK: []himap.JeuIK{
			{Points: []himap.PointJeuIK{{Point: 1}}},
			{},
		},
		NoeudsIK: []himap.NoeudIK{
			node(0, "combat"),
			with(node(1, "combat", "hammer"), 0),
			node(2, "combat", "hammer", "any"),
			node(2, "combat", "hammer", "ctf"),
			node(1, "combat", "rifle"),
			with(node(2, "combat", "rifle", "any"), 0),
			node(0, "crouch"),
			with(node(1, "crouch", "hammer"), 0),
			with(node(2, "crouch", "hammer", "ctf"), 1),
			node(0, "sprint"),
			node(1, "sprint", "hammer"),
			node(1, "sprint", "rifle"),
		},
	}
}

func TestLeftHandModesSelection(t *testing.T) {
	g := []*himap.GrapheAnimation{spartanLikeGraph()}
	h := himap.NomAnimation
	// The flag: hammer class, ctf type. Combat inherits the class row's set (the ctf type row is
	// -1); crouch ctf names the empty set; sprint names none.
	if got := leftHandModes(g, h("hammer"), h("ctf")); !slices.Equal(got, []string{"combat"}) {
		t.Errorf("hammer ctf modes = %v, want [combat]", got)
	}
	// The hammer itself (type any): combat and crouch.
	if got := leftHandModes(g, h("hammer"), 0); !slices.Equal(got, []string{"combat", "crouch"}) {
		t.Errorf("hammer modes = %v, want [combat crouch]", got)
	}
	// A rifle of a type the tree has no row for: the any row's set.
	if got := leftHandModes(g, h("rifle"), h("br")); !slices.Equal(got, []string{"combat"}) {
		t.Errorf("rifle br modes = %v, want [combat]", got)
	}
}

func TestLeftHandModesDisabledPoint(t *testing.T) {
	g := spartanLikeGraph()
	g.JeuxIK[0].Points[0].Desactive = true
	if got := leftHandModes([]*himap.GrapheAnimation{g}, himap.NomAnimation("hammer"), 0); len(got) != 0 {
		t.Errorf("modes with the point disabled = %v, want none", got)
	}
}
