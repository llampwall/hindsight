// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package vehiclesounds extracts vehicle gun fire sounds from the user's game install, keyed by
// the weap tag id the replay film already carries on a vehicle shot (`Shot.w`, formatted as the
// 16 hex digit id with the weap tag in the high 32 bits and the low 32 bits zero -- the same
// template `third_party/film-decoder/replay/vehicle_weapons.go`'s VehicleWeaponKey writes, and
// `vehicleShotSound.ts` reads off `shot.w`). This mirrors internal/footstepsounds/shots.go's
// weapon-fire-sound reading (same `sound/Weapon Fire Sounds` table, same layered-event read), but
// keys by the raw weap tag instead of a named weapon_key, because vehicle guns have no such key
// in internal/refdata.
//
// ONE GENERAL RULE, NO HARDCODED GUN LIST (2026-12-07): every `weap` tag a vehicle fires is found
// by enumerating every `vehi` tag the install has (`library.Game.Tags("vehi")`, the vendored,
// ported subset of the Library's own package already used by internal/weapons) and reading each
// one's direct `weap` dependencies (`announcer.Tag.Deps`, the same dependency scan
// footstepsounds.shotCandidates already runs on a weap tag's `snd!`/`lsnd` deps, applied here to a
// vehi tag's `weap` deps instead). This covers BOTH of the Library's confirmed joins
// (`vehicle_weapons.go`'s doc comment) without porting its `VehicleWeapons(gm, id)` mount walk: a
// DIRECT gun is the chassis vehi's own weap dep, and a MOUNTED turret gun is also a weap dep --
// of the TURRET's own vehi tag, which this enumeration reads too, since "the turret objects are
// vehi, not weap" (same file). The mount graph (ModelVariants/markers) that join ALSO reads is
// for naming which vehicle a turret belongs to and its seat; this package never needs that, since
// the manifest is keyed purely by weap tag id, not by vehicle.
package vehiclesounds

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"

	"github.com/llampwall/infinite-theater-3d/internal/announcer"
	"github.com/llampwall/infinite-theater-3d/internal/footstepsounds"
	"github.com/llampwall/infinite-theater-3d/internal/soundtags"
	"github.com/llampwall/infinite-theater-3d/internal/wwise"
	"github.com/llampwall/infinite-theater-3d/internal/wwvorbis"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

// ManifestName is the file the server and viewer read to learn which vehicle gun shots were
// extracted.
const ManifestName = "vehiclesounds.json"

// ManifestVersion is the manifest's format version; a manifest of an older version is stale.
// 5: a looping gun's fire sound (held or grain/tail, extractLoopGun), instead of being left
// silent (GunLoop): ShotsTail added, parallel to footstepsounds.Manifest's own.
// 6: the running-engine loop (Engines, extractEngineVoices), replacing the 27 shipped
// vehicle_<family>_{enter,loop,exit}.ogg takes.
// 7: each vehicle's own engine loop (VehicleEngines, engines.go): the lsnd its node graph's
// Looping Sound node plays, per event a list of layers with their RTPC curves as data. Engines
// (the shared group takes) is kept beside it for the viewer that reads it today.
// 8: the Ghost, Wraith, Banshee and Chopper resolve too (engineLoopOfGraph), all nine vehicles.
// 9: Engines removed: its "shared engine" takes were the vehicles' doomstate damage sound
// (damage_doomstate_start, Library vehicle-engine-sound.md), never an engine.
// 10: each vehicle engine's eng_start / eng_stop one-shots (VehicleEngine.Start / Stop).
// 11: the Brute Chopper's Wheel Loop (VehicleEngine.Wheel).
// 12: a take's reverbDb only when its chain effectively uses the game-defined aux sends
// (wwise.Bank.GameAuxOf); absent, the take is dry.
// 13: every take's gainDb includes the game's loudness normalization (normalizeDb).
// 14: each vehicle engine take (loop layers, eng_start / eng_stop) names its attenuation's
// distance falloff (Take.Falloff, a key of Manifest.Falloffs, with its filter curves).
const ManifestVersion = 14

// WeaponKey formats a vehicle gun's weap tag id the same way the replay film's `Shot.w` and
// `third_party/film-decoder/replay/vehicle_weapons.go`'s VehicleWeaponKey do: the tag in the high
// 32 bits, 16 uppercase hex digits.
func WeaponKey(weap uint32) string {
	return fmt.Sprintf("%08X00000000", weap)
}

// The weapon tag's fire sounds table (ported from internal/footstepsounds/shots.go's own
// modeShots/childBlock, unexported there and another builder is editing that package
// concurrently, so copied at minimum rather than touching it): a block at root +0x1100 of one
// 96-byte element per fire mode, mode 0 the weapon's normal fire. An element's +0xc is a block of
// 28-byte entries, each a shot sound reference at +0.
const (
	fireTableOff  = 0x1100
	fireModeSize  = 0x60
	fireModeShots = 0xc
)

// vehicleGunWeapons collects every weap tag id any `vehi` tag of the install directly references
// (the general rule described in the package doc comment): no hardcoded vehicle or gun list.
func vehicleGunWeapons(gm *library.Game) ([]uint32, error) {
	seen := map[uint32]bool{}
	for _, vehi := range gm.Tags(library.GroupVehicle) {
		raw, err := gm.Extract(vehi)
		if err != nil {
			continue // not in this install's module index
		}
		tag, err := announcer.ParseTag(raw)
		if err != nil {
			continue
		}
		for _, d := range tag.Deps {
			if d.Group == "weap" {
				seen[d.GlobalID] = true
			}
		}
	}
	out := make([]uint32, 0, len(seen))
	for w := range seen {
		out = append(out, w)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out, nil
}

// vehicleDestructionEffects collects every distinct destruction effe id any `vehi` tag of the
// install names (vehicle_damage.go's root +0xd68 field, `library.Game.VehicleDamage`): several
// vehicle families share one destruction effect, so this is deduped, like vehicleGunWeapons.
func vehicleDestructionEffects(gm *library.Game) ([]uint32, error) {
	seen := map[uint32]bool{}
	for _, vehi := range gm.Tags(library.GroupVehicle) {
		vd, err := gm.VehicleDamage(vehi)
		if err != nil || vd == nil || vd.Destruction == 0 {
			continue
		}
		seen[vd.Destruction] = true
	}
	out := make([]uint32, 0, len(seen))
	for e := range seen {
		out = append(out, e)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out, nil
}

// depsOfGroup opens tag `id` and returns every dependency of the given tag group; nil if the tag
// is not in this install's module index, fails to parse, or names no such dependency.
func depsOfGroup(gm *library.Game, id uint32, group string) []uint32 {
	raw, err := gm.Extract(id)
	if err != nil {
		return nil
	}
	tag, err := announcer.ParseTag(raw)
	if err != nil {
		return nil
	}
	var out []uint32
	for _, d := range tag.Deps {
		if d.Group == group {
			out = append(out, d.GlobalID)
		}
	}
	return out
}

// effectSound reads a destruction effect's (`effe`) own snd!/lsnd dependencies (announcer.Tag.Deps,
// the same generic dependency scan as vehicleGunWeapons/gunFireSound, applied to an effect tag
// instead of a weapon's fire sounds table: effe carries no fire-mode table, so its sound role is
// read directly off its dependency list) and reports its one sound and its group, or a reason it
// has none. Unlike gunFireSound, a lone `lsnd` dependency is reported (group "lsnd") rather than
// GunLoop: Build reads it through extractDestructionLoop instead of skipping it.
func effectSound(gm *library.Game, effe uint32) (id uint32, group, reason string, err error) {
	raw, err := gm.Extract(effe)
	if err != nil {
		return 0, "", "", nil //nolint:nilerr // not in this install's module index
	}
	tag, err := announcer.ParseTag(raw)
	if err != nil {
		return 0, "", "", fmt.Errorf("parse effe %08x: %w", effe, err)
	}
	var cands []modeShot
	for _, d := range tag.Deps {
		if d.Group == "snd!" || d.Group == "lsnd" {
			cands = append(cands, modeShot{id: d.GlobalID, group: d.Group})
		}
	}
	switch len(cands) {
	case 0:
		return 0, "", GunNoFireSound, nil
	case 1:
		return cands[0].id, cands[0].group, "", nil
	default:
		// More than one snd!/lsnd dependency: most effects of this shape name exactly one
		// (a light, a sound, generators); several is not resolved here, left out as ambiguous
		// rather than guessing which plays the destruction itself.
		return 0, "", GunAmbiguous, nil
	}
}

// extractDestructionLoop reads a destruction effect's own lsnd dependency by its third-person
// Start event (soundtags.LoopEvent, +0x10): one layer per Play target the event reaches
// (wwise.Bank.PlayTargets), each layer's takes the target's own flattened media
// (wwise.Bank.NodeMedia). This reads the bank directly rather than through
// soundtags.Media.EventLayersTimed, which flattens a layer container's children down to one
// random pick, losing the fact that this lsnd's two targets play AT ONCE.
//
// CONFIRMED on the installed game's one destruction lsnd (4488f97a, shared by every destruction
// effe this install has -- 51339d17, 706a6345, b50d3063 -- `libtool sound 4488f97a -tree`,
// 2026-12-07): the Start event plays two containers together, a 2-take ~5 s explosion bed and a
// 5-take ~2 s debris pool. Every container in that tree, including the Shock Rifle's own HELD
// fire loop (`lsnd 7da2a96a`)'s per-shot grain pools (same `-tree` command), carries the same
// "loop 1" (Wwise Loop Count = 1, i.e. play once, not infinite) label, so that label alone is not
// evidence of a true held loop here: this lsnd's Start event is two one-shot layers, nothing a
// game-held duration would extend. The Stop event (+0x14) additionally plays a third container (a
// ~1-1.8 s "settle" tail): NOT extracted here, because its timing relative to the single
// destruction frame the replay film gives is in no decoded field -- playing it at a guessed delay
// is exactly the kind of invented timing this family must not add. If this install's lsnd ever
// resolves to a shape with no Play target at all, ok is false and the caller treats it as no
// sound, same as a bare GunLoop used to.
func extractDestructionLoop(ix soundtags.TagSource, media *soundtags.Media, lsnd uint32, outDir string, res *Result) (footstepsounds.Footstep, bool, error) {
	raw, err := ix.Extract(lsnd)
	if err != nil {
		return footstepsounds.Footstep{}, false, nil //nolint:nilerr // not in this install's module index
	}
	tag, err := announcer.ParseTag(raw)
	if err != nil {
		return footstepsounds.Footstep{}, false, fmt.Errorf("parse lsnd %08x: %w", lsnd, err)
	}
	event, bankTag, ok := soundtags.LoopEvent(tag)
	if !ok {
		return footstepsounds.Footstep{}, false, nil
	}
	bk, err := media.Bank(bankTag)
	if err != nil {
		return footstepsounds.Footstep{}, false, err
	}
	// EventMediaMix links any sibling-bank Play targets into bk before PlayTargets/NodeMedia walk
	// it directly (the same cross-bank resolution extractGunShot gets through soundtags.Media).
	mix := media.EventMediaMix(bk, event)
	targets := bk.PlayTargets(event)
	if len(targets) == 0 {
		return footstepsounds.Footstep{}, false, nil
	}
	var f footstepsounds.Footstep
	written := map[uint32]footstepsounds.Take{}
	for _, target := range targets {
		var layer []int
		for _, mediaID := range bk.NodeMedia(target) {
			t, ok, err := extractTake(media, bk, mediaID, outDir, written, res)
			if err != nil {
				return footstepsounds.Footstep{}, false, err
			}
			if !ok {
				continue
			}
			layer = append(layer, len(f.Takes))
			f.Takes = append(f.Takes, mixedTake(media, t, mix[mediaID]))
		}
		if len(layer) > 0 {
			f.Layers = append(f.Layers, layer)
		}
	}
	if len(f.Takes) == 0 {
		return footstepsounds.Footstep{}, false, nil
	}
	return f, true, nil
}

// extractLoopGun reads a vehicle gun's looping fire sound (`lsnd`) by the same node-tree shape
// internal/footstepsounds reads an automatic rifle's or the Sentinel Beam's looping fire with
// (footstepsounds.ReadLoopFireShape, shots_loop.go): a TRUE HELD LOOP (every Start branch's own
// Wwise Loop Count 0, e.g. a chaingun's held spin-up tone) or the grain/tail split (a gun whose
// tree has the automatic rifles' per-shot grain pool and burst-end tail). The shape reading is
// shared with footstepsounds rather than re-decoded here; only the extraction (this file's own
// extractTake/mixedTake, like extractGunShot/extractDestructionLoop already do) is this
// package's own, since it tracks no Manifest.Falloffs table (mixedTake's own doc comment) and
// keys its manifest by weap tag, not footstepsounds' own Result/Manifest shape.
//
// grain is the per-shot sound (silent -- a held loop has no per-shot sound, only its own hold);
// tail is the once-per-burst sound (a grain/tail gun's tail layer, or a held loop's Stop cue).
// ok is false when the lsnd's event does not resolve to a usable shape at all, same as a bare
// GunLoop used to leave it.
func extractLoopGun(ix soundtags.TagSource, media *soundtags.Media, lsnd uint32, outDir string, res *Result) (grain, tail footstepsounds.Footstep, ok bool, err error) {
	raw, err := ix.Extract(lsnd)
	if err != nil {
		return footstepsounds.Footstep{}, footstepsounds.Footstep{}, false, nil //nolint:nilerr // not in this install's module index
	}
	tag, err := announcer.ParseTag(raw)
	if err != nil {
		return footstepsounds.Footstep{}, footstepsounds.Footstep{}, false, fmt.Errorf("parse lsnd %08x: %w", lsnd, err)
	}
	event, bankTag, ok := soundtags.LoopEvent(tag)
	if !ok {
		return footstepsounds.Footstep{}, footstepsounds.Footstep{}, false, nil
	}
	bk, err := media.Bank(bankTag)
	if err != nil {
		return footstepsounds.Footstep{}, footstepsounds.Footstep{}, false, err
	}
	shape, ok := footstepsounds.ReadLoopFireShape(tag, bk, event)
	if !ok {
		return footstepsounds.Footstep{}, footstepsounds.Footstep{}, false, nil
	}
	mix := media.EventMediaMix(bk, event)
	buildLayers := func(layers [][]uint32, m map[uint32]wwise.MediaMix) footstepsounds.Footstep {
		var f footstepsounds.Footstep
		written := map[uint32]footstepsounds.Take{}
		for _, ids := range layers {
			var layer []int
			for _, id := range ids {
				t, tok, terr := extractTake(media, bk, id, outDir, written, res)
				if terr != nil || !tok {
					continue
				}
				layer = append(layer, len(f.Takes))
				f.Takes = append(f.Takes, mixedTake(media, t, m[id]))
			}
			if len(layer) > 0 {
				f.Layers = append(f.Layers, layer)
			}
		}
		return f
	}
	if shape.Held != nil {
		held := buildLayers(shape.Held, mix)
		if len(held.Layers) == 0 {
			return footstepsounds.Footstep{}, footstepsounds.Footstep{}, false, nil
		}
		held.Loop = true
		var heldTail footstepsounds.Footstep
		if len(shape.HeldTail) > 0 {
			tailMix := mix
			if stopEvent, _, sok := soundtags.LoopStopEvent(tag); sok {
				tailMix = media.EventMediaMix(bk, stopEvent)
			}
			heldTail = buildLayers(shape.HeldTail, tailMix)
		}
		return held, heldTail, true, nil
	}
	grainF := buildLayers(shape.Grain, mix)
	if len(grainF.Layers) == 0 {
		return footstepsounds.Footstep{}, footstepsounds.Footstep{}, false, nil
	}
	tailF := buildLayers(shape.GrainTail, mix)
	return grainF, tailF, true, nil
}

// Reasons a gun gets no manifest entry, counted in Result.Missing/Loops/Ambiguous.
const (
	GunNoFireSound = "no_fire_sound" // the weap tag's fire sounds table names nothing at mode 0
	GunAmbiguous   = "ambiguous"     // the table names more than one candidate and nothing breaks the tie
	// GunLoop named a looping lsnd fire sound that this package left silent; superseded 2026-12-07
	// (item 3, this file's own extractLoopGun/footstepsounds.ReadLoopFireShape) now that a
	// looping gun's shape is read instead of skipped. Kept only as a Silent key a caller's older
	// report may still reference; Build no longer writes it.
	GunLoop = "loop"
)

// gunFireSound reads a weap tag's fire sounds table at mode 0 (normal fire) and reports its one
// named sound (snd! or lsnd) and its group, or a reason it has none.
func gunFireSound(gm *library.Game, weap uint32) (snd uint32, group, reason string, err error) {
	raw, err := gm.Extract(weap)
	if err != nil {
		return 0, "", "", nil //nolint:nilerr // not in this install's module index
	}
	tag, err := announcer.ParseTag(raw)
	if err != nil {
		return 0, "", "", fmt.Errorf("parse weap %08x: %w", weap, err)
	}
	cands := modeShots(tag, 0)
	switch len(cands) {
	case 0:
		return 0, "", GunNoFireSound, nil
	case 1:
		return cands[0].id, cands[0].group, "", nil
	default:
		return 0, "", GunAmbiguous, nil
	}
}

type modeShot struct {
	id    uint32
	group string
}

// modeShots lists, in order, the shot sounds (and their group, `snd!` or `lsnd`) a weapon tag's
// fire sounds table names at the given fire mode.
func modeShots(t *announcer.Tag, mode int) []modeShot {
	root := -1
	for _, s := range t.Structs {
		if s.FieldBlock == -1 && s.Target >= 0 {
			root = s.Target
			break
		}
	}
	table := childBlock(t, root, fireTableOff)
	list := childBlock(t, table, mode*fireModeSize+fireModeShots)
	if list < 0 {
		return nil
	}
	byOff := map[int]modeShot{}
	var offs []int
	for _, r := range t.Refs {
		if r.FieldBlock != list || r.Dep < 0 || r.Dep >= len(t.Deps) {
			continue
		}
		g := t.Deps[r.Dep].Group
		if g != "snd!" && g != "lsnd" {
			continue
		}
		byOff[r.FieldOffset] = modeShot{id: t.Deps[r.Dep].GlobalID, group: g}
		offs = append(offs, r.FieldOffset)
	}
	sort.Ints(offs)
	out := make([]modeShot, 0, len(offs))
	for _, o := range offs {
		out = append(out, byOff[o])
	}
	return out
}

// childBlock returns the block the field at (owner, field) points to, or -1.
func childBlock(t *announcer.Tag, owner, field int) int {
	if owner < 0 {
		return -1
	}
	for _, s := range t.Structs {
		if s.FieldBlock == owner && s.FieldOffset == field && s.Target >= 0 {
			return s.Target
		}
	}
	return -1
}

// Options says where the game is and where the takes go.
type Options struct {
	GameRoot, Module string
	OutDir           string
}

// Result summarizes a build.
type Result struct {
	Manifest *Manifest
	Files    int
	Bytes    int64
	Removed  int
	// Silent lists, by reason (GunNoFireSound, GunAmbiguous, GunLoop, or "media_missing" for a
	// resolved snd! this install's module index or packages lack), the weap ids (8 hex digits)
	// left out of the manifest.
	Silent map[string][]string
}

// Manifest lists the extracted vehicle gun shots, keyed by WeaponKey(weap).
type Manifest struct {
	Version int                                `json:"version"`
	Shots   map[string]footstepsounds.Footstep `json:"shots"`
	// ShotsTail maps a looping gun's key (WeaponKey(weap), same key as Shots) to its once-per-burst
	// tail sound (extractLoopGun, version 5): a held loop's own Stop cue, or a grain/tail gun's
	// tail layer, played by fireBurstSound.ts/gameShotSound.ts the same way
	// footstepsounds.Manifest.ShotsTail already is. Absent for a gun whose fire is not a looping
	// sound, or whose loop has no size-separable or Stop-event tail.
	ShotsTail map[string]footstepsounds.Footstep `json:"shotsTail,omitempty"`
	// Destruction maps a destruction effect's effe tag id (DestructionKey, 8 lowercase hex
	// digits -- not a vehicle name: several families share one destruction effect,
	// vehicle_damage.go) to its own takes, the game's random pick among them.
	Destruction map[string]footstepsounds.Footstep `json:"destruction,omitempty"`
	// VehicleEngines maps a vehi tag id (8 lowercase hex digits) to its own engine loop
	// (VehicleEngine, version 7).
	VehicleEngines map[string]VehicleEngine `json:"vehicleEngines,omitempty"`
	// Falloffs maps an attenuation id (8 hex digits) an engine take names (Take.Falloff, version
	// 14) to its distance falloff with its high-pass and low-pass curves (engineFalloff).
	Falloffs map[string]soundtags.Falloff `json:"falloffs,omitempty"`
}

// DestructionKey formats a destruction effect's effe tag id as the manifest keys it.
func DestructionKey(effe uint32) string {
	return fmt.Sprintf("%08x", effe)
}

var takeFile = regexp.MustCompile(`^vehshot_[0-9a-f]{8}\.ogg$`)

func takeName(mediaID uint32) string { return fmt.Sprintf("vehshot_%08x.ogg", mediaID) }

// mediaContainers are the HIRC target types a shot event may target (same set as
// footstepsounds.mediaContainers: a layer container is the common shape, the others are read the
// same way when a gun's event happens to use them).
var mediaContainers = map[byte]bool{
	wwise.HircSound:     true,
	wwise.HircRandomSeq: true,
	wwise.HircLayer:     true,
	wwise.HircSwitch:    true,
}

// Build enumerates every vehicle gun the install has (vehicleGunWeapons), reads each one's fire
// sound (gunFireSound) and extracts it into opts.OutDir, writing the manifest there, then removes
// the take files of an earlier build the manifest does not list.
func Build(ctx context.Context, opts Options) (*Result, error) {
	if err := os.MkdirAll(opts.OutDir, 0o755); err != nil {
		return nil, err
	}
	gm, err := openGame(opts)
	if err != nil {
		return nil, fmt.Errorf("vehiclesounds: %w", err)
	}
	defer closeLogged(ctx, gm)
	media := soundtags.NewMedia(gm, opts.GameRoot)
	m := &Manifest{Version: ManifestVersion, Shots: map[string]footstepsounds.Footstep{}}
	res := &Result{Manifest: m, Silent: map[string][]string{}}
	weapons, err := vehicleGunWeapons(gm)
	if err != nil {
		return nil, fmt.Errorf("vehiclesounds: %w", err)
	}
	for _, weap := range weapons {
		snd, group, reason, err := gunFireSound(gm, weap)
		if err != nil {
			return nil, fmt.Errorf("vehiclesounds: %w", err)
		}
		if reason != "" {
			res.Silent[reason] = append(res.Silent[reason], fmt.Sprintf("%08x", weap))
			continue
		}
		var f, tail footstepsounds.Footstep
		var ok bool
		if group == "lsnd" {
			f, tail, ok, err = extractLoopGun(gm, media, snd, opts.OutDir, res)
		} else {
			f, ok, err = extractGunShot(gm, media, snd, opts.OutDir, res)
		}
		if err != nil {
			return nil, fmt.Errorf("vehiclesounds: weap %08x: %w", weap, err)
		}
		if !ok {
			res.Silent[SkippedMediaMissing] = append(res.Silent[SkippedMediaMissing], fmt.Sprintf("%08x", weap))
			continue
		}
		m.Shots[WeaponKey(weap)] = f
		if len(tail.Layers) > 0 {
			if m.ShotsTail == nil {
				m.ShotsTail = map[string]footstepsounds.Footstep{}
			}
			m.ShotsTail[WeaponKey(weap)] = tail
		}
	}
	effects, err := vehicleDestructionEffects(gm)
	if err != nil {
		return nil, fmt.Errorf("vehiclesounds: %w", err)
	}
	for _, effe := range effects {
		snd, group, reason, err := effectSound(gm, effe)
		if err != nil {
			return nil, fmt.Errorf("vehiclesounds: effe %08x: %w", effe, err)
		}
		if reason != "" {
			res.Silent[reason] = append(res.Silent[reason], fmt.Sprintf("%08x", effe))
			continue
		}
		var f footstepsounds.Footstep
		var ok bool
		if group == "lsnd" {
			f, ok, err = extractDestructionLoop(gm, media, snd, opts.OutDir, res)
		} else {
			f, ok, err = extractGunShot(gm, media, snd, opts.OutDir, res)
		}
		if err != nil {
			return nil, fmt.Errorf("vehiclesounds: effe %08x: %w", effe, err)
		}
		if !ok {
			res.Silent[SkippedMediaMissing] = append(res.Silent[SkippedMediaMissing], fmt.Sprintf("%08x", effe))
			continue
		}
		if m.Destruction == nil {
			m.Destruction = map[string]footstepsounds.Footstep{}
		}
		m.Destruction[DestructionKey(effe)] = f
	}
	loops, ambiguous := vehicleEngineLoops(gm)
	for _, vehi := range ambiguous {
		res.Silent[GunAmbiguous] = append(res.Silent[GunAmbiguous], fmt.Sprintf("%08x", vehi))
	}
	for vehi, lsnd := range loops {
		ve, err := extractVehicleEngine(gm, media, lsnd, opts.OutDir, res)
		if err != nil {
			return nil, fmt.Errorf("vehiclesounds: vehi %08x lsnd %08x: %w", vehi, lsnd, err)
		}
		if ve.Player == nil && ve.NonPlayer == nil {
			res.Silent[SkippedMediaMissing] = append(res.Silent[SkippedMediaMissing], fmt.Sprintf("%08x", vehi))
			continue
		}
		if start, stop, ok := vehicleEngineOneShots(gm, vehi); ok {
			if ve.Start, err = extractEngineOneShot(gm, media, start, opts.OutDir, res); err != nil {
				return nil, fmt.Errorf("vehiclesounds: vehi %08x eng_start %08x: %w", vehi, start, err)
			}
			if ve.Stop, err = extractEngineOneShot(gm, media, stop, opts.OutDir, res); err != nil {
				return nil, fmt.Errorf("vehiclesounds: vehi %08x eng_stop %08x: %w", vehi, stop, err)
			}
		}
		if wheel, ok := wheelLoopOf[vehi]; ok && xongNames(gm, vehi, "lsnd", wheel) {
			w, err := extractVehicleEngine(gm, media, wheel, opts.OutDir, res)
			if err != nil {
				return nil, fmt.Errorf("vehiclesounds: vehi %08x wheel lsnd %08x: %w", vehi, wheel, err)
			}
			if w.Player != nil || w.NonPlayer != nil {
				ve.Wheel = &w
			}
		}
		if m.VehicleEngines == nil {
			m.VehicleEngines = map[string]VehicleEngine{}
		}
		m.VehicleEngines[fmt.Sprintf("%08x", vehi)] = ve
	}
	if err := writeManifest(opts.OutDir, m); err != nil {
		return nil, err
	}
	if res.Removed, err = removeStaleTakes(opts.OutDir, m); err != nil {
		return nil, err
	}
	return res, nil
}

// SkippedMediaMissing: a gun's fire sound resolved to a snd! tag, but its event or media is not
// in this install's module index or packages.
const SkippedMediaMissing = "media_missing"

// openGame opens the install's module index through the Library's vendored, ported subset
// (third_party/map-images/library), the same reader internal/weapons.openEffectModules already
// uses for vehicle and effect decoding: it gives both the tag enumeration (Tags("vehi")) and the
// plain TagSource soundtags.NewMedia needs, over the same module search path
// footstepsounds/himap use.
func openGame(opts Options) (*library.Game, error) {
	paths, err := himap.GeometrySearchPathMonde(opts.GameRoot, opts.Module)
	if err != nil {
		return nil, err
	}
	return library.OpenModules(paths...)
}

func closeLogged(ctx context.Context, gm *library.Game) {
	if err := gm.Close(); err != nil {
		slog.WarnContext(ctx, "vehiclesounds: closing module index", "err", err)
	}
}

// extractGunShot reads a sound tag's third-person event (soundtags.Event, the same join
// footstepsounds.shots.go uses) and extracts every layer's takes, as footstepsounds.eventTakes
// does; copied here at minimum rather than exported from footstepsounds, which another builder is
// editing concurrently.
func extractGunShot(ix soundtags.TagSource, media *soundtags.Media, snd uint32, outDir string, res *Result) (footstepsounds.Footstep, bool, error) {
	raw, err := ix.Extract(snd)
	if err != nil {
		return footstepsounds.Footstep{}, false, nil //nolint:nilerr // not in this install's module index
	}
	tag, err := announcer.ParseTag(raw)
	if err != nil {
		return footstepsounds.Footstep{}, false, fmt.Errorf("parse tag: %w", err)
	}
	event, bankTag, ok := soundtags.Event(tag)
	if !ok {
		return footstepsounds.Footstep{}, false, nil
	}
	bk, err := media.Bank(bankTag)
	if err != nil {
		return footstepsounds.Footstep{}, false, err
	}
	for _, typ := range media.EventTargetTypes(bk, event) {
		if !mediaContainers[typ] {
			return footstepsounds.Footstep{}, false, nil
		}
	}
	mix := media.EventMediaMix(bk, event)
	var f footstepsounds.Footstep
	at := map[uint32]int{}
	written := map[uint32]footstepsounds.Take{}
	for _, mediaID := range media.EventMedia(bk, event) {
		t, ok, err := extractTake(media, bk, mediaID, outDir, written, res)
		if err != nil {
			return footstepsounds.Footstep{}, false, err
		}
		if !ok {
			continue
		}
		at[mediaID] = len(f.Takes)
		f.Takes = append(f.Takes, mixedTake(media, t, mix[mediaID]))
	}
	groups, delays := media.EventLayersTimed(bk, event)
	var layerDelays []int
	delayed := false
	for g, group := range groups {
		var layer []int
		for _, mediaID := range group {
			if i, ok := at[mediaID]; ok {
				layer = append(layer, i)
			}
		}
		if len(layer) > 0 {
			f.Layers = append(f.Layers, layer)
			layerDelays = append(layerDelays, delays[g])
			delayed = delayed || delays[g] != 0
		}
	}
	if delayed {
		f.Delays = layerDelays
	}
	if mr, ok := soundtags.MaxRadius(tag); ok && mr > 0 {
		f.MaxRadius = mr
	}
	if len(f.Takes) == 0 {
		return footstepsounds.Footstep{}, false, nil
	}
	return f, true, nil
}

// extractTake writes one media as an Ogg take, as footstepsounds.builder.extract does.
func extractTake(media *soundtags.Media, bk *wwise.Bank, id uint32, outDir string, written map[uint32]footstepsounds.Take, res *Result) (footstepsounds.Take, bool, error) {
	if t, ok := written[id]; ok {
		return t, true, nil
	}
	raw, err := media.Bytes(bk, id)
	if err != nil {
		return footstepsounds.Take{}, false, err
	}
	if fmtInfo, err := wwise.ParseMediaFormat(raw); err != nil || fmtInfo.Codec != wwise.CodecVorbis {
		return footstepsounds.Take{}, false, nil
	}
	s, err := wwvorbis.Repack(raw)
	if err != nil {
		return footstepsounds.Take{}, false, fmt.Errorf("media %d: %w", id, err)
	}
	name := takeName(id)
	if err := os.WriteFile(filepath.Join(outDir, name), s.Ogg, 0o644); err != nil {
		return footstepsounds.Take{}, false, err
	}
	t := footstepsounds.Take{File: name, Media: id, DurationMs: s.DurationMs()}
	written[id] = t
	res.Files++
	res.Bytes += int64(len(s.Ogg))
	return t, true, nil
}

// mixedTake sets a take's authored volume, as footstepsounds.builder.mixed does (falloff lookup
// omitted here: no vehicle gun shot extracted so far carries a non-zero attenuation id worth a
// Manifest.Falloffs table of its own; add one the way footstepsounds.mixed does if that changes).
// The take's loudness normalization (media.NormalizeDB) is folded into its gainDb (version 13).
func mixedTake(media *soundtags.Media, t footstepsounds.Take, mm wwise.MediaMix) footstepsounds.Take {
	t.NormalizeDB = media.NormalizeDB(mm, t.Media)
	t.GainDB = mm.LevelDB(t.NormalizeDB)
	t.ReverbDB = mm.ReverbDB()
	t.DelayMs = int(math.Round(mm.InitialDelaySec * 1000))
	if mm.Path.Reached() {
		bus := math.Round((mm.Path.TotalDB()-mm.GainDB)*1e4) / 1e4
		t.BusDB = &bus
	}
	return t
}

func writeManifest(dir string, m *Manifest) error {
	raw, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, ManifestName), raw, 0o644)
}

// ManifestStatus reads the manifest in dir: built when it is there and readable, stale when its
// version is older than ManifestVersion.
func ManifestStatus(dir string) (built, stale bool) {
	raw, err := os.ReadFile(filepath.Join(dir, ManifestName))
	if err != nil {
		return false, false
	}
	var v struct {
		Version int `json:"version"`
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		return false, false
	}
	return true, v.Version < ManifestVersion
}

func removeStaleTakes(dir string, m *Manifest) (int, error) {
	keep := map[string]bool{}
	for _, f := range m.Shots {
		for _, t := range f.Takes {
			keep[t.File] = true
		}
	}
	for _, f := range m.ShotsTail {
		for _, t := range f.Takes {
			keep[t.File] = true
		}
	}
	for _, f := range m.Destruction {
		for _, t := range f.Takes {
			keep[t.File] = true
		}
	}
	for _, ve := range m.VehicleEngines {
		voices := []*EngineVoice2{ve.Player, ve.NonPlayer}
		if ve.Wheel != nil {
			voices = append(voices, ve.Wheel.Player, ve.Wheel.NonPlayer)
		}
		for _, o := range []*EngineOneShot{ve.Start, ve.Stop} {
			if o != nil {
				voices = append(voices, o.Player, o.NonPlayer)
			}
		}
		for _, v := range voices {
			if v == nil {
				continue
			}
			for _, l := range v.Layers {
				for _, t := range l.Takes {
					keep[t.File] = true
				}
			}
		}
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0, err
	}
	removed := 0
	for _, e := range entries {
		if !e.Type().IsRegular() || !takeFile.MatchString(e.Name()) || keep[e.Name()] {
			continue
		}
		if err := os.Remove(filepath.Join(dir, e.Name())); err != nil {
			return removed, fmt.Errorf("vehiclesounds: remove stale take: %w", err)
		}
		removed++
	}
	return removed, nil
}
