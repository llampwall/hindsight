// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * particleDraw3d.ts — HOW THE GAME'S PARTICLES DRAW, shared by the held weapons' idle effects
 * (`weaponIdleEffects3d`) and the shots' game effects (`gameShotEffects3d`): the effect files of the
 * weapon library (textures, particle meshes), one instanced pool per drawn system, its shader
 * material, and how a simulated particle (`weaponIdleEffects3dModel`) is written into it.
 *
 * HOW (the two particle shaders, decoded from their DXIL, `himap/effet_arme.go`): the sprite shader
 * reads the base texture's red (inverted on request) at the particle's frame, looks it up in the
 * palette at the particle's palette row, multiplies by the vertex color; its alpha is the alpha map's
 * red or alpha times the vertex alpha. The model shader adds scrolling UVs (rotation, scale, random
 * offset, slide over the particle's age), a UV distortion map and a fresnel opacity. Blend mode 9 is
 * additive weighted by alpha; values above the bloom threshold bloom.
 *
 * BILLBOARDS (the emitter's `particle billboard style`, plugin enum): screen and camera facing (0, 1)
 * face the view; perpendicular to direction (3) lies across the particle's direction; parallel to
 * direction (2) lays its side (the texture's x) along the direction and turns about it to face the
 * camera (`parallelQuadAxes`, read from the sprite vertex program); vertical (4) stands up
 * along world up and turns about it to face the camera (the equipment pad item's line, prt3
 * dd5be119; `verticalQuadHalf`). A mesh particle draws its mesh.
 *
 * INFERRED, not read: a mesh's normals (smooth, by position: the exported meshes carry none).
 *
 * PROGRAMS (onyx): a system draws by its shader's program family (`programOf`): the Library's, for
 * an effect read through its readers (the grenades' detonations, `lib_effects.go`), else the
 * family of the himap shader it names. Sprite, flow, mesh and heat draw, as the Library's object
 * view does (its effects.js, whose sprite fallbacks and heat program are ported here); distortion
 * and reflect do not (they need a scene color copy and an environment map).
 */
import { drawOnce } from './singlePass3d'
import * as THREE from 'three'

import { api } from '@/lib/api/client'

import { linkThenShow, warmDrawn } from './compileReady3d'
import { setInstanceCount } from './instanceCount3d'
import { FP_DEPTH_SCALE, squishMaterial } from './fpDepth3d'
import { indexReads, libraryTexture } from './indexField3d'
import { markLive } from './liveUpload3d'
import { PARTICLE_FADE_DEPTH } from './nearFadeDepth3d'
import { shieldExposure } from './shieldGenerator3d'
import { makeWaterProbe, sharedWaterSnapshot } from './water3d'
import {
  APPEARANCE_DOUBLE_SIDED,
  APPEARANCE_EDGE_FADE,
  CAMERA_FIRST_PERSON,
  RENDER_APPEARANCE_DOUBLE_SIDED,
  type IdleSystem,
  type LiveParticle,
} from './weaponIdleEffects3dModel'

/** Blend mode 9 of a particle (`himap` melangeAddSrcAlpha): dst + src x src alpha. */
export const BLEND_ADD_SRC_ALPHA = 9
/**
 * Blend mode 1 of a particle, `additive` (CONFIRMED name: the postprocess blend byte is an
 * `efgeAlphaBlendModes` rank, opaque(0) additive(1) multiply(2) alpha_blend(3); infinite-library
 * sweep-blend.md, coverage-prt3.md `postprocess.blend`). Live Fire's Grad Board (effe 45fbed43)
 * draws its two rings (prt3 bf83469f, f1797844: white rings on opaque black BC1, alpha 1) this way.
 * CONFIRMED (`libtool blendstate`, exe 0x140bb7db0): the game's own color blend for rank 1 is
 * dst + src, One / One, not dst + src x src alpha like mode 9 — `particleBlendTable` below draws it
 * that way. No commit found (git log -L on the material's blend factors and on `blendIsAdditive`)
 * states a reason for the SrcAlpha / One this file used for rank 1 before this table; it was the
 * same factors as mode 9, applied to both members of `blendIsAdditive` with no rank-1-specific note.
 */
export const BLEND_ADDITIVE = 1

/** blendIsAdditive: whether a particle's blend mode adds to what is behind it (modes 1 and 9). */
export function blendIsAdditive(blendMode: number): boolean {
  return blendMode === BLEND_ADD_SRC_ALPHA || blendMode === BLEND_ADDITIVE
}

/** One particle blend rank's COLOR blend (three.js equation and the two color factors). */
export interface ParticleBlendEntry {
  equation: THREE.BlendingEquation
  src: THREE.BlendingDstFactor
  dst: THREE.BlendingDstFactor
}

/**
 * particleBlendTable: the game's per-rank COLOR blend state (CONFIRMED, infinite-library
 * sweep-blend.md, `efgeAlphaBlendModes`, exe 0x140bb7db0), carried over to three.js factors.
 * The viewer's canvas ALPHA channel is a separate concern (blendSrcAlpha/blendDstAlpha, always
 * Zero/One below) and is not part of this table: the game writes alpha = saturate(a x lerp(1,
 * premultiplied_alpha_scale, ecEnablePreMultipliedAlpha)) per particle pixel program and never
 * multiplies color by alpha itself, so only rank 5 (pre_multiplied_alpha) changes what alpha a
 * program writes; every other rank's alpha math is identical. Keeping the viewer's alpha factors
 * fixed at Zero/One (rather than switching them per rank to the game's own alpha blend) keeps the
 * render target's own alpha channel untouched regardless of which particle drew last; the viewer
 * composites to an opaque canvas and never reads that alpha back. Rank 0 (opaque) is not a row
 * here: `particleBlendState` below draws it with blending off instead (so the table's fallback to
 * rank 3's factors, used for any rank not listed, never actually applies to rank 0).
 */
export const particleBlendTable: Record<number, ParticleBlendEntry> = {
  // 1 additive: color One / One, Add.
  1: { equation: THREE.AddEquation, src: THREE.OneFactor, dst: THREE.OneFactor },
  // 2 multiply: color DestColor / Zero.
  2: { equation: THREE.AddEquation, src: THREE.DstColorFactor, dst: THREE.ZeroFactor },
  // 3 alpha_blend: color SrcAlpha / InvSrcAlpha.
  3: { equation: THREE.AddEquation, src: THREE.SrcAlphaFactor, dst: THREE.OneMinusSrcAlphaFactor },
  // 4 double_multiply: color DestColor / SrcColor.
  4: { equation: THREE.AddEquation, src: THREE.DstColorFactor, dst: THREE.SrcColorFactor },
  // 5 pre_multiplied_alpha: color One / InvSrcAlpha.
  5: { equation: THREE.AddEquation, src: THREE.OneFactor, dst: THREE.OneMinusSrcAlphaFactor },
  // 6 maximum: color One / One with the Max equation.
  6: { equation: THREE.MaxEquation, src: THREE.OneFactor, dst: THREE.OneFactor },
  // 7 multiply_add: color One / InvSrcAlpha.
  7: { equation: THREE.AddEquation, src: THREE.OneFactor, dst: THREE.OneMinusSrcAlphaFactor },
  // 8 add_src_times_dstalpha: color DestAlpha / One.
  8: { equation: THREE.AddEquation, src: THREE.DstAlphaFactor, dst: THREE.OneFactor },
  // 9 add_src_times_srcalpha: color SrcAlpha / One.
  9: { equation: THREE.AddEquation, src: THREE.SrcAlphaFactor, dst: THREE.OneFactor },
  // 10 inv_alpha_blend: color InvSrcAlpha / SrcAlpha.
  10: { equation: THREE.AddEquation, src: THREE.OneMinusSrcAlphaFactor, dst: THREE.SrcAlphaFactor },
}

/**
 * particleBlendOf: the three.js COLOR blend for a particle's game blend-mode rank, falling back to
 * the alpha_blend row (rank 3's factors) for rank 0 (opaque, never disabled here; see
 * particleBlendTable) and for any rank the table does not carry.
 */
export function particleBlendOf(blendMode: number): ParticleBlendEntry {
  return particleBlendTable[blendMode] ?? particleBlendTable[3]
}

/**
 * particleBlendState: the three.js transparency/depth/blend-function state for a blend rank.
 * Rank 0 (opaque) draws with blending off, depth written, in the ordinary (non-transparent) pass,
 * exactly like any other opaque scene mesh — census-confirmed on 81 particle looks and 30
 * generators (25 of them beams). Every other rank keeps the prior state: blended, depth-tested but
 * not depth-written, drawn in the transparent pass (its own color factors come from
 * `particleBlendOf`; the canvas alpha channel stays fixed at Zero/One regardless, see
 * `particleBlendTable`'s header).
 */
export function particleBlendState(blendMode: number): { transparent: boolean; depthWrite: boolean; blending: THREE.Blending } {
  const opaque = blendMode === 0
  return { transparent: !opaque, depthWrite: opaque, blending: opaque ? THREE.NoBlending : THREE.CustomBlending }
}
/** The two particle shaders the view draws. */
export const SHADER_SPRITE = '9b1c511e'
export const SHADER_MODEL = '96db07b6'
/**
 * The flow-mapped billboard shader (the plasma grenade's flight glow, effect 5740a83d): a base
 * flipbook, a palette, an optical-flow map, no alpha map. Drawn as the billboard shader with the
 * base's own alpha for the opacity (its frames carry one) and the base's frame for both. FILL: the
 * flow map's in-between-frame warp (`flowStrength`, 0.1 on the plasma) is not drawn.
 */
export const SHADER_FLOW = '0461c4a7'

/** Billboards a sprite draws with (plugin enum). */
const BILLBOARD_SCREEN = 0
const BILLBOARD_CAMERA = 1
const BILLBOARD_PARALLEL = 2
const BILLBOARD_PERPENDICULAR = 3
/**
 * Style 4 "vertical" (CONFIRMED, infinite-library equipment-pad-line.md Round 3, particle vertex
 * program 8b9fc04d of shdv e478aa64; effects-gaps.md, 4391da18 vertex d676fcc8): the quad's up is
 * world up (Halo (0, 0, 1), +Y here), its side horizontal and turned to the camera, centered on the
 * particle; the emitter's direction plays no part. Its size: `verticalQuadHalf`.
 */
const BILLBOARD_VERTICAL = 4
// Styles 6 "local vertical" and 10 "local" (effe.xml enum names; inferred, see the vertex shader).
const BILLBOARD_LOCAL_VERTICAL = 6
const BILLBOARD_LOCAL = 10
/** Instances per drawn system (every holder's particles of it). */
export const POOL_CAPACITY = 512

/** The weapon library's effect files (fx-*.png textures, fx-*.bin particle meshes), read on first use. */
export class EffectFiles {
  private readonly base: string
  private readonly query: string
  private readonly textures = new Map<string, THREE.Texture>()
  private readonly meshes = new Map<string, THREE.BufferGeometry | null>()
  private readonly meshReads = new Map<string, Promise<void>>()
  private readonly abort = new AbortController()

  constructor(base: string, query = '') {
    this.base = base
    this.query = query
  }

  /**
   * texture is the library file `file`, its texels read as the shader reads them (sRGB or not).
   * `mips`: with a mip chain, minified by it (trilinear), as the game's particle pixel programs
   * read their base and alpha maps (an implicit-gradient `sample`, never `sampleLevel`: e49f1516
   * pixel 08495562, 0c6d98c9 pixels 384753e7/6dc2046e/e68996cc). Without one, a texture tiled
   * many times across a small particle (the CTF Flag Spawn's 3ef499ba at 80x8, 35x50 and 45x50
   * repeats, effect 8e0fadad) aliases into a regular grid of dots instead of averaging to a haze.
   * Palettes and lookup maps stay on the plain texture (one level, read exactly).
   */
  texture(file: string, srgb: boolean, mips = false): THREE.Texture {
    const key = mips ? `${file}\nmips` : file
    let t = this.textures.get(key)
    if (!t) {
      t = libraryTexture(`${this.base}/${file}${this.query}`, (err) => {
        console.warn('replay 3D: weapon effect texture unavailable', file, err)
      })
      // D3D's convention: v = 0 is the image's first row (the layers of an array stack downward).
      t.flipY = false
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
      t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping
      t.generateMipmaps = mips
      t.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter
      this.textures.set(key, t)
    }
    return t
  }

  /** mesh is the particle mesh `file` (null until read, or when unreadable). */
  mesh(file: string): THREE.BufferGeometry | null {
    if (!this.meshes.has(file)) {
      this.meshes.set(file, null)
      // Counted with the index reads: an export frame waits for the mesh (`indexReads`).
      const read = api.getResponse(`${this.base}/${file}${this.query}`, { signal: this.abort.signal })
        .then((r) => r.arrayBuffer())
        .then((b) => { this.meshes.set(file, particleMesh(new Float32Array(b))) })
        .catch((err: unknown) => {
          if (!this.abort.signal.aborted) console.warn('replay 3D: weapon effect mesh unavailable', file, err)
        })
      this.meshReads.set(file, read)
      indexReads.track(read)
    }
    return this.meshes.get(file) ?? null
  }

  /** meshRead is the particle mesh `file` once its read settles (starts it); null when unreadable. */
  async meshRead(file: string): Promise<THREE.BufferGeometry | null> {
    this.mesh(file)
    await this.meshReads.get(file)
    return this.meshes.get(file) ?? null
  }

  dispose(): void {
    this.abort.abort()
    for (const t of this.textures.values()) t.dispose()
    for (const m of this.meshes.values()) m?.dispose()
    this.textures.clear()
    this.meshes.clear()
  }
}

/**
 * particleMesh builds a particle mesh from the library's records (x, y, z, u, v; three per
 * triangle), with smooth normals by position (the fresnel term reads them; inferred, header).
 */
export function particleMesh(rec: Float32Array): THREE.BufferGeometry {
  const n = Math.floor(rec.length / 5)
  const pos = new Float32Array(n * 3)
  const uv = new Float32Array(n * 2)
  for (let i = 0; i < n; i++) {
    pos.set(rec.subarray(5 * i, 5 * i + 3), 3 * i)
    uv.set(rec.subarray(5 * i + 3, 5 * i + 5), 2 * i)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  g.setAttribute('normal', new THREE.BufferAttribute(smoothNormals(pos), 3))
  return g
}

/**
 * smoothNormals: per vertex, the area-weighted normal of the faces sharing its position, each face
 * turned to agree with the sum so far (infinite-library ede2f16). A double-sided particle mesh
 * stores every face twice, wound both ways (1d72ba6e, the Energy Sword's plasma ribbon: 404 of its
 * 816 triangles have a reversed twin), and summed as wound its faces cancel to a zero normal. The
 * sign does not matter to the one reader, the fresnel term's |N.V|. A vertex whose faces still
 * cancel takes its own face's normal.
 */
export function smoothNormals(pos: Float32Array): Float32Array {
  const key = (i: number) => `${Math.round(pos[3 * i] * 1e5)},${Math.round(pos[3 * i + 1] * 1e5)},${Math.round(pos[3 * i + 2] * 1e5)}`
  const sum = new Map<string, [number, number, number]>()
  const n = pos.length / 3
  const faces = new Float32Array(pos.length)
  for (let t = 0; t + 2 < n; t += 3) {
    const [ax, ay, az] = [pos[3 * t], pos[3 * t + 1], pos[3 * t + 2]]
    const [ux, uy, uz] = [pos[3 * t + 3] - ax, pos[3 * t + 4] - ay, pos[3 * t + 5] - az]
    const [vx, vy, vz] = [pos[3 * t + 6] - ax, pos[3 * t + 7] - ay, pos[3 * t + 8] - az]
    const f: [number, number, number] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
    for (let k = 0; k < 3; k++) {
      faces.set(f, 3 * (t + k))
      const s = sum.get(key(t + k)) ?? [0, 0, 0]
      const sign = s[0] * f[0] + s[1] * f[1] + s[2] * f[2] < 0 ? -1 : 1
      s[0] += sign * f[0]; s[1] += sign * f[1]; s[2] += sign * f[2]
      sum.set(key(t + k), s)
    }
  }
  const out = new Float32Array(pos.length)
  for (let i = 0; i < n; i++) {
    let s: ArrayLike<number> = sum.get(key(i)) ?? [0, 0, 0]
    if (!Math.hypot(s[0], s[1], s[2])) s = faces.subarray(3 * i, 3 * i + 3)
    const l = Math.hypot(s[0], s[1], s[2])
    if (!l) { out[3 * i + 2] = 1; continue }
    out[3 * i] = s[0] / l; out[3 * i + 1] = s[1] / l; out[3 * i + 2] = s[2] / l
  }
  return out
}

/** The unit sprite quad: half side 1 in X and Y, normal +Z, D3D UVs (v = 0 at the top). */
export function spriteQuad(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 1, 0, 1, 1, 0, -1, -1, 0, 1, -1, 0]), 3))
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), 2))
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), 3))
  g.setIndex([0, 2, 1, 1, 2, 3])
  return g
}

/**
 * uFacing: 0 the instance's own frame (perpendicular sprite, mesh), 1 facing the view, 2 parallel
 * to the instance's direction (its frame's Z) and turned about it toward the camera. 7 and 8 a mesh
 * on the camera's axes (billboard styles 0 and 1, `facingMeshPoint`).
 */
const VERTEX = /* glsl */ `
attribute vec4 aColor;
attribute vec4 aParams;
attribute vec4 aBill;
attribute vec4 aRand;
// aAlphaBW (infinite-library 4bddb93): x the particle's raw alpha (before weaponIdleEffects3dModel's
// own black/white-point remap), y/z its alphaBlackPoint/alphaWhitePoint at this age — the 84b96a4d
// shader's own post-Tex_Alpha remap (RADIAL_SHADER below) runs on these, not on vColor.a.
attribute vec4 aAlphaBW;
uniform float uFacing;
uniform vec2 uSpriteShift;
// uNearFar: the system's near fade (x cutoff, y range) and far fade (z cutoff, w range), world
// units; a range of 0 leaves that fade off (nearFadeOf). The particle vertex programs fade each
// vertex by the view depth d of its particle's shifted center (e49f1516 vertex 422b6e85 lines 1435-1458, cbParticleCachedConstants
// nearFadeCutoff +36, nearFadeRange +32, farFadeCutoff +28, farFadeRange +24):
// near = sat((d - cutoff) / range), skipped when cbParticleRenderConstants.disableNearFade is set;
// far = sat((cutoff - d) / range). The listing scales d by fadeDepthMultiplier,
// effectSizeScaleInverse and pvFovScale (near) or lodScale (far), engine values the tags do not
// carry. HaloInfinite.exe 0x14057ee40 fills them (CONFIRMED): effectSizeScaleInverse = 1 / the
// effect instance's scale (+0x34, m_effectSizeScale, default 1 at 0x140144e74), fadeDepthMultiplier = 1 / max(view
// +0x17a20, 0.0001), where view +0x17a20 = 1 / max(0.001, verticalAngle / 0.86) (0x1405571e0):
// uFadeDepth (nearFadeDepth3d). pvFovScale 1 unzoomed; taken as 1 here. effectSizeScaleInverse is
// folded into uNearFar.xy (nearFarOf): sat((d x k / s - c) / r) = sat((d x k - c s) / (r s)), s
// the effect scale (effectScaleOf; Spike ab351e9c 0.5), so no uniform or program variant is added.
uniform vec4 uNearFar;
// uFadeDepth: fadeDepthMultiplier, the drawing camera's vertical angle (radians) / 0.86, one shared
// uniform set at each render of the scene (nearFadeDepth3d.PARTICLE_FADE_DEPTH). Near fade only.
uniform float uFadeDepth;
// uCameraOffset: the system's camera offset times its size scale (cameraOffsetOf). The particle vertex
// programs move each particle's world center P to P - normalize(cameraPos - P) * cameraOffset *
// sizeScale before the billboard or mesh is built around it (cbParticleCachedConstants.cameraOffset
// +20, cbParticleRenderConstants.sizeScale +104; sprite e49f1516/9b1c511e vertex 8b9fc04d lines
// 875-899, mesh 96db07b6 vertex 8807794a lines 971-996): a negative offset moves it toward the camera.
uniform float uCameraOffset;
// uEdgeFade (edgeFadeOf): the edge-on fade of sprite vertex program 8b9fc04d L1461-L1484 (infinite-
// library camera-distance-curve.md, 2026-12-16, CONFIRMED): x on (emitter appearance bit 5, "fade
// when viewed edge-on"), y edgeFadeCutoff (radians), z invEdgeFadeRange = 1 / max(range, 1e-4)
// (radians), w 1 for billboard style 0 (screen), whose quad normal is the camera's back axis.
// fade = saturate((pi/2 - cutoff - acos(|dot(normalize(P' - eye), N)|)) x invRange), P' the particle
// center after the camera offset, N the quad's normal for its billboard style (vNormalW: the
// particle's in-plane rotation leaves it unchanged). It multiplies the alpha only, with the near and
// far fades (vNearFar), per vertex as the game's COLOR0.w.
uniform vec4 uEdgeFade;
varying float vNearFar;
varying vec2 vUv;
varying vec4 vColor;
varying vec4 vParams;
varying vec4 vRand;
varying vec4 vAlphaBW;
varying vec3 vNormalW;
varying vec3 vViewW;
varying vec4 vClipPos;
void main() {
  vUv = uv;
  // randomMirrorU/V (emitter.appearance bits 0/1, weaponIdleEffects3dModel.particleAt): aBill.w
  // carries the particle's own fixed mirror code (0-3, bit 0 U, bit 1 V); flipping the per-vertex
  // UV before interpolation mirrors the whole quad consistently (infinite-library effects.js VERTEX).
  if (mod(aBill.w, 2.0) > 0.5) vUv.x = 1.0 - vUv.x;
  if (mod(floor(aBill.w / 2.0), 2.0) > 0.5) vUv.y = 1.0 - vUv.y;
  vColor = aColor;
  vParams = aParams;
  vRand = aRand;
  vAlphaBW = aAlphaBW;
  mat4 m = modelMatrix * instanceMatrix;
  // The camera offset's shift of the particle's center (uCameraOffset), added to every vertex.
  vec3 center = (m * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vec3 toCamera = cameraPosition - center;
  vec3 camShift = uCameraOffset != 0.0 && dot(toCamera, toCamera) > 1e-12 ? -normalize(toCamera) * uCameraOffset : vec3(0.0);
  float s = sin(aBill.z);
  float c = cos(aBill.z);
  // uSpriteShift: the sprite rect's center in units of its half extent (spriteRectOf); (0, 0) for
  // the square quad and for every mesh pool, so a mesh vertex is left as it is.
  vec2 q = position.xy + uSpriteShift;
  vec2 p = vec2(q.x * aBill.x, q.y * aBill.y);
  vec2 r = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  if (uFacing > 6.5) {
    // A mesh particle of billboard style 0 (uFacing 7, the camera's right and up) or 1 (uFacing 8,
    // right and up about the view ray): the vertex program places a mesh vertex on the same basis as
    // a quad's corner, Halo x on R, y on U and z on R x U, back at the camera (8b9fc04d: the style 0
    // case reads pvCameraRight and pvCameraUp, the mesh vertex is x R + y U + z N; facingMeshPoint
    // is this math). The instance matrix carries only the mesh's scale (Pools.write 'meshFacing').
    vec3 at = center + camShift;
    vec3 back = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
    vec3 side = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    if (uFacing > 7.5) {
      back = normalize(cameraPosition - at);
      side = normalize(cross(abs(back.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), back));
    }
    vec3 up = cross(back, side);
    vec3 k = vec3(length(m[0].xyz), length(m[1].xyz), length(m[2].xyz));
    // The mesh file's axes (x, y, z) are Halo's (x, z, -y).
    vec3 v = position * k;
    vec3 n = normal / max(k, vec3(1e-6));
    vec3 w = at + side * (c * v.x + s * v.z) + up * (s * v.x - c * v.z) + back * v.y;
    vNormalW = normalize(side * (c * n.x + s * n.z) + up * (s * n.x - c * n.z) + back * n.y);
    vViewW = cameraPosition - w;
    gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
  } else if (uFacing > 5.5) {
    // Billboard style 4 "vertical" (uFacing 6, BILLBOARD_VERTICAL): up is world up, the side
    // horizontal and facing the camera (Halo A = normalize(cross((0, 0, 1), cam - at)), B = (0, 0, 1);
    // the axis change to three's is a rotation, so the cross product keeps its form).
    vec3 at = center + camShift;
    vec3 up = vec3(0.0, 1.0, 0.0);
    vec3 side = cross(up, cameraPosition - at);
    float l = length(side);
    side = l > 1e-6 ? side / l : vec3(1.0, 0.0, 0.0);
    vec3 w = at + side * r.x + up * r.y;
    vNormalW = normalize(cross(side, up));
    vViewW = cameraPosition - w;
    gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
  } else if (uFacing > 2.5) {
    // Billboard styles 6 "local vertical" (uFacing 4) and 10 "local" (uFacing 3), infinite-library
    // c9b241d: INFERRED from the Z-15 effe.xml enum names (lines 615, 619), not traced from a vertex
    // program. The quad is fixed in the marker's frame, side along its local X, up along its local
    // Y (style 6) or Z (style 10); it does not face the camera.
    // uFacing 5: style 10 on the emitter's Y and Z (Halo axes; GLB -z and y), the reading of
    // emitterToWorldMatrix registers 1 and 2 as its column_major columns (STYLE_TEN_YZ, below).
    // uFacing 3 (a 'local' pool localFacingOf does not put on uFacing 4 or 5: style 6 on the mesh
    // program, style 10 on a program other than mesh and sprite): side on the marker's Z, up on its X.
    // The no-mesh style-10 mesh-program quads (the Energy Sword's plasma, the CTF flag's cloth glows)
    // and the style-10 sprite-program quads (the flag's glow and pole lines) take uFacing 4, the
    // emitter's X/Z basis the flag's cloth stands on (localFacingOf, spriteStyleTenQuad).
    vec3 at = center + camShift;
    vec3 side = normalize(mat3(m) * (uFacing > 4.5 ? vec3(0.0, 0.0, -1.0) : uFacing > 3.5 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0)));
    vec3 up = normalize(mat3(m) * (uFacing > 3.5 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
    vec3 w = at + side * r.x + up * r.y;
    vNormalW = normalize(uFacing > 3.5 ? cross(up, side) : cross(side, up));
    vViewW = cameraPosition - w;
    gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
  } else if (uFacing > 1.5) {
    // Billboard style 2 "parallel to direction" (uFacing 2), parallelQuadAxes: the side (the quad's
    // x) is the particle's direction v, the up (its y) is normalize(cross(cameraPos - at, v)). Sprite
    // vertex 8b9fc04d (e478aa64) case billboardType == 2, lines 989-1011: Right = normalize(v),
    // Up = normalize(cross(v, at - cameraPos)); Right is the basis slot the vertex x scales
    // (lines 1339-1347), the slot style 10 fills with emitterToWorldMatrix register 1.
    vec3 at = center + camShift;
    vec3 v = normalize(mat3(m) * vec3(0.0, 0.0, 1.0));
    vec3 up = cross(cameraPosition - at, v);
    float l = length(up);
    up = l > 1e-6 ? up / l : normalize(cross(abs(v.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), v));
    vec3 w = at + v * r.x + up * r.y;
    vNormalW = normalize(cross(v, up));
    vViewW = cameraPosition - w;
    gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
  } else if (uFacing > 0.5) {
    vec3 at = center + camShift;
    vec4 mv = viewMatrix * vec4(at, 1.0);
    mv.xy += r;
    // A facing sprite faces the camera: its normal and view direction are the world direction to
    // the camera (the Library's view writes a constant (0, 0, 1) here, which only its lit program
    // reads, as a world direction; LIT_SHADER needs the real one).
    vViewW = cameraPosition - at;
    vNormalW = normalize(vViewW);
    gl_Position = projectionMatrix * mv;
  } else {
    vec4 w = m * vec4(q, position.z, 1.0);
    w.xyz += camShift;
    vNormalW = normalize(mat3(m) * normal);
    vViewW = cameraPosition - w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
  // vClipPos: this vertex's own clip-space position, perspective-interpolated by the rasterizer
  // like any other varying — vClipPos.xy / vClipPos.w in the fragment shader is exactly the true
  // per-fragment NDC (RADIAL_SHADER's screen-space Texture_02 term, 84b96a4d), with no separate
  // viewport-size uniform needed (the Library's effects.js reads gl_FragCoord.xy / the drawing
  // buffer size instead; both compute the same normalized screen position).
  vClipPos = gl_Position;
  // The fades' depth is the view depth of the particle's shifted center P' = center + camShift, the
  // same for every vertex of the particle: e49f1516 vertex 422b6e85 lines 1423-1434,
  // depth = |dot(pvCameraBack, eye - P')| (infinite-library effect-placement-flags.md 7b). Not the
  // vertex's own depth (gl_Position.w): a mesh or a quad that does not face the camera reaches
  // toward it by its size, which faded a grown smoke cloud early.
  float depth = abs((viewMatrix * vec4(center + camShift, 1.0)).z);
  vNearFar = 1.0;
  if (uNearFar.y > 0.0) vNearFar *= clamp((depth * uFadeDepth - uNearFar.x) / uNearFar.y, 0.0, 1.0);
  if (uNearFar.w > 0.0) vNearFar *= clamp((uNearFar.z - depth) / uNearFar.w, 0.0, 1.0);
  if (uEdgeFade.x > 0.5) {
    vec3 eyeToP = center + camShift - cameraPosition;
    vec3 edgeN = uEdgeFade.w > 0.5 ? vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]) : vNormalW;
    if (dot(eyeToP, eyeToP) > 1e-12 && dot(edgeN, edgeN) > 1e-12) {
      float edgeA = acos(clamp(abs(dot(normalize(eyeToP), normalize(edgeN))), 0.0, 1.0));
      vNearFar *= clamp((1.5707963 - uEdgeFade.y - edgeA) * uEdgeFade.z, 0.0, 1.0);
    }
  }
}`

const FRAGMENT = /* glsl */ `
#ifdef FLOW_BLEND
// The flow warp and frame blend (flowCores: c8fefad4 pixel 98683624 L684-975, 9c8f6a88 pixel
// 189b6342; infinite-library oddball-materials.md section 2): uFlowMap the signed flow flipbook,
// uFlow x its frame count, y flowStrength, z oflowLooped, w flowAffectsAlpha; uFlowXf its transform.
uniform sampler2D uFlowMap;
uniform float uFlowLayers;
uniform vec4 uFlow;
uniform vec4 uFlowXf;
uniform float uFlowSigned;
#endif
uniform sampler2D uBase;
uniform sampler2D uAlpha;
uniform sampler2D uPalette;
uniform vec2 uLayers;
uniform vec2 uFrames;
uniform vec4 uBaseXf;
uniform vec4 uAlphaXf;
uniform vec4 uFlags;
uniform vec4 uAlphaAnim;
uniform vec4 uBaseBW;
uniform vec4 uAlphaBW;
// uHasTex: x has an alpha map, y has a palette (a sprite shader the Library lays out from a subset of
// the sprite program's textures, particle_look.go derivedLayout). Missing: alpha falls back to the
// base texture's own alpha channel, color to the base texture's own RGB instead of indexing a palette
// through it (the Library's named approximations, effects.js; no DXIL read to confirm them).
uniform vec2 uHasTex;
// uBaseMono: the base texture holds one channel (the game's r8_unorm_rrrr), which the game replicates
// into R, G, B and A. With no alpha map the sprite program's alpha is the base sample's own A
// (4391da18 pixel bytecode 41a9bb4d, line 902; the Library's effects.js, 3efb386), so a one-channel
// base's alpha is its channel. The library writes mono formats as R=G=B=value, A=255, so the value
// is read from base4.r here; a base with a real alpha channel keeps base4.a.
uniform float uBaseMono;
// RECIPES traced by the Library's pixel program tracer (docs/SOLVED.md "Pixel program tracer";
// effects.js at infinite-library 0facd51), all refuting what this shader drew before:
// - the palette index is the base's red, inverted only (listing d1b154e1 line 818); the black and
//   white points remap the PALETTE SAMPLE's luminance instead (923-928), its RGB scaled by the
//   remapped/raw ratio; then uDesaturation (baseTextureDesaturation) lerps it to that luma (989);
// - the palette is read on its own flipbook layer, floor(fract(frame) * uPaletteFrames), from its own
//   array depth uPaletteDepth (818);
// - the alpha map's black and white points run BEFORE its invert (992);
// - uSingleChannel (singleChannelColor, e478aa64's core; listing 7887e9ff 766-768): color is the
//   base's (R, R, R), and with no alpha map alpha is the base's G.
uniform float uDesaturation;
uniform float uPaletteFrames;
uniform float uPaletteDepth;
uniform float uSingleChannel;
// The exposure override's factor on the final color (particleExposureShare, set per draw by the
// material's onBeforeRender): 1 for a particle the scene exposes as every other light.
uniform float uExposure;
// uAlphaScale: a_out = saturate(a x lerp(1, premultiplied_alpha_scale, ecEnablePreMultipliedAlpha))
// (CONFIRMED, pixel program tail, see the header's rank-5 note): 1 for every rank but 5
// (pre_multiplied_alpha), where it is the particle look's own premultiplied_alpha_scale (set per
// draw from the game-exported constant, not a new program).
uniform float uAlphaScale;
// PLASMA_SHADER (7094f70e, told apart by its plasmaNoiseTextureB): the palette index is
// |noiseA.r - noiseB.r| (listing 84848ca3 lines 862, 879); noise B reuses noise A's transform.
#ifdef PLASMA_SHADER
uniform sampler2D uPlasmaNoiseB;
uniform float uPlasmaNoiseBLayers;
uniform float uPlasmaNoiseBFrames;
// The noises crawl and start apart (172bcccb %176-%213): noiseA is read at uv x transform + slideA x
// game time + the particle's randoms xy, noiseB with slideB and zw, the randoms only under
// plasmaDistortRandomOffset (vertex 8baa852e %1400). uPlasmaSlide: A in xy, B in zw. uPlasmaMode:
// x plasmaDepthFadeAsPaletteV, y plasmaDistortRandomOffset. uPlasmaTime: PARTICLE_GAME_TIME.
uniform vec4 uPlasmaSlide;
uniform vec2 uPlasmaMode;
uniform float uPlasmaTime;
// The plasma threshold (7094f70e 172bcccb L760-800, L860-885; infinite-library
// oddball-effect-chain.md 13.1): value = sat((1 - fade x COLOR0.a x alphaMap) x plasmaValueMultiplier
// + |noiseA - noiseB|), the palette read at U = value. fade = sat((sceneDepth - particleDepth) /
// DepthFadeRange) (inverted by DepthFadeInvert) ^ DepthFadeExponent, in view-depth world units, 0 when
// the material's depth fade is off. uPlasmaFade: x DepthFadeRange, y DepthFadeInvert, z
// DepthFadeExponent, w plasmaValueMultiplier. The scene depth is the snapshot water3d takes after the
// opaque pass (uWaterDepth, uWaterSnap, uWaterCam: near, far, ortho); without one this render, fade
// is that of a surface far behind (plasmaDepthFade). Under plasmaDepthFadeAsPaletteV (%252, %256: all 61
// 7094f70e particles) there is no threshold: the palette is read at
// U = |noiseA - noiseB| and V = fade, so the arc's place in the palette is its height off the surface.
#endif
// COLOR_DEPTH_FADE (c8fefad4, the flame flipbook: 98683624 pixel L459-L512; e478aa64, the sprite
// program: 1e0b2286 L684-735, L913-926; colorDepthFades): the same fade multiplies the color, the
// alpha or a mix of the two by the draw's ecInscatterScale (uPlasmaFade.w, depthFadeInscatterOf):
// the additive ranks 1 and 9 fade their color, every other rank its alpha. The Oddball's
// first-person flames 029c944c fade over 1.0 wu, the third-person b6946b1f over 0.125.
#if defined(PLASMA_SHADER) || defined(COLOR_DEPTH_FADE)
uniform vec4 uPlasmaFade;
#endif
#if defined(PLASMA_DEPTH_FADE) || defined(COLOR_DEPTH_FADE)
uniform sampler2D uWaterDepth;
uniform float uWaterSnap;
uniform vec3 uWaterCam;
float plasmaViewDepth(float z) {
  float n = uWaterCam.x, f = uWaterCam.y;
  return uWaterCam.z > 0.5 ? n + z * (f - n) : (n * f) / (f - z * (f - n));
}
// particleWindowDepth: the particle's own depth for the fade is its true view depth, never squished
// (the game's vertex writes TEXCOORD0.z = dot(pvCameraBack, pvCameraPosition - vertex); infinite-
// library oddball-fp-depth.md 1.5, CONFIRMED). A first-person pool draws squished (FIRST_PERSON_SQUISH,
// fpDepth3d: window depth s' = 0.85 s) for the depth test, so its fragment depth is unsquished here.
// The scene texel is linearized as stored, with this camera's unsquished near and far, as the game's
// slot 3 does: a squished rig texel reads under near / 0.15 (0.133 wu at near 0.02), nearer than any
// flame, so the fade over the first-person rig is 0 by the rule itself.
float particleWindowDepth() {
#ifdef FIRST_PERSON_SQUISH
  return gl_FragCoord.z / ${FP_DEPTH_SCALE.toFixed(2)};
#else
  return gl_FragCoord.z;
#endif
}
float plasmaDepthFade() {
  // No scene copy this render: nothing known behind, which is a surface out of range (t = 1).
  if (uWaterSnap < 0.5) return uPlasmaFade.y > 0.5 ? 0.0 : 1.0;
  float scene = plasmaViewDepth(texelFetch(uWaterDepth, ivec2(gl_FragCoord.xy), 0).r);
  float t = (scene - plasmaViewDepth(particleWindowDepth())) / max(uPlasmaFade.x, 1e-6);
  if (uPlasmaFade.y > 0.5) t = 1.0 - t;
  return pow(clamp(t, 0.0, 1.0), max(uPlasmaFade.z, 1e-4));
}
#endif
// SELFPALETTE_SHADER (eba5df59): alpha is the base's clamped red times vertex alpha, and the palette
// is read at that value on both axes through its own transform (listing f2b501c9 840, 846-859, 864;
// its distortion is not drawn, as no flow warp is).
#ifdef SELFPALETTE_SHADER
uniform vec4 uSelfPaletteXf;
#endif
// TINT_SHADER (2aed88e9, the Library's ProgramTint, effects.js at infinite-library 7882650; docs/
// SOLVED.md "Pixel program tracer"): one texture Tex_01, bound as the base, sampled at a per-particle
// random UV offset (tex01_randomizeUVs times the particle's random, vRand.y) through no transform
// (the shader declares none: an identity transform, the Library's named approximation); its red
// raised to Tex_01_Pow, scaled by Tex_01_Mult, faded per frame; a per-particle random tint
// strength (tint_mult_min/max, randomMult) and color (tint_min/max, randomColor):
// color = (t2 * (t3 * tintC - 1) + 1) * vertex color, alpha the vertex alpha.
// uTintTex: x Mult, y Pow, z randomizeUVs. uTintMult: x tint_mult_min, y tint_mult_max, z randomMult,
// w randomColor.
// LIT_SHADER (cd761c37, 3bdf674a and five more; the Library's ProgramLit, effects.js at
// infinite-library e77fd42/492f7b0; docs/SOLVED.md "Pixel program tracer"): the sprite program's own
// albedo (the shared chain above) lit by this view's inputs in place of the engine's, as the Library
// substitutes them: the sun is the scene's sun light (uSunDir, from the surface to the light; uSun,
// its color times intensity, for the listing's pvSunIntensity); the ambient is the reflection probe
// nearest the effect (uEnv, a PMREM; lighting.probeAt) where the listings read their air probes, sky
// tint and reflection_map tint. Engine inputs with no equivalent, neutral as in the Library: the
// light-cluster sums (0), the gobo and cloud-shadow multiplies (1), the inscatter, pvExposure and the
// premultiplied-alpha tail (not applied). With reflections off there is no probe: LIT_NO_ENV, no
// ambient (a gap of this view, stated). uLitMat: x overrideMetallic, y overrideRoughness, z
// nonMetalIor. uLitFlags: x a normal map (3bdf674a), y flipNormalMapY, z the sun's F x D specular and
// the probe's specular side, w the ambient scaled by (1 - F) (3bdf674a; cd761c37's adds unscaled).
#ifdef LIT_SHADER
uniform vec3 uSunDir;
uniform vec3 uSun;
uniform vec4 uLitMat;
uniform vec4 uLitFlags;
uniform sampler2D uNormal;
uniform vec4 uNormalXf;
uniform float uNormalLayers;
uniform float uNormalFrames;
uniform float uNormalStrength;
uniform vec2 uNormalScroll;
#ifndef LIT_NO_ENV
uniform sampler2D uEnv;
#include <cube_uv_reflection_fragment>
#endif
#endif
// RADIAL_SHADER (0a653423, db8d2e4f, 40ec913b, f2937612, 5c9dee59, 8a02d824, 95297e5c, 455c929b,
// 75d9ae29; the Library's radial program, effects.js at infinite-library 250aee0): no lighting.
// The base (tex01 / Tex_01) read at the base UV through its transform; the ripple noise's red
// multiplies the alpha; the masks (mask_tex, mask2_tex), each on its own layer count, multiply it
// too. 75d9ae29 has no base, its ripple noise is the whole color. The other shaders' tex02 is
// bound, not sampled (their recipe reads a second UV set the view does not carry).
// 455c929b (uRadialTex2Flags.y, its Tex_Palette present) follows its traced recipe: the intensity
// t17 = sat(Tex_Alpha_Mult pow(alpha.r, Tex_Alpha_Pow)) x sat(sat(Tex_02_Mult pow(tex02.r,
// Tex_02_Pow)) + sat(Tex_01_Mult pow(base.r, Tex_01_Pow))); the palette at t18 =
// sat(Palette_Offset_Mult pow(t17, Palette_Offset_Pow)) through its transform; color mix(1,
// palette, Use_Palette) x the particle's; alpha t17 x the particle's. NOT APPLIED there: the
// recipe's per-texture UV distortion, polar UVs and random frame offsets (each read at the base UV).
// The palette is read on its own layer count (the Library reads it on its frame count).
#ifdef RADIAL_SHADER
uniform sampler2D uRadialTex1;
uniform sampler2D uRadialTex2;
uniform sampler2D uRadialRipple;
uniform sampler2D uRadialMask;
uniform sampler2D uRadialMask2;
uniform vec4 uRadialTex1Xf;
uniform vec4 uRadialTex2Xf;
uniform vec4 uRadialRippleXf;
uniform vec4 uRadialMaskXf;
uniform vec4 uRadialMask2Xf;
uniform float uRadialTex1Layers;
uniform float uRadialTex1Frames;
uniform float uRadialTex2Layers;
uniform float uRadialTex2Frames;
uniform float uRadialRippleLayers;
uniform float uRadialRippleFrames;
uniform float uRadialMaskLayers;
uniform float uRadialMask2Layers;
uniform vec2 uRadialMasks;
uniform vec2 uRadialTex2Flags;
uniform float uRadialHasTex1;
uniform float uRadialHasRipple;
uniform sampler2D uRadialAlpha;
uniform sampler2D uRadialPalette;
uniform vec4 uRadialAlphaXf;
uniform vec4 uRadialPaletteXf;
uniform float uRadialAlphaLayers;
uniform float uRadialAlphaFrames;
uniform float uRadialPaletteLayers;
// x Tex_Alpha_Mult, y Tex_Alpha_Pow, z Tex_02_Mult, w Tex_02_Pow; then x Tex_01_Mult, y Tex_01_Pow,
// z Palette_Offset_Mult, w Palette_Offset_Pow; Use_Palette.
uniform vec4 uRadialTexFactors;
uniform vec4 uRadialTexFactors2;
uniform float uRadialUsePalette;
// 84b96a4d (Shroud Screen deploy/despawn hex-panel dome shell, forward PS a8afaf4e; ported from
// infinite-library effects.js, commit a0770c5): three additive red-channel texture layers — Tex_01
// on UV0 (uRadialTex1 above), Texture_02 on a screen-space UV whose V is scaled by a camera-distance
// lerp between V_mult_01 and V_mult_02 over [CamDist_Min, CamDist_Max], and Tex_03 on UV0 through
// its own transform — tinted by the vertex color, with alpha from Tex_Alpha.a (uRadialAlpha above)
// times Tex_Alpha_Mult/Pow (uRadialTexFactors.xy), then the post-Tex_Alpha per-particle black/
// white-point remap (infinite-library 4bddb93, forward PS a8afaf4e lines 934-962; vAlphaBW above,
// weaponIdleEffects3dModel's own alphaBlackPoint/alphaWhitePoint properties) so each hex panel of
// bitm 86d90332.a pops in staggered as the black/white points sweep across [0, 1] over the
// particle's life (exact identity when black = 0, white = 1).
uniform sampler2D uRadialTex3;
uniform vec4 uRadialTex3Xf;
uniform float uRadialTex3Layers;
uniform float uRadialHasTex3;
uniform vec4 uRadialTex3Factors; // x Tex_03_Mult, y Tex_03_Pow
uniform vec4 uRadialCamDist;     // x CamDist_Min, y CamDist_Max, z V_mult_01, w V_mult_02
#endif
#ifdef TINT_SHADER
uniform vec4 uTintTex;
uniform vec4 uTintMin;
uniform vec4 uTintMax;
uniform vec4 uTintMult;
#endif
#ifdef MODEL_SHADER
uniform sampler2D uDist;
uniform vec4 uDistXf;
uniform vec4 uSlide;
uniform vec4 uScale;
uniform vec4 uScroll;
uniform vec4 uDistort;
uniform vec4 uFresnel;
uniform float uDistSigned;
#endif
// A sprite-core shader with the mesh program's fresnel opacity (c7e13323, particle_look.go fresnelCores).
#if defined(MESH_FRESNEL) && !defined(MODEL_SHADER)
uniform vec4 uFresnel;
#endif
// HEAT_SHADER (881b405d, d6b89d52, 16d89a79; the Library's effects.js, traced there from the
// shaders' DXIL): a heat map raised to heatFalloff indexes heatPaletteTexture at (heatPow, the
// palette row), scaled by heatPow, added to the color times heatIntensity; heatAffectsAlpha adds
// heatIntensity times the heat color's luminance to alpha. uHeatParams: x falloff, y intensity, z
// affectsAlpha.
#ifdef HEAT_SHADER
uniform sampler2D uHeat;
uniform sampler2D uHeatPalette;
uniform vec4 uHeatXf;
uniform vec4 uHeatParams;
uniform vec4 uHeatBW; // x HEAT_BLACK_WHITE_POINT, y heatTextureBlackPoint, z WhitePoint, w MidPoint
uniform float uHeatLayers;
uniform float uHeatFrames;
#endif
varying vec2 vUv;
varying vec4 vColor;
varying vec4 vParams;
varying vec4 vRand;
varying vec4 vAlphaBW;
varying vec3 vNormalW;
varying vec3 vViewW;
varying vec4 vClipPos;
varying float vNearFar;

// layerAt reads layer 'layer' of a sheet of 'layers' stacked rows at the wrapped coordinates 'uv'.
// The mip level comes from the gradients of the unwrapped coordinates (on the sheet's own scale), as
// the game's implicit-gradient sample picks it: the wrap seam of fract would otherwise pick the
// smallest level along a line. On a texture without mips the gradients change nothing.
vec4 layerAt(sampler2D t, float layers, vec2 uv, float layer) {
  vec2 f = fract(uv);
  vec2 sheet = vec2(1.0, 1.0 / layers);
  return textureGrad(t, vec2(f.x, (clamp(layer, 0.0, layers - 1.0) + f.y) / layers), dFdx(uv) * sheet, dFdy(uv) * sheet);
}

// paletteAt reads a palette (index, row) on one layer of its sheet, clamped rather than wrapped: an
// index of exactly 1 is the palette's last texel, not its first.
vec4 paletteAt(sampler2D t, float layers, vec2 uv, float layer) {
  vec2 c = clamp(uv, 0.0, 1.0);
  return texture2D(t, vec2(c.x, (clamp(layer, 0.0, layers - 1.0) + clamp(c.y, 0.001, 0.999)) / layers));
}

// particleBlackWhite: the particle's own alpha black/white points (alphaBlackPoint/alphaWhitePoint,
// vAlphaBW.yz) on the program's FINAL alpha, after the texture alpha, the particle's alpha and its
// fades. Every particle pixel program reads the pair from the particle buffer at +112 and runs this
// when cbParticleCachedConstants.blackOrWhitePointEnabled is set: heat d6b89d52 pixel 0d906c56 lines
// 1312-1340, sprite 4391da18 pixel 41a9bb4d 943-960, lit ece67da0 pixel 4a37d315 1252-1270, sprite
// e49f1516 pixel ee2cf8b4 1014-1035 (the same load and compare in every forward permutation of the
// other drawn shaders). mid = (black + white) / 2; above it 1 - sat(white - o), else
// sat((o - black) / (mid - black)) x (1 - white + mid). The identity when black 0, white 1 (up to
// clamping o to 1). INFERRED: the enable bit is set for a system whose points are not 0 and 1 (the
// CPU fill of cbParticleCachedConstants is not traced), so it runs here only for such a particle.
float particleBlackWhite(float o, float black, float white) {
  float mid = 0.5 * (black + white);
  if (o > mid) return 1.0 - clamp(white - o, 0.0, 1.0);
  float span = mid - black;
  return abs(span) > 1e-5 ? clamp((o - black) / span, 0.0, 1.0) * (1.0 - white + mid) : 0.0;
}

// blackWhite: the black/white/mid point remap (bw: x on, y black, z white, w mid), two linear
// segments, [black, mid] to [0, 0.5] and [mid, white] to [0.5, 1], the mid clamped into
// [black, max(black, white)] (e49f1516 pixel ee2cf8b4 lines 924-957 for the alpha map, 853-888 for
// the albedo's luminance). A mid halfway between black and white is the plain linear remap.
float blackWhite(float v, vec4 bw) {
  if (bw.x < 0.5) return v;
  float hi = max(bw.y, bw.z);
  float mid = min(max(bw.w, bw.y), hi);
  float above = v > mid ? 1.0 : 0.0;
  float lo = mix(bw.y, mid, above);
  float span = max(mix(mid, hi, above) - lo, 1e-4);
  return 0.5 / span * min(max(v - lo, 0.0), span) + 0.5 * above;
}

#ifdef MODEL_SHADER
vec2 scrolled(vec2 uv, float t) {
  float a = uScroll.x * t;
  vec2 c = uv - 0.5;
  c = vec2(cos(a) * c.x - sin(a) * c.y, sin(a) * c.x + cos(a) * c.y);
  vec2 r = uScale.zw * t;
  vec2 k = vec2(uScale.z >= 0.0 ? 1.0 + r.x : 1.0 / (1.0 + r.x), uScale.w >= 0.0 ? 1.0 + r.y : 1.0 / (1.0 + r.y));
  vec2 o = (c + 0.5) / (uScale.xy * k);
  if (uScroll.y > 0.5) o += vRand.xy;
  return o - uSlide.xy * t;
}
#endif

void main() {
  float frame = vParams.y;
  vec2 baseUV = vUv;
  vec2 alphaUV = vUv;
  vec2 normalUV = vUv;
#ifdef MODEL_SHADER
  float t = vParams.z;
  vec2 s = scrolled(vUv, t);
  if (uDistort.z > 0.5) baseUV = s;
  if (uDistort.w > 0.5) alphaUV = s;
  vec2 duv = vUv + (uScroll.z > 0.5 ? vRand.zw : vec2(0.0)) - uSlide.zw * t;
  vec2 d = texture2D(uDist, fract(duv * uDistXf.xy + uDistXf.zw)).rg;
  if (uDistSigned > 0.5) d = d * 2.0 - 1.0;
  if (uScroll.w < 0.5) d -= 0.5;
  baseUV += d * uDistort.x;
  alphaUV += d * uDistort.y;
#ifdef LIT_SHADER
  if (uNormalScroll.x > 0.5) normalUV = s;
  normalUV += d * uNormalScroll.y;
#endif
#endif
#ifdef FLOW_BLEND
  // The frame and its fraction come from the flow map's frame count (the base's is never read); the
  // last frame's next is 0 when looped. Each frame is read at UVs pushed along its own flow sample:
  // back by the fraction for this frame, forward by the rest for the next, then blended.
  float flowX = fract(frame) * uFlow.x;
  float flowF = floor(flowX);
  float flowS = flowX - flowF;
  float flowG = (flowF >= uFlow.x - 1.0 && uFlow.z > 0.5) ? 0.0 : flowF + 1.0;
  vec2 flowUV = baseUV * uFlowXf.xy + uFlowXf.zw;
  vec2 flow0 = layerAt(uFlowMap, uFlowLayers, flowUV, flowF).rg;
  vec2 flow1 = layerAt(uFlowMap, uFlowLayers, flowUV, flowG).rg;
  if (uFlowSigned > 0.5) { flow0 = flow0 * 2.0 - 1.0; flow1 = flow1 * 2.0 - 1.0; }
  vec2 flowA = baseUV - flow0 * flowS * uFlow.y;
  vec2 flowB = baseUV + flow1 * (1.0 - flowS) * uFlow.y;
  vec4 base4 = mix(
    layerAt(uBase, uLayers.x, flowA * uBaseXf.xy + uBaseXf.zw, flowF),
    layerAt(uBase, uLayers.x, flowB * uBaseXf.xy + uBaseXf.zw, flowG),
    flowS);
#else
  vec4 base4 = layerAt(uBase, uLayers.x, baseUV * uBaseXf.xy + uBaseXf.zw, floor(fract(frame) * uFrames.x));
#endif
  // The palette index: the base's red, inverted only (RECIPES).
  float paletteIndex = uFlags.x > 0.5 ? 1.0 - base4.r : base4.r;
#ifdef PLASMA_SHADER
  vec4 plasmaShift = uPlasmaSlide * uPlasmaTime + (uPlasmaMode.y > 0.5 ? vRand : vec4(0.0));
  base4 = layerAt(uBase, uLayers.x, baseUV * uBaseXf.xy + uBaseXf.zw + plasmaShift.xy, floor(fract(frame) * uFrames.x));
  vec4 noiseB4 = layerAt(uPlasmaNoiseB, uPlasmaNoiseBLayers, baseUV * uBaseXf.xy + uBaseXf.zw + plasmaShift.zw, floor(fract(frame) * uPlasmaNoiseBFrames));
  float plasmaDiff = abs(base4.r - noiseB4.r);
#endif
  float alpha;
  if (uHasTex.x > 0.5) {
    float alphaFrame = uFlags.w > 0.5 ? frame : uAlphaAnim.x + uAlphaAnim.y * vParams.z;
    vec4 a4 = layerAt(uAlpha, uLayers.y, alphaUV * uAlphaXf.xy + uAlphaXf.zw, floor(fract(alphaFrame) * uFrames.y));
#ifdef FLOW_BLEND
    // flowAffectsAlpha with SYNC_TEXTURE_ANIM: the alpha map's own frames and fraction, read at the
    // base's flow-pushed UVs and blended (98683624 L946-975). Without it, the plain UV above.
    if (uFlow.w > 0.5 && uFlags.w > 0.5) {
      float aX = fract(alphaFrame) * uFrames.y;
      float aF = floor(aX);
      float aS = aX - aF;
      float aG = (aF >= uFrames.y - 1.0 && uFlow.z > 0.5) ? 0.0 : aF + 1.0;
      a4 = mix(
        layerAt(uAlpha, uLayers.y, flowA * uAlphaXf.xy + uAlphaXf.zw, aF),
        layerAt(uAlpha, uLayers.y, flowB * uAlphaXf.xy + uAlphaXf.zw, aG),
        aS);
    }
#endif
    alpha = uFlags.y > 0.5 ? a4.r : a4.a;
    // Black and white points before the invert (RECIPES).
    alpha = blackWhite(alpha, uAlphaBW);
    if (uFlags.z > 0.5) alpha = 1.0 - alpha;
  } else if (uSingleChannel > 0.5) {
    alpha = base4.g;
  } else if (uBaseMono > 0.5) {
    // One-channel base: the game's A is the channel itself (uBaseMono).
    alpha = base4.r;
  } else {
    alpha = base4.a;
  }
#ifdef PLASMA_SHADER
#ifdef PLASMA_DEPTH_FADE
  float plasmaFade = plasmaDepthFade();
#else
  float plasmaFade = 0.0;
#endif
  bool plasmaFadeV = uPlasmaMode.x > 0.5;
  paletteIndex = plasmaFadeV ? plasmaDiff : clamp((1.0 - plasmaFade * vColor.a * alpha) * uPlasmaFade.w + plasmaDiff, 0.0, 1.0);
  float paletteV = plasmaFadeV ? plasmaFade : vParams.x;
#else
  float paletteV = vParams.x;
#endif
#ifdef HEAT_SHADER
  // The heat map is read on ONE layer of its sheet, floor(fract(frame) * heatMap_texture_frameCount),
  // its own frame count (the Library's pixel program tracer, bf4bc711 line 1041, 7e5acef). Sampling
  // the whole sheet drew the Frag's 15-layer ce428a50 squashed into each quad, the rotated quads
  // crossing their stripes into the detonation's diamond lattice.
  float heatRaw = layerAt(uHeat, uHeatLayers, fract(baseUV) * uHeatXf.xy + uHeatXf.zw, floor(fract(frame) * uHeatFrames)).r;
  float heatPow = pow(max(heatRaw, 0.0), max(uHeatParams.x, 1e-4));
  vec3 heatColor = texture2D(uHeatPalette, vec2(heatPow, vParams.x)).rgb * heatPow;
  // HEAT_BLACK_WHITE_POINT: the heat color scaled by its luminance's black/white/mid remap, before
  // the heatIntensity scale and the alpha term (881b405d pixel bf4bc711 lines 1061-1105).
  float heatLuma = dot(heatColor, vec3(0.2125, 0.7154, 0.0721));
  if (uHeatBW.x > 0.5 && heatLuma > 0.0) heatColor *= blackWhite(heatLuma, uHeatBW) / heatLuma;
  if (uHeatParams.z > 0.5) alpha += uHeatParams.y * dot(heatColor, vec3(0.2126, 0.7152, 0.0722));
#endif
  vec3 color;
  if (uHasTex.y > 0.5) {
    // The palette on its own layer, its luminance remapped by the black and white points, then
    // desaturated, all before the vertex color (RECIPES).
    vec3 pal = paletteAt(uPalette, max(1.0, uPaletteDepth), vec2(paletteIndex, paletteV), floor(fract(frame) * uPaletteFrames)).rgb;
    float palLuma = dot(pal, vec3(0.2126, 0.7152, 0.0722));
    vec3 bwp = pal * (palLuma > 0.0 ? blackWhite(palLuma, uBaseBW) / palLuma : 1.0);
    color = mix(bwp, vec3(dot(bwp, vec3(0.2126, 0.7152, 0.0722))), clamp(uDesaturation, 0.0, 1.0)) * vColor.rgb;
  } else {
    color = (uSingleChannel > 0.5 ? vec3(base4.r) : base4.rgb) * vColor.rgb;
  }
#if defined(HEAT_SHADER) && !defined(LIT_SHADER)
  color += heatColor * uHeatParams.y;
#endif
#ifdef COLOR_DEPTH_FADE
  // The listings' lerp pair (depthFadeInscatterOf, uPlasmaFade.w = ecInscatterScale k):
  // rgb x lerp(1, fade, 1 - k), a x lerp(1, fade, k).
  float depthFade = plasmaDepthFade();
  color *= mix(1.0, depthFade, 1.0 - uPlasmaFade.w);
#endif
  float o = alpha * vColor.a;
#ifdef COLOR_DEPTH_FADE
  o *= mix(1.0, depthFade, uPlasmaFade.w);
#endif
  bool bwDone = false;
#ifdef LIT_SHADER
  vec3 N = normalize(vNormalW);
  vec3 V = normalize(vViewW);
  if (uLitFlags.x > 0.5) {
    // 3bdf674a's normal map through the surface's TBN; the engine's per-vertex tangent streams have
    // no equivalent here, so a basis perpendicular to N stands in (the Library's approximation).
    vec4 nm = layerAt(uNormal, uNormalLayers, normalUV * uNormalXf.xy + uNormalXf.zw, floor(fract(frame) * uNormalFrames));
    vec2 o2 = nm.xy * uNormalStrength;
    float cz = sqrt(clamp(1.0 - dot(o2, o2), 0.0, 1.0));
    vec3 up = abs(N.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 T = normalize(cross(up, N));
    vec3 B = cross(N, T);
    N = normalize(N * cz + T * o2.x + B * (uLitFlags.y > 0.5 ? -o2.y : o2.y));
  }
  vec3 L = normalize(uSunDir);
  float nl = clamp(dot(N, L), 0.0, 1.0);
  vec3 H = normalize(L + V);
  float nh = clamp(dot(N, H), 0.0, 1.0);
  float nv = clamp(dot(N, V), 0.0, 1.0);
  float nv5 = pow(1.0 - nv, 5.0);
  // Fresnel0 from the albedo's luma and nonMetalIor/overrideMetallic (cd761c37 t58-t62).
  float f0 = (dot(color, vec3(0.3086, 0.6094, 0.082)) - uLitMat.z) * uLitMat.x + uLitMat.z;
  float f0r = min(f0, 1.0 - uLitMat.y);
  float f0m = (f0 - f0r) * (1.0 - uLitMat.y) + f0r;
  float f0b = (f0 - f0m) * uLitMat.x + f0m;
  float f1 = max(1.0 - uLitMat.y, f0b) - f0b;
  float fres = f0 + f1 * pow(1.0 - nh, 5.0);
  // The N.L kernel both listings share (cd761c37 t604/t611, 3bdf674a t620/t664).
  float kk = (nh * nh * 2.0 + 0.5) * uLitMat.y - 1.0;
  float kernel = nl * (1.0 - uLitMat.y * 0.33333) * (pow(1.0 - nl, 5.0) * kk + 1.0) * (nv5 * kk + 1.0);
#ifdef LIT_NO_ENV
  vec3 amb = vec3(0.0);
#else
  vec3 amb = textureCubeUV(uEnv, V, clamp(uLitMat.y, 0.0, 1.0)).rgb;
#endif
  float ambF = uLitFlags.w > 0.5 ? (1.0 - f0b - f1 * nv5) : 1.0;
  float ambS = uLitFlags.w > 0.5 ? clamp(pow(nv + 1.0, exp2(-1.0 - uLitMat.y * 16.0)), 0.0, 1.0) : 0.0;
  float aTerm = uLitMat.y * (uLitMat.y * 0.25 + 0.5) + 0.25;
  float dTerm = ((nh * nh) * (uLitMat.y - 1.0)) + 1.0;
  float spec = (uLitMat.y * nl) / (dTerm * dTerm * (nl * (1.0 - aTerm) + aTerm) * (nv * (1.0 - aTerm) + aTerm));
  vec3 sunSpec = uLitFlags.z > 0.5 ? amb * ambS + (f0 + f1 * pow(1.0 - nh, 5.0)) * spec * uSun : vec3(0.0);
  color = sunSpec + ((amb * ambF + uSun * kernel * (1.0 - fres)) * (color - uLitMat.x * color));
#ifdef HEAT_SHADER
  color += heatColor * uHeatParams.y; // cd761c37 t626: the heat term after the lighting
#endif
#endif
#ifdef SELFPALETTE_SHADER
  float selfIndex = clamp(base4.r, 0.0, 1.0);
  color = selfIndex * vColor.rgb * texture2D(uPalette, fract(selfIndex * uSelfPaletteXf.xy + uSelfPaletteXf.zw)).rgb;
  o = selfIndex * vColor.a;
#endif
#ifdef TINT_SHADER
  float tOff = uTintTex.z > 0.5 ? vRand.y : 0.0;
  vec4 s1 = layerAt(uBase, uLayers.x, vUv + tOff, 0.0);
  float t2 = clamp(uTintTex.x * pow(max(s1.r, 0.0), uTintTex.y), 0.0, 1.0) * fract(frame);
  float t3 = (uTintMult.y - uTintMult.x) * vRand.x * uTintMult.z + uTintMult.x;
  vec3 tintC = (uTintMax.rgb - uTintMin.rgb) * vRand.y * uTintMult.w + uTintMin.rgb;
  color = (t2 * (t3 * tintC - 1.0) + 1.0) * vColor.rgb;
  o = vColor.a;
#endif
#ifdef RADIAL_SHADER
  if (uRadialHasTex1 < 0.5) {
    float rOnly = layerAt(uRadialRipple, uRadialRippleLayers, vUv * uRadialRippleXf.xy + uRadialRippleXf.zw, floor(fract(frame) * uRadialRippleFrames)).r;
    color = vec3(rOnly) * vColor.rgb;
    o = rOnly * vColor.a;
  } else {
    vec4 rt1 = layerAt(uRadialTex1, uRadialTex1Layers, vUv * uRadialTex1Xf.xy + uRadialTex1Xf.zw, floor(fract(frame) * uRadialTex1Frames));
    if (uRadialTex2Flags.y > 0.5) {
      float sA = layerAt(uRadialAlpha, uRadialAlphaLayers, vUv * uRadialAlphaXf.xy + uRadialAlphaXf.zw, floor(fract(frame) * uRadialAlphaFrames)).r;
      float s2 = layerAt(uRadialTex2, uRadialTex2Layers, vUv * uRadialTex2Xf.xy + uRadialTex2Xf.zw, floor(fract(frame) * uRadialTex2Frames)).r;
      float t17 = clamp(uRadialTexFactors.x * pow(sA, uRadialTexFactors.y), 0.0, 1.0)
        * clamp(clamp(uRadialTexFactors.z * pow(s2, uRadialTexFactors.w), 0.0, 1.0) + clamp(uRadialTexFactors2.x * pow(rt1.r, uRadialTexFactors2.y), 0.0, 1.0), 0.0, 1.0);
      float t18 = clamp(uRadialTexFactors2.z * pow(t17, uRadialTexFactors2.w), 0.0, 1.0);
      vec4 pal = layerAt(uRadialPalette, uRadialPaletteLayers, vec2(t18 * uRadialPaletteXf.x + uRadialPaletteXf.z, t18 * uRadialPaletteXf.y + uRadialPaletteXf.w), 0.0);
      color = (1.0 + (pal.rgb - 1.0) * uRadialUsePalette) * vColor.rgb;
      o = t17 * vColor.a;
    } else if (uRadialHasTex3 > 0.5) {
      // 84b96a4d (forward PS a8afaf4e, lines 777-903; ported from infinite-library effects.js,
      // commit a0770c5): three additive red-channel texture layers (Tex_01 on UV0 = rt1, Texture_02
      // on screen-space UV with a camera-distance V scale, Tex_03 on UV0) tinted by the vertex
      // color, alpha from Tex_Alpha.a times the particle's raw alpha, then the post-Tex_Alpha
      // black/white-point remap (4bddb93, forward PS a8afaf4e lines 934-962) below.
      float s1 = clamp(uRadialTexFactors2.x * pow(max(rt1.r, 0.0), uRadialTexFactors2.y), 0.0, 1.0);
      vec2 scrUv = vClipPos.xy / vClipPos.w * 0.5 + 0.5;
      scrUv.y = 1.0 - scrUv.y;
      float camDistU = length(vViewW) / 3.048;
      float distT = uRadialCamDist.y > uRadialCamDist.x
        ? clamp((camDistU - uRadialCamDist.x) / (uRadialCamDist.y - uRadialCamDist.x), 0.0, 1.0)
        : 0.0;
      float vMult = mix(uRadialCamDist.z, uRadialCamDist.w, distT);
      vec2 uv2 = vec2(scrUv.x * uRadialTex2Xf.x + uRadialTex2Xf.z, scrUv.y * uRadialTex2Xf.y * vMult + uRadialTex2Xf.w);
      float s2Raw = layerAt(uRadialTex2, uRadialTex2Layers, uv2, 0.0).r;
      float s2 = clamp(uRadialTexFactors.z * pow(max(s2Raw, 0.0), uRadialTexFactors.w), 0.0, 1.0);
      float s3Raw = layerAt(uRadialTex3, uRadialTex3Layers, vUv * uRadialTex3Xf.xy + uRadialTex3Xf.zw, 0.0).r;
      float s3 = clamp(uRadialTex3Factors.x * pow(max(s3Raw, 0.0), uRadialTex3Factors.y), 0.0, 1.0);
      color = vec3(clamp(s1 + s2 + s3, 0.0, 1.0)) * vColor.rgb;
      float sARaw = layerAt(uRadialAlpha, uRadialAlphaLayers, vUv * uRadialAlphaXf.xy + uRadialAlphaXf.zw, 0.0).a;
      o = clamp(uRadialTexFactors.x * pow(max(sARaw, 0.0), uRadialTexFactors.y), 0.0, 1.0) * vAlphaBW.x;
      // Per-particle alphaBlackPoint/alphaWhitePoint remap, after the Tex_Alpha multiply, so each
      // hex panel of bitm 86d90332.a pops in staggered as the black/white sweep crosses it (exact
      // identity when vAlphaBW.y = 0 and vAlphaBW.z = 1).
      // Its own remap stands in for particleBlackWhite (seen on the Shroud; it returns 0 where
      // white < black, which the game's division does not).
      bwDone = true;
      float ab = vAlphaBW.y;
      float aw = vAlphaBW.z;
      float amid = 0.5 * (aw + ab);
      if (o > amid) {
        o = 1.0 - clamp(aw - o, 0.0, 1.0);
      } else {
        float span = amid - ab;
        o = span > 1e-5 ? clamp((o - ab) / span, 0.0, 1.0) * (1.0 - aw + amid) : 0.0;
      }
    } else {
      color = rt1.rgb * vColor.rgb;
      o = rt1.a * vColor.a;
    }
    if (uRadialHasRipple > 0.5) {
      o *= layerAt(uRadialRipple, uRadialRippleLayers, vUv * uRadialRippleXf.xy + uRadialRippleXf.zw, floor(fract(frame) * uRadialRippleFrames)).r;
    }
    if (uRadialMasks.x > 0.5) o *= layerAt(uRadialMask, uRadialMaskLayers, vUv * uRadialMaskXf.xy + uRadialMaskXf.zw, 0.0).r;
    if (uRadialMasks.y > 0.5) o *= layerAt(uRadialMask2, uRadialMask2Layers, vUv * uRadialMask2Xf.xy + uRadialMask2Xf.zw, 0.0).r;
  }
#endif
#ifdef MESH_FRESNEL
  // Only a shader that declares fresnelIntensity has the term (96db07b6); 1b9b5020's pixel
  // program (the Energy Sword's plasma) has none (infinite-library ede2f16).
  float f =clamp(abs(dot(normalize(vViewW), normalize(vNormalW))), 0.0, 1.0);
  if (uFresnel.w > 0.5) f = 1.0 - f;
  o *= uFresnel.z + (1.0 - uFresnel.z) * uFresnel.x * pow(f, uFresnel.y);
#endif
  o *= vNearFar;
  if (!bwDone && (vAlphaBW.y != 0.0 || vAlphaBW.z != 1.0)) o = particleBlackWhite(o, vAlphaBW.y, vAlphaBW.z);
  // Every particle pixel program ends with a_out = saturate(a x ...) (e478aa64 1e0b2286 L1003-1010,
  // 98683624 @1216; infinite-library oddball-materials.md section 1): the skull shell's 4|N.V|^5
  // fresnel (9c8f6a88 189b6342 L1146-1163) never pushes the alpha past 1. A float render target
  // would not clamp it.
  o = min(o, 1.0);
  o = min(o * uAlphaScale, 1.0);
  if (o <= 0.0) discard;
  gl_FragColor = vec4(color * uExposure, o);
}`

/** The particle vertex program (prt3GpuPool3d builds its GPU twin from it). */
export const PARTICLE_VERTEX = VERTEX

/** One drawn system: its instanced mesh and per-instance attributes. */
export interface Pool {
  mesh: THREE.InstancedMesh
  /**
   * The program is linked (`linkThenShow`): until then the pool is written but not shown, so an
   * effect's first play waits a few frames instead of freezing one while its program links.
   */
  ready: boolean
  color: THREE.InstancedBufferAttribute
  params: THREE.InstancedBufferAttribute
  bill: THREE.InstancedBufferAttribute
  rand: THREE.InstancedBufferAttribute
  /** x the particle's raw (pre-remap) alpha, y/z its alphaBlackPoint/alphaWhitePoint (4bddb93). */
  alphaBW: THREE.InstancedBufferAttribute
  mode: 'perpendicular' | 'facing' | 'parallel' | 'mesh' | 'meshLocal' | 'meshFacing' | 'local' | 'localVertical' | 'vertical'
  /** A 'meshLocal' pool on the CONFIRMED style-10 mesh basis (STYLE_TEN_YZ) whatever its owner's rule (`styleTenMeshOf`). */
  styleTenMesh: boolean
  n: number
  /** A lit pool's first particle this frame, world space (its probe's point); null otherwise. */
  at: THREE.Vector3 | null
  /**
   * Port list item 10 (`IdleRender.centerOffset`): the drawn quad/mesh's own center, offset (x, y)
   * from the particle's position along its own unit billboard basis (`write` below); null for a
   * system without one (the 86.8% majority).
   */
  centerOffset: [number, number] | null
  /** The sprite rect's half width and height (`spriteRectOf`), [1, 1] for the square quad. */
  rectHalf: [number, number]
}

const num = (c: Record<string, number[]>, name: string, i = 0, d = 0) => c[name]?.[i] ?? d
const vec4Of = (c: Record<string, number[]>, name: string) => new THREE.Vector4(num(c, name, 0, 1), num(c, name, 1, 1), num(c, name, 2, 0), num(c, name, 3, 0))

/** The program families the view draws (the Library's `ParticleProgram`, `particle_look.go`). */
// LIT_LIGHT_MULTIPLY_ONLY: lit shaders with a normal map whose forward pixel program applies the
// light as ONE multiply on the albedo, with nothing added that the albedo does not scale. ece67da0
// (the Frag and Spike blast smoke and streaks, prt3 9abe1a85), forward pixel 4a37d315 lines
// 1190-1215: rgb = base x COLOR0 (tint x intensity) x (1 - overrideMetallic) x the particle's
// lighting sample (sampleLevel at line 1202), + heatIntensity x heatColor; then the inscatter
// (COLOR1) and exposure. No specular and no probe term outside the albedo multiply, so 3bdf674a's
// added sun specular and probe specular (uLitFlags.z) and (1 - F) ambient (w) stay off: with them,
// overrideRoughness 1 added the whole probe radiance unscaled by the tint, drawing a dark tint white.
const LIT_LIGHT_MULTIPLY_ONLY: ReadonlySet<string> = new Set(['ece67da0'])

export type ParticleProgram = 'sprite' | 'flow' | 'mesh' | 'heat' | 'selfpalette' | 'tint' | 'lit' | 'radial'
const DRAWN_PROGRAMS: ReadonlySet<string> = new Set(['sprite', 'flow', 'mesh', 'heat', 'selfpalette', 'tint', 'lit', 'radial'])
/** The program of the three shaders himap lays out, for its entries (which name none). */
const PROGRAM_OF_SHADER: Readonly<Record<string, ParticleProgram>> = {
  [SHADER_SPRITE]: 'sprite',
  [SHADER_MODEL]: 'mesh',
  [SHADER_FLOW]: 'flow',
}

/**
 * programOf is the program system `s` draws with: the Library's family it names, else the one of
 * the himap shader it names; null for a program the view does not draw (distortion, reflect: they
 * need a copy of the scene color and an environment map this view does not keep).
 */
export function programOf(s: IdleSystem): ParticleProgram | null {
  const p = s.render.program ?? PROGRAM_OF_SHADER[s.render.shader]
  return p && DRAWN_PROGRAMS.has(p) ? (p as ParticleProgram) : null
}

/** isMeshMode: the pool draws a particle model's mesh, not a quad. */
export function isMeshMode(mode: Pool['mode']): boolean {
  return mode === 'mesh' || mode === 'meshLocal' || mode === 'meshFacing'
}

/**
 * facingMeshPoint is VERTEX's uFacing 7 (its math, for tests): the offset from the particle's center
 * of mesh vertex `v` (the mesh file's axes, scaled), rolled by `angle`, on the camera's `right` and
 * `up`. The mesh file's (x, y, z) are Halo's (x, z, -y): Halo x on right, y on up, z back at the camera.
 */
export function facingMeshPoint(v: THREE.Vector3, right: THREE.Vector3, up: THREE.Vector3, angle: number): THREE.Vector3 {
  const c = Math.cos(angle), s = Math.sin(angle)
  const back = new THREE.Vector3().crossVectors(right, up)
  return new THREE.Vector3()
    .addScaledVector(right, c * v.x + s * v.z)
    .addScaledVector(up, s * v.x - c * v.z)
    .addScaledVector(back, v.y)
}

/** The pool's mode for system `s`, null when the view does not draw it (a program or billboard it lacks). */
export function modeOf(s: IdleSystem): Pool['mode'] | null {
  if (!programOf(s)) return null
  // A mesh of billboard style 10 lies on the style-10 quad's basis (Pools.write 'meshLocal').
  if (s.render.model) {
    if (s.emitter.billboard === BILLBOARD_LOCAL) return 'meshLocal'
    // Styles 0 and 1 stand a mesh on the camera's axes, as a quad (the shield break's pop, a5580db0,
    // a sphere whose texture is a band around its middle: a full ring from every side). The exe copies
    // the emitter's style to the program as it is (0x140830074).
    return s.emitter.billboard === BILLBOARD_SCREEN || s.emitter.billboard === BILLBOARD_CAMERA ? 'meshFacing' : 'mesh'
  }
  // A mesh-program sprite (no mesh, billboard style 6 or 10) lies on its style's quad basis: the mesh
  // program's vertex places a quad corner on the basis its style picks, as it does a mesh's vertex
  // (style 10: `localFacingOf`, the emitter's Y/Z plane).
  if (programOf(s) === 'mesh' && (s.emitter.billboard === BILLBOARD_LOCAL_VERTICAL || s.emitter.billboard === BILLBOARD_LOCAL)) return 'local'
  if (s.emitter.billboard === BILLBOARD_PERPENDICULAR) return 'perpendicular'
  if (s.emitter.billboard === BILLBOARD_PARALLEL) return 'parallel'
  if (s.emitter.billboard === BILLBOARD_SCREEN || s.emitter.billboard === BILLBOARD_CAMERA) return 'facing'
  if (s.emitter.billboard === BILLBOARD_LOCAL_VERTICAL) return 'localVertical'
  if (s.emitter.billboard === BILLBOARD_LOCAL) return 'local'
  if (s.emitter.billboard === BILLBOARD_VERTICAL) return 'vertical'
  return null
}

/**
 * localFacingOf is the uFacing of a 'local' pool for system `s`: 4 (the emitter's X and Z, side on X,
 * up on Z) for every no-mesh style-10 sprite on the mesh program (`noMeshStyleTenQuad`) in any pool;
 * 5 (STYLE_TEN_YZ, the emitter's Y and Z) on a pool whose owner reads style 10 that way
 * (`styleTenYZ`: the level pools); 3 otherwise.
 *
 * The mesh program's vertex (e2ec040c/71bb3008) takes a no-mesh quad's corner from the bound vertex
 * buffer (lines 694, 763-769, 897-901) through the same style-10 phi as a mesh (lines 1228-1248),
 * CONFIRMED; which plane of its local frame the bound quad lies in is not read. The CTF flag settles
 * it: its cloth 89299b6f is such a system (mesh program, no model, style 10, location 6bcc95e3 turned
 * 180 degrees about up, relative yaw -pi/2, center offset (-0.475, -0.05)), and so are its four cloth
 * glows cb2f5c51, c4546903, a4cf0716, a1c9add8, with the same location, turn and offset (CONFIRMED,
 * weapon index `idle_effects['2a392328']`). The cloth stands in the model's Halo Y/Z plane extending
 * along +Y (the owner's look, 2026-12-10). Through the chain (marker x turn, a net +90 degrees about
 * up) the emitter's +X lands on the model's Halo +Y and its Z on up: this basis, with the center
 * offset's one-sided shift along +X (`uploadedSpriteRect`), puts each glow on the cloth. Uncovered in
 * the owner's top-down shot: uFacing 5 drew them upright on the model's X/Z plane (emitter Y), and
 * uFacing 3 flat (side on emitter Z, up on X). INFERRED from the cloth: the bound quad lies in the
 * emitter's local X/Z plane after the phi. The Energy Sword's plasma 85a397f3 takes it too.
 */
export function localFacingOf(s: IdleSystem, styleTenYZ: boolean): 3 | 4 | 5 {
  // 2026-12-10 (flag yaw): every style-10 quad, on the mesh or the sprite program, takes the
  // emitter's Y (side) and Z (up), uFacing 5. The style-10 branch of both programs loads
  // emitterToWorldMatrix registers 1 and 2 only, a column_major float3x4, so the emitter's local Y
  // and Z (CONFIRMED, infinite-library style10-basis-reconcile.md section 1; sprite c8113ced lines
  // 1064-1076). The X/Z reading above (uFacing 4) was fitted to the banner's haloAcross, which drew
  // the flag's whole yawed group 90 degrees about the pole from the bracket. The relative yaw
  // composes as before (marker x turn, both about the marker's up, so the order cannot matter for
  // the flag). INFERRED for the mesh program's no-mesh quad: its bound quad lies in local x/y, as
  // the sprite program's corner does, which is what keeps the flag's yawed sprite glow 4864c20f on
  // the yawed cloth. uFacing 4 stays in the shader for older callers.
  if (noMeshStyleTenQuad(s) || spriteStyleTenQuad(s)) return 5
  return styleTenYZ ? 5 : 3
}

/**
 * spriteStyleTenQuad: system `s` is a style-10 quad on the sprite program (no mesh). The sprite
 * vertex programs build its corner on the same basis as the mesh program's style 10: the branch
 * `billboardType == 10` loads cbParticleRenderConstants.emitterToWorldMatrix registers 1 and 2
 * as Right and Up (shdv e478aa64 sprite permutations c8113ced and 271e9916 lines 1064-1076, mesh
 * permutation 8b9fc04d lines 1138-1150, the same registers the mesh program reads), then turns
 * them in their own plane by rotation x 2 pi (c8113ced lines 765-768, 1094-1105) and places
 * corner = center + S (cx R Right' + cy Up') (lines 1194-1205). CONFIRMED: the quad stands upright
 * on the emitter's up, never flat. A weapon pool therefore draws it on the basis it gives the
 * mesh program's no-mesh quads (uFacing 4, the flag cloth's): INFERRED that the two programs'
 * quads share a plane, as the data says for the CTF flag's glow 4864c20f (sprite program, the
 * cloth's own location and relative yaw -pi/2, a quarter roll, center offset (0, -0.45) that moves
 * it along the cloth from the pole) and its pole lines 2378843f and 7eb309ad (scaleX 0.035 and
 * 0.1 by scaleY 1: thin and upright along the pole, where uFacing 3 laid them flat across it).
 */
export function spriteStyleTenQuad(s: IdleSystem): boolean {
  return !s.render.model && programOf(s) === 'sprite' && s.emitter.billboard === BILLBOARD_LOCAL
}

/** noMeshStyleTenQuad: system `s` is a style-10 quad drawn by the mesh program without a mesh (`localFacingOf`). */
export function noMeshStyleTenQuad(s: IdleSystem): boolean {
  return !s.render.model && programOf(s) === 'mesh' && s.emitter.billboard === BILLBOARD_LOCAL
}

/**
 * SPRITE_QUAD_HALF_EXTENT (c): the engine's sprite quad's half extent, in units of the particle's
 * size. CONFIRMED 1 for a square sprite: the quad-only particle vertex program (shdv e478aa64,
 * program 271e9916, no cbPerMeshConstants) places a corner at
 * `cbParticleCachedConstants.spriteOffsetAndScale.xy + .zw * bit` (byte 64, the two vertex-id bits)
 * times the record's size, and that float4 is the prt3's own `runtime m_gpu_data/m_sprite/
 * gpu_sprite_array` (Z-15 prt3.xml): (-1, -1, 2, 2) on the equipment icon 47051084 and the brackets
 * 862eb21c (`libtool tag 47051084 -grep gpu_real`). The quad is world-sized, not screen-sized: the
 * icon's `ConstantScreenSize` constant is 0. Not square: the pad line dd5be119 carries
 * (-0.125, -1, 0.25, 2), its 32x256 strip's aspect, so its quad is 1/8 as wide: each pool takes
 * its system's exported rect (`IdleRender.spriteRect`, `spriteRectOf` below).
 */
export const SPRITE_QUAD_HALF_EXTENT = 1

/** SPRITE_RECT_SQUARE: the square sprite rect (offset xy, scale zw), the default of `IdleRender.spriteRect`. */
export const SPRITE_RECT_SQUARE: readonly [number, number, number, number] = [-1, -1, 2, 2]

/**
 * spriteRectOf is system `s`'s sprite rect (`IdleRender.spriteRect`: corners at xy + zw * (0 or 1),
 * the vertex program's spriteOffsetAndScale) as the unit quad (-1..1, `spriteQuad`) takes it:
 * [half width, half height, center x / half width, center y / half height]. The halves scale a
 * particle's drawn sides (`write`), the shift moves the quad's corners in its own plane before the
 * roll (`uSpriteShift`). [1, 1, 0, 0] for the square default and for a mesh, which has no sprite quad.
 * The pad line dd5be119's (-0.125, -1, 0.25, 2) gives [0.125, 1, 0, 0]: 1/8 as wide.
 */
export function spriteRectOf(s: IdleSystem, mode: Pool['mode']): [number, number, number, number] {
  const r = uploadedSpriteRect(s)
  if (!r || isMeshMode(mode) || !(r[2] > 0) || !(r[3] > 0)) return [1, 1, 0, 0]
  const hx = r[2] / 2
  const hy = r[3] / 2
  return [hx, hy, (r[0] + hx) / hx, (r[1] + hy) / hy]
}

/**
 * uploadedSpriteRect is the rect the engine uploads as spriteOffsetAndScale for system `s`: the
 * prt3's runtime sprite rect (`IdleRender.spriteRect`) keeps its z, w, and its x, y are rebuilt
 * from the emitter's particle center offset (cx, cy) as x = -(cx + 0.5) x z, y = 2 cy - 1
 * (0x14082ffe8 at 0x140830105..0x140830185; infinite-library oddball-materials.md section 4,
 * CONFIRMED). The Oddball flames' (-0.7, 0, 1.4, 2) with (0, 0.3) becomes (-0.7, -0.4, 1.4, 2);
 * a (0, 0) offset gives (-z/2, -1), the square rect and the pad line's as tagged. Data without the
 * offset (a library before weapons schema 118, the level export) keeps the tag's rect.
 * A no-mesh style-10 quad on the mesh program (`noMeshStyleTenQuad`) exports no rect; it takes the
 * square one, so its emitter offset still moves it: the flag's cloth glows (-0.475, -0.05) extend
 * from the pole to the cloth's side as the cloth does (`flagBanner3dModel` `quadCenter`), not
 * centered on it. INFERRED: the rect the engine rebuilds reaches that program's bound quad.
 * A sprite-program quad with no exported rect has the square one (`IdleRender.spriteRect` is
 * absent for the square), so its emitter offset moves it too: the flag's glow 4864c20f (0, -0.45).
 */
/** squareWhenAbsent: system `s` is a quad whose missing exported rect is the square one (`uploadedSpriteRect`). */
function squareWhenAbsent(s: IdleSystem): boolean {
  return !s.render.model && (programOf(s) !== 'mesh' || noMeshStyleTenQuad(s))
}

export function uploadedSpriteRect(s: IdleSystem): [number, number, number, number] | undefined {
  const r = s.render.spriteRect ?? (squareWhenAbsent(s) && s.emitter.particleCenterOffset ? [...SPRITE_RECT_SQUARE] as [number, number, number, number] : undefined)
  const c = s.emitter.particleCenterOffset
  if (!r || !c) return r
  return [-(c[0] + 0.5) * r[2], 2 * c[1] - 1, r[2], r[3]]
}

/**
 * parallelQuadAxes: a billboard style 2 ("parallel to direction") quad's side (the quad's x) and up
 * (its y), world axes, for the particle's direction `v` and the vector from the particle to the
 * camera `toCamera`; the VERTEX shader's uFacing 2 branch computes the same. Sprite vertex program
 * 8b9fc04d (shdv e478aa64), case billboardType == 2 (lines 989-1011), CONFIRMED: Right =
 * normalize(v), Up = normalize(cross(v, at - cameraPos)), and Right is the basis slot the vertex x
 * scales (lines 1339-1347; style 10 fills the same slot with emitterToWorldMatrix register 1, the
 * side). v is the record's +16 vector through emitterRenderMatrix: the particle's direction
 * (`LiveParticle.dir`, its velocity when it moves). The degenerate case (camera on the direction
 * line) has no answer in the program; it takes any up across v.
 */
export function parallelQuadAxes(v: THREE.Vector3, toCamera: THREE.Vector3, side = new THREE.Vector3(), up = new THREE.Vector3()): { side: THREE.Vector3; up: THREE.Vector3 } {
  side.copy(v).normalize()
  up.crossVectors(toCamera, side)
  const l = up.length()
  if (l > 1e-6) up.divideScalar(l)
  else up.crossVectors(Math.abs(side.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0), side).normalize()
  return { side, up }
}

/**
 * quadCenterOffsetOf is the prt3 center offset (`IdleRender.centerOffset`, +0x18) a pool shifts its
 * particles by: none for a sprite quad, which the vertex template builds only from
 * spriteOffsetAndScale (the prt3's offset has no effect on it, infinite-library
 * oddball-materials.md section 4, CONFIRMED; the flames' (0, 0.5) lifted them half a size); a mesh
 * particle's programs are not that template and keep it.
 */
export function quadCenterOffsetOf(s: IdleSystem, mode: Pool['mode']): [number, number] | null {
  if (!isMeshMode(mode)) return null
  const co = s.render.centerOffset
  return co && (co[0] || co[1]) ? [co[0], co[1]] : null
}

/**
 * verticalQuadHalf: a billboard style 4 quad's half width and half height (world units, before the
 * anchor's scale), written in `out` (infinite-library equipment-pad-line.md Round 3, particle vertex
 * program 8b9fc04d, CONFIRMED form): height = 2c x size x scale x scaleY, width = 2c x size x scale x
 * scaleX x aspectRatio. `p.size` is already size x scale (`particleAt`), and `p.scaleY` carries the
 * aspect ratio (a sprite's convention there), so it is taken back out. The texture's own aspect
 * (dd5be119's 32x256 strip) plays no part: it stretches over the quad.
 */
export function verticalQuadHalf(p: Pick<LiveParticle, 'size' | 'scaleX' | 'scaleY' | 'aspect'>, out: [number, number]): [number, number] {
  const a = p.aspect && p.aspect > 0 ? p.aspect : 1
  out[0] = SPRITE_QUAD_HALF_EXTENT * p.size * p.scaleX * a
  out[1] = SPRITE_QUAD_HALF_EXTENT * p.size * (p.scaleY / a)
  return out
}

const VERTICAL_HALF: [number, number] = [0, 0]

/**
 * blackWhiteOf is a black/white point remap's uniform (FRAGMENT blackWhite): x the switch, y black,
 * z white, w the mid point (`<prefix>MidPoint`); a shader that declares no mid point gets the one
 * halfway between black and white, the plain linear remap.
 */
export function blackWhiteOf(c: Record<string, number[]>, enable: string, prefix: string): THREE.Vector4 {
  const black = num(c, `${prefix}BlackPoint`)
  const white = num(c, `${prefix}WhitePoint`, 0, 1)
  return new THREE.Vector4(num(c, enable), black, white, c[`${prefix}MidPoint`]?.[0] ?? (black + white) / 2)
}

/** System flags bit 21, "disable near fade" (Z-15 effe.xml "particle systems" flags). */
export const SYSTEM_DISABLE_NEAR_FADE = 1 << 21

/**
 * nearFarOf is system `s`'s uNearFar (VERTEX): near cutoff and range, far cutoff and range. A fade
 * the system does not carry, or a near fade its flags disable, has range 0 (off). 41fb083d's static
 * droplet sheets carry near fades of 0.2 + 1 (67b260b5) and 0.25 + 1 (88583dfe), so a camera inside
 * the column sees them fade out instead of filling the view.
 */
export function nearFarOf(s: IdleSystem): THREE.Vector4 {
  const near = s.nearFade && !(s.flags & SYSTEM_DISABLE_NEAR_FADE) ? s.nearFade : [0, 0]
  const far = s.farFade ?? [0, 0]
  // The near-fade depth is divided by the effect scale (effectSizeScaleInverse, CONFIRMED 0x14057f1aa,
  // Library effect-placement-flags.md 7b/7c): the same fade with its cutoff and range times the scale.
  const k = effectScaleOf(s)
  return new THREE.Vector4(near[0] * k, near[1] * k, far[0], far[1])
}

/**
 * effectScaleOf is system `s`'s effect instance scale (effect +0x34: the effe root's global size scale
 * x the creation scale, IdleSystem.effectScale); 1 when absent, zero, negative or not finite.
 */
export function effectScaleOf(s: Pick<IdleSystem, 'effectScale'>): number {
  const k = s.effectScale
  return typeof k === 'number' && Number.isFinite(k) && k > 0 ? k : 1
}

/**
 * cameraOffsetOf is system `s`'s uCameraOffset (VERTEX): its camera offset (the system record's +0x40,
 * cbParticleCachedConstants +20) times its size scale (cbParticleRenderConstants +104), the product
 * both particle vertex programs scale the shift by. 0 without one. The camo's first-person hand sprite
 * carries -0.1: drawn 0.1 units nearer the camera than its marker, clear of the closed hand.
 * INFERRED: the engine fills cbParticleRenderConstants.sizeScale from the system's size scale (the
 * factor the view already multiplies particle sizes by); its binder is not traced. CONFIRMED in both
 * listings (8b9fc04d line 892, 8807794a line 988): +104 is loaded once and read only by this shift,
 * beside effectSizeScaleInverse (+100), which scales only the near-fade depth (8b9fc04d line 1433);
 * the shifted center feeds the quad basis, the corners and the near-fade depth directly, with no
 * clamp against the camera or the near plane, so an offset longer than the distance to the camera
 * moves the particle behind it in the game too.
 */
export function cameraOffsetOf(s: IdleSystem): number {
  const o = s.cameraOffset
  // cbParticleRenderConstants.sizeScale = effect +0x34 x system +0x3c (CONFIRMED 0x14057f196, Library
  // effect-placement-flags.md 7b line "sizeScale"; libtool nearfade's rule), so the effect scale
  // enters the shift too.
  return typeof o === 'number' && Number.isFinite(o) ? o * (s.sizeScale || 1) * effectScaleOf(s) : 0
}

/** particleSwitch: a live A/B switch on window (`window.<name> = false` turns it off); on by default. */
function particleSwitch(name: '__it3dParticleCameraOffset' | '__it3dParticleNearFade'): boolean {
  return (globalThis as Record<string, unknown>)[name] !== false
}

/**
 * cameraOffsetUniform is system `s`'s uCameraOffset uniform: cameraOffsetOf, read on every draw
 * through the live switch `window.__it3dParticleCameraOffset` (false: 0, no shift). Only the
 * uniform's value changes, so turning it off or on recompiles nothing and adds no program variant.
 */
export function cameraOffsetUniform(s: IdleSystem): THREE.IUniform<number> {
  let base = cameraOffsetOf(s)
  return {
    get value() {
      return base !== 0 && particleSwitch('__it3dParticleCameraOffset') ? base : 0
    },
    set value(v: number) {
      base = v
    },
  }
}

/**
 * nearFarUniform is system `s`'s uNearFar uniform: nearFarOf, with its near fade dropped while the
 * live switch `window.__it3dParticleNearFade` is false (the lead's A/B on the near fade, which hides
 * the Frag's fireball systems 3 and 4 of 5251a763 from a camera 1 to 2 u away). Uniform only, as
 * cameraOffsetUniform.
 */
export function nearFarUniform(s: IdleSystem): THREE.IUniform<THREE.Vector4> {
  const on = nearFarOf(s)
  const off = new THREE.Vector4(0, 0, on.z, on.w)
  return {
    get value() {
      return particleSwitch('__it3dParticleNearFade') ? on : off
    },
    set value(v: THREE.Vector4) {
      on.copy(v)
      off.set(0, 0, v.z, v.w)
    },
  }
}

/** cameraOffsetShift: the world shift VERTEX gives a particle centered at `center` for uCameraOffset `offset` (its math, for tests). */
export function cameraOffsetShift(center: THREE.Vector3, camera: THREE.Vector3, offset: number, out = new THREE.Vector3()): THREE.Vector3 {
  out.subVectors(camera, center)
  if (offset === 0 || out.lengthSq() <= 1e-12) return out.set(0, 0, 0)
  return out.normalize().multiplyScalar(-offset)
}

/**
 * edgeFadeOf is system `s`'s uEdgeFade (VERTEX): x 1 when its emitter sets appearance bit 5 ("fade
 * when viewed edge-on"), y edgeFadeCutoff and z invEdgeFadeRange in radians from the emitter's
 * "angle fade cutoff" (+0xe0) and "angle fade range" (+0xdc), stored in degrees:
 * invEdgeFadeRange = 1 / max(range x pi/180, 1e-4), edgeFadeCutoff = cutoff x pi/180 (fill
 * 0x1408300b8..0x1408300f4; infinite-library camera-distance-curve.md, 2026-12-16, CONFIRMED); w 1
 * for a billboard style 0 sprite, whose quad normal is the camera's back axis. Absent angles are 0
 * (range 0, cutoff 0: no fade but within about 0.006 degrees of exactly edge-on).
 */
export function edgeFadeOf(s: IdleSystem): THREE.Vector4 {
  const em = s.emitter
  if (!(em.appearance & APPEARANCE_EDGE_FADE)) return new THREE.Vector4(0, 0, 0, 0)
  const deg = Math.PI / 180
  const range = Number.isFinite(em.angleFadeRange) ? em.angleFadeRange! * deg : 0
  const cutoff = Number.isFinite(em.angleFadeCutoff) ? em.angleFadeCutoff! * deg : 0
  return new THREE.Vector4(1, cutoff, 1 / Math.max(range, 1e-4), em.billboard === BILLBOARD_SCREEN && !s.render.model ? 1 : 0)
}

/**
 * edgeFadeAt is VERTEX's edge-on fade (its math, for tests): the factor on the alpha for a particle
 * whose center after the camera offset is `center`, seen from `eye`, its quad normal `normal`, under
 * uEdgeFade `u` (edgeFadeOf).
 */
export function edgeFadeAt(center: THREE.Vector3, eye: THREE.Vector3, normal: THREE.Vector3, u: THREE.Vector4): number {
  if (u.x <= 0.5) return 1
  const d = new THREE.Vector3().subVectors(center, eye)
  if (d.lengthSq() <= 1e-12 || normal.lengthSq() <= 1e-12) return 1
  const a = Math.acos(Math.min(1, Math.abs(d.normalize().dot(normal.clone().normalize()))))
  return Math.min(1, Math.max(0, (Math.PI / 2 - u.y - a) * u.z))
}

/** materialOf builds the shader material of system `s` (null while a texture is missing from it). */
export function materialOf(s: IdleSystem, files: EffectFiles, mode: Pool['mode']): THREE.ShaderMaterial | null {
  const r = s.render
  const program = programOf(s)
  const tex = (name: string) => r.textures.find((t) => t.name === name)
  const tint = program === 'tint'
  // The tint program's one texture is Tex_01, read at the base's slot (TINT_SHADER).
  const radial = program === 'radial'
  // Radial: its base is tex01 or Tex_01; 75d9ae29 has none, and its ripple noise stands in at the
  // base's slot (unread there: RADIAL_SHADER reads the ripple alone).
  const radialBase = radial ? (tex('tex01') ?? tex('Tex_01')) : undefined
  const base = tex('baseTexture') ?? (tint ? tex('Tex_01') : undefined) ?? (radial ? (radialBase ?? tex('ripplenoise')) : undefined)
  const flow = program === 'flow'
  const model = program === 'mesh'
  const heat = program === 'heat'
  // Lit (cd761c37, 3bdf674a, ...) is laid out as a sprite family: its base required, its alpha map,
  // normal map and heat textures optional (a normal map marks 3bdf674a's listing).
  const lit = program === 'lit'
  const selfPalette = program === 'selfpalette'
  // Plasma (7094f70e) is a sprite told apart only by its second noise (PLASMA_SHADER).
  const plasmaNoiseB = tex('plasmaNoiseTextureB')
  // The flow shader has no alpha map: its opacity is the base's alpha, on the base's frame.
  const alpha = flow ? base : tex('alphaMap')
  const palette = tex('paletteTexture')
  // The mesh-shaped lit shaders (3b1b7faf, 1d7dea76, 9d637765, 473c296e, 2e926792) carry the mesh
  // program's slide/scale/rotation preamble and its distortion map: their pixel program picks the
  // scrolled or plain UV per texture (baseMapUseScrollingUV, alphaMapUseScrollingUV,
  // normalMapUseScrollingUV) and adds the distortion sample times each texture's own strength, as
  // the mesh program does (9d637765 pixel 5cf40d1e lines 938-1000). They take MODEL_SHADER's UV
  // block too (litScroll).
  const litScroll = lit && tex('uvDistortionMap') !== undefined
  const dist = model || litScroll ? tex('uvDistortionMap') : undefined
  const heatMap = heat || lit ? tex('heatMap') : undefined
  const heatPalette = heat || lit ? tex('heatPaletteTexture') : undefined
  // The flow program is only laid out with its full texture set; the mesh program needs its
  // distortion map, its alpha map and palette being optional: its meshConstants have no palette or
  // tint field, color comes from the vertex color stream, and the fragment falls back on a missing
  // slot through uHasTex (infinite-library 5c7e1ae, which un-dropped Recharge's Dam pool systems on
  // a884766b and e2ec040c). A sprite-family shader the Library lays out from a subset of
  // baseTexture/alphaMap/paletteTexture (particle_look.go derivedLayout, the Frag's 4391da18) draws
  // without the missing ones too; heat adds heatMap and heatPaletteTexture.
  if (!base || (flow && !alpha) || (model && !dist) || (heat && (!heatMap || !heatPalette))) return null
  const alphaTex = alpha ?? base
  const paletteTex = palette ?? base
  const alphaName = flow ? 'baseTexture' : 'alphaMap'
  const c = r.constants
  const uniforms: Record<string, THREE.IUniform> = {
    uFacing: { value: mode === 'facing' ? 1 : mode === 'parallel' ? 2 : mode === 'local' ? 3 : mode === 'localVertical' ? 4 : mode === 'vertical' ? 6 : mode === 'meshFacing' ? (s.emitter.billboard === BILLBOARD_CAMERA ? 8 : 7) : 0 },
    uSpriteShift: { value: new THREE.Vector2(...spriteRectOf(s, mode).slice(2, 4)) },
    // The base and alpha maps with their mip chains (EffectFiles.texture `mips`, read by layerAt).
    uBase: { value: files.texture(base.file, base.srgb, true) },
    uAlpha: { value: files.texture(alphaTex.file, alphaTex.srgb, true) },
    uPalette: { value: files.texture(paletteTex.file, paletteTex.srgb) },
    uHasTex: { value: new THREE.Vector2(alpha ? 1 : 0, palette ? 1 : 0) },
    uBaseMono: { value: base.mono ? 1 : 0 },
    uEdgeFade: { value: edgeFadeOf(s) },
    uLayers: { value: new THREE.Vector2(Math.max(1, base.layers), Math.max(1, alphaTex.layers)) },
    uFrames: { value: new THREE.Vector2(Math.max(1, num(c, 'baseTexture_texture_frameCount', 0, 1)), Math.max(1, num(c, `${alphaName}_texture_frameCount`, 0, 1))) },
    uBaseXf: { value: vec4Of(c, 'baseTexture_texture_transform') },
    uAlphaXf: { value: vec4Of(c, `${alphaName}_texture_transform`) },
    uFlags: { value: new THREE.Vector4(num(c, 'baseTextureInvert'), num(c, 'useAlphaMapRed'), num(c, 'alphaTextureInvert'), flow ? 1 : num(c, 'SYNC_TEXTURE_ANIM')) },
    uAlphaAnim: { value: new THREE.Vector4(num(c, 'alphaMapFrameIndex'), num(c, 'alphaMapAnimationRate'), 0, 0) },
    uBaseBW: { value: blackWhiteOf(c, 'ALBEDO_BLACK_WHITE_POINT', 'baseTexture') },
    uAlphaBW: { value: blackWhiteOf(c, 'ALPHA_BLACK_WHITE_POINT', 'alphaTexture') },
    uDesaturation: { value: num(c, 'baseTextureDesaturation') },
    uPaletteFrames: { value: Math.max(1, num(c, 'paletteTexture_texture_frameCount', 0, 1)) },
    uPaletteDepth: { value: Math.max(1, paletteTex.layers) },
    uSingleChannel: { value: num(c, 'singleChannelColor') },
    uNearFar: nearFarUniform(s),
    uFadeDepth: PARTICLE_FADE_DEPTH,
    uCameraOffset: cameraOffsetUniform(s),
    uExposure: { value: 1 },
    uAlphaScale: { value: r.blendMode === 5 ? num(c, 'premultiplied_alpha_scale', 0, 1) : 1 },
  }
  if (selfPalette) uniforms.uSelfPaletteXf = { value: vec4Of(c, 'paletteTexture_texture_transform') }
  if (radial && base) {
    // The second texture tex02 / Texture_02 (455c929b reads it; the others bind it unread), and
    // 455c929b's alpha map and palette on samplers of their own (infinite-library 250aee0).
    const t2 = tex('tex02') ?? tex('Texture_02')
    const alpha = tex('Tex_Alpha')
    const palette = tex('Tex_Palette')
    const ripple = tex('ripplenoise')
    const mask = tex('mask_tex')
    const mask2 = tex('mask2_tex')
    const bind = (t: typeof base | undefined) => files.texture((t ?? base).file, (t ?? base).srgb)
    const layers = (t: typeof base | undefined) => Math.max(1, (t ?? base).layers)
    const frames = (t: typeof base | undefined, name: string) => (t ? Math.max(1, num(c, `${name}_texture_frameCount`, 0, 1)) : 1)
    const xf = (t: typeof base | undefined, name: string) => (t ? vec4Of(c, `${name}_texture_transform`) : new THREE.Vector4(1, 1, 0, 0))
    uniforms.uRadialTex1 = { value: bind(radialBase) }
    uniforms.uRadialTex2 = { value: bind(t2) }
    uniforms.uRadialRipple = { value: bind(ripple) }
    uniforms.uRadialMask = { value: bind(mask) }
    uniforms.uRadialMask2 = { value: bind(mask2) }
    uniforms.uRadialTex1Xf = { value: xf(radialBase, radialBase?.name ?? '') }
    uniforms.uRadialTex2Xf = { value: xf(t2, t2?.name ?? '') }
    uniforms.uRadialRippleXf = { value: xf(ripple, 'ripplenoise') }
    uniforms.uRadialMaskXf = { value: xf(mask, 'mask_tex') }
    uniforms.uRadialMask2Xf = { value: xf(mask2, 'mask2_tex') }
    uniforms.uRadialTex1Layers = { value: layers(radialBase) }
    uniforms.uRadialTex1Frames = { value: frames(radialBase, radialBase?.name ?? '') }
    uniforms.uRadialTex2Layers = { value: layers(t2) }
    uniforms.uRadialTex2Frames = { value: frames(t2, t2?.name ?? '') }
    uniforms.uRadialRippleLayers = { value: layers(ripple) }
    uniforms.uRadialRippleFrames = { value: frames(ripple, 'ripplenoise') }
    uniforms.uRadialMaskLayers = { value: layers(mask) }
    uniforms.uRadialMask2Layers = { value: layers(mask2) }
    uniforms.uRadialMasks = { value: new THREE.Vector2(mask ? 1 : 0, mask2 ? 1 : 0) }
    uniforms.uRadialTex2Flags = { value: new THREE.Vector2(alpha ? 1 : 0, palette ? 1 : 0) }
    uniforms.uRadialAlpha = { value: bind(alpha) }
    uniforms.uRadialPalette = { value: bind(palette) }
    uniforms.uRadialAlphaXf = { value: xf(alpha, 'Tex_Alpha') }
    uniforms.uRadialPaletteXf = { value: xf(palette, 'Tex_Palette') }
    uniforms.uRadialAlphaLayers = { value: layers(alpha) }
    uniforms.uRadialAlphaFrames = { value: frames(alpha, 'Tex_Alpha') }
    uniforms.uRadialPaletteLayers = { value: layers(palette) }
    uniforms.uRadialTexFactors = { value: new THREE.Vector4(num(c, 'Tex_Alpha_Mult', 0, 1), num(c, 'Tex_Alpha_Pow', 0, 1), num(c, 'Tex_02_Mult', 0, 1), num(c, 'Tex_02_Pow', 0, 1)) }
    uniforms.uRadialTexFactors2 = { value: new THREE.Vector4(num(c, 'Tex_01_Mult', 0, 1), num(c, 'Tex_01_Pow', 0, 1), num(c, 'Palette_Offset_Mult', 0, 1), num(c, 'Palette_Offset_Pow', 0, 1)) }
    uniforms.uRadialUsePalette = { value: num(c, 'Use_Palette', 0, 1) }
    uniforms.uRadialHasTex1 = { value: radialBase ? 1 : 0 }
    uniforms.uRadialHasRipple = { value: ripple ? 1 : 0 }
    // 84b96a4d: Tex_03 + its screen-space Texture_02 camera-distance V multiplier (above).
    const tex3 = tex('Tex_03')
    uniforms.uRadialTex3 = { value: bind(tex3) }
    uniforms.uRadialTex3Xf = { value: xf(tex3, 'Tex_03') }
    uniforms.uRadialTex3Layers = { value: layers(tex3) }
    uniforms.uRadialHasTex3 = { value: tex3 ? 1 : 0 }
    uniforms.uRadialTex3Factors = { value: new THREE.Vector4(num(c, 'Tex_03_Mult', 0, 1), num(c, 'Tex_03_Pow', 0, 1), 0, 0) }
    uniforms.uRadialCamDist = {
      value: new THREE.Vector4(num(c, 'CamDist_Min'), num(c, 'CamDist_Max'), num(c, 'V_mult_01', 0, 1), num(c, 'V_mult_02', 0, 1)),
    }
  }
  if (tint) {
    uniforms.uTintTex = { value: new THREE.Vector4(num(c, 'Tex_01_Mult'), num(c, 'Tex_01_Pow', 0, 1), num(c, 'tex01_randomizeUVs'), 0) }
    uniforms.uTintMin = { value: new THREE.Vector4(num(c, 'tint_min', 0), num(c, 'tint_min', 1), num(c, 'tint_min', 2), 1) }
    uniforms.uTintMax = { value: new THREE.Vector4(num(c, 'tint_max', 0), num(c, 'tint_max', 1), num(c, 'tint_max', 2), 1) }
    uniforms.uTintMult = { value: new THREE.Vector4(num(c, 'tint_mult_min'), num(c, 'tint_mult_max'), num(c, 'randomMult'), num(c, 'randomColor')) }
  }
  const colorFade = !plasmaNoiseB && colorDepthFades(r.shader, c, r.appearance)
  if (colorFade) {
    uniforms.uPlasmaFade = { value: new THREE.Vector4(depthFadeRangeOf(r.shader, c, s), num(c, 'DepthFadeInvert'), num(c, 'DepthFadeExponent', 0, 1), depthFadeInscatterOf(r.blendMode)) }
    const snap = sharedWaterSnapshot().uniforms
    uniforms.uWaterDepth = snap.uWaterDepth
    uniforms.uWaterSnap = snap.uWaterSnap
    uniforms.uWaterCam = snap.uWaterCam
  }
  if (plasmaNoiseB) {
    uniforms.uPlasmaNoiseB = { value: files.texture(plasmaNoiseB.file, plasmaNoiseB.srgb) }
    uniforms.uPlasmaNoiseBLayers = { value: Math.max(1, plasmaNoiseB.layers) }
    uniforms.uPlasmaNoiseBFrames = { value: Math.max(1, num(c, 'plasmaNoiseTextureB_texture_frameCount', 0, 1)) }
    uniforms.uPlasmaFade = { value: new THREE.Vector4(num(c, 'DepthFadeRange'), num(c, 'DepthFadeInvert'), num(c, 'DepthFadeExponent', 0, 1), num(c, 'plasmaValueMultiplier', 0, 1)) }
    uniforms.uPlasmaSlide = { value: new THREE.Vector4(num(c, 'plasmaNoiseASlideU'), num(c, 'plasmaNoiseASlideV'), num(c, 'plasmaNoiseBSlideU'), num(c, 'plasmaNoiseBSlideV')) }
    // An export from before the two flags were read has neither: every particle of the shader sets
    // the first (61 of 61 prt3 tags) and 57 set the second, so absent is on.
    uniforms.uPlasmaMode = { value: new THREE.Vector2(num(c, 'plasmaDepthFadeAsPaletteV', 0, 1), num(c, 'plasmaDistortRandomOffset', 0, 1)) }
    uniforms.uPlasmaTime = PARTICLE_GAME_TIME
    if (plasmaDepthFades(c, r.appearance)) {
      // The shared scene snapshot's uniform objects: every reader sees this render's copy.
      const snap = sharedWaterSnapshot().uniforms
      uniforms.uWaterDepth = snap.uWaterDepth
      uniforms.uWaterSnap = snap.uWaterSnap
      uniforms.uWaterCam = snap.uWaterCam
    }
  }
  if (dist) {
    uniforms.uDist = { value: files.texture(dist.file, dist.srgb) }
    uniforms.uDistXf = { value: vec4Of(c, 'uvDistortionMap_texture_transform') }
    uniforms.uSlide = { value: new THREE.Vector4(num(c, 'basemapSlideU'), num(c, 'basemapSlideV'), num(c, 'uvDistortionMapSlideU'), num(c, 'uvDistortionMapSlideV')) }
    uniforms.uScale = { value: new THREE.Vector4(num(c, 'basemapScaleU', 0, 1) || 1, num(c, 'basemapScaleV', 0, 1) || 1, num(c, 'basemapScaleRateU'), num(c, 'basemapScaleRateV')) }
    uniforms.uScroll = { value: new THREE.Vector4(num(c, 'basemapRotationRate'), num(c, 'basemapRandomOffset'), num(c, 'uvDistortionRandomOffset'), num(c, 'distortionMapIsZeroCentered')) }
    uniforms.uDistort = { value: new THREE.Vector4(num(c, 'baseMapUVDistortionStrength'), num(c, 'alphaMapUVDistortionStrength'), num(c, 'baseMapUseScrollingUV'), num(c, 'alphaMapUseScrollingUV')) }
    uniforms.uFresnel = { value: new THREE.Vector4(num(c, 'fresnelIntensity', 0, 1), num(c, 'fresnelPower', 0, 1), num(c, 'opacityMin'), num(c, 'fresnelInvert')) }
    uniforms.uDistSigned = { value: dist.signed ? 1 : 0 }
  }
  if (lit) {
    const normalMap = tex('normalMap')
    const n = normalMap ?? base
    uniforms.uLitMat = { value: new THREE.Vector4(num(c, 'overrideMetallic'), num(c, 'overrideRoughness', 0, 1), num(c, 'nonMetalIor', 0, 1.45), 0) }
    // z and w on with a normal map: 3bdf674a's listing (the sun's specular, the (1 - F) ambient),
    // except on a shader whose forward listing has no added term (LIT_LIGHT_MULTIPLY_ONLY).
    const addTerms = normalMap && !LIT_LIGHT_MULTIPLY_ONLY.has(r.shader) ? 1 : 0
    uniforms.uLitFlags = { value: new THREE.Vector4(normalMap ? 1 : 0, num(c, 'flipNormalMapY'), addTerms, addTerms) }
    // Kept current by ParticlePools.end from the scene's sun and the effect's nearest probe.
    uniforms.uSunDir = { value: new THREE.Vector3(0, 1, 0) }
    uniforms.uSun = { value: new THREE.Vector3(1, 1, 1) }
    uniforms.uEnv = { value: null }
    uniforms.uNormal = { value: files.texture(n.file, n.srgb) }
    uniforms.uNormalLayers = { value: Math.max(1, n.layers) }
    uniforms.uNormalXf = { value: vec4Of(c, 'normalMap_texture_transform') }
    uniforms.uNormalFrames = { value: Math.max(1, num(c, 'normalMap_texture_frameCount', 0, 1)) }
    uniforms.uNormalStrength = { value: num(c, 'normalMapStrength', 0, 1) }
    // x normalMapUseScrollingUV, y normalMapUVDistortionStrength (litScroll; 9d637765, 2e926792).
    uniforms.uNormalScroll = { value: new THREE.Vector2(num(c, 'normalMapUseScrollingUV'), num(c, 'normalMapUVDistortionStrength')) }
  }
  if (heatMap && heatPalette) {
    uniforms.uHeat = { value: files.texture(heatMap.file, heatMap.srgb) }
    uniforms.uHeatPalette = { value: files.texture(heatPalette.file, heatPalette.srgb) }
    uniforms.uHeatXf = { value: vec4Of(c, 'heatMap_texture_transform') }
    uniforms.uHeatLayers = { value: Math.max(1, heatMap.layers) }
    uniforms.uHeatFrames = { value: Math.max(1, num(c, 'heatMap_texture_frameCount', 0, 1)) }
    uniforms.uHeatParams = { value: new THREE.Vector4(num(c, 'heatFalloff', 0, 1) || 1, num(c, 'heatIntensity'), num(c, 'heatAffectsAlpha'), 0) }
    uniforms.uHeatBW = {
      value: new THREE.Vector4(
        num(c, 'HEAT_BLACK_WHITE_POINT'),
        num(c, 'heatTextureBlackPoint'),
        num(c, 'heatTextureWhitePoint', 0, 1),
        num(c, 'heatTextureMidPoint', 0, 0.5),
      ),
    }
  }
  const blendEntry = particleBlendOf(r.blendMode)
  // doubleSided: either the emitter's own appearance bit 6, or the particle look's (prt3,
  // render.appearance) OWN bit 0 of its OWN bitfield, OR'd together (infinite-library effects.js
  // materialOf: many single-walled mesh domes and sprite emitters set double-sided on the prt3
  // asset rather than on the effe emitter; checking the emitter alone backface-culled them).
  const doubleSided = (s.emitter.appearance & APPEARANCE_DOUBLE_SIDED) !== 0 || (r.appearance & RENDER_APPEARANCE_DOUBLE_SIDED) !== 0
  const defines: Record<string, string> = {}
  if (model || litScroll) defines.MODEL_SHADER = ''
  // The fresnel opacity is the mesh program's (96db07b6, fresnelIntensity/Power, opacityMin,
  // fresnelInvert); a mesh shader without fresnelIntensity (1b9b5020) has none.
  // A sprite-core shader with the same term draws it on its mesh too (c7e13323, the Plasma Pistol's
  // charged shot cone: pixel shbc 8df1ab91 lines 1002-1020; particle_look.go fresnelCores).
  const meshFresnel = (model || !!r.model) && c.fresnelIntensity !== undefined && num(c, 'fresnelIntensity') !== 0
  if (meshFresnel) defines.MESH_FRESNEL = ''
  if (meshFresnel && !dist) {
    uniforms.uFresnel = { value: new THREE.Vector4(num(c, 'fresnelIntensity', 0, 1), num(c, 'fresnelPower', 0, 1), num(c, 'opacityMin'), num(c, 'fresnelInvert')) }
  }
  if (heatMap && heatPalette) defines.HEAT_SHADER = ''
  if (lit) {
    defines.LIT_SHADER = ''
    defines.LIT_NO_ENV = '' // until ParticlePools.end binds a probe (litEnv)
  }
  if (selfPalette) defines.SELFPALETTE_SHADER = ''
  if (tint) defines.TINT_SHADER = ''
  if (radial) defines.RADIAL_SHADER = ''
  if (plasmaNoiseB) defines.PLASMA_SHADER = ''
  if (plasmaNoiseB && plasmaDepthFades(c, r.appearance)) defines.PLASMA_DEPTH_FADE = ''
  if (colorFade) defines.COLOR_DEPTH_FADE = ''
  // The flow warp and frame blend: a sprite-core shader that carries flowStrength and its flow map
  // (particle_look.go flowCores, schema 117: c8fefad4, 9c8f6a88), and the flow program itself
  // (0461c4a7: "the base read twice at offsets from two oflowmap layers and blended, then the
  // palette", pixel lines 807-867, infinite-library SOLVED.md "Pixel program tracer"; all 70 of its
  // prt3 carry a flowStrength of 0.005 to 0.125). The flow program has no alpha map: its alpha is the
  // blended base's own (INFERRED: one base read gives both), so it takes the flow-pushed alpha reads.
  const flowMap = !model && c.flowStrength !== undefined ? tex('oflowmap') : undefined
  if (flowMap) {
    defines.FLOW_BLEND = ''
    uniforms.uFlowMap = { value: files.texture(flowMap.file, flowMap.srgb) }
    uniforms.uFlowLayers = { value: Math.max(1, flowMap.layers) }
    uniforms.uFlow = { value: new THREE.Vector4(Math.max(1, num(c, 'oflowmap_texture_frameCount', 0, 1)), num(c, 'flowStrength'), num(c, 'oflowLooped'), flow ? 1 : num(c, 'flowAffectsAlpha')) }
    uniforms.uFlowXf = { value: vec4Of(c, 'oflowmap_texture_transform') }
    uniforms.uFlowSigned = { value: flowMap.signed ? 1 : 0 }
  }
  const blendState = particleBlendState(r.blendMode)
  const material = drawOnce(new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    defines,
    uniforms,
    transparent: blendState.transparent,
    depthWrite: blendState.depthWrite,
    side: doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    blending: blendState.blending,
    blendEquation: blendEntry.equation,
    blendSrc: blendEntry.src,
    blendDst: blendEntry.dst,
    // Canvas alpha stays untouched by every rank (particleBlendTable's comment).
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  }))
  // The material's exposure override: a uniform of the one program, its value from the view's
  // exposure at each draw (no new program per effect). disableExposure ranks (2 multiply, 4
  // double_multiply, 7 multiply_add; CONFIRMED, infinite-library sweep-blend.md postprocess byte)
  // skip the auto-exposure multiply outright regardless of the look's own useExposureOverride tag:
  // a multiply blend must darken the same amount at any view exposure.
  const share = DISABLE_EXPOSURE_RANKS.has(r.blendMode) ? 0 : particleExposureShare(c)
  if (share !== 1) {
    material.onBeforeRender = (renderer) => {
      material.uniforms.uExposure.value = shieldExposure(share, renderer.toneMappingExposure)
    }
  }
  return material
}

/**
 * plasmaDepthFades: a plasma material (7094f70e) fades into its threshold against the scene depth
 * (PLASMA_DEPTH_FADE): its DepthFadeRange is above 0. INFERRED that the engine's
 * cbParticleCachedConstants.depthFadeEnabled is set exactly then (a range of 0 would divide by 0;
 * infinite-library oddball-effect-chain.md 13.1). The pools that draw one keep the scene snapshot
 * (`water3d.makeWaterProbe`) taken each render.
 */
export function plasmaDepthFades(c: Record<string, number[]>, appearance?: number): boolean {
  return depthFadeEnabled(appearance) && num(c, 'DepthFadeRange') > 0
}

/**
 * RENDER_APPEARANCE_DEPTH_FADE: the prt3's own appearance flags (+0x10, `IdleRender.appearance`)
 * bit 2, which the emitter's cached-constants fill copies into cbParticleCachedConstants
 * .depthFadeEnabled (0x14082ffe8 at 0x14083007b; infinite-library decode/oddball-materials
 * 5c00ddf9, oddball-materials.md section 4, CONFIRMED). The Oddball flames 0x85 and arcs 0x84 have
 * it; the starburst 0x80 and the shells ef15af85/0330b15f 0x91 do not.
 */
export const RENDER_APPEARANCE_DEPTH_FADE = 1 << 2

/** depthFadeEnabled: the depth fade's switch (RENDER_APPEARANCE_DEPTH_FADE); an export without the prt3's flags keeps the range test alone. */
export function depthFadeEnabled(appearance: number | undefined): boolean {
  return appearance === undefined || (appearance & RENDER_APPEARANCE_DEPTH_FADE) !== 0
}

/** The flame flipbook shader (flipbook read through a 2D palette, flow map). */
export const FLAME_SHADER = 'c8fefad4'

/** The particle-model shader, quads and meshes (the broken shield's crackle b7ebbb87). */
export const PARTICLE_MODEL_SHADER = 'e2ec040c'

/**
 * PARTICLE_GAME_TIME: the film's time in seconds, one shared uniform object for the programs that
 * scroll on the engine's clock (cbPerView TimeRepeatEvery4Hours) and not on a particle's age. Set
 * once a frame by the action scene (`ActionScene3d.update`), so a pause or a seek shows its own moment.
 */
export const PARTICLE_GAME_TIME: { value: number } = { value: 0 }

/** The common sprite shader (base, alpha map and palette; the Spike's red glow c862e267, the Oddball starburst c18204c9). */
export const SPRITE_SHADER = 'e478aa64'

/**
 * The derived sprite shader (base and palette, particle_look.go derivedLayout): the Frag ground
 * blast's flash sprite 38fb540b (DepthFadeRange 0.2) and its expanding sphere c9316f79 (pmdf
 * a16ed9b7, 0.5), both with appearance bit 2 set; 253 prt3 bind it. Its forward pixel program 41a9bb4d
 * (entry 0) ends with the same depth-fade lerp pair (L693-L744 the fade, L925-L937 the lerps), with
 * the range times cbParticleRenderConstants.sizeScale (reg 6 .z, L696-L697, L724-L726:
 * t = (sceneDepth - TEXCOORD3.z) / (DepthFadeRange x sizeScale)) and DepthFadeAsVCoord forcing the
 * fade to 1 (L736-L740), CONFIRMED from the listing (libtool shader 4391da18 -stage pixel).
 */
export const DERIVED_SPRITE_SHADER = '4391da18'

/**
 * The shaders whose pixel programs end with the same depth-fade lerp pair: rgb = lerp(rgb, rgb x
 * fade, 1 - ecInscatterScale), a = lerp(a, a x fade, ecInscatterScale), fade = sat((sceneDepth -
 * particleDepth) / DepthFadeRange) (inverted by DepthFadeInvert) ^ DepthFadeExponent, 1 while the
 * prt3's depth fade is off (infinite-library oddball-effect-chain.md 13.1). c8fefad4: pixel 98683624
 * L459-L512. e478aa64: pixel 1e0b2286 L684-735 (the fade; cbEngineConstants.ecInscatterScale is
 * reg 0 .y) and L913-926 (the lerps), CONFIRMED from the listing. e2ec040c: pixel f3b6d27e %116-%165
 * (the fade) and %396-%411 (the lerps), CONFIRMED; 173 of its 202 particles fade, six inverted: the
 * broken shield's crackle b7ebbb87 (0.1 wu, inverted) shows only where the quad meets the armor and
 * is gone 0.1 wu in front of it. Which channel fades follows the
 * draw's engine-constants entry (depthFadeInscatterOf), not the shader family.
 */
const COLOR_DEPTH_FADE_SHADERS: ReadonlySet<string> = new Set([FLAME_SHADER, SPRITE_SHADER, PARTICLE_MODEL_SHADER, DERIVED_SPRITE_SHADER])

/**
 * depthFadeRangeOf: the depth fade's range (uPlasmaFade.x) for system `s`: DepthFadeRange times the
 * system's sizeScale (effect scale x system +0x3c, cameraOffsetOf's product), as every
 * COLOR_DEPTH_FADE_SHADERS listing divides by it (cbParticleRenderConstants.sizeScale x
 * DepthFadeRange, CONFIRMED with libtool dxslice -from cb:DepthFadeRange: e478aa64 1e0b2286 L716,
 * c8fefad4 98683624 L777, e2ec040c f3b6d27e L781, 4391da18 41a9bb4d L725). Other shaders (the plasma
 * program, not read for it) keep the bare range.
 */
export function depthFadeRangeOf(shader: string | undefined, c: Record<string, number[]>, s: Pick<IdleSystem, 'sizeScale' | 'effectScale'>): number {
  const range = num(c, 'DepthFadeRange')
  if (shader === undefined || !COLOR_DEPTH_FADE_SHADERS.has(shader)) return range
  const k = s.sizeScale
  return range * (typeof k === 'number' && Number.isFinite(k) && k > 0 ? k : 1) * effectScaleOf(s)
}

/**
 * depthFadeInscatterOf: the draw's cbEngineConstants.ecInscatterScale for blend rank `rank`, the k
 * of the depth-fade lerp pair (COLOR_DEPTH_FADE_SHADERS): 0 on entries 2 and 3, which ranks 1
 * (additive) and 9 (add_src_times_srcalpha) bind, so their COLOR fades; 1 on every other entry the
 * exe sets (ranks 0, 2-8, 10; +1 for the noFog bit keeps the scale), so their ALPHA fades
 * (infinite-library sweep-blend.md section 4 table and "What each engine-constant flag does",
 * CONFIRMED for ranks 0-10; ranks 11 and up are not read, INFERRED 1). The Spike's glow c862e267
 * (rank 3, material flags 0x4, entry 1 = (0, 1, 0, 0)) fades its alpha (grenade-theater.md 625).
 */
export function depthFadeInscatterOf(rank: number): number {
  return rank === BLEND_ADDITIVE || rank === BLEND_ADD_SRC_ALPHA ? 0 : 1
}

/**
 * colorDepthFades: a material of a COLOR_DEPTH_FADE_SHADERS shader fades against the scene depth
 * (COLOR_DEPTH_FADE; its color or its alpha, depthFadeInscatterOf) when its prt3 turns the fade on
 * and its DepthFadeRange is above 0, the range read from the tag's own constant: the Oddball's flames
 * 029c944c (1.0 wu) and b6946b1f (0.125 wu), the Spike's red glow c862e267 (0.8 wu). e478aa64's
 * DepthFadeAsVCoord ($Globals byte 16, 1e0b2286 L728-731) forces the fade to 1.
 */
export function colorDepthFades(shader: string | undefined, c: Record<string, number[]>, appearance?: number): boolean {
  if (shader === undefined || !COLOR_DEPTH_FADE_SHADERS.has(shader)) return false
  if ((shader === SPRITE_SHADER || shader === DERIVED_SPRITE_SHADER) && num(c, 'DepthFadeAsVCoord') !== 0) return false
  return depthFadeEnabled(appearance) && num(c, 'DepthFadeRange') > 0
}

/**
 * particleExposureShare: how much of the view's exposure a particle material takes. Its pixel
 * program ends with m = color x pvExposure and, when the material sets useExposureOverride,
 * out = color + exposureAmount x (m - color) (e2ec040c shbc f3b6d27e, %439-%468; the same tail in
 * 9b1c511e, 0461c4a7 and 96db07b6, infinite-library shader-input-ledger.md §7): the share is
 * exposureAmount with the override, 1 without it. The output pass exposes every material after
 * the draw, so the pool multiplies by `shieldExposure(share, view)` (1 at share 1; 1 / view at 0,
 * the raw color). The broken shield's crackles (prt3 b7ebbb87) set the override with amount 0.
 */
export function particleExposureShare(c: Record<string, number[]>): number {
  return num(c, 'useExposureOverride') !== 0 ? num(c, 'exposureAmount') : 1
}

/**
 * DISABLE_EXPOSURE_RANKS: the blend ranks whose color skips the view's auto-exposure multiply
 * (CONFIRMED, infinite-library sweep-blend.md, the postprocess disableExposure bit): multiply (2),
 * double_multiply (4) and multiply_add (7). `materialOf` forces their exposure share to 0
 * (shieldExposure's raw-color case) regardless of the look's own useExposureOverride tag.
 */
const DISABLE_EXPOSURE_RANKS: ReadonlySet<number> = new Set([2, 4, 7])

/** The scene's light a lit particle program reads (LIT_SHADER): its sun and its probe at a point. */
export interface ParticleLight {
  sun: () => THREE.DirectionalLight | null
  envAt: (position: THREE.Vector3) => THREE.Texture | null
}

/**
 * litEnv binds `env` (a PMREM, null for none) to a lit material: its cube-UV defines from the
 * texture's height (three's own generateCubeUVSize), LIT_NO_ENV without one; the program is
 * recompiled only when that changes.
 */
export function litEnv(m: THREE.ShaderMaterial, env: THREE.Texture | null): void {
  if (m.uniforms.uEnv.value === env) return
  m.uniforms.uEnv.value = env
  const h = (env?.image as { height?: number } | undefined)?.height ?? 0
  const d = m.defines as Record<string, string | number>
  const before = `${d.LIT_NO_ENV}|${d.CUBEUV_MAX_MIP}`
  if (env && h > 0) {
    const maxMip = Math.log2(h) - 2
    delete d.LIT_NO_ENV
    d.ENVMAP_TYPE_CUBE_UV = ''
    d.CUBEUV_MAX_MIP = `${maxMip.toFixed(1)}`
    d.CUBEUV_TEXEL_HEIGHT = `${(1 / h).toPrecision(9)}`
    d.CUBEUV_TEXEL_WIDTH = `${(1 / (3 * Math.max(2 ** maxMip, 7 * 16))).toPrecision(9)}`
  } else {
    d.LIT_NO_ENV = ''
    delete d.ENVMAP_TYPE_CUBE_UV
    delete d.CUBEUV_MAX_MIP
    delete d.CUBEUV_TEXEL_HEIGHT
    delete d.CUBEUV_TEXEL_WIDTH
  }
  if (`${d.LIT_NO_ENV}|${d.CUBEUV_MAX_MIP}` !== before) m.needsUpdate = true
}

const SUN_AT = new THREE.Vector3()
const SUN_TO = new THREE.Vector3()

/** litSun sets a lit material's sun from `sun` (none: no sun). */
export function litSun(m: THREE.ShaderMaterial, sun: THREE.DirectionalLight | null): void {
  const dir = m.uniforms.uSunDir.value as THREE.Vector3
  const col = m.uniforms.uSun.value as THREE.Vector3
  if (!sun) {
    col.set(0, 0, 0)
    return
  }
  sun.getWorldPosition(SUN_AT)
  sun.target.getWorldPosition(SUN_TO)
  dir.subVectors(SUN_AT, SUN_TO).normalize()
  col.set(sun.color.r, sun.color.g, sun.color.b).multiplyScalar(sun.intensity)
}

const LOCAL = new THREE.Matrix4()
const WORLD = new THREE.Matrix4()
/** A style-10 mesh's axes in the marker's frame (Pools.write 'meshLocal'): its x on X, its y on Z, its z on -Y. */
const MESH_LOCAL = new THREE.Matrix4().makeBasis(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, -1, 0))
/**
 * STYLE_TEN_YZ: a style-10 mesh on the basis the particle-model vertex program builds from
 * emitterToWorldMatrix registers 1 and 2 (4391da18 vertex 422b6e85 lines 1141-1176: world = A hx +
 * B hy + (A x B) hz), read as that matrix's columns: HLSL packs a column_major float3x4 one column
 * per register, and the program uses its sibling emitterRenderMatrix that way (registers 11 to 14,
 * columns 0, 1, 2 and the translation; infinite-library dam-pool-mesh-particles.md). So A is the
 * emitter's Y and B its Z, A x B its X, in Halo axes; the mesh file is in GLB axes (gx, gy, gz) =
 * (hx, hz, -hy) (internal/weapons idle_effects.go), so gx goes on Y (GLB -z), gy on X, gz on -Z
 * (GLB -y). A flat mesh's normal (Halo z) lies on the emitter's X, the axis the particle's spin
 * turns about (Pools.write). CONFIRMED the packing and the program's sum; INFERRED that the
 * registers hold the emitter's own frame (the matrix is filled on the CPU). Used by the map-placed
 * effects (Recharge's Dam pool 52dcca45, seen against Jordan's footage); the weapons keep
 * MESH_LOCAL, fitted to the Energy Sword in infinite-library ede2f16, until the two are reconciled.
 *
 * The particle's rotation turns the mesh about the emitter's X (EMITTER_X, the flat mesh's normal
 * on this basis), not about the particle's direction: the two differ only when the direction is not
 * the emitter's X. Recharge's rain (effects 968b70d0 and 47bd9701, prt3 1dfd4f5c and 1b6fb6b7) is
 * the case that tells them apart: each particle is a raindrop mesh, a long streak rising from a
 * small splash disc (3709ba25: streak along mesh x, 1.22 long; d97b87bb: streak along mesh y, 2.26
 * long), placed on a flat spawn sheet (968b70d0 unrotated on the pit floor, 47bd9701 pitched up by
 * pi/2 at z 6.68), direction (0.707, 0, -0.707) and a constant rotation of a quarter turn on both.
 * Turned about the emitter's X, both drops stand upright with the disc flat on the sheet (one rule
 * for two meshes authored on different axes, under two different frames); turned about the
 * direction, both lean 60 degrees and show their discs face-on, the soft round blobs of Jordan's
 * bridge side-by-side (2026-12-01). INFERRED: the vertex program's spin axis (Rodrigues axis
 * buf[+128], infinite-library dam-pool-mesh-particles.md) comes from the GPU particle update, which
 * is not traced; the Dam pool's style-10 meshes (direction (1, 0, 0), the emitter's X) are unchanged.
 */
const STYLE_TEN_YZ = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, -1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, -1, 0))

/**
 * STYLE_TEN_MESH_SHADERS: the shaders whose style-10 mesh vertex programs the Library read and
 * CONFIRMED on STYLE_TEN_YZ (infinite-library oddball-materials.md section 3, branch
 * decode/oddball-materials 486e318b): 9c8f6a88 (vertex 8b9fc04d / 422b6e85, L1138-1194, L1340-1354)
 * and 1b9b5020 (vertex 1b9b2328 / 5eac8a94, the same branch at L1230-1259). Mesh x goes to the
 * emitter's left, y to its up, z to its forward, times rec[+12]. With the Oddball skull's relative
 * angles (0, +pi/2, -pi/2) that lands the skull shells ef15af85 and 0330b15f unrotated in fx_root's
 * frame. Pools that draw style-10 meshes on MESH_LOCAL (the weapon idle pools, fitted to the
 * Energy Sword) take STYLE_TEN_YZ for these shaders only, so the sword keeps its basis until the
 * two are reconciled.
 */
export const STYLE_TEN_MESH_SHADERS: ReadonlySet<string> = new Set(['9c8f6a88', '1b9b5020'])

/** styleTenMeshOf: whether system `s` drawn in `mode` takes STYLE_TEN_YZ (STYLE_TEN_MESH_SHADERS) on a pool whose rule is MESH_LOCAL. */
export function styleTenMeshOf(s: IdleSystem, mode: Pool['mode']): boolean {
  return mode === 'meshLocal' && STYLE_TEN_MESH_SHADERS.has(s.render.shader)
}
/** The emitter's X (Halo forward) in the GLB axes the pools write in: a style-10 level mesh's spin axis (STYLE_TEN_YZ). */
const EMITTER_X = new THREE.Vector3(1, 0, 0)
const X = new THREE.Vector3()
const Y = new THREE.Vector3()
const Z = new THREE.Vector3()
const U = new THREE.Vector3()
const W = new THREE.Vector3()

function perpendicularTo(z: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  const a = Math.abs(z.x) < 0.9 ? X.set(1, 0, 0) : X.set(0, 1, 0)
  return out.crossVectors(a, z).normalize()
}

/**
 * ParticlePools — the drawn systems of one layer: one instanced pool per system id, under `root`,
 * named `<prefix>:<particle>`. A frame opens with `begin`, writes particles (`write`), and closes with
 * `end`, which shows the pools written to and hides the others.
 */
/** How a mesh particle's axes are scaled (ParticlePools.meshScale): its aspect ratio on Y and Z, or on X. */
export type MeshAxisRule = false | 'yz' | 'x'

/**
 * MESH_ASPECT: THE switch for mesh particle axes, set once the GPU property order of the particle
 * update (87d4e118: rec[+12] = p2 * k * p6 * p8, rec[+28] = p7 / p8 * p13) is decoded.
 * - 'pending' (today): level effects keep 047bdfb3's reading ('yz'), and so do the shot pools
 *   (shots, grenades, the translocator), whose mesh particles all have aspectRatio 1, so the two
 *   readings agree there: the translocator anchor's disk 5b759074 is mesh 63ea5fd0 at X 0.0063, Y and
 *   Z 0.105, a disk of radius 0.069 u 0.019 u thick (infinite-library particle-record-layout.md
 *   rounds 5-6; at its size alone it was a 0.315 u tube, a hard rectangle side on). The weapon idle
 *   pools keep a mesh at its size alone (their 17c8a1d4 has aspectRatio 2).
 * - 'yz': p8 is scaleY x aspectRatio (a sprite's convention): X size * scaleX, Y and Z size *
 *   scaleY * aspect. Every pool.
 * - 'x': p8 is scaleY and p13 aspectRatio: X size * scaleX * aspect, Y and Z size * scaleY. Every pool.
 * The two differ only for an emitter with aspectRatio != 1 (the Shock Rifle's arc tube 17c8a1d4: 2).
 */
export const MESH_ASPECT = 'pending' as 'pending' | 'yz' | 'x'

/** meshAxisRule: the axis rule for the pools of `kind` (MESH_ASPECT). */
export function meshAxisRule(kind: 'level' | 'shot' | 'idle', aspect: 'pending' | 'yz' | 'x' = MESH_ASPECT): MeshAxisRule {
  if (aspect === 'pending') return kind === 'idle' ? false : 'yz'
  return aspect
}

/**
 * firstPersonPool: system `s`'s pool draws in the game's First-person Transparents Pass, with the
 * squished first-person camera (infinite-library oddball-fp-depth.md 1.2-1.4, CONFIRMED: a system of
 * camera mode 1 draws only when the instance is first person for the viewer, and every such draw goes
 * to that pass and binds per-view slot 3, the squished camera). `layerSquishes`: the pools' layer
 * draws camera mode 1 only on the viewer's own first-person rig (the held weapons' idle effects,
 * `systemShown`). It is depth-tested in the same squished space as the rig (fpDepth3d) and fades by
 * its unsquished depth (FRAGMENT particleWindowDepth). A system of another camera mode on a
 * first-person instance also goes to that pass in the game; its pool is shared with third person here
 * and stays unsquished (docs/TODO.md).
 */
export function firstPersonPool(s: IdleSystem, layerSquishes: boolean): boolean {
  return layerSquishes && s.cameraMode === CAMERA_FIRST_PERSON
}

export class ParticlePools {
  private readonly pools = new Map<string, Pool | null>()
  private readonly quad = spriteQuad()
  private readonly root: THREE.Object3D
  private readonly prefix: string
  private readonly light: ParticleLight | null
  private readonly styleTenYZ: boolean
  private readonly meshAxisScale: MeshAxisRule
  private readonly firstPersonSquish: boolean
  /** The scene snapshot's probe, made with the first depth-faded plasma pool (`plasmaDepthFades`). */
  private snapshotProbe: THREE.Mesh | null = null

  /**
   * `light`: the scene's sun and probes, for the lit program (without it, lit pools draw unlit by the
   * sun). `styleTenYZ`: billboard style 10 (quads and meshes) on the emitter's Y and Z (STYLE_TEN_YZ).
   * `meshAxisScale`: a mesh particle's per-axis scale (MESH_AXIS_SCALE), by rule `'yz'` or `'x'`
   * (true is `'yz'`); false: a mesh takes its size alone. Callers take it from `meshAxisRule`.
   * `firstPersonSquish`: this layer draws a first-person-only system (camera mode 1) only on the
   * viewer's own first-person rig, so its pool is that system's first-person pool and draws with the
   * rig's squished depth (`firstPersonPool`).
   */
  constructor(root: THREE.Object3D, prefix: string, light: ParticleLight | null = null, styleTenYZ = false, meshAxisScale: boolean | MeshAxisRule = false, firstPersonSquish = false) {
    this.root = root
    this.prefix = prefix
    this.light = light
    this.styleTenYZ = styleTenYZ
    this.meshAxisScale = meshAxisScale === true ? 'yz' : meshAxisScale
    this.firstPersonSquish = firstPersonSquish
  }

  begin(): void {
    for (const p of this.pools.values()) if (p) p.n = 0
  }

  end(): void {
    for (const p of this.pools.values()) {
      if (!p) continue
      setInstanceCount(p.mesh, p.n, p.ready)
      if (p.n === 0) continue
      // Only the live front, and only what changed since the last upload (markLive).
      for (const a of [p.mesh.instanceMatrix, p.color, p.params, p.bill, p.rand, p.alphaBW]) markLive(a, p.n)
      if (p.at) {
        const m = p.mesh.material as THREE.ShaderMaterial
        litSun(m, this.light?.sun() ?? null)
        litEnv(m, this.light?.envAt(p.at) ?? null)
      }
    }
  }

  /**
   * has: a pool was made under `id` and draws (false for one never asked for, still loading its
   * mesh, or permanently refused for an unsupported shader/billboard or a missing texture — see
   * `poolOf`'s warnings). Read-only: never creates a pool (`window.__it3dShotFlightDebug`).
   */
  has(id: string): boolean {
    return !!this.pools.get(id)
  }

  /**
   * poolAt: the pool made under `id`, null without one (never asked for, still loading its mesh, or
   * permanently refused — see `has`). Read-only, like `has`: never creates a pool. For a debug
   * reader that needs the pool's own state (its mode, mesh, and per-instance attribute buffers),
   * not just whether it is present (`window.__it3dShotFlightDebug`'s per-system facts).
   */
  poolAt(id: string): Pool | null {
    return this.pools.get(id) ?? null
  }

  /**
   * liveCount: pool `id`'s instance count written so far this frame (0 without a pool). Read mid-
   * frame (between `begin` and `end`, as a draw call's own debug row reads it): `end` has not yet
   * copied `n` to the mesh's `count`/`visible`, so this reads the accumulator directly.
   */
  liveCount(id: string): number {
    return this.pools.get(id)?.n ?? 0
  }

  /** poolOf is the pool of system `s` under `id` (made on first use), null when the view does not draw it. */
  poolOf(id: string, s: IdleSystem, files: EffectFiles | null): Pool | null {
    if (this.pools.has(id)) return this.pools.get(id) ?? null
    const mode = modeOf(s)
    if (!files || !mode) {
      if (!mode) console.warn('replay 3D: weapon effect system not drawn (shader or billboard unsupported)', s.particle, s.render.shader, s.emitter.billboard)
      this.pools.set(id, null)
      return null
    }
    const geometry = s.render.model ? files.mesh(s.render.model) : this.quad
    if (!geometry) return null // the mesh is loading: asked again next frame
    const material = materialOf(s, files, mode)
    if (!material) {
      // Logged: a system dropped here (a program without its full texture set) is otherwise silent.
      console.warn('replay 3D: effect system not drawn (textures its program needs are missing)', s.particle, s.render.shader, s.render.program, s.render.textures.map((t) => t.name).join(','))
      this.pools.set(id, null)
      return null
    }
    // Before the pool exists, so the warm-up (warmDrawn) and the link below build the squished program.
    if (firstPersonPool(s, this.firstPersonSquish)) squishMaterial(material)
    const g = new THREE.BufferGeometry()
    for (const name of ['position', 'uv', 'normal']) g.setAttribute(name, geometry.getAttribute(name))
    if (geometry.index) g.setIndex(geometry.index)
    const attr = (n: number) => new THREE.InstancedBufferAttribute(new Float32Array(POOL_CAPACITY * n), n).setUsage(THREE.DynamicDrawUsage)
    if (mode === 'local') material.uniforms.uFacing.value = localFacingOf(s, this.styleTenYZ)
    const at = material.defines.LIT_SHADER === '' ? new THREE.Vector3() : null
    const centerOffset = quadCenterOffsetOf(s, mode)
    const rect = spriteRectOf(s, mode)
    const pool: Pool = { mesh: new THREE.InstancedMesh(g, material, POOL_CAPACITY), color: attr(4), params: attr(4), bill: attr(4), rand: attr(4), alphaBW: attr(4), mode, styleTenMesh: styleTenMeshOf(s, mode), n: 0, at, centerOffset, rectHalf: [rect[0], rect[1]], ready: true }
    g.setAttribute('aColor', pool.color)
    g.setAttribute('aParams', pool.params)
    g.setAttribute('aBill', pool.bill)
    g.setAttribute('aRand', pool.rand)
    g.setAttribute('aAlphaBW', pool.alphaBW)
    pool.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    pool.mesh.frustumCulled = false
    pool.mesh.castShadow = pool.mesh.receiveShadow = false
    setInstanceCount(pool.mesh, 0)
    pool.mesh.name = `${this.prefix}:${s.particle}`
    this.root.add(pool.mesh)
    this.pools.set(id, pool)
    warmDrawn.add(pool.mesh)
    // A plasma pool that fades against the scene depth reads the shared scene snapshot; its probe
    // (one per pools root) takes it after the opaque pass of every render (water3d).
    if ((material.defines.PLASMA_DEPTH_FADE === '' || material.defines.COLOR_DEPTH_FADE === '') && !this.snapshotProbe) {
      this.snapshotProbe = makeWaterProbe()
      this.snapshotProbe.name = `${this.prefix}:depth-snapshot-probe`
      this.root.add(this.snapshotProbe)
    }
    // A lit pool draws with the probe `end` binds (`litEnv`, its cube-UV defines from the probe's
    // size): bind one now, so the compile below builds that program and not the probe-less one (a
    // grenade's lit pool linked its probe program inside a draw for 2 s after ready, Empyrean
    // 2026-11-30). A probe of another size at the draw still relinks once.
    if (at && this.light) litEnv(material, this.light.envAt(at))
    // Link off the main thread before the first draw (the warm-up never saw this pool).
    pool.ready = linkThenShow(pool.mesh, () => { pool.ready = true }, false, 'particles')
    return pool
  }

  /**
   * write appends particle `p` to `pool`, in the frame `anchor` (world space; the emitting location's
   * frame), the pools' root being at `rootInv`'s inverse.
   */
  write(pool: Pool, p: LiveParticle, anchor: THREE.Matrix4, rootInv: THREE.Matrix4): void {
    if (pool.n >= POOL_CAPACITY) return
    const i = pool.n++
    // Billboards derive their axes in the shader. Only a center offset or a
    // perpendicular quad needs the rotated basis here. Parallel uses the unrotated pair.
    const rotate = pool.mode === 'perpendicular' || pool.centerOffset !== null
    if (rotate || pool.mode === 'parallel') {
      Z.set(p.dir[0], p.dir[1], p.dir[2])
      perpendicularTo(Z, U)
      W.crossVectors(Z, U)
      if (rotate) {
        const c = Math.cos(p.angle)
        const sn = Math.sin(p.angle)
        X.copy(U).multiplyScalar(c).addScaledVector(W, sn)
        Y.copy(W).multiplyScalar(c).addScaledVector(U, -sn)
      }
    } else if (pool.mode === 'mesh' || pool.mode === 'meshLocal') {
      Z.set(p.dir[0], p.dir[1], p.dir[2])
    }
    // centerOffset (port list item 10): X/Y are still the particle's own unit billboard-plane basis
    // here, before the per-mode scaling below mutates them in place, exactly the frame
    // IdleRender.centerOffset is declared in (the Library's effects.js Pools.write, same block,
    // cited on Pool.centerOffset above). Translate the particle's own position by that offset,
    // scaled by its drawn size, before the per-mode basis decides how the quad/mesh is drawn around
    // the (now offset) center. Left as p.x/y/z verbatim when the pool has no offset.
    let cox = p.x
    let coy = p.y
    let coz = p.z
    if (pool.centerOffset) {
      const [cx, cy] = pool.centerOffset
      cox += (X.x * cx + Y.x * cy) * p.size
      coy += (X.y * cx + Y.y * cy) * p.size
      coz += (X.z * cx + Y.z * cy) * p.size
    }
    const [rhx, rhy] = pool.rectHalf
    if (pool.mode === 'perpendicular') {
      X.multiplyScalar(p.size * p.scaleX * rhx)
      Y.multiplyScalar(p.size * p.scaleY * rhy)
      LOCAL.makeBasis(X, Y, Z.multiplyScalar(p.size))
    } else if (pool.mode === 'mesh') {
      // The mesh in the marker's frame, rolled about the direction by its rotation, scaled by its size.
      LOCAL.makeRotationAxis(Z, p.angle).scale(this.meshScale(p))
    } else if (pool.mode === 'meshFacing') {
      // The shader stands the mesh on the camera's axes and rolls it (uFacing 7 and 8): its scale only.
      const k = this.meshScale(p)
      LOCAL.makeScale(k.x, k.y, k.z)
    } else if (pool.mode === 'meshLocal') {
      // The particle-model vertex program places a mesh vertex on the basis a sprite's quad corner
      // takes for the system's billboard style (4391da18 vertex 422b6e85 lines 1138-1158 and
      // 1340-1354 against d676fcc8 lines 1066-1086): style 10's is the marker's X and Z, the mesh's
      // z on X x Z = -Y. The roll about the direction comes first, as for 'mesh' (inferred), as in
      // infinite-library ede2f16. On the level effects' basis the roll is about the emitter's X
      // instead (STYLE_TEN_YZ, EMITTER_X: Recharge's rain).
      if (this.styleTenYZ || pool.styleTenMesh) LOCAL.makeRotationAxis(EMITTER_X, p.angle).multiply(STYLE_TEN_YZ).scale(this.meshScale(p))
      else LOCAL.makeRotationAxis(Z, p.angle).multiply(MESH_LOCAL).scale(this.meshScale(p))
    } else if (pool.mode === 'parallel') {
      // The direction is the frame's Z; the shader turns the quad about it and rolls it by the angle.
      LOCAL.makeBasis(U, W, Z)
    } else {
      LOCAL.identity()
    }
    LOCAL.setPosition(cox, coy, coz)
    if (i === 0 && pool.at) pool.at.set(cox, coy, coz).applyMatrix4(anchor)
    WORLD.copy(rootInv).multiply(anchor).multiply(LOCAL)
    pool.mesh.setMatrixAt(i, WORLD)
    pool.color.setXYZW(i, p.r, p.g, p.b, p.alpha)
    pool.params.setXYZW(i, p.palette, p.frame, p.age, 0)
    // A facing or parallel sprite's half sides, the anchor's scale applied (the rig's).
    const k = anchor.getMaxScaleOnAxis()
    if (pool.mode === 'vertical') {
      const [hw, hh] = verticalQuadHalf(p, VERTICAL_HALF)
      pool.bill.setXYZW(i, hw * k * rhx, hh * k * rhy, p.angle, p.mirror || 0)
    } else {
      pool.bill.setXYZW(i, p.size * p.scaleX * k * rhx, p.size * p.scaleY * k * rhy, p.angle, p.mirror || 0)
    }
    pool.rand.setXYZW(i, p.rand0, p.rand1, p.rand1, p.rand0)
    pool.alphaBW.setXYZW(i, p.alphaRaw, p.alphaBlack, p.alphaWhite, 0)
  }

  /**
   * MESH_AXIS_SCALE: a mesh particle's per-axis scale, in the mesh file's axes (GLB: x is Halo's x).
   * The particle-model vertex program (e2ec040c_71bb3008 lines 999 and 1430-1441, the same in
   * 4391da18/9b1c511e's 8b9fc04d at 909 and 1349) places a mesh vertex at
   * (basisX * x * rec[+28] + basisY * y + basisZ * z) * rec[+12]: only the mesh's X takes +28. The
   * particle update (87d4e118 lines 3750-3755, 2641-2650) writes rec[+12] = p2 * k * p6 * p8 and
   * rec[+28] = p7 / p8 * p13 from its 20 GPU properties. INFERRED: p2 size, p6 scale, p7 scaleX, p8
   * scaleY (the GPU property order is not decoded), so X is size * scaleX and Y and Z size *
   * scaleY; p13 is not placed (the particle's scaleY carries the aspect ratio, as a sprite's
   * does; both rain systems have aspect ratio 1). Two cases read right on it: Recharge's rain 968b70d0, whose
   * streak lies on mesh X with scaleX 0.4 to 4, and the translocator anchor loop's 5b759074
   * (scaleX 0.06, a thin disk in the game).
   */
  private meshScale(p: LiveParticle): THREE.Vector3 {
    if (!this.meshAxisScale) return X.setScalar(p.size)
    if (this.meshAxisScale === 'x') {
      // p13 = aspectRatio: rec[+28] = scaleX / scaleY * aspect on mesh X, rec[+12] = size * scaleY.
      const a = p.aspect && p.aspect > 0 ? p.aspect : 1
      return X.set(p.size * p.scaleX * a, p.size * p.scaleY / a, p.size * p.scaleY / a)
    }
    return X.set(p.size * p.scaleX, p.size * p.scaleY, p.size * p.scaleY)
  }

  dispose(): void {
    for (const p of this.pools.values()) {
      if (!p) continue
      p.mesh.removeFromParent()
      p.mesh.geometry.dispose()
      ;(p.mesh.material as THREE.Material).dispose()
    }
    this.pools.clear()
    this.quad.dispose()
    // Its geometry's dispose releases its hold on the shared snapshot (makeWaterProbe).
    this.snapshotProbe?.removeFromParent()
    this.snapshotProbe?.geometry.dispose()
    this.snapshotProbe = null
  }
}
