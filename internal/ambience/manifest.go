// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package ambience extracts each multiplayer map's ambient beds ("room tones") from the user's
// game install. A map's level tag (`levl`) holds a palette of background sounds, one entry per
// acoustic zone of the map: each zone names a looping sound tag (`lsnd`) and a floor polygon with
// a height, the volume the zone occupies; the looping sound names a Wwise play event, and the
// event plays one long quad (4-channel) Wwise Vorbis loop authored to repeat end to end. The
// build writes, per map, every distinct loop the zones name as an Ogg Vorbis file (repacked
// without decoding, internal/wwvorbis) and a manifest the server reads; the loop of the zone with
// the largest volume is the map's fallback bed. Nothing is committed to the repo: the files land
// in the data directory's sound folder, next to the announcer's and the reloads'.
//
// The game plays the bed of the zone the listener stands in; the viewer switches beds by camera
// position using the zone shapes the manifest carries. The scenario point emitters (a separate
// table, level.go pointEmitters) play their loops at fixed positions (Bed.Emitters).
package ambience

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"

	"github.com/llampwall/infinite-theater-3d/internal/soundtags"
)

// ManifestName is the file the server reads to find a map's extracted bed.
const ManifestName = "ambience.json"

// ManifestVersion is the manifest's format version; a manifest of an older version is stale and
// the extraction runs again. 5: every take's bus path (busDb). 6: every zone shape's local
// priority and type flags. 7: every take's output bus id (bus). 8: the Forge ambient catalog
// (forge), which a Forge map variant's Ambient Sound override picks from (forge.go). 9: every
// take's gainDb includes the game's loudness normalization (normalizeDb). 10: the Forge catalog's
// placed-object looping sounds (forge.fxObjects, forge.fxFalloffs; forge_fx.go). 11: the placed
// FX emitter loops' gainDb includes their loudness normalization too (normalizeDb). 12: every
// take's zone reverb send (reverbDb), every falloff's game aux curve and non-dB scaling, and every
// reverb's aux bus return level (Reverb.ReturnDB). 13: readForgeFX's module search path includes
// common-rtx-new.module, so a Forge FX loop whose sbnk lives only there (Origin's 519d0a33) is no
// longer dropped. 14: every map's scenario point emitters (Bed.Emitters, Bed.Falloffs; level.go
// pointEmitters), their loops in Bed.Loops.
const ManifestVersion = 14

// takeFile is the name of every take file a manifest lists: ambience_<media id, 8 hex digits>.ogg.
// A rebuild removes the ones its manifest no longer lists, and no other file.
var takeFile = regexp.MustCompile(`^ambience_[0-9a-f]{8}\.ogg$`)

// takeName is the file name of a media's take.
func takeName(mediaID uint32) string { return fmt.Sprintf("ambience_%08x.ogg", mediaID) }

// reverbFile is the name of every impulse response a manifest lists: reverb_<sound environment
// tag id, 8 hex digits>.wav. A rebuild removes the ones its manifest no longer lists.
var reverbFile = regexp.MustCompile(`^reverb_[0-9a-f]{8}\.wav$`)

// reverbName is the file name of a sound environment's impulse response.
func reverbName(env uint32) string { return fmt.Sprintf("reverb_%08x.wav", env) }

// Manifest lists the extracted beds by map module key (e.g. "fo09_academy").
type Manifest struct {
	Version int            `json:"version"`
	Maps    map[string]Bed `json:"maps"`
	// Forge is the Forge globals' ambient catalog (forge.go), shared by every Forge map: a match's
	// map variant picks from it at serve time (VariantLayout). Absent when the build found none.
	Forge *ForgeAmbience `json:"forge,omitempty"`
}

// Bed is one map's ambient beds: the fallback looping sound (the loop of the zone with the
// largest volume), how many palette zones name a background sound and how many distinct ones
// they name, the takes the fallback's event plays, every extracted loop, and the shapes of the
// zones whose loop was extracted.
//
// Reverbs holds the impulse response of every sound environment the zones name, by environment
// tag id; FallbackReverb is the one of the largest zone that names one, used where no zone holds
// the listener.
type Bed struct {
	Loop           string            `json:"loop"`
	Zones          int               `json:"zones"`
	Beds           int               `json:"beds"`
	Takes          []Take            `json:"takes"`
	Loops          map[string][]Take `json:"loops"`
	Shapes         []Shape           `json:"shapes"`
	Reverbs        map[string]Reverb `json:"reverbs,omitempty"`
	FallbackReverb string            `json:"fallbackReverb,omitempty"`
	// Emitters are the map's scenario point emitters (level.go pointEmitters, root +0x1dc): each a
	// fixed position looping one of Loops; Falloffs each emitter loop's distance falloff (version 14).
	Emitters []Emitter                    `json:"emitters,omitempty"`
	Falloffs map[string]soundtags.Falloff `json:"falloffs,omitempty"`
}

// Reverb is one sound environment's synthesized impulse response (reverb.go): the WAV file, its
// length, and the wet level the game's share set applies to it.
type Reverb struct {
	File       string  `json:"file"`
	DurationMs int     `json:"durationMs"`
	WetDB      float64 `json:"wetDb"`
	// ReturnDB is the reverb's aux bus chain to the master bus, dB (envReverb.ReturnDB): the level
	// the return plays at, as BusDB is a take's; absent when the walk does not reach the master
	// (version 12).
	ReturnDB *float64 `json:"returnDb,omitempty"`
}

// Shape is one acoustic zone's floor polygon and volume: what the viewer tests the camera
// position against to pick a bed and a reverb. Loop is empty for a zone with no extracted loop
// (a reverb-only room); Reverb is empty for a zone with no extracted reverb.
//
// Priority is the zone's local priority (level.go, +0xf8) and Type its type flags (+0x0a); both
// are absent in a manifest older than version 6, and the viewer then ranks zones by size alone.
type Shape struct {
	Zone     int          `json:"zone"`
	Loop     string       `json:"loop"`
	Reverb   string       `json:"reverb,omitempty"`
	Floor    float64      `json:"floor"`
	Height   float64      `json:"height"`
	Points   [][2]float64 `json:"points"`
	Priority *int         `json:"priority,omitempty"`
	Type     *int         `json:"type,omitempty"`
}

// Layout is what the viewer needs to switch beds by camera position: the fallback loop (played
// where no zone holds the camera), the first take file of every extracted loop, and the zone
// shapes.
type Layout struct {
	Fallback string // loop id, a key of Files
	Files    map[string]string
	Gains    map[string]float64
	// Buses is each loop's bus path dB (Take.BusDB), for the loops whose path reaches the master.
	Buses map[string]float64
	// BusIDs is each loop's output bus id (Take.Bus), for the loops that name one: the viewer walks
	// it in mix.json for the Audio settings (the Ambience and Sound effects sliders).
	BusIDs map[string]string
	// Sends is each loop's zone reverb send (Take.ReverbDB), for the loops whose chain uses the
	// game-defined aux sends; a loop absent here is dry (version 12).
	Sends          map[string]float64
	Zones          []Shape
	Reverbs        map[string]Reverb
	FallbackReverb string
	// Sweetener is the loop (a key of Files) a Forge variant layers over the bed everywhere; empty
	// when none (forge.go).
	Sweetener string
	// MixState is a Forge variant's mix state pick (name StringID, 8 hex digits), exported only:
	// its effect is not decoded and nothing applies it.
	MixState string
	// Emitters are the variant's placed objects that play a looping sound at their position, and
	// Falloffs each emitter loop's distance falloff (forge_fx.go).
	Emitters []Emitter
	Falloffs map[string]soundtags.Falloff
}

// Take is one extracted media.
type Take struct {
	File       string  `json:"file"`
	Media      uint32  `json:"media"`
	DurationMs int     `json:"durationMs"`
	Channels   int     `json:"channels"`
	GainDB     float64 `json:"gainDb"`
	// NormalizeDB is the part of GainDB the game's loudness normalization adds for this take (its
	// `akd ` gain when its chain normalizes, wwise.LoudnessDB); already in GainDB, published so the
	// level can be traced (version 9). Absent when 0.
	NormalizeDB float64 `json:"normalizeDb,omitempty"`
	// BusDB is what the media's path to the master bus adds to GainDB (wwise.BusPath); absent when
	// the path does not reach a master bus (version 5).
	BusDB *float64 `json:"busDb,omitempty"`
	// ReverbDB is the take's zone reverb send (wwise.MediaMix.ReverbDB: the chain's summed game aux
	// send volume, dB) when its chain uses the game-defined aux sends; absent when dry (version 11).
	ReverbDB *float64 `json:"reverbDb,omitempty"`
	// Bus is the media's output bus id (8 hex digits, wwise.BusPath.Bus), where the viewer starts
	// the Audio settings' bus walk in mix.json; absent when no node names one (version 7).
	Bus string `json:"bus,omitempty"`
}

// ManifestStatus reads the manifest in dir: built when it is there and readable, stale when its
// version is not ManifestVersion, older or newer.
func ManifestStatus(dir string) (built, stale bool) {
	m, err := ReadManifest(dir)
	if err != nil {
		return false, false
	}
	return true, m.Version != ManifestVersion
}

// ReadManifest reads the manifest in dir.
func ReadManifest(dir string) (*Manifest, error) {
	raw, err := os.ReadFile(filepath.Join(dir, ManifestName))
	if err != nil {
		return nil, err
	}
	var m Manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, fmt.Errorf("ambience: %s: %w", ManifestName, err)
	}
	return &m, nil
}

// BedFile returns the file of a map's bed (its first take), false when the map has none.
func (m *Manifest) BedFile(mapKey string) (string, bool) {
	bed, ok := m.Maps[mapKey]
	if !ok || len(bed.Takes) == 0 || !takeFile.MatchString(bed.Takes[0].File) {
		return "", false
	}
	return bed.Takes[0].File, true
}

// Layout returns what the viewer needs to pick a bed by camera position for a map: the fallback
// loop, the first take file of every extracted loop, and the zone shapes. It is false when the
// map has no bed.
func (m *Manifest) Layout(mapKey string) (Layout, bool) {
	bed, ok := m.Maps[mapKey]
	if !ok || len(bed.Takes) == 0 {
		return Layout{}, false
	}
	files := map[string]string{}
	gains := map[string]float64{}
	buses := map[string]float64{}
	busIDs := map[string]string{}
	sends := map[string]float64{}
	busOf := func(loop string, t Take) {
		if t.BusDB != nil {
			buses[loop] = *t.BusDB
		}
		if t.Bus != "" {
			busIDs[loop] = t.Bus
		}
		if t.ReverbDB != nil {
			sends[loop] = *t.ReverbDB
		}
	}
	for loop, takes := range bed.Loops {
		if len(takes) == 0 {
			continue
		}
		files[loop] = takes[0].File
		gains[loop] = takes[0].GainDB
		busOf(loop, takes[0])
	}
	if _, ok := files[bed.Loop]; !ok {
		files[bed.Loop] = bed.Takes[0].File
		gains[bed.Loop] = bed.Takes[0].GainDB
		busOf(bed.Loop, bed.Takes[0])
	}
	lay := Layout{Fallback: bed.Loop, Files: files, Gains: gains, Buses: buses, BusIDs: busIDs, Sends: sends, Zones: bed.Shapes, Reverbs: bed.Reverbs, FallbackReverb: bed.FallbackReverb}
	// The map's scenario point emitters; a variant's placed FX emitters are appended after them
	// (applyForgeFX). Copies, so a variant never writes into the manifest.
	lay.Emitters = append([]Emitter(nil), bed.Emitters...)
	if len(bed.Falloffs) > 0 {
		lay.Falloffs = make(map[string]soundtags.Falloff, len(bed.Falloffs))
		for k, f := range bed.Falloffs {
			lay.Falloffs[k] = f
		}
	}
	return lay, true
}

// VariantLayout is Layout with a match's map variant applied: a Forge variant that sets its
// Ambient Sound override plays the catalog's picks (applyForge). Without a variant (mvar nil), or
// with one that does not decode (logged by the caller through err), it is the map's Layout.
func (m *Manifest) VariantLayout(mapKey string, mvar []byte) (Layout, bool, error) {
	lay, ok := m.Layout(mapKey)
	if !ok || mvar == nil {
		return lay, ok, nil
	}
	o, err := ReadAmbientOverride(mvar)
	if err != nil {
		return lay, true, err
	}
	lay = applyForge(lay, m.Forge, o)
	lay, err = applyForgeFX(lay, m.Forge, mvar)
	return lay, true, err
}

// writeManifest writes the manifest into dir.
func writeManifest(dir string, m *Manifest) error {
	raw, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, ManifestName), raw, 0o644)
}

// removeStaleTakes deletes the regular files of dir named like a take or an impulse response that
// m does not list, and returns how many it deleted. Nothing else in dir is touched, and nothing below it.
func removeStaleTakes(dir string, m *Manifest) (int, error) {
	keep := map[string]bool{}
	for _, bed := range m.Maps {
		for _, t := range bed.Takes {
			keep[t.File] = true
		}
		for _, takes := range bed.Loops {
			for _, t := range takes {
				keep[t.File] = true
			}
		}
		for _, r := range bed.Reverbs {
			keep[r.File] = true
		}
	}
	if m.Forge != nil {
		for _, takes := range m.Forge.Loops {
			for _, t := range takes {
				keep[t.File] = true
			}
		}
		for _, r := range m.Forge.ReverbFiles {
			keep[r.File] = true
		}
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0, err
	}
	removed := 0
	for _, e := range entries {
		if !e.Type().IsRegular() || !(takeFile.MatchString(e.Name()) || reverbFile.MatchString(e.Name())) || keep[e.Name()] {
			continue
		}
		if err := os.Remove(filepath.Join(dir, e.Name())); err != nil {
			return removed, fmt.Errorf("ambience: remove stale take: %w", err)
		}
		removed++
	}
	return removed, nil
}
