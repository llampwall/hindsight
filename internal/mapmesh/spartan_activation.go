// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package mapmesh

// spartan_activation.go: the third-person activation animation of every carried equipment, baked
// onto the Spartan body by one rule from the tags (docs/research/equipment-activation.md).
//
// Each carried `eqip`'s single abilities record (root +0x904, stride 0x344) names its third-person
// activation animation at +0x328, a StringID (libtool `equipment all`: Active Camo aceaf8f2 and
// Overshield fd8a47af -> e0878928, Repulsor 1e79ebda -> 99f9e4fd, the sensors -> 7ae1ee4c, Drop Wall
// and Repair Field -> 0f7afa75, Translocator 10bea582 -> 33d4078e). That StringID is the action
// label of mode-tree entries `<mode> / <class> / any / any / <action>` in the Spartan graph chain
// (one per weapon class, combat and crouch, overlay slot, type `replacement`). Each entry is baked
// as `<mode>:<class>:<action>` from the set's overlay table (action in its `#<8 hex>` form when
// its text is unknown), and the
// GLB's asset extras map each equipment family to its action (`equipmentActivation`), so the view
// picks the clip by the family used and the class held.

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/JGtm/halo-infinite-map-images/himap"

	"github.com/llampwall/infinite-theater-3d/internal/ekurport"
	"github.com/llampwall/infinite-theater-3d/internal/refdata"
)

// The carried eqip's abilities block and the third-person activation animation field of its record
// (CONFIRMED by libtool `equipment all`, Library commit 13ee81f7).
const (
	eqipOffAbilities          = 0x904
	eqipAbilityStride         = 0x344
	abilityOffActivationAnim3 = 0x328
)

// equipmentActivationKey is the Spartan GLB's asset extras key: equipment family -> action label.
const equipmentActivationKey = "equipmentActivation"

// equipmentActivations reads, per equipment family, the third-person activation animation its
// carried eqip names (+0x328). A family whose eqip is not in the module or names none is left out.
func equipmentActivations(ctx context.Context, a *himap.Arsenal) map[string]uint32 {
	families := refdata.Labels().EquipmentFamilies
	out := map[string]uint32{}
	for _, e := range refdata.EquipmentEnergy().Entries {
		pickup, ok := e.PickupID()
		if !ok {
			continue
		}
		family, ok := families[pickup]
		if !ok {
			continue
		}
		if _, done := out[family]; done {
			continue
		}
		carried, ok := e.CarriedID()
		if !ok {
			continue
		}
		raw, err := a.ExtraitTag(carried)
		if err != nil {
			slog.InfoContext(ctx, "equipment activation: carried object unreadable", "family", family, "eqip", fmt.Sprintf("%08x", carried), "err", err)
			continue
		}
		id, err := activationAnimationOf(raw)
		if err != nil {
			slog.WarnContext(ctx, "equipment activation: abilities layout", "family", family, "eqip", fmt.Sprintf("%08x", carried), "err", err)
			continue
		}
		if id != 0 {
			out[family] = id
		}
	}
	return out
}

// activationAnimationOf reads +0x328 of an eqip's single abilities record; 0 without one.
func activationAnimationOf(raw []byte) (uint32, error) {
	t, err := ekurport.ParseTag(raw)
	if err != nil {
		return 0, err
	}
	root, err := t.Root()
	if err != nil {
		return 0, err
	}
	abilities, err := root.Block(eqipOffAbilities, eqipAbilityStride)
	if err != nil || abilities.Len() != 1 {
		return 0, nil //nolint:nilerr // no single ability: not a carried object
	}
	return abilities.At(0).U32(abilityOffActivationAnim3)
}

// activationClipName is the baked name of a mode-tree entry `<mode> / <class> / any / any /
// <action>`; "" for an entry whose weapon type or set level is not `any`.
func activationClipName(labels [himap.NiveauxModes]uint32) string {
	anyID := himap.NomAnimation("any")
	if labels[2] != anyID || labels[3] != anyID {
		return ""
	}
	return himap.NomEtiquette(labels[0]) + ":" + himap.NomEtiquette(labels[1]) + ":" + himap.NomEtiquette(labels[4])
}

// activationClips decodes every set overlay (himap GrapheAnimation.Surcouches, set record +0x1c)
// whose label is one of `actions`, first graph of the chain wins per name; a graph whose skeleton
// does not match is skipped. The activations are overlays, never actions: the Spartan graphs carry
// no action labeled e0878928 (gamefiles test, 2026-12-16), so reading Entrees baked none.
func activationClips(ctx context.Context, gs *himap.GraphesAnimation, skeletonMatch map[uint32]error, actions map[uint32]bool) []himap.ClipGLB {
	var out []himap.ClipGLB
	seen := map[string]bool{}
	for _, graph := range gs.Tous() {
		for _, entry := range graph.Surcouches {
			if !actions[entry.Etiquettes[himap.NiveauxModes-1]] {
				continue
			}
			name := activationClipName(entry.Etiquettes)
			if name == "" || seen[name] {
				continue
			}
			seen[name] = true
			source, rank, err := gs.Resout(graph, entry)
			if err != nil {
				slog.WarnContext(ctx, "equipment activation clip unresolved", "path", entry.Chemin(), "err", err)
				continue
			}
			c, err := source.Decode(rank)
			if err == nil {
				err = skeletonMatch[c.Graphe]
			}
			if err != nil {
				slog.WarnContext(ctx, "equipment activation clip not baked", "path", entry.Chemin(), "err", err)
				continue
			}
			out = append(out, himap.ClipGLB{Nom: name, Clip: c, Chemin: entry.Chemin(), Cadence: himap.CadenceAnimation(c.Animation)})
		}
	}
	return out
}
