// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sort"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

type ShotLightFunction struct {
	Input         int                     `json:"input"`
	RangeVariable uint32                  `json:"rangeVariable,omitempty"`
	Modifier      int                     `json:"modifier,omitempty"`
	ModifierInput uint32                  `json:"modifierInput,omitempty"`
	Function      himap.FonctionParticule `json:"function"`
	Colors        [][3]float32            `json:"colors,omitempty"`
}

type ShotLight struct {
	Light          string            `json:"light"`
	Event          int               `json:"event"`
	Delay          [2]float32        `json:"delay"`
	Duration       [2]float32        `json:"duration"`
	Start          float32           `json:"start"`
	Location       string            `json:"location,omitempty"`
	LocationID     uint32            `json:"-"`
	Camera         int               `json:"camera"`
	Offset         [3]float32        `json:"offset"`
	PartFlags      int               `json:"partFlags,omitempty"`
	RadiusModifier [2]float32        `json:"radiusModifier"`
	ScalesA        uint32            `json:"scalesA,omitempty"`
	ScalesB        uint32            `json:"scalesB,omitempty"`
	Flags          int               `json:"flags"`
	Override       int               `json:"override"`
	Color          ShotLightFunction `json:"color"`
	Intensity      ShotLightFunction `json:"intensity"`
	Radius         ShotLightFunction `json:"radius"`
}

// eventStarts is when each event of effect `pe` starts, seconds after the effect: its delay's
// minimum, after the earlier events' delays and durations unless the level of detail runs its events
// in parallel (LodEventsParallel). The effect's cheap lights and particle systems both start at their
// event's start (readShotLights, withEventStarts).
func eventStarts(pe *library.ParticleEffect) map[int]float32 {
	// INFERRED: sequential events run in tag order, as in the Library viewer.
	events := map[int]library.ParticleSystem{}
	for _, s := range pe.Systems {
		if _, ok := events[s.Event]; !ok {
			events[s.Event] = s
		}
	}
	keys := make([]int, 0, len(events))
	for k := range events {
		keys = append(keys, k)
	}
	sort.Ints(keys)
	starts := map[int]float32{}
	var at float32
	for _, k := range keys {
		s := events[k]
		delay := max(0, s.EventDelay[0])
		duration := s.EventDuration[0]
		if duration == 0 {
			duration = 1
		}
		duration = max(0.001, duration)
		starts[k] = delay
		if pe.LodFlags&library.LodEventsParallel == 0 {
			starts[k] += at
		}
		at += delay + duration
	}
	return starts
}

// withEventStarts sets each system's EventStart from its event's start in `pe` (eventStarts); a
// system whose event `pe` has no system for keeps 0.
func withEventStarts(systems []IdleSystem, pe *library.ParticleEffect) {
	if pe == nil {
		return
	}
	starts := eventStarts(pe)
	for i := range systems {
		systems[i].EventStart = starts[systems[i].Event]
	}
}

// shotLightOf is cheap light `l` (GlobalID id) as a ShotLight with no effect part: its flags, color
// override and three functions; the part's fields (event, timing, place, camera) left zero.
func shotLightOf(id uint32, l *library.CheapLight) ShotLight {
	convert := func(f library.LightFunction) ShotLightFunction {
		return ShotLightFunction{Input: f.Input, RangeVariable: f.RangeVariable, Modifier: f.Modifier, ModifierInput: f.ModifierInput, Function: particleFunctions(map[string]library.MappingFunction{"f": f.Function})["f"], Colors: f.Colors}
	}
	return ShotLight{Light: fmt.Sprintf("%08x", id), Flags: l.Flags, Override: l.Override, Color: convert(l.Color), Intensity: convert(l.Intensity), Radius: convert(l.Radius)}
}

func readShotLights(ctx context.Context, pe *library.ParticleEffect, read func(uint32) (*library.CheapLight, error)) []ShotLight {
	var out []ShotLight
	starts := eventStarts(pe)
	for _, p := range pe.Parts {
		if p.Group != library.GroupCheapLight {
			continue
		}
		l, err := read(p.ID)
		if err != nil {
			slog.WarnContext(ctx, "effect light unreadable", "light", fmt.Sprintf("%08x", p.ID), "err", err)
			continue
		}
		entry := shotLightOf(p.ID, l)
		entry.Event, entry.Delay, entry.Duration, entry.LocationID, entry.Camera, entry.Offset = p.Event, p.Delay, p.Duration, p.Location, p.CameraMode, p.Offset
		entry.PartFlags, entry.RadiusModifier, entry.ScalesA, entry.ScalesB = p.Flags, p.RadiusModifier, p.ScalesA, p.ScalesB
		entry.Start = max(0, p.Delay[0])
		if start, ok := starts[p.Event]; ok {
			entry.Start = start
		}
		if p.Location != 0 {
			entry.Location = fmt.Sprintf("%08x", p.Location)
		}
		out = append(out, entry)
	}
	return out
}

func (r shotReader) lights(ctx context.Context, id uint32) []ShotLight {
	if r.gm == nil {
		return nil
	}
	pe, err := r.gm.ParticleEffect(id)
	if pe == nil || (err != nil && !errors.Is(err, library.ErrNoParticles)) {
		return nil
	}
	return readShotLights(ctx, pe, r.gm.CheapLight)
}
