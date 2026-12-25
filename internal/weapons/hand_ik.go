// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

// hand_ik.go: the off hand on the held weapon. The game pulls a third-person Spartan's left hand
// onto the weapon by IK on top of the clip. The Spartan graph (jmad 6514a7e3; 000033ce holds the
// same rows under other set numbers) has one IK point for it: source marker `left_hand` on the
// body, attached to the primary weapon, destination marker `left_hand_spartan` on the weapon,
// weight from `animation_event_function_left_hand_ik` (default 1.0). Which IK set is active is
// chosen by the mode tree: each node (mode, weapon class, weapon type) carries an `ik set`, -1 for
// none. The Library's coverage-jmad-ik-sets.md, section 2026-12-24, has the rows: combat hammer,
// rifle, turret, missile and pistol, crouch hammer, rifle, missile and pistol select the set that
// holds the point; crouch ctf and unarmed an empty set; sprint none at any level.
//
// The rule here is read from the graph's rows, never a list of classes: for a weapon's class and
// type, per mode, the deepest of its type, class and mode nodes that names a set (INFERRED: a -1
// node takes its parent's set; under combat:hammer only the class row names one), and that set
// holds an enabled point from `left_hand` to the primary weapon's `left_hand_spartan`. The type
// row is the weapon's own when the tree has it, else `any`.

import (
	"context"
	"log/slog"
	"sort"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

// StringIDs of the IK point's markers (murmur3 of the names; libtool tag 6514a7e3).
const (
	markerLeftHand        = 0x05dda91c // left_hand, on the Spartan
	markerLeftHandSpartan = 0x4702513c // left_hand_spartan, on the weapon
)

// HandIK is how the Spartan's left hand takes a weapon: the weapon model's `left_hand_spartan`
// marker frame (model space, GLB axes) and the modes (the clip names' first word: combat, crouch,
// a vehicle seat...) whose IK set pulls the left hand onto it for this weapon's class and type.
type HandIK struct {
	Marker PadOffset `json:"marker"`
	Modes  []string  `json:"modes"`
}

// readHandIK reads each weapon key's left-hand marker and the modes that select the left-hand IK
// for its class and type. A weapon without the marker, or whose class does not read, is left out
// (its left hand plays the clip as baked).
func readHandIK(ctx context.Context, a *himap.Arsenal, keys []string) map[string]HandIK {
	out := map[string]HandIK{}
	gs, err := a.GraphesDuSpartan(ctx)
	if err != nil {
		slog.WarnContext(ctx, "hand IK: Spartan graphs unreadable", "err", err)
		return out
	}
	markers := readModelMarker(ctx, a, keys, markerLeftHandSpartan)
	for _, key := range keys {
		m, ok := markers[key]
		if !ok {
			continue
		}
		id, err := parseKey(key)
		if err != nil {
			continue
		}
		labels, err := a.EtiquettesAnimationArme(id, gs)
		if err != nil {
			slog.DebugContext(ctx, "hand IK: weapon class unreadable", "key", key, "err", err)
			continue
		}
		modes := leftHandModes(gs.Tous(), labels.Classe, labels.Type)
		if len(modes) == 0 {
			continue
		}
		out[key] = HandIK{Marker: m, Modes: modes}
	}
	slog.InfoContext(ctx, "hand IK read", "weapons", len(keys), "with_ik", len(out))
	return out
}

// leftHandModes lists, by name, the modes of graphs `chain` (own graph first, then the ones it
// inherits) whose IK set for weapon class `class` and type `typ` (0: none, read as `any`) holds
// the left-hand point. For each mode the first graph whose tree has the (mode, class) node
// decides, with its own set numbering.
func leftHandModes(chain []*himap.GrapheAnimation, class, typ uint32) []string {
	anyID := himap.NomAnimation("any")
	if typ == 0 {
		typ = anyID
	}
	seen := map[uint32]bool{}
	var out []string
	for _, g := range chain {
		for _, n := range g.NoeudsIK {
			if n.Niveau != 0 || seen[n.Etiquettes[0]] {
				continue
			}
			mode := n.Etiquettes[0]
			for _, h := range chain {
				on, found := leftHandIn(h, mode, class, typ, anyID)
				if !found {
					continue
				}
				seen[mode] = true
				if on {
					out = append(out, himap.NomEtiquette(mode))
				}
				break
			}
		}
	}
	sort.Strings(out)
	return out
}

// leftHandIn resolves the IK set graph `g` selects for (mode, class, type) and whether it holds
// the left-hand point; found is false when `g`'s tree has no (mode, class) node.
func leftHandIn(g *himap.GrapheAnimation, mode, class, typ, anyID uint32) (on, found bool) {
	modeSet, classSet, typeSet, anyTypeSet := -1, -1, -1, -1
	hasType := false
	for _, n := range g.NoeudsIK {
		e := n.Etiquettes
		switch {
		case n.Niveau == 0 && e[0] == mode:
			modeSet = n.Jeu
		case n.Niveau == 1 && e[0] == mode && e[1] == class:
			classSet, found = n.Jeu, true
		case n.Niveau == 2 && e[0] == mode && e[1] == class && e[2] == typ:
			typeSet, hasType = n.Jeu, true
		case n.Niveau == 2 && e[0] == mode && e[1] == class && e[2] == anyID:
			anyTypeSet = n.Jeu
		}
	}
	if !found {
		return false, false
	}
	if !hasType {
		typeSet = anyTypeSet
	}
	set := -1
	for _, s := range []int{typeSet, classSet, modeSet} {
		if s >= 0 {
			set = s
			break
		}
	}
	return setHoldsLeftHand(g, set), true
}

// setHoldsLeftHand: set `set` of graph `g` holds an enabled point from the body's `left_hand` to
// the primary weapon's `left_hand_spartan`.
func setHoldsLeftHand(g *himap.GrapheAnimation, set int) bool {
	if set < 0 || set >= len(g.JeuxIK) {
		return false
	}
	for _, p := range g.JeuxIK[set].Points {
		if p.Desactive || p.Point < 0 || p.Point >= len(g.PointsIK) {
			continue
		}
		pt := g.PointsIK[p.Point]
		if pt.Source == markerLeftHand && pt.Destination == markerLeftHandSpartan && pt.Attache == himap.AttacheArmePrimaire {
			return true
		}
	}
	return false
}
