// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_mapmesh.go — which world mesh a stored match draws, and the build of a mesh key.
//
// A native map's mesh is keyed by its installed module (maps\<module>.glb), shared by every match
// on it. A map built in Forge records its canvas as its module (the key of the module-keyed
// builds), but its world mesh is the canvas framed around that map, built from the match's own
// map variant (meshbuild.BuildForgeMap): it is keyed by the map's asset id and version.

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"strings"

	"github.com/llampwall/infinite-theater-3d/internal/mapmesh"
	"github.com/llampwall/infinite-theater-3d/internal/meshbuild"
	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/internal/texcompress"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

// meshKeyOf keys a Forge world by asset and version, or by match when the version is unknown.
func meshKeyOf(meta store.Match) string { return meshKeyAt(meta, forgeMeshRevision) }

// meshKeyAt is meshKeyOf under Forge mesh revision `rev`.
func meshKeyAt(meta store.Match, rev string) string {
	if meshbuild.IsForgeCanvas(meta.MapModule) {
		if store.ModuleKeyValid(meta.MapAssetID) && meta.MapAssetVersion != "" && meta.MapAssetVersion != "latest" {
			return forgeMeshKeyAt(rev, meta.MapAssetID, meta.MapAssetVersion)
		}
		if store.MatchIDValid(meta.MatchID) {
			return "forge_" + rev + "_match_" + meta.MatchID
		}
		if store.ModuleKeyValid(meta.MapAssetID) {
			return forgeMeshKeyAt(rev, meta.MapAssetID, "")
		}
	}
	return meta.MapModule
}

// forgeVersionKey names a Forge map version's shared inputs (variant-cache\shared\<key>: the
// mvar, the light probes). It must not change when only the world mesh's build changes, or every
// cached variant layer would rebuild with it.
func forgeVersionKey(asset, version string) string {
	h := sha256.Sum256([]byte(fmt.Sprintf("%q:%q", asset, version)))
	return fmt.Sprintf("forge_%x", h)
}

// forgeMeshRevision changes when a Forge world mesh bakes something new, so stored Forge meshes
// rebuild once and native maps do not. "sky1" publishes the variant's sky fields; "sun3" writes
// the Sunlight color as its palette stores it, no longer rescaled to a peak of 1 (meshbuild
// forgeSun; Origin and Fortress, object color 104, change). "tint1" resolves the Light &
// Atmosphere tint picks in the object palette (type 1) too and leaves a 0xfe pick unresolved
// (meshbuild forgeAtmosphere, in the world mesh's levelupForgeLighting extras; Origin's Sun Tint,
// object palette 95, changes). "skyvis1" publishes each lightprobes.blob region's sky visibility
// tile (himap sondes_forge.go), so the game's sky ambient term draws on Forge maps (it was zero).
// "btint1" publishes the Light Bounce section's Bounce Tint (fields 4/19) resolved to RGB
// (levelupForgeLighting.lightBounce.tintRgb), which replaces the canvas Static Tint in the view.
// "flight1" reads the Forge light bag by the game's own properties (himap forge_lumieres.go: range
// and ray-cone sizes raw, not x10; the near window, far start, inner cone, fog .41 and the cone
// fades from the bag with their registered defaults; `forge.active` and the shadow flags), in the
// world mesh's levelupLights and light cones. "fbox1" publishes each Forge light's OBB
// (`forge.box`, the object's box shape around position + .30) and its gobo choice (`forge.gobo`),
// and gives a switched-on Forge spot its gobo as the native `texture` (himap.GobosForge).
// "fdir1" points each Forge light (and its ray cone) along its object's -Up, with its Forward as
// its own up axis (`up`, the gobo's roll); the Forward vector had been read as yaw/pitch radians.
// "fbits1" publishes a Light & Atmosphere field only when its override bit is set
// (mapvar.OverrideBits, fields 11/12): a clear bit leaves the field out of levelupForgeLighting and
// the sun, so the canvas value stays (Fortress keeps its canvas fog except the offset, and its canvas
// sky strengths). "fbatchA1" carries both (Batch A, 2026-12-04): Forge maps rebuild once.
// "fsky1" publishes the Sky Light tint and the five directional sky tints (levelupForgeLighting
// skyLight.tintRgb, .directionalRgb) and sets the volumetric fog colors from the Forge pick
// (mapvar fields 6/20, 7/21, 15/22 under bits 6, 7, 22).
// "fshs1" publishes each Forge light's Shadow Start Distance (`forge.shadowStart`, .23, when above
// 0): its spot shadow camera's near plane (Solitude object 529 stores 1). "fcone1" adds the ray
// cone's registered intensity 10 when a bag leaves .29 out, and draws no cone for a light whose
// palette color is black (Library forge-light-bag.md aaf54e36). "fbatchB1" carries "fsky1" and
// "fcone1" (Batch B, 2026-12-04): Forge maps rebuild once. "fgrade1" carries the canvas dwsg's
// Color Grading fields (levelupSky.cameraFx.grade, feat/color-grade) on top of "fbatchB1".
// "fobjfx1" writes forge_object_effects.json: the effects each placed Forge object carries as its
// own attachments (gated by the object's model variant), meshbuild writeForgeObjectEffects. "frep1"
// places an object whose RepresentationID names no record of its food by the record the game takes
// (the Default Representation, then record 0; himap RepresentationRetenue) instead of the food's
// first reference, and gives a representation with no Crate Variant its object's default model
// variant. "fbatchC1" carries "fgrade1", "fobjfx1" and "frep1" (Batch C). "ftint1" reads the
// foliage-atlas shaders' surface_color_tint (himap couches_noms.go; Solitude's hanging roots).
// "ffxcolor1" adds each Forge object effect placement's FXProperties (bag 25, `fx`) and its two
// color overrides resolved to RGB (`colorOverrides`, meshbuild forgeFXColors), which recolor the
// systems whose tint override mode is 1 or 2 (Solitude's lift column, be3a4833 on object 2255);
// each effect's looping rule (`loops`: the effe force-looping flag and loop start event) and each
// placement's multiplayer object type (`mpType`, 32 = fx). "ffxmode1" carries "ffxcolor1" and each
// placement's `absentIn` (the declared modes that do not create its object; the server drops those
// placements per match) and the placed objects' light volumes (kind `volume`).
// "ffxsched1" carries "ffxmode1" and each looping rule's `parallel` flag and event delays and durations.
// "ffxscript1" carries "ffxsched1" and leaves out attachments scaled by a script-set function (scriptScaled).
// "ffxloop1" carries "ffxscript1" with the game's attachment gate instead (weapons attachmentAlwaysOn:
// only attachments with primary scale 0 or flags +0xc5 bit 0 are exported) and sizes an effect by
// its object's scale only when flags bit 1 is set (frameOf); infinite-library 64413a9b.
// "fbatchD1" carries "fbatchC1", "ffxloop1" and "ftint1" (Batch D): Forge maps rebuild once.
// "ffoliw1" writes the Forge foliage per-vertex weight (_POIDS, himap poids_feuillage.go) on the
// geometries a transmitting Forge foliage material draws (Solitude's Leafy Bush). "fbatchE1"
// carries "fbatchD1" and "ffoliw1" (Batch E). "fpmov1" carries "fbatchE1" and each object effect
// emitter's movement template gravity and drag (weapons emitterMovement; Solitude's sparks 0eda6192).
// "fpadfx1" carries "fbatchE1" and adds the weapon pad's incoming effects (forge_object_effects.json
// padIncoming: a20750b2 / c22ccf69 at fx_root). "fbatchF1" carries "fpmov1" and "fpadfx1" (Batch F).
// "flamp1" carries "fbatchF1" and the game's Forge light record (fix/placed-lights): the far window
// from .19 to .20 and the begin window .39 to .40 (swapped before), Points as omnis, and each
// light's minRoughness, diffuse/specular scalars and camera fade (himap forge_lumieres.go).
// "fbloom1" carries "flamp1" and the canvas dwsg's Camera FX Bloom fields (levelupSky.cameraFx.bloom,
// fix/dwsg-bloom), the bloom every map draws (Library livefire-look-audit.md "Sun glare and bloom").
// "fcrep1" carries "fbloom1" and the canvas fogg's crepuscular block (levelupLightShafts, feat/god-rays),
// the god-ray pass's settings (Library livefire-look-audit.md "God-ray pass").
// "fgate1" carries "fcrep1" and exports the function-gated object attachments with their `gate`
// and their object's `labels` (weapons ForgeObjectEffect), so the view plays the CTF flag spawn's
// home effect (8e0fadad) while that flag is home.
// "fgate2" carries "fgate1" and each placement's markerFrames (weapons ForgeObjectEffect): the
// frames of every instance of a marker a system names as its own location (the Flag Spawn's
// 8e0fadad system 1 at e5627476), drawn there instead of at the attachment marker.
// "fgrav1" carries "fgate2" with each object effect emitter's gravity, drag and rotational drag
// from its own inline movement block only (weapons emitterMovement), never its pmov template's.
//
// The revision a new one replaces goes first in forgeRevisionsBefore.
const forgeMeshRevision = "fgrav1"

// forgeRevisionsBefore are the revisions older builds named a Forge world mesh by, newest first ("fgate2" is
// release 0.2.11's).
var forgeRevisionsBefore = []string{"fgate2", "fgate1", "fcrep1"}

// servedMeshKey is the key a match's world mesh is served under: meshKeyOf's, or for a Forge map with no file
// there the newest older revision's that has one, so its last build opens when this one cannot make its own.
func servedMeshKey(root *store.Root, meta store.Match, q meshjobs.Quality) string {
	key := meshKeyOf(meta)
	there := func(k string) bool {
		p, err := root.MeshPath(k, q)
		if err == nil {
			_, err = os.Stat(p)
		}
		return err == nil
	}
	if !meshbuild.IsForgeCanvas(meta.MapModule) || there(key) {
		return key
	}
	for _, rev := range forgeRevisionsBefore {
		if k := meshKeyAt(meta, rev); there(k) {
			return k
		}
	}
	return key
}

// forgeMeshKey keys a Forge map version's world mesh.
func forgeMeshKey(asset, version string) string {
	return forgeMeshKeyAt(forgeMeshRevision, asset, version)
}

// forgeMeshKeyAt is forgeMeshKey under revision `rev`.
func forgeMeshKeyAt(rev, asset, version string) string {
	h := sha256.Sum256([]byte(fmt.Sprintf("%s:%q:%q", rev, asset, version)))
	return fmt.Sprintf("forge_%x", h)
}

// forgeMeshMatch returns a stored match whose world mesh is the Forge map `key` and whose map
// variant is in the store, preferring one that also holds the map's light probes
// (hasMatchForgeProbes); false when no stored match is one.
func forgeMeshMatch(root *store.Root, key string) (store.Match, bool) {
	ms, err := root.ListMatches()
	if err != nil {
		return store.Match{}, false
	}
	var found store.Match
	ok := false
	for _, m := range ms {
		if meshKeyOf(m) == key && meshbuild.IsForgeCanvas(m.MapModule) && hasMatchMvar(root, m.MatchID) {
			if hasMatchForgeProbes(root, m.MatchID) {
				return m, true
			}
			if !ok {
				found, ok = m, true
			}
		}
	}
	return found, ok
}

// hasMatchForgeProbes reports whether a stored match holds its Forge map's lightprobes.blob,
// fetched beside its map.mvar (meshbuild.forgeProbes reads it there).
func hasMatchForgeProbes(root *store.Root, id string) bool {
	_, err := os.Stat(variantPath(root, id, himap.FichierSondesForge))
	return err == nil
}

// forgeProbesPending reports whether the stored world mesh at `path` of key `key` was built with
// its canvas's light probes while a stored match now holds the Forge map's own: the mesh is then
// outdated and rebuilt in place. The key and the mesh are asked first: finding the match lists the
// whole match store, and the match list asks this twice for every built map.
func forgeProbesPending(root *store.Root, key, path string) bool {
	if !strings.HasPrefix(key, "forge_") {
		return false // a native map (meshKeyAt)
	}
	extras, err := texcompress.AssetExtras(path)
	if err != nil || extras[mapmesh.ForgeProbesKey] == true {
		return false
	}
	m, ok := forgeMeshMatch(root, key)
	return ok && hasMatchForgeProbes(root, m.MatchID)
}

// buildMapMesh builds the world mesh of `key` of texture quality `quality` into `out`: a Forge
// map from a stored match's map variant, a native map from its installed module.
func buildMapMesh(ctx context.Context, root *store.Root, key, game, out string, quality meshjobs.Quality) (meshjobs.BuildResult, error) {
	var summary mapmesh.Summary
	var err error
	// A match stored before its map's probes were fetched gets them first (backfillForgeProbes).
	backfillForgeProbesFor(ctx, root, key)
	if m, ok := forgeMeshMatch(root, key); ok {
		opts := meshbuild.ForgeMapOptions{Key: key, Names: []string{m.MapName}, Mvar: variantPath(root, m.MatchID, "map.mvar"), GameRoot: game, Quality: quality}
		summary, err = meshbuild.BuildForgeMap(ctx, opts, out, nil)
	} else {
		summary, err = meshbuild.BuildMap(ctx, key, quality, "", game, out, nil)
	}
	if err != nil {
		return meshjobs.BuildResult{}, err
	}
	return meshjobs.BuildResult{Bytes: summary.Bytes, Triangles: summary.Triangles}, nil
}
