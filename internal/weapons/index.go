// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

// index.go defines the model-key vocabulary of the weapon library and the index.json the view
// reads, under the same names and JSON fields LevelUp's server writes (so the lifted view needs
// no change). A model key is either a weapon's `weap` tag family or an equipment object's `eqip`
// GlobalID (8 lowercase hex digits), a grenade projectile rank (grenade0, grenade1, ...), or the
// Spartan body (spartan).

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"github.com/llampwall/infinite-theater-3d/internal/librev"
	"github.com/llampwall/infinite-theater-3d/internal/spartanpieces"
)

// KeySpartan is the model key of the Spartan body.
const KeySpartan = "spartan"

// KeyPrefixGrenade prefixes a grenade projectile's model key with its rank.
const KeyPrefixGrenade = "grenade"

// WeaponKey resolves a weapon identifier from a replay document to its model key: the `weap`
// tag family, 8 lowercase hex digits, read from the head of a 0x-prefixed 8- or 16-hex id or a
// bare 8-hex id. Falsy for any other identifier (a power-up family is not a weapon). This is the
// server-side mirror of the view's weaponModelKey and of LevelUp's meshproto.CleArme.
func WeaponKey(id string) (string, bool) {
	hex := strings.TrimPrefix(strings.TrimPrefix(id, "0x"), "0X")
	if (len(hex) != 8 && len(hex) != 16) || (hex == id && len(hex) != 8) {
		return "", false
	}
	for i := 0; i < len(hex); i++ {
		c := hex[i]
		switch {
		case c >= '0' && c <= '9', c >= 'a' && c <= 'f', c >= 'A' && c <= 'F':
		default:
			return "", false
		}
	}
	return strings.ToLower(hex[:8]), true
}

// KeyPrefixProjectile prefixes a weapon's barrel projectile's model key with its `proj` tag id.
const KeyPrefixProjectile = "proj"

// ProjectileKey is a barrel projectile's model key (`buildProjectiles`): "proj" and its 8 hex digits.
func ProjectileKey(id uint32) string { return fmt.Sprintf("%s%08x", KeyPrefixProjectile, id) }

// projectileKeyValid says whether key is a well-formed `ProjectileKey`.
func projectileKeyValid(key string) bool {
	hex, ok := strings.CutPrefix(key, KeyPrefixProjectile)
	if !ok || len(hex) != 8 {
		return false
	}
	for i := 0; i < len(hex); i++ {
		if c := hex[i]; !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

// GrenadeKey is a grenade projectile's model key, for its rank.
func GrenadeKey(rank int) string { return KeyPrefixGrenade + strconv.Itoa(rank) }

// RankOfGrenade is a grenade model key's rank, false for any other key.
func RankOfGrenade(key string) (int, bool) {
	if !strings.HasPrefix(key, KeyPrefixGrenade) {
		return 0, false
	}
	r, err := strconv.Atoi(strings.TrimPrefix(key, KeyPrefixGrenade))
	if err != nil || r < 0 || GrenadeKey(r) != key {
		return 0, false
	}
	return r, true
}

// ModelKeyValid says whether key is a well-formed library model key: a weapon family, a grenade
// rank, a sight attachment object, or the Spartan.
func ModelKeyValid(key string) bool {
	if key == KeySpartan || attachmentKeyValid(key) || projectileKeyValid(key) {
		return true
	}
	if _, ok := RankOfGrenade(key); ok {
		return true
	}
	_, ok := WeaponKey(key)
	return ok
}

// FileOf is the library file name of a model key: the key plus .glb.
func FileOf(key string) string { return key + ".glb" }

// Index is the weapons/index.json the view reads: the schema marker, the generator tag, and the
// model keys in key order.
type Index struct {
	Schema    int    `json:"schema"`
	Generator string `json:"generator"`
	// EkurStamp: the digest of the Ekur export this build read (spartanpieces.EkurStamp),
	// "" when the build ran without an export: the server compares it with the current
	// export and rebuilds the library when the two differ.
	EkurStamp  string   `json:"ekur_stamp"`
	WeapKeys   []string `json:"weapons"`
	SpartanKey string   `json:"spartan"`
	// Coatings: the coating table of the library (coatings.json), nil when the
	// build had no Ekur reference: the weapons then stay in their neutral paint.
	Coatings *spartanpieces.CoatingsIndex `json:"coatings,omitempty"`
	// ReticleRanges: per weapon model key, the red-reticle range and the per-level zoom
	// magnifications read from its `weap` tag (reticle.go). A weapon absent from it has no range
	// and no magnification: its reticle never turns red and it does not zoom. Always written,
	// empty included: an index without the field predates it and is stale.
	ReticleRanges map[string]ReticleRange `json:"reticle_ranges"`
	// Banners: per weapon model key, the team banner its model carries (banners.go). Always
	// written, empty included: an index without the field predates it and is stale.
	Banners map[string]Banner `json:"banners"`
	// IdleEffects: per weapon model key, the particle effects its model carries while held
	// (idle_effects.go: the Shock Rifle's electricity). Always written, empty included: an index
	// without the field predates it and is stale.
	IdleEffects map[string][]IdleEffect `json:"idle_effects"`
	// ShotEffects: what a weapon's shot plays (shot_effects.go: the Shock Rifle's firing, flight and
	// impact effects), and the effects themselves with their fx-* files; null when not read.
	ShotEffects *ShotTable `json:"shot_effects"`
	// ShieldHit: the Spartan shield's impact generator (shield_hit.go), its parameters and the
	// fx-* textures it samples; null when the game holds no readable one (the view draws no hit).
	ShieldHit *ShieldGenerator `json:"shield_hit"`
	// ScopeLens: the S7 Sniper's hip scope lens bitmaps (scope_lens.go); null when not readable.
	ScopeLens *ScopeLens `json:"scope_lens"`
	// ShieldEvents: the shield's looks past the hit on their game triggers (shield_events.go: break,
	// recharge, depleted, despawn, overshield), with the shield section's stun and recharge times;
	// null when the Library's readers cannot read them (the view then draws the hit alone).
	ShieldEvents *ShieldEvents `json:"shield_events"`
	// PadGlows: the pads' glows (pad_glow.go), one per pad kind by Forge object type: its cheap
	// lights, lens flares and light volumes, with the fx-* textures. A kind whose effect the game
	// does not hold readable is absent. Always written, empty included.
	// Shroud: the Shroud Screen's deployed bubble material (shroud.go: mat c3214bb8, shdv
	// 5137930f), its 9 sampled bitmaps, their UV transforms, its $Globals constants and its 12
	// animated function parameters; nil when the game holds no readable one (the view draws no
	// shader port for the bubble).
	Shroud *ShroudMaterial `json:"shroud"`
	// DropWall: the deployed Drop Wall (dropwall.go: bloc 91625e05's model as attach-91625e05.glb,
	// its shield material mat 7f25ce10 on shdv ba125350); nil when the game holds no readable one
	// (the view then draws no wall).
	DropWall *DropWall `json:"drop_wall"`
	// Charms: the charms the stored matches' players equip (charms.go: each charm's object GLB,
	// attach-<bloc>) and each weapon's "charm" marker frame; nil only in an index built before 83.
	Charms *CharmIndex `json:"charms,omitempty"`
	// DeployedModels: per placement family (`sensor`, `threat_seeker`), the model key of the device
	// the player throws and leaves standing (deployed_models.go: proj 149cabec, proj 452c58b1, each
	// as proj<id>.glb); a family whose model does not read is absent. Always written, empty included.
	DeployedModels map[string]string `json:"deployed_models"`
	PadGlows       []PadGlow         `json:"pad_glows"`
	// ActiveCamo: the camo level's distortion texture, the Spartan's camo rule, his level's look
	// curves and the weapons' dings (active_camo.go, glgo 003ef767 level 2, bitm
	// 2178e580); nil when unreadable (the view draws the camo undistorted).
	ActiveCamo *ActiveCamo `json:"active_camo"`
	// OutlinePatterns: the Outline Service Globals' pattern bitmaps (outline_patterns.go, osgd 023bc98e)
	// with their sizes, for the player outline fill; nil when unreadable (the fill draws unpatterned).
	OutlinePatterns *OutlinePatterns `json:"outline_patterns"`
	// Equipment: per equipment family of the title's manifest whose pad items share one model, the
	// model key of that model (equipment.go), for the items a power-up or equipment pad publishes
	// by family. Always written, empty included: an index without the field predates it and is
	// stale.
	Equipment map[string]string `json:"equipment"`
	// EquipmentRule: the rule the Equipment table was derived by (EquipmentRuleCurrent). An index
	// written by an older rule (absent: 0) lacks families the current one maps, and is stale.
	EquipmentRule int `json:"equipment_rule"`
	// PadOffsets: per weapon and equipment model key, the model's `weapon_pad_offset` marker
	// (pad_offsets.go), the frame a pad holds the item by; a key without a readable marker is
	// absent. Always written, empty included.
	PadOffsets map[string]PadOffset `json:"pad_offsets"`
	// HandIK: per weapon model key, its `left_hand_spartan` marker and the modes whose IK set pulls
	// the third-person Spartan's left hand onto it (hand_ik.go); a weapon without the marker or the
	// set is absent. Always written, empty included.
	HandIK map[string]HandIK `json:"hand_ik"`
	// GroundScales: per weapon and equipment model key, the item's ground scale (the scale the game
	// draws it at while it lies in the world or floats on a pad, `weaponicons.ReadGroundScale`); a
	// key whose tag does not read is absent. Always written, empty included.
	GroundScales map[string]float64 `json:"ground_scales"`

	// BodyMarkers: per Spartan body marker name, the frames the game hangs held equipment on
	// (held_equipment.go): each instance's position and rotation in its bone's local frame (GLB
	// axes), with the region and permutation the instance is bound to ("" when bound to none).
	// Always written, empty included: an index without the field predates it and is stale.
	BodyMarkers map[string][]BodyMarker `json:"body_markers"`
	// NavpointMarkers: per objective object's model key (the CTF flag, the Oddball), every instance
	// of its render model's `chud_nav_point` marker in model space (GLB axes), in the tag's order: the
	// engine anchors a navpoint parented to the object at the first (navpoint_markers.go). Always
	// written, empty included.
	NavpointMarkers map[string][][3]float64 `json:"navpoint_markers"`
	// HeldEquipment: per equipment family, where its held gadget sits on the player (the family's
	// model key, the body marker it hangs on while carried, and the marker it sits at during use).
	// A family with no readable pair is absent. Always written, empty included.
	HeldEquipment map[string]HeldEquipment `json:"held_equipment"`
	// HeldAttach: per equipment model key, the gadget's own attach marker (StringID 14ac4d3b, on
	// every gadget model) in model space (GLB axes), the point and turn the game lines up with the
	// body marker it hangs on (held_equipment.go). A key without the marker is absent. Always
	// written, empty included.
	HeldAttach map[string]PadOffset `json:"held_attach"`
	// GadgetEffects: per equipment model key, the particle effects the equipment's in-hand gadget
	// object attaches at its model's markers (gadget_effects.go: the Active Camo's blue glow), drawn
	// while the gadget is held. A key whose gadget reads no effect is absent. Always written, empty
	// included: an index without the field predates it and is stale.
	GadgetEffects map[string][]IdleEffect `json:"gadget_effects"`
}

// BodyMarker is one instance of a Spartan body marker, in its bone's local frame (GLB axes): its
// position and rotation, with the region and permutation the instance is bound to (StringID, 8
// lowercase hex digits; "" when the instance is bound to no region or permutation, rank -1 = all).
type BodyMarker struct {
	Bone        string     `json:"bone"`
	Position    [3]float32 `json:"position"`
	Rotation    [4]float32 `json:"rotation"`
	Region      string     `json:"region,omitempty"`
	Permutation string     `json:"permutation,omitempty"`
}

// HeldEquipment is where a family's held gadget sits on the player: the family's model key (the
// pickup's own model), the body marker it hangs on while carried, and the marker it sits at during
// use (either empty when the game's tag does not name one).
type HeldEquipment struct {
	Model   string `json:"model"`
	Carried string `json:"carried,omitempty"`
	Use     string `json:"use,omitempty"`
	// Variant: the variant the family's `sofa` draws its gadget in (attached object +0x8c, 8 hex
	// digits): the gadget's own effects are those of this variant (camo 734ac9f4, over_charge
	// 8f36d97b on the shared bloc d2939254). Empty when the sofa names none.
	Variant string `json:"variant,omitempty"`
}

// EquipmentRuleCurrent is the current Equipment rule: 2 maps a family named by several pickup
// objects (two grapples, two walls) when their models are the same; 1 (unrecorded) mapped only a
// family named by a single object.
const EquipmentRuleCurrent = 2

// SchemaCurrent is the current library index schema. Bumped when the build output changes
// (the models the library holds), so a library built by an older version of the app is
// outdated and rebuilt by the normal build flow; an index without a schema (built before
// schema versioning) is outdated. 3: the energy shader's self-light (the Sentinel Beam's energy
// parts) is read from its declared emissive_intensity and its tint map. 4: the weapons' idle
// particle effects (idle_effects, the Shock Rifle's electricity) and their fx-* files. 5: the idle
// effects' weapon functions carry their mapping (the Heatwave's `fx_camo_off` is 1 - camo).
// 6: vehicle models and the Spartan's vehicle-seat animations. 7: the Spartan shield's impact
// generator (shield_hit) and its fx-* textures. 8: the models carry the game's vertex normals
// (himap geometry_normales.go), so the view shades them smooth instead of faceted. 9: the shield
// generator's function properties carry their curves (the hit's intensity and radius over the time
// since the impact). 10: the weapons' shot effects (shot_effects: the Shock Rifle's firing, flight
// and impact effects, its projectile's speed and range) and their fx-* files; a particle property
// may be a periodic function (himap effet_arme.go), so idle effects gain the systems it had left out.
// 11: a weapon shot carries its barrel's burst (shots per fire, rate of fire, projectiles per shot,
// error angle, fire recovery): the Shock Rifle's three projectiles per trigger pull. 12: the shot
// table carries the grenades' flight effects (the plasma grenade's glow, shader 0461c4a7). 13: the
// weapon and equipment models' pad markers and ground scales (pad_offsets, ground_scales: how a pad holds its item, and at what size).
// 14: weapon models use the weapon tag's default model variant. 15: the equipment pad's glow
// (pad_glow: its cheap lights and lens flares). 16: the pad glow's light volumes (its upward
// cone), and textures read through the shared bitmap decoder (_hd1 mips, BC6H, row pitch). 17: the
// vehicle models' weapon markers (vehicleMuzzles: primary_trigger, secondary_trigger, turret), and
// the Falcon, Shade, auto turret and fixed turret models. 18 (onyx): the macro-layered object
// shaders read their layer-1 color map by texture rank, and Forge structure shaders their real
// base color (ported from infinite-library 33bd403, 23488a2). 19 (onyx): the shader's detail
// block (extras.couches.detail, infinite-library ef1eda7). 20 (onyx): every weapon's projectile
// shot effects and their roles (infinite-library fd5b865). 21 (onyx): vehicles and grenades read
// through the Library's model chain (infinite-library 85a64c2), each Warthog variant with the turret it
// mounts. 22 (onyx): the grenades' detonations read through the Library's particle readers (the
// Frag's 5251a763), their systems naming their program family. 23 (onyx): effect textures say
// whether their format has one channel (IdleTexture.Mono, infinite-library 3efb386). 24 (onyx):
// the Library's particle_look.go re-ported at 7e5acef (heat maps' own frame count, traced cores).
// 25 (onyx): particle_look.go at 0facd51 (the traced recipes' constants, the self-palette program,
// reflection dropped from four shaders). 26 (onyx): the shield's recharge generator (shield_recharge,
// efge 673edb15) and every shield generator's colors and color table. 27 (onyx): particle_look.go at
// 984a617 (the lit, tint, radial and procedural particle programs). 28 (onyx): particle_look.go and
// effect_functions.go at 795d7b6 (procedural and two radial shaders left out, curve type 2 and the
// 20-byte multi-spline tails read: more systems drawn). 29 (onyx): the shot effects' GPU particle
// generators (lib_generators.go, infinite-library 795d7b6). 30 (onyx): particle_effects.go and
// particle_look.go at 250aee0 (the emitters' movement template as a tag reference, 455c929b's
// recipe constants). 31 (onyx): idle effects himap reads none of through the Library's readers
// (the Energy Sword's plasma), and the age, turned_on, stowed and alive imports named. 32 (onyx):
// the sword's plasma held back again (libIdleEffects). 33 (onyx): on again, with the Library's fix.
// 34 (onyx): the shield's events (shield_events, infinite-library c8fdc47) in place of
// shield_recharge, whose generator is the despawn event's.
// 35 (onyx): the shot effects' cheap lights (ShotEffect.lights, infinite-library 2cb0850).
// 36 (onyx): idle effects carry their attachment's variants and the weapon model's drawn variant
// (infinite-library 6eba6a2).
// 37 (onyx): idle effects carry their particle and trail generators.
// 38 (onyx): weapon decals draw with their coverage, not as grey slabs (the Library's 806f8cf
// ported into himap: the decal-sheet family bakes to BLEND, the relief-only and unmapped
// decal-rank materials are left out of the GLB).
// 39 (onyx): pad_glows replaces pad_glow: each pad kind's own glow effect by Forge type (the
// grenade dispenser's 1c491e84 beside the equipment pad's cf098056), and a light volume whose
// color is one constant register is read (the pad cone's outer glow, efge 507d2751).
// 40 (onyx): a light volume carries its manual exposure (manualExposure, exposureAmount) and
// depthFadeInvert, read from the pixel stage's $Globals.
// 41 (onyx): shot_effects.grenades carry their equipment's resting effects (idle: the plasma's
// eqip caaadcb0 attachment effe e633fce7), drawn on the grenades lying on dispensers.
// 42 (onyx): coated hard-surface zones bake the swatch colors, roughness and metalness decoded
// from shbc dc0f2c8a (Library 3d4b2dd) instead of fixed grays; palette emissive only where the
// material's shader declares slot_k_emissive_intensity.
// 43 (onyx): shield_events carry each event's particle generators (the break's team-colored
// sparks, efge 309c8665), and a generator's noiseFieldSeed reads as an int.
// 44 (onyx): particle generators carry the rest of the collision response (killInstanceWhenStopped,
// collisionTimeDelay, collisionRadius, collisionOffset, collisionBounceForward), so the grenade
// sparks collide.
// 45 (onyx): particle meshes (fx-<id>.bin) are read as their Section's index buffer type says, a
// strip where it is 5 or 0 (the Frag's flash sphere had drawn every other face, read as a list).
// 46 (onyx): the same in the Library's reader (library.ParticleMesh), which the grenade and
// vehicle effects' meshes go through.
// 47 (onyx): a system read through the Library writes one entry per emitter (libSystems), where it
// had kept the first emitter only.
// 48 (onyx): the Shroud Screen's deployed bubble material (shroud.go: mat c3214bb8's 9 sampled
// bitmaps, $Globals constants and 12 animated function parameters, read generically through
// himap.LitMateriauBrut), for its own shader port (shroud3d.ts) in place of the hand-built sphere.
// Extended (onyx, same schema): the deploy burst's big hex-panel shell and its bubble-sized
// companion mesh (shroud.go ShroudMaterial.ShellEffect, effe 6e724bd2, particle_look.go layouts
// 84b96a4d/83b64e1a ported from infinite-library 76b778d), read through the Library's effect
// reader (lib_effects.go libEffect) in the same ShotEffect/IdleSystem shape a weapon's shot and
// idle effects already carry.
// 49 (onyx): the same shell, bumped on its own so libraries already built at 48 (before the shell
// landed) rebuild with it.
// 50 (onyx): the Energy Sword blade (and any other Hologram-shader material) carries its real
// Hologram textures and values in extras.hologram (himap/hologram.go), ported from
// infinite-library e3eca56d; a library built at 49 drew it with the untextured tinted-glass
// fallback.
// 51: the Spartan's equipment markers and the held equipment table (body_markers, held_equipment).
// 52: the gadgets' attach marker (held_attach).
// 53: the effects each equipment gadget object attaches (gadget_effects).
// 54 (onyx): trail generators on the five unlit trail shaders (3f3024a7, f021d4cb, b206f44e,
// 138a1402, a95885de) and their paletteMap (library generator_trail.go at infinite-library
// 559c201d): the Dynamo's and Spike's flight trails.
// 55 (onyx): the zoom comes from the weapon's sight (`west`, weaponicons/sight.go): the reticle
// table's magnifications and zoomed ranges are the sight's, and each entry carries its `sight`
// (ADS in/out, per-level transition, fov scale, scope screen).
// 56 (onyx): shot effects carry their camera distance curve (`cameraCurve`) and a system's own
// camera range (infinite-library camera-distance-curve.md).
// 57 (onyx): a model mesh with no LOD under 40,000 triangles keeps its finest LOD, not the last
// list entry (map-images/library geometry.go pickLOD; the vehicles and grenades read through it).
// 58 (onyx): shot_effects.translocator, the Quantum Translocator's anchor and teleport effects
// (translocator_effects.go).
// 59 (onyx): the translocator's tether beam generators (generator_beam.go, the reads in
// translocator_effects.go) and each translocator marker's rotation, read by the viewer to play
// the effects in their markers' frames. The installed 58 predates both.
// 60 (onyx): the translocator's carrier shell (activeShell) and beacon-out screen effect
// (activeScreen, translocator_screen.go). Both landed after the 59 libraries were built: a 59
// library without them is current by every other check and would never draw them.
// 61 (onyx): the Spartan's fx_root and fx_leg body markers and the translocator's activeLocations
// (the active effect's systems on the owner's animated pelvis and legs). A 60 library lacks both.
// 62 (onyx, nit-shock): the idle effects' cheap lights (IdleEffect.Lights: the Shock Rifle's blue
// housing glow) and the emitter flags of the systems himap reads (from the Library's reader), and
// the weapon shot effects' beam generators (the Shock Rifle's firing beam, db4e7b09). A 61 library
// lacks all three.
// 63 (onyx, nit-grapplearm): the Spartan's l_lower_arm body markers and the held placement of the families the
// energy catalog does not pair, read from their pickup's sofa (held_equipment.go readSofaHeld):
// the Grappleshot on l_lower_arm, the Thruster on equipment. A 62 library (installed) has neither,
// and the viewer no longer infers the grapple's placement.
// 64 (onyx, nit-grenades): the contrail generators (shader c521017d, GeneratorEntry.Contrail):
// the Frag and Plasma grenades' flight trails. A 63 library drops them.
// 65 (onyx, nit-shields): the broken shield's depleted loop (shot_effects.shieldDepleted, effe
// 5f5e948b, shield_depleted.go) and its five unnamed Spartan body markers in body_markers. A 64
// library has neither, so the arcs would never draw.
// 66 (onyx, nit-grenades2): every particle system's near and far fades from the himap reader too
// (IdleSystem.NearFade/FarFade); a 65 library has them only on effects the Library reader read.
// 67 (onyx, nit-shields): particle emitters carry their tint override modes (tintOverrideMode,
// tint2OverrideMode, idle_effects.go): the shield depleted loop's Team Color. A 66 library draws
// the arcs white.
// 68 (onyx, nit-shields): the shield break's particle systems (shot_effects.shieldBreak, effe
// 85659616, shield_depleted.go); a 67 library has no break burst.
// 69 (onyx, nit-grenades2): the grenades' surface detonations (shot_effects.grenades[].surface,
// the Frag's 62830502 and 61b3e97b) and their decal systems (ShotEffect.Decals, the scorch decs
// 49b21946 and its albedo fx-d0f6b117.png); a 68 library plays the airborne blast on the ground
// and stamps nothing.
// 70 (onyx, nit-shields): a multi-spline piece of kind 10 carries its start, width and exponent
// (both readers, `curveAt`); a 69 library holds those pieces as two-coefficient lines (the shield
// break pop's intensity negative over its life) or, through himap, lacks their emitters.
// 71 (onyx, nit-grenades2; 70 is nit-shields' kind-10 pieces): a weapon whose material effects name
// different default-material effects in different slots takes slot 15's, the impact (the Vestige
// Carbine 3e070217, 000026b6, 000041b7); a 70 library leaves them out of shot_effects.weapons and
// the view draws their shots with the stand-in muzzle light.
// 72 (onyx, nit-grenades2): uncompressed texture arrays are read (himap LitCoucheBitmap): the
// firing sprites 112e6ca9 bring the Skewer, the Mangler, the Auto Turret, the Spiker and four
// unnamed weapons into shot_effects.weapons; a 71 library leaves them out.
// 73 (onyx, nit-hud; 72 is nit-grenades2's arrays): the objective navpoints' anchors:
// navpoint_markers (the flag's and the ball's chud_nav_point, model space) and the Spartan's
// chud_nav_point and head in body_markers; a 72 library has neither and the waypoints stand at the
// objects' centers.
// 74 (onyx, nit-grenades2): the lit particle generators (GeneratorEntry.Lit, shader f45bd0ca: the
// Dynamo's blast chunks, efge dd02e9b2) with their material and base, alpha and normal maps; a 73
// library leaves them out and the Dynamo's blast has no chunks.
// 75 (onyx, nit-grenades2): the Spike's lit trail (544876ba, efge aaf4de3c generator 1) exported as a
// trail with TrailMaterial.Lit; a 74 library leaves it out.
// 76 (onyx, nit-grenades2): a decal's material tint (DecalEntry.Tint, AlphaMultiplier: decal shader
// 9986ae8d, the Plasma's ground decals); a 75 library draws them as their picture's own color.
// 77 (onyx, nit-shields): shield_events.health, the biped's health pass (effe e38f201a, efge
// 89f05d91), and generator properties combined with a second input keep their curve (combine,
// combineInput); a 76 library has no health pass and the armor never shows the damaged shield's
// hex net.
// 78 (onyx, nit-reticles): each sight's `hide weapon in ADS` flag (SightTiming.HideWeapon, west
// root 0x128 bit 3); a 77 library has none and no first-person weapon leaves the screen in ADS.
// Also the sights' attachment objects (SightTiming.Attachments, attach-<object>.glb: the Bandit
// Evo's Holopoint, the BR75's scope); a 77 library draws neither.
// 78 (onyx, nit-weaponfx): every weapon's projectile carries its detonation roles read through The
// Library (as a grenade's) and its surface detonation (WeaponShot.Surface: the M41 SPNKr's blast
// 61b3e97b beside the debris 62830502); a 77 library has neither and a shot projectile's blast is
// the flights layer's staging.
// 79 (onyx, nit-weaponfx): every weapon's barrel projectile's render model (proj<id>.glb,
// ProjectileKey) and WeaponShot.Model naming it; a 78 library has none and a shot projectile flies as
// its effects only.
// 80 (onyx, nit-equip): the active camo's distortion texture (Index.ActiveCamo, fx-2178e580.png);
// a 79 library has none and the camo draws undistorted.
// 80 (onyx, nit-s7lens): scope_lens, the S7 Sniper's hip scope lens bitmaps (scan 24d2babb, hz bar
// 0698352e, UI 079a52da, scope_lens.go); a 79 library has none and the lens draws without them.
// 81 (onyx, nit-s7lens): scope_lens's scan and UI slots swapped to the material's bindings (scan
// 079a52da, UI 24d2babb, `libtool material d070ed05`); an 80 library draws the scan mask as the UI
// and the lens shows a cyan block instead of its reticle.
// 81 (onyx, nit-vehshots, same build): the vehicle weapons' shots in shot_effects
// (vehicleWeaponKeys: the Scorpion, Wraith, Banshee bomb, Wasp missiles, Warthog rocket turret,
// Falcon grenade turret), their firing effects without weapon markers; an 80 library has none and a
// vehicle shot flies as a dot.
// 81 (onyx, nit-dropwall, same build): drop_wall, the deployed Drop Wall's model (attach-91625e05.glb, bloc
// 91625e05 / mode e9126718) and its shield material (mat 7f25ce10, shdv ba125350: textures,
// $Globals, UV scrolls), ported from infinite-library 84c351c0; an 80 library has none and the
// wall draws nothing.
// 82 (onyx, 2026-12-02): a weapon whose sight carries an attachment object draws its model's
// `scope` region in its `scope` permutation (weaponicons/sight_regions.go: the Bandit Evo's coated
// Holopoint), and the sights' attachment objects (attach-0000c1f5, attach-0000b240) are no longer
// built or posed; an 81 library draws the Evo with a grey round hood on top.
// 83 (onyx, fix/pad-navpoint): pad_glows gains the weapon pad's glows, "power" fd507a55 and
// "other" b24d2ea2 (foki 08bdb1d1, pad_glow.go); an 82 library has none and weapon pads draw no glow.
// 84 (onyx, fix/equip-line): shot_effects.padItems, the effects each equipment pickup object
// attaches while it sits on its pad (pad_items.go: effe 7e955dc0 at fx_root, its vertical line prt3
// dd5be119 and floating icon), with each effect's scale A override (ground_pickup); an 83 library
// has none and equipment pads draw no line.
// 85 (onyx, fix/equip-icon): every library-read particle render carries its sprite quad rect
// (IdleRender.spriteRect, the prt3's runtime gpu_sprite_array) when it is not the square
// (-1, -1, 2, 2); an 84 library has none and the pad line dd5be119 draws 8x too wide.
// 86 (onyx, fix/firing-flash): a firing effect none of whose systems himap reads takes the
// Library's readers' systems (shot_effects.go libFiring), as a detonation does: the BR family's
// 54e44bf4 gains its first-person muzzle flash (event 0, camera 1, at ee18be86 and 4372ce4c); an
// 85 library exports its lights alone and a kinetic weapon fires with no flash in first person.
// 87 (onyx, fix/firing-flash): a Library read that fails (a bitmap the writer cannot convert,
// format 2: e3990ba9, 00426056) leaves its systems out instead of the weapon; the 86 library lost
// the whole shot of 16 weapons (96 shots against 80), the S7 00008594 among them.
// 88 (onyx, fix/s7-trac): a shot effect's tracer parts (`trac`, shot_tracers.go): the S7's
// projectile attachment 5c5324ed (trac 5bd7f9a7, its smoke trail) is exported; an 87 library
// leaves the S7's flight empty.
// 89 (onyx, fix/lens-occlusion): each pad flare carries its lens tag's occlusion box
// (`occlusion`: reflection index, inner radius scale, min/max pixels, offset and direction), which
// the viewer's pixel-count occlusion test reads; an 88 library has none and a flare falls back to a
// one-ray test.
// 90 (onyx, fix/shield-arcs): the sprite, flow and mesh particle layouts (9b1c511e, 0461c4a7,
// 96db07b6, and every shader derived from them, e2ec040c among them) export useExposureOverride
// and exposureAmount, which the particle pools apply (`particleExposureShare`); an 89 library has
// none and the broken shield's crackles (b7ebbb87, amount 0) draw exposed by the scene.
// 91 (onyx, feat/equipment-use-effects): shot_effects.equipmentActivate (each equipment's carried
// eqip activate effect, played on the holder at each use, equipment_activate.go) and its unnamed body
// markers (837cc441, the left hand) in body_markers; gadget_effects carry their attachments'
// variant names and held_equipment each family's sofa variant, so the camo and overshield gadgets
// (shared bloc d2939254) each draw only their own glow. A 90 library has none of the three.
// 92 (onyx, feat/equipment-use-effects): an activate effect's locations on the equipment's gadget
// model (gadgetMarkers: the repulsor's d50de22b, 01f64024), body markers the Spartan lacks read from
// the first-person arms (4223c819), and shot_effects.knockbackBiped (3c38cb9c, a pushed player's).
// 93 (onyx, feat/equipment-use-effects): shot_effects.thrusterEvade, the Thruster's push effect
// (244caacd, its contrail efge 9841a91c), which replaces the view's estimated exhaust cone.
// 94 (onyx, feat/equipment-use-effects): gadget_effects carry their lens flare parts (flares: the
// translocator 75c1dbbf's five, the repulsor 7dddc2bb's, the thruster 857c9529's, the shroud
// e401f773's), drawn following the gadget's marker; a 93 library has none.
// 95 (onyx, feat/equipment-use-effects): shot_effects.equipmentActivate entries carry their ability's
// duration and secondary flag 26 (abilitySeconds, livesAfterDeactivation: the Repulsor's 0.2 s cut)
// and map their lights' own locations (the camo hand light d9bec0d8 at 837cc441).
// 96 (onyx, feat/equipment-use-effects): shot_effects.equipmentActivate entries carry their markers
// on the first-person arms' model (armsMarkers: 837cc441 on b_l_hand, fx_root on b_pedestal), which
// the view tries first in first person, as the exe's first-person marker search (0x1407f3870).
// 97 (onyx, feat/equipment-use-effects): shot_effects.equipmentClipEffects, the effects an
// equipment device's activation clips fire (the translocator's fbe195c5 and 22e2ca4b, on device
// model 7a8925a1's markers), per clip weapon class.
// 98 (onyx, fix/repulsor-arm): a held family whose sofa parents its gadget on the use marker with
// no secondary parent marker is carried there too (the Repulsor on knockback_attach, the left
// forearm, not the belt `equipment`).
// 99 (onyx, fix/sensor-models): deployed_models, the Threat Sensor's and Threat Seeker's thrown
// devices (proj149cabec.glb, mode f01a41d3; proj452c58b1.glb, mode ec4d0507, deployed_models.go),
// which the view draws at their placements; a 98 library has none and the view draws no device.
// 100 (onyx, feat/weapon-charms): charms, the stored matches' equipped weapon charms (charms.go:
// each charm ocad's bloc as attach-<bloc>.glb) and each weapon's "charm" marker frame (c64d3300);
// a 99 library has none and no weapon hangs a charm.
// 101 (onyx, feat/weapon-charms): a charm whose render model is skinned (the War Hero's 1d08c5bb:
// root, link, charm nodes) is written skinned with its bones (charms.go charmSkin), so the view turns
// its link and charm about their own pivots; a 100 library's charms are one rigid node.
// 102 (onyx, fix/equip-activate): each shot effect system's eventStart, its event's start (the delay
// its cheap lights already took, eventStarts), so the camo's first-person hand sprite plays 0.4 s in
// and the Overshield's chest burst 1.4 s in; a 101 library starts every system with its effect.
// 104 (onyx, fix/pp-charge; 103 is fix/equip-pad's): each weapon's trigger charging effects
// (Plasma Pistol 3515e05a, Ravager f2f07715) among its idle effects, marked `charge`, with their
// lights and eventStarts (idle_effects.go chargingEffects); a 102 or 103 library has none and no
// held charge glows.
// 105 (onyx, feat/weapon-charms): charms.collision, each charm phmo's gun proxy hull and charm sphere
// (charm_collision.go), so the swing rests the charm on the gun; a 104 library's charms collide with nothing.
// 106 (onyx, fix/shot-leftout): every shot, impact and detonation effect system himap leaves out is
// added from the Library's read (shot_effects.go, leftOutSystems); a 105 library's partly read shot
// effects lack them.
// 107 (onyx, fix/equip-pad; written as 103 on its branch): pad_glows gains the power-up pad's glow, weaponPad "powerup": kit
// foki c0729672 (mach 418ec009)'s spawnedParticleFX 59cedc82 (pad_glow.go); a 106 library has none
// and power-up pads draw no glow.
// 108 (onyx, fix/pp-shot): a particle on shader c7e13323 (the Plasma Pistol's charged shot cone,
// prt3 9aa55d51) carries its fresnel constants (third_party particle_look.go fresnelCores); a 107
// library's cone draws without its fresnel opacity, a dark octagon over the shot's core.
// 109 and 110 (onyx, fix/gadget-face): gadget ability variant regions, reverted (the held camo device lost
// its body); 111 rebuilds a 109 or 110 library without them.
// 112 (onyx, fix/charged-shot; written as 111 on its branch): WeaponShot now carries Barrels (every barrel
// past barrel 0: its projectile, flight and chargedVisual) and ChargedBarrel (the barrel index a charged
// shot draws); a 111 library has no Barrels field, so the view's charged bolt core draws nothing.
// 113 (fix/air-crouch): the Spartan body's BodyAnimations gains crouch:rifle:airborne_arc (the
// crouch mode's own airborne pose, legs tucked); a 112 library's body has no clip under that
// name, so an airborne crouched Spartan keeps playing the extended-legs combat airborne pose.
// 113 (onyx, fix/charm-light): the diffusGenerique materials (shader 41bbd6ad and siblings, e.g.
// the weapon charm mat_8c679ca6) now bake their own control_map_texture into the layer's Couche
// (himap couches.go), textured roughness and metal instead of the flat matte default; a 112
// library's charm has no Controle/Matiere on that layer and draws flat.
// 114 (fix/vehicle-seats): the Warthog GLBs' vehicleSeats gain seat "2", the gunner, read from the
// mounted turret's own `warthog_g` marker in the chassis frame (library.go mountedSeats); a 113
// library has no gunner seat, so the gunner stands at a generic box offset behind the cab.
// 115 (fix/turret-seats): the Shade (000df0c4, `shade_d`) and fixed turret (3a8060e2 Scrap Cannon,
// b857fb95, `turret_g`) GLBs gain vehicleSeats "0", and the Spartan body's BodyAnimations gains
// their seat clips shade_d:idle and turret_g:idle; a 114 library's gunner stands at a generic
// offset holding his own weapon.
// 116 (fix/oddball-fx): an idle effect's systems at the location `replace` (54b94882) play at the
// attachment's own marker (idle_effects.go `attachmentLocation`, infinite-library
// oddball-effect-chain.md 12.4) instead of being left out; a 115 library has no flames or mesh
// shells on the Oddball skull (bfcde6cd's 029c944c, ef15af85, 0330b15f, b6946b1f at fx_root).
// 117 (fix/oddball-fp-flame-fade): particles on c8fefad4 and 9c8f6a88 carry their flow constants
// (oflowmap_texture_frameCount, flowStrength, oflowLooped, flowAffectsAlpha; library flowCores)
// and 9c8f6a88's its fresnel (fresnelIntensity, fresnelPower, opacityMin, fresnelInvert); a 116
// library draws the Oddball flames and skull shell without the flow warp, frame blend or fresnel.
// 118 (fix/oddball-fp-flame-fade): every idle/shot emitter carries particleCenterOffset (emitter
// +0x194), from which the drawer rebuilds a sprite rect's x, y as the engine does; a 117 library
// keeps the prt3's rect and its +0x18 center shift, drawing the Oddball flames about 0.9 size high.
// 119 (fix/held-sensor-sentinel): held_equipment honors the sofa attached object's visibility
// behavior (+0xa9): the Threat Sensor (sofa a0ed8dfc, 1 = shown by its animation) is no longer
// carried on left_grip; a 118 library draws it in the left hand the whole match.
// 120 (fix/skull-flames): an idle effect's system carries its camera offset (system +0x40), which
// the idle export dropped while shot effects kept it; a 119 library draws the Oddball's first-person
// flames (029c944c system 1, -0.025) at their emitted point, behind the skull.
// 121 (fix/shot-distance): a weapon's shot markers include the locations of the firing systems the
// Library's read filled in; a 120 library has no marker for the BR75's and MA40's third-person
// muzzle systems at 4372ce4c and 7da24021, nor for any of the Sidekick's, so they never draw.
// 122 (fix/camo-activation): shield_events.events.camo, the Active Camo activate effect's (effe
// b6c254ee) shield generator efge cae7b355 at its event 3 (delay 1.1 s, 1.5 s); a 121 library has
// no camo event, so the white shield flood on activation never draws.
// 123 (fix/camo-activation): the camo event carries its generator part's location (efge cae7b355 at
// c510bc96 fx_root); a 122 library centers its hit on the biped's origin, at the feet.
// 124 (fix/camo-activation): a shield generator's a8_unorm texture is written as the GPU samples it,
// (0, 0, 0, a), as fx-<id>-a8.png; a 123 library has efge cae7b355's second noise (bitm 00003b45,
// 1x1 a8 at 1.0) white, so its plasma term is about 0 and the camo flood draws nothing.
// 125 (fix/shield-fill): shield_events.fill, the biped's always-on shield generator attachment (bipd
// ce809021 attachment 2, effe 661d5f3e, efge 29e3893e, scale A function 32: no import, default 1),
// and every shield generator's alphaBlendMode and doubleSided; a 124 library has no fill, so no
// Spartan draws its scanlines.
// 126 (feat/equipment-overlays): the Spartan body carries every carried equipment's third-person
// activation animation (eqip abilities[0] +0x328, baked as `<mode>:<class>:<action>`) and the asset
// extras' equipmentActivation (family -> action); a 125 library plays no third-person activation.
// 127 (fix/shield-fill): outline_patterns, the osgd 023bc98e pattern bitmaps (10e083fe, e97972df,
// 50724b27) with their sizes; a 126 library has none, so the player outline fill draws unpatterned.
// 128 (feat/equipment-overlays): the activation clips are read from the sets' overlay tables (set
// record +0x1c); a 127 library baked none (it looked for them among the actions).
// 129 (fix/firing-effects): a Library-read system whose texture has a pixel format the writer does
// not convert is left out alone (lib_effects.go libSystems); a 128 library dropped every system of
// that effect, so the S7's firing effect cf6e9c21 and four others drew their lights alone.
// 130 (fix/br75-heat-flash): heat particle looks (881b405d, d6b89d52, 16d89a79) carry
// useExposureOverride/exposureAmount and the heat black/white point; a 129 library drew the BR75's
// heat flash (prt3 18ee4639, exposureAmount 0.5) at the full view exposure.
// 131 (fix/camo-look-curves): active_camo carries the Spartan's camo rule (bipd ce809021 level,
// interpolation time, minimum dinged amount), his glgo 003ef767 row's three look curves and every
// weapon's "active camo ding"; a 130 library has none, so the camo amount keeps the episode's goal
// with no ramp or ding and the overlay draws the amount as its alpha.
// 132 (fix/particle-edge-fade): every emitter carries its angle fade range and cutoff (emitter
// +0xdc, +0xe0, degrees) when non-zero; the view's edge-on fade is the game's 8b9fc04d rule from
// them, so a 131 library fades an emitter whose angles are set as if both were 0.
// 133 (fix/particle-hdr-blend): a texture of a float or BC6H format (written tone mapped to sRGB
// codes by bitmapdecode) is flagged sRGB whatever its curve (himap EspaceBitmap); a 132 library
// read the BR75 heat palette f7a6e819's codes as linear, its orange drawn as a pale tan.
// 134 (fix/camo-hold-cmoe): an equipment activate effect carries its camo effect (cmoe) parts,
// camoParts, which the view adds to the wearer's own camo amount (cmoe fa9b5489 on the Active Camo).
// 135 (feat/emitter-child-effects): every emitter carries its child effect list (+0xe4,
// IdleEmitter.Effects), a "don't render system" carrier keeps its entry with an empty render, and
// the shot table holds each child effect (read recursively, shotReader.childEffects); a 134 library
// has no children, so the view drops carriers as before.
// 136 (fix/particle-near-fade): an emitter's movement gravity, drag and rotational drag come from
// its own inline movement struct (emitter +0x3cc, movements +0x400), the template pmov only as
// fallback; a 135 library gave every Frag and Spike blast system pmov 7b6b8e9a's gravity 1, drag 2.
// Bumped once more on merging the two branches, which had both claimed 135.
// 137 (fix/near-fade-effect-scale): every system read with the Library carries its effect's instance
// scale (effectScale, the effe root's global size scale +0x3c), which the view divides the near-fade
// depth by; a 136 library has none, so the Spike's ab351e9c (0.5) faded out at twice the distance.
// 138 (fix/streak-trails): the lit trail shader 8e501074 is read (length U, lit), so the Frag and
// Spike blast carriers' child effe 187ef3ed carries its smoke trail efge d0470cae; a 137 library
// left it out ("shader 8e501074's forward program is not traced").
// 139 (fix/s7-tracer): a shot tracer's alphaBlend is the trac record's alpha blend mode +0x1bc (3,
// alpha_blend, on the S7's 5bd7f9a7); a 138 library wrote the runtime byte 0 and the view added the
// smoke trail as light.
// 140 (fix/s7-tracer): a shot tracer carries its uv tiling and scrolling (record +0x1c8, +0x1d0).
// 141 (fix/s7-tracer): and its appearance flags (+0x160), which switch the origin and edge fades.
// 142 (fix/s7-streak): a shot tracer's bitmaps by their material shader's texture slots, and its
// palette ramp (372f7b60's palette_textureIndex): the S7's second tracer of 5bd7f9a7 carries
// palette 82482d69 beside its base 5828aa9d; a 141 library drew that base as the color.
// 143 (feat/weapon-models-wire): shot_effects.killEffects, every weapon kill effect of the
// customization globals (ocgd root +0x88, kill_effects.go), played on a kill's victim.
// 146 (feat/heatwave-mode; 144 and 145 were taken by builds of other branches): every barrel of a shot
// carries its projectile's velocities, range, bounce range and acceleration range and its direction
// offsets (WeaponShot, WeaponBarrel); a 143 library has none, so the Heatwave draws no spread.
// 148 (feat/weapon-charge; 147 was taken by a build of another branch): a further barrel carries its own
// projectile's detonation (WeaponBarrel.Roles, Surface); a 146 library has none, so the Ravager's
// charged shot blew up as its normal one, without the burning ground it leaves.
// 147 (fix/lens-visibility): every served lens flare's occlusion box carries its occlusion
// reflection's intensity and scale X / Y and the lens's falloff function (+0x7c), for the exe's
// visibility rule (weapons.FlareOcclusion); a 146 library has none, so the viewer cannot apply the
// drop rule or the game's pixel estimate.
// 148 (fix/tracer-exposure): a shot tracer carries its material's manualExposure and exposureAmount
// and each texture its format's swizzle (tracer_look.go); a 146 library has none, so the view
// exposes every tracer plainly and reads its textures as before.
// 149 (147 and 148 were each taken by builds of more than one branch): the lens flare fields of 147
// and the tracer fields of 148 together, so a library any of those builds wrote rebuilds.
// 150 (fix/particle-gravity): an emitter's movementGravity, movementDrag and
// movementRotationalDrag come from its own inline movement block only, never from the pmov its
// template names (the GPU update's slots 17-19); a 149 library gave the Oddball starburst
// c18204c9 and every Shock Rifle idle system (1e471031) their templates' gravity, so they fell.
// 151 (fix/flag-hands): the Spartan body's BodyAnimations (spartan.glb) gains the hammer class's
// two-handed stances and directions for the flag, airborne and crouch included; a 150 library
// blends rifle hands into the flag carrier's grip.
// 157 (merge of feat/weapon-charge into main; 151 to 156 are held by other branches): the further
// barrels' own projectile detonations of feat/weapon-charge's 148 (WeaponBarrel.Roles, Surface) on
// top of main's 150, so a library any of those builds wrote rebuilds.
// 158 (fix/dim-glows): each pad glow carries its effect's cheap lights (PadGlow.ShotLights, the
// weapon pad's b24d2ea2 and fd507a55 two each); a 157 library has none, so its pads draw no light.
// 159 (fix/ground-fire; 158 is held by another branch): a grenade carries its projectile's material
// effect radius (GrenadeShot.MaterialEffectRadius, proj +0x958), the length of the downward ray that
// picks its ground or airborne detonation; a 157 library has none, so the view keeps its own rule.
// 160 (land/shield-ring; 158 and 159 are held by other branches): a particle on shader c047d2b0
// (the shield break's ring a5580db0) carries its fresnel constants (third_party particle_look.go
// fresnelCores); a 157 library draws the ring's sphere without its fresnel opacity.
// 173 (feat/left-hand-ik; 161 to 172 are held by other lines): the index carries hand_ik, each
// weapon's left_hand_spartan marker and the modes whose IK set pulls the Spartan's left hand onto
// it (hand_ik.go), and spartan.glb's body clips that set animation_event_function_left_hand_ik carry
// its curve (mapmesh spartan_hand_ik.go); a 160 library has neither, so every left hand plays its
// clip as baked.
// 175 (fix/flag-sprint-fp; 174 is held): spartan.glb bakes combat:hammer:ctf:throw_ball (graph
// 000033ce clip 356), the flag carrier's throw; a 173 library has no third-person flag throw, so
// the body snaps from the carry to the next weapon's pose.
// 176 (fix/particle-decodes): every shot effect carries its effe root's scale A and B override
// function names (ShotEffect.ScaleAOverride/ScaleBOverride, root +0x40/+0x44), and a weapon whose
// firing effect names one carries its object functions and magnification levels
// (WeaponShot.Functions, ZoomLevels; effect_scales.go); a 175 library fires the BR75's and MA40's
// first-person flash at scale B 1, which draws it at alpha 0.
// 180 (177 to 179 are other branches' builds): a painted hard surface's images lie beside the GLBs
// that name them (internal/texdepot), the game's own blocks where it stores BC7, BC1 or BC5; an
// older library's GLBs carry them, encoded again.
// 181 (feat/shock-arcs): the shot table carries the bolts a shot sends on from what it hit, by the
// damage they deal (ShotTable.Chains, chain_arcs.go), and a projectile's own impact effects as roles
// (shot_effects.go); a 180 library has neither, so the Shock Rifle's arcs are not drawn.
// 182 (fix/weapon-charm-drawn): a surface whose shader never clips is not cut; a 181 library's charms lack their bodies.
const SchemaCurrent = 182

// LibraryName is the weapon library's folder in the data folder (internal/librev has the layout).
const LibraryName = "weapons"

// LibraryDir is the folder this build reads the weapon library from.
func LibraryDir(dataDir string) string { return librev.Dir(dataDir, LibraryName, SchemaCurrent) }

// ServedDir is the folder the weapon library is served from: LibraryDir's, or the last version's
// while this one has none (librev.ServedDir).
func ServedDir(dataDir string) string { return librev.ServedDir(dataDir, LibraryName, SchemaCurrent) }

// LibraryBuildDir is the folder this build writes the weapon library into.
func LibraryBuildDir(dataDir string) string {
	return librev.BuildDir(dataDir, LibraryName, SchemaCurrent)
}

// NewIndex builds the library index for the built model keys (weapon families only; the Spartan
// is always present by its fixed key).
func NewIndex(weaponKeys []string, generator string) Index {
	return Index{Schema: SchemaCurrent, Generator: generator, WeapKeys: weaponKeys, SpartanKey: KeySpartan,
		ReticleRanges: map[string]ReticleRange{}, Banners: map[string]Banner{}, Equipment: map[string]string{},
		IdleEffects: map[string][]IdleEffect{}, EquipmentRule: EquipmentRuleCurrent, PadOffsets: map[string]PadOffset{}, HandIK: map[string]HandIK{},
		GroundScales: map[string]float64{}, BodyMarkers: map[string][]BodyMarker{}, HeldEquipment: map[string]HeldEquipment{}, HeldAttach: map[string]PadOffset{},
		GadgetEffects: map[string][]IdleEffect{}, DeployedModels: map[string]string{}}
}

// IndexCurrent says whether a library index.json carries every field the view reads from it: the
// red-reticle table, each entry with its per-level magnifications, the team banners and the
// equipment families by the current rule, at the current schema. A library built before one of
// them existed (an older schema, or no schema at all) is stale (its rebuild adds it); a reticle
// table without entries (no readable weapons) carries nothing more and is current.
func IndexCurrent(raw []byte) bool {
	var idx struct {
		Schema        int `json:"schema"`
		ReticleRanges *map[string]struct {
			Magnifications json.RawMessage `json:"magnifications"`
		} `json:"reticle_ranges"`
		Banners       *map[string]json.RawMessage `json:"banners"`
		IdleEffects   *map[string]json.RawMessage `json:"idle_effects"`
		Equipment     *map[string]string          `json:"equipment"`
		EquipmentRule int                         `json:"equipment_rule"`
	}
	if err := json.Unmarshal(raw, &idx); err != nil || idx.ReticleRanges == nil || idx.Banners == nil || idx.Equipment == nil ||
		idx.IdleEffects == nil {
		return false // a field was never written (a library older than it)
	}
	if idx.Schema != SchemaCurrent {
		return false // built by another version, older or newer (or before schemas existed)
	}
	if idx.EquipmentRule < EquipmentRuleCurrent {
		return false // the equipment table was derived by an older rule
	}
	for _, r := range *idx.ReticleRanges {
		if len(r.Magnifications) == 0 || string(r.Magnifications) == "null" {
			return false
		}
	}
	return true
}
