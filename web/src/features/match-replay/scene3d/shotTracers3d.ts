// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shotTracers3d: a shot effect's tracer parts (`trac`, `weapons.ShotTracer`): the S7's smoke trail,
 * its projectile 0000a468's attachment effe 5c5324ed, trac 5bd7f9a7 (bitmap 8ca5c40d, a 256x32
 * tile of grey wisps). The record is read (infinite-library tracer.go): profile size 0.1 wu, color
 * white, intensity 1, length 1 wu, each profile living 1.5 s with a cubic alpha fade.
 *
 * How the engine draws a tracer is NOT decoded (no shader, no exe trace). FILL, INFERRED from the
 * record's field names (profile lifespan, profile density, origin fade): the profiles are laid along
 * the projectile's path as it passes, each living `profileLifespan` seconds from then, drawn as one
 * camera-facing ribbon `profileSize` wide, the bitmap tiled along it every `length` world units,
 * its alpha `profileAlpha` over each profile's normalized age (engine input 0), its color
 * `profileColor` x `profileIntensity`. The camera range, the origin and edge fades and the profile
 * offset, rotation and self acceleration are not applied.
 *
 * Blend (CONFIRMED, fix/s7-tracer): the record's alpha blend mode byte +0x1bc (Z-15 trac.xml; its
 * postprocess definition +0x54 agrees) is 3, `alpha_blend`, on both of 5bd7f9a7's tracers: straight
 * alpha over the scene, not added. The runtime byte the export read before was 0 on every tracer.
 *
 * Inputs (Z-15 trac.xml enum): 0 profile age, 1 profile position, 2 profile random, 7 game time,
 * 11 tracer speed, 12 tracer length, 13 system age, 14 camera distance. `profileAlpha` is input 0
 * ranged by input 1 (position), `profileAlpha2` input 0 ranged by input 2 (random); both are read at
 * range input 0 here and alpha2 is not applied: BLOCKED, the vertex program f46f7843/05aeb4fa
 * evaluates them on the GPU from a per-profile state buffer (`tracerStateBufferIndex`,
 * `cbTracerParametersConstants`) and how it combines them, and which end position 0 is, is not
 * traced. `uv tiling` (0.1, 1), `uv scrolling` (-0.1, 0) and `profile black point` 0.2 are read by
 * that program too and not applied for the same reason.
 *
 * One ribbon program for every tracer: a keeper mesh links it at construction (as `Contrails`), so a
 * first S7 shot draws without a late link.
 */
import * as THREE from 'three'
import { compileLate } from './compileReady3d'
import type { EffectFiles } from './particleDraw3d'
import { drawOnce } from './singlePass3d'
import { markLive } from './liveUpload3d'
import { colorPropertyAt, propertyAt } from './weaponIdleEffects3dModel'
import type { IdleTexture, ParticleFunction } from './weaponIdleEffects3dModel'

/** A tracer part of a shot effect (`weapons.ShotTracer`). */
export interface ShotTracer {
  event: number
  delay: [number, number]
  duration: [number, number]
  location?: string
  originFadeRange: number
  originFadeCutoff: number
  edgeFadeRange: number
  edgeFadeCutoff: number
  functions: Record<string, ParticleFunction>
  texture?: IdleTexture
  alphaBlend: number
}

/** Profiles a ribbon is drawn with, tail to head. */
const RIBBON_STEPS = 48

/** A function's value at constant inputs but input 0 (the profile's normalized age). */
function tracerValue(t: ShotTracer, name: string, age01: number, fallback: number): number {
  const f = t.functions[name]
  return f ? propertyAt(f, (k) => (k === 0 ? age01 : 0)) : fallback
}

/** tracerLifespan: how long one profile of `t` lives (seconds); 0 without the function. */
export function tracerLifespan(t: ShotTracer): number {
  return Math.max(0, tracerValue(t, 'profileLifespan', 0, 0))
}

/**
 * tracerSpan: the part of a flight of `length` units at `speed` units a second still drawn `age`
 * seconds after the shot, as distances from the muzzle (the FILL above: a profile laid at distance s
 * at s / speed lives `life` seconds); null when nothing is.
 */
export function tracerSpan(length: number, speed: number, age: number, life: number): { tail: number; head: number } | null {
  if (!(speed > 0) || !(life > 0) || age < 0) return null
  const head = Math.min(length, age * speed)
  const tail = Math.max(0, (age - life) * speed)
  return head > tail ? { tail, head } : null
}

const VERTEX = /* glsl */ `
attribute vec3 aDir;
attribute vec3 aSeg;
varying vec2 vUv;
varying float vAlpha;
void main() {
  vec3 c = (modelMatrix * vec4(position, 1.0)).xyz;
  vec3 d = mat3(modelMatrix) * aDir;
  float dl = length(d);
  d = dl > 1e-6 ? d / dl : vec3(1.0, 0.0, 0.0);
  vec3 e = c - cameraPosition;
  float el = max(length(e), 1e-4);
  vec3 sv = cross(d, e);
  float sl = length(sv);
  // Seen along its own line (the shooter's eye, the S7's scope) the ribbon is edge-on: no width and
  // no alpha. normalize(cross) there was a NaN that the exposure meter kept (the view went black).
  vec3 side = sl > 1e-6 * el ? sv / sl : vec3(0.0);
  float edge = clamp(sl / el / 0.02, 0.0, 1.0);
  vec3 p = c + side * (aSeg.y * aSeg.x);
  vUv = vec2(aSeg.z, aSeg.y + 0.5);
  vAlpha = uv.x * edge;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`

const FRAGMENT = /* glsl */ `
uniform sampler2D uMap;
uniform float uLayers;
uniform vec3 uColor;
varying vec2 vUv;
varying float vAlpha;
void main() {
  vec4 s = texture2D(uMap, vec2(fract(vUv.x), clamp(vUv.y, 0.0, 1.0) / max(uLayers, 1.0)));
  float a = vAlpha * s.a;
  vec3 col = uColor * s.rgb;
  // Written only finite: one NaN pixel poisons the exposure meter for good (comparisons with NaN are false).
  if (!(a > 0.0) || !(col.r >= 0.0 && col.g >= 0.0 && col.b >= 0.0) || !(max(col.r, max(col.g, col.b)) < 65504.0)) discard;
  gl_FragColor = vec4(col, min(a, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

/** The alpha blend mode rank `alpha_blend` (Z-15 trac.xml enum; `libtool blendstate 3`: SrcAlpha / InvSrcAlpha). */
const BLEND_ALPHA = 3

/**
 * tracerBlendDst: the destination color factor for a tracer's alpha blend mode: straight alpha
 * (rank 3, `alpha_blend`) keeps 1 - alpha of what is behind; anything else draws additive as
 * before (no other rank is read on a tracer yet).
 */
export function tracerBlendDst(alphaBlend: number): THREE.BlendingDstFactor {
  return alphaBlend === BLEND_ALPHA ? THREE.OneMinusSrcAlphaFactor : THREE.OneFactor
}

// Blend factors are pipeline state, not program state: every tracer still shares one ribbon program.
function ribbonMaterial(map: THREE.Texture | null, layers: number, alphaBlend = 1): THREE.ShaderMaterial {
  return drawOnce(new THREE.ShaderMaterial({
    vertexShader: VERTEX, fragmentShader: FRAGMENT,
    uniforms: { uMap: { value: map }, uLayers: { value: layers }, uColor: { value: new THREE.Color(1, 1, 1) } },
    transparent: true, depthTest: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.SrcAlphaFactor, blendDst: tracerBlendDst(alphaBlend), blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  }))
}

function ribbonGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  const n = (RIBBON_STEPS + 1) * 2
  const attr = (name: string, size: number) => g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(n * size), size).setUsage(THREE.DynamicDrawUsage))
  attr('position', 3); attr('aDir', 3); attr('aSeg', 3); attr('uv', 2)
  const index: number[] = []
  for (let i = 0; i < RIBBON_STEPS; i++) {
    const a = 2 * i
    index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
  }
  g.setIndex(index)
  return g
}

interface Ribbon {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  seen: boolean
}

/** ShotTracers draws the tracer parts of shot effects, one ribbon mesh per shot and tracer, reused each frame. */
export class ShotTracers {
  private readonly root: THREE.Object3D
  private readonly ribbons = new Map<object, Ribbon[]>()
  /** Never drawn: holds the ribbon program linked between plays (as `Contrails.keeper`). */
  readonly keeper: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  private keeperCompiled = false

  constructor(root: THREE.Object3D) {
    this.root = root
    this.keeper = new THREE.Mesh(ribbonGeometry(), ribbonMaterial(null, 1))
    this.keeper.visible = false
    this.keeper.name = 'shot-tracer-program-keeper'
    this.holdProgram()
  }

  private holdProgram(): void {
    if (!this.keeperCompiled) this.keeperCompiled = compileLate(this.keeper) !== null
  }

  /** prepare starts reading tracer `t`'s bitmap (at load, so the first shot has it). */
  prepare(t: ShotTracer, files: EffectFiles): void {
    this.holdProgram()
    if (t.texture?.file) files.texture(t.texture.file, t.texture.srgb)
  }

  begin(): void {
    for (const list of this.ribbons.values()) for (const r of list) r.seen = false
  }

  end(): void {
    for (const [k, list] of this.ribbons) {
      const kept = list.filter((r) => {
        if (r.seen) return true
        r.mesh.removeFromParent()
        r.mesh.geometry.dispose()
        r.mesh.material.dispose()
        return false
      })
      if (kept.length) this.ribbons.set(k, kept)
      else this.ribbons.delete(k)
    }
  }

  /**
   * draw draws tracer `t` (index `ti` of the shot's tracers) of the shot keyed `shot` (an object kept
   * for the shot's life): the flight from `from` along unit `dir` (the root's space), `length` units
   * to its end, at `speed` units a second, `age` seconds after the shot. False when it draws nothing.
   */
  draw(shot: object, ti: number, t: ShotTracer, files: EffectFiles, from: THREE.Vector3, dir: THREE.Vector3, length: number, speed: number, age: number): boolean {
    const life = tracerLifespan(t)
    const span = tracerSpan(length, speed, age - (t.delay?.[0] ?? 0), life)
    if (!span || !t.texture?.file) return false
    const map = files.texture(t.texture.file, t.texture.srgb)
    if (!map.image) return false
    let list = this.ribbons.get(shot)
    if (!list) this.ribbons.set(shot, (list = []))
    let r = list[ti]
    if (!r) {
      this.holdProgram()
      const mesh = new THREE.Mesh(ribbonGeometry(), ribbonMaterial(map, Math.max(1, t.texture.layers), t.alphaBlend))
      mesh.frustumCulled = false
      mesh.renderOrder = 10
      mesh.name = 'shot-tracer'
      this.root.add(mesh)
      list[ti] = r = { mesh, seen: true }
    }
    r.seen = true
    r.mesh.visible = true
    const width = tracerValue(t, 'profileSize', 0, 0)
    const tile = tracerValue(t, 'length', 0, 1) || 1
    const intensity = tracerValue(t, 'profileIntensity', 0, 1)
    const colorFn = t.functions.profileColor
    const [cr, cg, cb] = colorFn ? colorPropertyAt(colorFn, (k) => (k === 0 ? 0 : 0)) : [1, 1, 1]
    r.mesh.material.uniforms.uColor.value.setRGB(cr * intensity, cg * intensity, cb * intensity)
    const g = r.mesh.geometry
    const pos = g.getAttribute('position') as THREE.BufferAttribute
    const dirs = g.getAttribute('aDir') as THREE.BufferAttribute
    const seg = g.getAttribute('aSeg') as THREE.BufferAttribute
    const uv = g.getAttribute('uv') as THREE.BufferAttribute
    const t0 = age - (t.delay?.[0] ?? 0)
    for (let i = 0; i <= RIBBON_STEPS; i++) {
      const s = span.tail + (span.head - span.tail) * (i / RIBBON_STEPS)
      const age01 = Math.min(1, Math.max(0, (t0 - s / speed) / life))
      const alpha = Math.max(0, tracerValue(t, 'profileAlpha', age01, 1))
      for (let side = 0; side < 2; side++) {
        const v = 2 * i + side
        pos.setXYZ(v, from.x + dir.x * s, from.y + dir.y * s, from.z + dir.z * s)
        dirs.setXYZ(v, dir.x, dir.y, dir.z)
        seg.setXYZ(v, width, side - 0.5, s / tile)
        uv.setXY(v, alpha, 0)
      }
    }
    // Every vertex is written each frame: markLive skips the upload when none changed.
    for (const a of [pos, dirs, seg, uv]) markLive(a, 2 * (RIBBON_STEPS + 1))
    return true
  }
}
