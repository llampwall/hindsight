// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'

import { noteLateObject } from './lateLinks3d'
import { squishFirstPersonIn } from './fpDepth3d'
import { applySinglePass } from './singlePass3d'

/**
 * The longest a load waits with no program finishing anywhere before drawing anyway (the draw then links
 * what is left). Counted from the last one finished, not from the start: with an empty driver cache a
 * big map's programs take minutes in all (Streets, i9-10850K, 2026-12-24: 90 s from the start showed the
 * match, and its view then stood still for minutes on the rest).
 */
export const COMPILE_WAIT_MAX_MS = 90_000

/** When a wait last saw a program finish, any wait: they share the driver's one queue. */
let lastLinked = -Infinity

/** waitWhileLinking resolves with `work`, or once `ms` passed with it unfinished and no program finishing. */
export function waitWhileLinking(work: Promise<unknown>, ms: number): Promise<void> {
  const start = performance.now()
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = (): void => { clearTimeout(timer); resolve() }
    const look = (): void => {
      const left = Math.max(start, lastLinked) + ms - performance.now()
      if (left <= 0) resolve()
      else timer = setTimeout(look, left)
    }
    work.then(done, done)
    look()
  })
}

type Program = { isReady(): boolean | null; getUniforms?(): unknown; name?: string; cacheKey?: string }

/** One `compileReady`: how much of it is left, and what tells its caller (progress, the end). */
interface Wait { left: number; programOf(material: THREE.Material): Program | undefined; tell(): void }
/** What a wait is on: a program, for the material it was compiled for (null: another program of that compile). */
interface Link { wait: Wait; material: THREE.Material | null }

/**
 * The programs that were still linking when last asked and the waits on them, the one asked longest
 * ago first. One look asks for all waits (`look`): a program that really compiles has no completion
 * query (`keptShaders3d`), and its answer is a round trip to the graphics process, 0.1 ms, up to 1 ms
 * while that compiles and in a shown match the rest of the frame's drawing. A map's first open has
 * 400 such programs under some 40 waits.
 */
const linking = new Map<Program, Link[]>()
const waits = new Set<Wait>()
/** How long one look asks; it then rests ten times as long as it took, within these bounds. */
const LOOK_MS = 2
const LOOK_REST_MS = [10, 100] as const
let nextLook: ReturnType<typeof setTimeout> | undefined

/** A compile wait that ran out (`compileReady`): the programs still linking then link inside a draw. */
export type CompileTimeout = { at: number; waitedMs: number; total: number; pending: { material: string; program: string }[] }

/**
 * noteCompileTimeout records a compile wait that gave up with programs still linking, on
 * `window.__it3dCompileTimeouts` and in the console: which programs outlasted the wait. Both of
 * fable-fps's cold first opens on de8feeaa (2026-12-01, Live Fire and Recharge) spent 106.9 s in
 * variant-prepare, the 90 s cap plus the layer's decode: the wait ran out on both.
 */
function noteCompileTimeout(waitedMs: number, total: number, left: readonly { program: Program; material: THREE.Material | null }[]): void {
  const entry: CompileTimeout = {
    at: Math.round(performance.now()),
    waitedMs: Math.round(waitedMs),
    total,
    pending: left.map(({ program: p, material: m }) => ({
      material: m ? `${m.type}:${m.name}` : '(another program of a compiled material)',
      program: `${p.name ?? ''} ${(p.cacheKey ?? '').slice(0, 120)}`,
    })),
  }
  const w = globalThis as { __it3dCompileTimeouts?: CompileTimeout[] }
  ;(w.__it3dCompileTimeouts ??= []).push(entry)
  console.warn('3D replay: compile wait ran out, programs left to link in a draw', entry.pending.length, 'of', total, entry)
}

/**
 * resolveProgram does a linked program's first use now (three's `getUniforms`, which reads the
 * link status and the active uniforms) instead of at its first draw. ANGLE on D3D11 reports a
 * parallel link complete (COMPLETION_STATUS_KHR) before it has loaded the program's D3D
 * executables; that load runs at the first use, on the GPU process's main thread, and every draw
 * of the frame waits for it (`Program::MainLinkLoadEvent::wait` with a `LoadTaskD3D::load` that
 * starts the same instant, 0.2 to 3 s a program on Jordan's PC; Vacancy and Breaker traces,
 * 2026-11-30: the countdown's 3 s freeze and play freezes of 2.3 to 2.8 s with no late link).
 * Done in the wait, it lands behind the load screen; for a late object it lands before `show`.
 */
function resolveProgram(program: Program): void {
  try { program.getUniforms?.() } catch { /* a link error shows at the first draw, as before */ }
}

/** programsOf: every program three holds (`renderer.info.programs`); none on a renderer without the list. */
function programsOf(renderer: THREE.WebGLRenderer): readonly Program[] {
  return (renderer.info as { programs?: Program[] | null } | undefined)?.programs ?? []
}

/**
 * resolveLinkedPrograms does the first use of every program three holds that has finished linking
 * (`renderer.info.programs`), not only the ones a compile wait tracked: the wait holds one program
 * per material (its `currentProgram` when compiled), and a material compiled in two states (two
 * clip-plane groups, camouflage) left the other program for its first draw, 6.4 s at Vacancy's
 * countdown on fe172d46 (2026-11-30). Already-used programs return at once (three caches their
 * uniforms); one still linking is left alone (asking it would block until it links), and one a wait
 * is on is that wait's.
 */
export function resolveLinkedPrograms(renderer: THREE.WebGLRenderer): void {
  for (const program of programsOf(renderer)) if (!linking.has(program)) isDone(program)
}

/** isDone: the program has linked (its first use is made then) or was deleted meanwhile (`isReady` null, or it throws). */
function isDone(program: Program): boolean {
  let ready: boolean | null = null
  try { ready = program.isReady() } catch { /* deleted */ }
  if (ready) resolveProgram(program)
  return ready !== false
}

/** look asks the programs still linking in turn, tells the waits, and comes back while any is left. */
function look(): void {
  nextLook = undefined
  let asked = 0
  for (let n = linking.size; n > 0 && asked < LOOK_MS; n--) {
    const [program, links] = linking.entries().next().value!
    linking.delete(program)
    // A material disposed meanwhile (no program left on it) is done.
    const live = links.filter(({ wait, material }) => !material || wait.programOf(material))
    const start = performance.now()
    const done = !live.length || isDone(program)
    if (!done) {
      asked += performance.now() - start
      linking.set(program, live)
    } else if (live.length) lastLinked = performance.now()
    for (const link of links) if (done || !live.includes(link)) link.wait.left--
  }
  for (const wait of waits) wait.tell()
  lookLater(asked)
}

/** lookLater sets the next look while programs are linking, `asked` ms having gone into the last one. */
function lookLater(asked: number): void {
  if (!linking.size || nextLook !== undefined) return
  nextLook = setTimeout(look, Math.min(LOOK_REST_MS[1], Math.max(LOOK_REST_MS[0], 10 * asked)))
}

/** leave takes a wait off the programs it is still on, and returns those. */
function leave(wait: Wait): { program: Program; material: THREE.Material | null }[] {
  const left: { program: Program; material: THREE.Material | null }[] = []
  for (const [program, links] of linking) {
    const others = links.filter((link) => link.wait !== wait)
    for (const link of links) if (link.wait === wait) left.push({ program, material: link.material })
    if (others.length) linking.set(program, others)
    else linking.delete(program)
  }
  return left
}

/**
 * compileReady is three's `compileAsync` (`renderer.compile`, then poll each material's program
 * through KHR_parallel_shader_compile) made safe to await on a load path. three's own polling
 * reads `properties.get(material).currentProgram.isReady()` for every pending material: a
 * material disposed while its compile is in flight has no program left, the call throws inside a
 * timer, and the promise never settles. A match switch disposes materials all the time (probe
 * copies, batches), and Aquarius sat on its loading screen for 10 minutes that way (2026-11-25).
 * Here a material without a program, or whose program was deleted (`isReady` null), counts as
 * done, and the wait ends after `maxMs` whatever is left.
 */
/**
 * The scene's compiler for objects made after the load's warm-up (an effect's pool on its first
 * play): it compiles `object` the way its real draw will (the scene's lights and environment,
 * the pass's render target), off the main thread. Registered by the replay scene; absent, a late
 * object links at its first draw as before.
 */
type LateCompiler = (object: THREE.Object3D, alone?: boolean) => Promise<void>
let lateCompiler: LateCompiler | null = null

/** setLateCompiler: the live scene's compiler for late objects. */
export function setLateCompiler(compiler: LateCompiler): void { lateCompiler = compiler }

/** clearLateCompiler: the scene is gone; only its own compiler is cleared (a newer scene's stays). */
export function clearLateCompiler(compiler: LateCompiler): void { if (lateCompiler === compiler) lateCompiler = null }

/** The live scene's synchronous compile: true when every program of the object was already in three's cache. */
export type CachedCompiler = (object: THREE.Object3D) => boolean
let cachedCompiler: CachedCompiler | null = null
export function setCachedCompiler(compiler: CachedCompiler): void { cachedCompiler = compiler }
export function clearCachedCompiler(compiler: CachedCompiler): void { if (cachedCompiler === compiler) cachedCompiler = null }

/**
 * compileIfCached sets `object`'s programs up synchronously (three's `renderer.compile`) and answers
 * true when none was made: every one came from the program cache, nothing links, the object may draw
 * this frame. False otherwise (the programs it started link off the main thread; the caller waits on
 * `compileLate`) or with no compiler. A first-person switch to a prepared player lands its paint on
 * the switch frame this way: through `compileLate` alone it waited a frame on the cached programs and
 * showed one frame of the baked arms (rc.2, 2026-12-08).
 */
export function compileIfCached(object: THREE.Object3D): boolean {
  if (!cachedCompiler) return false
  // A first-person rig's new copies get its depth squish before their programs are built (`fpDepth3d`).
  squishFirstPersonIn(object)
  try { return cachedCompiler(object) } catch { return false }
}

/**
 * compileLate compiles an object made after the warm-up through the registered compiler; null
 * when no compiler is registered (the caller draws at once). The promise settles when the
 * programs are linked, failed, or the wait ran out (`compileReady`), never rejects. `alone`: also
 * compile it as its own scene (no lights), for a pass that draws it with `renderer.render(object)`
 * (the no-bloom redraw): three keys a program by the light counts of the scene drawn.
 */
export function compileLate(object: THREE.Object3D, alone = false): Promise<void> | null {
  if (!lateCompiler) return null
  squishFirstPersonIn(object)
  try { return lateCompiler(object, alone).catch(() => undefined) } catch { return null }
}

/**
 * linkThenShow is the door for anything drawn that is made after the load's warm-up: an effect's
 * pool, a corpse copy, a glow built at its first update. It compiles `object` off the main thread
 * (`compileLate`) and returns false, then calls `show` once the programs are linked; with no
 * compiler registered (no live scene) it returns true and the object draws at once. The caller
 * keeps the object hidden while the answer is false:
 *
 *   pool.ready = linkThenShow(pool.mesh, () => { pool.ready = true })   // drawn while pool.ready
 *
 * Something new drawn straight away links inside its first draw and freezes the view for the
 * whole compile. The other rules of a load that is done when it says ready: anything fetched or
 * decoded in the background registers with the load gate (`LoadGate.track`) so the load waits for
 * it; anything that swaps materials on a shown object compiles the new ones first and swaps on
 * resolve (`rigPaint3d`). A miss shows up as a late link (`lateLinks3d`, `theater.mjs links`).
 */
export function linkThenShow(object: THREE.Object3D, show: () => void, alone = false, origin = ''): boolean {
  // Made while the match shows: its first draw may still freeze (`LateObject`); `theater.mjs` lists
  // it, named by `origin` (the maker).
  noteLateObject(object, warmDrawn.has(object), undefined, origin)
  const compiled = compileLate(object, alone)
  if (!compiled) return true
  void compiled.then(() => drawThenShow(object, show))
  return false
}

/**
 * drawThenShow: a linked late object is drawn once while still hidden (`drawLate`: the scene pass's
 * buffer and the exposure meter's target), then shown, in the same task its link settles in. Linked,
 * its program still built a D3D executable at its first draw into each target format.
 */
function drawThenShow(object: THREE.Object3D, show: () => void): void {
  drawLate([object])
  show()
}
/**
 * The scene's draw-once for objects made after the warm-up: draws the live scene a single time with
 * only `objects` shown (everything else hidden, the lights kept: the same program keys), into the
 * buffer the scene pass draws into next, one pixel, and once into the exposure meter's target (`lateDraw3d`);
 * `linkThenShow` runs it before `show`. A linked program's first draw still builds the
 * D3D executable for its draw state (`warmDrawn`); this pays it while the object is hidden.
 */
type LateDrawer = (objects: readonly THREE.Object3D[]) => void
let lateDrawer: LateDrawer | null = null

/** setLateDrawer: the live scene's draw-once for late objects. */
export function setLateDrawer(drawer: LateDrawer): void { lateDrawer = drawer }

/** clearLateDrawer: the scene is gone; only its own drawer is cleared. */
export function clearLateDrawer(drawer: LateDrawer): void { if (lateDrawer === drawer) lateDrawer = null }

/** drawLate draws `objects` once through the registered drawer; false with none (or it failed). */
export function drawLate(objects: readonly THREE.Object3D[]): boolean {
  if (!lateDrawer) return false
  try { lateDrawer(objects); return true } catch { return false }
}

/**
 * warmDrawn holds the instanced pools (effect particles, particle generators) that draw nothing
 * until they play: instance count 0, so neither a frame nor the warm-up's render issues their draw.
 * A compiled, resolved program still froze the view at its first real draw while ANGLE built the
 * D3D executable for that draw's vertex and output layout (a grenade detonation's pool, 6.4 s at
 * +20 s on Vacancy, fe172d46, 2026-11-30). The warm-up draws each pool under the scene with one
 * instance (`withOneInstance`), whose zeroed data draws nothing visible.
 */
export const warmDrawn = new WeakSet<THREE.Object3D>()

/**
 * warmKeepers: program keepers that live outside the scene (a layer's `keeper`: compiled once so its
 * program outlives the plays' materials). Compiled, a keeper never drew, and its program met its
 * vertex and output layout at the first play's draw. The warm-up adds each to the scene for its draw,
 * visible and unculled, then takes it out again (`warmup3d`). A layer that is disposed deletes its own.
 */
export const warmKeepers = new Set<THREE.Object3D>()

/**
 * primeClipping leaves three's clip-plane state at `planes.length` local planes, by drawing one
 * pixel with a material that carries them. three 0.170's `compile` never sets that state per
 * material (only a draw does, `clipping.setState` in `setProgram`): every program it builds takes
 * the plane count of the LAST DRAW. The map's and the layer's materials carry the map cut's one
 * plane (`mapCut3d`), so a compile that followed a draw without planes built them 0-plane
 * programs, and their first real draw linked the 1-plane ones synchronously (Streets' probe
 * recapture, 2026-11-29: 19 to 30 programs, 14 to 34 s of page freeze). Called right before a
 * compile whose scene is drawn with these planes; the primer's own program links once per session.
 */
const primer = { scene: null as THREE.Scene | null, mesh: null as THREE.Mesh | null, target: null as THREE.WebGLRenderTarget | null }
export function primeClipping(renderer: THREE.WebGLRenderer, camera: THREE.Camera, planes: readonly THREE.Plane[], intersection = false): void {
  if (!primer.scene) {
    primer.scene = new THREE.Scene()
    primer.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1e-3, 1e-3), new THREE.MeshBasicMaterial())
    primer.mesh.frustumCulled = false
    primer.scene.add(primer.mesh)
    primer.target = new THREE.WebGLRenderTarget(1, 1)
  }
  const material = primer.mesh!.material as THREE.MeshBasicMaterial
  if (material.clippingPlanes !== planes) material.clippingPlanes = planes as THREE.Plane[]
  if (material.clipIntersection !== intersection) material.clipIntersection = intersection
  const previous = renderer.getRenderTarget()
  const autoClear = renderer.autoClear
  const shadowAuto = renderer.shadowMap.autoUpdate
  try {
    renderer.shadowMap.autoUpdate = false
    renderer.setRenderTarget(primer.target)
    renderer.render(primer.scene, camera)
  } finally {
    renderer.shadowMap.autoUpdate = shadowAuto
    renderer.autoClear = autoClear
    renderer.setRenderTarget(previous)
  }
}

export function compileReady(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Object3D,
  camera: THREE.Camera,
  targetScene: THREE.Scene | null = null,
  maxMs = COMPILE_WAIT_MAX_MS,
  /** Called as the pending materials' programs link: done of total (a load bar's step). */
  onProgress?: (done: number, total: number) => void,
): Promise<void> {
  applySinglePass(scene)
  const before = new Set(programsOf(renderer))
  const compiled = compileByClipping(renderer, scene, camera, targetScene)
  // Each material's program as this compile built it: a later compile of the same material in
  // another state (the warm-up's camouflage pass) moves `currentProgram` to its own program, and
  // this wait must still be on this one.
  const programOf = (material: THREE.Material) => (renderer.properties.get(material) as { currentProgram?: Program }).currentProgram
  const own: { program: Program | undefined; material: THREE.Material | null }[] = []
  for (const material of compiled) own.push({ program: programOf(material), material })
  // Every other program this compile started: one material drawn on several kinds of mesh (the
  // outline's mask on a skinned body, a merged shadow and an instanced part) gets one program per
  // kind, and only the last is its `currentProgram`. Unwaited, the others were still in the GPU
  // process's queue when the warm-up drew them, and the draw linked them behind the whole queue
  // (Recharge, 2026-12-02: the mask's instanced program, 10.9 s inside the warm-up's passes).
  const tracked = new Set(own.map((o) => o.program))
  for (const program of programsOf(renderer)) if (!before.has(program) && !tracked.has(program)) own.push({ program, material: null })
  const total = own.length
  const start = performance.now()
  let reported = -1
  return new Promise((resolve) => {
    const wait: Wait = {
      left: 0,
      programOf,
      tell: () => {
        const { left } = wait
        if (onProgress && total - left !== reported) {
          reported = total - left
          onProgress(reported, total)
        }
        if (left > 0 && performance.now() - Math.max(start, lastLinked) <= maxMs) return
        waits.delete(wait)
        if (left > 0) noteCompileTimeout(performance.now() - start, total, leave(wait))
        resolveLinkedPrograms(renderer)
        resolve()
      },
    }
    waits.add(wait)
    // Its own programs first: with all of them in three's cache the wait is over at once.
    let asked = 0
    for (const { program, material } of own) {
      if (!program) continue // a material without one: done
      const links = linking.get(program)
      if (links) links.push({ wait, material })
      else {
        const asking = performance.now()
        if (asked < LOOK_MS && isDone(program)) { lastLinked = performance.now(); continue }
        asked += performance.now() - asking
        linking.set(program, [{ wait, material }])
      }
      wait.left++
    }
    wait.tell()
    lookLater(asked)
  })
}

/** Shadow-only siblings created by plantBatch3d. Their source can share the same material. */
export const shadowOnlyBatches = new WeakSet<THREE.Object3D>()

/**
 * Meshes hidden for good: a map's shadow-caster sections and screen effects (`mapModel`). three's `compile`
 * walks hidden objects too, so each of their materials got a color program nothing ever draws.
 */
export const neverDrawn = new WeakSet<THREE.Object3D>()

// Early layer batches keep their hidden originals for picking. Skip just those objects
// in every color compile until the layer detaches, including a cancelled load.
export const batchedLayerSources = new WeakSet<THREE.Object3D>()

type Drawable = THREE.Object3D & { material?: THREE.Material | THREE.Material[] | null }
type ClipGroup = { planes: readonly THREE.Plane[]; intersection: boolean; objects: Drawable[] }

/**
 * compileByClipping is `renderer.compile` once per clip-plane state among the drawables under
 * `root`, each primed to its state (`primeClipping`), and returns every material compiled. three
 * 0.170's `compile` builds every program at the plane count of the last draw (see `primeClipping`);
 * a scene holds both counts at once (the map and its layer carry the map cut's plane, players and
 * effects none), so one compile builds one of the two wrong. The warm-up built the layer's batches
 * at 0 planes and their first real draw linked the 1-plane programs inside the load's last render
 * (Empyrean, 2026-11-30: 33 s and 20 s for two batches). `compile` walks the whole tree, hidden
 * objects included, so each pass parks the other groups' materials (null for the synchronous call)
 * and puts them back before returning.
 */
export function compileByClipping(
  renderer: THREE.WebGLRenderer,
  root: THREE.Object3D,
  camera: THREE.Camera,
  targetScene: THREE.Scene | null,
): Set<THREE.Material> {
  const groups = new Map<string, ClipGroup>()
  const knobs = typeof window !== 'undefined' ? window.__it3dPerfToggles : undefined
  const skip = knobs?.skipShadowColorCompile === true
  const drawnOnly = knobs?.compileDrawnOnly === true
  const left: [Drawable, THREE.Material | THREE.Material[]][] = []
  root.traverse((o) => {
    const x = o as Drawable & { isMesh?: boolean; isPoints?: boolean; isLine?: boolean; isSprite?: boolean }
    if (!(x.isMesh || x.isPoints || x.isLine || x.isSprite) || !x.material) return
    // Three compiles even objects outside the camera's layers. A shadow sibling
    // still holds the original layered material after the visible batch gets its
    // own reflection atlas copy. Only its depth material will ever be drawn here.
    if ((skip && shadowOnlyBatches.has(o) && !camera.layers.test(o.layers))
      || (drawnOnly && neverDrawn.has(o))
      || (!o.visible && batchedLayerSources.has(o))) {
      left.push([x, x.material])
      return
    }
    const first = Array.isArray(x.material) ? x.material[0] : x.material
    if (!first) return
    const planes = first.clippingPlanes ?? []
    const intersection = first.clipIntersection === true
    const key = `${planes.length}|${intersection}`
    let g = groups.get(key)
    if (!g) groups.set(key, (g = { planes, intersection, objects: [] }))
    g.objects.push(x)
  })
  const pending = new Set<THREE.Material>()
  const compileAs = (g: ClipGroup | undefined): void => {
    if (g && renderer.localClippingEnabled) primeClipping(renderer, camera, g.planes, g.intersection)
    // Limit the change to the synchronous color compile. Real shadows and
    // compileShadowDepth still see the original alpha test, maps and depth hooks.
    try {
      for (const [o] of left) o.material = null
      for (const m of renderer.compile(root, camera, targetScene)) pending.add(m)
    } finally {
      for (const [o, m] of left) o.material = m
    }
  }
  if (groups.size <= 1) {
    compileAs(groups.values().next().value)
    return pending
  }
  for (const g of groups.values()) {
    const parked: [Drawable, THREE.Material | THREE.Material[]][] = []
    for (const other of groups.values()) {
      if (other === g) continue
      for (const o of other.objects) {
        parked.push([o, o.material as THREE.Material | THREE.Material[]])
        o.material = null
      }
    }
    try { compileAs(g) } finally { for (const [o, m] of parked) o.material = m }
  }
  return pending
}
