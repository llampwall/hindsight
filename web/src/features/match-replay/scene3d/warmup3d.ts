// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import type { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { cloak, type Avatar } from './avatar3d'
import { cloakedBy } from './spartan3d'
import { compileLate, compileReady, warmDrawn, warmKeepers } from './compileReady3d'
import { squishFirstPersonIn } from './fpDepth3d'
import { timed, timedSync } from './perf3d'
import type { Outline3d } from './outline3d'
import { onAtlas, playerCompileProbes, standardMaterials, withHeldWorldProbes, withPlayerCompileProbes, withReflection } from './playerProbe3d'
import { compileShadowDepth, shadowVariants } from './shadowDepth3d'

type WarmupObjects = {
  roots: readonly THREE.Object3D[]
  detaches: readonly THREE.Object3D[]
  composer: EffectComposer
  avatars: readonly Avatar[]
  outline: Outline3d
  /** Full-screen programs drawn outside the composer's passes (the highlight meter's), compiled with them. */
  passExtras?: readonly THREE.Material[]
  /** The programs linked so far of all the warm-up's compiles (a load bar's count). */
  onProgress?: (done: number, total: number) => void
  /**
   * The level probe players draw when its prefiltered size differs from the captured probes'
   * (`Lighting.playerReflectionVariant`): another `envMapCubeUVHeight`, another program for every
   * armor, weapon and rig material, compiled here in that state too. Null: one size, nothing more.
   */
  playerReflection?: THREE.Texture | null
  /**
   * The probe atlas players' grafted armor draws under (`Lighting.playerAtlasVariant`): compiled
   * here in that state too. Null: no atlas, players draw their one probe.
   */
  playerAtlas?: THREE.Texture | null
  /**
   * More roots (also in `roots`) whose grafted materials draw under the probe atlas too: the
   * vehicles' lit copies (`WeaponModelPool.prepare`). Compiled under `playerAtlas`, plain.
   */
  atlasRoots?: readonly THREE.Object3D[]
  /**
   * More compiles of the scene in a state another draw puts it in (the exposure meter's sky dome),
   * each started synchronously with the warm-up's own (current target: the composer's buffer) and
   * awaited with them.
   */
  stateCompiles?: readonly (() => Promise<unknown>)[]
  /**
   * Puts hidden effects in the state their first real draw uses around the warm-up's draws (the
   * shield shells lit, their noise textures bound: `withShellsLit`).
   */
  withLit?: (render: () => void) => void
  /**
   * Draws the scene once as the exposure meter does (its target's format, lighting only:
   * `AutoExposure3d.warmDraw`), inside the warm-up's draw, so whatever can enter the meter's view later
   * has drawn into its format. Every object the warm-up draws is unculled there, so out-of-view ones count.
   */
  meterWarm?: () => void
  /**
   * Runs `render` with the depth of field pass in the composer (a lens set, then taken off): the real
   * pass is made only when a camera script sets a lens, after the warm-up, and its seven programs met
   * their targets at that first draw (Live Fire's intro, 0:21, 2026-12-20).
   */
  withLens?: (render: () => void) => void
}

/**
 * Compiles the scene and the detached models, and loads each texture of the prepared copies
 * exactly once. `roots` (attached to the scene: avatars, bodies, first-person rigs) are compiled
 * by the scene; `detaches` (weapon models, unattached) are compiled against the scene
 * (`compileAsync` with the target scene: the scene's lights and environment).
 */
export async function warmUp3d(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  objects: WarmupObjects,
): Promise<void> {
  try {
    await compileAndLoad(renderer, scene, camera, objects)
  } catch (error) { console.warn('3D replay: prewarming unavailable', error) }
}

async function compileAndLoad(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  objects: WarmupObjects,
): Promise<void> {
  const { roots, detaches, composer } = objects
  // A previous scene can finish warming after a new one has taken the live atlas.
  const selected = () => {
    const p = playerCompileProbes()
    return p && p.atlas === objects.playerAtlas && p.level === objects.playerReflection ? p : null
  }
  const target = renderer.getRenderTarget()
  const shadows = renderer.shadowMap.needsUpdate
  // One count over every compile: each reports its own done/total, the sum is reported.
  const parts: [number, number][] = []
  const part = (i: number) => (done: number, total: number) => {
    parts[i] = [done, total]
    let d = 0
    let t = 0
    for (const p of parts) if (p) { d += p[0]; t += p[1] }
    objects.onProgress?.(d, t)
  }
  // The first-person rig's materials compile with its depth squish (`fpDepth3d`), never switched on later.
  squishFirstPersonIn(scene)
  for (const source of detaches) squishFirstPersonIn(source)
  const compilations = timedSync('warmup-compile-start', () => {
    try {
      renderer.setRenderTarget(composer.readBuffer)
      const probes = selected()
      const cloaked = objects.avatars.filter((a) => a.spartan)
      const all: Promise<unknown>[] = []
      let n = 2 + detaches.length + cloaked.length
      withPlayerCompileProbes([...roots, ...detaches], () => {
        all.push(compileReady(renderer, scene, camera, null, undefined, part(0)))
        detaches.forEach((source, i) => all.push(compileReady(renderer, source, camera, scene, undefined, part(i + 1))))
        // A held gun can double as the fallback view model. Keep its current state
        // above and cover the third-person state before the gun comes off the rack.
        if (probes) for (const a of objects.avatars) {
          withHeldWorldProbes(a.group, probes, () => all.push(compileReady(renderer, a.group, camera, scene, undefined, part(n++))))
        }
        // Transparent armor uses another key even with the same reflection.
        withCamouflage(cloaked.map((a) => a.spartan!.materials), () => {
          cloaked.forEach((a, i) => all.push(compileReady(renderer, a.group, camera, scene, undefined, part(1 + detaches.length + i))))
        })
      }, probes)
      // Every pass's programs, on or off now (`passMaterials`), the output pass with the defines its
      // render sets.
      primeOutputPasses(renderer, composer.passes ?? [])
      all.push(compilePasses(renderer, [...passMaterials(composer.passes ?? []), ...(objects.passExtras ?? [])], part(1 + detaches.length + cloaked.length)))
      // The passes from the output pass on, as they draw when last: to the screen, whose program is
      // another (sRGB output, the renderer's tone mapping). The last pass changes with the frame (the
      // HUD's light only while lit, else the outline's line, SMAA or the sharpening), and its screen
      // program linked inside the countdown's first frames (Recharge, 2026-12-02: the HUD light's,
      // 1.1 s, and the GPU process's queue behind it).
      const passes = composer.passes ?? []
      const tail = passes.findIndex((p) => p instanceof OutputPass)
      // The same players under the level's probe when it is another size than the captured ones
      // (Streets d2d08aa2, 2026-12-01: a held weapon's coat linked inside its first draw after
      // ready, 16.6 s, envMapCubeUVHeight 1024 -> 256), plain and camouflaged.
      const reflection = probes ? null : objects.playerReflection
      if (reflection) {
        withReflection(standardMaterials([...roots, ...detaches]), reflection, () => {
          for (const root of [...roots, ...detaches]) all.push(compileReady(renderer, root, camera, scene, undefined, part(n++)))
          withCamouflage(cloaked.map((a) => a.spartan!.materials), () => {
            for (const a of cloaked) all.push(compileReady(renderer, a.group, camera, scene, undefined, part(n++)))
          })
        })
      }
      // The players' grafted armor under the probe atlas (`Lighting.reflectionAt` hands it to them:
      // the level's per-pixel reflection), plain and camouflaged; everything else keeps its state.
      const atlas = probes ? null : objects.playerAtlas
      if (atlas) {
        withReflection(standardMaterials(cloaked.map((a) => a.group)), onAtlas(atlas), () => {
          for (const a of cloaked) all.push(compileReady(renderer, a.group, camera, scene, undefined, part(n++)))
          withCamouflage(cloaked.map((a) => a.spartan!.materials), () => {
            for (const a of cloaked) all.push(compileReady(renderer, a.group, camera, scene, undefined, part(n++)))
          })
        })
        const atlasRoots = objects.atlasRoots ?? []
        if (atlasRoots.length > 0) {
          withReflection(standardMaterials(atlasRoots), onAtlas(atlas), () => {
            for (const root of atlasRoots) all.push(compileReady(renderer, root, camera, scene, undefined, part(n++)))
          })
        }
      }
      // The outline's mask programs (a whole player, its merged shadow, the instanced stick figure):
      // the passes below would link each inside the mask's draw.
      const groups = objects.avatars.map((a) => a.group)
      withVisibleObjects(groups, () => {
        all.push(objects.outline.compileMasks(groups, (root) => compileReady(renderer, root, camera, null, undefined, part(n++))))
      })
      for (const start of objects.stateCompiles ?? []) all.push(start())
      // The output pass also draws with no tone mapping: `postFx3d` swaps the renderer's out while
      // the level's game grade is on (Recharge, nit55 2026-12-02: that program linked in the load's
      // render, 1.1 s). Both programs compiled; the pass is left primed for the renderer's.
      const outputs = passes.filter((p): p is OutputPass => p instanceof OutputPass)
      if (outputs.length > 0 && renderer.toneMapping !== THREE.NoToneMapping) {
        primeOutputPasses(renderer, outputs, THREE.NoToneMapping)
        all.push(compilePasses(renderer, outputs.map((o) => o.material), part(n++)))
        primeOutputPasses(renderer, outputs)
      }
      if (tail >= 0) {
        renderer.setRenderTarget(null)
        all.push(compilePasses(renderer, passMaterials(passes.slice(tail)), part(n++)))
        renderer.setRenderTarget(composer.readBuffer)
      }
      return all
    } finally { renderer.setRenderTarget(target) }
  })
  timedSync('warmup-init-texture', () => {
    for (const texture of texturesOf([...roots, ...detaches])) renderer.initTexture(texture)
  })
  // Before the passes: a pass drawn while the compiles are in flight links each program on the
  // main thread at its first draw, and the parallel compile is wasted (38.5 s of passes, then
  // 0.1 s of wait, Aquarius 2026-11-25). The passes now only compile what the scene compile does
  // not cover (outline and camouflage states).
  await timed('warmup-compile', () => Promise.all(compilations))
  for (const source of detaches) scene.add(source)
  const casters = shadowVariants(scene)
  const pools = warmDrawnOf(scene)
  // Program keepers outside the scene (`warmKeepers`), in it for this draw only.
  const keepers = [...warmKeepers].filter((k) => !k.parent)
  // The shadow pass's depth programs, in parallel before the draw below (which linked each one
  // inside it, one after another: shadowDepth3d). The hidden kinds' proxies stand in for them there.
  let shadowCompile: Promise<void>
  try {
    renderer.setRenderTarget(composer.readBuffer)
    shadowCompile = compileShadowDepth(renderer, scene, camera, casters)
  } finally { renderer.setRenderTarget(target) }
  await timed('warmup-compile-shadows', () => shadowCompile)
  timedSync('warmup-render-passes', () => {
    const removeProxies = shadowProxies(scene, casters.hidden)
    for (const keeper of keepers) scene.add(keeper)
    // Paint stand-ins can have appeared during the state compiles. Select again for
    // both real draws, including the meter, without holding overrides over the await.
    const lit = (render: () => void) => withPlayerCompileProbes([...roots, ...detaches], () => {
      if (objects.withLit) objects.withLit(render)
      else render()
    }, selected())
    try {
      // Every visible object unculled as well (`withUnculled`): a map piece out of the warm-up camera's
      // view was compiled but never drawn, and its first draw in a target format (the composer's
      // buffer, the exposure meter's) came when it entered the view (Live Fire 0:35, 2026-12-20).
      withVisibleObjects([...roots, ...detaches, ...casters.visible, ...pools, ...keepers], () => withUnculled(scene, () => objects.outline.withPreparedSubjects(objects.avatars.map((a) => a.group), (plan) => lit(() => {
        renderer.shadowMap.needsUpdate = true
        plan('whole')
        // The scene pass draws into the composer's read buffer, and the two buffers trade places
        // as the passes swap: with an even swap count both renders here drew into one buffer, and
        // a frame drawing into the other met every hidden effect's draw state unbuilt (the shield
        // shell into EffectComposer.rt2, Aquarius 0:08, wmxaeg9fe45ks-3: 593 ms). The second
        // render goes into the other buffer; the order is put back after.
        const first = composer.readBuffer
        const withLens = objects.withLens ?? ((render: () => void) => render())
        withOneInstance(pools, () => {
          withLens(() => composer.render())
          objects.meterWarm?.()
        })
        const swap = composer.readBuffer === first && typeof composer.swapBuffers === 'function'
        if (swap) composer.swapBuffers()
        try {
          withCamouflage(objects.avatars.flatMap((a) => a.spartan ? [a.spartan.materials] : []), () => {
            plan('stand')
            composer.render()
          })
        } finally { if (swap) composer.swapBuffers() }
      }))))
    } finally {
      removeProxies()
      for (const keeper of keepers) scene.remove(keeper)
      for (const source of detaches) scene.remove(source)
      renderer.setRenderTarget(target)
      renderer.shadowMap.needsUpdate = shadows
    }
  })
}

// The depth kinds (`shadowVariants`) live with the depth programs' compile (shadowDepth3d).
export { shadowVariantCasters, shadowVariants } from './shadowDepth3d'

/**
 * shadowProxies stands a visible, unculled copy of each hidden caster (its geometry, material and
 * world matrix) in `scene` for the warm-up's shadow draw; the returned function takes them out.
 */
export function shadowProxies(scene: THREE.Object3D, hidden: readonly THREE.Mesh[]): () => void {
  scene.updateWorldMatrix(true, false)
  const sceneInverse = scene.matrixWorld.clone().invert()
  const proxies = hidden.map((m) => {
    const p = new THREE.Mesh(m.geometry, m.material)
    m.updateWorldMatrix(true, false)
    p.matrixAutoUpdate = false
    p.matrix.multiplyMatrices(sceneInverse, m.matrixWorld)
    p.castShadow = true
    p.receiveShadow = m.receiveShadow
    p.frustumCulled = false
    p.customDepthMaterial = m.customDepthMaterial
    p.customDistanceMaterial = m.customDistanceMaterial
    p.layers.mask = m.layers.mask
    scene.add(p)
    return p
  })
  return () => { for (const p of proxies) p.removeFromParent() }
}

/**
 * passMaterials: the materials the composer's passes hold, on or off: a pass's own material
 * properties, those of a full-screen quad it owns, and those in its arrays, maps and plain objects,
 * two levels down. Scene objects, textures and targets are not walked. A pass switched on after the
 * warm-up (game bloom, volumetrics, depth of field: the look is applied at the countdown) linked
 * each of its programs at its first draw there (Breaker 2026-11-30: 14 programs in the countdown).
 */
export function passMaterials(passes: readonly object[]): THREE.Material[] {
  const out = new Set<THREE.Material>()
  const take = (v: unknown, depth: number): void => {
    if (!v || typeof v !== 'object') return
    const o = v as { isMaterial?: boolean; isObject3D?: boolean; isTexture?: boolean; isRenderTarget?: boolean; material?: unknown }
    if (o.isMaterial) { out.add(v as THREE.Material); return }
    if (o.isObject3D || o.isTexture || o.isRenderTarget || depth === 0) return
    if (Array.isArray(v)) { for (const x of v) take(x, depth - 1); return }
    if (v instanceof Map) { for (const x of v.values()) take(x, depth - 1); return }
    // A full-screen quad keeps its material behind a getter.
    if ((o.material as { isMaterial?: boolean } | undefined)?.isMaterial) out.add(o.material as THREE.Material)
    for (const x of Object.values(v)) take(x, depth - 1)
  }
  for (const pass of passes) for (const v of Object.values(pass)) take(v, 2)
  return [...out]
}

const OUTPUT_TONE_DEFINES: Partial<Record<THREE.ToneMapping, string>> = {
  [THREE.LinearToneMapping]: 'LINEAR_TONE_MAPPING',
  [THREE.ReinhardToneMapping]: 'REINHARD_TONE_MAPPING',
  [THREE.CineonToneMapping]: 'CINEON_TONE_MAPPING',
  [THREE.ACESFilmicToneMapping]: 'ACES_FILMIC_TONE_MAPPING',
  [THREE.AgXToneMapping]: 'AGX_TONE_MAPPING',
  [THREE.NeutralToneMapping]: 'NEUTRAL_TONE_MAPPING',
}

/**
 * primeOutputPasses gives each OutputPass the defines its next render would set (three r170
 * `OutputPass.render`: SRGB_TRANSFER and the tone mapping's, rebuilt when the renderer's output
 * color space or tone mapping changed since its last render), so the warm-up compiles the program
 * that render draws. Compiled bare, its first render switched the defines and linked the new
 * program inside the load's last render (Recharge, nit53 2026-12-02: 2.4 s).
 */
export function primeOutputPasses(renderer: THREE.WebGLRenderer, passes: readonly object[], toneMapping: THREE.ToneMapping = renderer.toneMapping): void {
  for (const pass of passes) {
    if (!(pass instanceof OutputPass)) continue
    const o = pass as unknown as { _outputColorSpace: string | null; _toneMapping: THREE.ToneMapping | null; material: THREE.RawShaderMaterial }
    if (o._outputColorSpace === renderer.outputColorSpace && o._toneMapping === toneMapping) continue
    o._outputColorSpace = renderer.outputColorSpace
    o._toneMapping = toneMapping
    const defines: Record<string, string> = {}
    if (THREE.ColorManagement.getTransfer(renderer.outputColorSpace as THREE.ColorSpace) === THREE.SRGBTransfer) defines.SRGB_TRANSFER = ''
    const tone = OUTPUT_TONE_DEFINES[toneMapping]
    if (tone) defines[tone] = ''
    o.material.defines = defines
    o.material.needsUpdate = true
  }
}

/**
 * compilePasses compiles `materials` the way a full-screen quad draws them (`FullScreenQuad`: the
 * mesh rendered alone, no lights, an orthographic camera) into the renderer's current target.
 */
export function compilePasses(renderer: THREE.WebGLRenderer, materials: readonly THREE.Material[], onProgress?: (done: number, total: number) => void): Promise<void> {
  const scene = new THREE.Scene()
  const geometry = new THREE.PlaneGeometry(2, 2)
  for (const m of materials) {
    const mesh = new THREE.Mesh(geometry, m)
    mesh.frustumCulled = false
    scene.add(mesh)
  }
  return compileReady(renderer, scene, new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), null, undefined, onProgress).finally(() => geometry.dispose())
}

/** Applies the game's camouflage to the prepared materials and restores their state after drawing. */
export function withCamouflage(groups: readonly (readonly THREE.Material[])[], render: () => void): void {
  const states = new Map<THREE.Material, [boolean, boolean, number, boolean | undefined]>()
  for (const group of groups) for (const m of group) if (!states.has(m)) states.set(m, [m.transparent, m.depthWrite, m.opacity, cloakedBy.get(m)])
  try {
    for (const group of groups) cloak(group, 0.5)
    render()
  } finally {
    for (const [m, [transparent, depthWrite, opacity, cloaked]] of states) {
      if (cloaked === undefined) cloakedBy.delete(m)
      else cloakedBy.set(m, cloaked)
      if (m.transparent !== transparent) { m.transparent = transparent; m.needsUpdate = true }
      m.depthWrite = depthWrite
      m.opacity = opacity
    }
  }
}

/**
 * compileCloaked links `root`'s materials as active camo draws them (translucent, the way
 * `withCamouflage` does for the armor): the switch to transparent is a new program for each, which
 * three otherwise links inside the camo's first draw (the first-person rig's paint, a carried
 * gadget's copy: `mat_28f4f7ce` on Breaker, 2026-11-30). The materials are back in their own state
 * when this returns (the compile takes its programs at the call); null with no late compiler.
 */
export function compileCloaked(root: THREE.Object3D): Promise<void> | null {
  const materials = new Set<THREE.Material>()
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return
    for (const m of Array.isArray(object.material) ? object.material : [object.material]) materials.add(m)
  })
  let compiled: Promise<void> | null = null
  withCamouflage([[...materials]], () => { compiled = compileLate(root) })
  return compiled
}

const ZERO_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0)

/** warmDrawnOf: the effect pools under `scene` the warm-up draws (`warmDrawn`). */
export function warmDrawnOf(scene: THREE.Object3D): THREE.Object3D[] {
  const out: THREE.Object3D[] = []
  scene.traverse((o) => { if (warmDrawn.has(o)) out.push(o) })
  return out
}

/**
 * withOneInstance renders with each empty pool of `pools` at one instance (an InstancedMesh's
 * `count`, an InstancedBufferGeometry's `instanceCount`), then puts the counts back. An empty
 * pool's draw is never issued, so ANGLE would build its draw-time executable at the first real
 * play (`warmDrawn`). The instance is degenerate: a pool's attributes start zeroed (no size, no
 * color), and an InstancedMesh's matrix 0 is set to zero here (three starts it at identity; a play
 * writes it before the pool's next draw). The frame is drawn under the loading screen anyway.
 */
export function withOneInstance(pools: readonly THREE.Object3D[], render: () => void): void {
  const restore: (() => void)[] = []
  for (const o of pools) {
    const m = o as THREE.InstancedMesh
    const g = m.geometry as THREE.InstancedBufferGeometry | undefined
    if (m.isInstancedMesh && m.count === 0) {
      m.count = 1
      m.setMatrixAt(0, ZERO_MATRIX)
      // A pool's pending update ranges (markLive) would otherwise narrow this upload to them.
      if (m.instanceMatrix.updateRanges.length > 0) m.instanceMatrix.addUpdateRange(0, 16)
      m.instanceMatrix.needsUpdate = true
      restore.push(() => { m.count = 0 })
    } else if (g?.isInstancedBufferGeometry && g.instanceCount === 0) {
      g.instanceCount = 1
      restore.push(() => { g.instanceCount = 0 })
    }
  }
  try { render() } finally { for (const r of restore) r() }
}

/**
 * withUnculled renders with every visible object under `root` drawn whatever the camera sees
 * (`frustumCulled` off; hidden subtrees are left alone and stay hidden), then restores the flags.
 */
export function withUnculled(root: THREE.Object3D, render: () => void): void {
  const culled: THREE.Object3D[] = []
  const visit = (object: THREE.Object3D) => {
    if (!object.visible) return
    if (object.frustumCulled) {
      object.frustumCulled = false
      culled.push(object)
    }
    for (const child of object.children) visit(child)
  }
  visit(root)
  try { render() } finally { for (const object of culled) object.frustumCulled = true }
}

/** Renders the prepared objects and restores their visibility and frustum culling. */
export function withVisibleObjects(roots: readonly THREE.Object3D[], render: () => void): void {
  const states = new Map<THREE.Object3D, [boolean, boolean]>()
  for (const root of roots) root.traverse((object) => {
    if (states.has(object)) return
    states.set(object, [object.visible, object.frustumCulled])
    object.visible = true
    object.frustumCulled = false
  })
  try { render() } finally {
    for (const [object, [visible, culled]] of states) { object.visible = visible; object.frustumCulled = culled }
  }
}

/** texturesOf: the textures of materials under the roots, deduplicated; painted armor's uniforms are counted. */
export function texturesOf(roots: readonly THREE.Object3D[]): THREE.Texture[] {
  const textures = new Set<THREE.Texture>()
  const add = (value: unknown) => { if (value instanceof THREE.Texture) textures.add(value) }
  for (const root of roots) root.traverse((object) => {
    const material = (object as THREE.Mesh).material
    if (!material) return
    for (const m of Array.isArray(material) ? material : [material]) collectTextures(m, add)
  })
  return [...textures]
}

function collectTextures(material: THREE.Material, add: (value: unknown) => void): void {
  const standard = material as THREE.MeshStandardMaterial
  for (const t of [standard.map, standard.normalMap, standard.roughnessMap, standard.metalnessMap, standard.emissiveMap, standard.aoMap]) add(t)
  if (material instanceof THREE.ShaderMaterial) for (const u of Object.values(material.uniforms)) add(u.value)
  // Painted armor carries its masks and gradients in uniforms set by `onBeforeCompile` (cf. `armorMaterial3d`).
  const armorUniforms = material.userData.armorUniforms as Record<string, THREE.IUniform> | undefined
  if (armorUniforms) for (const u of Object.values(armorUniforms)) add(u.value)
}
