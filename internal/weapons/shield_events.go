// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
package weapons

// shield_events.go — the Spartan shield's looks past the hit, each on its game trigger (ported from
// infinite-library c8fdc47, feat/shield-2; its docs/SOLVED.md "Shield overlay", the trigger table).
//
// The events and their effects are read through the Library's readers (third_party library
// shield_sections.go, shield_biped.go, shield_events.go): the Spartan model's "shield" damage
// section gives the break (its instant response at damage threshold 0) and the recharge (its
// recharging effect), with its stun and recharge times; the biped gives the depleted loop (its
// attachment gated by shield_depleted), the despawn (its Rez Out effect, root +0x1624) and the
// overshield (the full-body property effect the model's overshield modifiers set). Each event's
// effect's parts that hold a shield generator are read here as the hit is (shield_hit.go), with
// the delay and duration of the effect event that holds the first.

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/JGtm/halo-infinite-map-images/library"
)

// The Spartan's biped and model (the player bipeds share hlmt 09ab2219; bipd ce809021 is the one
// The Library measured, its pbfx b2024569).
const (
	spartanBiped uint32 = 0xce809021
	spartanModel uint32 = 0x09ab2219
)

// ShieldEvents is the index's shield events: the "shield" section's timing and each event's look.
type ShieldEvents struct {
	// StunTime and StunDuration are the section's two stun fields (s): which one delays the
	// recharge after the last damage is not settled (The Library's INFERRED list). RechargeTime is
	// a full recharge's time (s).
	StunTime     float32 `json:"stunTime"`
	StunDuration float32 `json:"stunDuration"`
	RechargeTime float32 `json:"rechargeTime"`
	// Events by name (library.ShieldEvent*: break, recharge, depleted, despawn, overshield).
	Events map[string]*ShieldEvent `json:"events"`
	// Health: the biped's attachment whose effect holds a shield generator (shield_health.go); nil
	// when the biped has none.
	Health *ShieldHealth `json:"health"`
	// Fill: the biped's always-on generator attachment (scale A a function with no import, its
	// default; effe 661d5f3e, efge 29e3893e), drawn on every living Spartan; nil when it has none.
	Fill *ShieldHealth `json:"fill"`
}

// ShieldEvent is one event: its effect, the marker it plays at ("" the biped's origin; a name the
// view knows, else the StringID in hex), the shield generators it draws on the body, and the
// delay and duration bounds (s) of the effect event that holds the first of them.
type ShieldEvent struct {
	Effect     string             `json:"effect"`
	Marker     string             `json:"marker,omitempty"`
	Generators []*ShieldGenerator `json:"generators"`
	Delay      [2]float32         `json:"delay"`
	Duration   [2]float32         `json:"duration"`
	// Particles are the effect's particle generators, drawn by the view's generator pools: the
	// break's team-colored sparks (effe 85659616 event 2, efge 309c8665; infinite-library
	// shield-break.md).
	Particles []GeneratorEntry `json:"particles,omitempty"`
}

// ShieldEventCamo is the Active Camo activate effect's shield event: the MP camo's carried eqip
// aceaf8f2 abilities[0] +0x2d4 names effe b6c254ee (equipment_activate.go), whose event 3 (delay
// 1.1 s, 1.5 s) holds the third-person shield generator efge cae7b355 (shdv a1a016e3) beside sefc
// 181d0646 and drdf 1c373ad0; event 4 (1.1 s, 2 s) holds cmoe fa9b5489 (camo controls). Its
// particles are drawn as shot_effects.equipmentActivate.camo, so the event carries none here.
const (
	ShieldEventCamo           = "camo"
	camoActivateEffect uint32 = 0xb6c254ee
)

// readCamoActivateEvent reads the camo activate effect's shield generators as a shield event; nil
// when the effect holds none.
func readCamoActivateEvent(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string, gm *library.Game) (*ShieldEvent, error) {
	gens, why, err := gm.ShieldEventGenerators(camoActivateEffect)
	if err != nil {
		slog.WarnContext(ctx, "shield event effect unreadable", "event", ShieldEventCamo, "effe", fmt.Sprintf("%08x", camoActivateEffect), "err", err)
	}
	for _, w := range why {
		slog.DebugContext(ctx, "shield event: generator left out", "event", ShieldEventCamo, "why", w)
	}
	if len(gens.Generators) == 0 {
		return nil, nil
	}
	e := &ShieldEvent{Effect: fmt.Sprintf("%08x", camoActivateEffect), Generators: []*ShieldGenerator{}, Delay: gens.Delay, Duration: gens.Duration}
	// The generator plays at its part's own location: efge cae7b355's part (event 3) is at c510bc96
	// fx_root, the hit's origin its radius shrinks toward (2 -> 0 over the event).
	if fx, _ := gm.ParticleEffect(camoActivateEffect); fx != nil {
		for _, p := range fx.Parts {
			if p.ID == gens.Generators[0] {
				e.Marker = markerName(p.Location)
				break
			}
		}
	}
	for _, id := range gens.Generators {
		g, err := readShieldGenerator(ctx, a, gameRoot, module, dir, id)
		if err != nil {
			return nil, fmt.Errorf("shield %s generator %08x: %w", ShieldEventCamo, id, err)
		}
		if g != nil {
			e.Generators = append(e.Generators, g)
		}
	}
	if len(e.Generators) == 0 {
		return nil, nil
	}
	return e, nil
}

// knownMarkers names the markers the shield events play at.
var knownMarkers = map[uint32]string{library.HashName("fx_root"): "fx_root"}

func markerName(m uint32) string {
	if m == 0 {
		return ""
	}
	if n, ok := knownMarkers[m]; ok {
		return n
	}
	return fmt.Sprintf("%08x", m)
}

// readShieldEvents reads the Spartan's shield events and writes their generators' textures into
// dir; nil (logged) when the Library's readers cannot open the game's modules.
func readShieldEvents(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string) (*ShieldEvents, error) {
	paths, err := himap.GeometrySearchPathMonde(gameRoot, module)
	if err != nil {
		return nil, err
	}
	gm, err := library.OpenModules(paths...)
	if err != nil {
		slog.WarnContext(ctx, "library readers unavailable: no shield events", "err", err)
		return nil, nil
	}
	defer func() { _ = gm.Close() }()
	events, sections, skipped, err := gm.ShieldEvents(spartanBiped, spartanModel)
	if err != nil {
		slog.WarnContext(ctx, "shield events unreadable", "err", err)
		return nil, nil
	}
	for _, s := range skipped {
		slog.WarnContext(ctx, "shield events: part left out", "why", s)
	}
	out := &ShieldEvents{Events: map[string]*ShieldEvent{}}
	w := effectWriter{a: a, dir: dir, written: map[string]bool{}, gm: gm}
	shaders := generatorShaders{}
	if s := library.ShieldDamageSection(sections); s != nil {
		out.StunTime, out.StunDuration, out.RechargeTime = s.StunTime, s.StunDuration.Base, s.RechargeTime
	}
	for _, ev := range events {
		e := &ShieldEvent{Effect: fmt.Sprintf("%08x", ev.Effect), Marker: markerName(ev.Marker), Generators: []*ShieldGenerator{}}
		gens, why, err := gm.ShieldEventGenerators(ev.Effect)
		if err != nil {
			slog.WarnContext(ctx, "shield event effect unreadable", "event", ev.Name, "effe", e.Effect, "err", err)
		}
		for _, w := range why {
			slog.DebugContext(ctx, "shield event: generator left out", "event", ev.Name, "why", w)
		}
		e.Delay, e.Duration = gens.Delay, gens.Duration
		for _, id := range gens.Generators {
			g, err := readShieldGenerator(ctx, a, gameRoot, module, dir, id)
			if err != nil {
				return nil, fmt.Errorf("shield %s generator %08x: %w", ev.Name, id, err)
			}
			if g != nil {
				e.Generators = append(e.Generators, g)
			}
		}
		if fx, err := gm.ParticleEffect(ev.Effect); fx != nil {
			if err != nil {
				slog.DebugContext(ctx, "shield event effect read in part", "event", ev.Name, "effe", e.Effect, "err", err)
			}
			if e.Particles, err = w.libGenerators(ctx, gm, shaders, ev.Effect, fx.Parts); err != nil {
				return nil, fmt.Errorf("shield %s particle generators: %w", ev.Name, err)
			}
		}
		out.Events[ev.Name] = e
	}
	if e, err := readCamoActivateEvent(ctx, a, gameRoot, module, dir, gm); err != nil {
		return nil, err
	} else if e != nil {
		out.Events[ShieldEventCamo] = e
	}
	if out.Health, out.Fill, err = readShieldHealth(ctx, a, gameRoot, module, dir, gm); err != nil {
		return nil, err
	}
	return out, nil
}
