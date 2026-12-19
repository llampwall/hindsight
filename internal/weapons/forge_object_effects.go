// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

// forge_object_effects.go exports the effects a Forge map's placed objects carry as their own
// attachments (the object tag's attachments block, library.PlacedObjectEffects): the column of a
// gravity lift, a man cannon's or a teleporter's glow. They are selected by being the object's
// attachment in the game data, for the placed object's model variant, never by a list of ids.
//
// The chain: a variant object's type id is the GlobalID of its `food` tag in the Forge definitions
// module; the food references the object tag (`bloc`, `scen` or `mach`; himap's modeleParSaut
// walks the same jump for the model); that tag's attachments name the effects.

import (
	"context"
	"fmt"
	"log/slog"
	"path/filepath"
	"strconv"

	"github.com/JGtm/halo-infinite-files-reader/mapvar"
	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/JGtm/halo-infinite-map-images/library"
)

// ForgeDefinitionsModule is the module holding the Forge object definitions (`food`) and their
// object tags and effects (himap cheminDefinitionsForge's path).
func ForgeDefinitionsModule(gameRoot string) string {
	return filepath.Join(gameRoot, "any", "globals", "forge", "forge_objects-rtx-new.module")
}

// forgeObjectGroups are the object groups a Forge food jumps to (himap groupesSautForge).
var forgeObjectGroups = map[string]bool{"bloc": true, "scen": true, "mach": true}

// ForgeObjectEffect is one effect a placed Forge object carries: the variant object's index, its
// object tag, the effect, the model marker it sits at and the object functions that scale it
// (StringIDs, 8 hex; empty for none), with the object's placement (Halo axes, game units; the
// mvar's Forward/Up basis and per-axis scale, himap.InstanceForge's convention).
type ForgeObjectEffect struct {
	Object int    `json:"object"`
	Tag    string `json:"tag"`
	// Variant is the object's model variant name (forgeRepresentation; empty when it has none).
	Variant      string     `json:"variant,omitempty"`
	Effect       string     `json:"effect"`
	Marker       string     `json:"marker,omitempty"`
	PrimaryScale string     `json:"primaryScale,omitempty"`
	SecondScale  string     `json:"secondScale,omitempty"`
	Position     [3]float64 `json:"position"`
	Forward      [3]float64 `json:"forward"`
	Up           [3]float64 `json:"up"`
	Scale        [3]float64 `json:"scale"`
	// Frame is the effect's frame in the world (Halo axes, game units): the object's placement
	// composed with its model's marker (the marker's first instance, node rest pose included,
	// himap MarqueursDuModele). Its axes carry the object's scale only when the attachment's flags
	// bit 1 asks for it (frameOf). Without a readable marker it is
	// the object's own frame.
	Frame EffectFrame `json:"frame"`
	// MarkerFound is false when the marker (or the object's model) could not be read and Frame is
	// the object's origin.
	MarkerFound bool `json:"markerFound"`
	// MarkerFrames are the world frames (as Frame: the placement composed with the marker, same
	// object-scale rule) of every instance of each model marker a system of the effect names as its
	// own location (other than `replace` 54b94882, which is the attachment marker itself), keyed by
	// the marker (8 hex). A system plays at every instance of its marker, as a weapon's idle systems
	// do. A named marker the model lacks is absent. The Flag Spawn's 8e0fadad: system 1 names
	// e5627476, which the stand's render model 0eca27ee carries 3 times (nodes 2, 3, 4).
	MarkerFrames map[string][]EffectFrame `json:"markerFrames,omitempty"`
	// tag, inst and objectScaled carry the object tag, its placement and the attachment's
	// object-scale flag to the marker frames' pass (markerFramesOf), after the effect is decoded.
	tag          uint32
	inst         himap.Instance
	objectScaled bool
	// MPType is the object tag's multiplayer object type (+0x2c0 block, its first byte;
	// library.ReadMultiplayerObjectType): 32 is "fx" (library.MultiplayerObjectFX). Absent when the tag
	// has no multiplayer object record. Exported only: nothing is gated on it.
	MPType *int `json:"mpType,omitempty"`
	// AbsentIn lists the declared modes (mapmesh.ModeKey keys; "" a match whose mode activates no
	// label, Slayer among them) whose matches do not create the placed object (its `<mode>_include`
	// and `<mode>_exclude` labels, mapmesh.ModesWithout), filled by meshbuild; the server leaves its
	// placements out of such a match (handleMeshEffect). Absent: every mode creates it.
	AbsentIn []string `json:"absentIn,omitempty"`
	// FX is the placed object's FXProperties (bag 25, mapvar.FXProperties) as stored; nil without one.
	FX *mapvar.FXProperties `json:"fx,omitempty"`
	// ColorOverrides are FX's two color overrides resolved to RGB (index 0 the effect's Color
	// Override 1, index 1 its Color Override 2: the emitter tint override modes 1 and 2), filled by
	// the caller that holds the palettes (meshbuild); nil for an override that is not applied (no
	// index, or not resolvable). Absent when neither applies. Which systems take which slot is the
	// data's: each emitter's tint override mode (the export's `tintOverrideMode`).
	ColorOverrides []*[3]float64 `json:"colorOverrides,omitempty"`
	// Gate is the object function (StringID, 8 hex) that turns a function-gated attachment on
	// (attachmentAlwaysOn false: its primary scale); empty for an attachment that is always on.
	// The view plays a gated placement only while a match state it knows drives that object (the
	// CTF flag spawn, levelEffects3d flagSpawnGates); every other gated placement stays off.
	Gate string `json:"gate,omitempty"`
	// Labels are the placed object's mode labels (mapvar.Object.Labels, 8 hex), published on gated
	// placements only: they name the object's role for the mode script (`flag_spawn` 590852e1, the
	// object the CTF parcel spawns its flag on).
	Labels []string `json:"labels,omitempty"`
}

// EffectFrame is an effect's world frame: its origin and its three axes (the images of the local
// X forward, Y left and Z up, unnormalized: their lengths are the frame's scale), Halo axes.
type EffectFrame struct {
	Origin [3]float64 `json:"origin"`
	X      [3]float64 `json:"x"`
	Y      [3]float64 `json:"y"`
	Z      [3]float64 `json:"z"`
}

// frameOf composes the object instance `in` with the model-space marker transform `m` (rotation
// row-major, scale, translation): origin = in(m.Trans), axis k = in's linear part applied to
// column k of m's rotation times m's scale. The object's scale moves the marker either way, but
// it sizes the axes (the effect) only when `objectScaled`: the attachment's flags bit 1 "effect size
// scale from object scale" (library.AttachmentScaleFromObject; exe 0x1405fb9ee multiplies the
// created effect's scale by the object scale only then, infinite-library 64413a9b).
func frameOf(in himap.Instance, m himap.Transforme, objectScaled bool) EffectFrame {
	linBy := func(v, sc [3]float64) [3]float64 {
		var out [3]float64
		for i := 0; i < 3; i++ {
			out[i] = in.Forward[i]*sc[0]*v[0] + in.Left[i]*sc[1]*v[1] + in.Up[i]*sc[2]*v[2]
		}
		return out
	}
	o := linBy(m.Trans, in.Scale)
	for i := range o {
		o[i] += in.Position[i]
	}
	s := m.Scale
	if s == 0 {
		s = 1
	}
	axisScale := [3]float64{1, 1, 1}
	if objectScaled {
		axisScale = in.Scale
	}
	col := func(k int) [3]float64 { return linBy([3]float64{m.Rot[k] * s, m.Rot[3+k] * s, m.Rot[6+k] * s}, axisScale) }
	return EffectFrame{Origin: o, X: col(0), Y: col(1), Z: col(2)}
}

// attachmentApplies says whether attachment `a` of a placed object's tag is created for that placed
// object, the game's own gate (exe 0x140703768, 0x140703ccc; Library forge-objects.md, dig
// M-variant): an object with no usable model variant gets every attachment; otherwise an attachment
// with no variant names is created for every variant, and one with names only when they list the
// object's model variant (`v`, the food record's Crate Variant or the tag's default, never the
// RepresentationID).
func attachmentApplies(v library.ForgeModelVariant, a library.EffectAttachment) bool {
	if !v.Valid {
		return true
	}
	return a.DrawnIn(v.Name)
}

// attachmentAlwaysOn is the game's attachment gate (exe 0x1405fbbc4; infinite-library
// forge-objects.md "Non-looping attachments", 64413a9b, CONFIRMED): an attachment is on for the
// object's whole life when its primary scale (+0xc8) names no function or its flags (+0xc5) set bit 0
// "always create". Otherwise it is on only while that object function is active, and each time the
// function turns back on a new effect starts. The view evaluates no object function for placed
// objects, so a function-gated attachment is exported with its Gate and its object's labels, and
// the view plays it only from a match state it knows (the CTF flag spawn); the rest stay off. On Solitude
// that is every mode device, all flags 0 (`libtool tag`): the Zone Capture Plate (mach 92ae1098:
// f13253a7 by a056d077, 68594f53 by plate_active 48cdbd43, fa5b5a2d by f0e3904c), the Flag
// Delivery Plate (mach 61dc4fdc: 53467df6 by 35c56392), the Flag Spawn's 8e0fadad (bd8059b5) and
// the Ball Stand (mach 34e67011: 3f169930 by 7cfc5a4c, c6339e45 by d09d80a0).
func attachmentAlwaysOn(a library.EffectAttachment) bool {
	return a.PrimaryScale == 0 || a.Flags&library.AttachmentAlwaysCreate != 0
}

// ForgeObjectEffects is the Forge object effects sidecar: the decoded effects by id and every
// placed object's attachments. The object functions each object tag declares are published by tag
// so the view can evaluate PrimaryScale/SecondScale the way it does for a weapon's idle effects.
type ForgeObjectEffects struct {
	Effects    map[string]ShotEffect               `json:"effects"`
	Functions  map[string][]library.ObjectFunction `json:"functions,omitempty"`
	Placements []ForgeObjectEffect                 `json:"placements"`
	// Loops is each exported effect's looping rule, by effect id.
	Loops map[string]EffectLoop `json:"loops,omitempty"`
	// PadIncoming is the power weapon pad's incoming effect pair (padIncomingOf); nil when neither
	// effect is readable. Its effects are in Effects and Loops; it has no placement: the view places
	// it on the match's weapon pads.
	PadIncoming *PadIncoming `json:"padIncoming,omitempty"`
}

// The weapon pad's incoming effects, as its scripts play them (infinite-library forge-objects.md,
// CONFIRMED from `hsc*` c2cf3cf4 MPItemPlacement and 0b172b6a MPWeaponPlacement): while the pad
// waits for its next item, EnableIncomingEffect plays GetIncomingEffect, the kit `foki 08bdb1d1`'s
// incomingParticleFX (`effe` a20750b2, gold) for an MP_WEAPON_TIER.Power item and its
// altIncomingParticleFX (`effe` c22ccf69) for any other, through the client script
// DisplaySpawnerParticleEffect on the container object at CONST.effectMarkerName "fx_root"; a pad
// with navpoint messaging starts it only navpointDisplayDuration (at most 30 s) before the spawn.
const (
	weaponPadDevice  = 0xfca8a400
	padEffectMarker  = 0xc510bc96 // fx_root
	padIncomingPower = 0xa20750b2
	padIncomingOther = 0xc22ccf69
)

// PadIncoming is the weapon pad's incoming effect pair and where it plays on the pad: Power the
// Power-tier item's effect, Other every other tier's (empty: unreadable), Frame the fx_root marker
// in the pad device's own frame (Halo axes, game units; the device origin when MarkerFound is false).
type PadIncoming struct {
	Power       string      `json:"power,omitempty"`
	Other       string      `json:"other,omitempty"`
	Frame       EffectFrame `json:"frame"`
	MarkerFound bool        `json:"markerFound"`
}

// EffectLoop is an effect's own looping rule (library.ParticleEffect.ForceLooping, LoopStartEvent;
// infinite-library forge-objects.md N-forgefx, CONFIRMED there in the exe): a force-looping effect
// restarts from its loop start event (event 0 when -1) when it ends, for as long as it lives.
type EffectLoop struct {
	ForceLooping   bool `json:"forceLooping"`
	LoopStartEvent int  `json:"loopStartEvent"`
	// Parallel: the effect's events start together (lod flags bit 1, library.LodEventsParallel);
	// else each waits for the one before it to end, then for its own delay. Events: each event's
	// delay and duration bounds (seconds), by event rank, from its systems or its parts (the
	// sparks 0eda6192: six events of 2 s, five delayed 4 to 8 s and event 3 0.5 to 1.5 s).
	Parallel bool          `json:"parallel"`
	Events   []EffectEvent `json:"events,omitempty"`
}

// EffectEvent is one event's delay and duration bounds (seconds).
type EffectEvent struct {
	Delay    [2]float32 `json:"delay"`
	Duration [2]float32 `json:"duration"`
}

// effectLoopOf is effect pe's looping rule and event schedule.
func effectLoopOf(pe *library.ParticleEffect) EffectLoop {
	l := EffectLoop{ForceLooping: pe.ForceLooping(), LoopStartEvent: pe.LoopStartEvent, Parallel: pe.LodFlags&library.LodEventsParallel != 0}
	set := func(ev int, delay, dur [2]float32) {
		if ev < 0 || ev >= 64 {
			return
		}
		for len(l.Events) <= ev {
			l.Events = append(l.Events, EffectEvent{})
		}
		l.Events[ev] = EffectEvent{Delay: delay, Duration: dur}
	}
	for _, p := range pe.Parts {
		set(p.Event, p.Delay, p.Duration)
	}
	for _, s := range pe.Systems {
		set(s.Event, s.EventDelay, s.EventDuration)
	}
	return l
}

// labelsHex is a placed object's labels as 8 hex each (the hashes mapvar.LabelHash makes); nil
// for none.
func labelsHex(ls []int32) []string {
	if len(ls) == 0 {
		return nil
	}
	out := make([]string, 0, len(ls))
	for _, l := range ls {
		out = append(out, fmt.Sprintf("%08x", uint32(l)))
	}
	return out
}

func objHex(v uint32) string {
	if v == 0 {
		return ""
	}
	return fmt.Sprintf("%08x", v)
}

// forgeRepresentation resolves a placed object (its type id, the GlobalID of its `food`, and its
// RepresentationID) to the object tag it places and its model variant (library.ReadForgeRepresentation,
// ForgeObjectModelVariant). ok is false when the type has no food, the record no object tag of
// forgeObjectGroups.
func forgeRepresentation(gm *library.Game, typeID int32, rep *int32) (uint32, library.ForgeModelVariant, bool) {
	g, _, ok := gm.Lookup(uint32(typeID))
	if !ok || g != "food" {
		return 0, library.ForgeModelVariant{}, false
	}
	food, err := gm.Extract(uint32(typeID))
	if err != nil {
		return 0, library.ForgeModelVariant{}, false
	}
	var id uint32
	if rep != nil {
		id = uint32(*rep)
	}
	r, ok, err := library.ReadForgeRepresentation(food, id)
	if err != nil || !ok || r.Object == 0 || !forgeObjectGroups[r.Group] {
		return 0, library.ForgeModelVariant{}, false
	}
	v, err := gm.ForgeObjectModelVariant(r.Object, r.Group, r.CrateVariant)
	if err != nil {
		v = library.ForgeModelVariant{}
	}
	return r.Object, v, true
}

// ForgeObjectAttachments lists, for every placed object of `objs`, the effect attachments its object
// tag carries for its model variant (forgeRepresentation, attachmentApplies). Each (type,
// representation) is resolved once and each object tag read once. `fns` receives each object tag's
// functions (nil to skip). `marker` (nil: none) gives an object tag's marker in model space, Halo
// axes; each placement's Frame is the object's placement composed with it.
func ForgeObjectAttachments(gm *library.Game, objs []mapvar.Object, fns map[string][]library.ObjectFunction, marker func(tag, name uint32) (himap.Transforme, bool)) []ForgeObjectEffect {
	type repKey struct {
		typeID int32
		rep    int64
	}
	type repInfo struct {
		tag     uint32
		variant library.ForgeModelVariant
	}
	type tagInfo struct {
		fx     *library.WeaponEffects
		mpType *int
	}
	reps := map[repKey]repInfo{}
	tags := map[uint32]tagInfo{}
	var out []ForgeObjectEffect
	for i, o := range objs {
		if o.DeletedAtStart { // the variant's script deletes it at round start (mapvar)
			continue
		}
		k := repKey{o.TypeID, -1}
		if o.RepresentationID != nil {
			k.rep = int64(uint32(*o.RepresentationID))
		}
		r, ok := reps[k]
		if !ok {
			r.tag, r.variant, _ = forgeRepresentation(gm, o.TypeID, o.RepresentationID)
			reps[k] = r
		}
		if r.tag == 0 {
			continue
		}
		info, ok := tags[r.tag]
		if !ok {
			if b, err := gm.Extract(r.tag); err == nil {
				info.fx, _ = library.PlacedObjectEffects(r.tag, b)
				if t, ok, err := library.ReadMultiplayerObjectType(b); err == nil && ok {
					info.mpType = &t
				}
			}
			tags[r.tag] = info
		}
		fx := info.fx
		if fx == nil || len(fx.Attachments) == 0 {
			continue
		}
		inst := himap.InstanceForge(o)
		for _, a := range fx.Attachments {
			if !attachmentApplies(r.variant, a) {
				continue
			}
			var gate string
			var labels []string
			if !attachmentAlwaysOn(a) {
				gate = objHex(a.PrimaryScale)
				labels = labelsHex(o.Labels)
			}
			m, found := himap.TransformeIdentite(), false
			if marker != nil && a.Marker != 0 {
				if mt, ok := marker(r.tag, a.Marker); ok {
					m, found = mt, true
				}
			}
			out = append(out, ForgeObjectEffect{Object: i, Tag: objHex(r.tag), Variant: objHex(r.variant.Name), Effect: objHex(a.Effect), Marker: objHex(a.Marker),
				PrimaryScale: objHex(a.PrimaryScale), SecondScale: objHex(a.SecondScale),
				Position: inst.Position, Forward: inst.Forward, Up: inst.Up, Scale: inst.Scale,
				Frame: frameOf(inst, m, a.Flags&library.AttachmentScaleFromObject != 0), MarkerFound: found, FX: o.FX, MPType: info.mpType,
				Gate: gate, Labels: labels, tag: r.tag, inst: inst, objectScaled: a.Flags&library.AttachmentScaleFromObject != 0})
			if fns != nil {
				if _, ok := fns[objHex(r.tag)]; !ok {
					fns[objHex(r.tag)] = fx.Functions
				}
			}
		}
	}
	return out
}

// objectMarkerInstances reads an object tag's marker through its render model (himap ModeleDeLArme,
// the object's hlmt -> mode, then MarqueursDuModele): every instance's model transform, in the
// model's order (nil: no such marker, or no readable model). Each (tag, marker) is read once.
func objectMarkerInstances(ctx context.Context, a *himap.Arsenal) func(tag, name uint32) []himap.Transforme {
	type key struct{ tag, name uint32 }
	cache := map[key][]himap.Transforme{}
	return func(tag, name uint32) []himap.Transforme {
		k := key{tag, name}
		if ts, ok := cache[k]; ok {
			return ts
		}
		cache[k] = nil
		mode, ok := a.ModeleDeLArme(tag)
		if !ok {
			return nil
		}
		ms, err := a.MarqueursDuModele(mode, map[uint32]bool{name: true})
		if err != nil {
			slog.DebugContext(ctx, "Forge object marker unreadable", "tag", objHex(tag), "marker", objHex(name), "err", err)
			return nil
		}
		var ts []himap.Transforme
		for _, m := range ms {
			if m.Nom == name {
				ts = append(ts, m.Model)
			}
		}
		cache[k] = ts
		return ts
	}
}

// objectMarkers is objectMarkerInstances' first instance: the attachment marker's frame.
func objectMarkers(instances func(tag, name uint32) []himap.Transforme) func(tag, name uint32) (himap.Transforme, bool) {
	return func(tag, name uint32) (himap.Transforme, bool) {
		ts := instances(tag, name)
		if len(ts) == 0 {
			return himap.Transforme{}, false
		}
		return ts[0], true
	}
}

// systemMarkers lists, once each in first-seen order, the locations effect `e`'s systems name other
// than `replace` (locationReplace: the attachment marker, already the placement's Frame) and none.
func systemMarkers(e ShotEffect) []uint32 {
	var out []uint32
	seen := map[uint32]bool{}
	for _, s := range e.Systems {
		v, err := strconv.ParseUint(s.Location, 16, 32)
		if err != nil || v == 0 || uint32(v) == locationReplace || seen[uint32(v)] {
			continue
		}
		seen[uint32(v)] = true
		out = append(out, uint32(v))
	}
	return out
}

// markerFramesOf is the world frame of every instance of each marker in `names` on the object placed
// at `inst` (frameOf, the attachment's `objectScaled` rule), keyed by marker (8 hex); a marker with no
// instance (`instances` returns none) is left out. Nil when none resolves.
func markerFramesOf(inst himap.Instance, objectScaled bool, names []uint32, instances func(name uint32) []himap.Transforme) map[string][]EffectFrame {
	var out map[string][]EffectFrame
	for _, n := range names {
		ts := instances(n)
		if len(ts) == 0 {
			continue
		}
		fs := make([]EffectFrame, 0, len(ts))
		for _, t := range ts {
			fs = append(fs, frameOf(inst, t, objectScaled))
		}
		if out == nil {
			out = map[string][]EffectFrame{}
		}
		out[objHex(n)] = fs
	}
	return out
}

// WriteForgeObjectEffects decodes the effects the placed objects `objs` carry (ForgeObjectAttachments)
// and writes their shared assets to dir, on the canvas `mapModule`'s search path plus the Forge
// definitions module.
func WriteForgeObjectEffects(ctx context.Context, gameRoot, mapModule, dir string, objs []mapvar.Object) (*ForgeObjectEffects, error) {
	paths, err := himap.GeometrySearchPathMonde(gameRoot, mapModule)
	if err != nil {
		return nil, err
	}
	gm, err := library.OpenModules(append([]string{ForgeDefinitionsModule(gameRoot)}, paths...)...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = gm.Close() }()
	a, err := himap.OuvreArsenalAvec(gameRoot, mapModule, ForgeDefinitionsModule(gameRoot))
	if err != nil {
		return nil, err
	}
	defer func() { _ = a.Close() }()
	fns := map[string][]library.ObjectFunction{}
	instances := objectMarkerInstances(ctx, a)
	markers := objectMarkers(instances)
	all := ForgeObjectAttachments(gm, objs, fns, markers)
	w := effectWriter{a: a, gm: gm, dir: dir, written: map[string]bool{}}
	out := &ForgeObjectEffects{Effects: map[string]ShotEffect{}, Functions: fns, Placements: []ForgeObjectEffect{}, Loops: map[string]EffectLoop{}}
	seen := map[string]bool{}
	shaders := generatorShaders{}
	// decode decodes effect `hex` once into out (its systems, generators, light volumes and looping
	// rule); false when it has nothing drawable.
	decode := func(hex string) bool {
		if !seen[hex] {
			seen[hex] = true
			var id uint32
			if _, err := fmt.Sscanf(hex, "%08x", &id); err == nil {
				pe, _ := gm.ParticleEffect(id)
				e, ok := w.levelEffect(ctx, gm, shaders, id)
				if pe != nil {
					if vols := forgeLightVolumes(ctx, gm, a, pe.Parts, hex); len(vols) > 0 {
						if !ok {
							e, ok = ShotEffect{Effect: hex, CameraRange: pe.CameraRange, CameraCurve: cameraCurveOf(pe.CameraCurve), Systems: []IdleSystem{}}, true
						}
						e.Generators = append(e.Generators, vols...)
					}
				}
				if ok {
					out.Effects[hex] = e
					if pe != nil {
						out.Loops[hex] = effectLoopOf(pe)
					}
				}
			}
		}
		_, ok := out.Effects[hex]
		return ok
	}
	for _, p := range all {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if decode(p.Effect) {
			tag := p.tag
			p.MarkerFrames = markerFramesOf(p.inst, p.objectScaled, systemMarkers(out.Effects[p.Effect]), func(name uint32) []himap.Transforme { return instances(tag, name) })
			out.Placements = append(out.Placements, p)
		}
	}
	out.PadIncoming = padIncomingOf(decode, markers)
	return out, nil
}

// padIncomingOf decodes the weapon pad's incoming effects (decode) and reads its fx_root marker on
// the pad device's model (markers); nil when neither effect is drawable.
func padIncomingOf(decode func(hex string) bool, markers func(tag, name uint32) (himap.Transforme, bool)) *PadIncoming {
	p := &PadIncoming{}
	if decode(objHex(padIncomingPower)) {
		p.Power = objHex(padIncomingPower)
	}
	if decode(objHex(padIncomingOther)) {
		p.Other = objHex(padIncomingOther)
	}
	if p.Power == "" && p.Other == "" {
		return nil
	}
	m, found := himap.TransformeIdentite(), false
	if markers != nil {
		if mt, ok := markers(weaponPadDevice, padEffectMarker); ok {
			m, found = mt, true
		}
	}
	p.Frame = frameOf(deviceFrame, m, false)
	p.MarkerFound = found
	return p
}

// deviceFrame is a device's own frame (identity placement): frameOf on it gives a marker in model space.
var deviceFrame = himap.Instance{Forward: [3]float64{1, 0, 0}, Left: [3]float64{0, 1, 0}, Up: [3]float64{0, 0, 1}, Scale: [3]float64{1, 1, 1}}

// lightVolumeFields are the $Globals fields that mark a generator shader as a light volume (shader
// e11fafc2's family, light_volume.go): its profile stack's length, color and falloff.
var lightVolumeFields = []string{"lengthProperty", "profileColor", "volumeFalloff", "centerOffset"}

// forgeLightVolumes reads the light volume generators among an effect's generator parts (`efge`
// parts whose generator shader declares every lightVolumeFields entry) as GeneratorEntry values of
// kind GeneratorVolume, each with its part's event, timing, location and camera mode. Only placed
// Forge object effects carry them (the level and shot layers do not draw this kind); a part that
// cannot be read is logged and left out.
func forgeLightVolumes(ctx context.Context, gm *library.Game, a *himap.Arsenal, parts []library.EffectPart, key string) []GeneratorEntry {
	var out []GeneratorEntry
	for _, p := range parts {
		if p.Group != "efge" || !isLightVolumePart(gm, p.ID) {
			continue
		}
		raw, err := a.TagGenerateur(p.ID)
		if err != nil {
			slog.WarnContext(ctx, "light volume generator absent", "effect", key, "efge", fmt.Sprintf("%08x", p.ID), "err", err)
			continue
		}
		vols, err := readLightVolumes(raw)
		if err != nil {
			slog.WarnContext(ctx, "light volume generator unreadable", "effect", key, "efge", fmt.Sprintf("%08x", p.ID), "err", err)
			continue
		}
		for k := range vols {
			e := GeneratorEntry{Kind: GeneratorVolume, Event: p.Event, Delay: p.Delay, Duration: p.Duration,
				Name: fmt.Sprintf("%08x/%d", p.ID, k), Camera: p.CameraMode, Volume: &vols[k]}
			if p.Location != 0 {
				e.Location = fmt.Sprintf("%08x", p.Location)
			}
			out = append(out, e)
		}
	}
	return out
}

// isLightVolumePart reports whether every generator of efge `id` draws with a light volume shader.
func isLightVolumePart(gm *library.Game, id uint32) bool {
	bs, err := gm.BeamSystem(id)
	if err != nil || len(bs.Generators) == 0 {
		return false
	}
	for _, g := range bs.Generators {
		declared, err := gm.ShaderParameters(g.Shader)
		if err != nil {
			return false
		}
		for _, name := range lightVolumeFields {
			if _, ok := declared[library.ShaderConstantHash(name)]; !ok {
				return false
			}
		}
	}
	return true
}
