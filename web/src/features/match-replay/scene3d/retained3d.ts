// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * retained3d.ts — RETAINED DRAWS (plan A; the `retained` console knob, `perfToggles3d`, off by default).
 * The plan, its pieces and their measurements: docs/RETAINED-RENDERER.md.
 *
 * WHY. Three r170 works out every draw again every frame (`setProgram`'s checks, the full material upload,
 * the VAO lookup), at 20 to 37 us a lit draw (docs/PERFORMANCE.md 17, 18). This keeps what three worked
 * out for a draw and replays it.
 *
 * WHAT IT DOES, in the main camera's render calls with no override material:
 *  - RECORD. When three itself draws a MeshStandardMaterial mesh (`retainedEligible`), the record keeps its
 *    program, the VAO three bound, its uniform list and everything three's `needsProgramChange` compares
 *    (`Rec`), and joins the material to its program's plan (`ProgramPlans`): which uniform entries every
 *    material of the program shares (the same uniform object) and which differ.
 *  - REPLAY IN PLACE. Three still walks the scene, culls, sorts and calls `renderBufferDirect` for every
 *    item in its own order (so the GPU sees the same order and transparent draws keep theirs). For a
 *    recorded item whose inputs still match (`check`), the replay issues the draw itself: per program,
 *    the first draw of the render call does what three would (camera uniforms, the full material upload
 *    with the lights); a later material of a program uploads only its own entries plus every sampler (so
 *    texture units fall as three's full upload assigns them); per draw, the matrices three's
 *    `renderObject` just computed, the material's GL state, the VAO and the draw. A material three left
 *    on another program (an instanced or batched sibling shares it) is switched back as three's own
 *    program cache hit does (`adopt`).
 *  - FALL BACK. Anything else is three's own `renderBufferDirect`, then recorded again.
 * Three's state stays true: programs, material state and textures go through `renderer.state` and three's
 * own uniform setters; three's belief of the bound VAO is restored before its own draws; three's current
 * material id is reset after each replay (the build-time patch, `vite.config.ts` threeInternals) so its
 * next draw refreshes in full. Without the patch (the dev server, the tests) nothing is replayed.
 *
 * `window.__it3dRetained`: replayed draws, three's draws of eligible items by reason, the frame's split.
 */
import * as THREE from 'three'

import { drawSpan, indexType, LIGHT_UNIFORMS, refreshStandard, type MatProps, type Uniforms } from './fastDraw3d'

/** The scene sets these at each frame (`retainedFrame`). */
export const retainedState = {
  enabled: false,
  camera: null as THREE.Camera | null,
  /** debug (`window.__it3dRetainedDebug`): own-entries uploads (off: every material switch uploads in full), and transparent draws */
  subset: true,
  transparent: true,
}

export interface RetainedFrameStats {
  /** draws replayed, and materials switched back to their recorded program */
  drawn: number
  adopted: number
  /** material refreshes (a program or material switch), full uploads among them, uniform entries uploaded */
  switches: number
  full: number
  entries: number
  /** eligible items three drew itself */
  fallback: number
  /** main-thread ms inside replayed draws */
  replayMs: number
}

export interface RetainedCounters {
  drawn: number
  fallback: Record<string, number>
  lastFrame: RetainedFrameStats
  frame: RetainedFrameStats
  patched: boolean
}

const emptyStats = (): RetainedFrameStats => ({ drawn: 0, adopted: 0, switches: 0, full: 0, entries: 0, fallback: 0, replayMs: 0 })

export const retainedCounters: RetainedCounters = { drawn: 0, fallback: {}, lastFrame: emptyStats(), frame: emptyStats(), patched: false }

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
 * retainedEligible: why this (object, material) can never be replayed, or null when it can. Pure. A plain
 * Mesh (not skinned, instanced, batched, points, line, sprite) with one non-physical MeshStandardMaterial,
 * no wireframe or morph targets, no intersecting clip planes, and no render hooks of its own: a hook may
 * change a uniform object shared by the program's materials between draws, which the replay's
 * own-entries upload would not send.
 */
export function retainedEligible(object: THREE.Object3D, material: THREE.Material, geometry: THREE.BufferGeometry): string | null {
  const o = object as THREE.Object3D & Record<string, unknown>
  if (o.isMesh !== true) return 'notMesh'
  if (o.isSkinnedMesh || o.isInstancedMesh || o.isBatchedMesh) return 'meshKind'
  const m = material as THREE.MeshStandardMaterial & Record<string, unknown>
  if (m.isMeshStandardMaterial !== true) return 'materialType'
  if (m.isMeshPhysicalMaterial === true) return 'physical'
  if (m.wireframe === true) return 'wireframe'
  const ma = geometry.morphAttributes
  if (ma && (ma.position || ma.normal || ma.color)) return 'morph'
  if (m.clipIntersection === true) return 'clipIntersection'
  if (object.onBeforeRender !== defaultObjectHook || object.onAfterRender !== defaultObjectAfter) return 'objectHook'
  if (material.onBeforeRender !== defaultMaterialHook) return 'materialHook'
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
 * program's first full upload in the render call carries; every sampler stays, in its place, so the
 * texture units it allocates are the units three's full upload of that list allocates. Pure: the tests
 * drive it.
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
 * three's `needsProgramChange` compares, as they were then.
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
  vao: WebGLVertexArrayObject | null
  envSrc: THREE.Texture | null
  envVer: number
  envMap: THREE.Texture | null | undefined
  index: THREE.BufferAttribute | null
  attrNames: string[]
  attrs: unknown[]
  geoGen: number
}

const _v3 = new THREE.Vector3()
const _plane = new THREE.Plane()
const _viewNormal = new THREE.Matrix3()

/**
 * installRetained wraps the renderer's `render` and `renderBufferDirect` and the context's
 * `bindVertexArray`, once. Install it last (outermost). Nothing changes while the knob is off.
 */
export function installRetained(renderer: THREE.WebGLRenderer): void {
  const marker = renderer as unknown as { __it3dRetainedInstalled?: boolean; __it3dInternals?: Internals }
  if (marker.__it3dRetainedInstalled) return
  marker.__it3dRetainedInstalled = true
  const internals = marker.__it3dInternals ?? null
  retainedCounters.patched = internals !== null
  if (typeof window !== 'undefined') {
    ;(window as unknown as { __it3dRetainedDebug?: typeof retainedState }).__it3dRetainedDebug = retainedState
    window.__it3dRetained = Object.assign(retainedCounters, {
      reset: () => { retainedCounters.drawn = 0; retainedCounters.fallback = {} },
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
  // Render calls in progress: whether each replays. A program marked with the current call's epoch has
  // this call's camera uniforms and a full material upload (three's or ours) for the main camera.
  const calls: boolean[] = []
  let callEpoch = 0
  const programEpoch = new WeakMap<object, number>()
  // The material whose uniforms the bound program holds, as far as three's and our draws know it.
  let boundMatId = -1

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

  const fallbackCount = (why: string) => {
    retainedCounters.fallback[why] = (retainedCounters.fallback[why] ?? 0) + 1
    retainedCounters.frame.fallback++
  }

  const render = renderer.render
  const wrapper = function (this: THREE.WebGLRenderer, camera: THREE.Camera, scene: THREE.Scene | null, geometry: THREE.BufferGeometry, material: THREE.Material, object: THREE.Object3D, group: THREE.Group | null) {
    const replaying = calls.length > 0 && calls[calls.length - 1] && camera === retainedState.camera && scene !== null
    let eligible = false
    if (replaying) {
      eligible = retainedEligible(object, material, geometry) === null && (retainedState.transparent || material.transparent !== true)
      if (eligible) {
        const rec = recs.get(object)?.get(group ?? material)
        if (rec === undefined || rec.geometry !== geometry) fallbackCount('record')
        else {
          const why = replay(rec, camera, scene!, geometry, material as THREE.MeshStandardMaterial, object as THREE.Mesh, group as unknown as { start: number; count: number } | null)
          if (why === null) return
          fallbackCount(why)
        }
      }
    }
    restoreVao()
    inner.call(this, camera, scene as THREE.Scene, geometry, material, object, group)
    boundMatId = material.id
    if (camera === retainedState.camera) {
      const program = props.get(material).currentProgram
      if (program) programEpoch.set(program, callEpoch)
    }
    if (eligible) remember(scene, geometry, material, object, group)
  }
  renderer.render = function (this: THREE.WebGLRenderer, scene: THREE.Object3D, camera: THREE.Camera) {
    const s = scene as THREE.Scene
    // A census wrapping `renderBufferDirect` over ours sees every draw: nothing is replayed then.
    calls.push(retainedState.enabled && camera === retainedState.camera && s.isScene === true && s.overrideMaterial === null &&
      renderer.clippingPlanes.length === 0 && renderer.renderBufferDirect === (wrapper as unknown) && state.buffers.depth.getReversed?.() !== true)
    callEpoch++
    boundMatId = -1
    try {
      return render.call(this, scene, camera)
    } finally {
      calls.pop()
      callEpoch++
      boundMatId = -1
      restoreVao()
    }
  } as typeof render

  const inner = renderer.renderBufferDirect
  renderer.renderBufferDirect = wrapper as typeof inner

  function remember(scene: THREE.Scene | null, geometry: THREE.BufferGeometry, material: THREE.Material, object: THREE.Object3D, group: unknown): void {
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
  function check(rec: Rec, m: THREE.MeshStandardMaterial, mp: MatProps, scene: THREE.Scene, geometry: THREE.BufferGeometry, colorSpace: string, toneMapTarget: number, lightsVersion: number): string | null {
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
    if (geometry.index !== rec.index) return 'geometry'
    const attrs = geometry.attributes as Record<string, unknown>
    const names = rec.attrNames
    for (let i = 0; i < names.length; i++) if (attrs[names[i]] !== rec.attrs[i]) return 'geometry'
    const color = attrs.color as THREE.BufferAttribute | undefined
    if (rec.vertexAlphas !== (m.vertexColors === true && !!color && color.itemSize === 4)) return 'vertexAlphas'
    if (rec.vertexTangents !== (!!attrs.tangent && (!!m.normalMap || (m as unknown as { anisotropy?: number }).anisotropy! > 0))) return 'vertexTangents'
    if (rec.vao === null || rec.geoGen !== geoGen.get(geometry)) return 'vao'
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

  /** replay: issues the recorded draw and returns null, or returns why three must draw it. */
  function replay(rec: Rec, camera: THREE.Camera, scene: THREE.Scene, geometry: THREE.BufferGeometry, m: THREE.MeshStandardMaterial, o: THREE.Mesh, group: { start: number; count: number } | null): string | null {
    if (uploadCtor === null) return 'uploader'
    const t0 = performance.now()
    const mp = props.get(m)
    const target = renderer.getRenderTarget()
    const xr = target !== null && (target as { isXRRenderTarget?: boolean }).isXRRenderTarget === true
    const colorSpace = target === null ? renderer.outputColorSpace : xr ? target.texture.colorSpace : THREE.LinearSRGBColorSpace
    const toneMapTarget = target === null || xr ? renderer.toneMapping : THREE.NoToneMapping
    const lightsVersion = internals!.renderState?.state.lights.state.version ?? -1
    const why = check(rec, m, mp, scene, geometry, colorSpace, toneMapTarget, lightsVersion)
    if (why !== null) return why
    const span = drawSpan(geometry, group)
    if (span === null) return 'empty'
    const index = geometry.index
    const type = index !== null ? indexType(index.array) : null
    if (index !== null && type === null) return 'indexType'
    if (mp.currentProgram !== (rec.program as unknown) || (rec.needsLights && mp.lightsStateVersion !== lightsVersion)) adopt(mp, rec, lightsVersion)
    const stats = retainedCounters.frame
    // read by live GL call counts (a scratch census): the GL calls a replay issues
    ;(globalThis as { __it3dInBlock?: boolean }).__it3dInBlock = true
    const program = rec.program
    const pU = program.getUniforms()
    const mU = rec.uniforms
    const textures = internals!.textures
    textures.resetTextureUnits()
    const switched = state.useProgram(program.program)
    const first = programEpoch.get(program) !== callEpoch
    if (first) {
      programEpoch.set(program, callEpoch)
      // three's camera uniforms on a program switch (`setProgram`)
      pU.setValue(gl, 'projectionMatrix', camera.projectionMatrix)
      pU.setValue(gl, 'viewMatrix', camera.matrixWorldInverse)
      const uCamPos = pU.map.cameraPosition
      if (uCamPos !== undefined) uCamPos.setValue(gl, _v3.setFromMatrixPosition(camera.matrixWorld))
      if (renderer.capabilities.logarithmicDepthBuffer) pU.setValue(gl, 'logDepthBufFC', 2.0 / (Math.log((camera as THREE.PerspectiveCamera).far + 1.0) / Math.LN2))
      pU.setValue(gl, 'isOrthographic', (camera as THREE.OrthographicCamera).isOrthographicCamera === true)
    }
    const refresh = first || switched || m.id !== boundMatId
    if (refresh || mp.receiveShadow !== o.receiveShadow) {
      mp.receiveShadow = o.receiveShadow
      pU.setValue(gl, 'receiveShadow', o.receiveShadow)
    }
    if (m.envMap === null && scene.environment !== null) mU.envMapIntensity.value = scene.environmentIntensity
    if (refresh) {
      stats.switches++
      pU.setValue(gl, 'toneMappingExposure', renderer.toneMappingExposure)
      const fog = scene.fog
      if (fog && m.fog === true) {
        fog.color.getRGB(mU.fogColor.value as THREE.Color, target === null ? renderer.outputColorSpace : xr ? target.texture.colorSpace : THREE.ColorManagement.workingColorSpace)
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
      if (first || !retainedState.subset) {
        // the program's first draw in the render call: everything, the lights and the shared entries too
        if (mp.needsLights) for (const k of LIGHT_UNIFORMS) mU[k].needsUpdate = true
        uploadCtor.upload(gl, rec.list, mU, textures)
        stats.full++
        stats.entries += rec.list.length
      } else {
        const sub = plans.subset(program, m, rec.list)
        uploadCtor.upload(gl, sub, mU, textures)
        stats.entries += sub.length
      }
    }
    // the matrices three's renderObject computed for this draw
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
    boundMatId = m.id
    // three's next draw refreshes its material in full
    internals!.currentMaterialId = -1
    ;(globalThis as { __it3dInBlock?: boolean }).__it3dInBlock = false
    retainedCounters.drawn++
    stats.drawn++
    stats.replayMs += performance.now() - t0
    return null
  }
}
