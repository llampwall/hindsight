// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shadowDepth3d.ts — THE SHADOW PASS'S DEPTH PROGRAMS, COMPILED BEFORE THE DRAWS THAT NEED THEM.
 *
 * three's `compile` never builds the shadow pass's depth programs: `WebGLShadowMap` makes its depth
 * materials itself (`getDepthMaterial`), at the draw, and each new one linked synchronously inside
 * it. The warm-up draws one caster of each depth kind so those links land behind the load screen
 * (`shadowVariants`), but serially: on Live Fire's cold first open (2026-12-01, 8adffa5c) the probe
 * capture linked three of them (740-782 ms each) and the warm-up's draw a fourth (775 ms).
 *
 * `compileShadowDepth` builds, for each kind, a twin of the depth material three will draw it with
 * (`depthTwin`, the same fields `getDepthMaterial` copies from the caster's material) on a stand-in
 * of the caster (same geometry, same skinning or instancing), and compiles them in parallel
 * (`compileReady`). three caches programs by key: the shadow pass's own material then finds its
 * program linked. A kind whose key still differs links in its draw as before.
 */
import * as THREE from 'three'

import { shareShadowDepth } from './bodyShadow3d'
import { compileReady } from './compileReady3d'
import { sharedResource } from './sharedResources3d'

/**
 * shadowVariantCasters: one shadow caster per shadow depth program, among the drawable casters
 * (every ancestor visible). three's `compile` never builds the shadow pass's depth programs; the
 * warm-up's shadow draw builds those of the casters in the shadow camera's view only, and a caster
 * of another kind that came into it later linked its depth program inside a draw (a mapped,
 * clip-planed Forge prop, 5.4 s after ready, Empyrean 2026-11-30). The kind is what three's depth
 * material takes from the caster (`WebGLShadowMap.getDepthMaterial`: its map, alpha map and alpha
 * test, sides, clip planes, displacement, a custom depth material) and the object's own program
 * inputs (skinning, morphs, instancing, batching). Unculled for the warm-up's draw, each one links its
 * variant there. A kind found only under a hidden group (an equipment pad's prop before its spawn:
 * 3.8 s after ready, Breaker 2026-11-30) is drawn through a proxy (warmup3d `shadowProxies`).
 */
export function shadowVariantCasters(scene: THREE.Object3D): THREE.Object3D[] {
  return shadowVariants(scene).visible
}

/**
 * shadowVariants: `visible`, one drawable caster per depth program kind; `hidden`, one caster per
 * kind found only under a hidden group (plain meshes only: a proxy cannot stand in for a skinned,
 * instanced or batched one).
 */
export function shadowVariants(scene: THREE.Object3D): { visible: THREE.Object3D[]; hidden: THREE.Mesh[] } {
  const seen = new Set<string>()
  const visible: THREE.Object3D[] = []
  const hiddenByKey = new Map<string, THREE.Mesh>()
  const visit = (o: THREE.Object3D, shown: boolean) => {
    shown = shown && o.visible
    const mesh = o as THREE.Mesh
    if (mesh.isMesh && o.castShadow && mesh.material) {
      // Every caster that is not a plain mesh gets its kind's depth material first (see
      // `shareShadowDepth`), so the census below and the shadow pass see the same depth material.
      shareShadowDepth(mesh)
      const m = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial | undefined
      if (m) {
        const g = mesh.geometry
        const key = [
          !!m.map, !!m.alphaMap, m.alphaTest > 0, m.alphaToCoverage, m.side, m.shadowSide,
          m.clippingPlanes?.length ?? 0, m.clipIntersection, m.clipShadows, !!(m.displacementMap && m.displacementScale),
          o.customDepthMaterial?.uuid ?? '', (o as THREE.SkinnedMesh).isSkinnedMesh === true,
          Object.keys(g?.morphAttributes ?? {}).join('+'), (o as THREE.InstancedMesh).isInstancedMesh === true,
          (o as unknown as { isBatchedMesh?: boolean }).isBatchedMesh === true, !!g?.attributes.color,
        ].join('|')
        const plain = !(o as THREE.SkinnedMesh).isSkinnedMesh && !(o as THREE.InstancedMesh).isInstancedMesh && !(o as unknown as { isBatchedMesh?: boolean }).isBatchedMesh
        if (shown && !seen.has(key)) { seen.add(key); visible.push(o); hiddenByKey.delete(key) }
        else if (!shown && plain && !seen.has(key) && !hiddenByKey.has(key)) hiddenByKey.set(key, mesh)
      }
    }
    for (const c of o.children) visit(c, shown)
  }
  visit(scene, true)
  return { visible, hidden: [...hiddenByKey.values()] }
}

/** The face a shadow draw culls by default: the opposite of the drawn one (r170 `shadowSide`). */
const SHADOW_SIDE: Record<number, THREE.Side> = { [THREE.FrontSide]: THREE.BackSide, [THREE.BackSide]: THREE.FrontSide, [THREE.DoubleSide]: THREE.DoubleSide }

/**
 * depthTwin: a copy of the depth material three's shadow pass (a directional or spot light's)
 * draws `caster` with when its material is `material`: the caster's custom depth material, else a
 * plain RGBA-packed MeshDepthMaterial, with the fields `getDepthMaterial` (three r170) copies onto
 * it at each draw. Two differences, both for the compile outside a shadow draw: the clip planes are
 * kept only when the material clips its shadow (a shadow draw ignores the others: WebGLClipping's
 * `renderingShadows`), and a custom material is cloned (with its compile hooks) instead of changed.
 */
export function depthTwin(caster: THREE.Object3D, material: THREE.Material, shadowType: THREE.ShadowMapType): THREE.Material {
  const custom = caster.customDepthMaterial
  let twin: THREE.Material
  if (custom) {
    // `clone` copies `userData` through JSON (a layered material's textures can live there).
    const saved = custom.userData
    custom.userData = {}
    try { twin = custom.clone() } finally { custom.userData = saved }
    twin.onBeforeCompile = custom.onBeforeCompile
    twin.customProgramCacheKey = custom.customProgramCacheKey
  } else {
    twin = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
  }
  const m = material as THREE.MeshStandardMaterial
  const t = twin as THREE.MeshDepthMaterial
  t.visible = m.visible
  t.wireframe = m.wireframe
  t.side = shadowType === THREE.VSMShadowMap ? (m.shadowSide ?? m.side) : (m.shadowSide ?? SHADOW_SIDE[m.side])
  t.alphaMap = m.alphaMap ?? null
  t.alphaTest = m.alphaTest
  t.map = m.map ?? null
  t.clipShadows = m.clipShadows
  t.clippingPlanes = m.clipShadows ? m.clippingPlanes : (null as unknown as THREE.Plane[])
  t.clipIntersection = m.clipIntersection
  t.displacementMap = m.displacementMap ?? null
  return twin
}

/** twinCaster: a stand-in for `caster` drawn with `material` (same geometry, skinning, instancing); null for a batched mesh. */
function twinCaster(caster: THREE.Object3D, material: THREE.Material): THREE.Mesh | null {
  const g = (caster as THREE.Mesh).geometry
  if ((caster as unknown as { isBatchedMesh?: boolean }).isBatchedMesh) return null
  let p: THREE.Mesh
  if ((caster as THREE.SkinnedMesh).isSkinnedMesh) {
    const s = caster as THREE.SkinnedMesh
    const k = new THREE.SkinnedMesh(g, material)
    k.bind(s.skeleton, s.bindMatrix)
    p = k
  } else if ((caster as THREE.InstancedMesh).isInstancedMesh) {
    const i = caster as THREE.InstancedMesh
    const k = new THREE.InstancedMesh(g, material, 1)
    k.instanceColor = i.instanceColor
    k.morphTexture = i.morphTexture
    p = k
  } else {
    p = new THREE.Mesh(g, material)
  }
  p.frustumCulled = false
  return p
}

/** The twins of the last compile: kept until the next one, so their programs live until the shadow pass uses them. */
const heldTwins = sharedResource(() => ({
  list: [] as THREE.Material[],
  dispose(): void {
    for (const t of this.list) t.dispose()
    this.list = []
  },
}))

/** castsDepthShadow: a light under `scene` draws a depth shadow map (a directional or spot light's). */
function castsDepthShadow(scene: THREE.Object3D): boolean {
  let found = false
  scene.traverseVisible((o) => {
    const l = o as THREE.Light & { isPointLight?: boolean }
    if (l.isLight && l.castShadow && !l.isPointLight) found = true
  })
  return found
}

/**
 * compileShadowDepth compiles, off the main thread, the depth programs the shadow pass will draw
 * `scene`'s casters with (one per kind, `shadowVariants`, or `casters`), with `scene`'s lights.
 * Call it with the render target of the draws that follow set (any target: a shadow map's key
 * takes a target's linear output, never the canvas's). Settles when they are linked (or the wait
 * ran out); at once without a depth shadow. The previous call's twins are released here: their
 * programs belong to the shadow pass's materials by then.
 */
export function compileShadowDepth(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  casters: { visible: readonly THREE.Object3D[]; hidden: readonly THREE.Mesh[] } = shadowVariants(scene),
): Promise<void> {
  const twins = heldTwins()
  const previous = twins.list
  twins.list = []
  for (const t of previous) t.dispose()
  if (!renderer.shadowMap?.enabled || !castsDepthShadow(scene)) return Promise.resolve()
  const root = new THREE.Group()
  for (const caster of [...casters.visible, ...casters.hidden]) {
    const drawn = (caster as THREE.Mesh).material
    const material = Array.isArray(drawn) ? drawn[0] : drawn
    if (!material) continue
    const twin = depthTwin(caster, material, renderer.shadowMap.type)
    const stand = twinCaster(caster, twin)
    if (!stand) { twin.dispose(); continue }
    twins.list.push(twin)
    root.add(stand)
  }
  if (twins.list.length === 0) return Promise.resolve()
  // Without the scene's fog: the shadow pass draws with no scene (r170 `WebGLShadowMap.renderObject`,
  // `renderBufferDirect(shadowCamera, null, ...)`, three's empty scene), so its depth programs carry
  // no fog, while the scene's lights stay (the render state's). Compiled under a fogged scene, every
  // twin's key held the fog and none was the shadow pass's program (Recharge's FogExp2, 0.2.1: the
  // dispenser grenade's mapped depth program linked in its first shadow draw at 0:23, 688 ms).
  // `compileReady` builds the programs synchronously; the fog is put back before it waits.
  const fog = scene.fog
  scene.fog = null
  try {
    return compileReady(renderer, root, camera, scene)
  } finally {
    scene.fog = fog
  }
}
