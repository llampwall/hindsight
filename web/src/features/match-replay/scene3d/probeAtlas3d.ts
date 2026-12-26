// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * probeAtlas3d.ts — EVERY MAP REFLECTION PROBE IN ONE 2D ATLAS (step 1 of 3).
 *
 * WHY. The scene pass is draw-count bound (Streets census, 2026-11-28): the map's materials are
 * split per reflection probe (`Lighting.assignProbes`, one copy per probe), and each copy binds
 * its own probe texture as `envMap`. On Streets that is 64 distinct envMaps: 7 CAPTURED probes
 * (PMREM of a 256 cube, image 768 x 1024) and 57 LEVEL probes (PMREM of a 64 cube, image
 * 336 x 256), all `CubeUVReflectionMapping`. 503 materials use captured probes, 358 level
 * probes. The reflection cannot be dropped (it is the map's ambient fill), so the probes are
 * tiled into one atlas texture that REPLACES the `envMap` in the sampler slot every probe
 * material already has.
 *
 * The atlas does not add a sampler to any shader. A previous attempt added a `sampler2DArray`
 * uniform and FAILED: the layered-surface programs (`layers-arrays-v8-12`, `couches-v11`)
 * already use all 16 texture units, and one more hit
 * "FRAGMENT shader texture image units count exceeds MAX_TEXTURE_IMAGE_UNITS(16)" — the link
 * failed and most of the map vanished. Every probe material therefore keeps its `sampler2D
 * envMap` and the chunk rewrite below steers its existing `uv` into the probe's tile. The
 * rewrite's data comes from TWO SHARED UNIFORM TABLES, not per-material vectors: the
 * per-probe material copies (`Lighting.assignProbes`) differ from one another in exactly four
 * values — the tile, the max mip, the `envMapIntensity` (the volume's Intensity Scale for a level probe, 1
 * for a captured one) and the level-reflection flag — so those live in `uProbeTiles` /
 * `uProbeParams`, one entry per tile, and each material carries ONE number, `uProbeSlot`, the
 * tile index. Together with `uProbePlaces` that costs three vec4s per allocated slot.
 * The build checks the full table capacity against `renderer.capabilities.maxFragmentUniforms`
 * and adds no sampler (the 16-unit limit above).
 *
 * HOW THE SAMPLING STAYS EXACT. three's `cube_uv_reflection_fragment` (the only home of
 * `CUBEUV_TEXEL_WIDTH`, `CUBEUV_TEXEL_HEIGHT` and `CUBEUV_MAX_MIP`) builds `uv` in PIXELS of
 * the probe's own PMREM image, then scales it by the program's defines, which `WebGLProgram`
 * derives from the envMap's image size. The atlas is not a PMREM: its defines are nonsense,
 * so the three uses are rewritten to read the shared tables through `uProbeSlot` by
 * `atlasChunk`, spliced into `#include <cube_uv_reflection_fragment>` by the graft
 * (`bakedLightShader`, which fires before any program compiles, so the rewritten text is the
 * only text). The defines themselves stay on their `#define` lines (an empty macro, never
 * referenced). The chunk defines `probeSlotRaw()` returning `uProbeSlot`; a program that needs a
 * per-FRAGMENT slot (the plain batch, `plainBatch3d`) defines `PROBE_SLOT_OVERRIDE` and
 * supplies its own `probeSlotRaw()` reading the surface's row. `probeSlot()` wraps it: a slot
 * below -1.5 (the sentinel `NEAREST_SLOT`) makes the fragment pick the captured probe NEAREST
 * to it from the shared `uProbeSpots` table (`probeNearest`), so one material serves every
 * captured probe. The same graft rewrites the
 * shader's `envMapIntensity` reads (three's IBL radiance and irradiance,
 * `envmap_physical_pars_fragment`) and the baked graft's `uLevelReflection` reads to the
 * table's `y` and `z`, so those two per-probe values need no per-material uniform at all —
 * but the material's own values are kept set as before, the plain batch's key and the
 * capture's zeroing read them (`Lighting.withCaptureState` zeroes `envMapIntensity` while a
 * probe captures, and must zero the table's `y` with it: no probe reflects into another).
 *
 * This step changes no pixel. The tiles are a texel-exact copy of the probes' PMREM images
 * (a `texelFetch` copy, verified by a readback of four texels after the first tile), and the
 * bilinear footprint of a sample stays inside the tile: for a probe of max mip `M`, `uv`
 * lies in [1, faceSize - 1] within a face and the last mip row ends at
 * 4 * 2^M - 1 = image height - 1, i.e. the last texel the probe's own sampler could read.
 *
 * NEXT (not here): one material per content across all probes — the copies that share
 * content draw with the same material, the slot (and the plain batch's row channel) picks
 * the probe per fragment — and the plain batch already merges across probes (step 2 of
 * this design); after that, merge same-content static structure per cell.
 */
import * as THREE from 'three'
import { touchArrayValue, trackArrayValue } from './arrayUniformCache3d'

declare global {
  interface Window {
    /** The atlas's census: tiles, size in pixels, VRAM in bytes, failed and verified. */
    __it3dProbeAtlasStats?: { tiles: number; width: number; height: number; bytes: number; slots: number; failed: boolean; verified: boolean; volumes?: number; cells?: number; cell?: number; overflow?: number }
    /** Set to `false` to keep every probe on its own texture (read at build). */
    __it3dProbeAtlas?: boolean
    /** Live: `false` fills the share no Cubemap Volume covers with the material's probe on every level (the old fill; `setUncoveredFill`). */
    __it3dProbeSpecFix?: boolean
    /** Set to `false` to keep the per-probe material split (read once per capture). */
    __it3dProbeNearest?: boolean
    /**
     * Set to `false` to keep one material copy per level probe on the merged layered surfaces
     * (read once per capture); live, `__it3dProbeTables.rows.value` 0/1 picks the material's or
     * the row's slot on the same frame (the copies are made only with the switch off).
     */
    __it3dProbeLevelRows?: boolean
    /** The shared probe table uniforms (dev hook: `debug.value` above 0.5 tints the map per slot). */
    __it3dProbeTables?: { tiles: THREE.IUniform<THREE.Vector4[]>; params: THREE.IUniform<THREE.Vector4[]>; spots: THREE.IUniform<THREE.Vector4[]>; places: THREE.IUniform<THREE.Vector4[]>; debug: THREE.IUniform<number>; rows: THREE.IUniform<number> }
  }
}

const ROW_WIDTH = 4096

/** The capture spots the shader's nearest pick walks: one vec4 per entry, fixed at compile time. */
export const PROBE_SPOTS = 8
/**
 * The slot of a material that serves EVERY captured probe: the fragment picks the nearest one
 * from `uProbeSpots` (`probeNearest`); distinct from -1 (not on the atlas).
 */
export const NEAREST_SLOT = -2

/**
 * packProbeTiles shelf-packs the probe tiles (sorted by height descending) into rows up to
 * `maxSize` wide (4096 or `maxSize` if smaller), integer pixel offsets. The tiles come back in
 * the INPUT order (tile i is size i's), so a caller's probe index is its tile index whatever the
 * sizes (until 2026-11-29 they came back sorted, which matched only while the taller captured
 * probes were listed first). Returns the atlas size
 * and the tiles, or null when they do not fit. The atlas height is never made 4 * 2^n (one
 * padding row added when it would be), so its program cache key (`envMapCubeUVHeight`, three
 * reads `envMap.image.height`) can never collide with a real PMREM's (768, 336).
 */
export function packProbeTiles(sizes: { width: number; height: number }[], maxSize: number): { width: number; height: number; tiles: { x: number; y: number; width: number; height: number }[] } | null {
  const row = Math.min(ROW_WIDTH, maxSize)
  const order = sizes.map((_, i) => i).sort((a, b) => sizes[b].height - sizes[a].height)
  const sorted = order.map((i) => sizes[i])
  const tiles: { x: number; y: number; width: number; height: number }[] = []
  for (const s of sorted) if (s.width > row || s.height > maxSize) return null
  // Shelf pack: each row is as tall as its tallest tile.
  let cursorX = 0
  let rowTop = 0
  let rowHeight = 0
  for (const s of sorted) {
    if (cursorX + s.width > row) {
      if (cursorX === 0 && rowTop > 0) return null
      cursorX = 0
      rowTop += rowHeight
      rowHeight = 0
    }
    if (s.height > maxSize - rowTop) return null
    tiles.push({ x: cursorX, y: rowTop, width: s.width, height: s.height })
    cursorX += s.width
    rowHeight = Math.max(rowHeight, s.height)
  }
  const width = Math.max(...tiles.map(t => t.x + t.width))
  let height = rowTop + rowHeight
  if (height > 0 && (height & (height - 1)) === 0 && (height / 4 & (height / 4 - 1)) === 0) height++
  if (height > maxSize) return null
  const byInput: typeof tiles = []
  order.forEach((i, k) => (byInput[i] = tiles[k]))
  return { width, height, tiles: byInput }
}

/**
 * atlasChunk returns three's `cube_uv_reflection_fragment` rewritten to read the probes from
 * the shared tables indexed by the material's slot, or null when any expected statement is
 * missing or a CUBEUV_* name survives. The three rewrites (`uv` is in the probe's own pixels
 * until the scale) plus the shared tables and the `probeSlot()` hook:
 * - `uv.y += 4.0 * ( exp2( CUBEUV_MAX_MIP ) - faceSize );` -> `uv.y += 4.0 * ( exp2( gProbeParam.x ) - faceSize );`
 * - `uv.x *= CUBEUV_TEXEL_WIDTH;` + `uv.y *= CUBEUV_TEXEL_HEIGHT;` -> `uv = ( uv + gProbeTile.xy ) * gProbeTile.zw;`
 * - `clamp( roughnessToMip( roughness ), cubeUV_m0, CUBEUV_MAX_MIP )` -> `clamp( roughnessToMip( roughness ), cubeUV_m0, gProbeParam.x )`
 * (`gProbeTile` and `gProbeParam` are the slot's rows, resolved once per fragment by `probeSlotInit`)
 * - the declarations prepended: `#define PROBE_SLOTS <n>` and `#define PROBE_SPOTS 8`, the
 * shared `vec4` arrays (`uProbeTiles` (tile x, tile y in pixels, 1/atlasWidth,
 * 1/atlasHeight), `uProbeParams` (max mip, intensity, level, redirect) and `uProbePlaces`
 * (level position and enabled flag) per slot, plus `uProbeSpots` per capture spot, its position
 * and the captured probe's tile), the per-material slot `uProbeSlot`, the debug `uProbeDebug`,
 * and `probeSlotRaw()` returning `uProbeSlot` unless `PROBE_SLOT_OVERRIDE` is defined (the
 * plain batch then defines it itself, reading the fragment's row); `probeSlot()` picks the
 * nearest captured probe per fragment (`probeNearest`) when the slot is `NEAREST_SLOT`.
 *
 * `PROBE_SLOTS` is part of the program: its value (the live atlas's tile count) must be in
 * the program cache key (`atlasCacheKey`). Dynamic indexing of a uniform array with a
 * non-constant int is allowed in a GLSL ES 3.00 fragment shader.
 *
 * The rewrite is computed once at module load from `THREE.ShaderChunk.cube_uv_reflection_fragment`,
 * the same source `WebGLProgram` splices from `ShaderChunk` into every program (a `ShaderChunk`
 * entry is the include body, so `#include <cube_uv_reflection_fragment>` resolves to it verbatim
 * in the bundle). Matched on statements, not whitespace.
 */
let chunkWarningShown = false

/**
 * DIAGNOSTICS ONLY (the live-hook pattern): `localStorage['it3d.diag.probeSingleSlot']` set to
 * anything but '' or '0', read once at module load, makes every atlas program read slot 0 without
 * the slot pick (no redirect, no place test, no nearest walk), so a frame-time read can separate the
 * IBL lookup's cost from the slot selection's. The picture is wrong while it is on; absent, nothing
 * changes. Takes effect on the next app load (the programs are built from it).
 */
export const PROBE_SINGLE_SLOT_KEY = 'it3d.diag.probeSingleSlot'
const PROBE_SINGLE_SLOT = ((): boolean => {
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(PROBE_SINGLE_SLOT_KEY) : null
    if (v === null || v === '' || v === '0') return false
    console.warn(`[probe-atlas] DIAGNOSTIC ${PROBE_SINGLE_SLOT_KEY} is on: every atlas program reads slot 0`)
    return true
  } catch {
    return false
  }
})()
const ATLAS_DECLARATIONS = (slots: number, bounded: boolean) => /* glsl */ `
#define PROBE_SLOTS ${slots}
#define PROBE_SPOTS ${PROBE_SPOTS}
uniform vec4 uProbeTiles[ PROBE_SLOTS ];
uniform vec4 uProbeParams[ PROBE_SLOTS ];
uniform vec4 uProbeSpots[ PROBE_SPOTS ];
uniform vec4 uProbePlaces[ PROBE_SLOTS ];
uniform float uProbeSlot;
uniform float uProbeDebug;
// The level's Cubemap Volumes, per pixel (ATLAS_VOLUME_FUNCTIONS): [0] grid origin xyz, 1 / cell;
// [1] grid dims xyz, the atlas row the data starts on; [2] the grid's first texel, the atlas
// width, on (1) or off (0), spare.
uniform vec4 uProbeVolGrid[ 3 ];
// The level's deferred reflection settings (cfxs): intensity, intensity first person, the
// uncovered share's fill (1 the material's probe stands in for the global cube, 0 the level names
// no global cube: setUncoveredFill), the game's Fresnel on (1) or three's (0).
uniform vec4 uDeferredReflection;
// 1: a program that reads its slot per fragment (PROBE_SLOT_OVERRIDE: the layered merge's row)
// takes it from there; 0: from the material (uProbeSlot), the per-probe copies' path.
uniform float uProbeRows;
#ifdef PROBE_SLOT_OVERRIDE
#else
float probeSlotRaw() { return uProbeSlot; }
#endif
// The captured probe nearest the fragment: the spots table is each capture spot's world
// position with its probe's tile in w; no texture read in the loop, the table read only.
float probeNearest() {
	vec3 w = cameraPosition + ( vec4( -vViewPosition, 0.0 ) * viewMatrix ).xyz; // world position (rigid view matrix)
	float best = uProbeSpots[ 0 ].w;
	float bestD = 1e30;
	for ( int i = 0; i < PROBE_SPOTS; i ++ ) {
		vec3 d = uProbeSpots[ i ].xyz - w;
		float dd = dot( d, d );
		if ( dd < bestD ) { bestD = dd; best = uProbeSpots[ i ].w; }
	}
	return best;
}
// NEAREST_SLOT (below -1.5): pick per fragment; a real tile slot keeps it, unless its table entry
// redirects (uProbeParams.w: a level probe that did not load) to the nearest captured probe. A
// level probe behind the fragment's surface gives way to the nearest level probe in front of it
// (uProbePlaces: a probe captured under a floor cannot see what the floor reflects; Recharge's
// floor 65701def drew the pool room's blue, and our own captured probes drew it red).
// INFERRED rule: the build gives a whole material one probe, and the game's own pick is not decoded.
float probeSlot() {
	float s = probeSlotRaw();
	if ( s > -0.5 && uProbeParams[ int( s + 0.5 ) ].w > 0.5 ) s = -2.0;
	if ( s > -0.5 ) {
		vec4 place = uProbePlaces[ int( s + 0.5 ) ];
		if ( place.w > 0.5 ) {
			vec3 w = cameraPosition + ( vec4( -vViewPosition, 0.0 ) * viewMatrix ).xyz;
			vec3 f = cross( dFdx( w ), dFdy( w ) );
			if ( dot( f, cameraPosition - w ) < 0.0 ) f = -f; // the face seen
			if ( dot( place.xyz - w, f ) < 0.0 ) {
				// The nearest level probe in front of the face; none, the nearest captured one.
				float best = -2.0;
				float bestD = 1e30;
				for ( int i = 0; i < ${bounded ? 'int( uProbeVolGrid[ 2 ].w )' : 'PROBE_SLOTS'}; i ++ ) {
					vec4 q = uProbePlaces[ i ];
					vec3 d = q.xyz - w;
					float dd = dot( d, d );
					if ( q.w > 0.5 && dot( d, f ) > 0.0 && dd < bestD ) { bestD = dd; best = float( i ); }
				}
				s = best;
			}
		}
	}
	return s < -1.5 ? probeNearest() : s;
}
vec4 probeTiles( float slot ) { return uProbeTiles[ int( slot + 0.5 ) ]; }
vec4 probeParams( float slot ) { return uProbeParams[ int( slot + 0.5 ) ]; }
// The fragment's slot and its tile and params rows, resolved ONCE at the top of main
// (probeSlotInit, spliced by the graft: ATLAS_MAIN_STATEMENT); every rewritten read below takes
// these. probeSlot() depends only on per-fragment inputs (the slot row or uniform, the view
// position and its derivatives, the tables), so every call in one fragment gave the same slot;
// the rewrites called it about 17 times per fragment, each NEAREST call walking the spots.
float gProbeSlot;
vec4 gProbeTile;
vec4 gProbeParam;
void probeSlotInit() {
	gProbeSlot = ${PROBE_SINGLE_SLOT ? '0.0; // DIAGNOSTIC it3d.diag.probeSingleSlot: slot 0, no pick' : 'probeSlot();'}
	gProbeTile = probeTiles( gProbeSlot );
	gProbeParam = probeParams( gProbeSlot );
}
`
const REWRITES: [string, string][] = [
  ['uv.y += 4.0 * ( exp2( CUBEUV_MAX_MIP ) - faceSize );', 'uv.y += 4.0 * ( exp2( gProbeParam.x ) - faceSize );'],
  ['uv.x *= CUBEUV_TEXEL_WIDTH;\n\t\tuv.y *= CUBEUV_TEXEL_HEIGHT;', 'uv = ( uv + gProbeTile.xy ) * gProbeTile.zw;'],
  ['clamp( roughnessToMip( roughness ), cubeUV_m0, CUBEUV_MAX_MIP )', 'clamp( roughnessToMip( roughness ), cubeUV_m0, gProbeParam.x )'],
]

/**
 * The atlas program's main resolves the fragment's probe slot first (`probeSlotInit`): the
 * rewritten statements read `gProbeSlot`, `gProbeTile` and `gProbeParam`, so this statement is
 * required like the others (a program without it would read unset globals). At the top of main the
 * place test's derivatives are taken in uniform control flow.
 */
export const ATLAS_MAIN_STATEMENT: [string, string] = ['void main() {', 'void main() {\n\tprobeSlotInit();']
export function atlasChunk(chunk: string, slots = 0, bounded = false): string | null {
  let out = chunk
  for (const [from, to] of REWRITES) {
    if (!out.includes(from)) {
      if (!chunkWarningShown) { chunkWarningShown = true; console.warn('[probe-atlas] cube_uv_reflection_fragment changed; the probes keep their own textures') }
      return null
    }
    out = out.replace(from, to)
  }
  if (/\bCUBEUV_TEXEL_WIDTH\b|\bCUBEUV_TEXEL_HEIGHT\b|\bCUBEUV_MAX_MIP\b/.test(out)) return null
  return ATLAS_DECLARATIONS(slots, bounded) + out
}

/**
 * The rewritten chunk for this three (computed once at module load; null when the chunk
 * three ships does not carry the expected statements, in which case the atlas is never
 * built and everything keeps its own probe textures). `PROBE_SLOTS` here is 0: the graft
 * rewrites it to the retained table length when it splices the chunk in.
 */
export const atlasReflectionChunk: string | null = atlasChunk(THREE.ShaderChunk.cube_uv_reflection_fragment)
const boundedReflectionChunk = atlasChunk(THREE.ShaderChunk.cube_uv_reflection_fragment, 0, true)
let boundedFaceSearch = false

/** The loop and the program key must agree even if both modes have the same capacity. */
export function atlasProgramChunk(): string | null {
  const chunk = boundedFaceSearch ? boundedReflectionChunk : atlasReflectionChunk
  return chunk?.replace('#define PROBE_SLOTS 0', `#define PROBE_SLOTS ${probeTableSlots()}`) ?? null
}

/**
 * three's `envMapIntensity` reads (its IBL irradiance and radiance in
 * `envmap_physical_pars_fragment`), rewritten to the table's slot `y` in atlas programs.
 * Matched on the exact statement, decided once here like `atlasChunk`; null when an
 * expected statement is missing (the atlas is never built and the map keeps its own probe
 * textures). The material's own `envMapIntensity` stays set: the plain batch's key and the
 * capture's zeroing read it.
 */
/**
 * THE GAME'S DEFERRED REFLECTION PER PIXEL (compute 28297e68; Library
 * docs/research/reflection-probe-volumes.md, every step CONFIRMED there unless marked): inserted
 * before three's `getIBLRadiance` in atlas programs (after the `envMap` uniform it reads). For the
 * fragment's world point it walks the level's Cubemap Volumes listed in its grid cell
 * (`planVolumeTexels`, records and cells in the atlas's data rows, read with `texelFetch`), and for
 * each one:
 *  - fade: q = (p - center) / extents; a box takes prod min((1 - |q_i|) / (blend / extents_i), 1)
 *    (all 1 when any blend / extents_i is 0), a sphere min((1 - |q|) / (blend / radius), 1); 0
 *    outside; then the smoothstep f^2 (3 - 2 f). The runtime score (+0x5c) is taken as 1 (INFERRED:
 *    a settled, visible volume) and the moments-cube visibility is off (no depth cube on Recharge
 *    or Live Fire).
 *  - direction: reflect(view, normal) (no bend toward the normal, L765-L771); with parallax on, the
 *    box projection of L1412-L1463 (local ray r / extents, t = min |(sign - q) / r|, direction =
 *    local point + t r - Cubemap Origin). A sphere's parallax is the ray's exit from the sphere,
 *    minus the origin (INFERRED: the sphere branch L1126-L1143 is not re-read here).
 *  - color: the volume's cube along that direction times its Intensity Scale (+0x50).
 *  - combination: priority-0 volumes sum (C = sum w c, W = sum w); the last nonzero-priority one
 *    with a weight is laid over (C += wo (co - C), W += wo (1 - W)); W > 1 normalizes.
 * Where W < 1 the game fills with its global cube times sky visibility: on a level that names a
 * global cube the material's own probe (`probeSlot`, as before) stands in for it, times 1 - W; on
 * one that names none (Live Fire) the share is 0 (`setUncoveredFill`). The camera-distance
 * fade of local volumes (ccCubemapTransitionNear/Far) is runtime state, not applied. The cube's
 * mip comes from three's PMREM roughness curve on the view's prefiltered copy of the probe; the
 * game reads its own mip chain at roughness x 10 (its prefilter is not decoded; INFERRED
 * equivalent). The sampling is three's `bilinearCubeUV` with an explicit slot and `textureLod` at
 * level 0 (the atlas has one level; no implicit derivative inside the loop).
 * The result is times the level's Intensity (cfxs, `uDeferredReflection.x`); `gVolumeRadiance`
 * keeps the volumes' share for the baked graft (a level cube is never dimmed by its view ratio).
 */
export const ATLAS_VOLUME_FUNCTIONS = /* glsl */ `
vec3 gVolumeRadiance = vec3( 0.0 );
vec4 volumeTexel( int k ) {
	int w = int( uProbeVolGrid[ 2 ].y );
	int row = k / w;
	return texelFetch( envMap, ivec2( k - row * w, int( uProbeVolGrid[ 1 ].w ) + row ), 0 );
}
vec3 volumeBilinear( vec3 direction, float mipInt, float slot ) {
	float face = getFace( direction );
	float filterInt = max( cubeUV_minMipLevel - mipInt, 0.0 );
	mipInt = max( mipInt, cubeUV_minMipLevel );
	float faceSize = exp2( mipInt );
	highp vec2 uv = getUV( direction, face ) * ( faceSize - 2.0 ) + 1.0;
	if ( face > 2.0 ) {
		uv.y += faceSize;
		face -= 3.0;
	}
	uv.x += face * faceSize;
	uv.x += filterInt * 3.0 * cubeUV_minTileSize;
	uv.y += 4.0 * ( exp2( probeParams( slot ).x ) - faceSize );
	uv = ( uv + probeTiles( slot ).xy ) * probeTiles( slot ).zw;
	return textureLod( envMap, uv, 0.0 ).rgb;
}
vec3 volumeCube( vec3 direction, float roughness, float slot ) {
	float mip = clamp( roughnessToMip( roughness ), cubeUV_m0, probeParams( slot ).x );
	float mipF = fract( mip );
	float mipInt = floor( mip );
	vec3 color0 = volumeBilinear( direction, mipInt, slot );
	if ( mipF == 0.0 ) return color0;
	return mix( color0, volumeBilinear( direction, mipInt + 1.0, slot ), mipF );
}
vec3 volumeBlend( vec3 p, vec3 r, float roughness, out float weight ) {
	vec3 C = vec3( 0.0 );
	float W = 0.0;
	vec3 Co = vec3( 0.0 );
	float Wo = 0.0;
	weight = 0.0;
	vec3 dims = uProbeVolGrid[ 1 ].xyz;
	vec3 at = ( p - uProbeVolGrid[ 0 ].xyz ) * uProbeVolGrid[ 0 ].w;
	if ( any( lessThan( at, vec3( 0.0 ) ) ) || any( greaterThanEqual( at, dims ) ) ) return C;
	ivec3 cell = ivec3( at );
	int k = int( uProbeVolGrid[ 2 ].x ) + 2 * ( ( cell.z * int( dims.y ) + cell.y ) * int( dims.x ) + cell.x );
	vec4 lists[ 2 ];
	lists[ 0 ] = volumeTexel( k );
	lists[ 1 ] = volumeTexel( k + 1 );
	for ( int j = 0; j < 8; j ++ ) {
		float slot = lists[ j / 4 ][ j - ( j / 4 ) * 4 ];
		if ( slot < -0.5 ) break;
		int b = int( slot + 0.5 ) * 5;
		vec4 t0 = volumeTexel( b );
		vec4 t1 = volumeTexel( b + 1 );
		vec4 t2 = volumeTexel( b + 2 );
		vec4 t3 = volumeTexel( b + 3 );
		vec4 t4 = volumeTexel( b + 4 );
		vec3 extents = t2.xyz + t4.xyz;
		vec3 l = p - ( t0.xyz + t1.xyz );
		vec3 q = l / extents;
		float blend = t0.w;
		bool sphere = mod( t2.w, 4.0 ) >= 2.0;
		bool parallax = mod( t2.w, 2.0 ) >= 1.0;
		float f = 1.0;
		if ( sphere ) {
			float len = length( q );
			if ( len >= 1.0 ) continue;
			float rr = blend / extents.z;
			if ( rr != 0.0 ) f = min( ( 1.0 - len ) / rr, 1.0 );
		} else {
			if ( any( greaterThanEqual( abs( q ), vec3( 1.0 ) ) ) ) continue;
			vec3 rr = blend / extents;
			if ( all( notEqual( rr, vec3( 0.0 ) ) ) ) {
				vec3 fi = min( ( 1.0 - abs( q ) ) / rr, vec3( 1.0 ) );
				f = fi.x * fi.y * fi.z;
			}
		}
		float s = f * f * ( 3.0 - 2.0 * f );
		if ( s <= 0.0 ) continue;
		vec3 dir = r;
		if ( parallax ) {
			float t;
			if ( sphere ) {
				float bq = dot( l, r );
				t = - bq + sqrt( max( bq * bq - dot( l, l ) + extents.z * extents.z, 0.0 ) );
			} else {
				vec3 rq = r / extents;
				vec3 side = vec3( rq.x >= 0.0 ? 1.0 : - 1.0, rq.y >= 0.0 ? 1.0 : - 1.0, rq.z >= 0.0 ? 1.0 : - 1.0 );
				vec3 tt = abs( ( side - q ) / rq );
				t = min( tt.x, min( tt.y, tt.z ) );
			}
			dir = l + t * r - t3.xyz;
		}
		// The cube's frame, as three's radiance read (envMapRotation * reflectVec).
		vec3 c = volumeCube( envMapRotation * dir, roughness, slot ) * t3.w;
		if ( t1.w > 0.5 ) {
			Co = c;
			Wo = s;
		} else {
			C += s * c;
			W += s;
		}
	}
	if ( Wo > 0.0 ) {
		if ( Wo > 1.0 ) {
			C = Co;
			W = 1.0;
		} else {
			C += Wo * ( Co - C );
			W += Wo * ( 1.0 - W );
		}
	}
	if ( W > 1.0 ) {
		C /= W;
		W = 1.0;
	}
	weight = W;
	return C;
}
vec3 levelReflection( vec3 fill, vec3 viewDir, vec3 normal, float roughness ) {
	gVolumeRadiance = vec3( 0.0 );
	vec3 result = fill;
	if ( uProbeVolGrid[ 2 ].z > 0.5 ) {
		vec3 p = cameraPosition + ( vec4( - vViewPosition, 0.0 ) * viewMatrix ).xyz;
		vec3 r = inverseTransformDirection( reflect( - viewDir, normal ), viewMatrix );
		float w;
		vec3 c = volumeBlend( p, r, min( roughness, 0.99 ), w );
		gVolumeRadiance = c * uDeferredReflection.x;
		// The uncovered share 1 - W is the global cube's (uDeferredReflection.z, setUncoveredFill):
		// 0 on a level that names none, which reflects nothing there.
		result = c + ( 1.0 - w ) * fill * uDeferredReflection.z;
	}
	return result * uDeferredReflection.x;
}
// The game's Fresnel on the cube map reflection (28297e68 L2407-L2419, Library docs/SOLVED.md
// "Deferred reflection pass"): F0 + (max(1 - r, F0) - F0) (1 - n.v)^5, with no other BRDF weight.
vec3 gameReflectionFresnel( vec3 f0, float roughness, float dotNV ) {
	return f0 + ( max( vec3( 1.0 - roughness ), f0 ) - f0 ) * pow( 1.0 - dotNV, 5.0 );
}
`

/** The anchor before which ATLAS_VOLUME_FUNCTIONS is inserted (three's radiance function). */
const RADIANCE_HEAD = 'vec3 getIBLRadiance( const in vec3 viewDir, const in vec3 normal, const in float roughness ) {'

/**
 * The indirect specular's single-scattering term, rewritten in atlas programs to the game's Fresnel
 * while `uDeferredReflection.w` is 1 (three's DFG term at 0). Matched on the exact statement of
 * `lights_physical_pars_fragment`; null when three changed it (the atlas is then never built).
 */
export const ATLAS_FRESNEL_STATEMENT: [string, string] | null = ((): [string, string] | null => {
  const from = 'reflectedLight.indirectSpecular += radiance * singleScattering;'
  const to = 'reflectedLight.indirectSpecular += radiance * mix( singleScattering, gameReflectionFresnel( material.specularColor, material.roughness, saturate( dot( geometryNormal, geometryViewDir ) ) ), uDeferredReflection.w );'
  return (THREE.ShaderChunk.lights_physical_pars_fragment ?? '').includes(from) ? [from, to] : null
})()

export const ATLAS_ENVMAP_STATEMENTS: [string, string][] | null = ((): [string, string][] | null => {
  const physical = THREE.ShaderChunk.envmap_physical_pars_fragment ?? ''
  const pairs: [string, string][] = [
    ['return PI * envMapColor.rgb * envMapIntensity;', 'return PI * envMapColor.rgb * gProbeParam.y;'],
    ['return envMapColor.rgb * envMapIntensity;', 'return levelReflection( envMapColor.rgb * gProbeParam.y, viewDir, normal, roughness );'],
    [RADIANCE_HEAD, `${ATLAS_VOLUME_FUNCTIONS}\n${RADIANCE_HEAD}`],
  ]
  if (!pairs.every(([from]) => physical.includes(from))) {
    if (!chunkWarningShown) { chunkWarningShown = true; console.warn('[probe-atlas] envmap_physical_pars_fragment changed; the probes keep their own textures') }
    return null
  }
  return pairs
})()

/**
 * atlasCacheKey: the program cache key part that names the table size (the program's
 * `PROBE_SLOTS` define), so a resize of the atlas reuses the programs it fits and rewrites
 * the ones it does not (the count is read from the live atlas at compile time).
 */
export function atlasCacheKey(): string {
  const atlas = liveProbeAtlas()
  return atlas ? `|probe-atlas2-${probeTableSlots()}${boundedFaceSearch ? '-bounded' : ''}` : '|probe-atlas2'
}

/** The live atlas, registered by `Lighting` (its owner) so the graft can reach it. */
let liveAtlas: ProbeAtlas | null = null
/** setLiveProbeAtlas: the current atlas (null: none, or it failed). */
export function setLiveProbeAtlas(atlas: ProbeAtlas | null): void { liveAtlas = atlas }
/** liveProbeAtlas: the current atlas (null: none, or it failed, or the chunk rewrite is off). */
export function liveProbeAtlas(): ProbeAtlas | null { return liveAtlas && !liveAtlas.failed && atlasReflectionChunk !== null ? liveAtlas : null }

/**
 * The shared table uniforms, ONE object each, shared by every atlas program (a uniform
 * shared across materials is three's way of uploading one value once). `fillProbeTables`
 * fills them when the atlas is built (and `Lighting` rewrites a slot on a recapture when a
 * value changes). The arrays grow to the tile count (`probeTablesSlots`).
 */
const probeTilesUniform: THREE.IUniform<THREE.Vector4[]> = { value: trackArrayValue([]) }
const probeParamsUniform: THREE.IUniform<THREE.Vector4[]> = { value: trackArrayValue([]) }
/** The capture spots table (`probeNearest`): `PROBE_SPOTS` entries, world x, y, z and the probe's tile. */
const probeSpotsUniform: THREE.IUniform<THREE.Vector4[]> = { value: trackArrayValue([]) }
/** Each slot's level probe position (xyz, w 1) or w 0 for none (`fillProbePlace`, `probeSlot`). */
const probePlacesUniform: THREE.IUniform<THREE.Vector4[]> = { value: trackArrayValue([]) }
/** The debug tint switch (`bakedLightShader`'s graft): above 0.5 the final color is a hue per slot. */
const probeDebugUniform: THREE.IUniform<number> = { value: 0 }
/** The row switch (`uProbeRows`): 1, a program with a per-fragment slot reads it from its row. */
const probeRowsUniform: THREE.IUniform<number> = { value: 0 }
/** The volume grid (`uProbeVolGrid`, ATLAS_VOLUME_FUNCTIONS): off (`[2].z` 0) until `fillProbeVolumes`. */
const probeVolGridUniform: THREE.IUniform<THREE.Vector4[]> = { value: trackArrayValue([new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()]) }
/** The level's deferred reflection settings (`uDeferredReflection`): intensity 1, the uncovered share filled, the game's Fresnel off, until set. */
const deferredReflectionUniform: THREE.IUniform<THREE.Vector4> = { value: new THREE.Vector4(1, 1, 1, 0) }
/** The level's cfxs Fade to Cubemap, kept for reference: the game's cube map pass never reads it (Library reflection-probe-volumes.md 2b). */
let fadeToCubemapValue = 0
/** setUncoveredFill's map state; the live switch `window.__it3dProbeSpecFix` (default true) gates it. */
const uncoveredFillState = { mapNamesGlobalCube: true, fix: true }
/** Whether the map published volumes (the switch `setProbeVolumesOn` turns on and off). */
let probeVolumesReady = false

/**
 * probeTables: the shared table uniforms (the graft assigns them into every atlas program; the
 * spots table, the debug uniform and the row switch are shared across all atlas programs the same way).
 */
export function probeTables(): { tiles: THREE.IUniform<THREE.Vector4[]>; params: THREE.IUniform<THREE.Vector4[]>; spots: THREE.IUniform<THREE.Vector4[]>; places: THREE.IUniform<THREE.Vector4[]>; debug: THREE.IUniform<number>; rows: THREE.IUniform<number>; volGrid: THREE.IUniform<THREE.Vector4[]>; deferred: THREE.IUniform<THREE.Vector4> } {
  return { tiles: probeTilesUniform, params: probeParamsUniform, spots: probeSpotsUniform, places: probePlacesUniform, debug: probeDebugUniform, rows: probeRowsUniform, volGrid: probeVolGridUniform, deferred: deferredReflectionUniform }
}

/**
 * fillProbeVolumes points the volume grid uniform at the packed volumes (`planVolumeTexels`,
 * written into the atlas's data rows by `ProbeAtlas.writeData`), or turns it off (null). The
 * game's Fresnel goes with it: both are the deferred reflection pass the map's data drives.
 */
export function fillProbeVolumes(plan: { gridOffset: number; origin: [number, number, number]; cell: number; dims: [number, number, number] } | null, atlas: { width: number; dataRow: number } | null): void {
  const g = probeVolGridUniform.value
  touchArrayValue(g)
  probeVolumesReady = plan !== null && atlas !== null
  if (!plan || !atlas) {
    g[2].z = 0
    deferredReflectionUniform.value.w = 0
    return
  }
  g[0].set(plan.origin[0], plan.origin[1], plan.origin[2], 1 / plan.cell)
  g[1].set(plan.dims[0], plan.dims[1], plan.dims[2], atlas.dataRow)
  // The padded program uses the spare component even while volumes are disabled.
  g[2].set(plan.gridOffset, atlas.width, 1, boundedFaceSearch ? g[2].w : 0)
  deferredReflectionUniform.value.w = 1
}

/**
 * setProbeVolumesOn: the per-pixel volumes and the game's Fresnel on or off (the perf toggle
 * `probeVolumes`); off, the atlas programs draw exactly the per-material probe as before. A uniform
 * switch: no program changes. No effect while the map has no volumes.
 */
export function setProbeVolumesOn(on: boolean): void {
  const v = on && probeVolumesReady ? 1 : 0
  probeVolGridUniform.value[2].z = v
  touchArrayValue(probeVolGridUniform.value)
  deferredReflectionUniform.value.w = v
}

/** setDeferredReflection: the level's cfxs Intensity (1 without the block), the rest kept for reference. */
export function setDeferredReflection(intensity: number, intensityFirstPerson: number, fadeToCubemap: number): void {
  const d = deferredReflectionUniform.value
  d.x = intensity
  d.y = intensityFirstPerson
  fadeToCubemapValue = fadeToCubemap
}

/** fadeToCubemap: the level's cfxs Fade to Cubemap as last set (reference only, drawn nowhere). */
export function fadeToCubemap(): number { return fadeToCubemapValue }

function applyUncoveredFill(): void {
  deferredReflectionUniform.value.z = uncoveredFillState.mapNamesGlobalCube || !uncoveredFillState.fix ? 1 : 0
}

/**
 * setUncoveredFill: what fills the share no Cubemap Volume covers (1 - W) while the per-pixel
 * volumes are on. The game fills it with its global cube (28297e68 L2243-L2298; Library
 * reflection-probe-volumes.md section 2 step 5), so a level that names no global cube (Live Fire:
 * SOLVED.md "Sky cubemap", its Global Cubemap is empty) reflects nothing there (`false`, uniform z
 * 0). A level that names one keeps the material's own probe as the stand-in (`true`, z 1; INFERRED
 * stand-in: a native map's global cube is not drawn yet). Before 2026-12-05 every level took the
 * stand-in, so on Live Fire uncovered floors reflected a whole probe the game never shows there.
 * `window.__it3dProbeSpecFix = false` restores that live (one frame, no program change).
 */
export function setUncoveredFill(mapNamesGlobalCube: boolean): void {
  uncoveredFillState.mapNamesGlobalCube = mapNamesGlobalCube
  applyUncoveredFill()
}

/** uncoveredFillValue: the uniform's current fill (tests and checks). */
export function uncoveredFillValue(): number { return deferredReflectionUniform.value.z }

/** fillProbePlace sets slot `slot`'s level probe position (world), or none. */
export function fillProbePlace(slot: number, p: THREE.Vector3 | null): void {
  if (p) probePlacesUniform.value[slot].set(p.x, p.y, p.z, 1)
  else probePlacesUniform.value[slot].set(0, 0, 0, 0)
  touchArrayValue(probePlacesUniform.value)
}

/**
 * probeTableSlots: the tables' length, the programs' `PROBE_SLOTS` (and their cache key's count).
 * `Lighting` sizes it from the map alone (its level probes plus `PROBE_SPOTS` captured ones), so
 * a second film on the same map, with another capture count, compiles no map program again.
 */
export function probeTableSlots(): number {
  return probeTilesUniform.value.length
}
// The dev hook for a live script (`uProbeDebug.value`): like the other `__it3d*` hooks, set
// where the module loads.
// A live script that writes a table entry (`tiles`, `params`, `spots`, `places`) must also bump its
// version (`window.__it3dTouchArray(table.value)`), or the programs keep the old values
// (`arrayUniformCache3d`).
if (typeof window !== 'undefined') {
  window.__it3dProbeTables = probeTables()
  ;(window as unknown as { __it3dTouchArray?: (v: object) => void }).__it3dTouchArray = touchArrayValue
  // The live switch for the uncovered share (setUncoveredFill): false draws the old stand-in fill.
  if (!Object.getOwnPropertyDescriptor(window, '__it3dProbeSpecFix')?.get) {
    Object.defineProperty(window, '__it3dProbeSpecFix', {
      configurable: true,
      get: () => uncoveredFillState.fix,
      set: (v: unknown) => { uncoveredFillState.fix = v !== false; applyUncoveredFill() },
    })
  }
}

/**
 * Fragment uniform budget for the current program key, including any larger retained table.
 * Each slot has a tile, parameters and a place. Leave the existing allowance for other uniforms.
 */
export function probeFragmentVectors(slots: number): number {
  return 3 * Math.max(slots, probeTableSlots()) + PROBE_SPOTS + 64
}

// Only the uniform arrays grow. The atlas texture, tile indices and captured spots stay
// unchanged. A missing or insufficient budget falls back to the map's ordinary capacity.
const SHARED_PROBE_SLOTS = 112
export function probeTablePlan(levelCount: number, maxVectors: number, pad: boolean): { slots: number; levelLimit?: number } {
  const slots = levelCount + PROBE_SPOTS
  if (pad && slots <= SHARED_PROBE_SLOTS && probeFragmentVectors(SHARED_PROBE_SLOTS) <= maxVectors) {
    return { slots: SHARED_PROBE_SLOTS, levelLimit: levelCount }
  }
  return { slots }
}

/**
 * probeTablesSlots: grow the shared tables to at least `n` slots, keeping the entries
 * (shrinking is a no-op: a program compiled for a larger table would read past the shorter
 * array, and the next build's `PROBE_SLOTS` key rewrites that program). `Lighting
 * .buildProbeAtlas` calls it once per atlas; a recapture that re-copies a slot rewrites that
 * entry in place (same count).
 */
export function probeTablesSlots(n: number, used = n, levelLimit?: number): void {
  // Only level probes can have a place. Do not scan captured, spare or retained rows
  // in the padded variant. This uniform is also live when volume sampling is off.
  if (levelLimit !== undefined || boundedFaceSearch) {
    probeVolGridUniform.value[2].w = levelLimit ?? 0
    touchArrayValue(probeVolGridUniform.value)
  }
  boundedFaceSearch = levelLimit !== undefined
  while (probeTilesUniform.value.length < n) {
    probeTilesUniform.value.push(new THREE.Vector4())
    probeParamsUniform.value.push(new THREE.Vector4())
    probePlacesUniform.value.push(new THREE.Vector4())
  }
  // The original face search walks PROBE_SLOTS, including spare and retained entries.
  // New Vector4s have w = 1, and an older map can leave a real place here.
  for (let i = used; i < probeTableSlots(); i++) fillProbePlace(i, null)
  touchArrayValue(probeTilesUniform.value)
  touchArrayValue(probeParamsUniform.value)
  touchArrayValue(probePlacesUniform.value)
}

/**
 * fillProbeTables fills slot `slot` (the tile index) from the tile and its probe's values:
 * `uProbeTiles` = (tile x, tile y in pixels, 1/atlasWidth, 1/atlasHeight),
 * `uProbeParams` = (maxMip, intensity, level, redirect) — `maxMip` is log2 of the probe image's
 * height over 4 (8 for 1024, 6 for 256), `intensity` the volume's Intensity Scale for a level probe and 1
 * for a captured one, `level` 1 for a level probe (its cubes carry their own radiance) else 0:
 * exactly the values `Lighting.assignProbes` gives the materials of that probe.
 */
export function fillProbeTables(slot: number, tile: { x: number; y: number }, maxMip: number, intensity: number, level: boolean, atlasWidth: number, atlasHeight: number, redirect = false): void {
  probeTilesUniform.value[slot].set(tile.x, tile.y, 1 / atlasWidth, 1 / atlasHeight)
  // w: 1 sends a fragment on this slot to the nearest captured probe (a level probe that did not load).
  probeParamsUniform.value[slot].set(maxMip, intensity, level ? 1 : 0, redirect ? 1 : 0)
  touchArrayValue(probeTilesUniform.value)
  touchArrayValue(probeParamsUniform.value)
}

let spotsOverflowWarned = false

/**
 * fillProbeSpots fills the shared spots table from the capture spots: entry i = (spot i's
 * world x, y, z, the captured probe i's tile) — `Lighting.buildProbeAtlas` calls it once per
 * atlas build (a recapture keeps the spots and the tiles, so the table stays valid). Unused
 * entries stay far away (xyz = 1e9 each) with the first used entry's tile, so a fragment that
 * picks one always lands on a real probe. All `PROBE_SPOTS` entries are written: the shader's
 * loop is fixed at `PROBE_SPOTS`.
 */
export function fillProbeSpots(spots: readonly THREE.Vector3[], tileOf: (i: number) => number): void {
  if (spots.length > PROBE_SPOTS && !spotsOverflowWarned) {
    spotsOverflowWarned = true
    console.warn(`[probe-atlas] ${spots.length} capture spots over the spots table's ${PROBE_SPOTS}; the extra spots are not in the table`)
  }
  while (probeSpotsUniform.value.length < PROBE_SPOTS) probeSpotsUniform.value.push(new THREE.Vector4())
  const first = spots.length > 0 ? tileOf(0) : 0
  for (let i = 0; i < PROBE_SPOTS; i++) {
    const s = spots[i]
    if (s) probeSpotsUniform.value[i].set(s.x, s.y, s.z, tileOf(i))
    else probeSpotsUniform.value[i].set(1e9, 1e9, 1e9, first)
  }
  touchArrayValue(probeSpotsUniform.value)
}

/**
 * setProbeSlot stores `material`'s slot (its probe's tile index) in the per-material
 * `uProbeSlot` uniform, the `levelReflection` pattern (WeakMaps keyed by material).
 */
const probeSlots = new WeakMap<THREE.Material, THREE.IUniform<number>>()
export function setProbeSlot(material: THREE.Material, slot: number): void {
  let s = probeSlots.get(material)
  if (!s) { s = { value: 0 }; probeSlots.set(material, s) }
  s.value = slot
}

/** probeSlotOf: `material`'s `uProbeSlot` uniform (created on first read, 0 until `setProbeSlot`). */
export function probeSlotOf(material: THREE.Material): THREE.IUniform<number> {
  let s = probeSlots.get(material)
  if (!s) { s = { value: 0 }; probeSlots.set(material, s) }
  return s
}

/**
 * ProbeAtlas — the GL half. One render target holding every probe's PMREM image as a tile.
 * `write` copies one probe exactly (`texelFetch`, no filter, no flip); after the first tile it
 * verifies by reading four texels back from the atlas and comparing them to the source's at
 * the same offsets (the half-float bits must be equal). A failed verification fails the atlas:
 * nothing uses it and every material keeps its own probe.
 */
const COPY_VERTEX = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
void main() {
	vec2 p = vec2( float( ( gl_VertexID << 1 ) & 2 ), float( gl_VertexID & 2 ) );
	gl_Position = vec4( p * 2.0 - 1.0, 0.0, 1.0 );
}`
const COPY_FRAGMENT = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uSource;
uniform ivec2 uOffset;
// A raw GLSL3 shader gets no gl_FragColor define from three: the output is declared here.
layout( location = 0 ) out highp vec4 copyOut;
void main() {
	copyOut = texelFetch( uSource, ivec2( gl_FragCoord.xy ) - uOffset, 0 );
}`

/** probeCopyMaterial: the tile copy's material (one per atlas; they share one program by key). */
function probeCopyMaterial(): THREE.RawShaderMaterial {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: COPY_VERTEX,
    fragmentShader: COPY_FRAGMENT,
    uniforms: { uSource: { value: null }, uOffset: { value: new THREE.Vector2() } },
    depthTest: false,
    depthWrite: false,
  })
}

const prewarmedCopy = new WeakMap<THREE.WebGLRenderer, THREE.Mesh>()

/**
 * prewarmProbeCopy starts the tile copy's program linking at the session's start (off the main
 * thread, KHR_parallel_shader_compile), on a material kept for the session so the program stays in
 * three's cache: the first atlas of a session linked it inside its first copy, 1.5 s on Live Fire's
 * cold open (2026-12-01, during the map's probe capture). Once per renderer.
 */
export function prewarmProbeCopy(renderer: THREE.WebGLRenderer): void {
  if (prewarmedCopy.has(renderer)) return
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), probeCopyMaterial())
  mesh.geometry.setDrawRange(0, 3)
  mesh.frustumCulled = false
  prewarmedCopy.set(renderer, mesh)
  renderer.compile(mesh, new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1))
}

export class ProbeAtlas {
  readonly target: THREE.WebGLRenderTarget
  readonly width: number
  readonly height: number
  readonly tiles: { x: number; y: number; width: number; height: number; maxMip: number }[]
  failed = false
  verified = false
  /** The probe textures copied in, in the order of `tiles` (recapture re-copies these slots). */
  readonly sources: (THREE.Texture | null)[] = []
  private readonly copyMaterial: THREE.RawShaderMaterial
  private readonly copyMesh: THREE.Mesh
  private unverifiedLogged = false
  /** The first tile's copy has been checked (verified, failed, or unverifiable): once per atlas. */
  private checked = false
  private verify: { x: number; y: number }[] = []

  /** The first row of the data rows (`writeData`: the volume records and grid), below the tiles. */
  readonly dataRow: number
  /** The data rows' count (0: none reserved). */
  readonly dataRows: number

  private constructor(renderer: THREE.WebGLRenderer, sizes: { width: number; height: number }[], colorspace: string, dataTexels = 0) {
    const packed = packProbeTiles(sizes, renderer.capabilities.maxTextureSize)
    if (!packed) throw new Error('does not fit')
    this.width = packed.width
    // The data rows go under the tiles; the height keeps clear of 4 x 2^n (`packProbeTiles`).
    this.dataRow = packed.height
    this.dataRows = dataTexels > 0 ? Math.ceil(dataTexels / packed.width) : 0
    let height = packed.height + this.dataRows
    if (this.dataRows > 0 && (height & (height - 1)) === 0 && (height / 4 & (height / 4 - 1)) === 0) height++
    if (height > renderer.capabilities.maxTextureSize) throw new Error('does not fit')
    this.height = height
    this.tiles = packed.tiles.map(t => ({ ...t, maxMip: Math.round(Math.log2(t.height / 4)) }))
    this.target = new THREE.WebGLRenderTarget(packed.width, this.height, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      magFilter: THREE.LinearFilter,
      minFilter: THREE.LinearFilter,
      generateMipmaps: false,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: false,
      stencilBuffer: false,
    })
    // The mapping MUST be CubeUVReflectionMapping: `WebGLCubeUVMaps` passes such a texture
    // through unchanged, and `WebGLPrograms` reads the cache key's `envMapCubeUVHeight` from
    // `envMap.image.height` only for that mapping.
    this.target.texture.mapping = THREE.CubeUVReflectionMapping
    this.target.texture.colorSpace = colorspace
    this.copyMaterial = probeCopyMaterial()
    // A BufferGeometry with no position attribute draws `drawRange.count` vertices (Infinity by
    // default, which three refuses): the range and the culling are set, not left to the defaults.
    this.copyMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.copyMaterial)
    this.copyMesh.geometry.setDrawRange(0, 3)
    this.copyMesh.frustumCulled = false
  }

  /**
   * build allocates the atlas and copies every probe in; null when the probes are not all
   * CubeUV textures with a valid image, when `window.__it3dProbeAtlas === false`, when the
   * rewritten chunk does not match this three, when the tiles do not fit, or when the shared
   * tables would not fit the renderer's fragment uniforms (each logs once). The caller keeps
   * the originals.
   */
  static build(renderer: THREE.WebGLRenderer, probes: readonly THREE.Texture[], dataTexels = 0, slots = probes.length): ProbeAtlas | null {
    // A build that does not happen must not leave the previous match's stats behind.
    if (typeof window !== 'undefined') delete window.__it3dProbeAtlasStats
    if (typeof window !== 'undefined' && window.__it3dProbeAtlas === false) return null
    // Without the rewritten chunk no shader could read a tile: never bind the atlas.
    if (atlasReflectionChunk === null) return null
    // The tables are vec4 arrays of the retained capacity (plus the fixed spots table); WebGL2
    // guarantees only 224 fragment uniform vectors, and the grafted programs already take a
    // share (the baked light, the lamp grid, the rows): check headroom before committing to
    // the atlas.
    const maxFragmentUniforms = renderer.capabilities.maxFragmentUniforms
    if (probeFragmentVectors(Math.max(probes.length, slots)) > maxFragmentUniforms) {
      console.warn('[probe-atlas] too many probes for the uniform tables; the map keeps its own probe textures')
      return null
    }
    const colorspace = probes[0]?.colorSpace ?? THREE.NoColorSpace
    let atlas: ProbeAtlas
    try {
      atlas = new ProbeAtlas(renderer, probes.map(p => ({ width: (p.image as { width: number }).width, height: (p.image as { height: number }).height })), colorspace, dataTexels)
    } catch {
      console.warn('[probe-atlas] the probes do not fit one atlas; the map keeps its own probe textures')
      return null
    }
    if (typeof window !== 'undefined') {
      window.__it3dProbeAtlasStats = { tiles: probes.length, width: atlas.width, height: atlas.height, bytes: atlas.width * atlas.height * 8, slots: probes.length, failed: false, verified: false }
    }
    // One clear after allocation: the unused corners stay zero. The renderer's clear color and
    // target are the app's: both are restored.
    const previousTarget = renderer.getRenderTarget()
    const previousClear = renderer.getClearColor(new THREE.Color())
    const previousAlpha = renderer.getClearAlpha()
    renderer.setRenderTarget(atlas.target)
    renderer.setClearColor(0x000000, 0)
    renderer.clear()
    renderer.setClearColor(previousClear, previousAlpha)
    renderer.setRenderTarget(previousTarget)
    probes.forEach((probe, i) => atlas.write(renderer, i, probe))
    if (typeof window !== 'undefined') window.__it3dProbeAtlasStats!.verified = atlas.verified
    if (atlas.failed && typeof window !== 'undefined') window.__it3dProbeAtlasStats!.failed = true
    return atlas
  }

  /**
   * write copies `source` (the probe PMREM image) into tile `tileIndex` exactly: the target's
   * viewport is the tile rect, a fullscreen triangle fetches the source's texel under
   * `gl_FragCoord` (no depth, no blending, no y flip). The renderer's target, active cube face
   * and autoClear are saved and restored. After the first tile the copy is verified: the GL
   * error is drained before and checked after, and four texels are read back from the atlas
   * (`readRenderTargetPixels` needs a target, so the probe texture is not read back through it:
   * the atlas texels must equal the source texels at the same offsets, and they do, since the
   * copy is a `texelFetch`).
   */
  write(renderer: THREE.WebGLRenderer, tileIndex: number, source: THREE.Texture): void {
    const tile = this.tiles[tileIndex]
    if (!tile) return
    this.sources[tileIndex] = source
    if (this.failed) return
    if (!this.verify.length) {
      const left = Math.max(1, Math.min(tile.width, 2))
      const top = Math.max(1, Math.min(tile.height, 2))
      const right = Math.max(left + 1, tile.width - 1)
      const bottom = Math.max(top + 1, tile.height - 1)
      this.verify = [
        { x: tile.x + left, y: tile.y + top },
        { x: tile.x + right, y: tile.y + top },
        { x: tile.x + left, y: tile.y + bottom },
        { x: tile.x + right, y: tile.y + bottom },
      ]
    }
    const previous = renderer.getRenderTarget()
    const previousAutoClear = renderer.autoClear
    const { width, height } = source.image as { width: number; height: number }
    const target = this.target
    // The viewport comes from `renderTarget.viewport` (r170 `setRenderTarget`), not from
    // `renderer.setViewport`: the copy is drawn into the tile rect only.
    target.viewport.set(tile.x, tile.y, width, height)
    // The active cube face rides the second argument of `setRenderTarget`; it is saved and
    // restored with the target.
    const previousCubeFace = previous ? renderer.getActiveCubeFace() : 0
    renderer.setRenderTarget(target, previousCubeFace)
    renderer.autoClear = false
    this.copyMaterial.uniforms.uSource.value = source
    ;(this.copyMaterial.uniforms.uOffset.value as THREE.Vector2).set(tile.x, tile.y)
    // Before the copy that is verified: a pending error is not this copy's.
    if (!this.checked) { const gl = renderer.getContext(); while (gl.getError()) { /* drain */ } }
    try {
      renderer.render(this.copyMesh, new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1))
    } finally {
      renderer.autoClear = previousAutoClear
      renderer.setRenderTarget(previous, previous ? previousCubeFace : 0)
    }
    if (!this.checked) this.verifyTile(renderer, tile, source)
  }

  /**
   * writeData copies `halves` (RGBA half floats, row-major from the first data texel, at most the
   * reserved rows) into the data rows with the tile copy (`texelFetch`, exact bits). False when no
   * rows were reserved, the data does not fit, or the atlas failed.
   */
  writeData(renderer: THREE.WebGLRenderer, halves: Uint16Array): boolean {
    if (this.failed || this.dataRows === 0 || halves.length > this.width * this.dataRows * 4) return false
    const padded = new Uint16Array(this.width * this.dataRows * 4)
    padded.set(halves)
    const source = new THREE.DataTexture(padded, this.width, this.dataRows, THREE.RGBAFormat, THREE.HalfFloatType)
    source.minFilter = source.magFilter = THREE.NearestFilter
    source.generateMipmaps = false
    source.needsUpdate = true
    const previous = renderer.getRenderTarget()
    const previousAutoClear = renderer.autoClear
    const previousCubeFace = previous ? renderer.getActiveCubeFace() : 0
    this.target.viewport.set(0, this.dataRow, this.width, this.dataRows)
    renderer.setRenderTarget(this.target, previousCubeFace)
    renderer.autoClear = false
    this.copyMaterial.uniforms.uSource.value = source
    ;(this.copyMaterial.uniforms.uOffset.value as THREE.Vector2).set(0, this.dataRow)
    try {
      renderer.render(this.copyMesh, new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1))
    } finally {
      renderer.autoClear = previousAutoClear
      renderer.setRenderTarget(previous, previous ? previousCubeFace : 0)
      this.copyMaterial.uniforms.uSource.value = null
      source.dispose()
    }
    return true
  }

  private verifyTile(renderer: THREE.WebGLRenderer, tile: { x: number; y: number; width: number; height: number }, source: THREE.Texture): void {
    if (this.checked) return
    this.checked = true
    const gl = renderer.getContext() as WebGL2RenderingContext
    const error = gl.getError()
    if (error !== 0) {
      this.fail(`tile copy left a GL error (${error})`)
      return
    }
    // The atlas texels under the tile must equal the source's at the same offsets (the copy is a
    // `texelFetch`). Both sides are read the same way: each texture attached to a scratch
    // framebuffer and read as RGBA/FLOAT (the read WebGL2 guarantees for a float color buffer),
    // so the comparison is exact. Raw GL calls bypass three's state cache: it is reset after.
    const atlasTex = (renderer.properties.get(this.target.texture) as { __webglTexture?: WebGLTexture }).__webglTexture
    const sourceTex = (renderer.properties.get(source) as { __webglTexture?: WebGLTexture }).__webglTexture
    if (!atlasTex || !sourceTex) { this.unverified(); return }
    const fbo = gl.createFramebuffer()
    const a = new Float32Array(4)
    const b = new Float32Array(4)
    let mismatch: string | null = null
    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      for (const p of this.verify) {
        const sx = p.x - tile.x
        const sy = p.y - tile.y
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sourceTex, 0)
        gl.readPixels(sx, sy, 1, 1, gl.RGBA, gl.FLOAT, b)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, atlasTex, 0)
        gl.readPixels(p.x, p.y, 1, 1, gl.RGBA, gl.FLOAT, a)
        if (gl.getError() !== 0) { mismatch = 'unsupported'; break }
        for (let i = 0; i < 4; i++) if (a[i] !== b[i]) mismatch = `tile texel (${sx},${sy}) differs from the probe (${a.join(',')} vs ${b.join(',')})`
        if (mismatch) break
      }
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.deleteFramebuffer(fbo)
      renderer.resetState()
    }
    if (mismatch === 'unsupported') { this.unverified(); return }
    if (mismatch) { this.fail(mismatch); return }
    this.verified = true
  }

  private unverified(): void {
    if (this.unverifiedLogged) return
    this.unverifiedLogged = true
    console.warn('[probe-atlas] copy unverified (readback unsupported); the atlas is used without proof')
  }

  private fail(message: string): void {
    if (this.failed) return
    this.failed = true
    console.warn(`[probe-atlas] ${message}; the map keeps its own probe textures`)
  }

  dispose(): void {
    this.copyMaterial.dispose()
    this.copyMesh.geometry.dispose()
    this.target.dispose()
  }
}
