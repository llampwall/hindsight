// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package footstepsounds extracts the Spartan's foot and movement sounds from the user's game
// install. The tags are known in advance (tags.go); the build follows each tag's third-person
// event to its media, writes every media as an Ogg Vorbis take (repacked without decoding,
// internal/wwvorbis) and a manifest the viewer reads: per surface and action, the takes, plus
// the movement sounds. Nothing is committed to the repo: the files land in the data directory's
// sound folder, next to the reloads' and the announcer's.
package footstepsounds

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"

	"github.com/llampwall/infinite-theater-3d/internal/soundtags"
	"github.com/llampwall/infinite-theater-3d/internal/wwise"
)

// ManifestName is the file the viewer reads to learn which foot step sounds were extracted.
const ManifestName = "footsteps.json"

// ManifestVersion is the manifest's format version; a manifest of an older version is stale and
// the extraction runs again. 6: the Shock Rifle's shot, read from its looping sound (shots.go).
// 7: the Sidekick's, Plasma Pistol's, Ravager's and Mutilator's, from their first fire mode.
// 8: the projectiles' flybys (flybys.go).
// 9: the flybys' exit sounds and projectile speeds (flybys.go).
// 10: the sounds' maximum radius, snd! +0x1c.
// 11: the takes' bus path to the master bus (busDb).
// 12: the grenade throw's armor foley (throw_grenade frames 0, 3 and 18, tags.go).
// 13: the slide's first-person takes (FeetFirstPerson, MovementFirstPerson) and every sound's
// start delays (Footstep.Delays, Take.DelayMs).
// 14: the Sidekick's, Plasma Pistol's, Ravager's and Mutilator's charged/alternate shot
// (ShotsCharged, ShotsChargedFirstPerson).
// 15: an automatic weapon's looping fire sound split by its own node tree into the per-shot
// grain layers (Shots, as before) and the burst-end tail layers (ShotsTail), instead of
// flattening the loop's whole Start event into one mixed layer (shots.go's loopFireSplit).
// 16: a held-beam weapon's looping fire sound (the Sentinel Beam), told apart from the automatic
// rifles' per-shot grain/tail shape by the Wwise Loop Count of its own Start event branches
// (wwise.Bank.LoopCount, shots_loop.go's splitHeldLoop): Shots carries the Loop flag and the
// layers to hold for the burst's duration, ShotsTail the Stop event's own one-shot cue.
// 17: a layer that is a switch container on acoustic_space_type (every weapon's first-person shot
// tail) keeps its branches by switch value (Footstep.Spaces) instead of one merged pool.
// 18: a first-person event's layers carry their RTPC curves (Footstep.RTPCs): the Bandit's click
// layer follows weapon_clipcount.
// 19: every take's output bus id (Take.Bus), where the viewer starts the Audio settings' bus walk
// (internal/audiomix).
// 20: a take's reverbDb only when its chain effectively uses the game-defined aux sends
// (wwise.Bank.GameAuxOf: nearest override, else the root); absent, the take is dry.
// 21: the grenade throw foley's first-person takes (MovementFirstPerson throw_foley_*), the
// thrower's own event, which the followed player hears instead of the world's.
// 22: every shot's Sound Tails (shots_stai.go): ShotsStai / ShotsChargedStai name, per weapon,
// the tail sound of each stai index, StaiTails / StaiTailsFirstPerson hold them; and a rebuild
// keeps the charged shots' and the flybys' takes (removeStaleTakes deleted them).
// 23: every take's gainDb includes the game's loudness normalization (normalizeDb), the akd gain
// its chain's effective normalize flag turns on (CONFIRMED from the exe for every voice).
// 24: every falloff's game aux send curve (gameAux) and a non-dB scaling (volumeScaling,
// gameAuxScaling); a scaling-0 dry curve is no longer dropped (soundtags.FalloffOf).
// 25: every take's positioning (Take.Pos, Manifest.Positionings: 3D spatialization, panner, 2D pan).
// 26: the steps' and landings' first-person events (FeetFirstPerson walk/run/sprint/shuffle/land/
// landhard, MovementFirstPerson land/landhard/jumpup), which the followed player hears instead of
// the world's three layers.
// 27: the steps' and movement sounds' third-person layers carry their RTPC curves (Footstep.RTPCs):
// team_allegiance, Occlusion and height_above_listener pick which of a step's world layers the game
// plays (the default run's three layers sound one at a time).
// 28: StaiTailsFirstPersonEmpty, the tails whose first-person event plays nothing (the shooter's
// own shot then plays no tail, where it played the world tail at distance zero).
// 29: a looping fire sound's first-person per-shot layers hold only their per-shot media
// (shots_loop.go's loopPerShotMedia): the Needler's no longer draws its 3.8 s takes or its
// release takes as a grain.
// 30: Charges, the sound a charge weapon makes while its trigger is held (charges.go).
// 31: ProjectileLoops, the looping sounds a weapon's or a grenade's projectile attaches for its
// flight (projloops.go), with their filtered falloffs, distance curves and lsnd max radius.
const ManifestVersion = 31

// rtpcNames labels the RTPC ids a layer is known to carry (FNV-1 of the lowercase name): the Bandit
// click's weapon_clipcount, and the gates on a step's world layers (`libtool sound a25b3e34 -tree`,
// `sound -who-plays -props 13ffa253`): team_allegiance d4d4bef6, occlusion 0af62540 (the bank
// prints it "Occlusion"), height_above_listener 006c582d.
var rtpcNames = map[uint32]string{
	wwise.NameID("weapon_clipcount"):      "weapon_clipcount",
	wwise.NameID("team_allegiance"):       "team_allegiance",
	wwise.NameID("occlusion"):             "occlusion",
	wwise.NameID("height_above_listener"): "height_above_listener",
}

// takeFile is the name of every take file a manifest lists: foot_<media id, 8 hex digits>.ogg.
// A rebuild removes the ones its manifest no longer lists, and no other file.
var takeFile = regexp.MustCompile(`^foot_[0-9a-f]{8}\.ogg$`)

// takeName is the file name of a media's take.
func takeName(mediaID uint32) string { return fmt.Sprintf("foot_%08x.ogg", mediaID) }

// Manifest lists the extracted sounds.
type Manifest struct {
	Version int `json:"version"`
	// Feet maps a surface to its foot step sounds, action ("walk", "run", "sprint", "shuffle",
	// "slide", "land", "landhard") to the takes the game draws one of.
	Feet map[string]map[string]Footstep `json:"feet"`
	// Movement maps a movement sound ("land", "landhard", "slide_into", "slide_outof", "jumpup")
	// to its takes; the plain slide tag is left out on purpose (tags.go says why).
	Movement map[string]Footstep `json:"movement"`
	// FeetFirstPerson and MovementFirstPerson are Feet and Movement as the camera's own player
	// hears them: the sound tag's first-person event ("SFX Player Event Name"), heard in 2D (no
	// falloff), keyed like Feet and Movement. Only the slide (the surfaces' slide scrape and
	// slide_into, version 13) and the grenade throw foley (version 21) have them so far
	// (firstPersonActions in build.go); an absent entry plays the third-person one.
	FeetFirstPerson     map[string]map[string]Footstep `json:"feetFirstPerson,omitempty"`
	MovementFirstPerson map[string]Footstep            `json:"movementFirstPerson,omitempty"`
	// Shots maps a weapon key ("hinf_bandit") to the game's own shot of that weapon, as other
	// players hear it: its layers (near, mid and far, each a random draw of takes) with their
	// volumes and falloffs (version 3, shots.go). A weapon whose shot is not found keeps the
	// shipped sound.
	Shots map[string]Footstep `json:"shots,omitempty"`
	// ShotsFirstPerson maps a weapon key to the same shot as its shooter hears it: the sound
	// tag's first-person event, heard in 2D (no falloff), with its own takes and volumes
	// (version 4).
	ShotsFirstPerson map[string]Footstep `json:"shotsFirstPerson,omitempty"`
	// ShotsCharged and ShotsChargedFirstPerson are Shots and ShotsFirstPerson for a weapon's
	// charged or alternate fire (fire mode 1 of its tag's fire sounds table, shots.go modeShots),
	// keyed the same way. Absent for a weapon whose fire sounds table has no second mode, or
	// whose mode-1 sound does not read as a shot (version 14).
	ShotsCharged            map[string]Footstep `json:"shotsCharged,omitempty"`
	ShotsChargedFirstPerson map[string]Footstep `json:"shotsChargedFirstPerson,omitempty"`
	// ShotsTail maps an automatic weapon's key to the long "last round" sound its looping fire
	// sound plays once, read from the Start event's own node tree apart from the per-shot grain
	// takes in Shots (version 15, shots.go's loopFireSplit): the viewer plays it once when a fire
	// burst ends (fireBurstSound.ts), never per shot. Absent for a weapon whose fire is not a
	// grain/tail-split looping sound.
	ShotsTail map[string]Footstep `json:"shotsTail,omitempty"`
	// ShotsStai maps a weapon key to its fire sound's Sound Tails (version 22, shots_stai.go): stai
	// entry index ("0".."9", the LISTENER's weapon environment, the zone's snde +0x18) to a key of
	// StaiTails. The engine starts the picked tail with the shot, at its emitter, as one more
	// sound. ShotsChargedStai is the same for the charged/alternate fire (ShotsCharged). Absent
	// for a weapon whose fire sound names no stai of one-shot tails.
	ShotsStai        map[string]map[string]string `json:"shotsStai,omitempty"`
	ShotsChargedStai map[string]map[string]string `json:"shotsChargedStai,omitempty"`
	// StaiTails maps a tail sound (its snd! id, 8 hex digits) to its takes as other players hear
	// it, StaiTailsFirstPerson to its first-person event's (the tail of the shooter's own shot
	// plays in the same player context); absent when the tail has no first-person event.
	StaiTails            map[string]Footstep `json:"staiTails,omitempty"`
	StaiTailsFirstPerson map[string]Footstep `json:"staiTailsFirstPerson,omitempty"`
	// StaiTailsFirstPersonEmpty lists the tails whose tag names a first-person event that reaches
	// no media (version 28): the game plays nothing for the shooter's own shot, so neither does the
	// viewer (the BR75's five tails; `libtool sound -event e33301cc`: no actions).
	StaiTailsFirstPersonEmpty []string `json:"staiTailsFirstPersonEmpty,omitempty"`
	// Charges maps a weapon key to the sound it makes while its trigger charges and stays charged
	// (version 30, charges.go). Absent for a weapon that attaches none.
	Charges map[string]ChargeSound `json:"charges,omitempty"`
	// Flybys maps a weapon key to the sound its projectile makes passing near the listener (its
	// flyby tag's enter sound, version 8, flybys.go), with its volumes and falloffs.
	Flybys map[string]Footstep `json:"flybys,omitempty"`
	// FlybyExits maps a weapon key to the sound its projectile makes leaving the listener's
	// vicinity (its flyby tag's exit sound, version 9, flybys.go), with its volumes and falloffs;
	// absent for a weapon whose flyby holds no exit sound.
	FlybyExits map[string]Footstep `json:"flybyExits,omitempty"`
	// FlybySpeeds maps a weapon key to its projectile's initial velocity in world units a second
	// (the proj tag's, version 9, flybys.go): the round's travel time to a point is the distance
	// over this speed. Absent when the projectile's speed is not readable.
	FlybySpeeds map[string]float32 `json:"flybySpeeds,omitempty"`
	// ProjectileLoops maps a weapon key (its barrel projectile's) or a grenade type
	// (GrenadeLoopKey, "grenade_<rank>") to the looping sounds its projectile attaches, each
	// played on the projectile from its launch to its end (version 31, projloops.go).
	ProjectileLoops map[string][]ProjectileLoop `json:"projectileLoops,omitempty"`
	// Intro is the whole multiplayer theme the replay's intro plays the rise of, with its own ring-out
	// (version 5, intro.go); absent when the install lacks it.
	Intro *Take `json:"intro,omitempty"`
	// Falloffs maps an attenuation id (8 hex digits) a take names to its distance falloff
	// (version 3).
	Falloffs map[string]soundtags.Falloff `json:"falloffs,omitempty"`
	// Positionings maps the node a take's positioning comes from (8 hex digits, Take.Pos) to that
	// positioning, shared by every take whose chain inherits it (version 25).
	Positionings map[string]Positioning `json:"positionings,omitempty"`
}

// Positioning is a chain's positioning (wwise.Positioning): spatial is the 3D spatialization
// ("none", "position", "position_orientation"), panner the 2D panner ("direct", "balance_fade",
// "steering"), panLR/panFR its 2D pan (-100..100), blend the 3D/2D blend percent when the node sets
// one.
type Positioning struct {
	Spatial string   `json:"spatial"`
	Panner  string   `json:"panner"`
	PanLR   float64  `json:"panLR,omitempty"`
	PanFR   float64  `json:"panFR,omitempty"`
	Blend   *float64 `json:"blend,omitempty"`
}

// Footstep is the set of takes one sound draws from.
type Footstep struct {
	Takes []Take `json:"takes"`
	// Layers groups the takes (indexes into Takes) by what the game plays together: one take of
	// every layer sounds at once (a run step is three: the foot and two gear layers). Absent
	// before version 3, read then as one layer of every take.
	Layers [][]int `json:"layers,omitempty"`
	// MaxRadius is the game's own cap on this sound's hearing distance, in world units (the
	// one-shot sound tag's `snd!` +0x1c, soundtags.MaxRadius): beyond it the sound is not heard
	// at all, whatever the falloff says. Absent for a looping sound (`lsnd`) or when the game
	// sets no cap (version 10).
	MaxRadius float32 `json:"maxRadius,omitempty"`
	// Delays is each layer's start after the event posts, in ms, parallel to Layers: the DelayTime
	// of the Play action that reaches it (the slide scrape's two layers start 250 ms in). Absent
	// when every layer starts at once (version 13).
	Delays []int `json:"delays,omitempty"`
	// Loop marks a HELD BEAM's own layers (the Sentinel Beam's Shots entry, version 16,
	// shots_loop.go's splitHeldLoop): every layer's own Wwise container loops infinitely
	// (wwise.Bank.LoopCount == 0), so the viewer starts one take per layer looping at the burst's
	// first shot and stops them at its end, instead of drawing one take per shot. Absent (false)
	// for every other entry, including an automatic rifle's per-shot grain layers, which read
	// Loop Count 1 (a single play) on the same field.
	Loop bool `json:"loop,omitempty"`
	// Spaces is parallel to Layers: for a layer that is a switch container on acoustic_space_type
	// (wwise.SpaceSwitch, version 17), its branches by switch value; nil for every other layer.
	// The game sets the value from the acoustic zone the sound plays in, so the viewer draws the
	// layer's take from the zone's branch only (acousticSpace.ts), never from the whole layer.
	// Absent when no layer is one.
	Spaces []*SpaceLayer `json:"spaces,omitempty"`
	// RTPCs, parallel to Layers, are each first-person layer's RTPC curves, and (version 27) each
	// foot and movement sound's third-person layer's: its node's and its ancestors'
	// (wwise.Bank.RTPCChain, version 18); nil when no layer carries one.
	RTPCs [][]wwise.CurveRTPC `json:"rtpcs,omitempty"`
}

// SpaceLayer is one acoustic_space_type switch layer: Default is the value Wwise plays when
// nothing sets the switch (8 hex digits), Branches each value list's takes.
type SpaceLayer struct {
	Default  string        `json:"default"`
	Branches []SpaceBranch `json:"branches"`
}

// SpaceBranch is one branch of a SpaceLayer: the switch values (8 hex digits, the Wwise FNV-1 of
// the value's lowercase name) that select it, and its takes (indexes into Footstep.Takes).
type SpaceBranch struct {
	Values []string `json:"values"`
	Takes  []int    `json:"takes"`
}

// Take is one extracted media.
type Take struct {
	File       string `json:"file"`
	Media      uint32 `json:"media"`
	DurationMs int    `json:"durationMs"`
	// GainDB is the volume the game's mix hierarchy authors for the media (the sum of its node
	// chain's volumes), and Falloff the attenuation it plays with, a key of Manifest.Falloffs
	// ("" when none). Version 3.
	GainDB  float64 `json:"gainDb"`
	Falloff string  `json:"falloff,omitempty"`
	// NormalizeDB is the part of GainDB the game's loudness normalization adds for this take (its
	// `akd ` gain under its chain's effective normalize flag, wwise.AKDs.NormalizeDB); absent when
	// 0 (version 23).
	NormalizeDB float64 `json:"normalizeDb,omitempty"`
	// ReverbDB is the level, against the take's own, at which it feeds the zone reverb: the sum of
	// its node chain's game-defined auxiliary sends (version 5). Absent when the chain does not use
	// the game-defined aux sends (wwise.Bank.GameAuxOf): the take is dry (version 20).
	ReverbDB *float64 `json:"reverbDb,omitempty"`
	// BusDB is what the media's path to the master bus adds to GainDB (wwise.BusPath: the make-up
	// and output-bus gains of its node chain, then its output bus chain to the master), so that
	// GainDB + BusDB is the level the game's hierarchy sets for it at the master. Absent when the
	// path does not reach a master bus (version 11).
	BusDB *float64 `json:"busDb,omitempty"`
	// Bus is the media's output bus id (8 hex digits, wwise.BusPath.Bus): the first bus of its path,
	// whose parents the viewer walks in mix.json for the Audio settings. Absent when no node of the
	// chain names one (version 19).
	Bus string `json:"bus,omitempty"`
	// DelayMs is the media's own start after its layer's, in ms: the initial delays of its node
	// chain (wwise.MediaMix.InitialDelaySec). Absent when 0 (version 13).
	DelayMs int `json:"delayMs,omitempty"`
	// Pos is the node the media's chain takes its positioning from, a key of
	// Manifest.Positionings (version 25).
	Pos string `json:"pos,omitempty"`
}

// ManifestStatus reads the manifest in dir: built when it is there and readable, stale when its
// version is not ManifestVersion, older or newer.
func ManifestStatus(dir string) (built, stale bool) {
	raw, err := os.ReadFile(filepath.Join(dir, ManifestName))
	if err != nil {
		return false, false
	}
	var m struct {
		Version int `json:"version"`
	}
	if err := json.Unmarshal(raw, &m); err != nil {
		return false, false
	}
	return true, m.Version != ManifestVersion
}

// writeManifest writes the manifest into dir.
func writeManifest(dir string, m *Manifest) error {
	raw, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, ManifestName), raw, 0o644)
}

// removeStaleTakes deletes the regular files of dir named like a take that m does not list, and
// returns how many it deleted. Nothing else in dir is touched, and nothing below it.
func removeStaleTakes(dir string, m *Manifest) (int, error) {
	keep := map[string]bool{}
	for _, actions := range m.Feet {
		for _, f := range actions {
			for _, t := range f.Takes {
				keep[t.File] = true
			}
		}
	}
	for _, f := range m.Movement {
		for _, t := range f.Takes {
			keep[t.File] = true
		}
	}
	if m.Intro != nil {
		keep[m.Intro.File] = true
	}
	for _, actions := range m.FeetFirstPerson {
		for _, f := range actions {
			for _, t := range f.Takes {
				keep[t.File] = true
			}
		}
	}
	for _, f := range m.MovementFirstPerson {
		for _, t := range f.Takes {
			keep[t.File] = true
		}
	}
	for _, f := range m.ShotsFirstPerson {
		for _, t := range f.Takes {
			keep[t.File] = true
		}
	}
	for _, f := range m.Shots {
		for _, t := range f.Takes {
			keep[t.File] = true
		}
	}
	for _, set := range []map[string]Footstep{m.ShotsTail, m.ShotsCharged, m.ShotsChargedFirstPerson, m.StaiTails, m.StaiTailsFirstPerson, m.Flybys, m.FlybyExits} {
		for _, f := range set {
			for _, t := range f.Takes {
				keep[t.File] = true
			}
		}
	}
	for _, loops := range m.ProjectileLoops {
		for _, l := range loops {
			for _, t := range l.Sound.Takes {
				keep[t.File] = true
			}
		}
	}
	for _, c := range m.Charges {
		for _, f := range []*Footstep{&c.Start, &c.Stop, c.StartFirstPerson, c.StopFirstPerson} {
			if f == nil {
				continue
			}
			for _, t := range f.Takes {
				keep[t.File] = true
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
			return removed, fmt.Errorf("footstepsounds: remove stale take: %w", err)
		}
		removed++
	}
	return removed, nil
}
