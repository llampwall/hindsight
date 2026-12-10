// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package ambience

// forge_fx.go: the looping sounds of placed Forge objects. A Forge object type (`food`) places an
// object tag whose attachments create effects (weapons.ForgeObjectAttachments, the game's own
// representation, model variant and always-on gate). An effect (`effe`) carries a "sounds" block
// (root +0x70, 0x6c-byte records, Z-15 effe.xml): three 28-byte tag references, onEffectStartSound
// +0x00, onEffectStartLoop +0x1c and onEffectEndSound +0x38, then the marker name at +0x54. Root
// size 0x88 and the block at +0x70 CONFIRMED on effe cb089439 (Forerunner Energy Spiral In,
// `libtool tag cb089439`: sounds[0]/onEffectStartLoop|0x1c = lsnd:9575e618, pad at +0x84).
//
// The rule, one for every Forge variant: every placed object whose type's always-on attachment
// effect starts a looping sound plays that loop at the object's position for the whole match
// (INFERRED: no film shows an FX object destroyed or toggled), in the modes that create the object.
// The build extracts each such loop once (the canvas bed's own path, loopTakes: EventMediaMix
// level with its loudness normalization, and bus path) with
// its attenuation (the event sounds' falloff with its LPF/HPF curves); the server adds the
// variant's placed emitters at serve time (VariantLayout). Their voices play into the loop's own
// output bus through the viewer's bus chain gain (replayAudio chainNode, chainGainBelowMaster over
// mix.json), so the sliders the init bank binds on that path apply: on Origin's loops the bus
// c760ca16 carries the audiooptions_ambience_volume fader (`libtool sound -rtpc 7666993d`).

import (
	"encoding/binary"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"

	"github.com/llampwall/infinite-theater-3d/internal/announcer"
	"github.com/llampwall/infinite-theater-3d/internal/mapmesh"
	"github.com/llampwall/infinite-theater-3d/internal/soundtags"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"
	"github.com/llampwall/infinite-theater-3d/internal/wwise"
)

const (
	effeOffSounds      = 0x70
	effeSoundEntry     = 0x6c
	effeSoundStartLoop = 0x1c
	tagRefGlobalID     = 0x08
)

// Emitter is one placed object's looping sound: the loop (a key of Layout.Files), the object's
// position (Halo axes, game units, himap.InstanceForge) and the mode keys whose matches do not
// create the object (mapmesh.ModesWithout; the server drops the emitter for those).
type Emitter struct {
	Object   int        `json:"object"`
	Loop     string     `json:"loop"`
	Position [3]float64 `json:"position"`
	AbsentIn []string   `json:"absentIn,omitempty"`
	// Scenario marks a map's scenario point emitter (level.go pointEmitters); Object is then its row
	// in the level's point emitter table, not a map variant object index.
	Scenario bool `json:"scenario,omitempty"`
}

// effectStartLoop is the looping sound an effect starts (its first sounds record naming an lsnd
// in onEffectStartLoop); 0 when it starts none.
func effectStartLoop(raw []byte) (uint32, error) {
	t, err := announcer.ParseTag(raw)
	if err != nil {
		return 0, err
	}
	data := rootBlock(t, effeOffSounds)
	if len(data) == 0 || len(data)%effeSoundEntry != 0 {
		return 0, nil
	}
	for k := 0; k < len(data)/effeSoundEntry; k++ {
		id := binary.LittleEndian.Uint32(data[k*effeSoundEntry+effeSoundStartLoop+tagRefGlobalID:])
		if id == 0 || id == 0xffffffff {
			continue
		}
		for _, d := range t.Deps {
			if d.Group == groupLoop && d.GlobalID == id {
				return id, nil
			}
		}
	}
	return 0, nil
}

// rootBlock is the data of the tag block at root offset off; nil when the tag has none there.
func rootBlock(t *announcer.Tag, off int) []byte {
	root := -1
	for _, s := range t.Structs {
		if s.FieldBlock == -1 && s.Target >= 0 {
			root = s.Target
			break
		}
	}
	if root < 0 {
		return nil
	}
	for _, s := range t.Structs {
		if s.FieldBlock == root && s.FieldOffset == off && s.Type == structTagBlock {
			if s.Target < 0 || s.Target >= len(t.Blocks) {
				return nil
			}
			return t.Block(s.Target)
		}
	}
	return nil
}

// forgeModules lists the installed Forge definitions modules and the globals modules a Forge FX
// loop's lsnd/sbnk may live in: most are in forge_objects-rtx-new.module or globals-rtx-new.module
// (`libtool where 9575e618`), but at least one (Origin's Spire Collector Room loop `519d0a33`, food
// `7e88be6f`) has its sbnk `a6f69bda` only in common-rtx-new.module (`libtool where 519d0a33
// a6f69bda`, CONFIRMED); without it, loopTakes's tags.Extract(loop) fails and the loop is dropped
// silently (failed[loop] in readForgeFX), which looks like the loop's effect carries no sound.
func forgeModules(root string) (forge, all []string) {
	for _, v := range []string{"any", "pc"} {
		p := filepath.Join(root, v, "globals", "forge", "forge_objects-rtx-new.module")
		if _, err := os.Stat(p); err == nil {
			forge = append(forge, p)
		}
	}
	all = append(all, forge...)
	for _, v := range []string{"any", "pc"} {
		for _, name := range []string{"globals-rtx-new.module", "common-rtx-new.module"} {
			p := filepath.Join(root, v, "globals", name)
			if _, err := os.Stat(p); err == nil {
				all = append(all, p)
			}
		}
	}
	return forge, all
}

// readForgeFX fills cat's FX catalog: every Forge object type whose always-on attachment effect
// starts a looping sound, that loop's takes (cat.Loops) and its falloff.
func (b *builder) readForgeFX(cat *ForgeAmbience) error {
	forge, all := forgeModules(b.root)
	if len(forge) == 0 {
		return nil
	}
	gm, err := library.OpenModules(forge...)
	if err != nil {
		return err
	}
	defer func() { _ = gm.Close() }()
	ix, err := himap.NewModuleIndex(all...)
	if err != nil {
		return err
	}
	defer func() {
		if err := ix.Close(); err != nil {
			slog.Warn("ambience: closing forge index", "err", err)
		}
	}()
	media := soundtags.NewMedia(ix, b.root)
	prev := b.buses
	b.buses = media.BusObject
	defer func() { b.buses = prev }()
	cat.FXObjects = map[string]string{}
	cat.FXFalloffs = map[string]soundtags.Falloff{}
	effects := map[string]uint32{}
	failed := map[uint32]bool{}
	for _, food := range gm.Tags("food") {
		atts := weapons.ForgeObjectAttachments(gm, []mapvar.Object{{TypeID: int32(food)}}, nil, nil)
		for _, a := range atts {
			loop, seen := effects[a.Effect]
			if !seen {
				var id uint32
				if _, err := fmt.Sscanf(a.Effect, "%08x", &id); err == nil {
					if raw, err := gm.Extract(id); err == nil {
						if loop, err = effectStartLoop(raw); err != nil {
							slog.Warn("ambience: forge effect unreadable", "effect", a.Effect, "err", err)
						}
					}
				}
				effects[a.Effect] = loop
			}
			if loop == 0 || failed[loop] {
				continue
			}
			key := fmt.Sprintf("%08x", loop)
			if _, ok := cat.Loops[key]; !ok {
				takes, reason, err := b.loopTakes(ix, loop)
				if err != nil {
					if errors.As(err, new(writeFailure)) {
						return err
					}
					slog.Warn("ambience: forge fx loop skipped", "loop", key, "err", err)
				}
				if err != nil || reason != "" {
					failed[loop] = true
					continue
				}
				cat.Loops[key] = takes
				if f, ok := b.loopFalloff(media, ix, loop); ok {
					cat.FXFalloffs[key] = f
				}
			}
			cat.FXObjects[fmt.Sprintf("%08x", food)] = key
			break
		}
	}
	return nil
}

// loopFalloff is the falloff (volume, LPF and HPF curves) of the attenuation the loop's play event
// names on its first media's chain (wwise.MediaMix.Attenuation, the event sounds' rule).
func (b *builder) loopFalloff(media *soundtags.Media, tags tagSource, loop uint32) (soundtags.Falloff, bool) {
	raw, err := tags.Extract(loop)
	if err != nil {
		return soundtags.Falloff{}, false
	}
	t, err := announcer.ParseTag(raw)
	if err != nil {
		return soundtags.Falloff{}, false
	}
	event, bankTag, ok := loopEvent(t)
	if !ok {
		return soundtags.Falloff{}, false
	}
	bank, err := parseBank(tags, bankTag)
	if err != nil {
		return soundtags.Falloff{}, false
	}
	bank.SetBusLookup(b.buses)
	mix := bank.EventMediaMix(event)
	for _, id := range bank.EventMedia(event) {
		if m, ok := mix[id]; ok && m.Attenuation != 0 {
			return falloffOf(media, bank, m.Attenuation)
		}
	}
	return soundtags.Falloff{}, false
}

func falloffOf(media *soundtags.Media, bank *wwise.Bank, id uint32) (soundtags.Falloff, bool) {
	a, ok := media.Attenuation(bank, id)
	if !ok {
		return soundtags.Falloff{}, false
	}
	return soundtags.FalloffWithFiltersOf(a)
}

// applyForgeFX adds a variant's placed looping-sound objects to a layout: each object whose type
// the catalog names gets an emitter, and its loop's file, level, bus and falloff are served.
func applyForgeFX(lay Layout, cat *ForgeAmbience, mvar []byte) (Layout, error) {
	if cat == nil || len(cat.FXObjects) == 0 {
		return lay, nil
	}
	v, err := mapvar.Parse(mvar)
	if err != nil {
		return lay, fmt.Errorf("ambience: map variant objects: %w", err)
	}
	for i, o := range v.Objects {
		loop, ok := cat.FXObjects[fmt.Sprintf("%08x", uint32(o.TypeID))]
		if !ok {
			continue
		}
		takes := cat.Loops[loop]
		if len(takes) == 0 {
			continue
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
		if f, ok := cat.FXFalloffs[loop]; ok {
			if lay.Falloffs == nil {
				lay.Falloffs = map[string]soundtags.Falloff{}
			}
			lay.Falloffs[loop] = f
		}
		lay.Emitters = append(lay.Emitters, Emitter{Object: i, Loop: loop, Position: himap.InstanceForge(o).Position, AbsentIn: mapmesh.ModesWithout(o)})
	}
	return lay, nil
}

// EmittersForMode drops the emitters whose object the match's mode key (mapmesh.ModeKey) does not
// create.
func EmittersForMode(es []Emitter, mode string) []Emitter {
	out := make([]Emitter, 0, len(es))
	for _, e := range es {
		absent := false
		for _, m := range e.AbsentIn {
			if m == mode {
				absent = true
				break
			}
		}
		if !absent {
			out = append(out, e)
		}
	}
	return out
}
