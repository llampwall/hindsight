// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package ambience

// forge.go reads a Forge map variant's Ambient Sound override and the Forge globals' ambient
// catalog it names, so a Forge map plays the bed its variant picks instead of the canvas's.
//
// The variant (map.mvar, Bond compact binary): DefinitionProperties (root[1]) field 41 is the
// AmbientSoundProperties struct. Its fields, CONFIRMED on Origin, Fortress, Vacancy, Solitude and
// Lattice with `libtool mvar census` (and the field names from `libtool exe bond`):
//
//	.0  Base Air Sound, a name StringID      (Origin e030798e "Spire Collector Room")
//	.1  Base Air Sweetener, a name StringID  (Origin 5f6166f0 "<none>")
//	.2  Reverb Environment, a name StringID  (Origin 8f0ce31d "Exterior Open")
//	.3  Mix State, a name StringID           (Origin 2e676d20 "<none>")
//	.5  m_overrideAmbientSounds, 1 when the variant overrides the canvas
//
// The names are looked up in `forg 00000051` (any/globals/globals-rtx-new.module), struct "Forge
// Ambient Sounds": four tag blocks at root +0x4dc (Base Air Sounds), +0x4f0 (Base Air Sweetener
// Sounds), +0x504 (Reverb Environments) and +0x51c (Mix States), the mix state group StringID at
// +0x518 between them. The offsets follow the Z-15 forg.xml order back from the mix state group
// (+0x518, `libtool tag 00000051 -grep "Forge Ambient"`), INFERRED from that order and CONFIRMED
// by the gamefiles test reading Spire Collector Room -> lsnd d31abc09. Each sound and reverb entry
// is 0x20 bytes: the tag reference at +0x00 (`lsnd` or `snde`), the name StringID at +0x1c. Entry
// [0] of both sound blocks ("<default>", "<none>") names no sound: "<default>" keeps the canvas
// bed, "<none>" adds nothing.
//
// The rule (one for every Forge variant): with the override flag set, the Base Air pick's loop
// REPLACES every canvas zone loop (INFERRED: replace, not add), the sweetener's loop plays as a
// second layer everywhere, and the reverb pick is every zone's reverb. A pick naming no sound
// keeps what the canvas has. The mix state is exported (MixState) and applies nothing: its effect
// on the group 20b7dd8f is not decoded.

import (
	"encoding/binary"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"

	"github.com/llampwall/infinite-theater-3d/internal/announcer"
	"github.com/llampwall/infinite-theater-3d/internal/soundtags"
)

const (
	forgeGlobalsID        = 0x00000051
	forgeOffBaseAir       = 0x4dc
	forgeOffSweetener     = 0x4f0
	forgeOffReverbs       = 0x504
	forgeAmbientEntry     = 0x20
	forgeAmbientEntryName = 0x1c
	forgeAmbientEntryRef  = 0x08

	mvarDefinition     = 1
	mvarAmbientSound   = 41
	ambientBaseAir     = 0
	ambientSweetener   = 1
	ambientReverb      = 2
	ambientMixState    = 3
	ambientOverrideSet = 5
)

// ForgeAmbience is the Forge globals' ambient catalog as the build extracted it: each pick's name
// StringID (8 hex digits) to the loop id (a key of Loops) or the sound environment id (a key of
// ReverbFiles). A name whose entry names no sound, or whose sound could not be extracted, is
// absent.
type ForgeAmbience struct {
	BaseAir     map[string]string `json:"baseAir"`
	Sweeteners  map[string]string `json:"sweeteners"`
	Reverbs     map[string]string `json:"reverbs"`
	Loops       map[string][]Take `json:"loops"`
	ReverbFiles map[string]Reverb `json:"reverbFiles"`
	// FXObjects maps a Forge object type (its food GlobalID, 8 hex) to the looping sound its effect
	// starts (a key of Loops), FXFalloffs each such loop's falloff (forge_fx.go, version 10).
	FXObjects  map[string]string            `json:"fxObjects,omitempty"`
	FXFalloffs map[string]soundtags.Falloff `json:"fxFalloffs,omitempty"`
}

// AmbientOverride is a map variant's Ambient Sound struct (root[1] field 41). On is the
// override flag; the picks are name StringIDs (0 when absent).
type AmbientOverride struct {
	On                                   bool
	BaseAir, Sweetener, Reverb, MixState uint32
}

// ReadAmbientOverride reads a map variant's Ambient Sound struct; the zero value when the variant
// carries none.
func ReadAmbientOverride(mvar []byte) (AmbientOverride, error) {
	root, err := mapvar.DecodeRoot(mvar)
	if err != nil {
		return AmbientOverride{}, fmt.Errorf("ambience: map variant: %w", err)
	}
	hdr, ok := root.Field(mvarDefinition)
	if !ok {
		return AmbientOverride{}, nil
	}
	amb, ok := hdr.Field(mvarAmbientSound)
	if !ok {
		return AmbientOverride{}, nil
	}
	if len(amb.Fields) == 0 && len(amb.Items) > 0 {
		amb = amb.Items[0]
	}
	var o AmbientOverride
	if f, ok := amb.Field(ambientOverrideSet); ok {
		o.On = valueUint(f) != 0
	}
	pick := func(id uint16) uint32 {
		f, ok := amb.Field(id)
		if !ok {
			return 0
		}
		// A StringId may be stored wrapped in a one-field struct.
		if w, ok := f.Field(0); ok && len(f.Fields) == 1 {
			f = w
		}
		return uint32(valueUint(f))
	}
	o.BaseAir, o.Sweetener, o.Reverb, o.MixState = pick(ambientBaseAir), pick(ambientSweetener), pick(ambientReverb), pick(ambientMixState)
	return o, nil
}

// valueUint reads an integer Bond value, signed or unsigned, as its 64-bit pattern.
func valueUint(v mapvar.Value) uint64 {
	if v.Uint != 0 {
		return v.Uint
	}
	return uint64(v.Int)
}

// forgeEntries reads one of forg 0x51's ambient blocks at root offset off: each entry's name
// StringID and the tag it references (group want), in entry order; an entry naming no tag of that
// group has id 0. The reference's GlobalID is at +0x08 of the entry (the 28-byte tag reference
// at +0x00); its group is checked against the module index (groupOf).
func forgeEntries(t *announcer.Tag, off int, want string, groupOf func(uint32) (string, bool)) ([][2]uint32, error) {
	root := -1
	for _, s := range t.Structs {
		if s.FieldBlock == -1 && s.Target >= 0 {
			root = s.Target
			break
		}
	}
	if root < 0 {
		return nil, fmt.Errorf("ambience: forg without a root record")
	}
	blk := -1
	for _, s := range t.Structs {
		if s.FieldBlock == root && s.FieldOffset == off && s.Type == structTagBlock {
			blk = s.Target
			break
		}
	}
	if blk < 0 || blk >= len(t.Blocks) {
		return nil, nil
	}
	data := t.Block(blk)
	if len(data)%forgeAmbientEntry != 0 {
		return nil, fmt.Errorf("ambience: forg block at +%#x of %d bytes", off, len(data))
	}
	n := len(data) / forgeAmbientEntry
	out := make([][2]uint32, n)
	for k := range n {
		out[k][0] = binary.LittleEndian.Uint32(data[k*forgeAmbientEntry+forgeAmbientEntryName:])
	}
	for k := range n {
		id := binary.LittleEndian.Uint32(data[k*forgeAmbientEntry+forgeAmbientEntryRef:])
		if id == 0 || id == 0xffffffff {
			continue
		}
		if g, ok := groupOf(id); ok && g == want {
			out[k][1] = id
		}
	}
	return out, nil
}

// readForgeCatalog extracts the Forge ambient catalog once per build from the globals modules
// (any and pc globals-rtx-new: forg 0x51, the catalog's lsnd and snde tags and their banks, `libtool
// where`). A map's own module index is not used: its GlobalID 0x51 can be another group's tag. It
// returns nil when the install has no forg 0x51.
func (b *builder) readForgeCatalog() (*ForgeAmbience, error) {
	var paths []string
	for _, v := range []string{"any", "pc"} {
		p := filepath.Join(b.root, v, "globals", "globals-rtx-new.module")
		if _, err := os.Stat(p); err == nil {
			paths = append(paths, p)
		}
	}
	if len(paths) == 0 {
		return nil, nil
	}
	ix, err := himap.NewModuleIndex(paths...)
	if err != nil {
		return nil, err
	}
	defer func() {
		if err := ix.Close(); err != nil {
			slog.Warn("ambience: closing globals index", "err", err)
		}
	}()
	if g, _, ok := ix.Lookup(forgeGlobalsID); !ok || g != "forg" {
		return nil, nil
	}
	prev := b.buses
	b.buses = soundtags.NewMedia(ix, b.root).BusObject
	defer func() { b.buses = prev }()
	cat, err := b.forgeCatalog(ix)
	if err != nil || cat == nil {
		return cat, err
	}
	if err := b.readForgeFX(cat); err != nil {
		if errors.As(err, new(writeFailure)) {
			return nil, err
		}
		slog.Warn("ambience: forge fx loops skipped", "err", err)
	}
	return cat, nil
}

// forgeCatalog reads forg 0x51's ambient blocks from tags and extracts every loop and reverb they
// name. Loops go through loopTakes, the canvas bed's own path, so their levels are the same
// EventMediaMix chain sum.
func (b *builder) forgeCatalog(tags *himap.ModuleIndex) (*ForgeAmbience, error) {
	groupOf := func(id uint32) (string, bool) {
		g, _, ok := tags.Lookup(id)
		return g, ok
	}
	raw, err := tags.Extract(forgeGlobalsID)
	if err != nil {
		return nil, nil
	}
	t, err := announcer.ParseTag(raw)
	if err != nil {
		return nil, fmt.Errorf("forg %08x: %w", forgeGlobalsID, err)
	}
	cat := &ForgeAmbience{BaseAir: map[string]string{}, Sweeteners: map[string]string{}, Reverbs: map[string]string{},
		Loops: map[string][]Take{}, ReverbFiles: map[string]Reverb{}}
	for _, blk := range []struct {
		off  int
		into map[string]string
	}{{forgeOffBaseAir, cat.BaseAir}, {forgeOffSweetener, cat.Sweeteners}} {
		entries, err := forgeEntries(t, blk.off, groupLoop, groupOf)
		if err != nil {
			return nil, err
		}
		for _, e := range entries {
			if e[1] == 0 {
				continue
			}
			id := fmt.Sprintf("%08x", e[1])
			if _, ok := cat.Loops[id]; !ok {
				takes, reason, err := b.loopTakes(tags, e[1])
				if err != nil {
					if errors.As(err, new(writeFailure)) {
						return nil, err
					}
					slog.Warn("ambience: forge loop skipped", "loop", id, "err", err)
					continue
				}
				if reason != "" {
					continue
				}
				cat.Loops[id] = takes
			}
			blk.into[fmt.Sprintf("%08x", e[0])] = id
		}
	}
	envs, err := forgeEntries(t, forgeOffReverbs, groupEnv, groupOf)
	if err != nil {
		return nil, err
	}
	for _, e := range envs {
		if e[1] == 0 {
			continue
		}
		id := fmt.Sprintf("%08x", e[1])
		if _, ok := cat.ReverbFiles[id]; !ok {
			rv, err := b.reverb(tags, e[1])
			if err != nil {
				if errors.As(err, new(writeFailure)) {
					return nil, err
				}
				slog.Warn("ambience: forge reverb skipped", "env", id, "err", err)
				continue
			}
			cat.ReverbFiles[id] = rv
		}
		cat.Reverbs[fmt.Sprintf("%08x", e[0])] = id
	}
	return cat, nil
}

// applyForge applies a variant's Ambient Sound override to a map's layout: the Base Air pick's
// loop replaces every zone loop and the fallback, the sweetener's loop is the layout's Sweetener,
// and the reverb pick is every zone's reverb and the fallback reverb. A pick the catalog does not
// name keeps the canvas's; a variant without the flag, or a manifest without a catalog, changes
// nothing.
func applyForge(lay Layout, cat *ForgeAmbience, o AmbientOverride) Layout {
	lay.MixState = ""
	if !o.On || cat == nil {
		return lay
	}
	if o.MixState != 0 {
		lay.MixState = fmt.Sprintf("%08x", o.MixState)
	}
	addLoop := func(loop string) bool {
		takes := cat.Loops[loop]
		if len(takes) == 0 {
			return false
		}
		lay.Files[loop] = takes[0].File
		lay.Gains[loop] = takes[0].GainDB
		if takes[0].BusDB != nil {
			lay.Buses[loop] = *takes[0].BusDB
		}
		if takes[0].Bus != "" {
			lay.BusIDs[loop] = takes[0].Bus
		}
		if takes[0].ReverbDB != nil {
			if lay.Sends == nil {
				lay.Sends = map[string]float64{}
			}
			lay.Sends[loop] = *takes[0].ReverbDB
		}
		return true
	}
	zones := append([]Shape(nil), lay.Zones...)
	if loop, ok := cat.BaseAir[fmt.Sprintf("%08x", o.BaseAir)]; ok && addLoop(loop) {
		lay.Fallback = loop
		for i := range zones {
			if zones[i].Loop != "" {
				zones[i].Loop = loop
			}
		}
		// Only the replacing loop is played now; drop the canvas loops from what is served.
		for l := range lay.Files {
			if l != loop {
				delete(lay.Files, l)
				delete(lay.Gains, l)
				delete(lay.Buses, l)
				delete(lay.BusIDs, l)
				delete(lay.Sends, l)
			}
		}
	}
	if loop, ok := cat.Sweeteners[fmt.Sprintf("%08x", o.Sweetener)]; ok && addLoop(loop) {
		lay.Sweetener = loop
	}
	if env, ok := cat.Reverbs[fmt.Sprintf("%08x", o.Reverb)]; ok {
		if rv, ok := cat.ReverbFiles[env]; ok {
			reverbs := map[string]Reverb{env: rv}
			lay.Reverbs = reverbs
			lay.FallbackReverb = env
			for i := range zones {
				zones[i].Reverb = env
			}
		}
	}
	lay.Zones = zones
	return lay
}
