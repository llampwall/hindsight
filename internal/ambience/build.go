// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package ambience

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"sort"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"

	"github.com/llampwall/infinite-theater-3d/internal/announcer"

	"github.com/llampwall/infinite-theater-3d/internal/soundtags"
	"github.com/llampwall/infinite-theater-3d/internal/wwise"
	"github.com/llampwall/infinite-theater-3d/internal/wwvorbis"
)

// Reasons a map gets no bed, the keys of Result.Skipped.
const (
	SkippedNoLevel   = "no_level"      // neither map module holds a level tag
	SkippedNoZones   = "no_zones"      // the level's palette names no background sound
	SkippedNoEvent   = "no_event"      // the looping sound names no play event in its bank
	SkippedNoMedia   = "no_media"      // the play event reaches no Wwise Vorbis media
	SkippedReadError = "read_error"    // a tag or media could not be read (logged)
	SkippedNoModule  = "module_absent" // the map directory has no module
)

// Options says where the game is and where the takes go.
type Options struct {
	// GameRoot is the deploy root (…/Halo Infinite/deploy).
	GameRoot string
	OutDir   string
	// Maps restricts the build to these module keys; empty builds every multiplayer map.
	Maps []string
}

// Result summarizes a build.
type Result struct {
	Manifest *Manifest
	Files    int
	Bytes    int64
	Removed  int
	// Skipped lists, by reason, the map keys left without a bed.
	Skipped map[string][]string
}

// Build extracts every multiplayer map's bed into opts.OutDir and writes the manifest there,
// then removes the take files of an earlier build the manifest does not list. A map that cannot
// be read is skipped and logged, never fatal: one odd map must not cost the others their bed.
func Build(ctx context.Context, opts Options) (*Result, error) {
	if err := os.MkdirAll(opts.OutDir, 0o755); err != nil {
		return nil, err
	}
	keys := opts.Maps
	if len(keys) == 0 {
		var err error
		if keys, err = multiplayerMaps(opts.GameRoot); err != nil {
			return nil, err
		}
	}
	res := &Result{Manifest: &Manifest{Version: ManifestVersion, Maps: map[string]Bed{}}, Skipped: map[string][]string{}}
	b := &builder{root: opts.GameRoot, out: opts.OutDir, res: res,
		streams: &streams{dir: filepath.Join(announcer.SoundRoot(opts.GameRoot), "SFX")}, written: map[uint32]Take{}, reverbs: map[uint32]Reverb{}}
	// The Forge ambient catalog, which a Forge map variant's override picks from (forge.go). One
	// that cannot be read leaves every Forge map on its canvas bed, as before.
	cat, catErr := b.readForgeCatalog()
	var catWF writeFailure
	switch {
	case errors.As(catErr, &catWF):
		return nil, catWF.err
	case catErr != nil:
		slog.WarnContext(ctx, "ambience: forge ambient catalog skipped", "err", catErr)
	default:
		res.Manifest.Forge = cat
	}
	for _, key := range keys {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		bed, reason, err := b.mapBed(key)
		var wf writeFailure
		switch {
		case errors.As(err, &wf):
			return nil, wf.err
		case err != nil:
			slog.WarnContext(ctx, "ambience: map skipped", "map", key, "err", err)
			reason = SkippedReadError
		}
		if reason != "" {
			res.Skipped[reason] = append(res.Skipped[reason], key)
			continue
		}
		res.Manifest.Maps[key] = bed
	}
	if err := writeManifest(opts.OutDir, res.Manifest); err != nil {
		return nil, err
	}
	var err error
	if res.Removed, err = removeStaleTakes(opts.OutDir, res.Manifest); err != nil {
		return nil, err
	}
	slog.InfoContext(ctx, "ambience extracted", "maps", len(res.Manifest.Maps), "files", res.Files, "removed", res.Removed)
	return res, nil
}

// multiplayerMaps lists the module keys under pc/levels/multi, sorted.
func multiplayerMaps(gameRoot string) ([]string, error) {
	entries, err := os.ReadDir(filepath.Join(gameRoot, "pc", "levels", "multi"))
	if err != nil {
		return nil, fmt.Errorf("ambience: %w", err)
	}
	var keys []string
	for _, e := range entries {
		if e.IsDir() {
			keys = append(keys, e.Name())
		}
	}
	sort.Strings(keys)
	return keys, nil
}

// writeFailure is an output error: unlike a map that cannot be read, it ends the build.
type writeFailure struct{ err error }

func (w writeFailure) Error() string { return w.err.Error() }

// builder holds what a build keeps across maps: the SFX packages and the media written.
type builder struct {
	root    string
	out     string
	streams *streams
	written map[uint32]Take   // by media id
	reverbs map[uint32]Reverb // by sound environment tag id
	// akd holds each written media's `akd ` gains (wwise.AKDs.NormalizeDB folds them into the
	// take's gainDb under its chain's flag).
	akd wwise.AKDs
	// buses finds the buses of the map being read (soundtags.Media.BusObject over its module index).
	buses wwise.BusLookup
	res   *Result
}

// mapBed reads one map's bed. It returns a skip reason when the map has none, an error when a
// tag cannot be read, and a writeFailure when a take cannot be written.
func (b *builder) mapBed(key string) (Bed, string, error) {
	mod := filepath.Join(b.root, "pc", "levels", "multi", key, key+"-rtx-new.module")
	if _, err := os.Stat(mod); err != nil {
		return Bed{}, SkippedNoModule, nil
	}
	paths, err := himap.GeometrySearchPathMonde(b.root, mod)
	if err != nil {
		return Bed{}, "", err
	}
	anyMod := filepath.Join(b.root, "any", "levels", "multi", key, key+"-rtx-new.module")
	if _, err := os.Stat(anyMod); err == nil {
		paths = append(paths, anyMod)
	}
	ix, err := himap.NewModuleIndex(paths...)
	if err != nil {
		return Bed{}, "", err
	}
	defer func() {
		if err := ix.Close(); err != nil {
			slog.Warn("ambience: closing module index", "map", key, "err", err)
		}
	}()
	media := soundtags.NewMedia(ix, b.root)
	b.buses = media.BusObject
	level, ok, err := levelTag(ix, mod, anyMod)
	if err != nil || !ok {
		return Bed{}, SkippedNoLevel, err
	}
	zones, err := zoneLoops(level)
	if err != nil {
		return Bed{}, "", err
	}
	loop, distinct, ok := fallbackLoop(zones)
	if !ok {
		return Bed{}, SkippedNoZones, nil
	}
	// The fallback loop's takes are the map's bed; without them the map has none, as before.
	fallback, reason, err := b.loopTakes(ix, loop)
	if err != nil || reason != "" {
		return Bed{}, reason, err
	}
	takesOf := map[uint32][]Take{loop: fallback}
	// Every other distinct loop the zones name is extracted too, once; a loop that names no event,
	// reaches no media or cannot be read is left out of the bed (and its shapes) rather than
	// failing the map.
	tried := map[uint32]bool{loop: true}
	for _, z := range zones {
		if tried[z.Loop] {
			continue
		}
		tried[z.Loop] = true
		takes, r, err := b.loopTakes(ix, z.Loop)
		if err != nil {
			var wf writeFailure
			if errors.As(err, &wf) {
				return Bed{}, "", err
			}
			slog.Warn("ambience: zone loop skipped", "map", key, "loop", fmt.Sprintf("%08x", z.Loop), "err", err)
			continue
		}
		if r == "" {
			takesOf[z.Loop] = takes
		}
	}
	// The scenario point emitters (level.go pointEmitters): each distinct loop extracted once, like a
	// zone's, with the falloff its play event's chain names (loopFalloff, the Forge FX emitters' rule).
	// A loop that cannot be extracted drops its emitters rather than failing the map.
	points, err := pointEmitters(level)
	if err != nil {
		slog.Warn("ambience: point emitters skipped", "map", key, "err", err)
		points = nil
	}
	var emitters []Emitter
	falloffs := map[string]soundtags.Falloff{}
	pointLoopOK := map[uint32]bool{}
	for _, p := range points {
		ok, seen := pointLoopOK[p.Loop]
		if !seen {
			if _, have := takesOf[p.Loop]; have {
				ok = true
			} else if !tried[p.Loop] {
				tried[p.Loop] = true
				takes, r, err := b.loopTakes(ix, p.Loop)
				if err != nil {
					var wf writeFailure
					if errors.As(err, &wf) {
						return Bed{}, "", err
					}
					slog.Warn("ambience: point emitter loop skipped", "map", key, "loop", fmt.Sprintf("%08x", p.Loop), "err", err)
				} else if r == "" {
					takesOf[p.Loop] = takes
					ok = true
				}
			}
			if ok {
				if f, has := b.loopFalloff(media, ix, p.Loop); has {
					falloffs[fmt.Sprintf("%08x", p.Loop)] = f
				}
			}
			pointLoopOK[p.Loop] = ok
		}
		if !ok {
			continue
		}
		emitters = append(emitters, Emitter{Object: p.Row, Loop: fmt.Sprintf("%08x", p.Loop), Position: p.Position, Scenario: true})
	}
	bed := Bed{
		Loop:  fmt.Sprintf("%08x", loop),
		Zones: len(zones),
		Beds:  distinct,
		Takes: takesOf[loop],
		Loops: map[string][]Take{},
	}
	for l, takes := range takesOf {
		bed.Loops[fmt.Sprintf("%08x", l)] = takes
	}
	bed.Emitters = emitters
	if len(falloffs) > 0 {
		bed.Falloffs = falloffs
	}
	// The zones' reverbs: every distinct sound environment, once; one that cannot be read is left
	// out (its zones play dry) rather than failing the map.
	envs := zoneEnvs(level)
	reverbOf := map[int]string{}
	fallbackVol := -1.0
	for _, z := range envs {
		id := fmt.Sprintf("%08x", z.Env)
		if _, ok := bed.Reverbs[id]; !ok {
			rv, err := b.reverb(ix, z.Env)
			if err != nil {
				var wf writeFailure
				if errors.As(err, &wf) {
					return Bed{}, "", err
				}
				slog.Warn("ambience: zone reverb skipped", "map", key, "env", id, "err", err)
				continue
			}
			if bed.Reverbs == nil {
				bed.Reverbs = map[string]Reverb{}
			}
			bed.Reverbs[id] = rv
		}
		reverbOf[z.Zone] = id
		if len(z.Points) >= 3 {
			if v := polygonArea(z.Points) * z.Height; v > fallbackVol {
				fallbackVol, bed.FallbackReverb = v, id
			}
		}
	}
	shaped := map[int]bool{}
	for _, z := range zones {
		if _, ok := takesOf[z.Loop]; !ok || len(z.Points) < 3 {
			continue
		}
		shaped[z.Zone] = true
		s := Shape{
			Zone:   z.Zone,
			Loop:   fmt.Sprintf("%08x", z.Loop),
			Reverb: reverbOf[z.Zone],
			Floor:  round3(z.Floor),
			Height: round3(z.Height),
			Points: roundPoints(z.Points),
		}
		s.Priority, s.Type = rankFields(z.Priority, z.Type, z.HasRank)
		bed.Shapes = append(bed.Shapes, s)
	}
	// Zones whose loop was not extracted (or that name none) still shape their reverb.
	for _, z := range envs {
		if shaped[z.Zone] || reverbOf[z.Zone] == "" || len(z.Points) < 3 {
			continue
		}
		s := Shape{
			Zone:   z.Zone,
			Reverb: reverbOf[z.Zone],
			Floor:  round3(z.Floor),
			Height: round3(z.Height),
			Points: roundPoints(z.Points),
		}
		s.Priority, s.Type = rankFields(z.Priority, z.Type, z.HasRank)
		bed.Shapes = append(bed.Shapes, s)
	}
	sort.Slice(bed.Shapes, func(i, j int) bool { return bed.Shapes[i].Zone < bed.Shapes[j].Zone })
	return bed, "", nil
}

// reverb synthesizes and writes one sound environment's impulse response, once per build.
func (b *builder) reverb(tags tagSource, env uint32) (Reverb, error) {
	if r, ok := b.reverbs[env]; ok {
		return r, nil
	}
	er, err := readEnvReverb(tags, env, b.buses)
	if err != nil {
		return Reverb{}, err
	}
	ir := synthIR(er, uint64(env))
	name := reverbName(env)
	wav := wavFloat32(ir)
	if err := os.WriteFile(filepath.Join(b.out, name), wav, 0o644); err != nil {
		return Reverb{}, writeFailure{err}
	}
	b.res.Files++
	b.res.Bytes += int64(len(wav))
	r := Reverb{File: name, DurationMs: len(ir[0]) * 1000 / irRate, WetDB: er.WetDB, ReturnDB: er.ReturnDB}
	b.reverbs[env] = r
	return r, nil
}

// levelTag returns the parsed level tag of the map: the one the map's own modules hold.
func levelTag(ix *himap.ModuleIndex, modules ...string) (*announcer.Tag, bool, error) {
	own := map[string]bool{}
	for _, m := range modules {
		own[m] = true
	}
	for _, id := range ix.EntreesDuGroupe("levl") {
		if _, module, ok := ix.Lookup(id); !ok || !own[module] {
			continue
		}
		raw, err := ix.Extract(id)
		if err != nil {
			return nil, false, fmt.Errorf("level %08x: %w", id, err)
		}
		t, err := announcer.ParseTag(raw)
		if err != nil {
			return nil, false, fmt.Errorf("level %08x: %w", id, err)
		}
		return t, true, nil
	}
	return nil, false, nil
}

// loopTakes extracts the media a looping sound's play event reaches.
func (b *builder) loopTakes(tags tagSource, loop uint32) ([]Take, string, error) {
	raw, err := tags.Extract(loop)
	if err != nil {
		return nil, "", fmt.Errorf("looping sound %08x: %w", loop, err)
	}
	t, err := announcer.ParseTag(raw)
	if err != nil {
		return nil, "", fmt.Errorf("looping sound %08x: %w", loop, err)
	}
	event, bankTag, ok := loopEvent(t)
	if !ok {
		return nil, SkippedNoEvent, nil
	}
	bank, err := parseBank(tags, bankTag)
	if err != nil {
		return nil, "", err
	}
	var takes []Take
	bank.SetBusLookup(b.buses)
	mix := bank.EventMediaMix(event)
	for _, id := range bank.EventMedia(event) {
		tk, ok, err := b.extract(bank, id)
		if err != nil {
			return nil, "", err
		}
		if ok {
			tk.NormalizeDB = b.akd.NormalizeDB(mix[id], id)
			tk.GainDB = mix[id].LevelDB(tk.NormalizeDB)
			tk.BusDB = nil
			if p := mix[id].Path; p.Reached() {
				bus := math.Round((p.TotalDB()-mix[id].GainDB)*1e4) / 1e4
				tk.BusDB = &bus
			}
			tk.ReverbDB = mix[id].ReverbDB()
			tk.Bus = ""
			if p := mix[id].Path; p.Bus != 0 {
				tk.Bus = fmt.Sprintf("%08x", p.Bus)
			}
			takes = append(takes, tk)
		}
	}
	if len(takes) == 0 {
		return nil, SkippedNoMedia, nil
	}
	return takes, "", nil
}

// extract writes one media as an Ogg take, once per build; false when it is not Wwise Vorbis.
func (b *builder) extract(bank *wwise.Bank, id uint32) (Take, bool, error) {
	if t, ok := b.written[id]; ok {
		return t, true, nil
	}
	raw, err := b.streams.mediaBytes(bank, id)
	if err != nil {
		return Take{}, false, err
	}
	f, err := wwise.ParseMediaFormat(raw)
	if err != nil || f.Codec != wwise.CodecVorbis {
		return Take{}, false, nil
	}
	s, err := wwvorbis.Repack(raw)
	if err != nil {
		return Take{}, false, fmt.Errorf("media %d: %w", id, err)
	}
	name := takeName(id)
	if err := os.WriteFile(filepath.Join(b.out, name), s.Ogg, 0o644); err != nil {
		return Take{}, false, writeFailure{err}
	}
	b.res.Files++
	b.res.Bytes += int64(len(s.Ogg))
	t := Take{File: name, Media: id, DurationMs: s.DurationMs(), Channels: f.Channels}
	b.written[id] = t
	b.akd.Note(id, raw)
	return t, true, nil
}

// rankFields is a zone's priority and type flags as the manifest publishes them: absent when the
// zone's entry could not be read.
func rankFields(priority, typeFlags int, ok bool) (*int, *int) {
	if !ok {
		return nil, nil
	}
	return &priority, &typeFlags
}

// round3 rounds a value to three decimals, the precision the manifest publishes for a zone's
// geometry.
func round3(x float64) float64 { return math.Round(x*1000) / 1000 }

// roundPoints rounds every point of a floor polygon to three decimals.
func roundPoints(p [][2]float64) [][2]float64 {
	out := make([][2]float64, len(p))
	for i, pt := range p {
		out[i] = [2]float64{round3(pt[0]), round3(pt[1])}
	}
	return out
}
