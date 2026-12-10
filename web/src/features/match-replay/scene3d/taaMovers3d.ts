// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * taaMovers3d.ts — THE TAA'S OBJECT VELOCITY, step 2 (Library frame-passes.md section 7.2).
 *
 * The game's camera velocity pass (`1d61c96f`) writes only where stencil bit 3 (0x8) is clear:
 * the pixels of the objects whose draws set that bit keep the velocity those draws wrote, from
 * their previous transforms (every per-view cbuffer carries `pvPrevWorldToProjective`). Here the
 * moving objects are the Spartans (their skinned bodies, held weapons and fallbacks), the
 * first-person rig, and the vehicle and projectile models (`ActionLayer3d.movers`).
 *
 * HOW. A separate velocity draw, not a second output on the objects' own materials: an output on
 * the scene's target would need every program in the scene to write it (a program that does not
 * leaves the attachment undefined), a variant of each. Here each moving mesh is drawn again by a
 * proxy (its geometry, its skeleton, its world matrix) with one of four programs (plain or skinned,
 * one- or two-sided), into a buffer that shares the scene's depth: depth-tested (less or equal,
 * no write) against it, so only the pixels where the object is the visible surface take its
 * velocity, which is what the stencil bit marks in the game. The buffer is cleared to alpha 0;
 * the camera velocity pass (`TaaPass`) keeps a pixel whose alpha the draw set.
 *
 * WHAT IS WRITTEN: the game's encoding, as the camera pass's (`encodeTaaVelocityGlsl`): the screen
 * delta from this frame's unjittered position to the previous frame's (previous world matrix and
 * bones, previous unjittered view-projection), each axis `32 sign sqrt|v| + 512` in 10 bits; the
 * change of sqrt reversed depth `32 x 1023 x delta + 512`; alpha 2 (of 3). INFERRED: which alpha
 * the game's object draws write is not read (the programs that write it are not identified);
 * 2/3, the camera pass's, is the code that reads as a plain velocity (1/3 starts the dither timer,
 * 0 is the reactive mask, and 1 makes the dilation key x1.1).
 *
 * LEFT OUT (they keep the camera velocity): transparent, additive, alpha-tested or depth-writeless
 * materials (they are not the depth's surface: the shield shell, camo while faded, effects);
 * instanced and batched meshes (the effect pools, the fallback boxes); morph-target meshes.
 *
 * MADE AT LOAD. The four programs are drawn once, by four degenerate dummies, in the TAA's warm-up
 * draw; the dummies are kept, so the programs are never released when the last proxy of one goes.
 * A proxy is a new object and material sharing those programs: it links nothing.
 *
 * PREVIOUS TRANSFORMS. Each mesh's world matrix and each skeleton's bone matrices are recorded
 * after each velocity draw, stamped with the draw's count: a record from any other draw than the
 * one just before (a frame the TAA did not draw, a mesh that just appeared) reads as no motion of
 * its own. A pool copy (`WeaponModelPool.add`) carries the film object it draws (`moverKey`): a
 * copy that changes objects starts over.
 */
import * as THREE from 'three'

import { sharedResource } from './sharedResources3d'

/** The 10-bit square-root encoding of one axis (`1d61c96f`), shared by the camera and object velocity draws. */
export const TAA_ENCODE_AXIS_GLSL = /* glsl */ `
float encodeAxis(float v) {
  if (isnan(v) || isinf(v)) return 0.0;
  float n = 32.0 * sign(v) * sqrt(abs(v)) + 512.0;
  return n > 1023.0 ? 0.0 : floor(clamp(n, 0.0, 1023.0) + 0.5);
}
float encodeDepthDelta(float rev, float revPrev) {
  float delta = (rev > 0.0 ? sqrt(rev) : 0.0) - (revPrev > 0.0 ? sqrt(revPrev) : 0.0);
  return isnan(delta) || isinf(delta) ? 0.0 : floor(clamp(32.0 * 1023.0 * delta + 512.0, 0.0, 1023.0) + 0.5);
}`

const VERTEX = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
uniform mat4 uCurViewProj;
uniform mat4 uPrevViewProj;
uniform mat4 uPrevModel;
#ifdef USE_SKINNING
uniform highp sampler2D uPrevBoneTexture;
uniform float uPrevBones;
mat4 prevBoneMatrix(const in float i) {
  int size = textureSize(uPrevBoneTexture, 0).x;
  int j = int(i) * 4;
  int x = j % size;
  int y = j / size;
  return mat4(texelFetch(uPrevBoneTexture, ivec2(x, y), 0), texelFetch(uPrevBoneTexture, ivec2(x + 1, y), 0),
    texelFetch(uPrevBoneTexture, ivec2(x + 2, y), 0), texelFetch(uPrevBoneTexture, ivec2(x + 3, y), 0));
}
#endif
out vec4 vCur;
out vec4 vPrev;
void main() {
  #include <skinbase_vertex>
  #include <begin_vertex>
  vec3 prevTransformed = transformed;
  #include <skinning_vertex>
  #ifdef USE_SKINNING
  if (uPrevBones > 0.5) {
    vec4 pv = bindMatrix * vec4(prevTransformed, 1.0);
    vec4 ps = prevBoneMatrix(skinIndex.x) * pv * skinWeight.x + prevBoneMatrix(skinIndex.y) * pv * skinWeight.y
      + prevBoneMatrix(skinIndex.z) * pv * skinWeight.z + prevBoneMatrix(skinIndex.w) * pv * skinWeight.w;
    prevTransformed = (bindMatrixInverse * ps).xyz;
  } else {
    prevTransformed = transformed;
  }
  #endif
  // The scene's own position math (the jittered projection the depth was drawn with).
  #include <project_vertex>
  vCur = uCurViewProj * modelMatrix * vec4(transformed, 1.0);
  vPrev = uPrevViewProj * uPrevModel * vec4(prevTransformed, 1.0);
}`

const FRAGMENT = /* glsl */ `
uniform vec2 uSize;
uniform float uNear;
in vec4 vCur;
in vec4 vPrev;
layout(location = 0) out highp vec4 outVelocity;
${TAA_ENCODE_AXIS_GLSL}
void main() {
  // Behind the previous camera: no history to read (a raw 0 is invalid).
  if (vPrev.w <= 0.0 || vCur.w <= 0.0) { outVelocity = vec4(0.0, 0.0, 0.0, 2.0); return; }
  vec2 move = 0.5 * (vPrev.xy / vPrev.w - vCur.xy / vCur.w) * uSize;
  // Reversed depth is near / distance (the camera pass's 1 - d (1 - near / far)).
  outVelocity = vec4(encodeAxis(move.x), encodeAxis(move.y), encodeDepthDelta(uNear / vCur.w, uNear / vPrev.w), 2.0);
}`

interface Shared {
  uCurViewProj: THREE.IUniform<THREE.Matrix4>
  uPrevViewProj: THREE.IUniform<THREE.Matrix4>
  uSize: THREE.IUniform<THREE.Vector2>
  uNear: THREE.IUniform<number>
}

interface Own {
  uPrevModel: THREE.IUniform<THREE.Matrix4>
  uPrevBoneTexture: THREE.IUniform<THREE.Texture>
  uPrevBones: THREE.IUniform<number>
}

interface Proxy {
  mesh: THREE.Mesh
  own: Own
  /** One material per side, made on first need (they share the programs). */
  front: THREE.ShaderMaterial | null
  double: THREE.ShaderMaterial | null
  /** The array a multi-material source draws with (reused). */
  slots: THREE.Material[]
  seen: number
}

interface PrevWorld { stamp: number; key: unknown; matrix: THREE.Matrix4 }
interface PrevBones { stamp: number; data: Float32Array; texture: THREE.DataTexture }

/** No previous bones yet: a sampler must still be bound. */
const noBones = sharedResource(() => {
  const tex = new THREE.DataTexture(new Float32Array(16 * 4), 4, 4, THREE.RGBAFormat, THREE.FloatType)
  tex.needsUpdate = true
  return tex
})

/** Drawn for a material slot the velocity draw leaves out (three skips an invisible material). */
const skipped = sharedResource(() => new THREE.MeshBasicMaterial({ visible: false }))

/** movingMaterial: the material is the depth's surface where it draws (opaque, depth-writing, not cut out). */
export function movingMaterial(m: THREE.Material): boolean {
  return m.visible && !m.transparent && m.depthWrite && m.depthTest && m.colorWrite && m.blending === THREE.NormalBlending
    && !(m.alphaTest > 0) && !m.alphaHash
}

/** movingMesh: a mesh the velocity draw redraws (plain or skinned, no instances, no morph targets). */
export function movingMesh(o: THREE.Object3D): o is THREE.Mesh {
  if (!(o instanceof THREE.Mesh) || o instanceof THREE.InstancedMesh || (o as { isBatchedMesh?: boolean }).isBatchedMesh) return false
  const g = o.geometry as THREE.BufferGeometry
  if (!g.getAttribute('position') || Object.keys(g.morphAttributes).length > 0) return false
  if (o instanceof THREE.SkinnedMesh && (!o.skeleton || !g.getAttribute('skinIndex') || !g.getAttribute('skinWeight'))) return false
  return true
}

function shownInWorld(o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false
  return true
}

/**
 * TaaMovers — the object velocity draw. `roots` gives the frame's moving objects (their subtrees
 * are drawn); `draw` writes their velocity into a target sharing the scene's depth.
 */
export class TaaMovers {
  /** The frame's moving objects (the scene sets it: players, the first-person rig, the action layers' movers). */
  roots: (out: THREE.Object3D[]) => void = () => {}
  /** Meshes drawn by the last draw (read by the lead's live checks). */
  drawn = 0
  private readonly scene = new THREE.Scene()
  private readonly warmScene = new THREE.Scene()
  private readonly shared: Shared = {
    uCurViewProj: { value: new THREE.Matrix4() },
    uPrevViewProj: { value: new THREE.Matrix4() },
    uSize: { value: new THREE.Vector2(1, 1) },
    uNear: { value: 0.1 },
  }
  private readonly proxies = new Map<THREE.Mesh, Proxy>()
  /** The records of the meshes and skeletons the last draw drew (the others are dropped). */
  private readonly prevWorld = new Map<THREE.Object3D, PrevWorld>()
  private readonly prevBones = new Map<THREE.Skeleton, PrevBones>()
  private readonly rootList: THREE.Object3D[] = []
  private readonly drawnMeshes: THREE.Mesh[] = []
  private readonly drawnKeys: unknown[] = []
  private readonly skeletons = new Set<THREE.Skeleton>()
  private readonly dummies: THREE.Mesh[] = []
  private stamp = 0
  private warmed = false

  constructor() {
    this.scene.matrixWorldAutoUpdate = false
    this.warmScene.matrixWorldAutoUpdate = false
    // The four programs' dummies: a degenerate triangle (nothing rasterizes), never culled.
    const plain = new THREE.BufferGeometry()
    plain.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(9), 3))
    const skinned = plain.clone()
    skinned.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(12), 4))
    skinned.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(12), 4))
    const skeleton = new THREE.Skeleton([new THREE.Bone()])
    for (const side of [THREE.FrontSide, THREE.DoubleSide] as const) {
      const p = new THREE.Mesh(plain, this.material(side, this.ownUniforms()))
      const s = new THREE.SkinnedMesh(skinned, this.material(side, this.ownUniforms()))
      s.bind(skeleton, new THREE.Matrix4())
      for (const m of [p, s]) {
        m.frustumCulled = false
        m.matrixAutoUpdate = false
        m.matrixWorldAutoUpdate = false
        this.warmScene.add(m)
        this.dummies.push(m)
      }
    }
  }

  private ownUniforms(): Own {
    return { uPrevModel: { value: new THREE.Matrix4() }, uPrevBoneTexture: { value: noBones() }, uPrevBones: { value: 0 } }
  }

  private material(side: THREE.Side, own: Own): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      name: 'taaObjectVelocity',
      glslVersion: THREE.GLSL3,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { ...this.shared, ...own },
      side,
      depthTest: true,
      depthWrite: false,
      depthFunc: THREE.LessEqualDepth,
      // Another program's position math may round the depth a unit apart from the scene's draw.
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      toneMapped: false,
    })
  }

  private proxyOf(src: THREE.Mesh): Proxy {
    let p = this.proxies.get(src)
    if (p && (p.mesh.geometry !== src.geometry || (p.mesh instanceof THREE.SkinnedMesh) !== (src instanceof THREE.SkinnedMesh))) {
      this.drop(src, p)
      p = undefined
    }
    if (!p) {
      const mesh = src instanceof THREE.SkinnedMesh ? new THREE.SkinnedMesh(src.geometry) : new THREE.Mesh(src.geometry)
      mesh.matrixAutoUpdate = false
      mesh.matrixWorldAutoUpdate = false
      p = { mesh, own: this.ownUniforms(), front: null, double: null, slots: [], seen: -1 }
      this.proxies.set(src, p)
      this.scene.add(mesh)
    }
    return p
  }

  private sideMaterial(p: Proxy, source: THREE.Material): THREE.Material {
    if (!movingMaterial(source)) return skipped()
    if (source.side === THREE.FrontSide) return (p.front ??= this.material(THREE.FrontSide, p.own))
    return (p.double ??= this.material(THREE.DoubleSide, p.own))
  }

  private drop(src: THREE.Mesh, p: Proxy): void {
    this.scene.remove(p.mesh)
    p.front?.dispose()
    p.double?.dispose()
    this.proxies.delete(src)
  }

  /**
   * draw writes the moving objects' velocity into `target` (its depth the scene's, its colour
   * cleared here). `viewProj` / `prevViewProj`: this frame's and the previous frame's unjittered
   * view-projection (null: no previous frame, every object reads as still). The camera carries
   * this frame's jitter. The first call also draws the four programs' dummies.
   */
  draw(renderer: THREE.WebGLRenderer, camera: THREE.Camera & { near: number }, target: THREE.WebGLRenderTarget, viewProj: THREE.Matrix4, prevViewProj: THREE.Matrix4 | null, width: number, height: number): void {
    const stamp = ++this.stamp
    const s = this.shared
    s.uCurViewProj.value.copy(viewProj)
    s.uPrevViewProj.value.copy(prevViewProj ?? viewProj)
    s.uSize.value.set(width, height)
    s.uNear.value = camera.near
    const hasPrev = prevViewProj !== null

    const roots = this.rootList
    roots.length = 0
    this.roots(roots)
    const meshes = this.drawnMeshes
    const keys = this.drawnKeys
    meshes.length = 0
    keys.length = 0
    this.skeletons.clear()
    for (const root of roots) {
      if (!shownInWorld(root)) continue
      const key = (root.userData.moverKey as unknown) ?? null
      root.traverseVisible((o) => {
        if (!movingMesh(o) || !o.layers.test(camera.layers)) return
        const materials = Array.isArray(o.material) ? o.material : [o.material]
        if (!materials.some(movingMaterial)) return
        const p = this.proxyOf(o)
        if (p.seen === stamp) return
        p.seen = stamp
        const mesh = p.mesh
        if (Array.isArray(o.material)) {
          p.slots.length = o.material.length
          for (let i = 0; i < o.material.length; i++) p.slots[i] = this.sideMaterial(p, o.material[i])
          mesh.material = p.slots
        } else {
          mesh.material = this.sideMaterial(p, o.material)
        }
        mesh.matrixWorld.copy(o.matrixWorld)
        mesh.layers.mask = o.layers.mask
        mesh.frustumCulled = o.frustumCulled
        mesh.visible = true
        const prev = this.prevWorld.get(o)
        const prevValid = hasPrev && prev !== undefined && prev.stamp === stamp - 1 && prev.key === key
        p.own.uPrevModel.value.copy(prevValid ? prev.matrix : o.matrixWorld)
        if (o instanceof THREE.SkinnedMesh && mesh instanceof THREE.SkinnedMesh) {
          mesh.skeleton = o.skeleton
          mesh.bindMode = o.bindMode
          mesh.bindMatrix.copy(o.bindMatrix)
          mesh.bindMatrixInverse.copy(o.bindMatrixInverse)
          if (o.frustumCulled && o.boundingSphere === null) mesh.frustumCulled = false
          else mesh.boundingSphere = o.boundingSphere
          const bones = this.prevBones.get(o.skeleton)
          const bonesValid = prevValid && bones !== undefined && bones.stamp === stamp - 1
          p.own.uPrevBones.value = bonesValid ? 1 : 0
          p.own.uPrevBoneTexture.value = bonesValid ? bones.texture : noBones()
          this.skeletons.add(o.skeleton)
        }
        meshes.push(o)
        keys.push(key)
      })
    }
    for (const [src, p] of this.proxies) if (p.seen !== stamp) this.drop(src, p)
    this.drawn = meshes.length

    const clear = new THREE.Color()
    renderer.getClearColor(clear)
    const clearAlpha = renderer.getClearAlpha()
    const autoClear = renderer.autoClear
    renderer.autoClear = false
    try {
      renderer.setRenderTarget(target)
      renderer.setClearColor(0x000000, 0)
      renderer.clear(true, false, false)
      if (!this.warmed) {
        renderer.render(this.warmScene, camera)
        this.warmed = true
      }
      if (meshes.length > 0) renderer.render(this.scene, camera)
    } finally {
      renderer.setClearColor(clear, clearAlpha)
      renderer.autoClear = autoClear
    }

    // The previous transforms for the next draw (the skeletons were brought up to date by this one).
    for (let i = 0; i < meshes.length; i++) {
      const o = meshes[i]
      let prev = this.prevWorld.get(o)
      if (!prev) {
        prev = { stamp, key: keys[i], matrix: new THREE.Matrix4() }
        this.prevWorld.set(o, prev)
      }
      prev.stamp = stamp
      prev.key = keys[i]
      prev.matrix.copy(o.matrixWorld)
    }
    for (const sk of this.skeletons) {
      let bones = this.prevBones.get(sk)
      const src = sk.boneMatrices
      const size = sk.boneTexture ? sk.boneTexture.image.width : 0
      if (size === 0 || src.length !== size * size * 4) continue
      if (!bones || bones.data.length !== src.length) {
        bones?.texture.dispose()
        const data = new Float32Array(src.length)
        bones = { stamp, data, texture: new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.FloatType) }
        this.prevBones.set(sk, bones)
      }
      bones.data.set(src)
      bones.texture.needsUpdate = true
      bones.stamp = stamp
    }
    for (const [o, prev] of this.prevWorld) if (prev.stamp !== stamp) this.prevWorld.delete(o)
    for (const [sk, bones] of this.prevBones) {
      if (bones.stamp === stamp) continue
      bones.texture.dispose()
      this.prevBones.delete(sk)
    }
  }

  dispose(): void {
    for (const [src, p] of [...this.proxies]) this.drop(src, p)
    for (const d of this.dummies) (d.material as THREE.Material).dispose()
    this.dummies.length = 0
    for (const bones of this.prevBones.values()) bones.texture.dispose()
    this.prevBones.clear()
    this.prevWorld.clear()
  }
}
