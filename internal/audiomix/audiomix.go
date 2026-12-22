// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package audiomix exports the game's bus graph and what the player's Audio settings do to it,
// read from the installed game's Wwise init bank. Every Audio setting is a global game parameter
// (the exe's settings handlers, the Library's docs/research/audio-settings-mix.md, 2026-12-07):
// the seven volume sliders send slider/10, Dynamic Range sends 1 for Compressed Mode and 0 for
// Dynamic Mode. The init bank binds those parameters as RTPC curves on its buses: the sliders as
// linear faders, dynamic_range as the master buses' BypassFX1 (the master compressor) and a few
// bus trims. The manifest lists every bus (parent, own dB, effect slots) with its bindings to
// those parameters, and each parameter's default from the bank's STMG chunk; the viewer walks a
// sound's output bus up to the master and multiplies what each binding gives.
package audiomix

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

// ManifestName is the mix manifest's file in the sound folder.
const ManifestName = "mix.json"

// ManifestVersion is the manifest's format version; an older one is stale and the build runs
// again. 2: buses read by (type, id), so every zone reverb aux bus is listed (each shares its id
// with its FX share set), and each effect slot's plugin id. 3: each bus's state offsets.
const ManifestVersion = 3

// Setting is one player Audio setting and the game parameter it sets (the exe's settings handlers,
// the Library's audio-settings-mix.md). Speaker type sets AudioOptions_Mix_BuiltInSpeakerEQ, which
// no bank binds (engine side, OPEN): it is listed for completeness and drives nothing here.
type Setting struct {
	Key   string // the game's settings key (spec_control_*)
	Param string // the game parameter's name (its id is the FNV-1 of the lowercase name)
}

// Settings are the Audio settings whose parameters the manifest exports, in menu order.
var Settings = []Setting{
	{"spec_control_master_volume", "audiooptions_master_volume"},
	{"spec_control_music_volume", "audiooptions_music_volume"},
	{"spec_control_dialog_volume", "audiooptions_vo_volume"},
	{"spec_control_sfx_volume", "audiooptions_sfx_volume"},
	{"spec_control_hit_detection_volume", "audiooptions_hitdetection_volume"},
	{"spec_control_ambience_volume", "audiooptions_ambience_volume"},
	{"spec_control_menu_music_volume", "audiooptions_menumusic_volume"},
	{"spec_control_dynamic_range", "dynamic_range"},
	{"spec_control_speaker_type", "audiooptions_mix_builtinspeakereq"},
}

// Manifest is the mix manifest.
type Manifest struct {
	Version int     `json:"version"`
	Params  []Param `json:"params"`
	Buses   []Bus   `json:"buses"`
}

// Param is one setting's game parameter: its name, id, settings key and the init bank's default
// (HasDefault false when the STMG chunk does not list it, as for the speaker EQ).
type Param struct {
	Name       string  `json:"name"`
	ID         string  `json:"id"`
	Setting    string  `json:"setting"`
	Default    float64 `json:"default"`
	HasDefault bool    `json:"hasDefault"`
}

// Bus is one bus of the graph: its parent (empty on a master bus), its own dB toward the parent
// (Volume + BusVolume + MakeUpGain + OutputBusVolume, already inside every take's busDb), its
// effect slots and its bindings to the settings' parameters.
type Bus struct {
	ID       string    `json:"id"`
	Parent   string    `json:"parent,omitempty"`
	VolumeDB float64   `json:"volumeDb"`
	IsMaster bool      `json:"isMaster,omitempty"`
	Aux      bool      `json:"aux,omitempty"`
	FX       []FX      `json:"fx,omitempty"`
	RTPCs    []Binding `json:"rtpcs,omitempty"`
	// States are the values the bus's state chunk lets each state of a group set (the bank's State
	// objects). The viewer applies the live ones (web liveStates.ts, the one live table: a
	// state depends on the match and the view, so none is folded into a take's busDb).
	States []State `json:"states,omitempty"`
}

// State is one property value a state of a group sets on a bus (wwise.StateOffset): property ids in
// the AkRTPC_ParameterID space (0x05 BusVolume, 0x0e MuteRatio, 0x2b OutputBusVolume, ...).
type State struct {
	Group      string  `json:"group"`
	State      string  `json:"state"`
	Property   string  `json:"property"`
	PropertyID int     `json:"propertyId"`
	Value      float64 `json:"value"`
}

// FX is one effect slot of a bus (the master buses' slot 1 is the compressor share set 480f6a5a;
// a zone reverb aux bus's slot 0 its namesake share set, plugin 007f0003, the Wwise Convolution
// Reverb) and the effect's plugin id (empty when no bank read holds the effect).
type FX struct {
	Index  int    `json:"index"`
	ID     string `json:"id"`
	Plugin string `json:"plugin,omitempty"`
}

// Binding is one RTPC curve of a bus driven by a setting's parameter: the property it drives
// (volume, bus_volume, or bypass_fx1 for RTPC parameter 0x1e, INFERRED from Wwise's parameter list), the
// curve's scaling (2: dB, read by the viewer's wwiseMath.dbCurveGain: 1 + y below 0, 1 / (1 - y)
// from 0 up, exe 0x1419b1440) and accumulation. The sliders (sfx, vo, ambience, music, hit
// detection, menu music) drive Volume (0x00); the master slider and the 13 dynamic_range trims drive
// BusVolume (0x05). Points are [x, y, interpolation].
type Binding struct {
	Param      string       `json:"param"`
	ParamID    string       `json:"paramId"`
	Property   string       `json:"property"`
	PropertyID int          `json:"propertyId"`
	Scaling    uint8        `json:"scaling"`
	Accum      uint8        `json:"accum"`
	Points     [][3]float64 `json:"points"`
}

// propertyName names a bus RTPC's property: the node names (volume, lfe, ...), and 30
// (AkRTPC_BypassFX1, INFERRED from Wwise's parameter list: boolean accumulation, constant curve,
// and the master bus's one effect sits in slot 1).
func propertyName(p int) string {
	switch p {
	case 5:
		return "bus_volume" // AkRTPC_BusVolume: the bus fader the sliders and the trims drive
	case 30:
		return "bypass_fx1"
	}
	return rtpcParamName(p)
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
		return nil, fmt.Errorf("audiomix: %s: %w", ManifestName, err)
	}
	return &m, nil
}

func writeManifest(dir string, m *Manifest) error {
	raw, err := json.MarshalIndent(m, "", " ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, ManifestName), raw, 0o644)
}
