// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// shot_effects.go — what the game draws when a weapon fires, read from its tags: the effect its
// barrel plays at the weapon's markers, the effects its projectile carries in flight, the effect
// its projectile plays where it hits, and how fast and far the projectile flies.
//
// THE CHAIN (the Shock Rifle, weap 1a22fee6, measured on the installed game 2026-11-20):
//
//	weap barrels[0]            projectile proj 96555d72; firing effects[0] effe 136580d8; a
//	                           burst of 3 shots at 60 a second, 1 projectile each, error angle 0
//	                           (weaponicons.ReadBarrelShot)
//	proj 96555d72 root         object/attachments: effe 9f69be2d (the flight effect, at the
//	                           projectile's `root`), lsnd 7bab12d7 (its sound, not read here);
//	                           object/material effects foot 6bb1cc8c; maximum range 500;
//	                           initial and final velocity 5000 world units a second; impact effect
//	                           and detonation effects none
//	foot 6bb1cc8c              per material, the effect a hit plays: `default_material` names effe
//	                           3b3d55b3 (in both of its slots that name that material)
//
// The projectile's other references are left out and named here: its submunitions (proj 232cea71,
// spawned on a hit on a valid target toward the nearest enemy within 3.5 units, draws effe b76936d8
// between the two through its `chaining attach effect`; c489908c, 1fb5f098, cb508a1a on charged or
// super-combine hits), whose targets a film does not give.
//
// THE LAYOUTS: the proj, foot and effe offsets below are the live tags' (the proj root is 3256
// bytes, 40 more than the reference layout: fields were added since). They were measured by
// aligning the community reference layout's block and reference fields on each live tag's own
// struct and tag-reference tables, and by reading the projectile's physics run (air gravity 0, air
// damage range 0..40, water gravity 0, water damage range 0..10, initial and final velocity 5000)
// whose order matches the reference exactly. Every read checks the group of the reference it
// reads, and the proj and effe roots' sizes, refusing (logged) rather than reading a moved field.
//
// SCOPE: every weapon's barrel projectile (105 distinct in this build). Its effect roles are The
// Library's (proj_effects.go): creation, detonation started / airborne / ground, attached
// continuous, impact, object impact, charged visual / detonation; a role field naming another
// group than `effe` is dropped (7 projectiles hold filler there). The material effects' default
// is the `default_material` row: no weapon projectile's table names an effect on a material 0
// row (the Library's "impact.default"), 89 of 105 name one on `default_material` (probe,
// 2026-11-22). Per-material impacts are not read: a film does not say what a shot hit.
package weapons

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"slices"
	"strconv"

	"github.com/JGtm/halo-infinite-files-reader/mapvar"
	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/JGtm/halo-infinite-map-images/library"

	"github.com/llampwall/infinite-theater-3d/internal/ekurport"
	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
)

// The live `proj` layout (see the header). The effect fields are The Library's
// (infinite-library proj_effects.go, fd5b865: measured on all 290 `proj` tags of the default and
// Forge modules); the fields both read sit at the same offsets. The velocities and range are this
// reader's own (not read by the Library).
const (
	projRootSize           = 3256
	projOffModel           = 0x078 // model (`mode`)
	projOffCreation        = 0x120 // creation effect
	projOffMaterialFx      = 0x13c // object/material effects (`foot`)
	projOffAttachments     = 0x248 // object/attachments (208 bytes an element: the type at +4)
	attachStride           = 208
	attachOffType          = 4
	projOffParent          = 0x6d0 // parent (`proj`)
	projOffSecondaryFlags  = 0x6f0 // bit 7: "is considered a grenade"
	projIsGrenadeBit       = 1 << 7
	projOffMaxRange        = 1832  // maximum range (world units)
	projOffBounceRange     = 0x72c // bounce maximum range (world units)
	projOffDetonationStart = 0x750 // detonation started effect
	projOffDetonationA     = 0x76c // detonation effect (airborne)
	projOffDetonationG     = 0x788 // detonation effect (ground)
	projOffAttachedCont    = 0x7ec // attached continuous effect (a stuck projectile's)
	projOffImpactEffect    = 0x9cc // impact effect
	projOffObjectImpact    = 0x9e8 // object impact effect
	projOffInitialSpeed    = 2784  // initial velocity (world units a second)
	projOffFinalSpeed      = 2788  // final velocity
	projOffAccelRange      = 0xb18 // acceleration range: two distances flown (world units)
	projOffMaterialFxRange = 0x958 // material effect radius: the detonation's downward ray (world units)
	projOffChargedVisual   = 0xc78 // charged visual effect
	projOffChargedDet      = 0xc94 // charged detonation effect
)

// The projectile's effect roles (The Library's `EffectsInfo.ProjectileRoles` names), each read at
// its field; "impact.default" is its material effects' default row (`readDefaultMaterialEffect`).
var projRoles = []struct {
	name string
	off  int
}{
	{"creation", projOffCreation},
	{"detonationStarted", projOffDetonationStart},
	{"detonationAirborne", projOffDetonationA},
	{"detonationGround", projOffDetonationG},
	{"attachedContinuous", projOffAttachedCont},
	{"impact", projOffImpactEffect},
	{"objectImpact", projOffObjectImpact},
	{"chargedVisual", projOffChargedVisual},
	{"chargedDetonation", projOffChargedDet},
}

// RoleImpactDefault is the role of the material effects' default row.
const RoleImpactDefault = "impact.default"

// The live `foot` layout: the root's effect slots (40 bytes each: a sounds block, then an effects
// block of 72-byte entries: the effect at +0, the material name at +56).
const (
	footOffSlots     = 16
	footSlotStride   = 40
	footSlotEffects  = 20
	footEntryStride  = 72
	footEntryOffName = 56
)

// The live `effe` root: 136 bytes, its death delay (seconds the effect lives on once its owner is
// gone) at +52.
const (
	effeRootSize      = 136
	effeOffDeathDelay = 52
)

// Groups of the references read.
const (
	groupEffect          = "effe"
	groupMaterialEffects = "foot"
	groupProjectile      = "proj"
)

// defaultMaterial is the StringID of the material a hit on an unknown surface uses.
var defaultMaterial = uint32(mapvar.LabelHash("default_material"))

// ShotTable is the shot effects of the library: per weapon key, what its shot plays; per effect
// id, the effect (shared by the weapons that play it).
type ShotTable struct {
	Weapons map[string]WeaponShot `json:"weapons"`
	Effects map[string]ShotEffect `json:"effects"`
	// Grenades: per grenade rank (the film's and `GrenadeKey`'s, "1" the plasma grenade), the
	// effects its thrown projectile carries (its attachments), drawn on it in flight and stuck.
	Grenades map[string]GrenadeShot `json:"grenades"`
	// Translocator: what the Quantum Translocator plays (translocator_effects.go): its anchor's
	// effects and its teleport's; nil when not read.
	Translocator *TranslocatorShot `json:"translocator,omitempty"`
	// ShieldDepleted: the broken shield's arcs (shield_depleted.go), played while a player's shield
	// is down and the player alive; ShieldBreak: the break's particle systems, played once at the
	// break. Nil when not read.
	ShieldDepleted *ShieldBodyEffect `json:"shieldDepleted,omitempty"`
	ShieldBreak    *ShieldBodyEffect `json:"shieldBreak,omitempty"`
	// PadItems: per equipment model key, the effects the item attaches while it sits on its pad
	// (pad_items.go: effe 7e955dc0, its line and floating icon). Absent in a library older than
	// schema 84.
	PadItems map[string]PadItemShot `json:"padItems,omitempty"`
	// EquipmentActivate: per equipment family, the effect its carried `eqip` plays on the holder at
	// each use (equipment_activate.go: abilities[0] activate effect; Active Camo's blue light in the
	// left hand). Absent in a library older than schema 91.
	EquipmentActivate map[string]*ShieldBodyEffect `json:"equipmentActivate,omitempty"`
	// KnockbackBiped: what a player the Repulsor pushes shows (the repulsor's knockback block biped
	// effect, 3c38cb9c at fx_root, equipment_activate.go). Absent in a library before schema 92.
	KnockbackBiped *ShieldBodyEffect `json:"knockbackBiped,omitempty"`
	// ThrusterEvade: what the Thruster plays at each push (equipment_activate.go: effe 244caacd and its
	// contrail generator efge 9841a91c). Absent in a library before schema 93.
	ThrusterEvade *ShieldBodyEffect `json:"thrusterEvade,omitempty"`
	// KillEffects: per `effe` (8 hex digits), each weapon kill effect of the customization globals
	// (kill_effects.go), played on the victim of a kill by a player who wears it on the kill's
	// weapon. Absent in a library before the schema that added it.
	KillEffects map[string]*ShieldBodyEffect `json:"killEffects,omitempty"`
	// EquipmentClipEffects: per equipment family, the effects its worn device's activation clips fire
	// (equipment_clip_effects.go: the translocator's forearm charge fbe195c5 and burst 22e2ca4b), per
	// clip weapon class. Absent in a library before schema 97.
	EquipmentClipEffects map[string][]DeviceClipEffects `json:"equipmentClipEffects,omitempty"`
}

// GrenadeShot is what a thrown grenade's projectile carries: its `proj` tag and its attached
// effects (the plasma grenade, proj 6071a622: effe 5740a83d, a looping flow-mapped glow sprite).
type GrenadeShot struct {
	Projectile string   `json:"projectile"`
	Flight     []string `json:"flight"`
	// Roles: the projectile's effect roles the view can draw (`projRoles`; a detonation's look is
	// "detonationGround" or "detonationAirborne"), by name.
	Roles map[string]string `json:"roles,omitempty"`
	// Idle: the effects the grenade type's equipment (`eqip`, the grenade lying on a dispenser)
	// carries as object attachments (the plasma's eqip caaadcb0: effe e633fce7, a particle
	// generator and a cheap light; the frag's bcabbe43: effe c95e667f).
	Idle []string `json:"idle,omitempty"`
	// FlightScales, IdleScales: the projectile's and the equipment's attachments with the functions
	// scaling them (attached_scales.go); nil without attachments or unreadable (the view feeds 1).
	FlightScales *AttachedScales `json:"flightScales,omitempty"`
	IdleScales   *AttachedScales `json:"idleScales,omitempty"`
	// Surface: the effects a detonation on a surface plays (`surfaceDetonation`): the projectile's
	// material effects entry for the default material, in place of its own detonation effect (the
	// Frag: 62830502 and 61b3e97b, the latter its blast at the surface normal with the scorch decal).
	Surface []string `json:"surface,omitempty"`
	// MaterialEffectRadius: the projectile's material effect radius (proj +0x958; the Frag's 0.5).
	// At detonation a loose projectile casts one ray this long straight down (exe 0x1408eed90): a
	// hit plays the surface's effects (Surface) and its ground detonation, a miss only its airborne
	// one, never both.
	MaterialEffectRadius float32 `json:"materialEffectRadius,omitempty"`
}

// grenadeEquipmentBefore is the distance, in the grenade settings (`gggl`) types block, from a
// type's equipment reference back to its projectile reference (the frag's eqip bcabbe43 at +0x76c,
// proj 580b8831 at +0x788; the plasma's eqip caaadcb0 at +0x83c, proj 6071a622 at +0x858).
const grenadeEquipmentBefore = 0x1c

// grenadeEquipment returns the equipment (`eqip`) the grenade settings tag `gggl` pairs with
// projectile `proj`: the tag reference grenadeEquipmentBefore bytes before the projectile's
// reference; 0 when there is none.
func grenadeEquipment(gggl []byte, proj uint32) uint32 {
	group := func(o int) string { return string([]byte{gggl[o+15], gggl[o+14], gggl[o+13], gggl[o+12]}) }
	for o := grenadeEquipmentBefore; o+16 <= len(gggl); o += 4 {
		if binary.LittleEndian.Uint32(gggl[o:]) != proj || group(o) != "proj" {
			continue
		}
		e := o - grenadeEquipmentBefore
		if group(e) == "eqip" {
			return binary.LittleEndian.Uint32(gggl[e:])
		}
	}
	return 0
}

// WeaponShot is what a weapon's shot plays.
type WeaponShot struct {
	// Projectile: the barrel's projectile; its velocities (world units a second) and its range.
	Projectile      string  `json:"projectile"`
	InitialVelocity float32 `json:"initialVelocity"`
	FinalVelocity   float32 `json:"finalVelocity"`
	MaxRange        float32 `json:"maxRange"`
	// BounceRange: how far the projectile flies on after a bounce (`bounce maximum range`, world units; 0:
	// none). AccelerationRange: the distances flown between which its speed goes from the initial to the
	// final velocity, linearly (proj +0xb18, +0xb1c; Library film-projectile-speed.md section 8).
	BounceRange       float32    `json:"bounceRange,omitempty"`
	AccelerationRange [2]float32 `json:"accelerationRange"`
	// The barrel's burst (weaponicons.BarrelShot): the shots one trigger pull fires (bounds), the
	// rate they are fired at (rounds a second, bounds), the projectiles each fires, the error angle
	// (radians, bounds) and the seconds before the next pull.
	ShotsPerFire       [2]int     `json:"shotsPerFire"`
	RoundsPerSecond    [2]float32 `json:"roundsPerSecond"`
	ProjectilesPerShot int        `json:"projectilesPerShot"`
	ErrorAngle         [2]float32 `json:"errorAngle"`
	FireRecovery       float32    `json:"fireRecovery"`
	// DirectionOffsets: the angles each projectile of a shot leaves at off the aim (radians, [yaw, pitch]),
	// the barrel's fixed pattern (weaponicons.BarrelShot.DirectionOffsets); absent without one.
	DirectionOffsets [][2]float32 `json:"directionOffsets,omitempty"`
	// Firing: the barrel's firing effect, played at the weapon's markers ("" without one);
	// Markers, MarkerRotations: those markers on the weapon's third-person model (as an idle
	// effect's: model space at the rest pose, GLB axes).
	Firing          string                  `json:"firing,omitempty"`
	Markers         map[string][][3]float64 `json:"markers"`
	MarkerRotations map[string][][4]float64 `json:"markerRotations"`
	// Flight: the effects the projectile carries (its attachments), at its own frame.
	Flight []string `json:"flight"`
	// FlightScales: those attachments with the projectile's functions scaling them
	// (attached_scales.go); nil without one or unreadable (the view feeds 1).
	FlightScales *AttachedScales `json:"flightScales,omitempty"`
	// Impact: the effect a hit plays ("" without one), and where it was read: "impact effect" or
	// "detonation effect" (the projectile's own), or "material effects" (its `default_material`).
	Impact     string `json:"impact,omitempty"`
	ImpactFrom string `json:"impactFrom,omitempty"`
	// Roles: the projectile's effect roles the view can draw (`projRoles`, and "impact.default",
	// its material effects' `default_material` row), by name. Its detonation roles are read through
	// The Library's readers (`libDetonations`), as a grenade's.
	Roles map[string]string `json:"roles,omitempty"`
	// Surface: what a detonation of the projectile on a surface plays (`surfaceDetonation`, as a
	// grenade's): its material effects' default-material entry in the impact slot, the effect and its
	// secondary. The M41 SPNKr's 267e2ad4 (foot 1eea9d66) names 62830502 (debris) and 61b3e97b, the
	// blast itself (lens flare 27605c86, screen effect 61f31e94, efge 2260cd97, five particles, the
	// scorch decs 49b21946); `Impact` keeps only the first.
	Surface []string `json:"surface,omitempty"`
	// Model: the projectile's render model's library key (`ProjectileKey`, `buildProjectiles`), ""
	// when it has none (a bullet) or the library is older than schema 79.
	Model string `json:"model,omitempty"`
	// Barrels: the weapon's FURTHER barrels (index 1 and on of the weap tag's own barrels block;
	// barrel 0 stays exactly where it always was, in this WeaponShot's own Projectile/Flight/Roles
	// above -- existing consumers that read only those fields see no change). LOCAL-CHANGE
	// (infinite-theater-3d, fix/charged-shot): added so the view can draw the Plasma Pistol's
	// charged barrel (barrel[1], proj 38f12438) instead of only ever barrel[0] (proj 90827fa2).
	// Absent for a weapon with one barrel (every weapon but the Plasma Pistol and the Ravager,
	// 2026-12-07 census).
	Barrels []WeaponBarrel `json:"barrels,omitempty"`
	// ChargedBarrel: the index, into the weap tag's own barrels block (NOT into Barrels, which
	// skips barrel 0), of the barrel a charged shot draws; nil without one. CONFIRMED rule: the
	// charged barrel is the one whose own projectile declares a non-null "charged visual" role
	// (proj root +0xc78, projRoles) -- read from the weapon tag, not assumed to be "barrel 1" (the
	// Plasma Pistol and the Ravager both happen to land on 1, but nothing here hardcodes it).
	ChargedBarrel *int `json:"chargedBarrel,omitempty"`
	// Functions: the weapon's object functions, kept when its firing effect names a scale override
	// (ShotEffect.ScaleAOverride/ScaleBOverride): the view evaluates the override on the firing
	// weapon at the shot (effect_scales.go). ZoomLevels: the weapon's magnification levels (weap
	// "magnification levels"), the denominator of the engine's zoom_level. Both absent otherwise.
	Functions  []IdleFunction `json:"functions,omitempty"`
	ZoomLevels int            `json:"zoomLevels,omitempty"`
}

// WeaponBarrel is one of a weapon's FURTHER barrels (Barrels[i] is barrel i+1 of the weap tag's
// own barrels block). LOCAL-CHANGE (infinite-theater-3d, fix/charged-shot): new type.
type WeaponBarrel struct {
	// Projectile: this barrel's own projectile (weaponicons.BarrelShot.Projectile).
	Projectile string `json:"projectile"`
	// Its flight and its shot, as the primary barrel's WeaponShot fields (schema 146): the Hydra's
	// second barrel flies its missile at 13 to 20 wu/s against the rocket's 50, the Heatwave's turns
	// its spread.
	InitialVelocity    float32      `json:"initialVelocity"`
	FinalVelocity      float32      `json:"finalVelocity"`
	MaxRange           float32      `json:"maxRange"`
	BounceRange        float32      `json:"bounceRange,omitempty"`
	AccelerationRange  [2]float32   `json:"accelerationRange"`
	ProjectilesPerShot int          `json:"projectilesPerShot"`
	DirectionOffsets   [][2]float32 `json:"directionOffsets,omitempty"`
	// Flight: the effects this barrel's projectile carries in flight (its attachments), as the
	// primary barrel's WeaponShot.Flight.
	Flight []string `json:"flight"`
	// FlightScales: as WeaponShot.FlightScales, for this barrel's projectile's attachments.
	FlightScales *AttachedScales `json:"flightScales,omitempty"`
	// ChargedVisual: this projectile's own "charged visual" effect role (proj root +0xc78,
	// projRoles) -- the Plasma Pistol's 38a5150e, the white-hot core a charged shot draws beside
	// its flight; "" without one, or when the view cannot draw it.
	//
	// WHEN IT PLAYS (INFERRED, time-boxed: no field beside root +0xc78 itself, and no flag on the
	// weapon's barrel, was found naming a separate condition in the 5 minutes budgeted for this):
	// a shot the film marks charged (replay.Shot.Charged, shot_charge.go) draws this barrel's
	// flight AND this chargedVisual together; a normal shot draws neither.
	ChargedVisual string `json:"chargedVisual,omitempty"`
	// Roles and Surface: what this barrel's own projectile plays where it blows up, as
	// WeaponShot.Roles and WeaponShot.Surface (schema 148). The Ravager's charged projectile 58aee1fa
	// detonates as 13afb919, 3.5 s of flames on the ground, where its normal one plays a1041770.
	Roles   map[string]string `json:"roles,omitempty"`
	Surface []string          `json:"surface,omitempty"`
}

// ShotEffect is one effect a shot plays: its camera distance range (the view feeds the camera
// distance input over it), its death delay, its readable particle systems, and its GPU particle
// generators (lib_generators.go; left out without the Library's readers).
type ShotEffect struct {
	Effect      string     `json:"effect"`
	CameraRange [2]float32 `json:"cameraRange"`
	// CameraCurve: the effect's camera distance curve (its first level of detail): the engine's
	// camera distance input is curve(saturate((d - min) / (max - min))) over CameraRange (or a
	// system's own CameraRange). Absent when unread. infinite-library camera-distance-curve.md.
	CameraCurve *himap.FonctionParticule `json:"cameraCurve,omitempty"`
	DeathDelay  float32                  `json:"deathDelay"`
	Systems     []IdleSystem             `json:"systems"`
	Generators  []GeneratorEntry         `json:"generators,omitempty"`
	Lights      []ShotLight              `json:"lights,omitempty"`
	// Flares: the effect's lens flare parts (`lens`, the Frag detonation's 27605c86), read as the
	// equipment pad's (pad_glow.go padFlare).
	Flares []ShotFlare `json:"flares,omitempty"`
	// Decals: the effect's decal system parts (shot_decals.go), read for the grenades' detonations
	// only (the Frag's surface detonation 61b3e97b stamps its scorch, decs 49b21946).
	Decals []ShotDecal `json:"decals,omitempty"`
	// Tracers: the effect's tracer parts (`trac`, shot_tracers.go), read where the effect has no
	// system himap reads (the S7's smoke trail 5c5324ed).
	Tracers []ShotTracer `json:"tracers,omitempty"`
	// ScaleAOverride, ScaleBOverride: the object function names the effe root gives as its scale A
	// and scale B override (root +0x40, +0x44, effect_scales.go); "" when it names none. The game
	// evaluates them on the effect's object when the effect is created with no scale function named
	// by its creator (a weapon's firing effect), once, at creation.
	ScaleAOverride string `json:"scaleAOverride,omitempty"`
	ScaleBOverride string `json:"scaleBOverride,omitempty"`
}

// ShotFlare is one lens flare part of a shot effect: when its event plays (Start, seconds into
// the effect, and Duration, the lower bounds of the event's delay and duration, the events placed
// one after the other unless the effect plays them in parallel, as the pad glow's activeEvents)
// and the flare.
type ShotFlare struct {
	Start    float32 `json:"start"`
	Duration float32 `json:"duration"`
	PadFlare
}

// shotFlares reads effect `id`'s lens flare parts (none when its events are unreadable).
func shotFlares(ctx context.Context, w effectWriter, id uint32) []ShotFlare {
	events, _, parallel, err := w.a.EffectEventsOf(id)
	if err != nil {
		slog.DebugContext(ctx, "shot effect events unreadable", "effect", fmt.Sprintf("%08x", id), "err", err)
		return nil
	}
	var out []ShotFlare
	var at float32
	for _, ev := range events {
		start := ev.Delay[0]
		if !parallel {
			start += at
		}
		for _, part := range ev.Lenses {
			if f, ok := padFlare(ctx, w.a, w, part); ok && len(f.Reflections) > 0 {
				out = append(out, ShotFlare{Start: start, Duration: ev.Duration[0], PadFlare: f})
			}
		}
		if parallel {
			at = max(at, start+ev.Duration[0])
		} else {
			at = start + ev.Duration[0]
		}
	}
	return out
}

// projectileShot is what the `proj` tag says of a shot.
type projectileShot struct {
	initial, final, maxRange float32
	bounceRange              float32
	accelRange               [2]float32
	materialFxRadius         float32 // material effect radius (`GrenadeShot.MaterialEffectRadius`)
	flight                   []uint32
	impact                   uint32 // the projectile's own impact or detonation effect
	impactFrom               string
	materialFx               uint32
	model, parent            uint32
	isGrenade                bool
	// roles: each non-null effect role field (`projRoles`), by name.
	roles map[string]uint32
}

// markerPrimaryTrigger is the StringID primary_trigger, the barrel's muzzle marker (the Shock Rifle's
// firing systems emit there).
const markerPrimaryTrigger = 0xee18be86

// errLayout: a tag whose layout is not the measured one.
var errLayout = errors.New("weapons: tag layout not the measured one")

// rootOfSize parses a tag and returns its root, refusing a root of another size than `size`.
func rootOfSize(raw []byte, size int) (ekurport.Struct, error) {
	t, err := ekurport.ParseTag(raw)
	if err != nil {
		return ekurport.Struct{}, err
	}
	root, err := t.Root()
	if err != nil {
		return ekurport.Struct{}, err
	}
	if _, err := root.Bytes(size-1, 1); err != nil {
		return ekurport.Struct{}, fmt.Errorf("%w: root shorter than %d bytes", errLayout, size)
	}
	if _, err := root.Bytes(size, 1); err == nil {
		return ekurport.Struct{}, fmt.Errorf("%w: root longer than %d bytes", errLayout, size)
	}
	return root, nil
}

// refOf reads the reference at `off` of s: its id when it names a tag of group `group`, 0 when it
// is null, an error when it names another group.
func refOf(s ekurport.Struct, off int, group string) (uint32, error) {
	id, g, ok := s.TagRef(off)
	if !ok {
		return 0, nil
	}
	if g != group {
		return 0, fmt.Errorf("%w: reference at +%d names a %q, %q expected", errLayout, off, g, group)
	}
	return uint32(id), nil
}

// readProjectile reads the `proj` tag raw (see the header).
func readProjectile(raw []byte) (projectileShot, error) {
	root, err := rootOfSize(raw, projRootSize)
	if err != nil {
		return projectileShot{}, err
	}
	var p projectileShot
	f := func(off int) (float32, error) {
		v, err := root.F32(off)
		if err == nil && (math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) || v < 0) {
			err = fmt.Errorf("%w: %g at +%d", errLayout, v, off)
		}
		return v, err
	}
	if p.initial, err = f(projOffInitialSpeed); err != nil {
		return projectileShot{}, err
	}
	if p.final, err = f(projOffFinalSpeed); err != nil {
		return projectileShot{}, err
	}
	if p.maxRange, err = f(projOffMaxRange); err != nil {
		return projectileShot{}, err
	}
	if p.bounceRange, err = f(projOffBounceRange); err != nil {
		return projectileShot{}, err
	}
	for k := range p.accelRange {
		if p.accelRange[k], err = f(projOffAccelRange + 4*k); err != nil {
			return projectileShot{}, err
		}
	}
	if p.materialFxRadius, err = f(projOffMaterialFxRange); err != nil {
		return projectileShot{}, err
	}
	atts, err := root.Block(projOffAttachments, attachStride)
	if err != nil {
		return projectileShot{}, err
	}
	for i := 0; i < atts.Len(); i++ {
		id, g, ok := atts.At(i).TagRef(attachOffType)
		if ok && g == groupEffect {
			p.flight = append(p.flight, uint32(id))
		}
	}
	p.roles = map[string]uint32{}
	// A role reference naming another group is dropped, not refused (The Library's refOfGroup): 7
	// barrel projectiles of this build hold filler bytes (bc bc bc bc) as their impact effect's group.
	for _, r := range projRoles {
		if id, g, ok := root.TagRef(r.off); ok && g == groupEffect && id != 0 {
			p.roles[r.name] = uint32(id)
		}
	}
	for _, src := range []struct {
		role string
		from string
	}{{"impact", "impact effect"}, {"detonationGround", "detonation effect"}, {"detonationAirborne", "detonation effect"}} {
		if id := p.roles[src.role]; id != 0 {
			p.impact, p.impactFrom = id, src.from
			break
		}
	}
	if p.materialFx, err = refOf(root, projOffMaterialFx, groupMaterialEffects); err != nil {
		return projectileShot{}, err
	}
	// The model reference, any group (The Library reads it so: its render model chain's root).
	if id, _, ok := root.TagRef(projOffModel); ok {
		p.model = uint32(id)
	}
	if p.parent, err = refOf(root, projOffParent, groupProjectile); err != nil {
		return projectileShot{}, err
	}
	flags, err := root.U32(projOffSecondaryFlags)
	if err != nil {
		return projectileShot{}, err
	}
	p.isGrenade = flags&projIsGrenadeBit != 0
	return p, nil
}

// readDefaultMaterialEffect reads, in the `foot` tag raw, the effect the impact slot
// (footSlotDetonation) names for `default_material`; without one there, the effect its slots name for the
// `default_material`: 0 when none does, an error when two slots name different effects (which one
// a hit plays is then not known: the engine's slot for an impact is not decoded).
func readDefaultMaterialEffect(raw []byte) (uint32, error) {
	t, err := ekurport.ParseTag(raw)
	if err != nil {
		return 0, err
	}
	root, err := t.Root()
	if err != nil {
		return 0, err
	}
	slots, err := root.Block(footOffSlots, footSlotStride)
	if err != nil {
		return 0, err
	}
	// The impact slot's entry first (footSlotDetonation): the other slots may name another effect for
	// the same material, the bounce scuff (the Vestige Carbine's 7a02ddde: 6e5416f7 in slot 15,
	// 75e80f36 in 19, 24 and 25), which made the weapon unreadable before.
	if footSlotDetonation < slots.Len() {
		entries, err := slots.At(footSlotDetonation).Block(footSlotEffects, footEntryStride)
		if err != nil {
			return 0, err
		}
		for k := 0; k < entries.Len(); k++ {
			e := entries.At(k)
			name, err := e.StringID(footEntryOffName)
			if err != nil {
				return 0, err
			}
			if name != defaultMaterial {
				continue
			}
			if id, err := refOf(e, 0, groupEffect); err == nil && id != 0 {
				return id, nil
			}
		}
	}
	var found uint32
	for i := 0; i < slots.Len(); i++ {
		entries, err := slots.At(i).Block(footSlotEffects, footEntryStride)
		if err != nil {
			return 0, err
		}
		for k := 0; k < entries.Len(); k++ {
			e := entries.At(k)
			name, err := e.StringID(footEntryOffName)
			if err != nil {
				return 0, err
			}
			if name != defaultMaterial {
				continue
			}
			id, err := refOf(e, 0, groupEffect)
			if err != nil || id == 0 {
				continue
			}
			if found != 0 && found != id {
				return 0, fmt.Errorf("default material: effects %08x and %08x", found, id)
			}
			found = id
		}
	}
	return found, nil
}

// ProjectileSpeed returns the `proj` tag's initial velocity (world units a second, the f32 at
// root +2784) of its raw bytes.
func ProjectileSpeed(raw []byte) (float32, error) {
	p, err := readProjectile(raw)
	if err != nil {
		return 0, err
	}
	return p.initial, nil
}

// readDeathDelay reads an `effe` tag's death delay.
func readDeathDelay(raw []byte) (float32, error) {
	root, err := rootOfSize(raw, effeRootSize)
	if err != nil {
		return 0, err
	}
	return root.F32(effeOffDeathDelay)
}

// shotReader reads the shot effects of one build.
type shotReader struct {
	w  effectWriter
	ix *himap.ModuleIndex
	// gm reads the grenades' detonations through The Library's particle readers (lib_effects.go),
	// and every effect's particle generators (lib_generators.go); nil leaves the detonations on
	// himap's and writes no generator.
	gm *library.Game
	// shaders: the generator shaders' kinds read so far.
	shaders generatorShaders
	// beams: also write the effects' beam-kind generators: the weapons' reads (the Shock Rifle's
	// firing effect 136580d8, efge ee965fc9, shader db4e7b09, from the muzzle to the shot's end) and
	// the translocator's (its tether 1b533148, between the two points the film gives). The grenades'
	// reads write none.
	beams bool
	// gameRoot, module: the game files the reader opens, for a material read on its own index
	// (the translocator's screen effect, translocator_screen.go).
	gameRoot, module string
	// libDone: the detonations read through The Library so far (`libDetonation`), shared by the
	// reader's copies.
	libDone map[libDetonationKey]libDetonationRead
}

// vehicleWeaponKeys: the vehicle weapons whose barrels fire a projectile with effects (weap tags,
// `libtool tag <id>`, 2026-12-01; docs/research/made-up/vehicles.md). Each is read like a foot
// weapon (barrel firing effect, projectile flight, impact, detonation roles, surface detonation):
// Scorpion cannon 49e40d17 (firing 2e3b9264, proj 00015cf9), Wraith mortar 121b4009 (688d4833,
// proj ebdc18b4), Banshee bomb 850902ef (a88bbf70, proj 83189ef3), Wasp missiles 11725dc4 (proj
// f858e1c2, flight f8987413), Warthog rocket turret c7d50912 (proj ab52d5a3, flight 138e7592),
// Falcon grenade turret 0bb6976b (proj daf31772, ground blast 61b3e97b). 0042678e (a
// Cindershot-family variant whose proj 00426793 shares the Rocket Hog's flight and blast) is left
// out: whether it is a vehicle weapon is not settled.
var vehicleWeaponKeys = []string{"49e40d17", "121b4009", "850902ef", "11725dc4", "c7d50912", "0bb6976b"}

// isVehicleWeapon: weap is one of vehicleWeaponKeys.
func isVehicleWeapon(weap uint32) bool {
	return slices.Contains(vehicleWeaponKeys, fmt.Sprintf("%08x", weap))
}

// readShotEffects reads the shot effects of the weapons of keys whose barrel fires one of
// `shotProjectiles`, and writes their files into dir. Never nil; a weapon whose shot cannot be read
// is left out (logged).
func readShotEffects(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string, keys []string) (*ShotTable, error) {
	r, done, err := openShotReader(ctx, a, gameRoot, module, dir)
	if err != nil {
		return nil, err
	}
	defer done()
	out := &ShotTable{Weapons: map[string]WeaponShot{}, Effects: map[string]ShotEffect{}, Grenades: map[string]GrenadeShot{}}
	// The vehicle weapons' shots are read too (schema 81): the films name them as a shot's weapon.
	keys = append(append([]string{}, keys...), vehicleWeaponKeys...)
	for _, key := range keys {
		if _, read := out.Weapons[key]; read {
			continue
		}
		id, err := parseKey(key)
		if err != nil {
			return nil, err
		}
		raw, err := r.ix.Extract(id)
		if err != nil {
			continue
		}
		shot, err := weaponicons.ReadBarrelShot(raw)
		if err != nil || shot.Projectile == 0 {
			continue
		}
		// LOCAL-CHANGE (infinite-theater-3d, fix/charged-shot): the weapon's further barrels (the
		// Plasma Pistol's charged barrel[1]), read beside barrel 0 above. A read error here does not
		// drop the weapon: barrel 0 alone is what every other weapon already published.
		barrels, err := weaponicons.ReadBarrels(raw)
		if err != nil {
			slog.WarnContext(ctx, "weapon barrels unreadable: further barrels skipped", "weapon", key, "err", err)
			barrels = nil
		}
		rw := r // a weapon's beam generators are written too (shotReader.beams)
		rw.beams = true
		ws, err := rw.weapon(ctx, id, shot, barrels, out.Effects)
		if err != nil {
			slog.WarnContext(ctx, "weapon shot effects unreadable", "weapon", key, "err", err)
			continue
		}
		out.Weapons[key] = ws
	}
	if err := r.grenades(ctx, out); err != nil {
		slog.WarnContext(ctx, "grenade flight effects unreadable", "err", err)
	}
	if err := r.translocator(ctx, out); err != nil {
		slog.WarnContext(ctx, "translocator effects unreadable", "err", err)
	}
	if err := r.shieldBodyEffects(ctx, out); err != nil {
		slog.WarnContext(ctx, "shield body effects unreadable", "err", err)
	}
	if err := r.equipmentActivate(ctx, out); err != nil {
		slog.WarnContext(ctx, "equipment activate effects unreadable", "err", err)
	}
	if err := r.thrusterEvade(ctx, out); err != nil {
		slog.WarnContext(ctx, "thruster evade effect unreadable", "err", err)
	}
	if err := r.equipmentClipEffects(ctx, out); err != nil {
		slog.WarnContext(ctx, "equipment clip effects unreadable", "err", err)
	}
	if err := r.killEffects(ctx, out); err != nil {
		slog.WarnContext(ctx, "kill effects unreadable", "err", err)
	}
	r.scaleOverrides(ctx, out)
	slog.InfoContext(ctx, "weapon shot effects read", "weapons", len(out.Weapons), "grenades", len(out.Grenades), "effects", len(out.Effects))
	return out, nil
}

// openShotReader opens the tag index and, when they open, the Library's readers a shot read takes
// (readShotEffects, readPadItems); `done` closes them.
func openShotReader(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string) (r shotReader, done func(), err error) {
	paths, err := himap.GeometrySearchPathMonde(gameRoot, module)
	if err != nil {
		return shotReader{}, nil, err
	}
	ix, err := himap.NewModuleIndex(paths...)
	if err != nil {
		return shotReader{}, nil, fmt.Errorf("shot tag index: %w", err)
	}
	r = shotReader{w: effectWriter{a: a, dir: dir, written: map[string]bool{}}, ix: ix, shaders: generatorShaders{}, gameRoot: gameRoot, module: module,
		libDone: map[libDetonationKey]libDetonationRead{}}
	if gm, err := library.OpenModules(paths...); err != nil {
		slog.WarnContext(ctx, "library readers unavailable: grenade detonations read by himap", "err", err)
	} else {
		r.gm = gm
	}
	return r, func() {
		if r.gm != nil {
			_ = r.gm.Close()
		}
		if err := ix.Close(); err != nil {
			slog.WarnContext(ctx, "closing shot tag index", "err", err)
		}
	}, nil
}

// weapon reads one weapon's shot, adding the effects it plays to `effects`. `barrels` is every
// barrel of the weap tag (barrels[0] == shot, by construction; LOCAL-CHANGE infinite-theater-3d,
// fix/charged-shot): barrels[1:] become WeaponShot.Barrels, and the first of them whose own
// projectile declares a chargedVisual role becomes WeaponShot.ChargedBarrel.
func (r shotReader) weapon(ctx context.Context, weap uint32, shot weaponicons.BarrelShot, barrels []weaponicons.BarrelShot, effects map[string]ShotEffect) (WeaponShot, error) {
	praw, err := r.ix.Extract(shot.Projectile)
	if err != nil {
		return WeaponShot{}, err
	}
	p, err := readProjectile(praw)
	if err != nil {
		return WeaponShot{}, fmt.Errorf("projectile %08x: %w", shot.Projectile, err)
	}
	ws := WeaponShot{Projectile: fmt.Sprintf("%08x", shot.Projectile), InitialVelocity: p.initial, FinalVelocity: p.final,
		MaxRange: p.maxRange, BounceRange: p.bounceRange, AccelerationRange: p.accelRange,
		DirectionOffsets: shot.DirectionOffsets, ShotsPerFire: shot.ShotsPerFire, RoundsPerSecond: shot.RoundsPerSecond,
		ProjectilesPerShot: shot.ProjectilesPerShot, ErrorAngle: shot.ErrorAngle, FireRecovery: shot.FireRecovery,
		Flight: []string{}, Markers: map[string][][3]float64{}, MarkerRotations: map[string][][4]float64{}}
	if shot.FiringEffect != 0 {
		fx, err := r.effect(ctx, shot.FiringEffect, effects)
		if err != nil {
			return WeaponShot{}, err
		}
		mode, ok := r.w.a.ModeleDeLArme(weap)
		if fx != nil && !ok && isVehicleWeapon(weap) {
			// A vehicle weapon has no model of its own: its barrel is a marker of the chassis (or
			// turret) that carries it, so its firing effect is written without weapon markers.
			ws.Firing = fmt.Sprintf("%08x", shot.FiringEffect)
		} else if fx != nil {
			if !ok {
				return WeaponShot{}, fmt.Errorf("weapon %08x without a model", weap)
			}
			// A firing effect with particle generators also gets the barrel's primary trigger: the
			// view runs them there (the generator part's own location is not read; inferred).
			var extra []uint32
			if len(effects[fmt.Sprintf("%08x", shot.FiringEffect)].Generators) > 0 || len(effects[fmt.Sprintf("%08x", shot.FiringEffect)].Lights) > 0 {
				extra = append(extra, markerPrimaryTrigger)
			}
			for _, light := range effects[fmt.Sprintf("%08x", shot.FiringEffect)].Lights {
				if light.LocationID != 0 {
					extra = append(extra, light.LocationID)
				}
			}
			// The systems the Library's read filled in (fx.Skipped, `effect`) are not in himap's
			// fx.Systems, so their markers must be asked for too: without them the BR75's and
			// MA40's third-person muzzle systems at 4372ce4c and 7da24021, and every third-person
			// system of the Sidekick's, had no marker and were never drawn.
			extra = append(extra, systemLocations(effects[fmt.Sprintf("%08x", shot.FiringEffect)].Systems)...)
			if ws.Markers, ws.MarkerRotations, err = r.w.modelMarkers(mode, fx, extra...); err != nil {
				return WeaponShot{}, err
			}
			ws.Firing = fmt.Sprintf("%08x", shot.FiringEffect)
		}
	}
	for _, id := range p.flight {
		fx, err := r.effect(ctx, id, effects)
		if err != nil {
			return WeaponShot{}, err
		}
		if fx != nil {
			ws.Flight = append(ws.Flight, fmt.Sprintf("%08x", id))
		}
	}
	if len(ws.Flight) > 0 {
		if ws.FlightScales, err = attachedScales(shot.Projectile, praw); err != nil {
			slog.WarnContext(ctx, "projectile attachment scales unreadable", "projectile", ws.Projectile, "err", err)
			ws.FlightScales = nil
		}
	}
	impact, from := p.impact, p.impactFrom
	if impact == 0 && p.materialFx != 0 {
		fraw, err := r.ix.Extract(p.materialFx)
		if err != nil {
			return WeaponShot{}, err
		}
		if impact, err = readDefaultMaterialEffect(fraw); err != nil {
			return WeaponShot{}, fmt.Errorf("material effects %08x: %w", p.materialFx, err)
		}
		from = "material effects"
	}
	if impact != 0 {
		fx, err := r.effect(ctx, impact, effects)
		if err != nil {
			return WeaponShot{}, err
		}
		if fx != nil {
			ws.Impact, ws.ImpactFrom = fmt.Sprintf("%08x", impact), from
		}
	}
	if ws.Roles, err = r.roles(ctx, p, effects); err != nil {
		return WeaponShot{}, err
	}
	// The detonations a film's shot projectile plays where it blows up (the flights layer, at the
	// film's own detonation point): its detonation roles and its surface detonation, read as a
	// grenade's (the M41 SPNKr names no detonation role: its blast is the surface entry's 61b3e97b).
	if err := r.libDetonations(ctx, p, ws.Roles, effects); err != nil {
		return WeaponShot{}, err
	}
	if ws.Surface, err = r.surfaceDetonation(ctx, p, effects); err != nil {
		return WeaponShot{}, err
	}
	if from == "material effects" && ws.Impact != "" {
		ws.Roles[RoleImpactDefault] = ws.Impact
	}
	// LOCAL-CHANGE (infinite-theater-3d, fix/charged-shot): the weapon's further barrels (index 1
	// and on; barrel 0 is everything read above). A barrel without a projectile, or whose
	// projectile is unreadable, is skipped (logged) -- as a weapon whose shot cannot be read at all
	// is already skipped by the caller, never dropping the weapon over a barrel it doesn't need.
	for i := 1; i < len(barrels); i++ {
		b := barrels[i]
		if b.Projectile == 0 {
			continue
		}
		wb, chargedVisual, err := r.barrel(ctx, b, effects)
		if err != nil {
			slog.WarnContext(ctx, "weapon further barrel unreadable", "weapon", fmt.Sprintf("%08x", weap), "barrel", i, "err", err)
			continue
		}
		ws.Barrels = append(ws.Barrels, wb)
		if chargedVisual && ws.ChargedBarrel == nil {
			idx := i
			ws.ChargedBarrel = &idx
		}
	}
	return ws, nil
}

// barrel reads one further barrel's projectile into `effects`: its flight effects and its own
// chargedVisual role (returned both in `wb` and as `chargedVisual`, which `weapon` uses to name the
// ChargedBarrel without re-deciding the rule in two places). LOCAL-CHANGE (infinite-theater-3d,
// fix/charged-shot): new method.
func (r shotReader) barrel(ctx context.Context, b weaponicons.BarrelShot, effects map[string]ShotEffect) (WeaponBarrel, bool, error) {
	praw, err := r.ix.Extract(b.Projectile)
	if err != nil {
		return WeaponBarrel{}, false, err
	}
	p, err := readProjectile(praw)
	if err != nil {
		return WeaponBarrel{}, false, fmt.Errorf("projectile %08x: %w", b.Projectile, err)
	}
	wb := WeaponBarrel{Projectile: fmt.Sprintf("%08x", b.Projectile), InitialVelocity: p.initial, FinalVelocity: p.final,
		MaxRange: p.maxRange, BounceRange: p.bounceRange, AccelerationRange: p.accelRange,
		ProjectilesPerShot: b.ProjectilesPerShot, DirectionOffsets: b.DirectionOffsets, Flight: []string{}}
	for _, id := range p.flight {
		fx, err := r.effect(ctx, id, effects)
		if err != nil {
			return WeaponBarrel{}, false, err
		}
		if fx != nil {
			wb.Flight = append(wb.Flight, fmt.Sprintf("%08x", id))
		}
	}
	if len(wb.Flight) > 0 {
		if wb.FlightScales, err = attachedScales(b.Projectile, praw); err != nil {
			slog.WarnContext(ctx, "barrel projectile attachment scales unreadable", "projectile", wb.Projectile, "err", err)
			wb.FlightScales = nil
		}
	}
	charged := false
	if cv := p.roles["chargedVisual"]; cv != 0 {
		fx, err := r.effect(ctx, cv, effects)
		if err != nil {
			return WeaponBarrel{}, false, err
		}
		if fx != nil {
			wb.ChargedVisual = fmt.Sprintf("%08x", cv)
			charged = true
		}
	}
	if wb.Roles, err = r.roles(ctx, p, effects); err != nil {
		return WeaponBarrel{}, false, err
	}
	if err := r.libDetonations(ctx, p, wb.Roles, effects); err != nil {
		return WeaponBarrel{}, false, err
	}
	if wb.Surface, err = r.surfaceDetonation(ctx, p, effects); err != nil {
		return WeaponBarrel{}, false, err
	}
	return wb, charged, nil
}

// roles reads the projectile's effect roles into `effects`, keeping those the view can draw.
func (r shotReader) roles(ctx context.Context, p projectileShot, effects map[string]ShotEffect) (map[string]string, error) {
	out := map[string]string{}
	for _, role := range projRoles {
		id := p.roles[role.name]
		if id == 0 {
			continue
		}
		fx, err := r.effect(ctx, id, effects)
		if err != nil {
			return nil, err
		}
		if fx != nil {
			out[role.name] = fmt.Sprintf("%08x", id)
		}
	}
	return out, nil
}

// grenades reads the effects each grenade type's projectile carries, by rank (himap's
// `ProjectilesDeGrenade`, the `gggl` order the film uses). A rank whose projectile or effects cannot
// be read is left out (logged); its look stays the view's own.
func (r shotReader) grenades(ctx context.Context, out *ShotTable) error {
	projs, err := r.w.a.ProjectilesDeGrenade()
	if err != nil {
		return err
	}
	var gggl []byte
	if ids := r.ix.EntreesDuGroupe(himap.GroupeReglagesGrenades); len(ids) == 1 {
		if gggl, err = r.ix.Extract(ids[0]); err != nil {
			slog.WarnContext(ctx, "grenade settings unreadable: no idle effects", "err", err)
		}
	}
	for rank, id := range projs {
		raw, err := r.ix.Extract(id)
		if err != nil {
			slog.WarnContext(ctx, "grenade projectile unreadable", "rank", rank, "err", err)
			continue
		}
		p, err := readProjectile(raw)
		if err != nil {
			slog.WarnContext(ctx, "grenade projectile layout", "rank", rank, "projectile", fmt.Sprintf("%08x", id), "err", err)
			continue
		}
		roles, err := r.roles(ctx, p, out.Effects)
		if err != nil {
			return err
		}
		if err := r.libDetonations(ctx, p, roles, out.Effects); err != nil {
			return err
		}
		g := GrenadeShot{Projectile: fmt.Sprintf("%08x", id), Flight: []string{}, Roles: roles, MaterialEffectRadius: p.materialFxRadius}
		for _, fid := range p.flight {
			fx, err := r.effect(ctx, fid, out.Effects)
			if err != nil {
				return err
			}
			if fx != nil {
				g.Flight = append(g.Flight, fmt.Sprintf("%08x", fid))
			}
		}
		if len(g.Flight) > 0 {
			if g.FlightScales, err = attachedScales(id, raw); err != nil {
				slog.WarnContext(ctx, "grenade projectile attachment scales unreadable", "projectile", g.Projectile, "err", err)
				g.FlightScales = nil
			}
		}
		if g.Idle, g.IdleScales, err = r.grenadeIdle(ctx, gggl, id, out.Effects); err != nil {
			return err
		}
		if g.Surface, err = r.surfaceDetonation(ctx, p, out.Effects); err != nil {
			return err
		}
		if len(g.Flight) > 0 || len(g.Roles) > 0 || len(g.Idle) > 0 || len(g.Surface) > 0 {
			out.Grenades[fmt.Sprint(rank)] = g
		}
	}
	return nil
}

// grenadeIdle reads the effects the equipment paired with projectile `proj` carries (its object
// attachments, read on the shared `obje` base by library.ReadVehicleEffects) into `effects`, and
// returns their ids. An equipment or effect that cannot be read is left out (logged).
// INFERRED: each plays always (its primary scale function, 869186cc, is not one of the equipment's
// functions, of which it declares none, so it reads as the engine's default 1); the attachment
// marker (c510bc96) is the grenade model's origin.
func (r shotReader) grenadeIdle(ctx context.Context, gggl []byte, proj uint32, effects map[string]ShotEffect) ([]string, *AttachedScales, error) {
	eq := grenadeEquipment(gggl, proj)
	if eq == 0 {
		return nil, nil, nil
	}
	raw, err := r.ix.Extract(eq)
	if err != nil {
		slog.WarnContext(ctx, "grenade equipment unreadable", "eqip", fmt.Sprintf("%08x", eq), "err", err)
		return nil, nil, nil
	}
	obj, err := library.ReadVehicleEffects(eq, raw)
	if err != nil {
		slog.WarnContext(ctx, "grenade equipment attachments unreadable", "eqip", fmt.Sprintf("%08x", eq), "err", err)
		return nil, nil, nil
	}
	var out []string
	for _, at := range obj.Attachments {
		fx, err := r.effect(ctx, at.Effect, effects)
		if err != nil {
			return nil, nil, err
		}
		if fx != nil {
			out = append(out, fmt.Sprintf("%08x", at.Effect))
		}
	}
	if len(out) == 0 {
		return out, nil, nil
	}
	scales, err := attachedScales(eq, raw)
	if err != nil {
		slog.WarnContext(ctx, "grenade equipment attachment scales unreadable", "eqip", fmt.Sprintf("%08x", eq), "err", err)
		scales = nil
	}
	return out, scales, nil
}

// grenadeLibRoles are the grenade roles read through The Library's particle readers: the detonations.
// himap reads none of the Frag's 5251a763 systems; the Library lays out five of its seven, and its
// entries are himap's where both read a system (lib_effects_gamefiles_test.go).
var grenadeLibRoles = []string{"detonationStarted", "detonationAirborne", "detonationGround"}

// libDetonations reads projectile p's detonation roles through The Library's readers into
// `effects` (replacing himap's entry of the same effect, which it extends) and sets them in roles; a
// role the Library cannot read either is left out.
func (r shotReader) libDetonations(ctx context.Context, p projectileShot, roles map[string]string, effects map[string]ShotEffect) error {
	if r.gm == nil {
		return nil
	}
	for _, role := range grenadeLibRoles {
		id := p.roles[role]
		if id == 0 {
			continue
		}
		e, ok, err := r.libDetonation(ctx, id)
		if err != nil {
			return err
		}
		if !ok {
			delete(roles, role)
			continue
		}
		effects[e.Effect] = e
		roles[role] = e.Effect
		if err := r.childEffects(ctx, e, effects); err != nil {
			return err
		}
	}
	return nil
}

// libDetonation reads detonation effect `id` through The Library's readers (its systems, generators,
// lights, flares and decals); ok is false when it has nothing the view draws.
func (r shotReader) libDetonation(ctx context.Context, id uint32) (ShotEffect, bool, error) {
	// Every weapon's projectile reads its detonations too, and most share a few impact effects
	// (24279432 for the bullets): each is read once per beam setting.
	key := libDetonationKey{id: id, beams: r.beams}
	if m, ok := r.libDone[key]; ok {
		return m.e, m.ok, nil
	}
	e, ok, err := r.readLibDetonation(ctx, id)
	if err == nil && r.libDone != nil {
		r.libDone[key] = libDetonationRead{e: e, ok: ok}
	}
	return e, ok, err
}

// libDetonationKey, libDetonationRead: `libDetonation`'s memo.
type libDetonationKey struct {
	id    uint32
	beams bool
}

type libDetonationRead struct {
	e  ShotEffect
	ok bool
}

// readLibDetonation is `libDetonation`'s read.
func (r shotReader) readLibDetonation(ctx context.Context, id uint32) (ShotEffect, bool, error) {
	raw, err := r.ix.Extract(id)
	if err != nil {
		return ShotEffect{}, false, err
	}
	delay, err := readDeathDelay(raw)
	if err != nil {
		return ShotEffect{}, false, fmt.Errorf("effect %08x: %w", id, err)
	}
	e, ok, err := r.w.libEffect(ctx, r.gm, id, delay)
	if err != nil {
		return ShotEffect{}, false, err
	}
	if ok {
		if e.Generators, err = r.generators(ctx, id); err != nil {
			return ShotEffect{}, false, err
		}
		e.Lights = r.lights(ctx, id)
		e.Flares = shotFlares(ctx, r.w, id)
	} else if e, ok, err = r.generatorOnly(ctx, id); err != nil {
		return ShotEffect{}, false, err
	}
	if !ok {
		return ShotEffect{}, false, nil
	}
	e.Decals = r.decals(ctx, id)
	return e, true, nil
}

// footSlotDetonation is the material effects' slot a detonation on a surface reads. INFERRED: the
// slot's meaning is not decoded (infinite-library SOLVED.md, "Material effects table"). Every
// projectile table read holds its impact in slot 15 (the BR75's 0000b131: 24279432, also in 19, 24
// and 25), and the Frag's, Plasma's and Spike's slot 15 pair each surface's debris (62830502 on
// the default material) with the grenade's blast at the surface (the Frag's 61b3e97b: its
// 5251a763's systems at the surface normal, plus the scorch decal and debris); slot 32 names the
// same blasts. 19, 24 and 25 hold the bounce scuffs (75e80f36, 8b5fe1e6).
const footSlotDetonation = 15

// footEntryOffSecondary: a material effects entry's secondary effect (the Frag's blast, 61b3e97b).
const footEntryOffSecondary = 0x1c

// surfaceDetonation reads into `effects` what a detonation of projectile p on a surface plays: the
// effects of its material effects' default material entry in `footSlotDetonation` (the surface
// under a blast is not known to the view: the default material stands in, as for the footsteps),
// each through The Library's readers; nil without a table or a drawable entry.
func (r shotReader) surfaceDetonation(ctx context.Context, p projectileShot, effects map[string]ShotEffect) ([]string, error) {
	if p.materialFx == 0 || r.gm == nil {
		return nil, nil
	}
	raw, err := r.ix.Extract(p.materialFx)
	if err != nil {
		return nil, err
	}
	ids, err := readMaterialEntry(raw, footSlotDetonation, defaultMaterial)
	if err != nil {
		slog.WarnContext(ctx, "projectile material effects unreadable", "foot", fmt.Sprintf("%08x", p.materialFx), "err", err)
		return nil, nil
	}
	var out []string
	for _, id := range ids {
		e, ok, err := r.libDetonation(ctx, id)
		if err != nil {
			return nil, err
		}
		if !ok {
			slog.InfoContext(ctx, "surface detonation effect not drawn", "effect", fmt.Sprintf("%08x", id))
			continue
		}
		effects[e.Effect] = e
		out = append(out, e.Effect)
		if err := r.childEffects(ctx, e, effects); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// readMaterialEntry reads, in the `foot` tag raw, the effects (its tag, then its secondary tag) the
// entry of material `name` in slot `slot` names; nil when the slot or the entry is absent.
func readMaterialEntry(raw []byte, slot int, name uint32) ([]uint32, error) {
	t, err := ekurport.ParseTag(raw)
	if err != nil {
		return nil, err
	}
	root, err := t.Root()
	if err != nil {
		return nil, err
	}
	slots, err := root.Block(footOffSlots, footSlotStride)
	if err != nil {
		return nil, err
	}
	if slot >= slots.Len() {
		return nil, nil
	}
	entries, err := slots.At(slot).Block(footSlotEffects, footEntryStride)
	if err != nil {
		return nil, err
	}
	for k := 0; k < entries.Len(); k++ {
		e := entries.At(k)
		n, err := e.StringID(footEntryOffName)
		if err != nil {
			return nil, err
		}
		if n != name {
			continue
		}
		var out []uint32
		for _, off := range []int{0, footEntryOffSecondary} {
			id, err := refOf(e, off, groupEffect)
			if err != nil {
				return nil, err
			}
			if id != 0 {
				out = append(out, id)
			}
		}
		return out, nil
	}
	return nil, nil
}

// effect reads the effect `id` into `effects` once (its files written), and returns its particle
// systems as read; nil (logged) for an effect without a readable system.
func (r shotReader) effect(ctx context.Context, id uint32, effects map[string]ShotEffect) (*himap.EffetParticules, error) {
	key := fmt.Sprintf("%08x", id)
	fx, err := r.w.a.EffetDeParticules(id)
	if err != nil {
		// No system himap reads: the Library's readers lay out what they can, as a detonation's
		// (`readLibDetonation`). The BR family's firing effect 54e44bf4 has 7 systems, its
		// first-person muzzle flash among them (event 0, camera 1, at ee18be86 and 4372ce4c), and
		// himap read none: the shot was exported with its lights alone and drew no flash.
		// An error there (a bitmap the writer cannot convert: e3990ba9, 00426056, format 2) leaves the
		// Library's systems out, never the weapon: returned, it dropped the whole shot of 17 weapons,
		// the S7 among them, from the schema 86 library (round 18).
		if e, ok, lerr := r.libFiring(ctx, id); lerr != nil {
			slog.WarnContext(ctx, "shot effect not read through the Library", "effect", key, "err", lerr)
		} else if ok {
			if _, seen := effects[key]; !seen {
				effects[key] = e
				if cerr := r.childEffects(ctx, e, effects); cerr != nil {
					return nil, cerr
				}
			}
			return &himap.EffetParticules{CameraRange: e.CameraRange}, nil
		}
		// An effect whose only drawable parts are particle generators is kept, with no system.
		if e, ok, gerr := r.generatorOnly(ctx, id); gerr != nil {
			return nil, gerr
		} else if ok {
			if _, seen := effects[key]; !seen {
				effects[key] = e
			}
			return &himap.EffetParticules{CameraRange: e.CameraRange}, nil
		}
		slog.WarnContext(ctx, "shot effect without a readable system", "effect", key, "err", err)
		return nil, nil //nolint:nilerr // an effect the view cannot draw is left out, not fatal
	}
	if _, ok := effects[key]; ok {
		return fx, nil
	}
	for _, s := range fx.Skipped {
		slog.WarnContext(ctx, "shot effect system left out", "effect", key, "why", s)
	}
	raw, err := r.ix.Extract(id)
	if err != nil {
		return nil, err
	}
	delay, err := readDeathDelay(raw)
	if err != nil {
		return nil, fmt.Errorf("effect %s: %w", key, err)
	}
	e := ShotEffect{Effect: key, CameraRange: fx.CameraRange, CameraCurve: fx.CameraCurve, DeathDelay: delay, Systems: []IdleSystem{}}
	children := r.libChildren(id)
	for _, s := range fx.Systems {
		sys, err := r.w.system(s)
		if err != nil {
			return nil, err
		}
		sys.Emitter.Effects = children[[2]int{s.Event, s.Index}]
		e.Systems = append(e.Systems, sys)
	}
	// himap reads part of some effects and the rest was dropped from the export; the Library's
	// read fills in the systems it left out (fx.Skipped), as addLibLeftOut does for idle effects.
	// A conversion error for one system leaves the weapon's shot with the rest.
	if len(fx.Skipped) > 0 && r.gm != nil {
		pe, perr := r.gm.ParticleEffect(id)
		if pe != nil && (perr == nil || errors.Is(perr, library.ErrNoParticles)) {
			for _, s := range leftOutSystems(fx.Systems, pe.Systems) {
				sys, ok, serr := r.w.libSystems(ctx, r.gm, key, s)
				if serr != nil {
					slog.WarnContext(ctx, "shot effect left-out system not read through the Library", "effect", key, "err", serr)
					continue
				}
				if !ok {
					continue // no Library layout for its particle's shader: left out, as libFiring leaves it
				}
				e.Systems = append(e.Systems, sys...)
			}
		}
	}
	r.eventStarts(&e, id)
	if e.Generators, err = r.generators(ctx, id); err != nil {
		return nil, err
	}
	e.Lights = r.lights(ctx, id)
	e.Flares = shotFlares(ctx, r.w, id)
	effects[key] = e
	if err := r.childEffects(ctx, e, effects); err != nil {
		return nil, err
	}
	return fx, nil
}

// libChildren: the child effects of effect `id`'s systems by (event, rank in the event), from the
// Library's read (himap's reader reads no emitter effect list). A system's first emitter names
// them: every "don't render system" carrier has a single emitter (infinite-library
// effect-system-flags.md). Nil without the Library.
func (r shotReader) libChildren(id uint32) map[[2]int][]string {
	if r.gm == nil {
		return nil
	}
	pe, err := r.gm.ParticleEffect(id)
	if pe == nil || (err != nil && !errors.Is(err, library.ErrNoParticles)) {
		return nil
	}
	out := map[[2]int][]string{}
	for _, s := range pe.Systems {
		if len(s.Emitters) > 0 && len(s.Emitters[0].Effects) > 0 {
			out[[2]int{s.Event, s.Index}] = effectIDs(s.Emitters[0].Effects)
		}
	}
	return out
}

// childEffects reads into `effects` every child effect that e's emitters name (IdleEmitter.Effects),
// each the way any played effect is read (effect), so the view can make its pools at load. The
// read recurses through the children's own children; an effect already in `effects` is not read
// again, which also ends a cycle (effect stores an effect before reading its children).
func (r shotReader) childEffects(ctx context.Context, e ShotEffect, effects map[string]ShotEffect) error {
	for _, s := range e.Systems {
		for _, c := range s.Emitter.Effects {
			if _, seen := effects[c]; seen {
				continue
			}
			id, err := strconv.ParseUint(c, 16, 32)
			if err != nil {
				continue
			}
			if _, err := r.effect(ctx, uint32(id), effects); err != nil {
				return fmt.Errorf("child effect %s of %s: %w", c, e.Effect, err)
			}
		}
	}
	return nil
}

// eventStarts sets the start of each of `e`'s systems (himap's reader reads no event delay) from
// the Library's read of effect `id` (withEventStarts); without the Library, every system starts with
// the effect.
func (r shotReader) eventStarts(e *ShotEffect, id uint32) {
	if r.gm == nil {
		return
	}
	pe, err := r.gm.ParticleEffect(id)
	if pe == nil || (err != nil && !errors.Is(err, library.ErrNoParticles)) {
		return
	}
	withEventStarts(e.Systems, pe)
	withEffectScale(e.Systems, pe)
}

// systemLocations lists the marker StringIDs the systems emit at (their `location`, 8 hex digits),
// each once; a location that does not parse is left out.
func systemLocations(systems []IdleSystem) []uint32 {
	var out []uint32
	for _, s := range systems {
		v, err := strconv.ParseUint(s.Location, 16, 32)
		if err != nil || slices.Contains(out, uint32(v)) {
			continue
		}
		out = append(out, uint32(v))
	}
	return out
}

// generators reads effect `id`'s particle generators (none without the Library's readers).
func (r shotReader) generators(ctx context.Context, id uint32) ([]GeneratorEntry, error) {
	if r.gm == nil {
		return nil, nil
	}
	pe, err := r.gm.ParticleEffect(id)
	if pe == nil || (err != nil && !errors.Is(err, library.ErrNoParticles)) {
		return nil, nil //nolint:nilerr // read by himap already; its generators are an addition
	}
	return r.w.libGeneratorKinds(ctx, r.gm, r.shaders, id, pe.Parts, r.beams)
}

// libFiring reads effect `id`, none of whose systems himap reads, through the Library's readers,
// with its generators, lights and flares as `effect` gives them; ok is false without the Library
// or when it lays out none of its systems either.
func (r shotReader) libFiring(ctx context.Context, id uint32) (ShotEffect, bool, error) {
	if r.gm == nil {
		return ShotEffect{}, false, nil
	}
	raw, err := r.ix.Extract(id)
	if err != nil {
		return ShotEffect{}, false, err
	}
	delay, err := readDeathDelay(raw)
	if err != nil {
		return ShotEffect{}, false, fmt.Errorf("effect %08x: %w", id, err)
	}
	e, ok, err := r.w.libEffect(ctx, r.gm, id, delay)
	if err != nil || !ok {
		return ShotEffect{}, false, err
	}
	if e.Generators, err = r.generators(ctx, id); err != nil {
		return ShotEffect{}, false, err
	}
	e.Lights = r.lights(ctx, id)
	e.Flares = shotFlares(ctx, r.w, id)
	return e, true, nil
}

// generatorOnly reads effect `id` as an effect with particle generators and no system himap
// reads; ok is false when it has no generator the view draws.
func (r shotReader) generatorOnly(ctx context.Context, id uint32) (ShotEffect, bool, error) {
	if r.gm == nil {
		return ShotEffect{}, false, nil
	}
	pe, err := r.gm.ParticleEffect(id)
	if pe == nil || (err != nil && !errors.Is(err, library.ErrNoParticles)) {
		return ShotEffect{}, false, nil //nolint:nilerr // not an effect the Library reads either
	}
	gens, err := r.w.libGeneratorKinds(ctx, r.gm, r.shaders, id, pe.Parts, r.beams)
	if err != nil {
		return ShotEffect{}, false, err
	}
	// The S7's projectile attachment 5c5324ed is one tracer part (trac 5bd7f9a7), its smoke trail.
	tracers, err := r.w.tracers(ctx, r.gm, id, pe.Parts)
	if err != nil {
		return ShotEffect{}, false, err
	}
	lights := readShotLights(ctx, pe, r.gm.CheapLight)
	flares := shotFlares(ctx, r.w, id)
	if len(gens) == 0 && len(lights) == 0 && len(flares) == 0 && len(tracers) == 0 {
		return ShotEffect{}, false, nil
	}
	return ShotEffect{Effect: fmt.Sprintf("%08x", id), CameraRange: pe.CameraRange, CameraCurve: cameraCurveOf(pe.CameraCurve), DeathDelay: pe.DeathDelay,
		Systems: []IdleSystem{}, Generators: gens, Lights: lights, Flares: flares, Tracers: tracers}, true, nil
}
