// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * retained3d.ts — THE RETAINED DRAW BLOCK (plan A, piece 1; the `retained` console knob, `perfToggles3d`,
 * off by default). The plan, its pieces and their measurements: docs/RETAINED-RENDERER.md.
 *
 * WHY. Three r170 works out every draw again every frame (`setProgram`'s checks, the full material upload,
 * the VAO lookup), at 20 to 37 us a lit draw against a 2 to 7 us floor for the same GL work in this browser
 * (docs/PERFORMANCE.md 17, 18). This block keeps what three worked out and replays it.
 *
 * WHAT IT DOES, in the main camera's render calls with no override material:
 *  - RECORD. When three itself draws a plain opaque MeshStandardMaterial mesh (`retainedEligible`), the
 *    block records its program, the VAO three bound, the env map and geometry it was drawn with, and
 *    joins the material to its program's plan (`ProgramPlans`): which uniform entries every material of
 *    the program shares (the same uniform object) and which differ.
 *  - DIVERT. In the next render calls, a recorded item three's scene walk pushes to its render list is kept
 *    back in our own list instead, and one stand-in item (`sentinel`) is pushed first in the opaque list.
 *    Three's own walk still decides visibility, layers and frustum culling.
 *  - REPLAY. When three reaches the stand-in, the block draws its list sorted by program and material.
 *    Per program, the first draw in the block does what three would (camera uniforms, the full material
 *    upload with the lights); later materials of that program upload only their own entries plus every
 *    sampler (so texture units fall exactly as three's full upload assigns them); per draw, the
 *    matrices, the material's GL state, the VAO and the draw.
 *  - FALL BACK. An item whose record no longer holds (three would pick another program: a material
 *    version, lights, colour space, tone mapping, env, fog, clipping or geometry change) is drawn by
 *    three's own `renderBufferDirect` at its place in the block and recorded again.
 * Three's state stays true: programs, material state and textures go through `renderer.state` and three's
 * own uniform setters; three's belief of the bound VAO is restored after the block; three's current
 * material id is reset (the build-time patch, `vite.config.ts` threeInternals) so its next draw refreshes
 * in full. Without the patch (the dev server, the tests) the block never diverts anything.
 *
 * `window.__it3dRetained`: items drawn by the block, three's draws in the block by reason, block ms.
 */
import * as THREE from 'three'

import { drawSpan, eligibleKind, indexType, LIGHT_UNIFORMS, refreshStandard, type MatProps, type Uniforms } from './fastDraw3d'

/** The scene sets these at each frame (`retainedFrame`). */
export const retainedState = {
  enabled: false,
  camera: null as THREE.Camera | null,
}

export interface RetainedFrameStats {
  drawn: number
  adopted: number
  /** material refreshes (a program or material switch), full uploads among them, uniform entries uploaded */
  switches: number
  full: number
  entries: number
  fallback: number
  diverted: number
  programs: number
  blockMs: number
}

export interface RetainedCounters {
  drawn: number
  fallback: Record<string, number>
  blocks: number
  lastFrame: RetainedFrameStats
  frame: RetainedFrameStats
  patched: boolean
}

const emptyStats = (): RetainedFrameStats => ({ drawn: 0, adopted: 0, switches: 0, full: 0, entries: 0, fallback: 0, diverted: 0, programs: 0, blockMs: 0 })

export const retainedCounters: RetainedCounters = { drawn: 0, fallback: {}, blocks: 0, lastFrame: emptyStats(), frame: emptyStats(), patched: false }

declare global {
  interface Window {
    __it3dRetained?: RetainedCounters & { reset: () => void }
  }
}

/** retainedFrame: the scene's frame starts; the knob and the main camera for this frame. */
export function retainedFrame(knob: boolean, camera: THREE.Camera | null): void {
  retainedState.enabled = knob
  retainedState.camera = camera
  retainedCounters.lastFrame = retainedCounters.frame
  retainedCounters.frame = emptyStats()
}

const defaultObjectHook = THREE.Object3D.prototype.onBeforeRender
const defaultObjectAfter = THREE.Object3D.prototype.onAfterRender
const defaultMaterialHook = THREE.Material.prototype.onBeforeRender

/**
 * retainedEligible: why this (object, material) can never be replayed by the block, or null when it can.
 * Pure. On top of `eligibleKind` (a plain Mesh, opaque non-physical MeshStandardMaterial, no wireframe or
 * morphs): nothing whose order inside the opaque list matters (depth write or test off, colour writes off,
 * polygon offset, stencil, a render order) and nothing with its own render hooks or clipping planes, since
 * the block draws its items before three's other opaque items, sorted its own way, without those hooks.
 */
export function retainedEligible(object: THREE.Object3D, material: THREE.Material, geometry: THREE.BufferGeometry): string | null {
  const kind = eligibleKind(object, material, geometry)
  if (kind !== null) return kind
  if (material.depthWrite !== true || material.depthTest !== true) return 'depth'
  if (material.colorWrite !== true) return 'colorWrite'
  if (material.polygonOffset === true) return 'polygonOffset'
  // A stencil writer that always writes (the pickup items' mark, `itemOutline3d`) only needs to come
  // before its readers (the hulls, later in three's list); a stencil test depends on its place.
  if (material.stencilWrite === true && material.stencilFunc !== THREE.AlwaysStencilFunc) return 'stencil'
  if (material.alphaToCoverage === true) return 'alphaToCoverage'
  if (object.renderOrder !== 0) return 'renderOrder'
  if (object.onBeforeRender !== defaultObjectHook || object.onAfterRender !== defaultObjectAfter) return 'objectHook'
  if (material.onBeforeRender !== defaultMaterialHook) return 'materialHook'
  if (material.clipIntersection === true) return 'clipIntersection'
  return null
}

/** One entry of three's uniform lists (`WebGLUniforms`' SingleUniform, PureArrayUniform, StructuredUniform). */
export interface UniformEntry {
  id: string | number
  type?: number
  seq?: UniformEntry[]
}

const SAMPLER_TYPES = new Set([
  0x8b5e, 0x8b5f, 0x8b60, 0x8b62, 0x8dc1, 0x8dc4, 0x8dc5, // sampler 2D, 3D, cube, 2D shadow, 2D array, 2D array shadow, cube shadow
  0x8dca, 0x8dcb, 0x8dcc, 0x8dcf, // int samplers
  0x8dd2, 0x8dd3, 0x8dd4, 0x8dd7, // unsigned int samplers
])

/** holdsSampler: the entry (or a member of a struct entry) is a sampler, which takes texture units. Pure. */
export function holdsSampler(e: UniformEntry): boolean {
  if (e.seq !== undefined) return e.seq.some(holdsSampler)
  return e.type !== undefined && SAMPLER_TYPES.has(e.type)
}

const LIGHT_IDS = new Set<string | number>(LIGHT_UNIFORMS)
/**
 * Entries every material uploads whatever their uniform object: three gives every material the one
 * clipping uniform object (WebGLClipping's `uniform`) and points its value at that material's own
 * projected planes before each upload.
 */
const ALWAYS_IDS = new Set<string | number>(['clippingPlanes'])

interface ProgPlan {
  mats: Map<object, { uniforms: Record<string, unknown>; list: readonly UniformEntry[] }>
  shared: Map<string | number, unknown>
  gen: number
}

interface MatPlan {
  program: object
  gen: number
  list: readonly UniformEntry[]
  out: UniformEntry[]
}

/**
 * ProgramPlans: for each program, the materials drawn with it and which of their uniform entries they all
 * share (the same uniform object in every material: our shared map terms, the probe tables). A material's
 * own upload (`subset`) is its list less the shared entries and less the light entries, which the
 * program's first full upload in the block carries; every sampler stays, in its place, so the texture units
 * it allocates are the units three's full upload of that list allocates. Pure: the tests drive it.
 */
export class ProgramPlans {
  private readonly progs = new WeakMap<object, ProgPlan>()
  private readonly mats = new WeakMap<object, MatPlan>()

  /** `material` drew with `program`, with these uniform values and three's uniform list for them. */
  join(program: object, material: object, uniforms: Record<string, unknown>, list: readonly UniformEntry[]): void {
    let p = this.progs.get(program)
    if (!p) this.progs.set(program, (p = { mats: new Map(), shared: new Map(), gen: 0 }))
    // three rebuilds a material's list on every program switch; for one program and one uniforms object
    // it holds the same entries, so only a new member or new uniforms change the shared set
    const had = p.mats.get(material)
    if (had && had.uniforms === uniforms) { had.list = list; return }
    p.mats.set(material, { uniforms, list })
    const seen = new Map<string | number, number>()
    const shared = new Map<string | number, unknown>()
    for (const { uniforms: u, list: l } of p.mats.values()) {
      for (const e of l) {
        const v = u[e.id as string]
        const n = seen.get(e.id) ?? 0
        seen.set(e.id, n + 1)
        if (n === 0) shared.set(e.id, v)
        else if (shared.get(e.id) !== v) shared.set(e.id, null)
      }
    }
    for (const [id, n] of seen) if (n !== p.mats.size) shared.set(id, null)
    p.shared = shared
    p.gen++
  }

  /** The entries `material` uploads after another material of `program`. */
  subset(program: object, material: object, list: readonly UniformEntry[]): UniformEntry[] {
    const p = this.progs.get(program)
    if (!p) return list.slice()
    const c = this.mats.get(material)
    if (c && c.program === program && c.gen === p.gen && c.list === list) return c.out
    const out = list.filter((e) => holdsSampler(e) || ALWAYS_IDS.has(e.id) || (!LIGHT_IDS.has(e.id) && (p.shared.get(e.id) ?? null) === null))
    this.mats.set(material, { program, gen: p.gen, list, out })
    return out
  }

  /** How many materials `program` has. */
  size(program: object): number {
    return this.progs.get(program)?.mats.size ?? 0
  }
}

/** The block's order: program (fewest full uploads), material (fewest switches), then three's z (near first). Pure. */
export function itemOrder(a: { prog: number; mat: number; z: number }, b: { prog: number; mat: number; z: number }): number {
  return a.prog - b.prog || a.mat - b.mat || a.z - b.z
}

interface ProgramUniforms {
  setValue(gl: WebGL2RenderingContext, name: string, value: unknown, textures?: unknown): void
  map: Record<string, { setValue(gl: WebGL2RenderingContext, v: unknown, t?: unknown): void } | undefined>
}
interface Program { id: number; program: WebGLProgram; getUniforms(): ProgramUniforms }
interface UploadCtor { upload(gl: WebGL2RenderingContext, seq: readonly unknown[], values: Uniforms, textures: unknown): void }
interface Textures { resetTextureUnits(): void }
/** three's WebGLLights state: the arrays its `getProgram` points a lit material's light uniforms at. */
type LightsState = { version: number } & Record<string, unknown>
interface Internals {
  readonly renderState: { state: { lights: { state: LightsState } } } | null
  readonly textures: Textures
  currentMaterialId: number
}
interface RenderList { push: (...a: unknown[]) => void; __it3dRetained?: boolean }

/** three's `getProgram` light wiring: material uniform -> lights state field. */
const LIGHT_WIRING: readonly [string, string][] = [
  ['ambientLightColor', 'ambient'], ['lightProbe', 'probe'], ['directionalLights', 'directional'],
  ['directionalLightShadows', 'directionalShadow'], ['spotLights', 'spot'], ['spotLightShadows', 'spotShadow'],
  ['rectAreaLights', 'rectArea'], ['ltc_1', 'rectAreaLTC1'], ['ltc_2', 'rectAreaLTC2'], ['pointLights', 'point'],
  ['pointLightShadows', 'pointShadow'], ['hemisphereLights', 'hemi'], ['directionalShadowMap', 'directionalShadowMap'],
  ['directionalShadowMatrix', 'directionalShadowMatrix'], ['spotShadowMap', 'spotShadowMap'], ['spotLightMatrix', 'spotLightMatrix'],
  ['spotLightMap', 'spotLightMap'], ['pointShadowMap', 'pointShadowMap'], ['pointShadowMatrix', 'pointShadowMatrix'],
]

/**
 * What three left for one (object, material or group) at its last own draw: the program and everything
 * three's `needsProgramChange` compares, as they were then. A material three switches to another
 * program for another object (an instanced or batched sibling sharing it) is switched back to this one,
 * as three's own program cache hit does (`adopt`), when the inputs still match.
 */
interface Rec {
  program: Program
  uniforms: Uniforms
  list: UniformEntry[]
  matVersion: number
  needsLights: boolean
  lightsVersion: number
  colorSpace: string
  toneMapping: number
  fog: unknown
  environment: unknown
  envMapRotation: unknown
  numClippingPlanes: number
  vertexAlphas: boolean
  vertexTangents: boolean
  geometry: THREE.BufferGeometry
  group: unknown
  vao: WebGLVertexArrayObject | null
  envSrc: THREE.Texture | null
  envVer: number
  envMap: THREE.Texture | null | undefined
  index: THREE.BufferAttribute | null
  attrNames: string[]
  attrs: unknown[]
  geoGen: number
}

interface Item {
  object: THREE.Mesh
  geometry: THREE.BufferGeometry
  material: THREE.MeshStandardMaterial
  group: { start: number; count: number } | null
  rec: Rec
  prog: number
  mat: number
  z: number
}

/** One render call of the main camera, as the block sees it. */
interface Call {
  divert: boolean
  items: Item[]
  sentinel: boolean
}

const _v3 = new THREE.Vector3()
const _plane = new THREE.Plane()
const _viewNormal = new THREE.Matrix3()

/**
 * installRetained wraps the renderer's `render`, `renderBufferDirect` and render lists' `push`, and the
 * context's `bindVertexArray`, once. Install it last (outermost). Nothing changes while the knob is off.
 */
export function installRetained(renderer: THREE.WebGLRenderer): void {
  const marker = renderer as unknown as { __it3dRetainedInstalled?: boolean; __it3dInternals?: Internals; renderLists: { get: (scene: unknown, depth: number) => RenderList } }
  if (marker.__it3dRetainedInstalled) return
  marker.__it3dRetainedInstalled = true
  const internals = marker.__it3dInternals ?? null
  retainedCounters.patched = internals !== null
  if (typeof window !== 'undefined') {
    window.__it3dRetained = Object.assign(retainedCounters, {
      reset: () => { retainedCounters.drawn = 0; retainedCounters.fallback = {}; retainedCounters.blocks = 0 },
    })
  }
  if (internals === null) return
  const gl = renderer.getContext() as WebGL2RenderingContext
  if (typeof gl.bindVertexArray !== 'function') return
  const props = renderer.properties as unknown as { get(o: object): MatProps & { uniformsList?: UniformEntry[] | null } }
  const state = renderer.state as unknown as {
    useProgram(p: WebGLProgram | null): boolean
    setMaterial(m: THREE.Material, frontFaceCW: boolean): void
    buffers: { depth: { getReversed?: () => boolean } }
  }
  const plans = new ProgramPlans()
  const recs = new WeakMap<THREE.Object3D, Map<unknown, Rec>>()
  const geoGen = new WeakMap<THREE.BufferGeometry, number>()
  const calls: Call[] = []
  let blockEpoch = 0
  const programEpoch = new WeakMap<Program, number>()

  // The VAO three's binding states believe is bound, and the one GL has.
  const bindVao = gl.bindVertexArray
  let threeVao: WebGLVertexArrayObject | null = null
  let glVao: WebGLVertexArrayObject | null = null
  gl.bindVertexArray = function (this: WebGL2RenderingContext, v: WebGLVertexArrayObject | null) {
    threeVao = v
    glVao = v
    return bindVao.call(this, v)
  }
  const restoreVao = () => {
    if (glVao !== threeVao) { bindVao.call(gl, threeVao); glVao = threeVao }
  }

  // three's WebGLUniforms (for its static `upload`), from the first recorded program.
  let uploadCtor: UploadCtor | null = null

  // The stand-in pushed first in the opaque list: three reaching it runs the block.
  const sentinelGeo = new THREE.BufferGeometry()
  sentinelGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(9), 3))
  const sentinel = new THREE.Mesh(sentinelGeo, new THREE.MeshBasicMaterial())
  sentinel.name = 'it3d-retained-block'
  sentinel.layers.enableAll()
  sentinel.frustumCulled = false
  // After the depth prepass (render order -1), the map base (-1000) and the sky (-1003 and up), before every
  // render order 0 draw: where three's opaque sort would put the block's items.
  sentinel.renderOrder = -0.5

  const fallbackCount = (why: string) => {
    retainedCounters.fallback[why] = (retainedCounters.fallback[why] ?? 0) + 1
    retainedCounters.frame.fallback++
  }

  // Render lists: a recorded item is kept back for the block.
  const lists = marker.renderLists
  const getList = lists.get
  lists.get = function (this: unknown, scene: unknown, depth: number) {
    const list = getList.call(this, scene, depth)
    if (!list.__it3dRetained) {
      list.__it3dRetained = true
      const push = list.push
      list.push = function (this: unknown, object: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, groupOrder: number, z: number, group: unknown) {
        const call = calls.length > 0 ? calls[calls.length - 1] : null
        if (call !== null && call.divert && groupOrder === 0) {
          const rec = recs.get(object)?.get(group ?? material)
          if (rec !== undefined && rec.geometry === geometry && rec.group === (group ?? null) && retainedEligible(object, material, geometry) === null) {
            call.items.push({ object: object as THREE.Mesh, geometry, material: material as THREE.MeshStandardMaterial, group: (group ?? null) as Item['group'], rec, prog: rec.program.id, mat: material.id, z })
            if (!call.sentinel) {
              call.sentinel = true
              push.call(this, sentinel, sentinelGeo, sentinel.material, 0, 0, null)
            }
            return
          }
        }
        return push.call(this, object, geometry, material, groupOrder, z, group)
      } as RenderList['push']
    }
    return list
  }

  const render = renderer.render
  const wrapper = function (this: THREE.WebGLRenderer, camera: THREE.Camera, scene: THREE.Scene | null, geometry: THREE.BufferGeometry, material: THREE.Material, object: THREE.Object3D, group: THREE.Group | null) {
    if (object === sentinel) { runBlock(camera, scene); return }
    restoreVao()
    inner.call(this, camera, scene as THREE.Scene, geometry, material, object, group)
    const call = calls.length > 0 ? calls[calls.length - 1] : null
    if (call !== null && call.divert && camera === retainedState.camera) remember(scene, geometry, material, object, group)
  }
  renderer.render = function (this: THREE.WebGLRenderer, scene: THREE.Object3D, camera: THREE.Camera) {
    const s = scene as THREE.Scene
    // A census wrapping `renderBufferDirect` over ours sees every draw: nothing is diverted then.
    const divert = retainedState.enabled && camera === retainedState.camera && s.isScene === true && s.overrideMaterial === null &&
      renderer.clippingPlanes.length === 0 && renderer.renderBufferDirect === (wrapper as unknown)
    calls.push({ divert, items: [], sentinel: false })
    try {
      return render.call(this, scene, camera)
    } finally {
      calls.pop()
      restoreVao()
    }
  } as typeof render

  const inner = renderer.renderBufferDirect
  renderer.renderBufferDirect = wrapper as typeof inner

  function remember(scene: THREE.Scene | null, geometry: THREE.BufferGeometry, material: THREE.Material, object: THREE.Object3D, group: unknown): void {
    if (retainedEligible(object, material, geometry) !== null) return
    const mp = props.get(material)
    const program = mp.currentProgram as unknown as Program | undefined
    if (!program || !mp.uniforms || !mp.uniformsList) return
    if (uploadCtor === null) uploadCtor = program.getUniforms().constructor as unknown as UploadCtor
    if (!geoGen.has(geometry)) {
      geoGen.set(geometry, 0)
      geometry.addEventListener('dispose', () => geoGen.set(geometry, (geoGen.get(geometry) ?? 0) + 1))
    }
    const envSrc = (material as THREE.MeshStandardMaterial).envMap || scene?.environment || null
    const attrNames = Object.keys(geometry.attributes)
    let per = recs.get(object)
    if (!per) recs.set(object, (per = new Map()))
    const x = mp as MatProps & { environment?: unknown; envMapRotation?: unknown }
    per.set(group ?? material, {
      program,
      uniforms: mp.uniforms,
      list: mp.uniformsList,
      matVersion: mp.__version ?? -1,
      needsLights: mp.needsLights === true,
      lightsVersion: mp.lightsStateVersion ?? -1,
      colorSpace: mp.outputColorSpace ?? '',
      toneMapping: mp.toneMapping ?? -1,
      fog: mp.fog ?? null,
      environment: x.environment ?? null,
      envMapRotation: x.envMapRotation,
      numClippingPlanes: mp.numClippingPlanes ?? 0,
      vertexAlphas: mp.vertexAlphas === true,
      vertexTangents: mp.vertexTangents === true,
      geometry,
      group: group ?? null,
      vao: threeVao,
      envSrc,
      envVer: envSrc ? envSrc.version : 0,
      envMap: mp.envMap,
      index: geometry.index,
      attrNames,
      attrs: attrNames.map((n) => geometry.attributes[n]),
      geoGen: geoGen.get(geometry) ?? 0,
    })
    plans.join(program, material, mp.uniforms as unknown as Record<string, unknown>, mp.uniformsList)
  }

  /**
   * Why three must draw this item now, or null when its record holds: three's `needsProgramChange`
   * inputs now, against what they were when three drew it with the recorded program.
   */
  function check(it: Item, mp: MatProps, scene: THREE.Scene, colorSpace: string, toneMapTarget: number, lightsVersion: number): string | null {
    const m = it.material
    const rec = it.rec
    if (m.version !== rec.matVersion || m.version !== mp.__version) return 'version'
    if (mp.uniforms !== rec.uniforms) return 'uniforms'
    if (rec.needsLights && rec.lightsVersion !== lightsVersion) return 'lights'
    if (rec.colorSpace !== colorSpace) return 'colorSpace'
    if (rec.toneMapping !== (m.toneMapped ? toneMapTarget : THREE.NoToneMapping)) return 'toneMapping'
    const envSrc = m.envMap || scene.environment || null
    const pmrem = envSrc !== null && (envSrc as { isRenderTargetTexture?: boolean }).isRenderTargetTexture === true && (envSrc as { needsPMREMUpdate?: boolean }).needsPMREMUpdate === true
    if (envSrc !== rec.envSrc || (envSrc !== null && (envSrc.version !== rec.envVer || pmrem))) return 'env'
    if (rec.fog !== scene.fog) return 'fog'
    const planes = m.clippingPlanes
    const nPlanes = renderer.localClippingEnabled && planes !== null && planes.length > 0 ? planes.length : 0
    if (rec.numClippingPlanes !== nPlanes) return 'clip'
    const g = it.geometry
    if (g.index !== rec.index) return 'geometry'
    const attrs = g.attributes as Record<string, unknown>
    const names = rec.attrNames
    for (let i = 0; i < names.length; i++) if (attrs[names[i]] !== rec.attrs[i]) return 'geometry'
    const color = attrs.color as THREE.BufferAttribute | undefined
    if (rec.vertexAlphas !== (m.vertexColors === true && !!color && color.itemSize === 4)) return 'vertexAlphas'
    if (rec.vertexTangents !== (!!attrs.tangent && (!!m.normalMap || (m as unknown as { anisotropy?: number }).anisotropy! > 0))) return 'vertexTangents'
    if (rec.vao === null || rec.geoGen !== geoGen.get(g)) return 'vao'
    return null
  }

  /**
   * adopt: three last left this material on another program (for a sibling object of another kind) or
   * another lights state; switch it back to the recorded program as three's `getProgram` does on a
   * program cache hit, so three's own checks stay true for its next draw of the material.
   */
  function adopt(mp: MatProps, rec: Rec, lightsVersion: number): void {
    const x = mp as MatProps & Record<string, unknown>
    x.currentProgram = rec.program as unknown as MatProps['currentProgram']
    x.uniformsList = rec.list
    x.outputColorSpace = rec.colorSpace
    x.batching = false
    x.batchingColor = false
    x.instancing = false
    x.instancingColor = false
    x.instancingMorph = false
    x.skinning = false
    x.morphTargets = false
    x.morphNormals = false
    x.morphColors = false
    x.morphTargetsCount = 0
    x.numClippingPlanes = rec.numClippingPlanes
    x.numIntersection = 0
    x.vertexAlphas = rec.vertexAlphas
    x.vertexTangents = rec.vertexTangents
    x.toneMapping = rec.toneMapping
    x.environment = rec.environment
    x.fog = rec.fog as MatProps['fog']
    x.envMap = rec.envMap
    x.envMapRotation = rec.envMapRotation as MatProps['envMapRotation']
    x.needsLights = rec.needsLights
    if (rec.needsLights && mp.lightsStateVersion !== lightsVersion) {
      const ls = internals!.renderState?.state.lights.state
      if (ls) for (const [u, f] of LIGHT_WIRING) { const uu = rec.uniforms[u]; if (uu) uu.value = ls[f] }
    }
    x.lightsStateVersion = lightsVersion
    retainedCounters.frame.adopted++
  }

  function fallback(it: Item, camera: THREE.Camera, scene: THREE.Scene, why: string): void {
    fallbackCount(why)
    const o = it.object
    o.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, o.matrixWorld)
    o.normalMatrix.getNormalMatrix(o.modelViewMatrix)
    restoreVao()
    inner.call(renderer, camera, scene, it.geometry, it.material, o, it.group as unknown as THREE.Group | null)
    remember(scene, it.geometry, it.material, o, it.group)
  }

  function runBlock(camera: THREE.Camera, scene: THREE.Scene | null): void {
    const call = calls.length > 0 ? calls[calls.length - 1] : null
    if (call === null || call.items.length === 0 || scene === null) return
    const t0 = performance.now()
    const stats = retainedCounters.frame
    // read by live GL call counts (a scratch census): the GL calls issued while the block draws
    ;(globalThis as { __it3dInBlock?: boolean }).__it3dInBlock = true
    blockEpoch++
    retainedCounters.blocks++
    const items = call.items
    items.sort(itemOrder)
    const target = renderer.getRenderTarget()
    const xr = target !== null && (target as { isXRRenderTarget?: boolean }).isXRRenderTarget === true
    const colorSpace = target === null ? renderer.outputColorSpace : xr ? target.texture.colorSpace : THREE.LinearSRGBColorSpace
    const toneMapTarget = target === null || xr ? renderer.toneMapping : THREE.NoToneMapping
    const lightsVersion = internals!.renderState?.state.lights.state.version ?? -1
    const reversed = state.buffers.depth.getReversed?.() === true
    const textures = internals!.textures
    const fog = scene.fog
    const unlitSpace = target === null ? renderer.outputColorSpace : xr ? target.texture.colorSpace : THREE.ColorManagement.workingColorSpace
    let lastMatId = -1
    let programs = 0
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      const m = it.material
      const mp = props.get(m)
      const why = reversed ? 'reversedDepth' : uploadCtor === null ? 'uploader' : check(it, mp, scene, colorSpace, toneMapTarget, lightsVersion)
      const span = why === null ? drawSpan(it.geometry, it.group) : null
      const index = it.geometry.index
      const type = index !== null ? indexType(index.array) : null
      if (why !== null || span === null || (index !== null && type === null)) {
        fallback(it, camera, scene, why ?? (span === null ? 'empty' : 'indexType'))
        lastMatId = m.id
        continue
      }
      const rec = it.rec
      if (mp.currentProgram !== (rec.program as unknown) || (rec.needsLights && mp.lightsStateVersion !== lightsVersion)) adopt(mp, rec, lightsVersion)
      const o = it.object
      o.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, o.matrixWorld)
      o.normalMatrix.getNormalMatrix(o.modelViewMatrix)
      const program = rec.program
      const pU = program.getUniforms()
      const mU = rec.uniforms
      textures.resetTextureUnits()
      const switched = state.useProgram(program.program)
      const first = programEpoch.get(program) !== blockEpoch
      if (first) {
        programEpoch.set(program, blockEpoch)
        programs++
        // three's camera uniforms on a program switch (`setProgram`)
        pU.setValue(gl, 'projectionMatrix', camera.projectionMatrix)
        pU.setValue(gl, 'viewMatrix', camera.matrixWorldInverse)
        const uCamPos = pU.map.cameraPosition
        if (uCamPos !== undefined) uCamPos.setValue(gl, _v3.setFromMatrixPosition(camera.matrixWorld))
        if (renderer.capabilities.logarithmicDepthBuffer) pU.setValue(gl, 'logDepthBufFC', 2.0 / (Math.log((camera as THREE.PerspectiveCamera).far + 1.0) / Math.LN2))
        pU.setValue(gl, 'isOrthographic', (camera as THREE.OrthographicCamera).isOrthographicCamera === true)
      }
      const refresh = first || switched || m.id !== lastMatId
      if (refresh || mp.receiveShadow !== o.receiveShadow) {
        mp.receiveShadow = o.receiveShadow
        pU.setValue(gl, 'receiveShadow', o.receiveShadow)
      }
      if (m.envMap === null && scene.environment !== null) mU.envMapIntensity.value = scene.environmentIntensity
      if (refresh) {
        stats.switches++
        pU.setValue(gl, 'toneMappingExposure', renderer.toneMappingExposure)
        if (fog && m.fog === true) {
          fog.color.getRGB(mU.fogColor.value as THREE.Color, unlitSpace)
          if ((fog as THREE.Fog).isFog) { mU.fogNear.value = (fog as THREE.Fog).near; mU.fogFar.value = (fog as THREE.Fog).far } else if ((fog as THREE.FogExp2).isFogExp2) mU.fogDensity.value = (fog as THREE.FogExp2).density
        }
        const planes = m.clippingPlanes
        if (renderer.localClippingEnabled && planes !== null && planes.length > 0) {
          // WebGLClipping.setState + projectPlanes, for a material with its own planes and no global ones
          const n = planes.length
          let dst = mp.clippingState ?? null
          if (dst === null || dst.length < n * 4) dst = new Float32Array(n * 4)
          const view = camera.matrixWorldInverse
          _viewNormal.getNormalMatrix(view)
          for (let p = 0, p4 = 0; p !== n; ++p, p4 += 4) {
            _plane.copy(planes[p]).applyMatrix4(view, _viewNormal)
            _plane.normal.toArray(dst, p4)
            dst[p4 + 3] = _plane.constant
          }
          const u = mU.clippingPlanes
          u.value = dst
          u.needsUpdate = true
          mp.clippingState = dst
        }
        refreshStandard(mU, m, mp)
        if (first) {
          // the program's first draw in the block: everything, the lights and the shared entries too
          if (mp.needsLights) for (const k of LIGHT_UNIFORMS) mU[k].needsUpdate = true
          uploadCtor!.upload(gl, rec.list, mU, textures)
          stats.full++
          stats.entries += rec.list.length
        } else {
          const sub = plans.subset(program, m, rec.list)
          uploadCtor!.upload(gl, sub, mU, textures)
          stats.entries += sub.length
        }
      }
      pU.setValue(gl, 'modelViewMatrix', o.modelViewMatrix)
      pU.setValue(gl, 'normalMatrix', o.normalMatrix)
      pU.setValue(gl, 'modelMatrix', o.matrixWorld)
      state.setMaterial(m, o.matrixWorld.determinant() < 0)
      const vao = rec.vao
      if (glVao !== vao) { bindVao.call(gl, vao); glVao = vao }
      const [start, count] = span
      if (type !== null) gl.drawElements(gl.TRIANGLES, count, type[0], start * type[1])
      else gl.drawArrays(gl.TRIANGLES, start, count)
      renderer.info.update(count, gl.TRIANGLES, 1)
      lastMatId = m.id
      retainedCounters.drawn++
      retainedCounters.frame.drawn++
    }
    // three's next draw refreshes its material in full, with its own VAO belief true
    internals!.currentMaterialId = -1
    restoreVao()
    ;(globalThis as { __it3dInBlock?: boolean }).__it3dInBlock = false
    const f = retainedCounters.frame
    f.diverted += items.length
    f.programs += programs
    f.blockMs += performance.now() - t0
  }
}
