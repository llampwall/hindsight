// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// equipment_activate.go: the effect each equipment's carried `eqip` plays on its holder at every use,
// its `abilities[0]/activate effect` (Z-15 eqip.xml; abilities record +0x2d4, read with libtool
// `tag <eqip>` on 2026-12-04, docs/equipment-effects.md):
//
//	Active Camo aceaf8f2 -> effe b6c254ee (a blue sprite at marker 837cc441, the left hand, 0.4 s in)
//	Overshield  fd8a47af -> effe 65376388 (a sprite at 837cc441 in third person, fx_root in first)
//	Repulsor    1e79ebda -> effe 79e2aacd
//	Translocator 10bea582 -> effe df4e420d, Threat Sensor 4d01d90f -> 242a1fb1, Shroud Screen
//	4eebcb18 -> a664df3d, Threat Seeker 2f3f467b -> 05e6f71b (not in the base modules: not read)
//
// Marker 837cc441 (no name in the dictionary) is one instance on b_l_hand on the Spartan (mode
// 3db5318c) and on the first-person arms (mode 00003a73), libtool `markers`. Each effect is exported
// as a ShieldBodyEffect: its systems' locations mapped to body markers (bodyLocations), the unnamed
// ones exported by StringID in body_markers (shieldBodyMarkers).
package weapons

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"strconv"

	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/JGtm/halo-infinite-map-images/library"

	"github.com/llampwall/infinite-theater-3d/internal/refdata"
)

// abilityOffActivateEffect is the activate effect's tag reference in an abilities record.
const abilityOffActivateEffect = 0x2d4

// The abilities record's duration and secondary flags (Z-15 eqip.xml "abilities[]/duration",
// "secondary flags"; libtool `tag 1e79ebda -grep abilities`: duration +0x4 = 0.2, secondary flags
// +0x64 = 0x18600015) and the secondary flag that keeps the activate effect past the deactivation
// (bit 26, "Activation effects live after deactivation"; exe 0x140a0e674 tests record +0x64 bit 26
// before stopping it, infinite-library equipment-activate-effects.md section 1).
const (
	abilityOffDuration          = 0x4
	abilityOffSecondaryFlags    = 0x64
	abilityEffectsLiveAfterDeac = 1 << 26
)

// activateAbility is what the carried `eqip` says of its ability's activate effect: the effect,
// the ability's duration (seconds, <= 0 for none) and whether the effect lives past the deactivation.
type activateAbility struct {
	effect   uint32
	duration float32
	lives    bool
}

// readActivateEffect reads the activate effect of the carried `eqip` tag raw, with its ability's
// duration and bit 26; a zero effect when it has no single abilities record or names none.
func readActivateEffect(raw []byte) (activateAbility, error) {
	root, err := rootOfSize(raw, eqipRootSize)
	if err != nil {
		return activateAbility{}, err
	}
	abilities, err := root.Block(eqipOffAbilities, abilityStride)
	if err != nil || abilities.Len() != 1 {
		return activateAbility{}, nil //nolint:nilerr // no ability: not a carried object
	}
	rec := abilities.At(0)
	id, err := refOf(rec, abilityOffActivateEffect, groupEffect)
	if err != nil || id == 0 {
		return activateAbility{}, err
	}
	out := activateAbility{effect: id}
	if d, err := rec.F32(abilityOffDuration); err == nil {
		out.duration = d
	}
	if f, err := rec.U32(abilityOffSecondaryFlags); err == nil {
		out.lives = f&abilityEffectsLiveAfterDeac != 0
	}
	return out, nil
}

// equipmentActivate reads, per equipment family, its carried object's activate effect into
// out.EquipmentActivate; a family whose effect has no particle system the view draws is left out
// (logged). First carried object per family wins.
func (r shotReader) equipmentActivate(ctx context.Context, out *ShotTable) error {
	families := refdata.Labels().EquipmentFamilies
	for _, e := range refdata.EquipmentEnergy().Entries {
		pickup, ok := e.PickupID()
		if !ok {
			continue
		}
		family, ok := families[pickup]
		if !ok {
			continue
		}
		if _, done := out.EquipmentActivate[family]; done {
			continue
		}
		carried, ok := e.CarriedID()
		if !ok {
			continue
		}
		raw, err := r.ix.Extract(carried)
		if err != nil {
			slog.InfoContext(ctx, "equipment activate: carried object unreadable", "family", family, "eqip", fmt.Sprintf("%08x", carried), "err", err)
			continue
		}
		ability, err := readActivateEffect(raw)
		if err != nil {
			slog.WarnContext(ctx, "equipment activate: abilities layout", "family", family, "eqip", fmt.Sprintf("%08x", carried), "err", err)
			continue
		}
		id := ability.effect
		if id == 0 {
			continue
		}
		key := fmt.Sprintf("%08x", id)
		drawn, err := r.drawnEffect(ctx, id, out.Effects)
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			slog.InfoContext(ctx, "equipment activate effect unreadable", "family", family, "effe", key, "err", err)
			continue
		}
		if !drawn || len(out.Effects[key].Systems) == 0 {
			slog.InfoContext(ctx, "equipment activate effect has no particle system", "family", family, "effe", key)
			continue
		}
		if out.EquipmentActivate == nil {
			out.EquipmentActivate = map[string]*ShieldBodyEffect{}
		}
		// `replace` plays at fx_root, as the shield's body effects and the translocator's owner
		// effects (INFERRED for this field: the activate effects read so far name their markers).
		body := &ShieldBodyEffect{Effect: key, Locations: bodyLocations(out.Effects[key], spartanBodyMarkers["fx_root"]),
			LivesAfterDeactivation: ability.lives}
		if ability.duration > 0 {
			body.AbilitySeconds = ability.duration
		}
		// The effect's lights play at their own locations (the camo's hand light d9bec0d8 at
		// 837cc441): map each one the systems do not already name.
		for _, l := range out.Effects[key].Lights {
			if _, named := body.Locations[l.Location]; named || l.LocationID == 0 {
				continue
			}
			loc := l.LocationID
			if loc == locationReplace {
				loc = spartanBodyMarkers["fx_root"]
			}
			body.Locations[l.Location] = bodyMarkerKey(loc)
		}
		// Its lens flares play at their own locations too (the camo's 9e681ef4), mapped the same way.
		body.Flares = r.activateFlares(ctx, id)
		body.CamoParts = r.activateCamoParts(ctx, id)
		for _, f := range body.Flares {
			v, err := strconv.ParseUint(f.Location, 16, 32)
			if _, named := body.Locations[f.Location]; named || err != nil || v == 0 {
				continue
			}
			loc := uint32(v)
			if loc == locationReplace {
				loc = spartanBodyMarkers["fx_root"]
			}
			body.Locations[f.Location] = bodyMarkerKey(loc)
		}
		r.activateGadgetMarkers(ctx, e.Sofa, out.Effects[key], body)
		r.activateArmsMarkers(ctx, body)
		out.EquipmentActivate[family] = body
		slog.InfoContext(ctx, "equipment activate effect read", "family", family, "effe", key, "systems", len(out.Effects[key].Systems), "gadget_markers", len(body.GadgetMarkers))
		if family == familyRepulsor && out.KnockbackBiped == nil {
			r.knockbackBiped(ctx, raw, out)
		}
	}
	return nil
}

// activateFlares reads activate effect `id`'s lens flare parts as the view draws them (padFlare: the
// lens tag's reflections, radii, intensities, fades and occlusion box), each with its part's
// location, camera mode and duration, and its event's start (eventStarts, as readShotLights times
// the effect's cheap lights). Nil without the Library's readers or when the effect has none.
func (r shotReader) activateFlares(ctx context.Context, id uint32) []IdleFlare {
	if r.gm == nil {
		return nil
	}
	pe, err := r.gm.ParticleEffect(id)
	if pe == nil || (err != nil && !errors.Is(err, library.ErrNoParticles)) {
		return nil
	}
	starts := eventStarts(pe)
	var out []IdleFlare
	for _, p := range pe.Parts {
		if p.Group != "lens" {
			continue
		}
		f, ok := padFlare(ctx, r.w.a, r.w, himap.EffectPart{Type: p.ID, Radius: p.RadiusModifier})
		if !ok || len(f.Reflections) == 0 {
			continue
		}
		start := max(0, p.Delay[0])
		if s, ok := starts[p.Event]; ok {
			start = s
		}
		loc := ""
		if p.Location != 0 {
			loc = fmt.Sprintf("%08x", p.Location)
		}
		out = append(out, IdleFlare{Location: loc, CameraMode: p.CameraMode,
			ShotFlare: ShotFlare{Start: start, Duration: p.Duration[0], PadFlare: f}})
	}
	return out
}

// CamoPart is one camo effect (`cmoe`) part of an activate effect, as the engine plays it (third_party
// library color_modulation.go; infinite-library 1f78f4cf, `libtool cmoe`): while it plays, Amount
// (min + (max - min) x f of its Input, quantized round(255 x v)) is ADDED to the wearer's own camo
// amount, the sum saturating at 1 before the glgo look curves (exe 0x140527dec); a tick whose
// Amount and Gate are both 0 writes nothing. Start and Duration are its event's, seconds from the
// activation. Input c14aac55 is INFERRED to be the event's age / duration.
type CamoPart struct {
	Cmoe       string                   `json:"cmoe"`
	Start      float32                  `json:"start"`
	Duration   float32                  `json:"duration"`
	Input      string                   `json:"input"`
	RangeInput string                   `json:"rangeInput,omitempty"`
	Children   bool                     `json:"children,omitempty"`
	Amount     himap.FonctionParticule  `json:"amount"`
	Gate       *himap.FonctionParticule `json:"gate,omitempty"`
}

// activateCamoParts reads activate effect `id`'s `cmoe` parts, each with its event's start (as
// activateFlares times them) and duration. Nil without the Library's readers or when it has none.
func (r shotReader) activateCamoParts(ctx context.Context, id uint32) []CamoPart {
	if r.gm == nil {
		return nil
	}
	pe, err := r.gm.ParticleEffect(id)
	if pe == nil || (err != nil && !errors.Is(err, library.ErrNoParticles)) {
		return nil
	}
	starts := eventStarts(pe)
	var out []CamoPart
	for _, p := range pe.Parts {
		if p.Group != "cmoe" {
			continue
		}
		raw, err := r.ix.Extract(p.ID)
		if err != nil {
			slog.InfoContext(ctx, "equipment activate: cmoe unreadable", "effe", fmt.Sprintf("%08x", id), "cmoe", fmt.Sprintf("%08x", p.ID), "err", err)
			continue
		}
		cm, err := library.ReadColorModulation(p.ID, raw)
		if err != nil || len(cm.Functions) == 0 {
			slog.InfoContext(ctx, "equipment activate: cmoe layout", "cmoe", fmt.Sprintf("%08x", p.ID), "err", err)
			continue
		}
		out = append(out, camoPartOf(cm, p, starts))
	}
	return out
}

// camoPartOf is cmoe cm played as part p of an effect whose event starts are `starts` (eventStarts;
// an event without a system starts at its own delay).
func camoPartOf(cm *library.ColorModulation, p library.EffectPart, starts map[int]float32) CamoPart {
	start := max(0, p.Delay[0])
	if s, ok := starts[p.Event]; ok {
		start = s
	}
	f0 := cm.Functions[0]
	part := CamoPart{Cmoe: fmt.Sprintf("%08x", cm.ID), Start: start, Duration: p.Duration[0],
		Input: fmt.Sprintf("%08x", f0.Input), Children: cm.Flags&library.CmoeFlagChildren != 0,
		Amount: particleFunctions(map[string]library.MappingFunction{"a": f0.Function})["a"]}
	if f0.RangeInput != 0 {
		part.RangeInput = fmt.Sprintf("%08x", f0.RangeInput)
	}
	if len(cm.Functions) > 1 {
		g := particleFunctions(map[string]library.MappingFunction{"g": cm.Functions[1].Function})["g"]
		part.Gate = &g
	}
	return part
}

// familyRepulsor is the Repulsor's equipment family.
const familyRepulsor = "repulsor"

// familyThruster is the Thruster's equipment family.
const familyThruster = "thruster"

// thrusterEvade reads what the Thruster plays at each push (out.ThrusterEvade): the effect its
// pickup's `sofa` grants through its `saev` (sofa +0x90 implementation; the saev's dependency table
// names the effect: sofa 97621f35 -> saev 5d78e0ac -> effe 244caacd, its contrail generator efge
// 9841a91c, Library sofa_attachments.go ResolveEquipmentDeploy). Locations come from its systems and
// its generators. The lowest pickup id of the family wins (430dda48, the multiplayer Thruster;
// eef5d48d is the campaign-upgraded one, effe 1bc14271). Nothing (logged) when the chain does not read.
func (r shotReader) thrusterEvade(ctx context.Context, out *ShotTable) error {
	pickups := pickupsOf(refdata.Labels().EquipmentFamilies, familyThruster)
	sort.Slice(pickups, func(i, j int) bool { return pickups[i] < pickups[j] })
	for _, pickup := range pickups {
		id := r.dependencyOfGroup(pickup, "sofa")
		if id != 0 {
			id = r.dependencyOfGroup(id, "saev")
		}
		if id != 0 {
			id = r.dependencyOfGroup(id, groupEffect)
		}
		if id == 0 {
			continue
		}
		key := fmt.Sprintf("%08x", id)
		drawn, err := r.drawnEffect(ctx, id, out.Effects)
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			slog.InfoContext(ctx, "thruster evade effect unreadable", "effe", key, "err", err)
			continue
		}
		fx := out.Effects[key]
		if !drawn || (len(fx.Systems) == 0 && len(fx.Generators) == 0) {
			slog.InfoContext(ctx, "thruster evade effect has nothing drawn", "effe", key)
			continue
		}
		body := &ShieldBodyEffect{Effect: key, Locations: bodyLocations(fx, spartanBodyMarkers["fx_root"])}
		for _, g := range fx.Generators {
			if v, err := strconv.ParseUint(g.Location, 16, 32); err == nil && v != 0 {
				loc := uint32(v)
				if loc == locationReplace {
					loc = spartanBodyMarkers["fx_root"]
				}
				body.Locations[g.Location] = bodyMarkerKey(loc)
			}
		}
		out.ThrusterEvade = body
		slog.InfoContext(ctx, "thruster evade effect read", "pickup", fmt.Sprintf("%08x", pickup), "effe", key, "systems", len(fx.Systems), "generators", len(fx.Generators))
		return nil
	}
	slog.WarnContext(ctx, "thruster evade effect: no pickup chain read")
	return nil
}

// dependencyOfGroup is the single dependency of group `group` in tag id's dependency table; 0 when
// it does not read or names none or several.
func (r shotReader) dependencyOfGroup(id uint32, group string) uint32 {
	raw, err := r.ix.Extract(id)
	if err != nil {
		return 0
	}
	deps, err := library.TagDependencies(raw)
	if err != nil {
		return 0
	}
	var out uint32
	for _, d := range deps {
		if d.Group != group {
			continue
		}
		if out != 0 && out != d.ID {
			return 0
		}
		out = d.ID
	}
	return out
}

// activateGadgetMarkers reads, on the render model of `sofa`'s gadget object (the model the view
// draws in the holder's hand), the markers effect fx's systems name, into body. Nothing (logged)
// when the gadget or its model does not read.
func (r shotReader) activateGadgetMarkers(ctx context.Context, sofa string, fx ShotEffect, body *ShieldBodyEffect) {
	id, ok := hexID(sofa)
	if !ok || r.gm == nil {
		return
	}
	raw, err := r.ix.Extract(id)
	if err != nil {
		return
	}
	deps, err := library.TagDependencies(raw)
	if err != nil {
		return
	}
	gadget, group, err := singleGadgetDependency(deps)
	if err != nil {
		return
	}
	chain, err := r.gm.ObjectChain(gadget, group)
	if err != nil || chain.RenderModel == 0 {
		return
	}
	var ids []uint32
	for _, s := range fx.Systems {
		if v, err := strconv.ParseUint(s.Location, 16, 32); err == nil && uint32(v) != locationReplace {
			ids = append(ids, uint32(v))
		}
	}
	pos, rot, err := r.w.modelMarkers(chain.RenderModel, &himap.EffetParticules{}, ids...)
	if err != nil {
		slog.InfoContext(ctx, "equipment activate: gadget markers unreadable", "sofa", sofa, "mode", fmt.Sprintf("%08x", chain.RenderModel), "err", err)
		return
	}
	for _, loc := range ids {
		k := fmt.Sprintf("%08x", loc)
		if len(pos[k]) == 0 {
			continue
		}
		if body.GadgetMarkers == nil {
			body.GadgetMarkers = map[string][][3]float64{}
			body.GadgetMarkerRotations = map[string][][4]float64{}
		}
		body.GadgetMarkers[k] = pos[k]
		body.GadgetMarkerRotations[k] = rot[k]
	}
}

// activateArmsMarkers reads, on the first-person arms' model (mode 00003a73), every marker body's
// locations name, into body.ArmsMarkers: the hands model is the first model the exe's first-person
// marker search tries (0x1407f3870; infinite-library equipment-activate-effects.md s8). Nothing
// (logged) when the arms' model does not read.
func (r shotReader) activateArmsMarkers(ctx context.Context, body *ShieldBodyEffect) {
	wanted := map[string]uint32{}
	for _, k := range body.Locations {
		if id, ok := spartanBodyMarkers[k]; ok {
			wanted[k] = id
		} else if v, err := strconv.ParseUint(k, 16, 32); err == nil && v != 0 {
			wanted[k] = uint32(v)
		}
	}
	if len(wanted) == 0 || r.ix == nil {
		return
	}
	got := map[string][]BodyMarker{}
	if err := readArmsMarkers(r.ix, wanted, got); err != nil {
		slog.InfoContext(ctx, "equipment activate: first-person arms markers unreadable", "effe", body.Effect, "err", err)
		return
	}
	if len(got) > 0 {
		body.ArmsMarkers = got
	}
}

// The knockback ability block (Z-15 eqip.xml "abilities[]/knockback", the block before "active camo"
// and "translocator", 0x14 bytes a block field: INFERRED from translocator +0x2a4) and its biped
// effect (+0x110, libtool `tag 1e79ebda`: effe 3c38cb9c).
const (
	abilityOffKnockback        = 0x27c
	knockbackStride            = 0x164
	knockbackOffBipedEffect    = 0x110
	knockbackBipedMarkerFxRoot = "fx_root"
)

// knockbackBiped reads the repulsor's carried eqip raw's knockback biped effect (what a pushed player
// shows; the film's own push message carries the same id, EquipmentObjectKnockedBack's word
// 3c38cb9c) into out.KnockbackBiped. Nothing (logged) when the block does not read.
func (r shotReader) knockbackBiped(ctx context.Context, raw []byte, out *ShotTable) {
	root, err := rootOfSize(raw, eqipRootSize)
	if err != nil {
		return
	}
	abilities, err := root.Block(eqipOffAbilities, abilityStride)
	if err != nil || abilities.Len() != 1 {
		return
	}
	kb, err := abilities.At(0).Block(abilityOffKnockback, knockbackStride)
	if err != nil || kb.Len() != 1 {
		slog.WarnContext(ctx, "knockback block unreadable", "err", err)
		return
	}
	id, err := refOf(kb.At(0), knockbackOffBipedEffect, groupEffect)
	if err != nil || id == 0 {
		slog.WarnContext(ctx, "knockback biped effect unreadable", "err", err)
		return
	}
	ok, err := r.drawnEffect(ctx, id, out.Effects)
	key := fmt.Sprintf("%08x", id)
	if err != nil || !ok || len(out.Effects[key].Systems) == 0 {
		slog.InfoContext(ctx, "knockback biped effect has no particle system", "effe", key, "err", err)
		return
	}
	out.KnockbackBiped = &ShieldBodyEffect{Effect: key, Locations: bodyLocations(out.Effects[key], spartanBodyMarkers[knockbackBipedMarkerFxRoot])}
}
