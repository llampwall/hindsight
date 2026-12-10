// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package vehiclesounds

import (
	"fmt"
	"hash/fnv"
	"sort"

	"github.com/llampwall/infinite-theater-3d/internal/announcer"
	"github.com/llampwall/infinite-theater-3d/internal/footstepsounds"
	"github.com/llampwall/infinite-theater-3d/internal/soundtags"
	"github.com/llampwall/infinite-theater-3d/internal/wwise"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

// VehicleEngine is one vehicle's own engine loop (manifest version 7): the looping sound (`lsnd`)
// its node graph's "Engine Loop" Looping Sound node plays, read per event as a list of layers that
// all play at once, each with every RTPC curve on the layer's node and its ancestors kept as data.
// Nothing is evaluated here: the viewer drives the RTPCs.
//
// The lsnd is resolved through the vehicle's own data, no table of ids: `vehi -> xong` (its
// Exported Node Graph dependency) `-> lsnd`. CONFIRMED by the Library (`libtool about 7354477c`,
// 2026-12-07): the compiled node graph's (`xong`) Looping Sound nodes (root+0x244[], stride 0x20,
// nodeType 0x18) are the exact 101/101 twin of `ongc -> lsnd`, and the Warthog's graph holds one
// Looping Sound node, "Engine Loop" (`docs/research/vehicle-engine-sound.md`). The Ghost and
// Banshee ("Boost Loop"), Wraith ("Mortar Pitch Loop") and Chopper ("Wheel Loop") graphs hold a
// second Looping Sound node; their engine lsnd is engineLoopOfGraph's checked row. Any other
// graph naming more than one lsnd is reported ambiguous, never guessed.
type VehicleEngine struct {
	Lsnd      string        `json:"lsnd"`
	Player    *EngineVoice2 `json:"player,omitempty"`
	NonPlayer *EngineVoice2 `json:"nonPlayer,omitempty"`
	// Start and Stop are the graph's eng_start / eng_stop one-shots (manifest version 10), fired on
	// the edges of the seat gate that starts and stops the loop (engineOneShotsOf).
	Start *EngineOneShot `json:"start,omitempty"`
	Stop  *EngineOneShot `json:"stop,omitempty"`
	// Wheel is the Brute Chopper's "Wheel Loop" lsnd (manifest version 11), started and stopped
	// by its own gate on speed_absolute (wheelLoopOf); its events read like the engine loop's.
	Wheel *VehicleEngine `json:"wheel,omitempty"`
}

// wheelLoopOf names the "Wheel Loop" lsnd of the one vehicle whose graph has one: the Brute
// Chopper's #739 (`libtool nodegraph 002ba902 -to 739`: Start on the RisingOut, Stop on the
// FallingOut of Threshold Gate #736 on Object Function #735 speed_absolute). CONFIRMED by the
// Library (vehicle-engine-sound.md); used only when the vehi's xong names the lsnd.
var wheelLoopOf = map[uint32]uint32{
	0x002ba902: 0xbb79d6bf, // Brute Chopper
}

// EngineOneShot is one engine one-shot (`snd!`): its first-person (player) and third-person
// (non-player) events, read into layers the same way as the loop's (each layer's takes are the
// game's random pick among them).
type EngineOneShot struct {
	Snd       string        `json:"snd"`
	Player    *EngineVoice2 `json:"player,omitempty"`
	NonPlayer *EngineVoice2 `json:"nonPlayer,omitempty"`
}

// engineOneShotsOf names each vehicle's eng_start / eng_stop `snd!` (vehi -> start, stop). A TABLE,
// not read from the vehicle's data: this repo does not read the ongc's "Graph References" or the
// graph's sound node paths, which the Library pairs by first appearance (`libtool nodegraph <vehi>
// -sounds`, nodes #13 / #14, Wasp and Falcon #7 / #9). Each row is used only when that vehi's xong
// names both ids among its snd! dependencies (else the vehicle has no one-shots), and the gamefiles
// test checks every row against the install. CONFIRMED by the Library
// (`docs/research/vehicle-engine-sound.md`, main 2209d3ba, 2026-12-07).
var engineOneShotsOf = map[uint32][2]uint32{
	0x00002705: {0x57c2b7df, 0xb89491fc}, // Warthog
	0x000025aa: {0xe16116ff, 0x5b8b9522}, // Mongoose
	0x0000d3db: {0x8aae15f4, 0xda261da6}, // Scorpion
	0x0000d3dc: {0xfe59bd38, 0x5c59cd68}, // Ghost
	0x00002706: {0x59e5056a, 0x42986935}, // Wraith (fired by the hatch in the game)
	0x000026ed: {0x6983a6c5, 0x7eb846fa}, // Banshee (fired by the canopy in the game)
	0x002ba902: {0x689045ec, 0x1de57847}, // Brute Chopper
	0xb65b3b4a: {0x45d3dd0f, 0x463ca620}, // Wasp
	0x0000254b: {0xcd30925d, 0xa0035670}, // Falcon
}

// xongNames reports whether any of vehi's xong dependencies names tag id among its deps of group.
func xongNames(gm *library.Game, vehi uint32, group string, id uint32) bool {
	for _, xong := range depsOfGroup(gm, vehi, "xong") {
		for _, d := range depsOfGroup(gm, xong, group) {
			if d == id {
				return true
			}
		}
	}
	return false
}

// vehicleEngineOneShots returns the eng_start / eng_stop pair of a vehi when its xong names both.
func vehicleEngineOneShots(gm *library.Game, vehi uint32) (start, stop uint32, ok bool) {
	row, found := engineOneShotsOf[vehi]
	if !found {
		return 0, 0, false
	}
	seen := map[uint32]bool{}
	for _, xong := range depsOfGroup(gm, vehi, "xong") {
		for _, s := range depsOfGroup(gm, xong, "snd!") {
			seen[s] = true
		}
	}
	if !seen[row[0]] || !seen[row[1]] {
		return 0, 0, false
	}
	return row[0], row[1], true
}

// extractEngineOneShot reads a one-shot `snd!`'s first-person and third-person events into layers;
// nil when the tag is not in this install or neither event yields media.
func extractEngineOneShot(ix soundtags.TagSource, media *soundtags.Media, snd uint32, outDir string, res *Result) (*EngineOneShot, error) {
	raw, err := ix.Extract(snd)
	if err != nil {
		return nil, nil //nolint:nilerr // not in this install's module index
	}
	tag, err := announcer.ParseTag(raw)
	if err != nil {
		return nil, fmt.Errorf("parse snd! %08x: %w", snd, err)
	}
	o := &EngineOneShot{Snd: fmt.Sprintf("%08x", snd)}
	if event, bankTag, ok := soundtags.FirstPersonEvent(tag); ok {
		if o.Player, err = engineVoice(media, event, bankTag, outDir, res); err != nil {
			return nil, err
		}
	}
	if event, bankTag, ok := soundtags.Event(tag); ok {
		if o.NonPlayer, err = engineVoice(media, event, bankTag, outDir, res); err != nil {
			return nil, err
		}
	}
	if !hasLayers(o.Player) && !hasLayers(o.NonPlayer) {
		return nil, nil
	}
	return o, nil
}

func hasLayers(v *EngineVoice2) bool { return v != nil && len(v.Layers) > 0 }

// EngineVoice2 is one event of the engine loop (the first-person event for the player, the
// third-person event for everyone else) and its layers.
type EngineVoice2 struct {
	Event  string        `json:"event"`
	Bank   string        `json:"bank"`
	Layers []EngineLayer `json:"layers"`
	// Skipped lists nodes the event plays that carry no media to extract: a source plugin (a
	// synth such as the Warthog's noise source on veh_noisegenerator_normal), with its own RTPCs
	// kept so the viewer knows what it is missing.
	Skipped []EngineLayer `json:"skipped,omitempty"`
}

// EngineLayer is one node the event plays that holds media (a sound, or a random/sequence
// container of takes): its takes (authored volume and bus level per take, as every other sound in
// this manifest), whether it loops forever (Wwise loop count 0), and every RTPC binding on it and
// its ancestors.
type EngineLayer struct {
	Node      string                `json:"node"`
	Kind      string                `json:"kind"` // "sound", "random", or "source_plugin"
	Takes     []footstepsounds.Take `json:"takes,omitempty"`
	LoopCount *int                  `json:"loopCount,omitempty"` // container's Wwise loop count: 0 forever, 1 once
	Loop      bool                  `json:"loop"`                // LoopCount == 0
	RTPCs     []EngineRTPC          `json:"rtpcs,omitempty"`
}

// EngineRTPC is one RTPC curve, as the bank stores it.
type EngineRTPC struct {
	RTPC    string       `json:"rtpc,omitempty"` // the veh_* name whose FNV-1 matches RTPCID, "" when unnamed
	RTPCID  string       `json:"rtpcId"`
	Type    uint8        `json:"type"`    // 0 game parameter, 1 MIDI, 2 modulator
	Param   string       `json:"param"`   // volume, lfe, pitch_cents, lpf, hpf, or param_<n>
	Scaling uint8        `json:"scaling"` // Wwise curve scaling (2: dB-to-linear gain, 0: none)
	On      string       `json:"on"`      // node the curve sits on (the layer itself or an ancestor)
	Points  [][3]float64 `json:"points"`  // [x, y, interpolation] (AkCurveInterpolation)
}

// rtpcParamName names AkRTPC_ParameterID values 0..4 (wwiser); others stay numbered.
func rtpcParamName(p int) string {
	switch p {
	case 0:
		return "volume"
	case 1:
		return "lfe"
	case 2:
		return "pitch_cents"
	case 3:
		return "lpf"
	case 4:
		return "hpf"
	}
	return fmt.Sprintf("param_%d", p)
}

// vehRTPCNames are the veh_* RTPC names the Library read off the nine vehicles' node graphs'
// Set RTPC nodes (docs/research/vehicle-engine-sound.md). They only label an id the bank stores:
// the label is given when FNV-1 32 of the name equals the stored id, so a wrong name never labels
// anything; the id is always written.
var vehRTPCNames = []string{
	"veh_rpm", "veh_throttle", "veh_gear", "veh_gear_isforward", "veh_velocity", "veh_brake",
	"veh_ebraking", "veh_reversing", "veh_camera_angle", "veh_frictionpoint_grind",
	"veh_frictionpoint_grind_average", "veh_frictionpoint_roll", "veh_frictionpoint_roll_average",
	"veh_noisegenerator_normal", "veh_velocity_directional_magnitude",
	"veh_velocity_directional_forward", "veh_velocity_directional_forward_noslew",
	"veh_turn_desired_yaw", "veh_turn_desired_yaw_slew", "veh_boost", "veh_anti_gravity_strength",
	"veh_anti_gravity_strength_slew", "veh_throttle_slew", "veh_aim_pitch", "veh_pitch", "veh_roll",
	"veh_turn_desired_yaw_pitch_sum", "veh_banshee_canopy_open", "veh_chopper_wheel_rpm",
	"veh_steering", "veh_wheel_contact", "veh_throttle_vert_normal", "veh_throttle_normal",
	"veh_velocity_directional_longitudinal_normal", "veh_velocity_directional_lateral",
	"veh_velocity_directional_vertical_normal", "player_nonplayer", "splitscreen_num_listeners",
}

// FNV1 is Wwise's id of a name: FNV-1 32 of the lowercase name.
func FNV1(name string) uint32 {
	h := fnv.New32()
	_, _ = h.Write([]byte(name))
	return h.Sum32()
}

var rtpcNameByID = func() map[uint32]string {
	m := map[uint32]string{}
	for _, n := range vehRTPCNames {
		m[FNV1(n)] = n
	}
	return m
}()

// engineLoopOfGraph names the "Engine Loop" lsnd of the four vehicles whose graph holds a second
// Looping Sound node; each row is used only when that vehi's xong names the lsnd (else the vehicle
// stays ambiguous), and the gamefiles test checks every row against the install.
//
// Evidence (2026-12-07). CONFIRMED: `libtool nodegraph <vehi> -sounds` names node #163 "Engine
// Loop" and one other Looping Sound node per graph; the xong's Looping Sound records (root+0x244[],
// stride 0x20: tag reference = GlobalID, AssetID, "lsnd") hold exactly the two lsnd below.
// INFERRED (the pairing): the xong's records follow the ongc graphContent's node order (Ghost,
// Wraith, Chopper list #163 first; the Banshee lists "Boost Loop" #757 first and its second record
// is the engine), agreeing with the media (`libtool sound <lsnd>`): each row's lsnd plays the long
// engine takes (Ghost 9.2-17.2 s, Wraith 9.3-12.0 s, Chopper 14.4 s), the other one the boost /
// mortar / 0.3 s wheel grains; the Banshee row's Start event 676bd3da is one of the bank events
// the Library found carrying the engine's veh_throttle/veh_pitch layer bindings.
var engineLoopOfGraph = map[uint32]uint32{
	0x0000d3dc: 0xdea70c2b, // Ghost (other: d1e07360 "Boost Loop")
	0x00002706: 0x4ca5fd61, // Wraith (other: 6b1f0cc2 "Mortar Pitch Loop")
	0x000026ed: 0xde86c553, // Banshee (other: 645054ec "Boost Loop")
	0x002ba902: 0xc97e78ac, // Brute Chopper (other: bb79d6bf "Wheel Loop")
}

// vehicleEngineLoops maps every indexed vehi to the one lsnd its node graph (xong) names; a vehi
// whose xong names several takes its engineLoopOfGraph row when the xong names that lsnd, else is
// listed in ambiguous; ones naming none are left out.
func vehicleEngineLoops(gm *library.Game) (loops map[uint32]uint32, ambiguous []uint32) {
	loops = map[uint32]uint32{}
	for _, vehi := range gm.Tags(library.GroupVehicle) {
		seen := map[uint32]bool{}
		for _, xong := range depsOfGroup(gm, vehi, "xong") {
			for _, l := range depsOfGroup(gm, xong, "lsnd") {
				seen[l] = true
			}
		}
		switch len(seen) {
		case 0:
		case 1:
			for l := range seen {
				loops[vehi] = l
			}
		default:
			if l, ok := engineLoopOfGraph[vehi]; ok && seen[l] {
				loops[vehi] = l
				continue
			}
			ambiguous = append(ambiguous, vehi)
		}
	}
	sort.Slice(ambiguous, func(i, j int) bool { return ambiguous[i] < ambiguous[j] })
	return loops, ambiguous
}

// extractVehicleEngine reads an engine lsnd's first-person (player) and third-person
// (non-player) Start events into layers.
func extractVehicleEngine(ix soundtags.TagSource, media *soundtags.Media, lsnd uint32, outDir string, res *Result) (VehicleEngine, error) {
	ve := VehicleEngine{Lsnd: fmt.Sprintf("%08x", lsnd)}
	raw, err := ix.Extract(lsnd)
	if err != nil {
		return ve, nil //nolint:nilerr // not in this install's module index
	}
	tag, err := announcer.ParseTag(raw)
	if err != nil {
		return ve, fmt.Errorf("parse lsnd %08x: %w", lsnd, err)
	}
	if event, bankTag, ok := soundtags.LoopFirstPersonEvent(tag); ok {
		if ve.Player, err = engineVoice(media, event, bankTag, outDir, res); err != nil {
			return ve, err
		}
	}
	if event, bankTag, ok := soundtags.LoopEvent(tag); ok {
		if ve.NonPlayer, err = engineVoice(media, event, bankTag, outDir, res); err != nil {
			return ve, err
		}
	}
	return ve, nil
}

// engineVoice walks every Play target of an event down to its media-holding nodes: a sound node
// or a random/sequence container is one layer (its takes are the game's pick among them); a layer
// container, actor-mixer or switch is descended, each child a layer of its own.
func engineVoice(media *soundtags.Media, event, bankTag uint32, outDir string, res *Result) (*EngineVoice2, error) {
	bk, err := media.Bank(bankTag)
	if err != nil {
		return nil, err
	}
	mix := media.EventMediaMix(bk, event) // also links sibling-bank targets into bk
	v := &EngineVoice2{Event: fmt.Sprintf("%08x", event), Bank: fmt.Sprintf("%08x", bankTag)}
	written := map[uint32]footstepsounds.Take{}
	seen := map[uint32]bool{}
	var walk func(id uint32) error
	walk = func(id uint32) error {
		if seen[id] {
			return nil
		}
		seen[id] = true
		o, ok := bk.Object(id)
		if !ok {
			return nil
		}
		switch o.Type {
		case wwise.HircSound, wwise.HircRandomSeq:
			l := EngineLayer{Node: fmt.Sprintf("%08x", id), Kind: "random"}
			if o.Type == wwise.HircSound {
				l.Kind = "sound"
			}
			if n, ok := bk.LoopCount(id); ok {
				l.LoopCount = &n
				l.Loop = n == 0
			}
			if l.RTPCs, err = rtpcChain(bk, id); err != nil {
				return err
			}
			if wwise.SourcePlugin(o) {
				l.Kind = "source_plugin"
				v.Skipped = append(v.Skipped, l)
				return nil
			}
			for _, mediaID := range bk.NodeMedia(id) {
				t, ok, err := extractTake(media, bk, mediaID, outDir, written, res)
				if err != nil {
					return err
				}
				if ok {
					l.Takes = append(l.Takes, engineFalloff(media, bk, mixedTake(media, t, mix[mediaID]), mix[mediaID], res))
				}
			}
			if len(l.Takes) == 0 {
				l.Kind = "no_media"
				v.Skipped = append(v.Skipped, l)
				return nil
			}
			v.Layers = append(v.Layers, l)
		default:
			for _, c := range bk.Children(id) {
				if err := walk(c); err != nil {
					return err
				}
			}
		}
		return nil
	}
	for _, target := range bk.PlayTargets(event) {
		if err := walk(target); err != nil {
			return nil, err
		}
	}
	return v, nil
}

// engineFalloff names the take's distance falloff, the attenuation its node chain's mix resolves
// (wwise.MediaMix.Attenuation), recording it in res.Manifest.Falloffs once with its high-pass and
// low-pass curves, as footstepsounds.builder.mixed does (version 14). A take whose chain has no
// attenuation, or one the bank cannot parse, keeps no falloff.
func engineFalloff(media *soundtags.Media, bk *wwise.Bank, t footstepsounds.Take, mm wwise.MediaMix, res *Result) footstepsounds.Take {
	if mm.Attenuation == 0 {
		return t
	}
	key := fmt.Sprintf("%08x", mm.Attenuation)
	if _, ok := res.Manifest.Falloffs[key]; !ok {
		a, ok := media.Attenuation(bk, mm.Attenuation)
		if !ok {
			return t
		}
		f, ok := soundtags.FalloffWithFiltersOf(a)
		if !ok {
			return t
		}
		if res.Manifest.Falloffs == nil {
			res.Manifest.Falloffs = map[string]soundtags.Falloff{}
		}
		res.Manifest.Falloffs[key] = f
	}
	t.Falloff = key
	return t
}

// rtpcChain collects the RTPC curves on node id and every ancestor in the bank.
func rtpcChain(bk *wwise.Bank, id uint32) ([]EngineRTPC, error) {
	var out []EngineRTPC
	for hops := 0; id != 0 && hops < 64; hops++ {
		rs, ok, err := bk.NodeRTPCs(id)
		if err != nil {
			return nil, err
		}
		if !ok {
			break
		}
		for _, r := range rs {
			e := EngineRTPC{
				RTPC:    rtpcNameByID[r.ID],
				RTPCID:  fmt.Sprintf("%08x", r.ID),
				Type:    r.Type,
				Param:   rtpcParamName(r.Param),
				Scaling: r.Scaling,
				On:      fmt.Sprintf("%08x", id),
			}
			for _, p := range r.Points {
				e.Points = append(e.Points, [3]float64{float64(p.X), float64(p.Y), float64(p.Interp)})
			}
			out = append(out, e)
		}
		parent, ok := bk.Parent(id)
		if !ok {
			break
		}
		id = parent
	}
	return out, nil
}
