// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package footstepsounds

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"sort"

	"github.com/JGtm/halo-infinite-map-images/himap"

	"github.com/llampwall/infinite-theater-3d/internal/announcer"
	"github.com/llampwall/infinite-theater-3d/internal/soundtags"
	"github.com/llampwall/infinite-theater-3d/internal/wwise"
	"github.com/llampwall/infinite-theater-3d/internal/wwvorbis"
)

// Reasons a table entry gets no takes, counted in Result.Silent.
const (
	SilentNoEvent     = "no_event"            // the sound tag has no third-person event
	SkippedNotRandom  = "event_not_container" // the event targets no media container
	SkippedNotVorbis  = "media_not_vorbis"    // a media is not Wwise Vorbis
	SkippedTagMissing = "tag_missing"         // the tag is not in the module index
	// SkippedMediaMissing: a fire loop's or a first-person event's media in no bank and no
	// package of this install.
	SkippedMediaMissing = "media_missing"
)

// mediaContainers are the HIRC target types that carry takes: a sound, a random sequence, and
// the layer and switch containers the landing sounds are built from (a landing is a single blip,
// so any of the container's media is a fine take for the replay).
var mediaContainers = map[byte]bool{
	wwise.HircSound:     true,
	wwise.HircRandomSeq: true,
	wwise.HircLayer:     true,
	wwise.HircSwitch:    true,
}

// Options says where the game is and where the takes go.
type Options struct {
	// GameRoot is the deploy root; Module a map module whose index covers the game's globals
	// (firstperson.ResolveModule).
	GameRoot, Module string
	OutDir           string
}

// Result summarizes a build.
type Result struct {
	Manifest *Manifest
	Files    int
	Bytes    int64
	Removed  int
	// Silent lists, by reason, the table names (8 hex digits for a missing tag id, the table
	// name otherwise) left without takes.
	Silent map[string][]string
}

// builder holds what one build reads: the tag index, the media and what it wrote.
type builder struct {
	tags   soundtags.TagSource
	media  *soundtags.Media
	out    string
	parsed map[uint32]*announcer.Tag
	takes  map[uint32]Footstep // by sound tag id
	// firstPerson holds the first-person events read, by sound tag id.
	firstPerson map[uint32]Footstep
	written     map[uint32]Take // by media id: a media two sounds share is written once
	res         *Result
	// loops marks the looping sound tags (`lsnd`) read as shots: their events are the loop's
	// play events (soundtags.LoopEvent), not a sound tag's.
	loops map[uint32]bool
	// worldCurves is set while the foot and movement sounds are read: their third-person layers
	// carry their RTPC curves too (version 27), the gates that pick which world layers sound.
	worldCurves bool
	// filtered, when set (while a projectile's flight loops are read, projloops.go), also receives
	// each take's falloff WITH its high-pass and low-pass curves (soundtags.FalloffWithFiltersOf),
	// keyed like Take.Falloff; Manifest.Falloffs keeps its volume-only entries.
	filtered map[string]soundtags.Falloff
	// loopFalloffs keeps each flight loop's filtered falloffs by lsnd id, for a second projectile
	// that attaches a loop already read (its takes come from the cache).
	loopFalloffs map[uint32]map[string]soundtags.Falloff
	// grenadeProjs reads each grenade type's projectile by rank (himap.GrenadeProjectiles).
	grenadeProjs func() ([]uint32, error)
}

// events returns the reader of a tag's third-person or first-person event: a looping sound's
// play events for the tags in b.loops, a sound tag's otherwise.
func (b *builder) events(id uint32, firstPerson bool) func(*announcer.Tag) (uint32, uint32, bool) {
	switch {
	case b.loops[id] && firstPerson:
		return soundtags.LoopFirstPersonEvent
	case b.loops[id]:
		return soundtags.LoopEvent
	case firstPerson:
		return soundtags.FirstPersonEvent
	default:
		return soundtags.Event
	}
}

// Build extracts every foot and movement sound in tags.go into opts.OutDir and writes the
// manifest there, then removes the take files of an earlier build the manifest does not list.
func Build(ctx context.Context, opts Options) (*Result, error) {
	if err := os.MkdirAll(opts.OutDir, 0o755); err != nil {
		return nil, err
	}
	paths, err := himap.GeometrySearchPathMonde(opts.GameRoot, opts.Module)
	if err != nil {
		return nil, fmt.Errorf("footstepsounds: %w", err)
	}
	ix, err := himap.NewModuleIndex(paths...)
	if err != nil {
		return nil, fmt.Errorf("footstepsounds: %w", err)
	}
	defer closeLogged(ctx, "module index", ix.Close)
	res := &Result{Manifest: &Manifest{Version: ManifestVersion, Feet: map[string]map[string]Footstep{}, Movement: map[string]Footstep{}}, Silent: map[string][]string{}}
	b := &builder{tags: ix, media: soundtags.NewMedia(ix, opts.GameRoot), out: opts.OutDir,
		parsed: map[uint32]*announcer.Tag{}, takes: map[uint32]Footstep{}, firstPerson: map[uint32]Footstep{}, written: map[uint32]Take{}, res: res,
		loops: map[uint32]bool{}, grenadeProjs: func() ([]uint32, error) { return himap.GrenadeProjectiles(ix) }}
	surfaces := make([]string, 0, len(feetIDs))
	for surface := range feetIDs {
		surfaces = append(surfaces, surface)
	}
	sort.Strings(surfaces)
	b.worldCurves = true
	for _, surface := range surfaces {
		actions := feetIDs[surface]
		for _, action := range sortedActions(actions) {
			f, err := b.soundTakes(tagID(feetIDs[surface][action]))
			if err != nil {
				return nil, err
			}
			if res.Manifest.Feet[surface] == nil {
				res.Manifest.Feet[surface] = map[string]Footstep{}
			}
			res.Manifest.Feet[surface][action] = f
		}
	}
	for _, action := range sortedMovement() {
		f, err := b.soundTakes(tagID(movementIDs[action]))
		if err != nil {
			return nil, err
		}
		res.Manifest.Movement[action] = f
	}
	b.worldCurves = false
	if err := b.firstPersonMovement(); err != nil {
		return nil, err
	}
	if err := b.shots(); err != nil {
		return nil, err
	}
	if err := b.charges(); err != nil {
		return nil, err
	}
	if err := b.flybys(); err != nil {
		return nil, err
	}
	if err := b.projectileLoops(); err != nil {
		return nil, err
	}
	if err := b.intro(); err != nil {
		return nil, err
	}
	if err := writeManifest(opts.OutDir, res.Manifest); err != nil {
		return nil, err
	}
	if res.Removed, err = removeStaleTakes(opts.OutDir, res.Manifest); err != nil {
		return nil, err
	}
	slog.InfoContext(ctx, "foot step sounds extracted", "surfaces", len(res.Manifest.Feet), "movement", len(res.Manifest.Movement), "files", res.Files, "removed", res.Removed)
	return res, nil
}

// firstPersonActions are the foot and movement actions whose first-person event is extracted for
// the followed player: the slide's scrape (each surface's slide tag, event "SFX Player Event Name",
// 1cbdecf2 on the default surface), its slide_into (e4d8c41c), and the grenade throw's four armor
// foley sounds (version 21: each tag's "SFX Player Event Name" is authored 8 to 24 dB under its
// world event, `libtool sound 272a6f97`: f0b +16 dB at the node against -8 dB), and (version 26)
// the steps and landings. A step tag's player event is its own sound, not a quieter copy: the
// default run `a25b3e34` has 3P event 2ae5030d (three layers, 13ffa253 10 takes chain -20 dB,
// 31f5c330 and 283ac05e 30 takes each chain -11 dB, bus -5 dB) and 1P event 57e1965e (bank
// 683589c4, ONE layer 19a28648, 11 other takes, chain -23 dB, normalized +3.9 to +10.7 dB, bus
// -5 dB; `libtool sound a25b3e34 -tree`, `sound -who-plays -props 19a28648`), so the followed
// player's run step is one take near -21 dB where the three world layers summed near -6 dB.
// Only actions whose tag has a player event get an entry; the others keep their third-person takes.
var firstPersonActions = map[string]bool{slide: true, slideInto: true,
	walk: true, run: true, sprint: true, shuffle: true, land: true, landhard: true, jumpUp: true,
	throwFoley0A: true, throwFoley0B: true, throwFoley3: true, throwFoley18: true}

// firstPersonMovement reads the first-person events of firstPersonActions into
// Manifest.FeetFirstPerson and MovementFirstPerson; a tag without one is left out.
func (b *builder) firstPersonMovement() error {
	m := b.res.Manifest
	for surface, actions := range feetIDs {
		for action, id := range actions {
			if !firstPersonActions[action] {
				continue
			}
			f, err := b.firstPersonTakes(tagID(id))
			if err != nil {
				return err
			}
			if len(f.Takes) == 0 {
				continue
			}
			if m.FeetFirstPerson == nil {
				m.FeetFirstPerson = map[string]map[string]Footstep{}
			}
			if m.FeetFirstPerson[surface] == nil {
				m.FeetFirstPerson[surface] = map[string]Footstep{}
			}
			m.FeetFirstPerson[surface][action] = f
		}
	}
	for action, id := range movementIDs {
		if !firstPersonActions[action] {
			continue
		}
		f, err := b.firstPersonTakes(tagID(id))
		if err != nil {
			return err
		}
		if len(f.Takes) == 0 {
			continue
		}
		if m.MovementFirstPerson == nil {
			m.MovementFirstPerson = map[string]Footstep{}
		}
		m.MovementFirstPerson[action] = f
	}
	return nil
}

// sortedActions lists a surface's actions in order.
func sortedActions(actions map[string]uint32) []string {
	var out []string
	for action := range actions {
		out = append(out, action)
	}
	sort.Strings(out)
	return out
}

// sortedMovement lists the movement sounds in order.
func sortedMovement() []string {
	var out []string
	for action := range movementIDs {
		out = append(out, action)
	}
	sort.Strings(out)
	return out
}

// soundTakes returns the takes of a sound tag's third-person event and their layers, extracting
// each media once.
func (b *builder) soundTakes(id uint32) (Footstep, error) {
	return b.eventTakes(id, false)
}

// firstPersonTakes is soundTakes for the tag's first-person event (what the camera's own player
// hears); empty when the tag has none.
func (b *builder) firstPersonTakes(id uint32) (Footstep, error) {
	return b.eventTakes(id, true)
}

// firstPersonEventEmpty reports whether a sound tag NAMES a first-person event ("SFX Player Event
// Name") that reaches no media at all: the game posts it for the user's own player and nothing
// plays (the BR75's tail player event e33301cc has no actions, `libtool sound -event e33301cc`).
// A tag without a player event is not empty: it has none.
func (b *builder) firstPersonEventEmpty(id uint32) (bool, error) {
	tag, err := b.tag(id)
	if err != nil {
		return false, nil //nolint:nilerr // a tag this install lacks names nothing
	}
	event, bankTag, ok := b.events(id, true)(tag)
	if !ok {
		// No bank of its own for the player event: it is defined in the tag's main bank.
		event = soundtags.FirstPersonEventID(tag)
		if _, bankTag, ok = b.events(id, false)(tag); !ok || event == 0 {
			return false, nil
		}
	}
	bk, err := b.media.Bank(bankTag)
	if err != nil {
		return false, err
	}
	return len(b.media.EventMedia(bk, event)) == 0, nil
}

// eventTakes reads one of a sound tag's two events. A missing first-person event is not
// recorded as silent: most sounds have none.
func (b *builder) eventTakes(id uint32, firstPerson bool) (Footstep, error) {
	cache := b.takes
	if firstPerson {
		cache = b.firstPerson
	}
	if f, ok := cache[id]; ok {
		return f, nil
	}
	tag, err := b.tag(id)
	if err != nil {
		b.res.Silent[SkippedTagMissing] = append(b.res.Silent[SkippedTagMissing], fmt.Sprintf("%08x", id))
		return Footstep{}, nil
	}
	cache[id] = Footstep{}
	event, bankTag, ok := b.events(id, firstPerson)(tag)
	if firstPerson && !ok {
		return Footstep{}, nil
	}
	if !ok {
		b.res.Silent[SilentNoEvent] = append(b.res.Silent[SilentNoEvent], fmt.Sprintf("%08x", id))
		return Footstep{}, nil
	}
	bk, err := b.media.Bank(bankTag)
	if err != nil {
		return Footstep{}, err
	}
	for _, typ := range b.media.EventTargetTypes(bk, event) {
		if !mediaContainers[typ] {
			b.res.Silent[SkippedNotRandom] = append(b.res.Silent[SkippedNotRandom], fmt.Sprintf("%08x", id))
			return Footstep{}, nil
		}
	}
	mix := b.media.EventMediaMix(bk, event)
	var f Footstep
	at := map[uint32]int{}
	for _, media := range b.media.EventMedia(bk, event) {
		t, ok, err := b.extract(bk, media)
		if err != nil && (b.loops[id] || firstPerson) {
			// A fire loop's grain this install lacks (the Commando's 950584736), or a first-person
			// take it lacks (a step's player event names 748462238, in no bank and no package;
			// `libtool sound -akd 2c9ca09e`: not found): the layer keeps its other takes, and an
			// entry left with none falls back to the third-person takes.
			b.res.Silent[SkippedMediaMissing] = append(b.res.Silent[SkippedMediaMissing], fmt.Sprintf("%d", media))
			continue
		}
		if err != nil {
			return Footstep{}, err
		}
		if ok {
			at[media] = len(f.Takes)
			f.Takes = append(f.Takes, b.mixed(bk, t, mix[media]))
		}
	}
	groups, delays, switches, roots := b.media.EventLayerNodes(bk, event)
	// A looping fire sound's first-person groups keep only their per-shot media (version 29,
	// shots_loop.go's loopPerShotMedia): not a step another Play action plays as its own group, and
	// not the single-play part the Stop event's break leads to.
	if firstPerson && b.loops[id] {
		groups = append([][]uint32(nil), groups...)
		switches = append([]*wwise.SpaceSwitch(nil), switches...)
		directs := map[uint32]bool{}
		for _, r := range roots {
			if r != 0 {
				directs[r] = true
			}
		}
		for g, r := range roots {
			if r == 0 {
				continue
			}
			keep := loopPerShotMedia(bk, r, directs)
			if keep == nil {
				continue
			}
			kept := groups[g][:0:0]
			for _, m := range groups[g] {
				if keep[m] {
					kept = append(kept, m)
				}
			}
			groups[g] = kept
			if sw := switches[g]; sw != nil {
				filtered := *sw
				filtered.Branches = nil
				for _, br := range sw.Branches {
					nb := br
					nb.Media = nil
					for _, m := range br.Media {
						if keep[m] {
							nb.Media = append(nb.Media, m)
						}
					}
					filtered.Branches = append(filtered.Branches, nb)
				}
				switches[g] = &filtered
			}
		}
	}
	var layerDelays []int
	var layerSpaces []*SpaceLayer
	var layerRTPCs [][]wwise.CurveRTPC
	delayed, spaced, curved := false, false, false
	for g, group := range groups {
		var layer []int
		for _, media := range group {
			if i, ok := at[media]; ok {
				layer = append(layer, i)
			}
		}
		if len(layer) > 0 {
			f.Layers = append(f.Layers, layer)
			layerDelays = append(layerDelays, delays[g])
			delayed = delayed || delays[g] != 0
			sp := spaceLayer(switches[g], at)
			layerSpaces = append(layerSpaces, sp)
			spaced = spaced || sp != nil
			// The first-person event's layer RTPCs (version 18): the Bandit's click layer
			// 10e48503 follows weapon_clipcount. The foot and movement sounds' third-person
			// layers too (version 27): team_allegiance, Occlusion and height_above_listener gate
			// them (footstepSound.ts evaluates the gates). Other third-person events are not read.
			var rs []wwise.CurveRTPC
			if (firstPerson || b.worldCurves) && roots[g] != 0 {
				if rs, err = bk.RTPCChain(roots[g], rtpcNames); err != nil {
					return Footstep{}, err
				}
			}
			layerRTPCs = append(layerRTPCs, rs)
			curved = curved || len(rs) > 0
		}
	}
	if delayed {
		f.Delays = layerDelays
	}
	if spaced {
		f.Spaces = layerSpaces
	}
	if curved {
		f.RTPCs = layerRTPCs
	}
	// The game's own maximum hearing radius: only readable on a one-shot sound tag (`snd!`), not
	// on a looping one (`lsnd`, laid out differently, flagged in b.loops).
	if !b.loops[id] {
		if mr, ok := soundtags.MaxRadius(tag); ok && mr > 0 {
			f.MaxRadius = mr
		}
	}
	cache[id] = f
	return f, nil
}

// spaceLayer is an acoustic space switch's branches as take indexes (at: media -> index into
// Takes); nil without a switch or when no branch has an extracted take.
func spaceLayer(sw *wwise.SpaceSwitch, at map[uint32]int) *SpaceLayer {
	if sw == nil {
		return nil
	}
	out := &SpaceLayer{Default: fmt.Sprintf("%08x", sw.Default)}
	for _, br := range sw.Branches {
		var takes []int
		for _, media := range br.Media {
			if i, ok := at[media]; ok {
				takes = append(takes, i)
			}
		}
		if len(takes) == 0 {
			continue
		}
		values := make([]string, len(br.Values))
		for i, v := range br.Values {
			values[i] = fmt.Sprintf("%08x", v)
		}
		out.Branches = append(out.Branches, SpaceBranch{Values: values, Takes: takes})
	}
	if len(out.Branches) == 0 {
		return nil
	}
	return out
}

// mixed sets a take's authored volume and falloff from its node chain's mix, recording the
// falloff in the manifest once.
func (b *builder) mixed(bk *wwise.Bank, t Take, m wwise.MediaMix) Take {
	t.NormalizeDB = b.media.NormalizeDB(m, t.Media)
	t.GainDB = m.LevelDB(t.NormalizeDB)
	t.ReverbDB = m.ReverbDB()
	t.DelayMs = int(math.Round(m.InitialDelaySec * 1000))
	if m.Path.Reached() {
		bus := math.Round((m.Path.TotalDB()-m.GainDB)*1e4) / 1e4
		t.BusDB = &bus
	}
	if m.Path.Bus != 0 {
		t.Bus = fmt.Sprintf("%08x", m.Path.Bus)
	}
	if p, ok := bk.PositioningOf(m.SoundNode); ok {
		t.Pos = fmt.Sprintf("%08x", p.Decider)
		if b.res.Manifest.Positionings == nil {
			b.res.Manifest.Positionings = map[string]Positioning{}
		}
		b.res.Manifest.Positionings[t.Pos] = positioningOf(p)
	}
	if m.Attenuation == 0 {
		return t
	}
	key := fmt.Sprintf("%08x", m.Attenuation)
	if b.filtered != nil {
		if _, ok := b.filtered[key]; !ok {
			if a, ok := b.media.Attenuation(bk, m.Attenuation); ok {
				if f, ok := soundtags.FalloffWithFiltersOf(a); ok {
					b.filtered[key] = f
				}
			}
		}
	}
	if _, ok := b.res.Manifest.Falloffs[key]; !ok {
		a, ok := b.media.Attenuation(bk, m.Attenuation)
		if !ok {
			return t
		}
		f, ok := soundtags.FalloffOf(a)
		if !ok {
			return t
		}
		if b.res.Manifest.Falloffs == nil {
			b.res.Manifest.Falloffs = map[string]soundtags.Falloff{}
		}
		b.res.Manifest.Falloffs[key] = f
	}
	t.Falloff = key
	return t
}

// extract writes one media as an Ogg take; false (and recorded) when it is not Wwise Vorbis.
func (b *builder) extract(bk *wwise.Bank, id uint32) (Take, bool, error) {
	if t, ok := b.written[id]; ok {
		return t, true, nil
	}
	raw, err := b.media.Bytes(bk, id)
	if err != nil {
		return Take{}, false, err
	}
	if f, err := wwise.ParseMediaFormat(raw); err != nil || f.Codec != wwise.CodecVorbis {
		b.res.Silent[SkippedNotVorbis] = append(b.res.Silent[SkippedNotVorbis], fmt.Sprintf("%d", id))
		return Take{}, false, nil
	}
	s, err := wwvorbis.Repack(raw)
	if err != nil {
		return Take{}, false, fmt.Errorf("media %d: %w", id, err)
	}
	name := takeName(id)
	if err := os.WriteFile(filepath.Join(b.out, name), s.Ogg, 0o644); err != nil {
		return Take{}, false, err
	}
	b.res.Files++
	b.res.Bytes += int64(len(s.Ogg))
	t := Take{File: name, Media: id, DurationMs: s.DurationMs()}
	b.written[id] = t
	return t, true, nil
}

// tag reads and parses a tag once.
func (b *builder) tag(id uint32) (*announcer.Tag, error) {
	if t, ok := b.parsed[id]; ok {
		return t, nil
	}
	raw, err := b.tags.Extract(id)
	if err != nil {
		return nil, fmt.Errorf("tag %08x: %w", id, err)
	}
	t, err := announcer.ParseTag(raw)
	if err != nil {
		return nil, fmt.Errorf("tag %08x: %w", id, err)
	}
	b.parsed[id] = t
	return t, nil
}

// closeLogged closes a resource at the end of a build and logs a failure.
func closeLogged(ctx context.Context, what string, closeFn func() error) {
	if err := closeFn(); err != nil {
		slog.WarnContext(ctx, "footstepsounds: closing "+what, "err", err)
	}
}

// positioningOf writes a chain's positioning for the manifest.
func positioningOf(p wwise.Positioning) Positioning {
	spatial := [...]string{"none", "position", "position_orientation", "mode_3"}[p.Spatial&3]
	panner := [...]string{"direct", "balance_fade", "steering", "panner_3"}[p.Panner&3]
	return Positioning{Spatial: spatial, Panner: panner, PanLR: p.PanLR, PanFR: p.PanFR, Blend: p.Blend}
}
