// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// idle_effects.go — the particle effects a weapon carries while it is held (the Shock Rifle's
// electricity around its barrel housing), read from its `weap` tag down to the numbers the view
// simulates (himap.EffetDeParticules), with the textures and particle meshes they draw.
//
// An effect is kept when its attachment is scaled by a weapon function (the Shock Rifle's
// `fx_ready`) and every one of its particle systems is readable: a particle whose shader layout is
// not known, or a property function of a kind the view does not evaluate, leaves the system out
// (logged), never guessed. The view draws only what this index names.
package weapons

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"image/draw"
	"image/png"
	"log/slog"
	"math"
	"path/filepath"
	"regexp"

	"github.com/JGtm/halo-infinite-files-reader/mapvar"
	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/JGtm/halo-infinite-map-images/library"

	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
)

// IdleEffect is one effect a weapon attaches: the functions that scale it, the markers its
// systems are emitted at, and its systems.
type IdleEffect struct {
	Effect       string   `json:"effect"`
	Variants     []string `json:"variants,omitempty"`
	DrawnVariant string   `json:"drawnVariant,omitempty"`
	// ScaleA, ScaleB: the weapon functions scaling the effect (its A scale also starts and stops
	// it), by name (functionName).
	ScaleA string `json:"scaleA"`
	ScaleB string `json:"scaleB"`
	// Functions: the weapon's object functions the scales read, by name.
	Functions []IdleFunction `json:"functions"`
	// Markers: per location name, the marker instances of the weapon's third-person model, model
	// space at its rest pose (the marker's node chain, then the marker), GLB axes; MarkerRotations:
	// their rotations, same order, quaternions (x, y, z, w) in GLB axes (the Heatwave's fin markers turn
	// a quarter about up, so its vent points out of the fins). The systems emit at every instance.
	Markers         map[string][][3]float64 `json:"markers"`
	MarkerRotations map[string][][4]float64 `json:"markerRotations"`
	// ReloadFunctions: the animation functions the weapon's own graph sets through its reload
	// animations (himap.ReloadFunctions), by name, where every reload animation holds one
	// value over all its frames (the Heatwave's and the Cindershot's animation_event_function_variant_switch,
	// 1); the view feeds them while the holder reloads.
	ReloadFunctions map[string]float64 `json:"reloadFunctions,omitempty"`
	// Magazine: the rounds the weapon's first magazine holds loaded (its tag's `rounds loaded
	// maximum`), the denominator of the engine's primary_ammunition; 0 (left out) without one.
	Magazine   int              `json:"magazine,omitempty"`
	Systems    []IdleSystem     `json:"systems"`
	Marker     string           `json:"marker,omitempty"`
	Generators []GeneratorEntry `json:"generators,omitempty"`
	// Lights: the effect's cheap lights (`gldf` parts), read as a shot effect's (readShotLights); their
	// location is a marker of Markers, or Marker (the attachment's) when they name none. The Shock
	// Rifle's idle effect 1e471031 has two, its blue housing glow (c789d886 first person, 0876765a
	// third person).
	Lights []ShotLight `json:"lights,omitempty"`
	// Flares: the effect's lens flare parts (`lens`), read as a shot effect's (padFlare), each at its
	// part's location (a marker of Markers, or Marker when it names none) in its part's camera mode.
	// Read for gadget effects only (gadget_effects.go): the translocator's 75c1dbbf has five, the
	// repulsor's 7dddc2bb, the thruster's 857c9529 and the shroud's e401f773 one each.
	Flares []IdleFlare `json:"flares,omitempty"`
	// LodCutoff: the camera distance (world units) from which the effect draws nothing, the first
	// level past the first whose lod flags mark it non-rendering, its lod distance times the root's
	// global size scale (the game divides the distance by that scale times the effect's creation
	// scale, 1 for an attachment: INFERRED). Absent: always drawn. Both Oddball effects stop at 30
	// (infinite-library oddball-effect-chain.md 3.1, 12.3). The levels between (the Oddball's 15-30
	// set) are not read: LOD 0 draws there.
	LodCutoff float32 `json:"lodCutoff,omitempty"`
	// Charge: the effect is a trigger's charging effect (weap "new triggers" record +0x30,
	// library.ReadWeaponChargingEffects), not an attachment: the game keeps it on while the trigger
	// charges and holds its charge (the effect root's flags 0x1041: bit 6 force looping, bit 0 deleted
	// when it deactivates; Plasma Pistol 3515e05a). The view plays it over the film's held charges
	// (batteryGauge heldCharges) only. ChargeTime: the trigger's charging time, seconds (+0x20).
	Charge     bool    `json:"charge,omitempty"`
	ChargeTime float32 `json:"chargeTime,omitempty"`
}

// IdleFlare is one lens flare part of an idle effect: where it sits (Location, a marker StringID
// in 8 hex digits, "" for the attachment's marker), its part's camera mode (1 first person only, 2
// third person only) and the flare with its event's start and duration.
type IdleFlare struct {
	Location   string `json:"location,omitempty"`
	CameraMode int    `json:"cameraMode,omitempty"`
	ShotFlare
}

// IdleFunction is a weapon object function (weaponicons.ObjectFunction), by name.
type IdleFunction struct {
	Import      string  `json:"import"`
	Default     float32 `json:"default"`
	Export      string  `json:"export"`
	TurnOffWith string  `json:"turnOffWith,omitempty"`
	Invert      bool    `json:"invert,omitempty"`
	// Mapping: the function's mapping of its import (its `default function`, decoded as a particle
	// property: Min + (Max - Min) x the curve at the import's value); absent for the identity 0..1
	// and for a mapping of a kind not decoded (logged), which the view reads as the identity.
	Mapping *himap.FonctionParticule `json:"mapping,omitempty"`
}

// mappingIdentity is the identity function type (the engine's mapping type 0).
const mappingIdentity = 0

// mappingConstant is the constant function type (mapping type 1; the view's FN_CONSTANT).
const mappingConstant = 1

// mappingOf decodes an object function's mapping; nil for the identity 0..1 (or no mapping), and
// for a kind not decoded (ok false).
func mappingOf(b []byte) (m *himap.FonctionParticule, ok bool) {
	if len(b) == 0 {
		return nil, true
	}
	f, err := himap.DecodeMappingFunction(b)
	if err != nil {
		return nil, false
	}
	if f.Type == mappingIdentity && !f.Ranged && f.Min == 0 && f.Max == 1 {
		return nil, true
	}
	return &f, true
}

// IdleSystem is a particle system, its vectors in GLB axes.
type IdleSystem struct {
	Location         string      `json:"location"`
	Event            int         `json:"event"`
	EventFlags       int         `json:"eventFlags"`
	EventDuration    [2]float32  `json:"eventDuration"`
	CoordinateSystem int         `json:"coordinateSystem"`
	CameraMode       int         `json:"cameraMode"`
	Flags            uint32      `json:"flags"`
	SizeScale        float32     `json:"sizeScale"`
	Emitter          IdleEmitter `json:"emitter"`
	Render           IdleRender  `json:"render"`
	Particle         string      `json:"particle"`
	// CameraRange: the system's own camera range (flags bit 23), replacing its effect's for the
	// camera distance input; absent when the effect's applies.
	CameraRange *[2]float32 `json:"cameraRange,omitempty"`
	// Priority, GameMode, Accessibility, BoundRadius, CameraOffset, NearFade and FarFade
	// ({cutoff, range}, world units): the system record's own fields (library ParticleSystem, Z-15
	// effe.xml order); absent when zero. The fades come from both readers (himap's since
	// onyx/nit-grenades2, audit row 11); the other fields from the Library reader only.
	Priority      int         `json:"priority,omitempty"`
	GameMode      int         `json:"gameMode,omitempty"`
	Accessibility int         `json:"accessibility,omitempty"`
	BoundRadius   float32     `json:"boundRadius,omitempty"`
	CameraOffset  float32     `json:"cameraOffset,omitempty"`
	NearFade      *[2]float32 `json:"nearFade,omitempty"`
	FarFade       *[2]float32 `json:"farFade,omitempty"`
	// EventStart: seconds after its effect starts that the system's event starts (eventStarts: its
	// delay's minimum, after the earlier events for a sequential level of detail, as the effect's
	// cheap lights start); set on shot effects (withEventStarts), absent when 0. The view starts a
	// one-shot play of the system then (simulateOnce).
	EventStart float32 `json:"eventStart,omitempty"`
	// EffectScale: the system's effect's instance scale, effect +0x34 = the effe root's global size
	// scale (+0x3c) x the creation scale (1.0, INFERRED for every spawn the view plays); absent when
	// 1. The vertex program divides the near-fade depth by it (effectSizeScaleInverse, 0x14057f1aa)
	// and multiplies the camera offset shift by it (sizeScale = effect +0x34 x system +0x3c,
	// 0x14057f196): infinite-library effect-placement-flags.md 7b, 7c. Spike ab351e9c 0.5, Frag
	// 61b3e97b 1 (withEffectScale).
	EffectScale float32 `json:"effectScale,omitempty"`
}

// withEffectScale sets each system's EffectScale from `pe`'s global size scale; a scale that is
// not positive, or is 1, is left out (the view reads absent as 1).
func withEffectScale(systems []IdleSystem, pe *library.ParticleEffect) {
	if pe == nil {
		return
	}
	s := pe.GlobalSizeScale
	if !(s > 0) || s == 1 {
		s = 0
	}
	for i := range systems {
		systems[i].EffectScale = s
	}
}

// fadeOf is a system's {cutoff, range} fade, nil when both are zero.
func fadeOf(f [2]float32) *[2]float32 {
	if f == [2]float32{} {
		return nil
	}
	return &f
}

// IdleEmitter is himap.EmetteurParticules with its vectors in GLB axes (axisScale swizzled, the
// directions turned).
type IdleEmitter struct {
	Flags               int                                `json:"flags"`
	Appearance          uint32                             `json:"appearance"`
	ParticleFlags       uint32                             `json:"particleFlags"`
	Shape               int                                `json:"shape"`
	AxisScale           [3]float32                         `json:"axisScale"`
	Direction           [3]float32                         `json:"direction"`
	StartingInterpolant [3]float32                         `json:"startingInterpolant"`
	Billboard           int                                `json:"billboard"`
	Properties          map[string]himap.FonctionParticule `json:"properties"`
	// RelativeAngles: the emitter's relative direction, Euler triples A and B (yaw, pitch, roll,
	// radians, Halo's object convention, the placement's: not swizzled), emitter +0x11c and +0x128.
	// The engine turns the emitter's frame by A blended toward B by the relativeDirection property's
	// output (infinite-library docs/research/levl-effect-matrix.md). Omitted when all six are 0 (the
	// emitter's frame is its location's), so most entries keep their shape.
	RelativeAngles *[2][3]float32 `json:"relativeAngles,omitempty"`
	// ParticleCenterOffset: the emitter's "particle center offset" (+0x194, cx, cy), always written
	// (schema 118). The engine draws a sprite's quad from the prt3's rect z, w with x = -(cx + 0.5) x z
	// and y = 2 cy - 1 (0x14082ffe8; infinite-library oddball-materials.md section 4, CONFIRMED); the
	// prt3's own center offset (IdleRender.CenterOffset) does not move the quad.
	ParticleCenterOffset [2]float32 `json:"particleCenterOffset"`
	// AngleFadeRange and AngleFadeCutoff: the emitter's "angle fade range" (+0xdc) and "angle fade
	// cutoff" (+0xe0), degrees as stored (schema 132), absent when 0. With appearance bit 5 the sprite
	// vertex program 8b9fc04d (L1461-L1484) multiplies the particle's alpha by
	// saturate((pi/2 - cutoff - acos(|dot(normalize(P' - eye), N)|)) / max(range, 1e-4)), both in
	// radians (infinite-library camera-distance-curve.md, 2026-12-16, CONFIRMED).
	AngleFadeRange  float32 `json:"angleFadeRange,omitempty"`
	AngleFadeCutoff float32 `json:"angleFadeCutoff,omitempty"`
	// The motion fields an emitter read through the Library carries (infinite-library
	// docs/research/particle-motion.md, 46731893); absent for himap's reader, which reads none:
	// EmitterFlags, Z-15's "emitter flags" (+0x78: 0x04 emitted inside the shape, 0x08 override
	// direction); EndingInterpolant, the translational offset's ending interpolant (the spawn
	// point's offset is lerp(StartingInterpolant, EndingInterpolant, translationalOffset)), left
	// out when it equals the starting one; AccelerationStart and AccelerationEnd, the
	// self-acceleration's interpolants (a = lerp(Start, End, selfAcceleration), in the particle's
	// storage space: world axes for a world-coordinate system), left out when both are zero.
	// Vectors in GLB axes.
	EmitterFlags      int         `json:"emitterFlags,omitempty"`
	EndingInterpolant *[3]float32 `json:"endingInterpolant,omitempty"`
	AccelerationStart *[3]float32 `json:"accelerationStart,omitempty"`
	AccelerationEnd   *[3]float32 `json:"accelerationEnd,omitempty"`
	// TintOverrideMode and Tint2OverrideMode: the emitter's color override enums for its tint and
	// tint 2 (+0x454, +0x47c; 0 None, 1 and 2 Color Override 1 and 2, 3 Team Color, 4 DWS Sun
	// Color), read through the Library reader only; EmitterFlags bit 4 (0x10) says the override
	// multiplies the authored color instead of replacing it (infinite-library coverage-effe.md
	// "tintOverrideMode/tint2OverrideMode resolved"). Absent when 0.
	TintOverrideMode  int `json:"tintOverrideMode,omitempty"`
	Tint2OverrideMode int `json:"tint2OverrideMode,omitempty"`
	// MovementGravity, MovementDrag and MovementRotationalDrag: the physics movement (parameters 0,
	// 1 and 2; library pmov.go) of the emitter's own inline movement struct (emitter +0x3cc, its
	// movements at +0x400), the GPU update's slots 17, 18, 19. Never the movement template's (`pmov`
	// at +0x3dc): the game does not read it for these (effects-gaps.md "Particle gravity" section 4,
	// CONFIRMED). Each step the game does v.z -= dt gravity 4.1712594, v *= 1 - dt drag, rotation
	// rate *= 1 - dt rotationalDrag (CONFIRMED). Absent when the value is a constant 0 or the
	// emitter's own block lacks it (the slot is then 0).
	MovementGravity        *himap.FonctionParticule `json:"movementGravity,omitempty"`
	MovementDrag           *himap.FonctionParticule `json:"movementDrag,omitempty"`
	MovementRotationalDrag *himap.FonctionParticule `json:"movementRotationalDrag,omitempty"`
	// Effects: the child effects (`effe`, 8 hex digits) the emitter's effect list names (+0xe4,
	// library ParticleEmitter.Effects), in record order, schema 135: each particle the emitter spawns
	// carries them. A system flagged "don't render system" (systemDontRender) with children is a
	// carrier: the game simulates its particles and draws only what they carry. Absent when empty.
	Effects []string `json:"effects,omitempty"`
}

// relativeAnglesOf is an emitter's RelativeAngles entry: nil when every angle is 0.
func relativeAnglesOf(a [2][3]float32) *[2][3]float32 {
	if a == ([2][3]float32{}) {
		return nil
	}
	return &a
}

// IdleRender is how a particle draws: its textures (library files), shader constants, blend mode
// and mesh (a library file, "" for a sprite).
type IdleRender struct {
	Appearance uint32 `json:"appearance"`
	BlendMode  int    `json:"blendMode"`
	Shader     string `json:"shader"`
	// Program: the Library's program family of the shader (sprite, flow, mesh, heat, distortion,
	// reflect; library.ParticleLook.Program), for an effect read through the Library's readers
	// (lib_effects.go); "" for himap's, which the view knows by Shader.
	Program   string               `json:"program,omitempty"`
	Textures  []IdleTexture        `json:"textures"`
	Constants map[string][]float64 `json:"constants"`
	Model     string               `json:"model,omitempty"`
	// CenterOffset: the quad/mesh's own drawn center, offset (x, y) from the particle's position in
	// its own local billboard plane (library.ParticleLook.CenterOffset, particle_look.go "CENTER
	// OFFSET"); omitted (zero value) for the 86.8% of real tags that never set it, and for every
	// system read through himap (effet_arme.go does not decode this field). No axis swap: unlike a
	// marker position or direction, both components are scalars along the particle's own unit
	// billboard basis (computed independently in GLB axes by particleDraw3d.ts), not raw Halo-axes
	// vector components, so gltf32 does not apply here.
	CenterOffset [2]float32 `json:"centerOffset,omitempty"`
	// SpriteRect: the sprite quad's corner rect, offset (x, y) and scale (z, w) in units of the
	// particle's size (library.ParticleLook.SpriteRect, the prt3's runtime gpu_sprite_array, which
	// the particle vertex program reads as spriteOffsetAndScale). Omitted for the square
	// (-1, -1, 2, 2), the view's default, for a tag without a sprite record and for every system read
	// through himap. Scalars along the quad's own axes, so no axis swap.
	SpriteRect *[4]float32 `json:"spriteRect,omitempty"`
}

// spriteRectOf is the exported sprite rect of `r`: nil for none (zero) or the square default.
func spriteRectOf(r [4]float32) *[4]float32 {
	if r == ([4]float32{}) || r == ([4]float32{-1, -1, 2, 2}) {
		return nil
	}
	return &r
}

// IdleTexture is a bound texture: its shader name, its file (the layers of an array stacked top to
// bottom) and its layer count. SRGB: the shader samples it through an sRGB view (its bitmap's
// curve), so its texels are decoded to linear; Signed: its format is signed, written (v + 1) / 2.
type IdleTexture struct {
	Name   string `json:"name"`
	File   string `json:"file"`
	Layers int    `json:"layers"`
	SRGB   bool   `json:"srgb"`
	Signed bool   `json:"signed"`
	// Mono: a one-channel format, which the game replicates into R, G, B and A; the PNG holds it as
	// R=G=B=value, A=255, so the view reads its alpha from R where the shader reads the sample's A.
	Mono bool `json:"mono,omitempty"`
	// Swizzle: how the pixel program reads the PNG's channels, by the bitmap's format (shot tracers
	// only, tracer_look.go); absent: the view's own reading.
	Swizzle *TextureSwizzle `json:"swizzle,omitempty"`
}

// The library's effect file names. Every writer takes its name from one of these, and the routes serve
// only what effectFilePattern matches: a new form goes in both, and in TestEffectFile.
func effectTextureFile(id uint32) string { return fmt.Sprintf("fx-%08x.png", id) }

// effectAlphaTextureFile: an a8_unorm bitmap written as the GPU samples it (alphaOnlyTexture).
func effectAlphaTextureFile(id uint32) string { return fmt.Sprintf("fx-%08x-a8.png", id) }

// effectModelFile: a particle mesh (pmdf).
func effectModelFile(id uint32) string { return fmt.Sprintf("fx-%08x.bin", id) }

// effectFilePattern matches those names and nothing else.
var effectFilePattern = regexp.MustCompile(`^fx-[0-9a-f]{8}(\.bin|(-a8)?\.png)$`)

// libIdleEffects: the idle effects himap reads none of are taken through the Library's readers
// (the Energy Sword's plasma, 1dc92177 and 308e2e2d). Held back between 527b82e8 and the port of
// infinite-library ede2f16 (its ribbon drew as a black band turned from the blade): on again.
const libIdleEffects = true

// EffectFile says whether name is an effect file of the library.
func EffectFile(name string) bool { return effectFilePattern.MatchString(name) }

// effectTextureSide caps an effect texture's side (the arcs are 512, the palette 448).
const effectTextureSide = 512

// knownFunctionNames are the engine names the view feeds or the Shock Rifle's functions export;
// a StringID outside it is written as #<hex>.
var knownFunctionNames = func() map[uint32]string {
	out := map[uint32]string{}
	for _, n := range []string{"ready", "is_reloading", "primary_ammunition", "secondary_ammunition", "camo",
		"active_camo", "zoom", "secondary_charged", "fx_ready", "fx_reloading", "fx_ammo", "fx_zoom",
		"illumination", "heat", "primary_charged", "overheated", "power",
		// Cracked from the game binary's strings (the Heatwave's functions, 2ac9c2ff).
		"fx_reload", "fx_camo_off", "animation_event_function_variant_switch", "alt_fire",
		// The object state imports the view feeds (infinite-library a73e454): the Energy Sword's idle
		// plasma turns off with 1 - age.
		"age", "turned_on", "stowed", "alive",
		// The Spartan biped's shield functions (shield_health.go; infinite-library shield-break.md,
		// cracked from the exe's object function names).
		"shield_effects_vitality", "shield_vitality", "body_vitality", "fx_camo", "active_camouflage",
		// The weapon imports firing effects' scale overrides read (effect_scales.go; infinite-library
		// firing-effect-scales.md: 877f91ef, c29e6e52).
		"zoom_level", "precision_aim_percent"} {
		out[uint32(mapvar.LabelHash(n))] = n
	}
	return out
}()

// functionName is the engine name of the StringID v ("" for 0).
func functionName(v uint32) string {
	if v == 0 {
		return ""
	}
	if n, ok := knownFunctionNames[v]; ok {
		return n
	}
	return fmt.Sprintf("#%08x", v)
}

// openEffectModules opens the module index the effect passes read tags from and, when
// wantLibrary, the Library's readers they need (the Library reads particle systems and object
// chains himap cannot): the map's module plus the game's globals. gm is nil when the Library
// cannot open (a caller that needs it then reports the failure; a weapon pass falls back to himap).
func openEffectModules(ctx context.Context, wantLibrary bool, gameRoot, module string) (ix *himap.ModuleIndex, gm *library.Game, err error) {
	paths, err := himap.GeometrySearchPathMonde(gameRoot, module)
	if err != nil {
		return nil, nil, err
	}
	ix, err = himap.NewModuleIndex(paths...)
	if err != nil {
		return nil, nil, fmt.Errorf("module index: %w", err)
	}
	if !wantLibrary {
		return ix, nil, nil
	}
	if gm, err = library.OpenModules(paths...); err != nil {
		slog.WarnContext(ctx, "library readers unavailable", "err", err)
		gm = nil
	}
	return ix, gm, nil
}

// readIdleEffects reads the idle effects of every weapon key and writes their files into dir. The
// map is never nil; a weapon without one is left out.
func readIdleEffects(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string, keys []string) (map[string][]IdleEffect, error) {
	ix, gm, err := openEffectModules(ctx, libIdleEffects, gameRoot, module)
	if err != nil {
		return nil, err
	}
	defer closeModuleIndex(ctx, ix)
	out := map[string][]IdleEffect{}
	w := effectWriter{a: a, dir: dir, written: map[string]bool{}}
	// The Library reads idle particle systems himap cannot decode.
	if gm != nil {
		w.gm = gm
		defer func() { _ = gm.Close() }()
	}
	for _, key := range keys {
		id, err := parseKey(key)
		if err != nil {
			return nil, err
		}
		raw, err := ix.Extract(id)
		if err != nil {
			continue
		}
		effects, err := w.effectsOf(ctx, id, raw)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			// One weapon's unreadable effect must not fail every weapon's build: that weapon
			// keeps no idle effect, like a weapon without one (00016415 on the 2026-11-23 install
			// hits "unreadable mode markers: block of 3920676029 bytes").
			slog.WarnContext(ctx, "weapon idle effects unreadable, skipped", "weapon", key, "err", err)
			continue
		}
		if len(effects) > 0 {
			out[key] = effects
		}
	}
	slog.InfoContext(ctx, "weapon idle effects read", "weapons", len(keys), "with_effect", len(out))
	return out, nil
}

// effectWriter writes the effect files of one build (each file once).
type effectWriter struct {
	a       *himap.Arsenal
	dir     string
	written map[string]bool
	// gm: the Library's readers for the idle effects himap does not read (nil: himap only).
	gm *library.Game
	// withFlares: idle effects also read their lens flare parts (IdleEffect.Flares); the gadget
	// pass sets it (gadget_effects.go), the weapons' leaves it off.
	withFlares bool
}

// effectsOf reads the idle effects of the weapon `weap` (its tag `raw`): the weapon-only parts
// (its object functions, its model, its reload functions and magazine) plus the shared idle-effect
// path (idleEffects) with the weapon's rule of dropping an unscaled attachment.
func (w effectWriter) effectsOf(ctx context.Context, weap uint32, raw []byte) ([]IdleEffect, error) {
	parsed, err := library.ReadWeaponEffects(weap, raw)
	if err != nil || len(parsed.Attachments) == 0 {
		return nil, nil //nolint:nilerr // a weapon without readable attachments has no idle effect
	}
	fns, err := weaponicons.ReadObjectFunctions(raw)
	if err != nil {
		slog.WarnContext(ctx, "weapon functions unreadable", "weapon", fmt.Sprintf("%08x", weap), "err", err)
		return nil, nil
	}
	mode, ok := w.a.ModeleDeLArme(weap)
	if !ok {
		return nil, nil
	}
	reloadFns := w.reloadFunctions(ctx, weap)
	magazine, err := weaponicons.ReadMagazineSize(raw)
	if err != nil {
		slog.WarnContext(ctx, "weapon magazine unreadable", "weapon", fmt.Sprintf("%08x", weap), "err", err)
	}
	out, err := w.idleEffects(ctx, weap, parsed, mode, fns, true, reloadFns, magazine)
	if err != nil {
		return nil, err
	}
	charging, err := w.chargingEffects(ctx, weap, raw, mode, fns)
	if err != nil {
		return nil, err
	}
	return append(out, charging...), nil
}

// chargingEffects reads the charging effect of each trigger of the weapon `weap` (its tag `raw`) as
// an idle effect marked Charge: its systems sit at their own locations (the Plasma Pistol's
// 3515e05a at 4232aaa1, first person event 0, third person event 1), with its cheap lights and each
// system's eventStart. It has no attachment scale: the view sets its A and B scales from the held
// charge (scale A, input 13, drives the systems' emission rate, size and intensity).
func (w effectWriter) chargingEffects(ctx context.Context, weap uint32, raw []byte, mode uint32, fns []weaponicons.ObjectFunction) ([]IdleEffect, error) {
	triggers, err := library.ReadWeaponChargingEffects(weap, raw)
	if err != nil {
		slog.WarnContext(ctx, "weapon triggers unreadable", "weapon", fmt.Sprintf("%08x", weap), "err", err)
		return nil, nil
	}
	var out []IdleEffect
	seen := map[uint32]bool{}
	for _, tr := range triggers {
		if tr.Effect == 0 || seen[tr.Effect] {
			continue
		}
		seen[tr.Effect] = true
		parsed := &library.WeaponEffects{ID: weap, Attachments: []library.EffectAttachment{{Effect: tr.Effect}}}
		effects, err := w.idleEffects(ctx, weap, parsed, mode, fns, false, nil, 0)
		if err != nil {
			return nil, err
		}
		for i := range effects {
			e := &effects[i]
			e.Charge, e.ChargeTime = true, tr.Time
			if w.gm != nil {
				if pe, perr := w.gm.ParticleEffect(tr.Effect); pe != nil && (perr == nil || errors.Is(perr, library.ErrNoParticles)) {
					withEventStarts(e.Systems, pe)
				}
			}
			out = append(out, *e)
		}
	}
	return out, nil
}

// idleEffects turns the effect fields of one object (its attachments and object functions, already
// read) into its IdleEffects, on the render model `mode`. skipUnscaled drops an attachment without
// a scaling function (the weapon rule: not an idle effect); a gadget's glow is always on while it
// is drawn, so a gadget passes false. reloadFns and magazine are the weapon-only values the view
// feeds a held weapon (a gadget passes none).
func (w effectWriter) idleEffects(ctx context.Context, object uint32, parsed *library.WeaponEffects, mode uint32, fns []weaponicons.ObjectFunction, skipUnscaled bool, reloadFns map[string]float64, magazine int) ([]IdleEffect, error) {
	var out []IdleEffect
	// Arsenal.Arme and the first-person rig request the model variant named default.
	// When the model lacks it, the viewer falls back to default for effect selection.
	const drawn uint32 = 0x42c9679f
	for _, la := range parsed.Attachments {
		at := weaponicons.EffectAttachment{Effect: la.Effect, Marker: la.Marker, PrimaryScale: la.PrimaryScale, SecondaryScale: la.SecondScale}

		if skipUnscaled && at.PrimaryScale == 0 {
			continue // an effect without a scaling function is not an idle effect (the banner)
		}
		fx, err := w.a.EffetDeParticules(at.Effect)
		if err != nil {
			// None of its systems himap reads: the Library's readers may (the Energy Sword's plasma).
			if w.gm == nil {
				continue
			}
			e, ok, lerr := w.libIdleEffect(ctx, w.gm, at, fns, mode)
			if lerr != nil {
				return nil, lerr
			}
			if !ok {
				e, lerr = w.effect(at, fns, mode, &himap.EffetParticules{})
				if lerr != nil {
					return nil, lerr
				}
			}
			if lerr = w.addIdleGenerators(ctx, &e, at, mode); lerr != nil {
				return nil, lerr
			}
			if lerr = w.addIdleLights(ctx, &e, at, mode); lerr != nil {
				return nil, lerr
			}
			if lerr = w.addIdleFlares(ctx, &e, at, mode); lerr != nil {
				return nil, lerr
			}
			if ok || len(e.Generators) > 0 || len(e.Lights) > 0 || len(e.Flares) > 0 {
				w.setLodCutoff(&e, at.Effect)
				setIdleVariants(&e, la.Variants, drawn)
				e.ReloadFunctions = reloadFns
				e.Magazine = magazine
				out = append(out, e)
			}
			continue
		}
		for _, s := range fx.Skipped {
			slog.WarnContext(ctx, "idle effect system left out", "object", fmt.Sprintf("%08x", object),
				"effect", fmt.Sprintf("%08x", at.Effect), "why", s)
		}
		e, err := w.effect(at, fns, mode, fx)
		if err == nil && len(fx.Skipped) > 0 {
			err = w.addLibLeftOut(ctx, &e, at, mode, fx)
		}
		if err == nil {
			err = w.addIdleGenerators(ctx, &e, at, mode)
		}
		if err == nil {
			err = w.addIdleLights(ctx, &e, at, mode)
		}
		if err == nil {
			err = w.addIdleFlares(ctx, &e, at, mode)
		}
		w.setLodCutoff(&e, at.Effect)
		setIdleVariants(&e, la.Variants, drawn)
		e.ReloadFunctions = reloadFns
		e.Magazine = magazine
		if err != nil {
			return nil, err
		}
		if len(e.Systems) > 0 || len(e.Generators) > 0 || len(e.Lights) > 0 || len(e.Flares) > 0 {
			out = append(out, e)
		}
	}
	return out, nil
}

// leftOutSystems returns, in the Library's order, the Library systems of an effect that himap's
// reader did not read: every Library system whose (event, rank in the event) is not among `read`.
func leftOutSystems(read []himap.SystemeParticules, lib []library.ParticleSystem) []library.ParticleSystem {
	readSet := map[[2]int]bool{}
	for _, s := range read {
		readSet[[2]int{s.Event, s.Index}] = true
	}
	var out []library.ParticleSystem
	for _, s := range lib {
		if readSet[[2]int{s.Event, s.Index}] {
			continue
		}
		out = append(out, s)
	}
	return out
}

// addLibLeftOut adds to `e` the systems of effect `id` that himap's reader left out (fx.Skipped:
// no himap layout for their particle's shader) and the Library's readers lay out, each matched by
// its (event, rank in the event) and placed at its own marker on the render model `mode`. The Plasma
// Pistol's charging effect 3515e05a is the case: himap reads its 3 systems on bb632a18 and d0a86154
// and leaves out the 4 on c1cb53db (shader b265be7d) and 40681e64 (eba5df59), which the Library lays
// out on its sprite and selfpalette programs. Without the Library, nothing is added.
func (w effectWriter) addLibLeftOut(ctx context.Context, e *IdleEffect, at weaponicons.EffectAttachment, mode uint32, fx *himap.EffetParticules) error {
	id := at.Effect
	if w.gm == nil {
		return nil
	}
	pe, err := w.gm.ParticleEffect(id)
	if pe == nil || (err != nil && !errors.Is(err, library.ErrNoParticles)) {
		return nil //nolint:nilerr // an effect the Library cannot read keeps himap's systems alone
	}
	missing := leftOutSystems(fx.Systems, pe.Systems)
	if len(missing) == 0 {
		return nil
	}
	var locs []uint32
	for i := range missing {
		missing[i].Location = attachmentLocation(missing[i].Location, at.Marker)
		locs = append(locs, missing[i].Location)
	}
	positions, rotations, err := w.modelMarkers(mode, &himap.EffetParticules{}, locs...)
	if err != nil {
		return err
	}
	if e.Markers == nil {
		e.Markers = map[string][][3]float64{}
	}
	if e.MarkerRotations == nil {
		e.MarkerRotations = map[string][][4]float64{}
	}
	key := fmt.Sprintf("%08x", id)
	for _, s := range missing {
		loc := fmt.Sprintf("%08x", s.Location)
		if len(positions[loc]) == 0 {
			continue // the model has no such marker: nowhere to emit
		}
		sys, ok, err := w.libSystems(ctx, w.gm, key, s)
		if err != nil {
			return err
		}
		if !ok {
			continue
		}
		e.Markers[loc], e.MarkerRotations[loc] = positions[loc], rotations[loc]
		e.Systems = append(e.Systems, sys...)
	}
	return nil
}

func (w effectWriter) addIdleGenerators(ctx context.Context, e *IdleEffect, at weaponicons.EffectAttachment, mode uint32) error {
	if w.gm == nil {
		return nil
	}
	fx, err := w.gm.ParticleEffect(at.Effect)
	if err != nil && fx == nil {
		return nil
	}
	e.Generators, err = w.libGenerators(ctx, w.gm, generatorShaders{}, at.Effect, fx.Parts)
	if err != nil || len(e.Generators) == 0 {
		return err
	}
	e.Marker = fmt.Sprintf("%08x", at.Marker)
	locations := []uint32{at.Marker}
	for _, p := range fx.Parts {
		if p.Group == "efge" && p.Location != 0 {
			locations = append(locations, p.Location)
		}
	}
	positions, rotations, err := w.modelMarkers(mode, &himap.EffetParticules{}, locations...)
	if err != nil {
		return err
	}
	for k, v := range positions {
		e.Markers[k] = v
	}
	for k, v := range rotations {
		e.MarkerRotations[k] = v
	}
	return nil
}

// addIdleLights adds the effect's cheap lights (`gldf` parts, Lights) read through the Library, with
// the markers they sit at; a light without a location sits at the attachment's marker.
func (w effectWriter) addIdleLights(ctx context.Context, e *IdleEffect, at weaponicons.EffectAttachment, mode uint32) error {
	if w.gm == nil {
		return nil
	}
	fx, err := w.gm.ParticleEffect(at.Effect)
	if fx == nil || (err != nil && !errors.Is(err, library.ErrNoParticles)) {
		return nil //nolint:nilerr // an effect the Library cannot read keeps no light, as no generator
	}
	lights := readShotLights(ctx, fx, w.gm.CheapLight)
	if len(lights) == 0 {
		return nil
	}
	locations := []uint32{at.Marker}
	for _, l := range lights {
		if l.LocationID != 0 {
			locations = append(locations, l.LocationID)
		}
	}
	positions, rotations, err := w.modelMarkers(mode, &himap.EffetParticules{}, locations...)
	if err != nil {
		return err
	}
	if e.Markers == nil {
		e.Markers = map[string][][3]float64{}
	}
	if e.MarkerRotations == nil {
		e.MarkerRotations = map[string][][4]float64{}
	}
	for k, v := range positions {
		e.Markers[k] = v
	}
	for k, v := range rotations {
		e.MarkerRotations[k] = v
	}
	e.Marker = fmt.Sprintf("%08x", at.Marker)
	e.Lights = lights
	return nil
}

// addIdleFlares adds the effect's lens flare parts (Flares) read through the Library, when the
// writer reads them (withFlares), with the markers they sit at; a flare without a location sits at
// the attachment's marker. A part whose lens tag is unreadable or draws no reflection is left out
// (padFlare logs it).
func (w effectWriter) addIdleFlares(ctx context.Context, e *IdleEffect, at weaponicons.EffectAttachment, mode uint32) error {
	if w.gm == nil || !w.withFlares {
		return nil
	}
	fx, err := w.gm.ParticleEffect(at.Effect)
	if fx == nil || (err != nil && !errors.Is(err, library.ErrNoParticles)) {
		return nil //nolint:nilerr // an effect the Library cannot read keeps no flare, as no light
	}
	var flares []IdleFlare
	locations := []uint32{at.Marker}
	for _, p := range fx.Parts {
		if p.Group != "lens" {
			continue
		}
		f, ok := padFlare(ctx, w.a, w, himap.EffectPart{Type: p.ID, Radius: p.RadiusModifier})
		if !ok || len(f.Reflections) == 0 {
			continue
		}
		loc := ""
		if p.Location != 0 {
			loc = fmt.Sprintf("%08x", p.Location)
			locations = append(locations, p.Location)
		}
		flares = append(flares, IdleFlare{Location: loc, CameraMode: p.CameraMode,
			ShotFlare: ShotFlare{Start: p.Delay[0], Duration: p.Duration[0], PadFlare: f}})
	}
	if len(flares) == 0 {
		return nil
	}
	positions, rotations, err := w.modelMarkers(mode, &himap.EffetParticules{}, locations...)
	if err != nil {
		return err
	}
	if e.Markers == nil {
		e.Markers = map[string][][3]float64{}
	}
	if e.MarkerRotations == nil {
		e.MarkerRotations = map[string][][4]float64{}
	}
	for k, v := range positions {
		e.Markers[k] = v
	}
	for k, v := range rotations {
		e.MarkerRotations[k] = v
	}
	e.Marker = fmt.Sprintf("%08x", at.Marker)
	e.Flares = flares
	slog.InfoContext(ctx, "idle effect lens flares read", "effect", e.Effect, "flares", len(flares))
	return nil
}

// emitterFlagsMatcher hands each system himap reads the emitter flags (+0x78, IdleEmitter.EmitterFlags)
// and the system's own camera offset (+0x40, IdleSystem.CameraOffset) that the Library's reader reads
// for the same system: himap does not read either, and without the camera offset a system the data
// pulls toward the camera (the Oddball's `029c944c` system 1, -0.025, confirmed in
// infinite-library docs/research/oddball-fp-depth.md section 4, "camera offset (system +0x40)") stays
// at its emitted point instead. Each Library system/emitter answers once, matched on its event,
// location, particle, shape, axis scale and relative angles, in tag order (the Shock Rifle's three
// arc systems differ only by their relative angles).
type emitterFlagsMatcher struct {
	entries []libEmitterEntry
}

type libEmitterEntry struct {
	sys  library.ParticleSystem
	em   library.ParticleEmitter
	used bool
}

// emitterFlagsOf is the matcher of effect `id`, nil when the Library is not open or cannot read it.
func (w effectWriter) emitterFlagsOf(id uint32) *emitterFlagsMatcher {
	if w.gm == nil {
		return nil
	}
	fx, err := w.gm.ParticleEffect(id)
	if fx == nil || (err != nil && !errors.Is(err, library.ErrNoParticles)) {
		return nil
	}
	m := &emitterFlagsMatcher{}
	for _, s := range fx.Systems {
		for _, em := range s.Emitters {
			m.entries = append(m.entries, libEmitterEntry{sys: s, em: em})
		}
	}
	return m
}

// flags is the emitter flags and the system's camera offset of himap's system `s`, false when no
// unused Library system/emitter matches it.
func (m *emitterFlagsMatcher) flags(s himap.SystemeParticules) (int, float32, bool) {
	if m == nil {
		return 0, 0, false
	}
	for i := range m.entries {
		c := &m.entries[i]
		if c.used || c.sys.Event != s.Event || c.sys.Location != s.Location || c.sys.Particle != s.Render.Particle ||
			c.em.Shape != s.Emitter.Shape || c.em.AxisScale != s.Emitter.AxisScale || c.em.RelativeAngles != s.Emitter.RelativeAngles {
			continue
		}
		c.used = true
		return c.em.EmitterFlags, c.sys.CameraOffset, true
	}
	return 0, 0, false
}

// setIdleVariants records StringIDs in the same hexadecimal form as model variants.
func setIdleVariants(e *IdleEffect, variants []uint32, drawn uint32) {
	for _, v := range variants {
		e.Variants = append(e.Variants, fmt.Sprintf("%08x", v))
	}
	if drawn != 0 {
		e.DrawnVariant = fmt.Sprintf("%08x", drawn)
	}
}

// effect builds one IdleEffect and writes its files.
func (w effectWriter) effect(at weaponicons.EffectAttachment, fns []weaponicons.ObjectFunction, mode uint32, fx *himap.EffetParticules) (IdleEffect, error) {
	e := IdleEffect{Effect: fmt.Sprintf("%08x", at.Effect), Systems: []IdleSystem{}, ScaleA: functionName(at.PrimaryScale),
		ScaleB: functionName(at.SecondaryScale)}
	for _, f := range fns {
		m, ok := mappingOf(f.Mapping)
		if !ok {
			slog.Warn("weapon function mapping not decoded, read as the identity", "effect", e.Effect, "export", functionName(f.Export))
		}
		e.Functions = append(e.Functions, IdleFunction{Import: functionName(f.Import), Default: f.Default,
			Export: functionName(f.Export), TurnOffWith: functionName(f.TurnOffWith), Invert: f.Invert, Mapping: m})
	}
	var err error
	if e.Markers, e.MarkerRotations, err = w.modelMarkers(mode, fx, attachmentMarkers(at.Marker)...); err != nil {
		return IdleEffect{}, err
	}
	var flags *emitterFlagsMatcher
	if len(fx.Systems) > 0 {
		flags = w.emitterFlagsOf(at.Effect)
	}
	for _, s := range fx.Systems {
		f, co, matched := flags.flags(s) // matched in tag order, before a system is left out below
		s.Location = attachmentLocation(s.Location, at.Marker)
		if len(e.Markers[fmt.Sprintf("%08x", s.Location)]) == 0 {
			continue // the model has no such marker: nowhere to emit
		}
		sys, err := w.system(s)
		if err != nil {
			return IdleEffect{}, err
		}
		if matched {
			sys.Emitter.EmitterFlags = f
			sys.CameraOffset = co
		} else if flags != nil {
			slog.Warn("idle effect system without its Library emitter: emitter flags unread", "effect", e.Effect,
				"particle", fmt.Sprintf("%08x", s.Render.Particle), "event", s.Event)
		}
		e.Systems = append(e.Systems, sys)
	}
	return e, nil
}

// lodCutoffOf is an effect's LodCutoff (see IdleEffect), 0 when no level past the first is
// non-rendering.
func lodCutoffOf(fx *library.ParticleEffect) float32 {
	if fx == nil {
		return 0
	}
	scale := fx.GlobalSizeScale
	if !(scale > 0) {
		scale = 1
	}
	for k := 1; k < len(fx.LodDistances) && k < len(fx.LodNonRendering); k++ {
		if fx.LodNonRendering[k] && fx.LodDistances[k] > 0 {
			return fx.LodDistances[k] * scale
		}
	}
	return 0
}

// setLodCutoff sets e's LodCutoff and its systems' EffectScale (withEffectScale) from effect `id`
// read through the Library (none without it).
func (w effectWriter) setLodCutoff(e *IdleEffect, id uint32) {
	if w.gm == nil {
		return
	}
	fx, err := w.gm.ParticleEffect(id)
	if fx == nil || (err != nil && !errors.Is(err, library.ErrNoParticles)) {
		return
	}
	e.LodCutoff = lodCutoffOf(fx)
	withEffectScale(e.Systems, fx)
}

// attachmentLocation is where a system at location `loc` of an effect attached at `marker` plays:
// the location `replace` (54b94882) is the attachment's own marker, any other location itself.
// CONFIRMED in the exe (infinite-library oddball-effect-chain.md 12.4): the attachment update hands
// the record's marker to the creator, the datum keeps it at +0x18, and the location resolver
// 0x1404bf4d8 returns it for `replace` unless it is 0 or -1 (then `any`, which no model carries).
// The Oddball skull's flames and mesh shells (bfcde6cd at fx_root c510bc96) were left out without it.
func attachmentLocation(loc, marker uint32) uint32 {
	if loc == locationReplace && marker != 0 && marker != 0xffffffff {
		return marker
	}
	return loc
}

// attachmentMarkers is the attachment marker as an extra marker to read, none when it is unset.
func attachmentMarkers(marker uint32) []uint32 {
	if marker == 0 || marker == 0xffffffff {
		return nil
	}
	return []uint32{marker}
}

// modelMarkers reads, on the render model `mode`, every instance of the markers the systems of `fx`
// emit at (and the xtra markers): per location, model space at the rest pose (GLB axes), and their
// rotations.
func (w effectWriter) modelMarkers(mode uint32, fx *himap.EffetParticules, extra ...uint32) (map[string][][3]float64, map[string][][4]float64, error) {
	names := map[uint32]bool{}
	for _, s := range fx.Systems {
		names[s.Location] = true
	}
	for _, n := range extra {
		names[n] = true
	}
	ms, err := w.a.MarqueursDuModele(mode, names)
	if err != nil {
		return nil, nil, err
	}
	pos, rot := map[string][][3]float64{}, map[string][][4]float64{}
	for _, m := range ms {
		k := fmt.Sprintf("%08x", m.Nom)
		p, q := markerFrame(m.Model)
		pos[k] = append(pos[k], p)
		rot[k] = append(rot[k], q)
	}
	return pos, rot, nil
}

// system builds one system's entry, its vectors in GLB axes, and writes its particle's files.
func (w effectWriter) system(s himap.SystemeParticules) (IdleSystem, error) {
	r, err := w.render(s.Render)
	if err != nil {
		return IdleSystem{}, err
	}
	em := s.Emitter
	return IdleSystem{
		Location: fmt.Sprintf("%08x", s.Location), Event: s.Event, EventFlags: s.EventFlags, EventDuration: s.EventDuration,
		CoordinateSystem: s.Coordinate, CameraMode: s.CameraMode, Flags: s.Flags, SizeScale: s.SizeScale,
		Particle: fmt.Sprintf("%08x", s.Render.Particle),
		Emitter: IdleEmitter{
			Flags: em.Flags, Appearance: em.Appearance, ParticleFlags: em.ParticleFlags, Shape: em.Shape,
			AxisScale:           [3]float32{em.AxisScale[0], em.AxisScale[2], em.AxisScale[1]},
			Direction:           gltf32(em.Direction),
			StartingInterpolant: gltf32(em.StartingOffset),
			Billboard:           em.Billboard, Properties: em.Properties,
			RelativeAngles: relativeAnglesOf(em.RelativeAngles), ParticleCenterOffset: em.CenterOffset,
			AngleFadeRange: em.AngleFade[0], AngleFadeCutoff: em.AngleFade[1],
		},
		Render:      r,
		CameraRange: s.CameraRange,
		NearFade:    fadeOf(s.NearFade), FarFade: fadeOf(s.FarFade),
	}, nil
}

// render writes a particle's textures and mesh and returns its entry.
func (w effectWriter) render(r himap.RenduParticule) (IdleRender, error) {
	out := IdleRender{Appearance: r.Appearance, BlendMode: r.BlendMode, Shader: fmt.Sprintf("%08x", r.Shader), Constants: r.Constants}
	for _, t := range r.Textures {
		file, layers, mono, err := w.texture(t.Bitmap)
		if err != nil {
			return IdleRender{}, err
		}
		srgb, signed, err := w.a.EspaceBitmap(t.Bitmap)
		if err != nil {
			return IdleRender{}, err
		}
		out.Textures = append(out.Textures, IdleTexture{Name: t.Name, File: file, Layers: layers, SRGB: srgb, Signed: signed, Mono: mono})
	}
	if r.Model != 0 {
		file, err := w.model(r.Model)
		if err != nil {
			return IdleRender{}, err
		}
		out.Model = file
	}
	return out, nil
}

// texture writes the bitmap `id` as fx-<id>.png, its layers stacked top to bottom; mono says its
// format has one channel (IdleTexture.Mono).
func (w effectWriter) texture(id uint32) (file string, layers int, mono bool, err error) {
	file = effectTextureFile(id)
	first, layers, err := w.a.BitmapParticule(id, 0, effectTextureSide)
	if err != nil {
		return "", 0, false, fmt.Errorf("bitmap %08x: %w", id, err)
	}
	mono = first.Monocanal
	if w.written[file] {
		return file, layers, mono, nil
	}
	b := first.Image.Bounds()
	sheet := image.NewNRGBA(image.Rect(0, 0, b.Dx(), b.Dy()*layers))
	draw.Draw(sheet, b, first.Image, b.Min, draw.Src)
	for k := 1; k < layers; k++ {
		t, _, err := w.a.BitmapParticule(id, k, effectTextureSide)
		if err != nil {
			return "", 0, false, fmt.Errorf("bitmap %08x: %w", id, err)
		}
		if t.Image.Bounds().Dx() != b.Dx() || t.Image.Bounds().Dy() != b.Dy() {
			return "", 0, false, fmt.Errorf("bitmap %08x: layer %d of another size", id, k)
		}
		draw.Draw(sheet, image.Rect(0, k*b.Dy(), b.Dx(), (k+1)*b.Dy()), t.Image, t.Image.Bounds().Min, draw.Src)
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, sheet); err != nil {
		return "", 0, false, err
	}
	if err := w.write(file, buf.Bytes()); err != nil {
		return "", 0, false, err
	}
	return file, layers, mono, nil
}

// model writes the particle mesh `id` as fx-<id>.bin: little-endian float32 records of
// (x, y, z, u, v), GLB axes, three per triangle.
func (w effectWriter) model(id uint32) (string, error) {
	file := effectModelFile(id)
	if w.written[file] {
		return file, nil
	}
	m, err := w.a.ModeleDeParticule(context.Background(), id)
	if err != nil {
		return "", err
	}
	buf := make([]byte, 0, len(m.Triangles)*3*5*4)
	put := func(v float32) { buf = binary.LittleEndian.AppendUint32(buf, math.Float32bits(v)) }
	for _, t := range m.Triangles {
		for _, k := range t {
			p := m.Sommets[k]
			put(float32(p[0]))
			put(float32(p[2]))
			put(float32(-p[1]) + 0)
			put(m.UV[k][0])
			put(m.UV[k][1])
		}
	}
	if err := w.write(file, buf); err != nil {
		return "", err
	}
	return file, nil
}

// write writes one effect file atomically, once per build.
func (w effectWriter) write(file string, data []byte) error {
	if _, err := writeFile(filepath.Join(w.dir, file), func(out ioWriter) error {
		_, err := out.Write(data)
		return err
	}); err != nil {
		return err
	}
	w.written[file] = true
	return nil
}

// gltf32 turns a Halo-axes vector into the GLB's axes.
func gltf32(v [3]float32) [3]float32 { return [3]float32{v[0], v[2], -v[1] + 0} }
