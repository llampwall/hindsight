// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package mapmesh builds a native map's 3D world mesh (the glTF binary the viewer loads):
// geometry in world space, sun, baked light probes and placed lights, written under a
// temporary name then renamed (a reader never sees a half-written GLB).
//
// Ported from LevelUp's internal/mapmesh (AGPL-3.0, JGtm): LevelUp built this mesh both for
// offline tooling and for the delivered tool its desktop app launches on demand; this project
// only needs the second use, in-process, from this repo's own CLI.
//
// This package reads the game's installed files (github.com/JGtm/halo-infinite-map-images,
// AGPL-3.0 chain): it is meant to be used from a standalone CLI, never linked into a server
// that must stay free of that chain.
package mapmesh

import (
	"context"
	"errors"
	"fmt"
	"image"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/geocompress"
	"github.com/llampwall/infinite-theater-3d/internal/texcompress"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/JGtm/halo-infinite-map-images/himap"
)

// Target is a native map to build.
type Target struct {
	// Key is the map's installed folder name, the key of its background and its mesh.
	Key string
	// Module is the `.module` that carries the rendered geometry (the map's own, or the one
	// its settings designate when it keeps its geometry elsewhere).
	Module string
	// MapModule is the map's own `.module`, whose scenario names the lighting of the played
	// structure (same as Module, except for deported geometry).
	MapModule string
	// Names are the map's displayed names, published in the GLB.
	Names []string
	// Anchors are the objectives' world positions; they designate the played bsp.
	Anchors [][3]float64
	// Frame is the world-space rectangle (minX, minY, maxX, maxY) outside which instances are
	// dropped (see FrameOf). Zero means the whole bsp's geometry.
	Frame [4]float64
	// MayBeEmpty accepts a canvas with no structure or terrain inside Frame: a Forge map's world
	// is its variant layer, and on the blank canvas (fo11_blank) the canvas mesh is only its sky
	// and light. A native map with no geometry stays a build error.
	MayBeEmpty bool
	// SunIntensity and SunColor, when set, replace the scenario sun's intensity and color: a Forge
	// map's own lighting options (mapvar.Lighting) override its canvas's sun.
	SunIntensity *float64
	SunColor     *[3]float64
	// AtmosphereForge carries the variant's lighting (tint picks with their lighting-palette
	// colors resolved) and volumetric overrides.
	AtmosphereForge *himap.AtmosphereForge
	// SunAzimuth and SunLatitude, when set, replace the scenario sun's azimuth and latitude
	// (degrees, himap.DirectionSoleil): a Forge map's Sun Direction (mapvar.SunDirection). The
	// direction is recomputed with the scenario's own hour angle and season.
	SunAzimuth  *float64
	SunLatitude *float64
	// Probes, when set, are the map's own baked probes, published instead of the scenario's: a
	// Forge map's lightprobes.blob (himap.LitSondesForge), baked for its placed objects.
	Probes *himap.SondesLumiere
	// ForgeLights, when set, are the lights the map's own variant places (himap.LumieresForge),
	// published in the mesh's `levelupLights` beside the scenario's: a Forge map's placed lights,
	// each carrying its god-ray cone (Lumiere.Rays, mapvar.LightRays) when its bag declares one.
	ForgeLights []himap.Lumiere
	// ForgeReflections are the variant's Reflection Volumes (himap.VolumesReflexionForge),
	// published as `levelupForgeReflections`: where the viewer captures a Forge map's cubes.
	ForgeReflections []himap.ReflectionVolume
	// TextureCaps is the build's texture read sizes (himap.TextureCaps); zero is the standard
	// caps (himap.CapsStandard), today's output.
	TextureCaps himap.TextureCaps
	// Textures is the image format of the written GLB (texcompress.Format); empty keeps the
	// writer's PNG and JPEG images.
	Textures texcompress.Format
}

// Frame margins, in world units. The 3D view exists to follow the game, not to admire the
// scenery: a few units around the playable frame are enough, and a map's distant scenery would
// cost both the build machine's memory and the GLB's weight.
const (
	frameMargin      = 10
	frameMarginLarge = 20
	// largeFrameSide: from this longest side on, the map counts as a large map (BTB maps are
	// above it, native arenas below).
	largeFrameSide = 128
)

// FrameOf returns the map's published background's playable frame, widened by its margin.
func FrameOf(cal replay.MapBackgroundCalibration) [4]float64 {
	minX, maxY := cal.OriginX, cal.OriginY
	maxX := minX + float64(cal.WidthPx)*cal.MetersPerPixel
	minY := maxY - float64(cal.HeightPx)*cal.MetersPerPixel
	m := float64(frameMargin)
	if max(maxX-minX, maxY-minY) >= largeFrameSide {
		m = frameMarginLarge
	}
	return [4]float64{minX - m, minY - m, maxX + m, maxY + m}
}

// axesGLB: the axis mapping published in every GLB's extras, under axesGLBKey.
const (
	axesGLB    = "gltf(x, y, z) = halo(x, z, -y)"
	axesGLBKey = "axes"
)

// BuildFormat is the build-format number published in every map and variant GLB's
// asset.extras (under BuildFormatKey). It is bumped when the build output changes
// (2: KTX2 textures, the texture read sizes, the materials; 3: geometry compressed with
// EXT_meshopt_compression; 4: every KTX2 image block-aligned, see texcompress.blockAligned; 5:
// alpha-blended materials that carry layers are written see-through again; 6: only those that are
// glass stay see-through, the others (wet asphalt, grime) draw with their layers again; 7: textures
// read through the shared bitmap decoder, _hd1 mips, BC6H and the row pitch fix), so a
// GLB written by an older version of the app is detected as outdated and rebuilt by the normal
// build flow. A GLB without the field (built before versioning) is outdated. Formats 2 and 3
// differ from 4 by encodings only: UpgradeFile brings them to 4 in place, without reading the
// game.
const (
	// 8 (onyx): Deadlock's surface family 20277774, the colored sheet decals' prints, the relief-only
	// decals left out, and the level's camera exposure (levelupExposure), ported from the Library.
	// 9 (onyx): the level's reflection cube maps (levelupReflections), one per material group,
	// ported from the Library.
	// 10 (onyx): Forge structure shaders read their real base color (infinite-library 23488a2).
	// 11 (onyx): Deadlock's Forge shader families read their color maps (infinite-library 7129581).
	// 12 (onyx): the shader's detail block (extras.couches.detail), its map from the shader's own
	// default when the material binds none (infinite-library ef1eda7, 2070804).
	// 14 (onyx): the level's camera settings (levelupCameraFX, infinite-library 0ba73ed).
	// 13 (onyx): the level's color-grade LUT (scenes[0].extras.levelupGrade, infinite-library 25e63ba).
	// 15 (onyx): non-vegetation ground keeps its wet/puddle gloss (infinite-library 5f33b05).
	// 16 (onyx): a Forge layered material draws the style its `rtmp` palette names before its
	// stylelist's "default" (infinite-library 21ec774: Solitude's orange walls go grey and white).
	// (A Forge map's own lightprobes.blob needs no bump: ForgeProbesKey marks the meshes built
	// with it, and the server rebuilds a Forge mesh without it once the store holds its blob.)
	// 17 (onyx): a variant layer's weapon racks and power weapon pads are skinned props with their
	// clips (himap glb_props_animes.go, infinite-library 069e0ad).
	// 18 (onyx): the power-up, equipment, grenade and vehicle pads animated too (infinite-library 64d247e).
	// 19 (onyx): the level's bloom read at its real cfxs offsets and resolved against the globals'
	// default cfxs (levelupCameraFX.bloom, infinite-library 250aee0).
	// 20 (onyx): the template diffuse shaders' layer 1 and the foliage normal fallback (infinite-library
	// e85d30f), and the placed lights gated by the scenario with their near window (d992cb0).
	// 21 (onyx): carry the game's layer reflectance in material extras.
	// 22 (onyx): the level's volumetric fog read from its fogg and dwsg (levelupFog,
	// third_party/map-images/himap/brouillard.go).
	// 23 (qwen/ceiling): the layers' roughness / metal switches (sansRugosite / sansMetal), the
	// base layer's constant roughness and the degrade roughness slope in material extras.
	// 24 (onyx): export volumetric fog colors, remap, scattering scale and ramps.
	// 25 (onyx): Forge lighting metadata and field-by-field volumetric fog overrides.
	// 26 (onyx): Forge atmospheric floats default to zero and wind is exported (infinite-library 4a54423).
	// 27: Recharge's moving pillars export as their own nodes with their footage-measured
	// levelupMotion loop (infinite-library 48a4c9b).
	// 28 (onyx): the pillar loop carries its phase against the match start (infinite-library 4bbe8f2).
	// 29: the hard-surface textures follow the quality caps (himap.TextureCaps.Surface, high 512
	// instead of 256), so a high map's hard-surface textures re-encode.
	// 30 (onyx): the Forge tint picks (sky, sun, inscatter) export their colors resolved in the
	// lighting palette (skyTintRgb, sunTintRgb, inscatterTintRgb) alongside their index.
	// 30: Forge lights reach the world mesh's `levelupLights` (Target.ForgeLights, mapvar.LightRays),
	// each with its god-ray cone under `rays`; a Forge mesh built before carries none of them.
	// 31 (onyx): placed light cones (`levelupLightCones`, himap cones.go), merged together with:
	// 31 (qwen/grime): the exported control maps carry the game's channels (roughness in blue,
	// height in alpha, metal in red), so built maps rebuild (infinite-library docs/SOLVED.md
	// 3485/3498).
	// 32 (onyx): a Forge light's god-ray cone (`rays`) resolved to its `licn` and drawn by the
	// same renderer as the level's own placed cones (forge_light_rays.go).
	// 33 (onyx): the qwen/grime control-map channel change (31) is reverted, since it made the
	// layered walls' white grime worse (Jordan, on screen). Built maps rebuild with the old channels.
	// 38 (onyx/glass): see-through from the material data. An alpha-blended layered film whose
	// shader declares `transparency` carries its coverage (`extras.couverture`, Recharge's long
	// hall pane films 0.01), and a shader's glass block makes glass only with a see-through blend
	// mode or the transparent pass (Recharge's Whirlpool slats are solid). 34-37 are reserved by
	// other branches.
	// 39 (qwen/roughness): the base layer's roughness pair (layer1_roughness_white/black,
	// himap couches_hauteur.go) was never read, so every degrade base fell back to its constant
	// layer1_base_roughness or to a flat default and surfaces read matte against the game.
	// 40 (qwen/grenades-2): the grenade dispenser's sockets export their markers as a prop
	// `grenadeSockets` list (himap props_animes.go, glb_props_animes.go), so the view places a
	// grenade on each pad; a prop built before carries none.
	// 41 (onyx/baked-sun): export the camera exposure adaptation fields and the baked type-4 sun.
	// 42 is reserved by another branch.
	// 43 (qwen/whirlpool-floor): an alpha-blended film whose layers carry no color layer is
	// see-through again (himap Opaque: Recharge's Whirlpool water films c780a68e, 1c0890f9 draw
	// their water from undecoded gradient constants), so built maps rebuild.
	// 45 (onyx/coat-port): a coated hard surface bakes its style_info swatch colors, roughness and
	// metal (infinite-library 58aeddc), and its palette emissive is read only where the shader
	// declares slot_k_emissive_intensity; Recharge resolves a style on 1,118 of its search path's
	// material tags, so built maps rebuild. 44 is left unused.
	// 46 (onyx): level shaders that blend their layers on a coh or macro height (programs
	// 7ac74a0a, f0399499, 72991dc4; 167 materials on Recharge) export the coh source and the
	// layers' height offset, curvature, occlusion and invert settings, so built maps rebuild.
	// 47 (onyx): the dwsg sun is read directly, as the Forge panel shows it (yaw = azimut + 90,
	// elevation = 90 - pitch; himap soleil.go), not through solar geometry: Recharge's sun moves
	// from near the zenith (160, 85.44) to (340, 62), matched against the game, so built maps rebuild.
	// 48 (onyx): a Forge map's placed lights take their color from Forge's lighting palette (forg
	// 00000051), not the object palette, which drew Solitude's blue lights green and red, so
	// built maps rebuild.
	// 49 (onyx): a level material's own coh texture is read (its bitmap parameter's register is an
	// ordinal into the texture records, infinite-library coh-binding.md) and exported as an image the
	// viewer samples per pixel, so built maps rebuild.
	// 50 (onyx): the shader's 1x1 coh default no longer shadows a coh texture bound by ordinal
	// (couches_noms.go appliqueDefautsShader), so built maps rebuild.
	// 51 (onyx): a Forge light's color index resolves in the palette its bag field 28 names (1 the
	// object palette, 2 the lighting one; infinite-library vacancy-light-flags.md), so Vacancy's
	// lights drawn magenta come out warm, and one without a color index is white (INFERRED,
	// vacancy-light-default-palette.md); Forge maps rebuild.
	// 52 (onyx): Breaker's frigate hull (d2905ea3) and Deadlock's family 20277774 read their base
	// gradient by the control map's green; 20277774 no longer takes its macro mask as albedo
	// (infinite-library breaker-frigate-shader.md), so built maps rebuild.
	// 53 (onyx): native maps build scenario effect sidecars.
	// 54 (onyx): the scenario's placed lens flares and light cones' sibling flocks
	// (levelupLensFlares, levelupFlocks) are decoded and published in scene extras, ported from
	// infinite-library (lens_scenario.go, flocks_scenario.go, glb_placements.go); light cones were
	// already decoded from the same levl block (commit 6a8bc579) and are unchanged. The map's
	// scenario effect sidecars (internal/meshbuild/build.go writeLevelEffects) now write every
	// emitter of a system, not one (internal/weapons/lib_effects.go).
	// 55 (onyx): the sun direction now applies the dwsg sun's hour angle and season, as the game
	// does (himap soleil.go DirectionSoleilJeu, infinite-library c7c009d), so built maps rebuild.
	// 56 (onyx): maps publish the dwsg Dynamic Sky light (`levelupSky`) and each probe region's
	// sky visibility (`levelupProbes.regions[].skyVis`), the inputs of the game's sky term.
	// 57 (onyx): layered decals of the alpha-blended decal rank (graffiti, posters) go out blended,
	// their color map as PNG with its alpha (himap decal.go decalCouches); they drew as black sheets.
	// 58 (onyx): each reflection probe also goes out in linear light (`levelupReflections[].hdr`,
	// himap glb_reflection_hdr.go); the tone-mapped strip alone left the reflections near black.
	// 59 (onyx): the level shaders' wetness layer goes out with its mask and puddle normal
	// (`couches.mouille`, himap couches_mouillure.go); Streets' wet pavement drew dry.
	// 60 (onyx): the level's sky cubemap goes out in the scene extras (`ciel.cubemap`,
	// himap ciel.go) when the dwsg reference resolves; bitmaps in a module's `ds` sibling now
	// resolve too, so the sky cubemap and poster bitmaps that live only there are found.
	// 61 (onyx): water materials (shader 0278b76b, Live Fire's canal) are no longer glass; they go
	// out opaque with their own fields and textures in `extras.eau` (himap eau.go); alpha-blended
	// materials whose only layer is a gradient (Recharge's pool films) go out with their layers
	// (himap materiaux.go coucheReelle).
	// 62 (onyx): the base layer's second control map goes out on the mask's coordinates
	// (`couches[0].controleUV2`, himap couches_hauteur.go); Live Fire's rock drew one tiling control.
	// 63 (onyx): layered materials carry their shader's material processing kind
	// (`couches.traitement`, himap couches_traitement.go), which picks the template layers' height
	// blend (CompositeDefault's threshold form).
	// 64 (onyx): alpha-blended films whose only layer is a gradient and whose decoded alpha covers
	// less than all (Recharge's Whirlpool films, himap film_alpha.go) go out see-through (BLEND, their
	// blend mode) with their layers and coverage; other see-through layered materials carry their
	// layers, and alpha-blended emitters their picture's alpha (infinite-library sweep-blend.md A-C).
	// 65 (onyx): an opaque layered material whose shader declares alpha_power / alpha_add /
	// ac_threshold (Streets' torn posters, shader 4c8f46d6) goes out cut (MASK, its color map's
	// alpha kept in a PNG, `extras.decoupe` with puissance / ajout; himap decoupe.go decoupeParNoms).
	// 66 (onyx): 64 and 65 together (see-through films with their layers, and cut posters), merged
	// on separate branches; a map built under either one alone rebuilds.
	// 67 (onyx): the holographic sign shader 6eb5a1b6 clamps its opacity (min(1, opacity)) and
	// publishes its border_edge_map (`extras.emissionBordure`, himap emissif.go bordureEnseigne), so
	// the view draws Streets' BUENA wall at the game's level; built maps rebuild.
	// 68 (onyx): the generic alpha-cutout rule (decoupe.go decoupeGenerique), the diffuse_emissive
	// amount clamped to [0, 1], and the color + self-illumination family (0x3942d91f, 0x6e92ea13)
	// decoded (himap emissif.go); built maps rebuild.
	// 69 (onyx): stencil decals (c0b84a6a, the AXYS logos) leave the layered-decal print path
	// (himap decal.go decalCouches) and keep their stencil tint; built maps rebuild.
	// 70 (onyx/depth-fog): the level's depth fog (fogg sky/ground/ceiling layers, replaced field
	// by field by the dwsg Dynamic Fog) goes out as `levelupDepthFog` (himap
	// brouillard_profondeur.go), so built maps rebuild.
	// 71 (onyx/screen-uv2): the screens family (shader 170fd0e8) carries its blend weight
	// (`extras.screenFamily.montant`) and scanline terms, and its picture on UV2 (himap emissif.go
	// scanlineEcran; 01f8ba5a:721-738, 2140-2162); built maps rebuild.
	// 72 (onyx/pool-turbine): Recharge's Whirlpool films read their alpha map by ordinal
	// (film_alpha.go), so they go out see-through instead of opaque; the Whirlpool Dam turbine's two
	// fans go out as rotating mobiles (himap tournants.go, `levelupMotion` path "rotation").
	// 73 (onyx/screen-uv2): the screens family's scanline texture is read and exported (71 named
	// it but never read its bitmap, so every screen went out without one), and its control map
	// goes out as `extras.screenFamily.control` (himap emissif.go controleEcran); built maps rebuild.
	// 74 (onyx/camera-curve): level effects carry their camera distance curve (`cameraCurve`) and a
	// system's own camera range, so the systems that emit at rate x camera distance over an unset
	// range draw (infinite-library camera-distance-curve.md); built maps rebuild.
	// 75: a layered decal takes its shader's decal_tint_color (Recharge's blue wall stripe), and a
	// material group's reflection probe is the nearest in front of it (Recharge's blue floor).
	// 76 (onyx/atmosphere): `levelupSky` carries the dwsg Dynamic Atmosphere and Atmospheric
	// Scattering Fog blocks (`atmosphere`, `scatteringFog`; himap atmosphere_dwsg.go), the game's
	// Bruneton sky and haze inputs (docs/research/bruneton-atmosphere.md); built maps rebuild.
	// 77: `levelupFog` carries the volumetric fog's terrain density factor (`terrainFog`: flags bit
	// 1, +0x44..+0x50; himap brouillard.go), which thins Breaker's fog 45x; built maps rebuild.
	// 78: `levelupFog.terrainFog.heights` carries the first terrain's height grid the fog measures
	// height from (himap terrain_hauteurs.go); built maps rebuild.
	// 79: a Forge light's `rays` carries its own camera fades (`fadeStart` / `fadeEnd`, bag .25 /
	// .26, mapvar.LightRays) when the bag stores them; built variants rebuild.
	// 80: spot lights carry their gobo (levelupLights[].texture, himap gobo.go); built maps rebuild.
	// 81: see-through self-illuminated overlays carry opacity, unlit/additive extras and their
	// coverage alpha (himap emissif.go, glb.go); built maps rebuild.
	// 82: map geometry carries the game's vertex normals (geometry_normales.go)
	// 83: a variant's placed objects carry them too (himap maillage_variante_poses.go).
	// 84: animated props carry normals; geocompress stores NORMAL with 12-bit mantissas.
	// 85: `levelupExposure.compensation` carries the level's exposure compensation curve
	// (third_party/map-images himap exposition_compensation.go; infinite-library
	// docs/research/exposure-compensation.md); built maps rebuild.
	// 86: `levelupReflections[i].volume` carries each probe's game volume — shape, center, extents,
	// blend distance, orientation, capture offset, parallax, priority, active, intensity scale,
	// tintable (third_party/map-images himap reflection_volumes.go; infinite-library
	// docs/research/reflection-probe-volumes.md); built maps rebuild.
	// 87: a High build reads at native size the layer textures stretched thin over large surfaces
	// (lowest density at the cap in [8, 64) texels per meter, Jordan's pick 2026-11-30; third_party
	// himap textures_natives.go), and logs its texture read time; built maps rebuild.
	// 88: a KTX2 map build writes its BC7 layer color maps and signed BC5 layer normal maps as the
	// game's own blocks (KTX2 of that format, himap blocs_bc.go; the viewer's bcTexture); built
	// maps rebuild.
	// 89 (onyx/sky-dome, merged over 88): both 88's BC passthrough and `levelupSkyDome`, the
	// scenario's sky object (the levl skies block, root +0x7F0): its mesh, per-part shader constants
	// and textures, the BC6H panorama as RGB9E5 levels (third_party himap ciel_objet.go,
	// glb_ciel_objet.go; infinite-library docs/research/sky-radiance.md). A map built at 88 on either
	// branch lacks the other's output, so built maps rebuild and Live Fire's GLB carries its dome.
	// 90: control-family maps (BC7, and BC1 converted block for block to BC7) and BC1 layer color
	// maps pass through too: a raw control image per bitmap, its channel order per use in the
	// layer's extras (canauxTexture, canauxControle, controleUV2.canaux; himap glb_couches.go
	// imageBrutBC, bc1_bc7.go); built maps rebuild.
	// 91 (onyx/probe-moments): native `stlm` probes are read in the game's Y frame (each Z slice
	// flipped, m_gridToUVWScale (1, -1, 1)/n; before this every native region was mirrored about its
	// Y center), and each `levelupProbes` region carries `moments` (RG16F mean distance / mean
	// squared distance, 16x16 tiles, from the region's VSM bitmap index at +0x38) and `normalBias`
	// (the game's m_normalBias, min(1, 0.1 x smallest cell)); the object carries `momentsTile` 16
	// (third_party himap sondes.go, glb_sondes.go; infinite-library
	// docs/research/native-probe-moments.md). Built maps rebuild for the corrected probes and the
	// viewer's moments test.
	// 92 (onyx/layer-uv): a mesh LOD with no UV set 1 or 2 exports
	// the stream the game binds in its place (third_party himap geometry_uv.go uvs: the previous
	// set's, with the missing set's own bounds) instead of (0,0) on every vertex, and a level
	// shader's layers take the UV set its own pixel program samples (himap couches_jeu_uv.go;
	// infinite-library docs/research/layer-uv-streams.md); built maps and variants rebuild.
	// 93: a mesh whose LODs are all over the 40k-triangle cap keeps its finest LOD, not the last in
	// its list (third_party himap geometry.go choisitLOD; Live Fire's main structure, whose coarse
	// LOD covered the Academy poster); built maps and variants rebuild.
	// 94: a masked decal of shader 25144b6b (Live Fire's Academy poster) exports its coverage mask
	// (macro_mask_map_texture's linear red, extras.decalMasque) and decal_opacity (third_party
	// himap decal.go; infinite-library docs/research/decal-25144b6b-dxil.md); maps rebuild.
	// 95 (onyx): the meshes drawn by shader 2aaf6012 (Live Fire's and the Academy tutorial's
	// baked-atlas distance proxies, lying millimetres off and covering the real geometry) leave
	// the map mesh (third_party himap proxy_atlas.go; infinite-library
	// docs/research/livefire-wall-sharpness.md); built maps rebuild.
	// 96 (onyx): shader 47b5f7e5's masked decals (Live Fire's mud boot prints, drawn as brown
	// squares) export their coverage mask like 25144b6b, and so do e7c923fb, 6c9041ff, 9b2a48b0,
	// c631cc1b, b0f56e14 and 177ed750 (third_party himap decal.go; Library decal-25144b6b-dxil.md,
	// each traced from its entry-0 DXIL); maps rebuild.
	// 97 (onyx): the tessellated water shader af9d815d (Live Fire's 5224ce89 and 89775ef0) is one
	// flat layer of its own fog color with its ripple map as the normal map, not that ripple map
	// read as color (third_party himap eau_degrade.go; infinite-library ff8181bf,
	// docs/research/water-dxil.md); maps rebuild.
	// 98 (onyx): the grass-clump (decorator) meshes export each vertex's real NORMAL and TANGENT
	// (vec4, w the bitangent sign) from the dcrt LOD's packed tangent-frame quaternion (slot 5,
	// format 16) instead of a placeholder up normal (third_party himap decorateurs.go; Library
	// 276b8a40, docs/research/livefire-green-building.md); maps rebuild.
	// 99 (onyx): levelupSky carries the dwsg CVW Light Controls (`cvw`: the character and
	// first-person probe and sky multipliers, third_party himap cvw_dwsg.go; Library probe-fill.md
	// Round 5 section 4), read by the viewer's baked light; a terrain layer exports its palette
	// entry's texture bombing (extras bombe) and, when height-aware, its packed map with the raw
	// blue in alpha (third_party himap terrain_melange.go, glb_couches.go; the terrain composite
	// program 66a7b3c0 of shader 30b9beec); scenario effect sidecars carry each emitter's
	// relative direction angles (`relativeAngles`, internal/weapons/idle_effects.go;
	// infinite-library levl-effect-matrix.md), which turn Live Fire's Grad Board 45fbed43 upright on
	// its wall; and the level effects sidecar (level_effects.json) carries each emitter's motion
	// fields: its emitter flags (+0x78), the translational offset's ending interpolant and the
	// self-acceleration's interpolants (internal/weapons/lib_effects.go emitterMotion; Library
	// 46731893, docs/research/particle-motion.md: Live Fire's birds c370bea9). One bump for all
	// four; maps rebuild.
	// 100 (onyx, withdrawn): the terrain height blend; its per-pixel program lost the WebGL
	// context on Live Fire (cold compile over 180 s, then a device loss while drawing).
	// 101 (onyx): back to 99's terrain export; maps built at 100 rebuild.
	// 102 (onyx): 100's terrain export again, drawn by the terrain's own small program instead of
	// the merged one: the terrain's height blend between layers (extras hauteurTerrain: each
	// layer's relief scale and blend width; every layer's packed map carries the raw blue; the
	// mask holds each group's own mask, groups in palette order; the terrain composite program
	// 66a7b3c0's layer loop), and the terrain's layer UV set is the game's world x 1.25, y -1.25
	// (terrain vertex program c988d14e). Maps with a terrain rebuild.
	// 103 (onyx): the screens family's control map carries its roughness remap
	// (extras.screenFamily.control.roughness: base_roughness_white, base_roughness_black; shader
	// 170fd0e8's 01f8ba5a, lines 198-199), read by the viewer's screen shader for the glass's
	// roughness and metal mask. Also an opaque picture's JPEG keeps its RGB as it is (himap
	// couleurOpaque; it was premultiplied by an alpha the game never reads, which darkened
	// Recharge's screens). Maps with a screen or an alpha-carrying picture rebuild.
	// 104 (onyx nit-rain): the level effects sidecar (level_effects.json) carries the systems on
	// the six lit layouts ported from infinite-library (552a3653, 32b3bcfd, 1d7dea76, 9d637765,
	// 473c296e, 2e926792; Recharge's skylight rain 6a89ea98, and 552a3653/1d7dea76/9d637765 systems
	// on most maps) and each system's near and far fades (`nearFade`, `farFade`), read by the
	// particle vertex program. Maps rebuild. (103 is onyx/nit-screens'.)
	// 105 (onyx nit-rain): each level effect placement carries its scenario flags (`flags`; bit 0
	// "Don't create automatically"), so the viewer stops drawing the four shared globals effects
	// (012461ea, 748cde43, bf542bb5, cb44c6a8) the game only starts on demand. Maps rebuild.
	// 106 (onyx nit-ssr): the cfxs deferred reflection block (levelupCameraFX.reflections:
	// Intensity, Intensity First Person, Fade to Cubemap, the SSR fields; himap
	// camera_fx_reflections.go), read by the viewer's cube map reflection. Every map rebuilds.
	// 107 (onyx nit-screens): only a screen's picture (170fd0e8) is written without its alpha
	// (himap imageEmissionEcran); every other opaque emitter's picture is back to 102's
	// premultiplied write, which 103 had changed (Streets' neon signs, fa04e237 bitmap 4483f670).
	// Maps with such a picture rebuild.
	// 108 (onyx nit-light): each lamp's "near" is its near window's start and end (+0x44, +0xE8)
	// and "farStart" its far window's start (+0xBC), the exe's light fill (himap glb_lumieres.go).
	// Every map with lamps rebuilds.
	// 109 (onyx nit-light): levelupSky carries the dwsg depth ramps (`depthRamps`: sky, probe and
	// master, himap ciel_dwsg.go). Every map with a dwsg rebuilds.
	// 110 (onyx nit-light): levelupLights fold a lamp's constant Intensity Function and its dimmer
	// into energy and publish a periodic one as intensityFunction (himap lumieres.go). Every map with
	// lamps rebuilds.
	// 111 (onyx nit-sky): levelupSkyDome publishes the constants, textures and uv offset maps of
	// the Forge canvas dome shaders 447c2d42, f5009b1f and 25774c59 (himap ciel_objet.go). Maps
	// whose sky object uses them (the Forge canvases and Forge maps on them, Forbidden, Illusion,
	// Crystal Caves) rebuild; Live Fire's export is unchanged.
	// 112 (onyx nit-sky): levelupSky.atmosphere.nebulaIntensity, the dwsg Dynamic Vista Nebula
	// Intensity (himap atmosphere_dwsg.go), for the canvas domes' f5009b1f layer.
	// 113 (onyx nit-streetsky): levelupSkyDome publishes the constants of 52c377d3 (Aquarius' dome),
	// 4bd132c5 and a9122e06 (Streets' unlit layers), and an unlit layer's color map when its
	// self-illumination counts (himap ciel_objet.go). Aquarius and Streets rebuild.
	// 114 (onyx nit-streetsky): the sky object is the one the structures' lighting variants
	// reference (`sky reference` +0x78, himap ciel_objet.go ordreCiels), not always skies[0]; and
	// 6adb9117's constants are published. Vacancy (fo09_academy: sky 1, the canvas dome) rebuilds.
	// 115 (onyx nit-vacmats): a Forge style material's composition says its layers' UV0 follows
	// the object's stretch (`couches.etirementObjet`, himap Couches.EtirementObjet). Every map
	// with Forge style materials rebuilds.
	// 116 (onyx nit-vacmats): a Forge style layer keeps its swatch's own detail normal (on the
	// layers' UV0) and the material's normal map moves to `couches.normaleBase`, added once over
	// the layers' chain (himap Couches.NormaleBase). Every map with Forge style materials rebuilds.
	// 117 (fix/origin-ramp-scale): a telescoping Forge type whose scale limit is not World Size is
	// stretched about its model's box centre on every stretched axis (himap telescopage_forge.go
	// tailleMonde). Origin's slab ramps and platforms move; every map with such a type rebuilds.
	// 118 (fix/grass-color): a clump material whose shader writes the foliage translucency (14
	// shaders, himap couches_translucidite.go) publishes its constants (`couches.translucidite`):
	// code, thickness remap, fade distance, far multiplier, height fade, instance height. Every map
	// with grass clumps (Live Fire, Aquarius, ...) rebuilds.
	// 119 (fix/grass-color): a clump's control map is read as the game's programs read it (himap
	// couches_touffe.go, DXIL 03dfe9db, 0675b7e2): the gradient index is 1 - its alpha (not its
	// red), its roughness the red through the material's remap (`matiere`, and the far remap in
	// `couches.rugositeDistance`), its thickness the blue (the image's alpha), and its cavity
	// (green) no longer darkens the albedo. Every map with clumps rebuilds.
	// 120 (fix/exposure): each light cone kind carries its material's writeLightingIntensity
	// (`levelupLightCones.kinds[].writeLightingIntensity`, himap cones.go: $Globals +132 of
	// 80482331, +84 of c019fd05), so the viewer's exposure meter counts a cone only when the game
	// does. Every map with light cones (native and Forge) rebuilds.
	// 121 (fix/origin-colors): a layered material's height-blend flags (layerN_invertHeightBlend,
	// invert_current_height, occlude_macro) are shader bools stored as the integer 1, and were read
	// as the float 1e-45 (off); himap couches_hauteur.go drapeau. Every map rebuilds.
	// 122 (fix/origin-colors): the Forerunner base layer (himap couches_forerunner.go) carries its
	// own layer1_base_roughness and layer1_metallic (`couches[0].matiere`), so a full-metal piece
	// (Origin's door panel, mat b005f47a) draws as a metal. Every map with those shaders rebuilds.
	// 123 (fix/amber): diffuse_emissive (3c7906af) reads emissive_intensity at +236 and the clamped
	// emissive_amount at +240 (they were swapped: an intensity-80 lamp drew at 0.7), and its emissive
	// map is written as its red channel alone, the value the game samples (himap emissif.go
	// CanalRouge, glb_couches.go masqueCanalEmission). Every map with such lamps rebuilds.
	// 124 (fix/exp-exe): levelupExposure.sensitivity, the cfxs auto exposure sensitivity (+0x3C,
	// resolved against the default cfxs under "use default"; himap exposition.go
	// resoutSensibilite), the meter's brightnessSensitivity. Every map with an exposure rebuilds.
	// 125 (fix/dwsg-cfx): levelupSky.cameraFx, the dwsg Dynamic Camera FX exposure block (+0x204,
	// himap camerafx_dwsg.go), laid over the level cfxs on Forge maps. Every map with a dwsg rebuilds.
	// 126 (fix/native-light): a color layer with a metal pair (layerN_metallic_white 0, _black)
	// exports its roughness pair and metal (himap litMatiereCouleur): the game's R x white + black
	// and metallic_black, not the raw control channels (Recharge's Platform ring 7f0a91af, metal 1).
	// 127 (fix/lens-occlusion): each placed lens flare in level_effects.json carries its lens tag's
	// occlusion box (`lensFlares[].occlusion`, weapons.FlareOcclusion). Maps with lens flares rebuild.
	// 128 (perf/instanced-plants): the plants (rtgo asset category foliage_decorators placed 16+
	// times, himap plantes_instanciees.go) leave the merged `structure`/`decor` and are written as
	// instanced `plante*`/`decorPlante*` nodes (EXT_mesh_gpu_instancing, extras.levelupPlant with
	// each placement's lod starts); materials keep the probe the merge picked. Every native map rebuilds.
	// 129 (fix/layer-roughness-remap; 128 is perf/instanced-plants): a color layer with
	// layerN_roughness_white/black exports its roughness remap whatever metal names its shader
	// declares (himap litMatiereCouleur; layerN_metallic_remap_white/black count as the metal pair),
	// with `metalBrut` when the metal stays the raw control channel (Live Fire's hallway floor
	// b8438144, shader 3e65bef5, drew the raw red). Maps with such layers rebuild.
	// fix/fog-bias (folded into 129, Batch B): levelupDepthFog.distanceBias is the dwsg's Fog
	// Distance bias (+0x77C, Recharge -10) instead of the fogg's +0x10 (kept as foggDistanceBias);
	// himap brouillard_profondeur.go litBiaisDwsg.
	// feat/color-grade (folded into 129, Batch B): levelupSky.cameraFx.grade, the dwsg Camera FX
	// Color Grading fields as stored (+0x36C..+0x3AC, himap camerafx_dwsg.go; Library
	// look-audit-exposure.md Q2/Q3), the game grade pass's DWS grade (colorGrade3d.ts).
	// 130 (perf/plants-lod-pick): each plant node's coarser LOD levels are written beside its
	// finest as node-less meshes (himap plantes_niveaux.go; extras.levelupPlant.levelMeshes and
	// levelGeometry), for the viewer's distance pick. Native maps with plants rebuild.
	// 132 (fix/placed-lights; 131 is feat/color-grade): every levelupLights entry carries the game's
	// light record terms, minRoughness [0.05, 1], the diffuse/specular scalars and the Camera
	// Distance Fade (levl +0xF8/+0xFC) as cameraFade; a spot with a 360 degree outer cone is an omni.
	// Every native map with lights rebuilds.
	// 133 (perf/instanced-meshes, built as 131 on its branch; Batch H): every mesh placed 16+ times
	// goes instanced, whatever its asset category (himap plantes_instanciees.go), with
	// extras.levelupPlant.foliage telling the plants apart; the proxy-shell and relief-only-decal
	// removals and the native texture choice count the instanced groups. Every native map rebuilds.
	// 134: the same export as 133, renumbered: 133 shipped in Batch H and its revert rebuilt the
	// maps at 132, so a map built at 133 must not be taken for this one. Every native map rebuilds.
	// 135 (Batch T, one bump for two changes): the layered level materials export their macro
	// control map and its three intensities (himap couches_macrocontrole.go,
	// extras.couches.macroControle), and levelupSky.cameraFx.bloom, the dwsg Camera FX Bloom fields
	// as stored (+0x298..+0x304 with each block's flags and the Highlight Offset, himap
	// camerafx_dwsg.go), the bloom the game draws on a native map (Library livefire-look-audit.md
	// "Sun glare and bloom"; gameBloom3d.ts). Every native map rebuilds.
	// 137 (feat/god-rays; 136 is reserved by another branch): levelupLightShafts, the fogg's
	// crepuscular block (+0x16C..+0x1AF, himap rayons_crepusculaires.go), for the god-ray pass
	// (godRays3d.ts; Library livefire-look-audit.md "God-ray pass"). Every map with a fogg rebuilds.
	// 138 (fix/terrain-blend; 136 and 137 are other branches'): a terrain gradient layer's colors
	// in the game's order, packed alpha 0 / 0.5 / 1 -> Material Layer Data +112 / +96 / +160 (himap
	// degradeTerrain). Every native map with an rtrn terrain rebuilds.
	// 141 (perf/instanced-meshes; 137, 138 and 140 are god-rays, terrain and default-variant, 136
	// and 139 unused): a Default-family layered material's macro mask always carries the game's red
	// in A (imageMacroHauteur), as its layers 2, 3, 4 read R, G, B with or without a height blend
	// (726131b2, aabac17b). Every native map with such a material rebuilds. 137, 138 and 141 ship in
	// one batch (Batch U), so the maps rebuild once.
	// 142 (perf/instanced-meshes): the wetness layer's own height, wetness_rohg_map's blue x
	// wetness_heightScale (3e65bef5 program 5a2835fa %1050-%1055), exported under mouille.rohg /
	// echelleHauteur. Every native map with a wetness layer rebuilds.
	// 143 (fix/default-variant; 140 was this branch's held default-name rule, never shipped): a
	// scenario placement resolves its model variant by the game's three steps (placement name, object
	// +0x70, hlmt variants[0]; himap variantes_modele.go resoutVariante, Library decode/q-variant
	// 39fbff42). Every native map with a changed placement rebuilds. 142 and 143 ship in one batch
	// (Batch V), so the maps rebuild once.
	// 145 (fix/aquarius-window-glass; 144 is another branch's): a 71ea41c5 glass material exports
	// its opacity recipe and color under `extras.verre` (himap verre_opacite.go, program 49b7ba22
	// %217-%252). Every native map with that glass rebuilds.
	// 146 (fix/native-lamp-shadows; 144 and 145 are other branches'): each native lamp publishes its
	// record's shadow switches +0x158 / +0x159 as `staticShadows` / `dynamicShadows` (himap
	// lumieres.go, Library Q-lampspec). Every native map with placed lights rebuilds.
	// 147 (fix/floor-glass): the layered transparent glass d6e5b80a (Aquarius's floor glass) goes
	// out blended with its layers, its coverage the mean of its decoded alpha and its alpha scalars
	// under extras.verreCouches (himap verre_couches.go). Maps with that shader rebuild.
	// 148 (fix/grad-board): a particle texture's UV transform its derived shader does not declare is
	// read from the register its texture record names (library particle_look.go
	// prt3TextureOffTransform): Live Fire's Grad Board 45fbed43 ID columns draw a quarter of
	// f5a0c214 each and its hex grid b487572f tiles 5.2 x 2. Every native map with level effects
	// on such a shader rebuilds its level_effects.json.
	// 149: a layered material whose shader samples its layers on more than one UV set writes each
	// layer's own set ("jeu", jeuxParCoucheParShader, 284 shaders): Live Fire's hazard strips
	// (material 9e83bb08, shader 9a933a15) read their sheet layer 2 on set 0, not set 2.
	// 150: the Forge hidden-category rule matches the current build's object ids (the category
	// tree in forge_objects.json names an old build's, so Match Flow markers such as the team
	// intro arrows drew as floor pads): mapref's forge_categories.json hides a placement when
	// the current game lists it under a hidden prefix. Every variant with such a placement
	// rebuilds.
	// 151 (fix/charm-light): himap's diffusGenerique shaders (41bbd6ad, 0325d014, 14499d29,
	// 5a4ba711, 9337a7cc; 41bbd6ad alone is on 324 materials) bake their own control map
	// (metal from blue) and normal map; a 150 map draws those surfaces flat.
	// 153 (fix/spot-beam-rule; 152 was the reverted pitch flip, already built on installed apps): a
	// native lamp's published direction is the exe's beam (himap FaisceauNatif: o[0] rolls the up
	// axis and never moves the beam). Every native map with placed lights rebuilds.
	// 154 (fix/recharge-turbine): Recharge's bottom-mid rotor (mach 7adcd834) goes out as three
	// rotating mobiles from its model graph's "device_position" clip (himap tournants.go); every
	// native map rebuilds once.
	// 155 (fix/aquarius-parity): shader 377bfad9 is glass (himap shadersVitres), so Aquarius's
	// seven 377bfad9 materials (the Blue Courtyard floor panel 8c5613ad over the cyan pipes and
	// its siblings) go out see-through instead of opaque; every native map rebuilds once.
	// 156 (fix/streets-signs): a holo sign (shader 6eb5a1b6) with enable_stereoscopic off goes
	// out as its picture's RGB, not RGB times alpha, so Streets' GAUSS ad 8767c413 lights; every
	// native map rebuilds once.
	// 157 (perf/heavy-lod): a mesh placed fewer than 16 times goes instanced, with its coarser
	// levels, when its finest level holds 4,000+ triangles and it has a coarser level (himap
	// estLourde), so Aquarius's 20k-triangle architecture leaves the merged map; every native map
	// rebuilds once.
	// 158 (fix/lens-visibility): each placed lens flare's occlusion box in level_effects.json
	// (`lensFlares[].occlusion`, weapons.FlareOcclusion) carries its occlusion reflection's
	// intensity and scale X / Y and the lens's falloff function (+0x7c). Every native map rebuilds.
	// 159: the lens flare occlusion and falloff fields of 158, now in one build with the tracer
	// exposure and swizzle fields (weapons 149); a map a branch build of 158 wrote rebuilds once more.
	// 160 (fix/particle-gravity): level_effects.json's emitters take gravity, drag and rotational
	// drag from their own inline movement block only, never their pmov template's (weapons 150,
	// emitterMovement). Every native map rebuilds.
	BuildFormat                = 160
	BuildFormatKey             = "buildFormat"
	BreakerMaterialRevisionKey = "breakerMaterialRevision"
	// ForgeProbesKey (onyx): true in a Forge map's asset.extras when its light probes are the map's
	// own lightprobes.blob (Target.Probes, infinite-library ec1b6d8), absent when the canvas's.
	ForgeProbesKey          = "forgeProbes"
	BreakerMaterialRevision = 1
	// VariantRevisionKey / VariantRevision: the Forge variant layer's own revision, stamped on
	// variant GLBs only, so a change to how Forge objects are built rebuilds the variants without
	// rebuilding every map (1: a dynamic object draws the model variant its representation names;
	// 2: a style tint keeps its swatch's gradient, teinteTrio; 3: object-driven light mappings,
	// emissionObject; 4 (onyx): Forge structure shaders read their real base color, macro-layered
	// object shaders their layer-1 color map, infinite-library 23488a2 and 33bd403).
	VariantRevisionKey = "variantRevision"
	VariantRevision    = 19 // 19 (fix/serenity-pit-floor): Forge water shaders 8d3213b7 and fd9cd8a5 draw as water (extras.eau, himap eau.go), not their ripple normal map as albedo (Serenity's Water Plane Reactive, material fb66e945); 18 (fix/script-deletes): objects the variant's own Forge script deletes at round start are not drawn (mapvar script_deletes.go; Serenity's center Overshield group); 17 (fix/flag-stand-clamps): a Forge device machine whose model graph names a "position" action (the CTF Flag Spawn mach f075ae6a) goes out as an animated prop of kind "device" with its position clip and cooked position speed (himap props_position.go); 16 (onyx, fix/default-variant): Forge representations and kit objects (the S7 pad mach fca8a400) resolve their model variant by the game's three steps (himap resoutVariante); 15 (onyx): the power weapon pad's open and close clips the right way round (opening 7473a39a, closing e3417133; ansm 6ba347af); 14 (onyx): also any type placing an "(Invisible)" type's representation (Solitude KOTH lift 352792487); 13 (onyx): Forge "(Invisible)" objects (gravity lifts, kinetic launchers, bouncers, slides) are never drawn (forge_objects.go invisibleName); 12 (onyx): the Spike Grenade pad's item (0xa0c7f064, rank 3; himap grenades.go); 11 (onyx): Forge Reflection Volumes (levelupForgeReflections); 5 (onyx): Deadlock Forge color maps (7129581); 6: detail blocks (ef1eda7); 7: Forge light cones; 9: height-blend bools (8 was the reverted HSV trio); 10: Forerunner base metal
)

// commonExtras are the extras every map and variant GLB carries: the axis mapping (the
// viewer's contract) and the build format (the server's outdated check reads it back
// header-only). The builds merge these into their own extras.
func commonExtras() map[string]any {
	return map[string]any{axesGLBKey: axesGLB, BuildFormatKey: BuildFormat}
}

// Step is a build step, announced at its start.
type Step string

// The steps, in order. Geometry (materials and textures included) carries most of the time.
const (
	StepStyles   Step = "styles"
	StepGeometry Step = "geometry"
	StepLighting Step = "lighting"
	StepWriting  Step = "writing"
	// StepTextures rewrites the written GLB's images as KTX2 (Textures = texcompress.FormatKTX2).
	StepTextures Step = "textures"
	// StepCompress encodes the written GLB's geometry with meshoptimizer (geocompress).
	StepCompress Step = "compress"
)

// Summary summarizes a written mesh.
type Summary struct {
	Triangles   int
	SceneryTris int
	Bytes       int64
	Sun         bool
	Probes      bool
	Lights      int
}

// Build writes the target's GLB to `path`. `announce` (nil accepted) receives each step at its
// start. The sun, probes and lights are optional: unreadable, they are logged and the mesh is
// written without them. The geometry, however, is mandatory.
func Build(ctx context.Context, gameRoot string, t Target, path, generator string, announce func(Step)) (Summary, error) {
	if announce == nil {
		announce = func(Step) {}
	}
	prog := progressOf(ctx, t.Textures == texcompress.FormatKTX2).timed(ctx, t.Key)
	// note announces a step and reports it as progress (the runner's reporter, nil-safe); a
	// "build step" line logs each step's duration, the measured bounds the stage fractions
	// come from (progress.go).
	note := func(s Step) {
		announce(s)
		prog.stage(s)
	}
	var (
		lastStep Step
		lastAt   time.Time
	)
	noteStep := func(s Step) {
		if lastAt != (time.Time{}) {
			slog.InfoContext(ctx, "build step", "map", t.Key, "step", string(lastStep), "ms", time.Since(lastAt).Milliseconds())
		}
		lastStep, lastAt = s, time.Now()
		note(s)
	}
	noteStep(StepGeometry)
	m, _, err := himap.CollecteMaillageMonde(ctx, himap.OptionsCuisson{
		RacineDeploy:         gameRoot,
		CheminModule:         t.Module,
		CheminModuleCarte:    t.MapModule,
		Ancres:               t.Anchors,
		CadreMaillage:        t.Frame,
		TextureCaps:          t.TextureCaps,
		PasseBC:              t.Textures == texcompress.FormatKTX2, // the layer maps' own BC blocks (himap blocs_bc.go)
		AccepteSansStructure: t.MayBeEmpty,
		Progres:              prog.geometryDone, // LOCAL-CHANGE (onyx): sub-progress inside the geometry step
	})
	if err != nil {
		return Summary{}, err
	}
	if err := ctx.Err(); err != nil {
		return Summary{}, err
	}
	noteStep(StepLighting)
	readLighting(ctx, t, m)
	if err := ctx.Err(); err != nil {
		return Summary{}, err
	}
	note(StepWriting)
	extras := map[string]any{"module": t.Key, "mapNames": t.Names, "frame": t.Frame}
	for k, v := range commonExtras() {
		extras[k] = v
	}
	if t.Key == "ctf_breaker" {
		extras[BreakerMaterialRevisionKey] = BreakerMaterialRevision
	}
	if t.Probes != nil {
		// The server's outdated check: a Forge mesh built before its map's lightprobes.blob was in
		// the store is rebuilt once one is.
		extras[ForgeProbesKey] = true
	}
	noteStep(StepWriting)
	sky := skyOf(ctx, gameRoot, t, m)
	m.AtmosphereForge = t.AtmosphereForge
	m.ReflexionsForge = t.ForgeReflections
	// The summary is read before writing: the texture pass that follows the writer must not keep
	// the collected mesh (and its decoded textures) alive.
	s := Summary{
		Triangles: m.Structure.Triangles() + m.Terrain.Triangles(), SceneryTris: m.Decor.Triangles(),
		Sun: m.Soleil != nil, Probes: m.Sondes != nil, Lights: len(m.Lumieres),
	}
	outOfBox, outOfFrame := m.HorsBoite, m.HorsCadre
	n, err := writeGLB(ctx, path, t.Key, t.Textures, prog, func(w io.Writer) error {
		if err := himap.EcritGLBCiel(w, m, generator, extras, sky); err != nil {
			return err
		}
		return ctx.Err()
	})
	if err != nil {
		return Summary{}, err
	}
	s.Bytes = n
	prog.clock.finish()
	slog.InfoContext(ctx, "mesh written", "map", t.Key, "names", t.Names,
		"triangles", s.Triangles, "sceneryTriangles", s.SceneryTris, "outOfBox", outOfBox, "instancesOutOfFrame", outOfFrame,
		"sun", s.Sun, "probes", s.Probes, "lights", s.Lights,
		"bytes", n, "file", filepath.Base(path))
	if lastAt != (time.Time{}) {
		slog.InfoContext(ctx, "build step", "map", t.Key, "step", string(lastStep), "ms", time.Since(lastAt).Milliseconds())
	}
	return s, nil
}

// writeGLB writes a map or variant GLB to `path` like writeFile. The writer's GLB goes to
// `path + ".src"` first; for texcompress.FormatKTX2 its images are rewritten into `path + ".tex"`
// (StepTextures) and the source is removed; then its geometry is encoded into `path`
// (StepCompress, geocompress). `path` only ever holds the finished GLB. The "build step"
// duration lines (progress.go's measured bounds) are logged here for the texture and compress
// steps, which the caller does not time itself.
func writeGLB(ctx context.Context, path, key string, format texcompress.Format, prog progress, write func(io.Writer) error) (int64, error) {
	src := path + ".src"
	// `write` is not used past this call: the collected mesh its closure holds can be freed
	// during the passes (the callers read what they report from it beforehand).
	if _, err := writeFile(src, write); err != nil {
		return 0, err
	}
	defer func() { _ = os.Remove(src) }()
	stepStart := time.Now()
	step := StepWriting
	if format == texcompress.FormatKTX2 {
		prog.stage(StepTextures)
		step = StepTextures
		tex := path + ".tex"
		st, err := texcompress.CompressFile(ctx, src, tex, texcompress.Options{Progress: prog.texturesDone})
		if err != nil {
			return 0, fmt.Errorf("textures: %w", err)
		}
		defer func() { _ = os.Remove(tex) }()
		_ = os.Remove(src)
		src = tex
		slog.InfoContext(ctx, "textures compressed", "map", key, "images", st.Encoded, "aligned", st.Aligned,
			"bytesBefore", st.BytesIn, "bytesAfter", st.BytesOut,
			"gpuRGBA8", st.GPURGBA8, "gpuBlocks", st.GPUBlock, "duration", st.Duration.Round(time.Millisecond))
		slog.InfoContext(ctx, "build step", "map", key, "step", string(step), "ms", time.Since(stepStart).Milliseconds())
		stepStart, step = time.Now(), StepCompress
	}
	prog.stage(StepCompress)
	// The writer stamped the current build format already (commonExtras).
	st, err := compressGeometry(ctx, src, path, key, nil)
	if err != nil {
		return 0, err
	}
	slog.InfoContext(ctx, "build step", "map", key, "step", string(step), "ms", time.Since(stepStart).Milliseconds())
	return st.BytesOut, nil
}

// compressGeometry runs the geometry pass from `src` into `dst` (they may be the same file),
// merging `extras` into asset.extras, and logs what it did.
func compressGeometry(ctx context.Context, src, dst, key string, extras map[string]any) (geocompress.Stats, error) {
	st, err := geocompress.CompressFile(ctx, src, dst, geocompress.Options{Extras: extras})
	if err != nil {
		return geocompress.Stats{}, fmt.Errorf("geometry: %w", err)
	}
	var geoIn, geoOut int64
	for _, k := range st.ByKind {
		geoIn += k.BytesIn
		geoOut += k.BytesOut
	}
	slog.InfoContext(ctx, "geometry compressed", "map", key, "views", st.Compressed, "kept", st.Kept,
		"geometryBefore", geoIn, "geometryAfter", geoOut, "bytesBefore", st.BytesIn, "bytesAfter", st.BytesOut,
		"maxAttributeError", st.MaxAttributeError, "rejected", st.Rejected,
		"duration", st.Duration.Round(time.Millisecond))
	return st, nil
}

// UpgradeFile brings the map or variant GLB at `path` from build format 2 (or an unstamped KTX2
// GLB, which is format 2) or 3 to BuildFormat in place: its misaligned images are re-encoded
// (texcompress.RealignFile), a format-2 file's geometry is encoded, the rest is kept, and the
// stamp is updated last. It takes seconds where a rebuild reads the game for minutes. ok=false
// (and nothing written) when the file is absent or at another format: the caller then builds it
// from the game as before.
func UpgradeFile(ctx context.Context, path string) (Summary, bool, error) {
	from := upgradableFrom(path)
	if from == 0 {
		return Summary{}, false, nil
	}
	stamp := map[string]any{BuildFormatKey: BuildFormat}
	prog := progressOf(ctx, true)
	prog.stage(StepTextures)
	// A format-2 file is stamped by its geometry pass, after its images.
	realignStamp := stamp
	if from == 2 {
		realignStamp = nil
	}
	tst, err := texcompress.RealignFile(ctx, path, realignStamp, texcompress.Options{Progress: prog.texturesDone})
	if err != nil {
		return Summary{}, true, fmt.Errorf("textures: %w", err)
	}
	slog.InfoContext(ctx, "textures realigned", "file", filepath.Base(path), "images", tst.Aligned,
		"duration", tst.Duration.Round(time.Millisecond))
	if from == 3 {
		return Summary{Bytes: tst.BytesOut}, true, nil
	}
	prog.stage(StepCompress)
	st, err := compressGeometry(ctx, path, path, filepath.Base(path), stamp)
	if err != nil {
		return Summary{}, true, err
	}
	return Summary{Triangles: st.Triangles, Bytes: st.BytesOut}, true, nil
}

// upgradableFrom is the build format (2 or 3) of the GLB at path when UpgradeFile upgrades it,
// else 0.
func upgradableFrom(path string) int {
	// Format 5 changed the materials themselves (layered alpha-blended materials are see-through
	// again), which only a full build from the game can write: no older GLB upgrades in place.
	if BuildFormat >= 5 {
		return 0
	}
	extras, err := texcompress.AssetExtras(path)
	if err != nil {
		return 0
	}
	if v, ok := extras[BuildFormatKey]; ok {
		switch fmt.Sprint(v) {
		case "2":
			return 2
		case "3":
			return 3
		}
		return 0
	}
	if basisu, err := texcompress.UsesBasisu(path); err == nil && basisu {
		return 2
	}
	return 0
}

// writeFile writes what `write` produces under `path + ".tmp"` then renames it (a reader never
// sees a half-written file), and returns its size.
func writeFile(path string, write func(io.Writer) error) (int64, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return 0, fmt.Errorf("mesh directory: %w", err)
	}
	tmp := path + ".tmp"
	f, err := os.Create(tmp) //nolint:gosec // cache path, set by the caller
	if err != nil {
		return 0, fmt.Errorf("create: %w", err)
	}
	if err := write(f); err != nil {
		_ = f.Close()
		_ = os.Remove(tmp)
		return 0, err
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmp)
		return 0, fmt.Errorf("close: %w", err)
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return 0, fmt.Errorf("rename: %w", err)
	}
	info, err := os.Stat(path)
	if err != nil {
		return 0, fmt.Errorf("written mesh unreadable: %w", err)
	}
	return info.Size(), nil
}

// readLighting sets the sun, probes and placed lights of the collected structure (`m.BSP`) on
// the mesh, as named by the map's scenario. An unreadable scenario leaves the mesh without the
// game's own lighting; each unreadable part is logged and dropped on its own.
func readLighting(ctx context.Context, t Target, m *himap.MaillageMonde) {
	src, err := himap.SourcesLumiereDe(t.MapModule, t.Module, m.BSP)
	if err != nil {
		slog.ErrorContext(ctx, "scenario unreadable, mesh written without the game's lighting", "map", t.Key, "err", err)
		return
	}
	m.Soleil = sunOf(ctx, t, src)
	m.Exposition = exposureOf(ctx, t.Key, src)
	m.Grade = gradeOf(ctx, t.Key, src)
	m.CameraFX = cameraFXOf(ctx, t.Key, src)
	m.Brouillard = fogOf(ctx, t, src)
	m.CielDwsg = cielDwsgOf(ctx, t.Key, src)
	m.Sondes = t.Probes
	if m.Sondes == nil {
		m.Sondes = probesOf(ctx, t.Key, src)
	}
	m.Reflexions = reflectionOf(ctx, t)
	if m.Lumieres, err = himap.LitLumieres(src); err != nil {
		slog.ErrorContext(ctx, "placed lights unreadable, mesh written without them", "map", t.Key, "err", err)
		m.Lumieres = nil
	}
	// The lights the map's own variant places (a Forge map's lights, with their god-ray cones)
	// join the scenario's lights in the published `levelupLights`.
	if len(t.ForgeLights) > 0 {
		m.Lumieres = append(m.Lumieres, t.ForgeLights...)
	}
	m.Cones, m.ConesDecodes = conesOf(ctx, t, m.Lumieres)
	m.Gobos = gobosOf(ctx, t, m.Lumieres)
	// LOCAL-CHANGE (infinite-theater-3d, onyx): the scenario's placed lens flares and flocks
	// (himap.LitLensFlaresScenario, himap.LitFlocksScenario), ported from infinite-library. A map
	// with none, or an unreadable scenario, comes out without them (each logged on its own).
	if m.LensFlares, err = himap.LitLensFlaresScenario(t.MapModule); err != nil {
		slog.ErrorContext(ctx, "placed lens flares unreadable, mesh written without them", "map", t.Key, "err", err)
		m.LensFlares = nil
	}
	if m.Flocks, err = himap.LitFlocksScenario(t.MapModule); err != nil {
		slog.ErrorContext(ctx, "placed flocks unreadable, mesh written without them", "map", t.Key, "err", err)
		m.Flocks = nil
	}
}

// goboMaxSide bounds each published gobo image (a spot light's projected texture, himap gobo.go):
// the GobS tags ask for 256 or 512, and the viewer packs distinct gobos into its light atlas.
const goboMaxSide = 256

// gobosOf decodes the gobos of the map's spot lights. Unreadable ones are logged; their lights keep
// a plain beam.
func gobosOf(ctx context.Context, t Target, ls []himap.Lumiere) map[uint32]*image.NRGBA {
	g, failed, err := himap.LitGobos(t.MapModule, ls, goboMaxSide)
	if err != nil {
		slog.ErrorContext(ctx, "gobos unreadable, spot lights written without them", "map", t.Key, "err", err)
		return nil
	}
	if failed > 0 {
		slog.InfoContext(ctx, "some gobos did not decode", "map", t.Key, "failed", failed, "decoded", len(g))
	}
	return g
}

const lightConeTexMaxSide = 256

// conesOf reads the scenario's placed light cones (himap.LitConesLumiere) inside the map's frame,
// adds every placed light's own god-ray cone (Lumiere.Rays: a Forge light's `rays`, resolved
// through the Forge light-ray catalog, forgeRayCones), and decodes every `licn` definition and
// bitmap the union names, with the same renderer either way (cones.go, glb_cones.go). A map with
// no light cones, or unreadable ones, comes out without them.
func conesOf(ctx context.Context, t Target, lumieres []himap.Lumiere) ([]himap.ConeLumiere, himap.ConesDecodes) {
	raw, err := himap.LitConesLumiere(t.MapModule)
	if err != nil {
		slog.ErrorContext(ctx, "light cones unreadable, mesh written without them", "map", t.Key, "err", err)
		raw = nil
	}
	cones := conesInFrame(raw, t.Frame)
	cones = append(cones, forgeRayCones(ctx, t, lumieres)...)
	if len(cones) == 0 {
		return nil, himap.ConesDecodes{}
	}
	dec, failed, err := himap.LitDefinitionsCones(t.MapModule, cones, lightConeTexMaxSide)
	if err != nil {
		slog.ErrorContext(ctx, "light cone definitions unreadable, mesh written without them", "map", t.Key, "err", err)
		return nil, himap.ConesDecodes{}
	}
	if failed > 0 {
		slog.InfoContext(ctx, "some light cone definitions did not decode", "map", t.Key, "cones", len(cones), "failed", failed)
	}
	return cones, dec
}

// forgeRayCones resolves every placed light's god-ray cone (Lumiere.Rays) to its `licn` tag
// through the Forge light-ray catalog (himap.CatalogueRaysForge, forg tag 0x51, forge_light_rays.go);
// nil when no light carries one, the catalog is unreadable, or the game installation is not found
// (the catalog comes from the game's own files, read once at build time, never from the store).
func forgeRayCones(ctx context.Context, t Target, lumieres []himap.Lumiere) []himap.ConeLumiere {
	has := false
	for _, l := range lumieres {
		if l.Rays != nil {
			has = true
			break
		}
	}
	if !has {
		return nil
	}
	root, err := himap.DeployRoot()
	if err != nil {
		slog.ErrorContext(ctx, "Forge light-ray catalog unreadable, their cones are not drawn", "map", t.Key, "err", err)
		return nil
	}
	cat, err := himap.CatalogueRaysForge(root)
	if err != nil {
		slog.ErrorContext(ctx, "Forge light-ray catalog unreadable, their cones are not drawn", "map", t.Key, "err", err)
		return nil
	}
	return himap.ConesDesLumieresForge(lumieres, cat)
}

// conesInFrame keeps cones whose origin lies within `frame` horizontally (widened by each cone's
// own length so a beam shining into the frame is kept). A zero/empty frame keeps every cone.
func conesInFrame(cones []himap.ConeLumiere, frame [4]float64) []himap.ConeLumiere {
	if frame[2] <= frame[0] || frame[3] <= frame[1] {
		return cones
	}
	out := make([]himap.ConeLumiere, 0, len(cones))
	for _, c := range cones {
		m := c.Longueur
		if c.Position[0] >= frame[0]-m && c.Position[0] <= frame[2]+m &&
			c.Position[1] >= frame[1]-m && c.Position[1] <= frame[3]+m {
			out = append(out, c)
		}
	}
	return out
}

// reflectionFaceMaxSide bounds each published reflection probe face (himap cube_downscale.go). The
// Library measured (2026-11-21): sgh_blueprint's 54 probes PNG-encode to 6.52 MB at their native
// 128 px, 1.83 MB at 64; btb_drydock's 66 probes 8.99 MB, 2.20 MB at 64. Ported from The Library
// (85a64c2, mapextractor/internal/mapmesh).
const reflectionFaceMaxSide = 64

// reflectionOf reads every decodable reflection cube map of the map's own module
// (himap.ReflectionProbesOf). Each material group picks its own probe in the GLB writer (himap
// probe_assign.go). A map with no reflection probe, or whose probes all fail to decode, comes out
// with an empty list (the viewer keeps its captured probes).
func reflectionOf(ctx context.Context, t Target) []himap.ProbeReflexion {
	probes, total, failed, ok, err := himap.ReflectionProbesOf(t.MapModule, reflectionFaceMaxSide)
	if err != nil {
		slog.ErrorContext(ctx, "reflection cube maps unreadable, mesh written without them", "map", t.Key, "err", err)
		return nil
	}
	if !ok {
		slog.InfoContext(ctx, "map without a reflection probe", "map", t.Key)
		return nil
	}
	if failed > 0 {
		slog.InfoContext(ctx, "some reflection probes did not decode", "map", t.Key, "total", total, "failed", failed, "decoded", len(probes))
	}
	return probes
}

// overrideSun applies the target's own sun intensity and color (Target.SunIntensity, SunColor)
// to the scenario's sun `s` (nil: nothing to override, the direction is the scenario's).
func overrideSun(s *himap.Soleil, t Target) {
	if s == nil {
		return
	}
	if t.SunIntensity != nil {
		s.Intensite, s.AvecIntensite = *t.SunIntensity, true
	}
	if t.SunColor != nil {
		s.Couleur, s.AvecCouleur = *t.SunColor, true
	}
}

// probesOf reads the map's baked lighting. A map with no probes, or unreadable ones, comes out
// without them (the viewer keeps its fallback lighting).
func probesOf(ctx context.Context, key string, src himap.SourcesLumiere) *himap.SondesLumiere {
	s, ok, err := himap.LitSondes(src)
	if err != nil {
		slog.ErrorContext(ctx, "light probes unreadable, mesh written without them", "map", key, "err", err)
		return nil
	}
	if !ok {
		slog.InfoContext(ctx, "map without light probes", "map", key)
		return nil
	}
	return &s
}

// exposureOf reads the camera exposure of the map's played structure. A map whose structure names
// no camera settings, or unreadable ones, comes out without it (the viewer keeps its own exposure).
// cameraFXOf reads the map's camera settings past the exposure block (infinite-library 0ba73ed:
// SSAO radius and intensity, bloom threshold and intensity, self-illumination scale). A map whose
// structure names none, or unreadable ones, comes out without them.
func cameraFXOf(ctx context.Context, key string, src himap.SourcesLumiere) *himap.ReglagesCameraFX {
	r, err := himap.LitCameraFX(src)
	if errors.Is(err, himap.ErrSansExposition) {
		return nil
	}
	if err != nil {
		slog.ErrorContext(ctx, "camera settings unreadable, mesh written without them", "map", key, "err", err)
		return nil
	}
	return &r
}

// fogOf reads the map's volumetric fog (himap.LitBrouillard, brouillard.go) with the target's
// Forge volumetric fields over the scenario's. A map that names
// no fog settings, or unreadable ones, comes out without it (the viewer keeps its constant haze).
func fogOf(ctx context.Context, t Target, src himap.SourcesLumiere) *himap.Brouillard {
	b, err := himap.LitBrouillard(src)
	if errors.Is(err, himap.ErrSansBrouillard) {
		return nil
	}
	if err != nil {
		slog.ErrorContext(ctx, "fog settings unreadable, mesh written without them", "map", t.Key, "err", err)
		return nil
	}
	b.AppliqueForge(t.AtmosphereForge)
	return &b
}

// cielDwsgOf reads the map's dynamic sky light (himap.LitCielDwsg, ciel_dwsg.go). A map that
// names no `dwsg`, or a `dwsg` whose sky values are refused, comes out without it (the viewer
// keeps its own sky).
func cielDwsgOf(ctx context.Context, key string, src himap.SourcesLumiere) *himap.CielDwsg {
	c, ok, err := himap.LitCielDwsg(src)
	if !ok {
		if err != nil {
			slog.ErrorContext(ctx, "sky light unreadable, mesh written without it", "map", key, "err", err)
		}
		return nil
	}
	return &c
}

// gradeOf reads the map's color-grade LUT (infinite-library 25e63ba); a map with no LUT, or an
// unreadable one, comes out without it.
func gradeOf(ctx context.Context, key string, src himap.SourcesLumiere) *himap.Grade {
	g, ok, err := himap.LitGrade(src)
	if !ok {
		if err != nil {
			slog.ErrorContext(ctx, "color-grade LUT unreadable, mesh written without it", "map", key, "err", err)
		}
		return nil
	}
	return g
}

func exposureOf(ctx context.Context, key string, src himap.SourcesLumiere) *himap.ReglagesExposition {
	r, err := himap.LitExposition(src)
	if errors.Is(err, himap.ErrSansExposition) {
		slog.InfoContext(ctx, "map without camera exposure", "map", key)
		return nil
	}
	if err != nil {
		slog.ErrorContext(ctx, "camera exposure unreadable, mesh written without it", "map", key, "err", err)
		return nil
	}
	return &r
}

// sunOf reads the map's sun, with the target's own settings over the scenario's (targetSun). A
// map with no sun, or an unreadable one, comes out without it (the viewer keeps its own setting).
func sunOf(ctx context.Context, t Target, src himap.SourcesLumiere) *himap.Soleil {
	p, ok, err := sunParams(src)
	if err != nil {
		slog.ErrorContext(ctx, "sun unreadable, mesh written without a sun", "map", t.Key, "err", err)
		return nil
	}
	if ok {
		var s himap.Soleil
		if s, ok = targetSun(p, t); ok {
			return &s
		}
	}
	slog.InfoContext(ctx, "map without a sun", "map", t.Key)
	return nil
}

// sunParams reads the scenario's first dynamic sun as stored, like himap.LitSoleil: ok=false when
// the scenario names no `dwsg` or the `dwsg` has no sun.
func sunParams(src himap.SourcesLumiere) (himap.ParametresSoleil, bool, error) {
	if src.EtatDuMonde == 0 {
		return himap.ParametresSoleil{}, false, nil
	}
	if src.ModuleEtat == "" {
		return himap.ParametresSoleil{}, false, fmt.Errorf("%s %#x not found", himap.GroupeEtatDuMonde, src.EtatDuMonde)
	}
	p, err := himap.LitParametresSoleil(src.ModuleEtat, src.EtatDuMonde)
	if errors.Is(err, himap.ErrSansSoleil) {
		return himap.ParametresSoleil{}, false, nil
	}
	return p, err == nil, err
}

// targetSun resolves the scenario sun `p` with the target's own azimuth and latitude (the hour
// angle and season stay the scenario's), then its own intensity and color (overrideSun). ok=false
// as himap.ParametresSoleil.Soleil: no described position, a sun switched off, or below the horizon.
func targetSun(p himap.ParametresSoleil, t Target) (himap.Soleil, bool) {
	if t.SunAzimuth != nil {
		p.Azimut = *t.SunAzimuth
	}
	if t.SunLatitude != nil {
		p.Latitude = *t.SunLatitude
	}
	s, ok := p.Soleil()
	if !ok {
		return himap.Soleil{}, false
	}
	overrideSun(&s, t)
	return s, true
}
