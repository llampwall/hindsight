// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * lampShadows3d.ts — static shadow maps for the Forge spot lights that ask for them, drawn once at
 * load into tiles of the lamp atlas (clusteredLights `appendLampData` reserves them) and read by
 * the lamp loop through the same frustum as the lamp's gobo (`lampFrustumUv`).
 *
 * THE CAMERA is the game's spot shadow camera (0x1405dd814, the investigator's trace, relayed
 * 2026-12-05): at the light, looking along its forward (a Forge light's object -Up), up its own up
 * axis (the object's +Forward), perspective with the outer cone as the FULL field of view, aspect
 * 1; near the light's Shadow Start Distance (.23), or range / 100 when that is 0, far the light
 * tag's Shadow Far Clip Plane or, when that is 0, the light's range. three's SpotLightShadow builds exactly that camera (fov = 2 x angle, aspect
 * from the square map, far = distance, near from its camera, `lookAt` with the camera's `up`), so
 * the depth is drawn by three's own shadow pass (the stock one ShadowSplit keeps), over the map's
 * roots with the sun's caster set (castShadow, the shadow proxy layer, each caster's depth twin).
 *
 * A spot light that is never added to the scene: no lit program sees it, so the lit programs stay
 * one program; the shadow is a branch on the lamp record (its sixth texel).
 *
 * THE TILE holds three's window depth (0..1, unpacked from its RGBA8 packing) in the red channel.
 * three's camera is right-handed and looks down its -Z; the lamp frustum's uv (and the game's, D3D
 * left-handed) runs the other way across, and image rows go top to bottom: a render pixel (px, py)
 * (rows bottom up) lands at uv texel (side-1-py, side-1-px), a half turn (`tileTexelOfPixel`).
 */
import * as THREE from 'three'

import type { PlacedLight } from './placedLights'

/**
 * The selection cut: a Forge spot light casts a static shadow here only at this Brightness or
 * above. No game data sets it (the game shadows every light that asks, within its shadow budget);
 * the owner decides how far to widen it. Solitude (census, 2026-12-05): 35 active spots ask for
 * static shadows, 2 at 1000 (lights 12 and 15), 18 at 10 or more.
 */
export const FORGE_SHADOW_MIN_BRIGHTNESS = 1000

/**
 * A Forge spot's shadow near plane when its Shadow Start Distance (.23 m_shadowStart) is 0 or
 * absent: range / 100. The Forge branch copies .23 into the runtime slot the tag's Shadow Near Clip
 * Plane fills for native lights (0x1422b90cd), so the tag's 0.1 is never used for a Forge light,
 * and the projection builder 0x1405dc744 takes far / 100 when that slot is 0 (Library
 * forge-light-bag.md, "Spot shadows", aaf54e36). Its far is the range (Shadow Far Clip +0x188 is 0).
 */
export const FORGE_SHADOW_NEAR_OF_RANGE = 1 / 100

/** The Forge light tag's Static Shadow Resolution (+0x14A, 512): each tile's side. */
export const FORGE_STATIC_SHADOW_RESOLUTION = 512

/**
 * The Forge light tag's Shadow Filter Width (+0x1B8, 3): the radius of the game's static shadow
 * filter in static-atlas texels (shadowFilterScale = W / atlas size, 0x1407096e6; the quality
 * scaler 0x1404b380c INFERRED 1). A tile halved to fit keeps the game's radius in tile uv
 * (W / FORGE_STATIC_SHADOW_RESOLUTION).
 */
export const FORGE_SHADOW_FILTER_WIDTH = 3

/**
 * The comparison bias: the Forge light tag's Shadow Bias Offset (+0x1B4) is 0, subtracted from the
 * projected depth (036dcaa0 L9784). No raster depth bias of the game's shadow draw is traced (INFERRED none).
 */
export const LAMP_SHADOW_BIAS = 0

/**
 * The Forge light tag's Camera Distance Static Shadow + Gobo Fade Start / End (+0x15C / +0x160, 35
 * / 45): 0x1405dd814 computes staticShadowGoboFading = sat((d - 35) / (45 - 35)) and the shaders
 * apply lerp(term, 1, fading) to the static shadow and the gobo. d is the light object's +0x4C4,
 * INFERRED the camera-to-light distance; the scaler 0x1404f3958 INFERRED 1.
 */
export const FORGE_STATIC_GOBO_FADE: readonly [number, number] = [35, 45]

/**
 * The game's static shadow filter (036dcaa0 L9800-9849): six SampleCmpLevelZero taps on this disc,
 * rotated per pixel by pi x frac(cos(dot(pixel, (23.1407, 2.6651))) x 12345.6789 + frame x 0.618034),
 * scaled by shadowFilterScale, averaged. The frame term is left out here (no temporal filter to
 * average it; INFERRED harmless), and each tap compares the four nearest texels bilinearly, a
 * linear comparison sampler (INFERRED: the sampler's filter is not read).
 */
export const LAMP_SHADOW_DISC: readonly (readonly [number, number])[] = [
  [0, 1], [0.573, 0.331], [0.433, -0.25], [0, -0.901], [-0.685, -0.395], [-0.217, 0.125],
]

/** shadowNearFar: the shadow camera's near (Shadow Start Distance, else range / 100) and far (the range). */
export function shadowNearFar(lamp: PlacedLight): [number, number] {
  const far = Math.max(lamp.range, 1e-3)
  const start = lamp.shadowStart ?? 0
  const near = start > 0 ? start : far * FORGE_SHADOW_NEAR_OF_RANGE
  // A start at or past the range would leave the camera no depth (a guard, not game data).
  return [Math.min(near, far * 0.5), far]
}

/** staticGoboFade: the fading (0 full shadow and gobo, 1 none) at camera-to-light distance `d`. */
export function staticGoboFade(d: number): number {
  const [start, end] = FORGE_STATIC_GOBO_FADE
  return Math.min(Math.max((d - start) / (end - start), 0), 1)
}

/**
 * The dynamic shadow's camera-distance fade, game units: dynamic-object shadows are full within 10
 * u of the camera and gone past 15 u (Library forge-light-bag.md section 4, CONFIRMED). Unreachable
 * for a tile today: a dynamic-only native spot gets no tile (`castsLampShadow`: its switch is the
 * dynamic-object shadow, which the viewer does not draw). Kept for object shadows if they come.
 */
export const DYNAMIC_SHADOW_FADE: readonly [number, number] = [10, 15]

/** dynamicShadowFade: the fading (0 full shadow, 1 none) at camera-to-light distance `d`. */
export function dynamicShadowFade(d: number): number {
  const [start, end] = DYNAMIC_SHADOW_FADE
  return Math.min(Math.max((d - start) / (end - start), 0), 1)
}

/** usesDynamicShadowFade: a native spot whose only shadow switch is the dynamic one. */
export function usesDynamicShadowFade(lamp: PlacedLight): boolean {
  return !lamp.forge && lamp.staticShadows !== true && lamp.dynamicShadows === true
}

/** lampShadowFade: the fading of a lamp's shadow at camera-to-light distance `d` (static 35..45, dynamic-only 10..15). */
export function lampShadowFade(lamp: PlacedLight, d: number): number {
  return usesDynamicShadowFade(lamp) ? dynamicShadowFade(d) : staticGoboFade(d)
}

/**
 * castsLampShadow: a spot with a usable cone whose light asks for a shadow. A Forge light: a
 * switched-on spot asking for static shadows, at the Forge-only selection cut
 * (FORGE_SHADOW_MIN_BRIGHTNESS). A native light: its record's STATIC shadow switch (+0x158, himap
 * lumieres.go), with no energy cut (the light tag's quality-mask gate is not applied: the export
 * carries the raw switches).
 *
 * The dynamic switch (+0x159) is NOT a geometry shadow: it is the dynamic-OBJECT shadow, gated by
 * the engine setting RenderDOShadow (global 0x144cf5a58, "Turns on or off dynamic objects' shadow",
 * read at 0x1404aa0ac..0x1404aa0e5), drawn into its own atlas "for dynamic geometry" that only
 * bipeds, vehicles and crates cast into (Library Q-lampspec follow-up, CONFIRMED). The viewer draws
 * no object shadows for lamps, so a dynamic-only native lamp casts nothing here: on Y its tile of the
 * level's depth darkened the Old Town Bar floor (Streets #153) the game leaves lit.
 */
export function castsLampShadow(lamp: PlacedLight): boolean {
  if (lamp.kind !== 'spot' || !(lamp.cone[1] > 0 && lamp.cone[1] < 180)) return false
  if (lamp.forge) return lamp.staticShadows === true && lamp.energy >= FORGE_SHADOW_MIN_BRIGHTNESS
  return lamp.staticShadows === true
}

/**
 * shadowLampOrder: the indices of the lamps that cast a shadow, in the map's own order
 * (independent of the camera); the dynamic-only partition is empty since a dynamic-only native lamp
 * casts nothing (`castsLampShadow`). The atlas keeps the head of this list
 * when it cannot hold every tile (no game rule for the drop is decoded).
 */
export function shadowLampOrder(lamps: readonly PlacedLight[]): number[] {
  const cast = lamps.flatMap((lamp, i) => (castsLampShadow(lamp) ? [i] : []))
  return [...cast.filter((i) => !usesDynamicShadowFade(lamps[i])), ...cast.filter((i) => usesDynamicShadowFade(lamps[i]))]
}

/** The lamp's frustum basis: forward, right and up as the shader builds them (`lampFrustumUv`). */
function frustumBasis(lamp: PlacedLight): { fwd: THREE.Vector3; right: THREE.Vector3; up: THREE.Vector3 } {
  const fwd = lamp.direction.clone().normalize()
  const ref = lamp.up ? lamp.up.clone() : Math.abs(fwd.y) < 0.99 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)
  const right = new THREE.Vector3().crossVectors(ref, fwd).normalize()
  const up = new THREE.Vector3().crossVectors(fwd, right)
  return { fwd, right, up }
}

/**
 * lampFrustumUv: the CPU mirror of the shader's lampFrustumUv, the uv (0..1, rows top to bottom)
 * and the distance along the forward of a world point (three's frame); null behind the lamp.
 */
export function lampFrustumUv(lamp: PlacedLight, point: THREE.Vector3): { uv: [number, number]; z: number } | null {
  const { fwd, right, up } = frustumBasis(lamp)
  const delta = point.clone().sub(lamp.position)
  const z = delta.dot(fwd)
  if (z <= 1e-4) return null
  const half = THREE.MathUtils.degToRad(Math.min(lamp.cone[1], 179.9) / 2)
  const span = Math.max(z * Math.tan(half), 1e-4)
  return { uv: [0.5 + (0.5 * delta.dot(right)) / span, 0.5 - (0.5 * delta.dot(up)) / span], z }
}

/**
 * configureShadowSpot: a three spot light whose shadow camera is the lamp's (see the header). Its
 * matrices are updated here; it is never added to a scene.
 */
export function configureShadowSpot(spot: THREE.SpotLight, lamp: PlacedLight, side = FORGE_STATIC_SHADOW_RESOLUTION): THREE.SpotLight {
  const [near, far] = shadowNearFar(lamp)
  const { fwd, up } = frustumBasis(lamp)
  spot.castShadow = true
  spot.angle = THREE.MathUtils.degToRad(Math.min(lamp.cone[1], 179.9) / 2)
  spot.distance = far
  spot.position.copy(lamp.position)
  spot.target.position.copy(lamp.position).add(fwd)
  spot.shadow.mapSize.set(side, side)
  spot.shadow.focus = 1
  spot.shadow.camera.near = near
  spot.shadow.camera.up.copy(up)
  spot.updateMatrixWorld(true)
  spot.target.updateMatrixWorld(true)
  spot.shadow.updateMatrices(spot)
  return spot
}

/**
 * windowDepth: the 0..1 depth three's perspective shadow camera writes for a point `z` along its
 * forward, the CPU mirror of the shader's comparison depth (sampleLampShadow, before its bias).
 */
export function windowDepth(z: number, near: number, far: number): number {
  return 0.5 * ((far + near) / (far - near) - (2 * far * near) / ((far - near) * z)) + 0.5
}

/** tileTexelOfPixel: where a render pixel (px, py; rows bottom up) lands in the uv tile (rows top down). */
export function tileTexelOfPixel(px: number, py: number, side: number): number {
  return (side - 1 - py) * side + (side - 1 - px)
}

/** unpackRGBAToDepth: three's r170 `unpackRGBAToDepth` (packing.glsl) on four bytes. */
export function unpackRGBAToDepth(r: number, g: number, b: number, a: number): number {
  const down = 255 / 256
  return (r / 255) * down + ((g / 255) * down) / 256 + ((b / 255) * down) / 65536 + a / 255 / 16777216
}

/** One shadowed lamp's tile in the lamp atlas (`appendLampData`). */
/**
 * packShadowNeighbors: each texel of the tile at `offset` (`side` square, in tile uv order: texel y * side + x)
 * keeps its depth in r and takes its +x, +y and +x+y neighbours' r in g, b and a, clamped at the tile's last
 * column and row as the shader's `p1 = min(p0 + 1, side - 1)` is, so a tap reads its four depths in one fetch
 * (clusteredLightShader lampShadowTap, `lampShadowPacked`; Codex, Round 6). r is unchanged (the fog's
 * fogLampShadow reads it). Run after the tile's r is final, in place.
 */
export function packShadowNeighbors(data: Float32Array, offset: number, side: number): void {
  if ((offset + side * side) * 4 > data.length) return
  for (let y = 0; y < side; y++) {
    const y1 = Math.min(y + 1, side - 1)
    for (let x = 0; x < side; x++) {
      const x1 = Math.min(x + 1, side - 1)
      const o = (offset + y * side + x) * 4
      data[o + 1] = data[(offset + y * side + x1) * 4]
      data[o + 2] = data[(offset + y1 * side + x) * 4]
      data[o + 3] = data[(offset + y1 * side + x1) * 4]
    }
  }
}

export interface LampShadowTile {
  lamp: number
  /** The tile's first texel in the atlas, and its side. */
  offset: number
  side: number
}

type ShadowRender = (lights: THREE.Light[], scene: THREE.Object3D, camera: THREE.Camera) => void

/**
 * insideRender runs `run` inside a `renderer.render` call of an empty scene (its `onAfterRender`),
 * drawing nothing to the current target. three's stock shadow pass may only run there: every draw
 * it makes goes through `setProgram`, which reads the render state that only `render` sets (r170
 * WebGLRenderer.js:1816 `currentRenderState.state.lights`, null outside a render, :1303). Called
 * from load code, the pass threw a TypeError at its first caster, which aborted the variant attach
 * after its layer was in the scene (Solitude, 2026-12-04: no `variant:attach:light` and nothing
 * after it in the load log, the Forge layer drawn without its baked light). The shadow map's own
 * update is held off for that render (the sun's split pass is not run by it); autoClear, the shadow
 * map's flags and any error of `run` are handed back as they were.
 */
export function insideRender(renderer: THREE.WebGLRenderer, camera: THREE.Camera, run: () => void): boolean {
  const host = new THREE.Scene()
  const shadowMap = renderer.shadowMap
  const { autoUpdate, needsUpdate } = shadowMap
  const autoClear = renderer.autoClear
  let ran = false
  let failure: { error: unknown } | null = null
  host.onAfterRender = () => {
    ran = true
    try { run() } catch (error) { failure = { error } }
  }
  shadowMap.autoUpdate = false
  shadowMap.needsUpdate = false
  renderer.autoClear = false
  try {
    renderer.render(host, camera)
  } finally {
    shadowMap.autoUpdate = autoUpdate
    shadowMap.needsUpdate = needsUpdate
    renderer.autoClear = autoClear
  }
  if (failure) throw (failure as { error: unknown }).error
  return ran
}

/**
 * renderLampShadows draws each tile's depth with three's stock shadow pass (`stock`) over `roots`
 * (the map's static roots, one pass each, the nearest depth kept), reads it back and writes it
 * into the atlas texture's data (red channel), then flags the texture for upload. The pass runs
 * inside a render (`insideRender`). Runs at load, where the map's casters are set
 * (`ReplayScene3d`); nothing per frame. `layers`: the layers the sun's shadow pass sees (its view
 * camera plus the shadow proxy layer). Returns the tiles drawn (0 when the context is lost).
 */
export function renderLampShadows(
  renderer: THREE.WebGLRenderer,
  stock: ShadowRender,
  roots: readonly THREE.Object3D[],
  lamps: readonly PlacedLight[],
  tiles: readonly LampShadowTile[],
  atlas: THREE.DataTexture,
  layers: THREE.Layers,
): number {
  const data = atlas.image.data as unknown
  if (!(data instanceof Float32Array) || !tiles.length || !roots.length) return 0
  const shadowMap = renderer.shadowMap
  const pending = shadowMap.needsUpdate
  const view = new THREE.Camera()
  view.layers.mask = layers.mask
  // The casters' world matrices as the next frame will have them (a root just added to the scene
  // has not been through a render yet).
  for (const root of roots) root.updateMatrixWorld()
  let drawn = 0
  try {
    insideRender(renderer, view, () => {
      for (const tile of tiles) {
        const lamp = lamps[tile.lamp]
        if (!lamp) continue
        const spot = configureShadowSpot(new THREE.SpotLight(), lamp, tile.side)
        const nearest = new Float32Array(tile.side * tile.side).fill(1)
        const bytes = new Uint8Array(tile.side * tile.side * 4)
        try {
          for (const root of roots) {
            shadowMap.needsUpdate = true
            stock([spot], root, view)
            const target = spot.shadow.map
            if (!target) continue
            renderer.readRenderTargetPixels(target, 0, 0, tile.side, tile.side, bytes)
            for (let i = 0; i < nearest.length; i++) {
              const d = unpackRGBAToDepth(bytes[i * 4], bytes[i * 4 + 1], bytes[i * 4 + 2], bytes[i * 4 + 3])
              if (d < nearest[i]) nearest[i] = d
            }
          }
        } finally {
          spot.shadow.dispose()
        }
        for (let py = 0; py < tile.side; py++) {
          for (let px = 0; px < tile.side; px++) {
            const t = tile.offset + tileTexelOfPixel(px, py, tile.side)
            if (t >= 0 && t * 4 < data.length) data[t * 4] = nearest[py * tile.side + px]
          }
        }
        packShadowNeighbors(data, tile.offset, tile.side)
        drawn++
      }
    })
  } finally {
    shadowMap.needsUpdate = pending
    if (drawn > 0) atlas.needsUpdate = true
  }
  return drawn
}
