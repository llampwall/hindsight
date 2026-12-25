// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"context"
	"errors"
	"fmt"
	"log/slog"

	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/JGtm/halo-infinite-map-images/library"
)

// equipmentPadEffect is the equipment pad's glow effect. The pad's Forge kit (`foki e444bcc9`,
// forge_objects module) holds the pad device (`mach 58f5b4af`), this effect (+0x1ce0) and the
// script that plays it ("spawnedParticleFX"); the effect names a location marker (54b94882) the
// device's model does not carry, so it plays at the device's origin (the engine's fallback, an
// inference). Its one rendering level (camera 1 to 30) holds two events played in turn and
// looped: event 0 (delay 0.5 s, 0.5 s) creates the upward cone generator (`efge 48e03d70`, not
// drawn yet), a cheap light and a lens flare; event 1 (1 s) a second cheap light, a bluer lens
// flare, a distortion particle and a sound.
const equipmentPadEffect = 0xcf098056

// padKind is one pad kind whose kit plays a glow: the Forge object type a map places, the kit
// that type names, and the kit's glow effect. Each kit holds exactly one effect (the Library's
// effect-owner census, infinite-library docs/SOLVED.md "Effect owners" and its light volume
// list; pinned by pad_device_gamefiles_test.go). The grenade dispenser's effect 1c491e84 plays
// the same lens flares, cheap lights and light volumes as the equipment pad's, its first event
// without the 0.5 s delay. The weapon and power-up pads' kits own several effects each (the
// weapon pad 08bdb1d1: b24d2ea2 and fd507a55 among five); which of them is the idle glow is not
// read yet, so they draw none.
//
// The weapon pad (`mach fca8a400`, kit `foki 08bdb1d1`) is not a Forge-typed object the view
// finds in the layer's table: it is keyed by weaponPad instead ("power" or "other"), and the
// view draws it on the match's weapon pads. Its kit carries five effect properties, each value
// 0x108 bytes after its name (the equipment kit e444bcc9 checks the rule: spawnedParticleFX at
// 0x1bd8, effe cf098056 at 0x1ce0): restrictedParticleFX f213b505, incomingParticleFX a20750b2,
// spawnedParticleFX fd507a55, altIncomingParticleFX c22ccf69, altSpawnedParticleFX b24d2ea2.
// The pad script (`hsc*` 0b172b6a MPWeaponPlacement, function 0xb334) plays spawnedParticleFX
// when the weapon's tier is MP_WEAPON_TIER.Power, else altSpawnedParticleFX; its hologram color
// is Gold or Blue by the same test (0xb434). spawnedParticleFX is "the effect system to appear
// when spawner is active" (the kit script's own description), so it plays while the weapon is up.
//
// The power-up pad (`mach 418ec009` "Power Equipment Pad", kit `foki c0729672`) carries the same
// five properties, each value 0x108 after its name: restrictedParticleFX f8033098,
// incomingParticleFX 74c2fcb9, spawnedParticleFX 59cedc82, altIncomingParticleFX a82439eb,
// altSpawnedParticleFX 1c491e84 (the grenade dispenser's blue glow). 59cedc82 holds the gold weapon
// pad glow's parts (libtool tree: efge 2082950b and c8f7b43c, gldf e14fc6a1 and 3852f539, lens
// 53eb86ab and 07d3889e, efge f290685e, prt3 cfecb502; camera range 1 to 30 against fd507a55's 40).
// It is keyed weaponPad "powerup" and drawn on every power-up pad: every power-up a pad carries
// (Overshield, Active Camo) names the gold outline c778df48, and Jordan's real-game captures show
// power-up pads gold. INFERRED: the power-up placement script plays spawnedParticleFX for them (its
// tier test is not disassembled).
type padKind struct {
	forgeType, kit, effect uint32
	weaponPad              string
}

// Weapon pad glow keys (PadGlow.WeaponPad).
const (
	weaponPadPower = "power"
	weaponPadOther = "other"
	// weaponPadPowerup: the power-up pad's glow (kit c0729672).
	weaponPadPowerup = "powerup"
)

var padKinds = []padKind{
	{forgeType: 0xe42158df, kit: 0xe444bcc9, effect: equipmentPadEffect}, // equipment pad
	{forgeType: 0xadeee6d8, kit: 0xd90a5d06, effect: 0x1c491e84},         // grenade dispenser
	{kit: 0x08bdb1d1, effect: 0xfd507a55, weaponPad: weaponPadPower},     // weapon pad, Power tier
	{kit: 0x08bdb1d1, effect: 0xb24d2ea2, weaponPad: weaponPadOther},     // weapon pad, other tiers
	{kit: 0xc0729672, effect: 0x59cedc82, weaponPad: weaponPadPowerup},   // power-up pad (mach 418ec009)
}

// PadGlow is one pad kind's glow, as the view draws it: the Forge object type that places the
// pad, the effect's events in play order, each with its cheap lights, lens flares (each
// reflection with its fx-<bitmap>.png texture) and light volumes.
type PadGlow struct {
	// ForgeType: the Forge object type that places the pad; empty for the weapon pad, which
	// WeaponPad keys instead ("power": a Power-tier weapon's glow, "other": every other tier's).
	ForgeType string `json:"forgeType,omitempty"`
	WeaponPad string `json:"weaponPad,omitempty"`
	Effect    string `json:"effect"`
	// Looping: the effect restarts after its last event; Parallel: its events play together
	// instead of one after the other.
	Looping  bool       `json:"looping"`
	Parallel bool       `json:"parallel"`
	Events   []PadEvent `json:"events"`
	// ShotLights: the effect's cheap lights (`gldf` parts) as the weapon idle and shot effects serve
	// theirs (ShotLight: the part's event, timing, location, camera mode and offset, and the light's
	// color, intensity and radius functions), read by the Library (readShotLights). The view draws
	// them through the light pool as the idle path does. Empty when the Library cannot open.
	ShotLights []PadLight `json:"shotLights,omitempty"`
}

// PadLight is one cheap light of a pad glow: the light as a shot effect serves it (readShotLights:
// the part's event, location, camera mode and offset) and its camera distance fade (start, end;
// gldf +0x94, +0x98).
type PadLight struct {
	CameraFade [2]float32 `json:"cameraFade"`
	ShotLight
}

// PadEvent is one event of the pad effect: its delay and duration bounds (seconds) and its parts.
type PadEvent struct {
	Delay    [2]float32         `json:"delay"`
	Duration [2]float32         `json:"duration"`
	Lights   []himap.CheapLight `json:"lights"`
	Flares   []PadFlare         `json:"flares"`
	// Volumes: the light volumes the event's generators draw (light_volume.go: the upward cone).
	Volumes []LightVolume `json:"volumes"`
}

// PadFlare is one lens flare of the pad: its part's radius modifier, its root and its drawn
// reflections.
type PadFlare struct {
	Lens           string          `json:"lens"`
	RadiusModifier [2]float32      `json:"radiusModifier"`
	Flags          uint16          `json:"flags"`
	Falloff        [2]float32      `json:"falloff"` // falloff, cutoff angles (radians)
	FarFade        [2]float32      `json:"farFade"`
	NearFade       [2]float32      `json:"nearFade"`
	Occlusion      FlareOcclusion  `json:"occlusion"`
	Reflections    []PadReflection `json:"reflections"`
}

// FlareOcclusion is a lens flare's occlusion test box (the lens tag's OCCLUSION block, Z-15
// lens.xml): the exe (0x14048c56c, 0x14048cc7b-0x14048cca7 and 0x14048da6e) sizes it as the
// reflection Reflection's radius times InnerRadius, then scales it so its on-screen size stays
// within Pixels (min, max); Offset moves it along Direction (0 toward the viewer, 1 the marker's
// forward, 2 none: 0x14048ccc4-0x14048cd67).
type FlareOcclusion struct {
	Reflection uint8 `json:"reflection"`
	// ReflectionRadius: that reflection's radius (its curve's max), indexed in the tag's own
	// reflection list (a "do not render" reflection counts); 0 when the index is out of range.
	ReflectionRadius float32    `json:"reflectionRadius"`
	InnerRadius      float32    `json:"innerRadius"`
	Pixels           [2]float32 `json:"pixels"`
	Offset           float32    `json:"offset"`
	Direction        uint16     `json:"direction"`
	// ReflectionIntensity and ReflectionScale: that same reflection's intensity curve max and its
	// scale X / Y curve maxima. The exe (infinite-library coverage-lens.md "Visibility rule") drops
	// the whole flare when the occlusion reflection's intensity or radius is <= 0 (0x14048c945),
	// estimates the box's pixels as r * 0.5 * (H * scaleX + W * scaleY) / w and spans the box
	// (+-r * scaleX, +-r * scaleY). Both 0 when the index is out of range.
	ReflectionIntensity float32    `json:"reflectionIntensity"`
	ReflectionScale     [2]float32 `json:"reflectionScale"`
	// FalloffFunction: the lens root's falloff function (+0x7c enum), the curve the smoothed
	// visible fraction goes through before it multiplies every reflection's intensity.
	FalloffFunction uint16 `json:"falloffFunction"`
}

// flareOcclusionOf is `l`'s occlusion box as served.
func flareOcclusionOf(l *himap.LensFlare) FlareOcclusion {
	o := FlareOcclusion{Reflection: l.OcclusionReflection, InnerRadius: l.OcclusionInnerRadius, Pixels: l.OcclusionPixels,
		Offset: l.OcclusionOffset, Direction: l.OcclusionDirection, FalloffFunction: l.FalloffFunction}
	if i := int(l.OcclusionReflection); i < len(l.Reflections) {
		r := l.Reflections[i]
		o.ReflectionRadius = r.Radius.Max
		o.ReflectionIntensity = r.Intensity.Max
		o.ReflectionScale = [2]float32{r.ScaleX.Max, r.ScaleY.Max}
	}
	return o
}

// PadReflection is one drawn reflection, its texture, and whether the texture is sampled
// through an sRGB view (its bitmap's color space).
type PadReflection struct {
	himap.LensReflection
	Texture string `json:"texture"`
	SRGB    bool   `json:"srgb"`
}

// readPadGlows reads every pad kind's glow and writes their textures into dir; a kind whose effect
// the game holds no readable one of is left out (the view draws none for it). Each glow's cheap
// lights come from the Library's readers over the game's modules (gameRoot, module); without them
// a glow keeps its other parts.
func readPadGlows(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string) []PadGlow {
	var gm *library.Game
	if gameRoot != "" {
		ix, g, err := openEffectModules(ctx, true, gameRoot, module)
		if err != nil {
			slog.WarnContext(ctx, "pad glow cheap lights unavailable", "err", err)
		} else {
			defer closeModuleIndex(ctx, ix)
			if g != nil {
				gm = g
				defer func() { _ = gm.Close() }()
			}
		}
	}
	out := []PadGlow{}
	for _, k := range padKinds {
		if g := readPadGlow(ctx, a, dir, k); g != nil {
			g.ShotLights = padShotLights(ctx, gm, k.effect)
			out = append(out, *g)
		}
	}
	return out
}

// padShotLights reads effect `id`'s cheap lights through the Library (nil without it), as the shot
// effects read theirs (shotReader.lights).
func padShotLights(ctx context.Context, gm *library.Game, id uint32) []PadLight {
	if gm == nil {
		return nil
	}
	pe, err := gm.ParticleEffect(id)
	if pe == nil || (err != nil && !errors.Is(err, library.ErrNoParticles)) {
		return nil
	}
	fades := map[string][2]float32{}
	read := func(lid uint32) (*library.CheapLight, error) {
		l, err := gm.CheapLight(lid)
		if err == nil && l != nil {
			fades[fmt.Sprintf("%08x", lid)] = l.CameraFade
		}
		return l, err
	}
	var out []PadLight
	for _, l := range readShotLights(ctx, pe, read) {
		out = append(out, PadLight{CameraFade: fades[l.Light], ShotLight: l})
	}
	return out
}

// readPadGlow reads one pad kind's glow; nil when its effect is unreadable.
func readPadGlow(ctx context.Context, a *himap.Arsenal, dir string, k padKind) *PadGlow {
	events, looping, parallel, err := a.EffectEventsOf(k.effect)
	if err != nil {
		slog.WarnContext(ctx, "pad glow effect unreadable", "effe", fmt.Sprintf("%08x", k.effect), "err", err)
		return nil
	}
	out := &PadGlow{WeaponPad: k.weaponPad, Effect: fmt.Sprintf("%08x", k.effect), Looping: looping, Parallel: parallel}
	if k.forgeType != 0 {
		out.ForgeType = fmt.Sprintf("%08x", k.forgeType)
	}
	w := effectWriter{a: a, dir: dir, written: map[string]bool{}}
	for _, ev := range events {
		pe := PadEvent{Delay: ev.Delay, Duration: ev.Duration}
		for _, part := range ev.Lights {
			l, err := a.CheapLightTag(part.Type)
			if err != nil {
				slog.WarnContext(ctx, "pad cheap light unreadable", "gldf", fmt.Sprintf("%08x", part.Type), "err", err)
				continue
			}
			pe.Lights = append(pe.Lights, *l)
		}
		for _, part := range ev.Generators {
			raw, err := a.TagGenerateur(part.Type)
			if err != nil {
				slog.WarnContext(ctx, "pad generator absent", "efge", fmt.Sprintf("%08x", part.Type), "err", err)
				continue
			}
			vols, err := readLightVolumes(raw)
			if err != nil {
				slog.WarnContext(ctx, "pad generator is not a readable light volume", "efge", fmt.Sprintf("%08x", part.Type), "err", err)
				continue
			}
			pe.Volumes = append(pe.Volumes, vols...)
		}
		for _, part := range ev.Lenses {
			if f, ok := padFlare(ctx, a, w, part); ok {
				pe.Flares = append(pe.Flares, f)
			}
		}
		out.Events = append(out.Events, pe)
	}
	return out
}

// padFlare reads one lens part and writes its reflections' textures; false when unreadable.
func padFlare(ctx context.Context, a *himap.Arsenal, w effectWriter, part himap.EffectPart) (PadFlare, bool) {
	l, err := a.LensFlareTag(part.Type)
	if err != nil {
		slog.WarnContext(ctx, "pad lens flare unreadable", "lens", fmt.Sprintf("%08x", part.Type), "err", err)
		return PadFlare{}, false
	}
	f := PadFlare{Lens: fmt.Sprintf("%08x", part.Type), RadiusModifier: part.Radius, Flags: l.Flags,
		Falloff: [2]float32{l.FalloffAngle, l.CutoffAngle}, FarFade: l.FarFade, NearFade: l.NearFade, Occlusion: flareOcclusionOf(l)}
	for _, r := range l.Reflections {
		if r.Flags&himap.LensReflectionNoRender != 0 {
			continue
		}
		file, _, _, err := w.texture(r.Bitmap)
		if err != nil {
			slog.WarnContext(ctx, "pad flare texture unreadable", "bitm", fmt.Sprintf("%08x", r.Bitmap), "err", err)
			continue
		}
		srgb, _, err := a.EspaceBitmap(r.Bitmap)
		if err != nil {
			slog.WarnContext(ctx, "pad flare texture space unreadable", "bitm", fmt.Sprintf("%08x", r.Bitmap), "err", err)
			continue
		}
		f.Reflections = append(f.Reflections, PadReflection{LensReflection: r, Texture: file, SRGB: srgb})
	}
	return f, true
}
