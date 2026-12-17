// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_ledger_more.go — the ledger's lookup kinds from the document's remaining layers:
// equipment (power-ups on and off, thruster use, grapple, repulsor pushes, placed equipment),
// objectives (flag, zones, VIP, bomb), vehicle spawns, and the type of a death no one claimed.
// Each is a record the decoder already published, re-read as dated and placed events; none is
// inferred from positions. See serve_ledger_places.go for `pos` and the filters.

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
)

// moreKinds are this file's kinds, ranked after serve_ledger_places.go's within a frame.
var moreKinds = []string{
	"equipmentOn", "equipmentOff", "abilityUse", "grapple", "knockback", "equipmentPlaced", "itemDropped",
	"flagTaken", "flagDropped", "flagHome", "zoneActivated", "zoneCaptured", "zoneLost",
	"vipStart", "vipEnd", "bombPickup", "bombDrop", "bombPlant", "vehicleSpawn", "shieldBreak",
	"equipmentActivation",
}

func init() {
	for i, k := range moreKinds {
		ledgerKindRank[k] = 20 + i
	}
}

// moreEvents reads every layer of this file.
func (b *ledgerBuilder) moreEvents() {
	b.equipmentEpisodes()
	b.abilityImpulses()
	b.equipmentUses()
	b.equipmentActivations()
	b.grapples()
	b.knockbacks()
	b.equipmentPlacements()
	b.flags()
	b.zones()
	b.vip()
	b.bombs()
	b.vehicleSpawns()
	b.shieldBreaks()
}

// shieldBreakEps: a published shield fraction at or below this is zero (the viewer's
// shields3d.ts EPS; the field is quantized in 64ths).
const shieldBreakEps = 0.005

// shieldBreaks: a life's published shield (Point.Sh) dropping to zero, the target the player,
// facts.until the frame it rises again or the life ends (the viewer's depleted run, the broken
// shield's arcs). The film publishes the shield only on change, so the drop is at its first zero.
func (b *ledgerBuilder) shieldBreaks() {
	n := 0
	for i := range b.doc.Tracks {
		t := &b.doc.Tracks[i]
		prev := float32(-1)
		open := -1
		for _, p := range t.Points {
			if p.Sh == nil {
				continue
			}
			v := *p.Sh
			if v <= shieldBreakEps && prev > shieldBreakEps {
				open = len(b.events)
				e := b.add(fmt.Sprintf("shieldBreak/%d", n), "shieldBreak", p.T, nil, b.player(t.Slot, p.T), "", map[string]any{})
				e.Pos = tracked([]*replay.Track{t}, p.T)
				n++
			} else if v > shieldBreakEps && open >= 0 {
				b.events[open].Facts["until"] = p.T
				open = -1
			}
			prev = v
		}
		if open >= 0 && len(t.Points) > 0 {
			b.events[open].Facts["until"] = t.Points[len(t.Points)-1].T
		}
	}
}

// equipmentEpisodes: a power-up (camo, overshield) on and, when the end is a read transition
// rather than the carrier's death, off; with the carrier's kills and assists while it was on.
func (b *ledgerBuilder) equipmentEpisodes() {
	for i, e := range b.doc.EquipmentEpisodes {
		facts := map[string]any{"until": e.T1}
		if e.K > 0 {
			facts["kills"] = e.K
		}
		if e.A > 0 {
			facts["assists"] = e.A
		}
		b.add(fmt.Sprintf("equipment/%d/on", i), "equipmentOn", e.T0, b.player(e.Slot, e.T0), nil, "", facts).Type = e.Fam
		if e.EndRead {
			b.add(fmt.Sprintf("equipment/%d/off", i), "equipmentOff", e.T1, b.player(e.Slot, e.T1), nil, "", nil).Type = e.Fam
		}
	}
}

// abilityImpulses: a measured ability use (the thruster; see replay.AbilityImpulse for coverage).
func (b *ledgerBuilder) abilityImpulses() {
	for i, a := range b.doc.AbilityImpulses {
		b.add(fmt.Sprintf("ability/%d", i), "abilityUse", a.T, b.player(a.Slot, a.T), nil, "", nil).Type = a.Family
	}
}

// equipmentUses: every activation of a carried equipment object the film records
// (`carriedEquipment[].uses`, the i21 activation reads: the same frames the viewer's equipment
// layer plays each use's activate effect at, equipment3d.ts `activations`), as `abilityUse` typed
// by the object's family in the title's family vocabulary (`translocator_beacon`, `powerup_camo`,
// `powerup_overshield`, `repulsor`, `grapple`, `wall`, `sensor`, `thruster`...), the same
// vocabulary as the thruster's impulses. The family is the object's own (schema 107), else its
// palette rank's (`abilityLabels`), else "unknown": no use is dropped for a missing name.
func (b *ledgerBuilder) equipmentUses() {
	for i, c := range b.doc.CarriedEquipment {
		fam := c.Family
		if fam == "" {
			if l, ok := b.doc.AbilityLabels[strconv.Itoa(c.R)]; ok {
				fam = l.Family
			}
		}
		if fam == "" {
			fam = "unknown"
		}
		for j, t := range c.Uses {
			b.add(fmt.Sprintf("ability/use/%d/%d", i, j), "abilityUse", t, b.player(c.Slot, t), nil, "", map[string]any{"source": "activation"}).Type = fam
		}
	}
}

// grapples: a grapple shot, from the player (pos) to its anchor (facts.anchor), until T1.
func (b *ledgerBuilder) grapples() {
	for i, g := range b.doc.GrappleLines {
		facts := map[string]any{"anchor": map[string]float32{"x": g.AX, "y": g.AY, "z": g.AZ}, "until": g.T1}
		if g.Item != nil {
			// The hook pulled an object to the hand (schema 136): which, and when it left its place.
			facts["item"] = map[string]any{"w": g.Item.W, "obj": g.Item.Obj, "ta": g.Item.TA}
		}
		b.add(fmt.Sprintf("grapple/%d", i), "grapple", g.T0, b.player(g.Slot, g.T0), nil, "", facts).Type = "grapple"
	}
}

// knockbacks: a player pushed by equipment (the repulsor), by whom when the film says.
func (b *ledgerBuilder) knockbacks() {
	for i, k := range b.doc.Knockbacks {
		var actor *ledgerPlayer
		if k.By != nil {
			actor = b.player(*k.By, k.T)
		}
		facts := map[string]any{}
		if k.VX != nil && k.VY != nil && k.VZ != nil {
			facts["velocity"] = map[string]float32{"x": *k.VX, "y": *k.VY, "z": *k.VZ}
		}
		e := b.add(fmt.Sprintf("knockback/%d", i), "knockback", k.T, actor, b.player(k.Slot, k.T), "", facts)
		e.Pos = tracked(b.slotTracks[k.Slot], k.T)
	}
	// An object that is not a player pushed (a vehicle, a grenade, a projectile; schema 146): type
	// "object", the object's handle and the effect the game played on it in facts.
	for i, k := range b.doc.ObjectKnockbacks {
		var actor *ledgerPlayer
		if k.By != nil {
			actor = b.player(*k.By, k.T)
		}
		facts := map[string]any{"object": k.Object, "gen": k.Gen}
		if k.Effect != "" {
			facts["effect"] = k.Effect
		}
		b.add(fmt.Sprintf("knockback/object/%d", i), "knockback", k.T, actor, nil, "", facts).Type = "object"
	}
}

// equipmentPlacements: equipment objects at their own place. Dropped ones (a dead player's
// grenades and equipment, `origin` "dropped") are `itemDropped`; the rest (deployed, or of an
// unknown origin, facts.origin) are `equipmentPlaced`.
func (b *ledgerBuilder) equipmentPlacements() {
	for i, p := range b.doc.EquipmentPlacements {
		var actor *ledgerPlayer
		if p.Owner >= 0 {
			actor = b.player(uint32(p.Owner), p.T0)
		}
		facts := map[string]any{"until": p.T1}
		if p.End != "" {
			facts["end"] = p.End
		}
		kind := "equipmentPlaced"
		if p.Origin == replay.OriginDropped {
			kind = "itemDropped"
		} else if p.Origin != "" {
			facts["origin"] = p.Origin
		}
		e := b.add(fmt.Sprintf("placement/%d", i), kind, p.T0, actor, nil, "", facts)
		e.Type = p.Family
		e.Pos = &ledgerPos{X: p.X, Y: p.Y, Z: p.Z, From: posEvent}
	}
}

// flags: each flag's state changes. Taken (carried), dropped, back home (facts.from says from
// which state: a capture or a return are the objective events, `objective`).
func (b *ledgerBuilder) flags() {
	for fi, f := range b.doc.FlagCarries {
		typ := fmt.Sprintf("team%d", f.Team)
		prev := ""
		var carrier string
		for si, s := range f.Spans {
			state := s.State
			if state == replay.FlagStateCarriedOpen {
				state = replay.FlagStateCarried
			}
			if state == prev {
				continue
			}
			id := fmt.Sprintf("flag/%d/%d", fi, si)
			facts := map[string]any{"flagTeam": f.Team, "until": s.T1}
			if prev != "" {
				facts["from"] = prev
			}
			switch state {
			case replay.FlagStateCarried:
				if s.XUID != nil {
					carrier = *s.XUID
				}
				e := b.add(id, "flagTaken", s.T0, b.xuidPlayer(carrier), nil, "", facts)
				e.Type, e.Pos = typ, b.ground(s.X, s.Y, b.xuidTracks[carrier], s.T0)
			case replay.FlagStateDropped:
				e := b.add(id, "flagDropped", s.T0, b.xuidPlayer(carrier), nil, "", facts)
				e.Type, e.Pos = typ, b.ground(s.X, s.Y, b.xuidTracks[carrier], s.T0)
			case replay.FlagStateHome:
				if prev != "" {
					b.add(id, "flagHome", s.T0, nil, nil, "", facts).Type = typ
				}
			}
			prev = state
		}
	}
}

// zoneName is a zone's letter ("A") when the document ranks it, else its index.
func zoneName(z replay.ZoneState) string {
	if z.LetterRank != nil && *z.LetterRank >= 0 && *z.LetterRank < 26 {
		return string(rune('A' + *z.LetterRank))
	}
	return fmt.Sprintf("zone%d", z.ZoneRef)
}

// zones: a zone becoming active (King of the Hill's moving hill), captured by a team (a new owner)
// and lost (back to no owner), at the zone's own place (`mapObjectives.zones`).
func (b *ledgerBuilder) zones() {
	for zi, z := range b.doc.ZoneStates {
		var pos *ledgerPos
		if mo := b.doc.MapObjectives; mo != nil && z.ZoneRef >= 0 && z.ZoneRef < len(mo.Zones) {
			c := mo.Zones[z.ZoneRef]
			pos = &ledgerPos{X: c.X, Y: c.Y, Z: c.Z, From: posEvent}
		}
		typ := strings.ToLower(zoneName(z))
		var owner *int
		active := false
		for si, s := range z.Spans {
			add := func(kind string, team *int) {
				facts := map[string]any{"zone": zi, "until": s.T1}
				var actor *ledgerPlayer
				if team != nil {
					t := *team
					facts["team"] = t
					actor = &ledgerPlayer{Team: &t}
				}
				e := b.add(fmt.Sprintf("zone/%d/%d/%s", zi, si, kind), kind, s.T0, actor, nil, "", facts)
				if pos != nil {
					p := *pos
					e.Pos = &p
				}
				e.Type = typ
			}
			if s.Active && !active {
				add("zoneActivated", nil)
			}
			switch {
			case s.Owner != nil && (owner == nil || *owner != *s.Owner):
				add("zoneCaptured", s.Owner)
			case s.Owner == nil && owner != nil:
				add("zoneLost", owner)
			}
			owner, active = s.Owner, s.Active
		}
	}
}

// vip: the VIP crown's holder, start and (when closed) end.
func (b *ledgerBuilder) vip() {
	for i, v := range b.doc.VipCrown {
		b.add(fmt.Sprintf("vip/%d/start", i), "vipStart", v.T0, b.xuidPlayer(v.XUID), nil, "", nil)
		if v.Closed {
			b.add(fmt.Sprintf("vip/%d/end", i), "vipEnd", v.T1, b.xuidPlayer(v.XUID), nil, "", nil)
		}
	}
}

// bombs: the bomb's carries and its plants (armed at T, after arming from StartT).
func (b *ledgerBuilder) bombs() {
	for i, c := range b.doc.BombCarries {
		b.add(fmt.Sprintf("bomb/%d/pickup", i), "bombPickup", c.T0, b.xuidPlayer(c.XUID), nil, "", nil)
		if c.Closed {
			b.add(fmt.Sprintf("bomb/%d/drop", i), "bombDrop", c.T1, b.xuidPlayer(c.XUID), nil, "", nil)
		}
	}
	for i, a := range b.doc.BombArmings {
		b.add(fmt.Sprintf("bomb/plant/%d", i), "bombPlant", a.T, nil, nil, "", map[string]any{"armStart": a.StartT, "fuseMs": a.FuseMS})
	}
}

// vehicleSpawns: a vehicle appearing, at its spawn place when the document has it.
func (b *ledgerBuilder) vehicleSpawns() {
	for i := range b.doc.Vehicles {
		v := &b.doc.Vehicles[i]
		typ := v.Family
		if typ == "" {
			typ = v.Chassis
		}
		e := b.add(fmt.Sprintf("vehicle/%d/spawn", i), "vehicleSpawn", v.T0, nil, nil, "", map[string]any{"vehicle": fmt.Sprintf("vehicle/%d", i)})
		e.Type = typ
		if v.Spawn != nil {
			e.Pos = &ledgerPos{X: v.Spawn.X, Y: v.Spawn.Y, Z: v.Spawn.Z, From: posEvent}
		} else {
			e.Pos = vehicleAt(v, v.T0)
		}
	}
}

// vehicleDestroyer names who destroyed a vehicle, when the document says.
func (b *ledgerBuilder) vehicleDestroyer(v *replay.VehicleTrack) (*ledgerPlayer, map[string]any) {
	facts := map[string]any{}
	d := v.Destruction
	if d == nil {
		return nil, facts
	}
	if d.CauseKey != "" {
		facts["cause"] = d.CauseKey
	}
	if len(d.Killed) > 0 {
		facts["killed"] = d.Killed
	}
	if d.By != nil && d.By.XUID != "" {
		return b.xuidPlayer(d.By.XUID), facts
	}
	return nil, facts
}

// ledgerDeathClasses folds the decoder's source classes (its French ids in older documents, the
// stable ids in newer ones) into the ledger's: what dealt the fatal damage.
var ledgerDeathClasses = map[string]string{
	"ARME": "weapon", "MELEE": "melee", "GRENADE": "grenade", "VEHICULE": "vehicle",
	"OBJET_EXPLOSIF": "explosive", "DEGAT_GLOBAL": "environment", "INCONNU": "unknown",
	"weapon": "weapon", "melee": "melee", "grenade": "grenade", "vehicle": "vehicle",
	"explosive": "explosive", "environment": "environment", "suicide": "weapon", "unknown": "unknown",
}

// ledgerKillCauseMs: a kill and its kill cause (`killCauses`) are the same feed line, within it.
const ledgerKillCauseMs = 1500

// deathCauses types the deaths and kills by what dealt the fatal damage, as the game's feed
// credits them. A death no one is credited with (a fall, the player's own grenade, an exploding
// object) is a suicide (`facts.suicide`); its type is the fatal source: "environment" (a fall,
// out of bounds, world damage), "suicide" (their own weapon), "explosive". A kill whose fatal
// damage came from the world is the credited player's knock-off (the victim fell after their
// damage), typed "environment", and so is its victim's death.
func (b *ledgerBuilder) deathCauses() {
	if b.doc.OriginMs == nil {
		return
	}
	origin := *b.doc.OriginMs
	knocked := map[string]bool{}
	for i := range b.events {
		e := &b.events[i]
		if e.Kind != "kill" || e.Actor == nil || e.Actor.XUID == "" {
			continue
		}
		best, gap := -1, int64(ledgerKillCauseMs+1)
		for j, k := range b.doc.KillCauses {
			d := int64(k.FeedMs) - origin - e.Ms
			if d < 0 {
				d = -d
			}
			if k.Killer == e.Actor.XUID && d < gap && (k.Victim == "" || e.Target == nil || e.Target.XUID == "" || k.Victim == e.Target.XUID) {
				best, gap = j, d
			}
		}
		if best < 0 {
			continue
		}
		k := b.doc.KillCauses[best]
		class := ledgerDeathClasses[k.Class]
		if class == "" {
			continue
		}
		e.Facts["source"] = class
		if k.Category != "" {
			e.Facts["category"] = k.Category
		}
		if class == "environment" {
			e.Type = "environment"
			knocked[e.ID] = true
		}
	}
	used := make([]bool, len(b.doc.NeutralDeaths))
	for i := range b.events {
		e := &b.events[i]
		if e.Kind != "death" {
			continue
		}
		if e.Facts["cause"] == "killed" {
			if id, _ := e.Facts["kill"].(string); knocked[id] {
				e.Type = "environment"
			}
			continue
		}
		if e.Actor == nil || e.Actor.XUID == "" {
			continue
		}
		lo, hi := b.frameMs(e.Frame-ledgerDeathBefore), b.frameMs(e.Frame)+ledgerDeathAfterMs
		for j, n := range b.doc.NeutralDeaths {
			ms := int64(n.FeedMs) - origin
			if used[j] || n.XUID != e.Actor.XUID || ms < lo || ms > hi {
				continue
			}
			used[j] = true
			e.Facts["suicide"] = true
			switch class := ledgerDeathClasses[n.Kind]; class {
			case "environment", "explosive":
				e.Type = class
			case "":
				e.Type = n.Kind
			default:
				e.Type = "suicide"
			}
			break
		}
	}
}

// activationModes names genre 30's +0x14 mode as the apply 0x142f10cb8 switches on it (0x142f10ef0).
var activationModes = [4]string{"activation", "translocator", "abilityEvent", "abilityTarget"}

// equipmentActivations: every `biped_equipment_activation` (genre 30 of view A) the film records
// (`equipmentActivations[]`, schema 156), at its own frame, typed by its mode. The actor is the
// message's reference 0 read as a biped slot (INFERRED); facts carry the raw variant-name StringId,
// the three references and the payload. Nothing filters a message out.
func (b *ledgerBuilder) equipmentActivations() {
	for i, a := range b.doc.EquipmentActivations {
		facts := map[string]any{
			"mode": a.Mode, "variant": fmt.Sprintf("%08x", a.Variant), "refs": a.Refs,
			"v10": a.V10, "f16": a.F16, "v17": a.V17, "v0c": a.V0C, "v15": a.V15,
		}
		if a.Handle != nil {
			facts["handle"] = fmt.Sprintf("%08x", *a.Handle)
		}
		if a.Target {
			facts["target"] = true
		}
		if a.PosQ != nil {
			facts["posQ"] = *a.PosQ
		}
		var actor *ledgerPlayer
		if r := a.Refs[0]; r != nil {
			actor = b.player(uint32(r.Index), a.T) //nolint:gosec // a slot index
		}
		e := b.add(fmt.Sprintf("activation/%d", i), "equipmentActivation", a.T, actor, nil, "", facts)
		e.Type = activationModes[a.Mode&3]
	}
}
