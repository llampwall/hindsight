// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// equipment_clip_effects.go: the effects an equipment device's own activation clips fire as they
// run (its animation graph's effect events, himap GrapheAnimation.EffectEvents). The device is the
// object the worn `sofa` attaches (the translocator's scen 6ca1d4c1); its graph (hlmt 01bd22eb ->
// jmad 2ec1ad99, inheriting ce807f2d) plays its activation clips, action `#5eb2a3de`, when the
// holder plays the use clip (infinite-library equipment-activate-effects.md 7.1, 7.3):
//
//	any/rifle/any/any  188 frames, 60 Hz: frame 10 effe fbe195c5 at 1a50b03a, frame 99 effe 22e2ca4b at b3f6c033
//	any/any/any/any    160 frames, 60 Hz: the same, the burst at frame 96
//
// The other activation clips (pistol, sword, hammer, missile, ball and others) fire nothing. Each
// effect resolves its locations on the device's own model (mode 7a8925a1): location `replace` is the
// event's marker, the others (fx_root) the device's markers of that name. A location the device
// does not carry is left out: no anchor, nothing drawn there.
package weapons

import (
	"context"
	"fmt"
	"log/slog"
	"sort"
	"strconv"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"

	"github.com/llampwall/infinite-theater-3d/internal/refdata"
)

// deviceActivationAction is the device graph's activation clips' action label (`#5eb2a3de`, no
// name in the dictionary; Library equipment-activate-effects.md 7.3).
const deviceActivationAction = 0x5eb2a3de

// modeLevelClass is the weapon class level of a mode tree path (mode, class, type, set, action).
const modeLevelClass = 1

// DeviceClipEffects is one activation clip of an equipment device (Events empty when it fires none): the weapon
// class its mode path names ("rifle", "any": the holder's held weapon picks the clip, "any" when no
// clip names its class), its length, and its effect events.
type DeviceClipEffects struct {
	Class  string            `json:"class"`
	Frames int               `json:"frames"`
	FPS    int               `json:"fps"`
	Events []DeviceClipEvent `json:"events"`
}

// DeviceClipEvent is one effect event: the clip frame it fires on, that frame in seconds from the
// clip's start, and the effect with its locations on the device's model (GadgetMarkers).
type DeviceClipEvent struct {
	Frame   int               `json:"frame"`
	Seconds float64           `json:"seconds"`
	Body    *ShieldBodyEffect `json:"body"`
}

// equipmentClipEffects reads, per equipment family, the effect events of its worn device's
// activation clips into out.EquipmentClipEffects. A family whose device has no graph, or whose
// clips fire nothing drawn, is left out (logged). First carried object per family wins.
func (r shotReader) equipmentClipEffects(ctx context.Context, out *ShotTable) error {
	if r.gm == nil || r.w.a == nil {
		return nil
	}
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
		if _, done := out.EquipmentClipEffects[family]; done {
			continue
		}
		clips, err := r.deviceClipEffects(ctx, e.Sofa, out)
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			slog.InfoContext(ctx, "equipment clip effects unreadable", "family", family, "sofa", e.Sofa, "err", err)
			continue
		}
		if len(clips) == 0 {
			continue
		}
		if out.EquipmentClipEffects == nil {
			out.EquipmentClipEffects = map[string][]DeviceClipEffects{}
		}
		out.EquipmentClipEffects[family] = clips
		slog.InfoContext(ctx, "equipment clip effects read", "family", family, "clips", len(clips))
	}
	return nil
}

// deviceClipEffects reads every activation clip of `sofa`'s device, sorted by class, those that fire
// nothing included (a pistol holder's clip fires nothing, not the "any" clip's effects); none when
// no clip fires a drawn effect.
func (r shotReader) deviceClipEffects(ctx context.Context, sofa string, out *ShotTable) ([]DeviceClipEffects, error) {
	id, ok := hexID(sofa)
	if !ok {
		return nil, nil
	}
	raw, err := r.ix.Extract(id)
	if err != nil {
		return nil, err
	}
	deps, err := library.TagDependencies(raw)
	if err != nil {
		return nil, err
	}
	gadget, group, err := singleGadgetDependency(deps)
	if err != nil {
		return nil, nil //nolint:nilerr // no single device: nothing to play
	}
	chain, err := r.gm.ObjectChain(gadget, group)
	if err != nil || chain.Model == 0 || chain.RenderModel == 0 {
		return nil, nil //nolint:nilerr // a device without a model plays no clip
	}
	gs, err := r.w.a.GraphesDuModele(ctx, chain.Model)
	if err != nil {
		return nil, nil //nolint:nilerr // most devices have no graph of their own
	}
	byClass := map[string]DeviceClipEffects{}
	fires := false
	for _, from := range gs.Tous() {
		for _, entry := range from.Entrees {
			if entry.Etiquettes[himap.NiveauxModes-1] != deviceActivationAction {
				continue
			}
			g, rank, err := gs.Resout(from, entry)
			if err != nil {
				continue
			}
			class := himap.NomEtiquette(entry.Etiquettes[modeLevelClass])
			if _, done := byClass[class]; done {
				continue
			}
			clip, err := r.deviceClip(ctx, g, rank, chain.RenderModel, out)
			if err != nil {
				return nil, err
			}
			clip.Class = class
			byClass[class] = clip
			fires = fires || len(clip.Events) > 0
		}
	}
	if !fires {
		return nil, nil
	}
	clips := make([]DeviceClipEffects, 0, len(byClass))
	for _, c := range byClass {
		clips = append(clips, c)
	}
	sort.Slice(clips, func(i, j int) bool { return clips[i].Class < clips[j].Class })
	return clips, nil
}

// deviceClip reads animation `rank` of graph g's effect events whose effect draws, each with its
// locations on the device's render model `mode`.
func (r shotReader) deviceClip(ctx context.Context, g *himap.GrapheAnimation, rank int, mode uint32, out *ShotTable) (DeviceClipEffects, error) {
	a := g.Animations[rank]
	fps := 30
	if a.CreeeA60Hz() {
		fps = 60
	}
	clip := DeviceClipEffects{Frames: a.Images, FPS: fps, Events: []DeviceClipEvent{}}
	for _, ev := range g.EffectEvents(rank) {
		drawn, err := r.drawnEffect(ctx, ev.Effect, out.Effects)
		if err != nil {
			if ctx.Err() != nil {
				return clip, ctx.Err()
			}
			slog.InfoContext(ctx, "device clip effect unreadable", "effe", fmt.Sprintf("%08x", ev.Effect), "err", err)
			continue
		}
		key := fmt.Sprintf("%08x", ev.Effect)
		fx := out.Effects[key]
		if !drawn || (len(fx.Systems) == 0 && len(fx.Lights) == 0) {
			continue
		}
		body, err := r.deviceBody(key, fx, ev.Marker, mode)
		if err != nil {
			slog.InfoContext(ctx, "device clip effect markers unreadable", "effe", key, "mode", fmt.Sprintf("%08x", mode), "err", err)
			continue
		}
		if len(body.GadgetMarkers) == 0 {
			continue
		}
		clip.Events = append(clip.Events, DeviceClipEvent{Frame: ev.Frame, Seconds: float64(ev.Frame) / float64(fps), Body: body})
	}
	return clip, nil
}

// deviceBody maps each location of effect fx (its systems' and its lights') to the device model's
// marker: `replace` to the event's marker, any other to the marker of that StringID; each with every
// instance's rest frame in model space (GadgetMarkers, GLB axes). A location the model lacks is left out.
func (r shotReader) deviceBody(key string, fx ShotEffect, marker, mode uint32) (*ShieldBodyEffect, error) {
	want := map[string]uint32{}
	add := func(loc string) {
		v, err := strconv.ParseUint(loc, 16, 32)
		if err != nil {
			return
		}
		id := uint32(v)
		if id == locationReplace {
			id = marker
		}
		if id != 0 {
			want[loc] = id
		}
	}
	for _, s := range fx.Systems {
		add(s.Location)
	}
	for _, l := range fx.Lights {
		add(l.Location)
	}
	ids := make([]uint32, 0, len(want))
	for _, id := range want {
		ids = append(ids, id)
	}
	pos, rot, err := r.w.modelMarkers(mode, &himap.EffetParticules{}, ids...)
	if err != nil {
		return nil, err
	}
	body := &ShieldBodyEffect{Effect: key, Locations: map[string]string{}}
	for loc, id := range want {
		k := fmt.Sprintf("%08x", id)
		if len(pos[k]) == 0 {
			continue
		}
		if body.GadgetMarkers == nil {
			body.GadgetMarkers = map[string][][3]float64{}
			body.GadgetMarkerRotations = map[string][][4]float64{}
		}
		body.Locations[loc] = k
		body.GadgetMarkers[loc] = pos[k]
		body.GadgetMarkerRotations[loc] = rot[k]
	}
	return body, nil
}
