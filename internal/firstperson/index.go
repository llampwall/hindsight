// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package firstperson builds and lays out the standalone's first-person library: one
// animated rig GLB per weapon the game renders in first person, the shared texture depot,
// and the index.json the 3D view reads.
//
// The set is the game's own roster: every `weap` tag that carries a readable « first person »
// block (himap.Arsenal.ArmesPremierePersonne), so the library covers every weapon a match can
// name without a replay-specific selection. A weapon whose rig cannot be written is recorded
// in the index (failures) and marked on disk with an empty <key>.none file, and the build
// continues. The library lands in <data dir>/first-person; the view derives that folder from
// the weapons folder it is given (dossierPremierePersonne in the web viewer).
package firstperson

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"

	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/llampwall/infinite-theater-3d/internal/librev"
)

// SchemaFirstPerson is the version of the index.json and the GLBs it names, as the view
// reads it. Bumped when the build output changes (today: KTX2 textures and the texture
// read size), so a library built by an older version of the app is outdated and rebuilt
// by the normal build flow; an index without a schema (built before schema versioning)
// is outdated. 3: the energy shader's self-light (the Sentinel Beam's energy parts) is read from
// its declared emissive_intensity and its tint map. 4: each weapon's idle-effect markers on the
// rig (effectMarkers, the Shock Rifle's electricity in first person). 5: their rotation (the
// Heatwave's fin markers turn a quarter about up: its vent points out of the fins). 6: an ammo
// counter's digits carry all their images (himap.ImagesEmissives: the BR75, Bandit and Commando).
// 7: each weapon's magazine size (WeaponEntry.Magazine), for the Shock Rifle's and Commando's gauges.
// 8: the rigs carry the game's vertex normals (himap geometry_normales.go): smooth shading.
// 9: the effect markers include those of the barrel's firing effect (the Shock Rifle's
// primary_trigger), where the shot's game effect plays in first person.
// 10: weapon rigs use the weapon tag's default model variant.
// 11 (onyx): the macro-layered object shaders read their layer-1 color map by texture rank
// (ported from infinite-library 33bd403). 12 (onyx): the shader's detail block
// (extras.couches.detail, infinite-library ef1eda7).
// 13 (onyx): index all rig markers for idle generator locations and attachment fallbacks.
// 14 (onyx): weapon heat rules for the first-person heat gauge.
// 15 (onyx): the rig GLBs drop the relief-only and colorless decals and bake the colored
// sheet decals with their coverage (the weapons library's decal rules, 70e69d2b).
// 16 (onyx): the Energy Sword blade (and any Hologram-shader material) carries extras.hologram,
// as the weapons library does at its schema 50.
// 17 (onyx, 2026-12-02): a weapon whose sight carries an attachment object draws its model's
// `scope` region in its `scope` permutation (weaponicons/sight_regions.go: the Bandit Evo's coated
// Holopoint), in its own rig (the M392 shares the model but not the rig).
// 18 (onyx, 2026-12-03): the rig's arm materials are no longer marked rigWeapon (ClonePourExport
// copied its keep list from the empty new map since the rig memo, 93237555), so the viewer hides
// the built-in arms under the player's arm pieces again.
// 19 (onyx, 2026-12-03): the rig memo keys on the sight's forced regions too (rig_memo.go), so
// the Bandit Evo gets its own rig with the Holopoint; an 18 library may hold the M392's rig for
// the Evo, depending on which the build reached first.
// 20 (fix/fp-arm-coat, 2026-12-08): the arm pieces read their masks and normals at the
// arsenal's 1024 side instead of 256 (himap pieces_armure.go ignored SurfaceCote).
// 21 (feat/fp-flag-pickup, 2026-12-10): rigs bake `relaxed/any/any/any/ready_initial` as action
// `ready_initial` (the CTF flag's draw, jmad 34bf179a, played at its pickup).
// 22 (fix/flag-sprint-fp, 2026-12-24): each clip carries its frame events (Clip.Events: member
// +0x10, himap animation_key_events.go), so the viewer lets a draw give way to a sprint at its
// `allow_sprint_interrupt` and to any action at its `allow_interruption`; and rigs bake
// `any/any/any/any/throw_weapon` (the flag's juggle and throw, jmad 34bf179a [60]); `ready_initial`
// comes from the `any` row (the flag's draw 48), the `relaxed` row (72) only when `any` lacks it.
// 23 (fix/fp-fire-variants, 2026-12-25): each action variant carries its stored weight
// (Action.Weight: clip record +0x14, himap AnimationGraphe.Poids), so the viewer picks among an
// action's variants by the game's rule on every shot instead of always playing variant 0.
const SchemaFirstPerson = 23

// LibraryName is the first-person library's folder in the data folder (internal/librev has the layout).
const LibraryName = "first-person"

// LibraryDir is the folder this build reads the first-person library from.
func LibraryDir(dataDir string) string { return librev.Dir(dataDir, LibraryName, SchemaFirstPerson) }

// LibraryBuildDir is the folder this build writes the first-person library into, and every rig built
// on request (weapon_models.go).
func LibraryBuildDir(dataDir string) string {
	return librev.BuildDir(dataDir, LibraryName, SchemaFirstPerson)
}

// LibraryFile is where the library file `name` is read from: a rig built on request is in this
// revision's folder while the library may still be the old folder's.
func LibraryFile(dataDir, name string) string {
	return librev.File(dataDir, LibraryName, SchemaFirstPerson, name)
}

// EffectMarker is a marker an idle effect emits at, on the rig: its name (StringID, hex), the bone
// that carries it (its glTF node name), and its position and rotation (quaternion x, y, z, w) in the
// bone's frame, GLB axes.
type EffectMarker struct {
	Marker   string     `json:"marker"`
	Bone     string     `json:"bone"`
	Position [3]float32 `json:"position"`
	Rotation [4]float32 `json:"rotation"`
}

// IndexFile is the library's index file; its presence says the build is complete.
const IndexFile = "index.json"

// ArmsFile is the arm pieces catalog the view asks for at the library root.
const ArmsFile = "bras.json"

// prefixeRig prefixes a rig file name with the first 16 hex digits of the sha256 of the rig's
// content: two weapons on the same rig share one file.
const prefixeRig = "rig-"

// LongueurEmpreinteRig is the hex length of the content digest in a rig file name.
const LongueurEmpreinteRig = 16

// RigFile returns the name of a rig's GLB from the digest of its content.
func RigFile(glb []byte) string {
	e := sha256.Sum256(glb)
	return prefixeRig + hex.EncodeToString(e[:])[:LongueurEmpreinteRig] + ".glb"
}

// textureFile returns the depot file name of a shared image: texture-<32 hex>.<ext>, the
// content digest.
func textureFile(data []byte, ext string) string {
	e := sha256.Sum256(data)
	return "texture-" + hex.EncodeToString(e[:]) + "." + ext
}

// libraryFileNamePattern is the only file names the library folder holds: the index, the
// arm catalog, a rig, and a depot texture.
// LOCAL-CHANGE (infinite-theater-3d): depot textures may also be KTX2 (the KTX2 pass output).
var libraryFileNamePattern = regexp.MustCompile(`^(index\.json|bras\.json|rig-[0-9a-f]{16}\.glb|piece-[0-9a-f]{8}-[0-9a-f]{8}\.glb|texture-([0-9a-f]{16}|[0-9a-f]{64})\.(png|jpg|ktx2))$`)

// IsLibraryFileName says whether `name` is a file the rigs route serves.
func IsLibraryFileName(name string) bool { return libraryFileNamePattern.MatchString(name) }

// Index is the first-person/index.json the view reads: the schema marker, the generator tag,
// the per-weapon rig entries, the per-file rig entries, the failures, and the texture depot
// summary. The JSON field names are the view's own (IndexPremierePersonne in
// web/src/features/match-replay/scene3d/premierePersonne3d.ts).
type Index struct {
	Schema    int    `json:"schema"`
	Generator string `json:"generator"`
	// EkurStamp: the digest of the Ekur export this build read (spartanpieces.EkurStamp),
	// "" when the build ran without an export: the server compares it with the current
	// export and rebuilds the library when the two differ.
	EkurStamp string        `json:"ekur_stamp"`
	Weapons   []WeaponEntry `json:"weapons"`
	Rigs      []Rig         `json:"rigs"`
	Failures  []Failure     `json:"failures"`
	Textures  Textures      `json:"textures"`
	// Partial: true when the build wrote rigs for a subset of the game's roster (Options.Only,
	// the ranked-only setup build): the rest of the roster's rigs are still due from the full
	// build (the server's JobFirstPersonFull). A library that predates the flag (no field)
	// is not partial.
	Partial bool `json:"partial,omitempty"`
}

// FirstPersonLibraryPartial reports whether the first-person library's index.json is a
// partial build (the "partial" flag the ranked-only setup build sets): the rest of the
// roster's rigs are still due from the full build (the server's JobFirstPersonFull). A
// library whose index is absent or unreadable, or that predates the flag (no field), is
// not partial.
func FirstPersonLibraryPartial(dataDir string) bool {
	raw, err := os.ReadFile(filepath.Join(LibraryDir(dataDir), IndexFile))
	if err != nil {
		return false
	}
	var idx struct {
		Partial bool `json:"partial"`
	}
	return json.Unmarshal(raw, &idx) == nil && idx.Partial
}

// WeaponEntry is one weapon and the file of its rig.
type WeaponEntry struct {
	Weapon string `json:"weapon"`
	File   string `json:"file"`
	// EffectMarkers: the markers the weapon's idle particle effects emit at (the weapons library's
	// idle_effects), on the rig: the bone that carries each and its position in that bone's frame,
	// GLB axes. Empty for a weapon without an idle effect.
	EffectMarkers []EffectMarker `json:"effectMarkers"`
	// Magazine: the rounds the weapon's first magazine holds loaded (weaponicons.ReadMagazineSize,
	// the engine's primary_ammunition denominator); the viewer reads its ammo gauges (the Shock
	// Rifle's diamonds, the Commando's bar) as the rounds over it. Left out without a magazine.
	Magazine int        `json:"magazine,omitempty"`
	Heat     *HeatRules `json:"heat,omitempty"`
}

// Rig is one rig file.
type Rig struct {
	File        string   `json:"file"`
	Bones       int      `json:"bones"`
	Triangles   int      `json:"triangles"`
	Bytes       int64    `json:"bytes"`
	IdleWeapon  *Pose    `json:"idleWeapon,omitempty"`
	Clips       []Clip   `json:"clips"`
	Actions     []Action `json:"actions"`
	MissingActs []string `json:"missingActions"`
}

// Pose is the weapon's at-rest position and forward (barrel) axis, glTF axes, game units.
type Pose struct {
	Position [3]float32 `json:"position"`
	Forward  [3]float32 `json:"forward"`
}

// Clip is one baked animation of the rig.
type Clip struct {
	Name            string  `json:"name"`
	Action          string  `json:"action"`
	Variant         int     `json:"variant"`
	Type            string  `json:"type"`
	Overlay         bool    `json:"overlay"`
	FrameCount      int     `json:"frameCount"`
	FrameRate       int     `json:"frameRate"`
	DurationSeconds float64 `json:"durationSeconds"`
	// Events: the clip's frame (key) events in the clip's own order (schema 22), each named as the
	// game's frame event enum names it (`allow_interruption`, `allow_sprint_interrupt`,
	// `primary_keyframe`...). Left out for a clip without any.
	Events []ClipEvent `json:"events,omitempty"`
}

// ClipEvent is one frame event of a clip: its type's name and the clip frame it lies on.
type ClipEvent struct {
	Name  string `json:"name"`
	Frame int    `json:"frame"`
}

// clipEvents converts a clip's frame events for the index; nil without any.
func clipEvents(keys []himap.ClipKeyEvent) []ClipEvent {
	if len(keys) == 0 {
		return nil
	}
	out := make([]ClipEvent, 0, len(keys))
	for _, k := range keys {
		out = append(out, ClipEvent{Name: k.Name(), Frame: k.Frame})
	}
	return out
}

// Action is one game action, one variant, and the clip that plays it.
type Action struct {
	Action  string `json:"action"`
	Variant int    `json:"variant"`
	Clip    string `json:"clip"`
	// Weight: the variant's stored weight (schema 23: animation graph clip record +0x14, a running
	// total over the action's variant chain), which the viewer's variant pick reads
	// (web clipVariant3d.ts, the game's rule at exe 0x140639c38).
	Weight float32 `json:"weight"`
}

// Failure is one weapon whose rig could not be written.
type Failure struct {
	Weapon string `json:"weapon"`
	Reason string `json:"reason"`
}

// Textures summarizes the shared texture depot.
type Textures struct {
	Files      int   `json:"files"`
	Bytes      int64 `json:"bytes"`
	References int   `json:"references"`
}
