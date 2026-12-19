// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * fastDraw3d.ts — OUR OWN PER-DRAW PATH FOR THE PLAIN OPAQUE MeshStandardMaterial DRAWS (the `fastDraw`
 * console knob, `perfToggles3d`, off by default; a prototype the lead measures live).
 *
 * WHY. The frame is main-thread bound and three r170's `renderBufferDirect` costs about 20 us a call
 * (694 calls, 13.6 ms a Live Fire frame): `setProgram`'s program checks, the camera and light uniform
 * walks on every program switch, the material upload, `bindingStates.setup`'s VAO lookups.
 *
 * WHAT IT DOES. `installFastDraw` wraps `renderer.renderBufferDirect` (outermost: installed after the late
 * link and first draw watches). A draw goes through the lean path only when every check in `fastPath`
 * holds; anything else is three's own call, unchanged. The lean path issues the GL work three would:
 *  - the same program checks three's `setProgram` makes (version, lights version, colour space, tone
 *    mapping, env map, fog, clipping, vertex alphas and tangents), against what three left in the
 *    material's properties; any difference goes to three, which resolves the program;
 *  - the camera and light uniforms are not walked again: a program reaches the lean path only after
 *    three itself drew with it in this render call and this camera (`programEpoch`), which uploaded both,
 *    and a GL program keeps its uniform values; the lights state is fixed for a render call;
 *  - the material uniforms are refreshed and uploaded exactly as three does (`refreshStandard`, ported
 *    from r170's WebGLMaterials for MeshStandardMaterial, then three's own `WebGLUniforms.upload` through
 *    the program's uniform objects, so `arrayUniformCache3d`'s per-program check stays true), only when
 *    the program or the material changed from the previous draw (three's rule);
 *  - the clip planes of a cut material (`mapCut3d`) are projected as three's WebGLClipping does;
 *  - the VAO three's binding states built for (geometry, program) is bound directly; three's own belief of
 *    the bound VAO is restored before its next draw and at the end of the render call;
 *  - the same draw call and range, and the same `renderer.info` counts.
 * Three's private `_currentMaterialId` is not ours to write: when three's next draw is the material it
 * last drew itself and a lean draw came between, three's state is told no program is current, so it
 * refreshes that draw in full. `renderer.state` is used for program, material state and textures, so
 * three's state cache stays true.
 *
 * `window.__it3dFastDraw`: lean draws, three's draws by reason, the last frame's split.
 */
import * as THREE from 'three'

/** The scene sets these at each frame (`fastDrawFrame`). */
export const fastDrawState = {
  enabled: false,
  camera: null as THREE.Camera | null,
}

export interface FastDrawCounters {
  fast: number
  slow: Record<string, number>
  lastFrame: { fast: number; slow: number }
  frame: { fast: number; slow: number }
}

export const fastDrawCounters: FastDrawCounters = { fast: 0, slow: {}, lastFrame: { fast: 0, slow: 0 }, frame: { fast: 0, slow: 0 } }

declare global {
  interface Window {
    __it3dFastDraw?: FastDrawCounters & { reset: () => void }
  }
}

/** fastDrawFrame: the scene's frame starts; the knob and the main camera for this frame. */
export function fastDrawFrame(knob: boolean, camera: THREE.Camera | null): void {
  fastDrawState.enabled = knob
  fastDrawState.camera = camera
  fastDrawCounters.lastFrame = fastDrawCounters.frame
  fastDrawCounters.frame = { fast: 0, slow: 0 }
}

/**
 * eligibleKind: why this (object, material) can never take the lean path, or null when its kind can. Pure:
 * a plain Mesh (not skinned, instanced, batched, points, line, sprite) with one opaque, filled, non-physical
 * MeshStandardMaterial and no morph targets.
 */
export function eligibleKind(object: THREE.Object3D, material: THREE.Material, geometry: THREE.BufferGeometry): string | null {
  const o = object as THREE.Object3D & Record<string, unknown>
  if (o.isMesh !== true) return 'notMesh'
  if (o.isSkinnedMesh || o.isInstancedMesh || o.isBatchedMesh) return 'meshKind'
  const m = material as THREE.MeshStandardMaterial & Record<string, unknown>
  if (m.isMeshStandardMaterial !== true) return 'materialType'
  if (m.isMeshPhysicalMaterial === true) return 'physical'
  if (m.transparent === true) return 'transparent'
  if (m.wireframe === true) return 'wireframe'
  const ma = geometry.morphAttributes
  if (ma && (ma.position || ma.normal || ma.color)) return 'morph'
  return null
}

/**
 * ProgramEpochs: the render call and camera of three's last draw with each program. A program three drew
 * with in the current render call and camera has this call's camera and light uniforms (three uploads both
 * the first time a program is used after a camera change or a program switch), so the lean path need not
 * walk them again. Pure: the tests drive it.
 */
export class ProgramEpochs {
  private epoch = 0
  private readonly seen = new WeakMap<object, { epoch: number; camera: object }>()
  /** A render call starts or ends: every mark is stale. */
  bump(): void { this.epoch++ }
  current(): number { return this.epoch }
  /** three drew with `program` and `camera` now. */
  mark(program: object, camera: object): void {
    const s = this.seen.get(program)
    if (s) { s.epoch = this.epoch; s.camera = camera } else this.seen.set(program, { epoch: this.epoch, camera })
  }
  /** `program` has this render call's uniforms for `camera`. */
  ready(program: object, camera: object): boolean {
    const s = this.seen.get(program)
    return s !== undefined && s.epoch === this.epoch && s.camera === camera
  }
}

/** The GL index type and bytes per element of an index array, as three's WebGLAttributes picks them. */
export function indexType(array: ArrayLike<number>): [number, number] | null {
  if (array instanceof Uint32Array) return [0x1405, 4] // UNSIGNED_INT
  if (array instanceof Uint16Array) return [0x1403, 2] // UNSIGNED_SHORT
  if (array instanceof Uint8Array) return [0x1401, 1] // UNSIGNED_BYTE
  return null
}

/** drawSpan: three's draw range for a non-wireframe draw (`renderBufferDirect`), or null when it draws nothing. */
export function drawSpan(geometry: THREE.BufferGeometry, group: { start: number; count: number } | null): [number, number] | null {
  const index = geometry.index
  const position = geometry.attributes.position
  const dr = geometry.drawRange
  let start = dr.start
  let end = dr.start + dr.count
  if (group !== null) {
    start = Math.max(start, group.start)
    end = Math.min(end, group.start + group.count)
  }
  if (index !== null) { start = Math.max(start, 0); end = Math.min(end, index.count) } else if (position !== undefined && position !== null) { start = Math.max(start, 0); end = Math.min(end, position.count) }
  const count = end - start
  if (count < 0 || count === Infinity) return null
  return [start, count]
}

export interface Uniform { value: unknown; needsUpdate?: boolean }
export type Uniforms = Record<string, Uniform>
interface ProgramUniforms { setValue(gl: WebGL2RenderingContext, name: string, value: unknown, textures?: unknown): void; seq: unknown[] }
interface Program { program: WebGLProgram; getUniforms(): ProgramUniforms }
interface UploadCtor { upload(gl: WebGL2RenderingContext, seq: unknown[], values: Uniforms, textures: unknown): void }
interface Textures { resetTextureUnits(): void }
export interface MatProps {
  currentProgram?: Program
  __version?: number
  needsLights?: boolean
  lightsStateVersion?: number
  outputColorSpace?: string
  batching?: boolean
  instancing?: boolean
  skinning?: boolean
  morphTargets?: boolean
  morphNormals?: boolean
  morphColors?: boolean
  morphTargetsCount?: number
  envMap?: THREE.Texture | null
  envMapRotation?: THREE.Euler
  fog?: THREE.Fog | THREE.FogExp2 | null
  numClippingPlanes?: number
  numIntersection?: number
  vertexAlphas?: boolean
  vertexTangents?: boolean
  toneMapping?: number
  uniforms?: Uniforms
  uniformsList?: unknown[] | null
  receiveShadow?: boolean
  clippingState?: Float32Array | null
}

/** What three left for one (object, material) at its last draw through three. */
interface Entry {
  program: Program
  target: THREE.WebGLRenderTarget | null
  envSrc: THREE.Texture | null
  envVer: number
  envMap: THREE.Texture | null | undefined
  index: THREE.BufferAttribute | null
  indexVer: number
  attrs: THREE.BufferAttribute[]
  attrVers: number[]
  vao: WebGLVertexArrayObject | null
  geoGen: number
}

export const LIGHT_UNIFORMS = ['ambientLightColor', 'lightProbe', 'directionalLights', 'directionalLightShadows', 'pointLights', 'pointLightShadows', 'spotLights', 'spotLightShadows', 'rectAreaLights', 'hemisphereLights']

const _e1 = new THREE.Euler()
const _m1 = new THREE.Matrix4()
const _plane = new THREE.Plane()
const _viewNormal = new THREE.Matrix3()

function refreshTransform(map: THREE.Texture, u: Uniform): void {
  if (map.matrixAutoUpdate === true) map.updateMatrix()
  ;(u.value as THREE.Matrix3).copy(map.matrix)
}

/** refreshStandard: r170 WebGLMaterials `refreshUniformsCommon` + `refreshUniformsStandard`, for a MeshStandardMaterial. */
export function refreshStandard(u: Uniforms, m: THREE.MeshStandardMaterial, mp: MatProps): void {
  u.opacity.value = m.opacity
  if (m.color) (u.diffuse.value as THREE.Color).copy(m.color)
  if (m.emissive) (u.emissive.value as THREE.Color).copy(m.emissive).multiplyScalar(m.emissiveIntensity)
  if (m.map) { u.map.value = m.map; refreshTransform(m.map, u.mapTransform) }
  if (m.alphaMap) { u.alphaMap.value = m.alphaMap; refreshTransform(m.alphaMap, u.alphaMapTransform) }
  if (m.bumpMap) {
    u.bumpMap.value = m.bumpMap
    refreshTransform(m.bumpMap, u.bumpMapTransform)
    u.bumpScale.value = m.bumpScale
    if (m.side === THREE.BackSide) (u.bumpScale.value as number) *= -1
  }
  if (m.normalMap) {
    u.normalMap.value = m.normalMap
    refreshTransform(m.normalMap, u.normalMapTransform)
    ;(u.normalScale.value as THREE.Vector2).copy(m.normalScale)
    if (m.side === THREE.BackSide) (u.normalScale.value as THREE.Vector2).negate()
  }
  if (m.displacementMap) {
    u.displacementMap.value = m.displacementMap
    refreshTransform(m.displacementMap, u.displacementMapTransform)
    u.displacementScale.value = m.displacementScale
    u.displacementBias.value = m.displacementBias
  }
  if (m.emissiveMap) { u.emissiveMap.value = m.emissiveMap; refreshTransform(m.emissiveMap, u.emissiveMapTransform) }
  const sm = (m as unknown as { specularMap?: THREE.Texture | null }).specularMap
  if (sm) { u.specularMap.value = sm; refreshTransform(sm, u.specularMapTransform) }
  if (m.alphaTest > 0) u.alphaTest.value = m.alphaTest
  const envMap = mp.envMap
  if (envMap) {
    u.envMap.value = envMap
    _e1.copy(mp.envMapRotation!)
    _e1.x *= -1; _e1.y *= -1; _e1.z *= -1
    const cube = (envMap as THREE.CubeTexture).isCubeTexture && (envMap as { isRenderTargetTexture?: boolean }).isRenderTargetTexture === false
    if (cube) { _e1.y *= -1; _e1.z *= -1 }
    ;(u.envMapRotation.value as THREE.Matrix3).setFromMatrix4(_m1.makeRotationFromEuler(_e1))
    u.flipEnvMap.value = cube ? -1 : 1
    const x = m as unknown as { reflectivity: number; ior: number; refractionRatio: number }
    u.reflectivity.value = x.reflectivity
    u.ior.value = x.ior
    u.refractionRatio.value = x.refractionRatio
  }
  if (m.lightMap) { u.lightMap.value = m.lightMap; u.lightMapIntensity.value = m.lightMapIntensity; refreshTransform(m.lightMap, u.lightMapTransform) }
  if (m.aoMap) { u.aoMap.value = m.aoMap; u.aoMapIntensity.value = m.aoMapIntensity; refreshTransform(m.aoMap, u.aoMapTransform) }
  u.metalness.value = m.metalness
  if (m.metalnessMap) { u.metalnessMap.value = m.metalnessMap; refreshTransform(m.metalnessMap, u.metalnessMapTransform) }
  u.roughness.value = m.roughness
  if (m.roughnessMap) { u.roughnessMap.value = m.roughnessMap; refreshTransform(m.roughnessMap, u.roughnessMapTransform) }
  if (m.envMap) u.envMapIntensity.value = m.envMapIntensity
}

/**
 * installFastDraw wraps the renderer's `renderBufferDirect` and `render` and the context's
 * `bindVertexArray` once. Nothing changes while the knob is off: every draw calls three's own.
 */
export function installFastDraw(renderer: THREE.WebGLRenderer): void {
  const marker = renderer as unknown as { __it3dFastDraw?: boolean }
  if (marker.__it3dFastDraw) return
  marker.__it3dFastDraw = true
  const gl = renderer.getContext() as WebGL2RenderingContext
  if (typeof gl.bindVertexArray !== 'function') return
  const props = renderer.properties as unknown as { get(o: object): MatProps }
  const state = renderer.state as unknown as {
    useProgram(p: WebGLProgram | null): boolean
    setMaterial(m: THREE.Material, frontFaceCW: boolean): void
  }
  const epochs = new ProgramEpochs()
  const cache = new WeakMap<THREE.Object3D, Map<THREE.Material, Entry>>()
  const geoGen = new WeakMap<THREE.BufferGeometry, number>()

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

  // three's WebGLTextures, taken from its own `WebGLUniforms.upload` the first time a material uploads.
  let textures: Textures | null = null
  let uploadCtor: UploadCtor | null = null
  const capture = (program: Program) => {
    if (uploadCtor) return
    const ctor = program.getUniforms().constructor as unknown as UploadCtor
    const upload = ctor.upload
    uploadCtor = ctor
    ctor.upload = function (g, seq, values, t) {
      if (t) { textures = t as Textures; ctor.upload = upload }
      return upload.call(this, g, seq, values, t)
    }
  }

  // three's `_currentMaterialId` as far as we can know it (its last own draw; -1 after a render call),
  // whether a lean draw came after it, and the material whose uniforms the current program holds.
  let threeMatId = -1
  let leanSince = false
  let lastMatId = -1
  let lightsVersion = -1
  let lightsEpoch = -1

  const render = renderer.render
  renderer.render = function (this: THREE.WebGLRenderer, ...args: Parameters<typeof render>) {
    epochs.bump()
    try {
      return render.apply(this, args)
    } finally {
      restoreVao()
      epochs.bump()
      threeMatId = -1
      lastMatId = -1
      leanSince = false
    }
  } as typeof render

  const slow = (reason: string) => {
    fastDrawCounters.slow[reason] = (fastDrawCounters.slow[reason] ?? 0) + 1
    fastDrawCounters.frame.slow++
  }

  const original = renderer.renderBufferDirect
  const wrapper = function (this: THREE.WebGLRenderer, camera: THREE.Camera, scene: THREE.Scene | null, geometry: THREE.BufferGeometry, material: THREE.Material, object: THREE.Object3D, group: THREE.Group | null) {
    if (fastDrawState.enabled) {
      const why = fastPath(camera, scene, geometry, material, object, group as unknown as { start: number; count: number } | null)
      if (why === null) return
      slow(why)
    }
    // three's own draw: its view of the bound VAO and the current material made true first.
    restoreVao()
    if (leanSince && material.id === threeMatId) state.useProgram(null)
    leanSince = false
    original.call(this, camera, scene as THREE.Scene, geometry, material, object, group)
    threeMatId = material.id
    lastMatId = material.id
    if (fastDrawState.enabled) remember(camera, scene, geometry, material, object)
  }
  renderer.renderBufferDirect = wrapper as typeof original

  function remember(camera: THREE.Camera, scene: THREE.Scene | null, geometry: THREE.BufferGeometry, material: THREE.Material, object: THREE.Object3D): void {
    if (eligibleKind(object, material, geometry) !== null) return
    const mp = props.get(material)
    const program = mp.currentProgram
    if (!program) return
    capture(program)
    epochs.mark(program, camera)
    if (mp.needsLights) { lightsVersion = mp.lightsStateVersion ?? -1; lightsEpoch = epochs.current() }
    const envSrc = (material as THREE.MeshStandardMaterial).envMap || scene?.environment || null
    // A disposed geometry's VAOs are deleted by three: its entries go stale.
    if (!geoGen.has(geometry)) {
      geoGen.set(geometry, 0)
      geometry.addEventListener('dispose', () => geoGen.set(geometry, (geoGen.get(geometry) ?? 0) + 1))
    }
    const names = Object.keys(geometry.attributes)
    const attrs = names.map((n) => geometry.attributes[n] as THREE.BufferAttribute)
    let per = cache.get(object)
    if (!per) cache.set(object, (per = new Map()))
    per.set(material, {
      program,
      target: renderer.getRenderTarget(),
      envSrc,
      envVer: envSrc ? envSrc.version : 0,
      envMap: mp.envMap,
      index: geometry.index,
      indexVer: geometry.index ? geometry.index.version : 0,
      attrs,
      attrVers: attrs.map((a) => a.version),
      vao: threeVao,
      geoGen: geoGen.get(geometry) ?? 0,
    })
  }

  /** fastPath: draws through the lean path and returns null, or returns why three must draw it. */
  function fastPath(camera: THREE.Camera, scene: THREE.Scene | null, geometry: THREE.BufferGeometry, material: THREE.Material, object: THREE.Object3D, group: { start: number; count: number } | null): string | null {
    if (renderer.renderBufferDirect !== (wrapper as unknown)) return 'wrapped' // a census frame wraps us
    if (camera !== fastDrawState.camera) return 'camera'
    if (scene === null || (scene as { isScene?: boolean }).isScene !== true) return 'scene'
    const kind = eligibleKind(object, material, geometry)
    if (kind !== null) return kind
    const entry = cache.get(object)?.get(material)
    if (!entry) return 'first'
    const mp = props.get(material)
    const program = mp.currentProgram
    if (!program || program !== entry.program) return 'program'
    if (!epochs.ready(program, camera)) return 'programEpoch'
    if (!textures || !uploadCtor) return 'textures'
    const mU = mp.uniforms
    if (!mU || !mp.uniformsList) return 'uniformList'
    const m = material as THREE.MeshStandardMaterial
    // three's needsProgramChange inputs, as `setProgram` reads them.
    if (m.version !== mp.__version) return 'version'
    if (mp.needsLights && (lightsEpoch !== epochs.current() || mp.lightsStateVersion !== lightsVersion)) return 'lights'
    // The compositor alternates two targets frame to frame: what three's checks read from the target
    // (its colour space and tone mapping) is compared below, not the target itself.
    const target = renderer.getRenderTarget()
    const xr = target !== null && (target as { isXRRenderTarget?: boolean }).isXRRenderTarget === true
    const colorSpace = target === null ? renderer.outputColorSpace : xr ? target.texture.colorSpace : THREE.LinearSRGBColorSpace
    if (mp.outputColorSpace !== colorSpace) return 'colorSpace'
    if (mp.batching || mp.instancing || mp.skinning || mp.morphTargets || mp.morphNormals || mp.morphColors || mp.morphTargetsCount) return 'programKind'
    const envSrc = m.envMap || scene.environment || null
    // three's cube-UV map lookup returns a render-target env map as it is unless it awaits a PMREM update.
    const pmrem = envSrc !== null && (envSrc as { isRenderTargetTexture?: boolean }).isRenderTargetTexture === true && (envSrc as { needsPMREMUpdate?: boolean }).needsPMREMUpdate === true
    if (envSrc !== entry.envSrc || (envSrc !== null && (envSrc.version !== entry.envVer || pmrem))) return 'env'
    if (mp.envMap !== entry.envMap) return 'env'
    if (m.fog === true && mp.fog !== scene.fog) return 'fog'
    if (renderer.clippingPlanes.length !== 0) return 'globalClip'
    const planes = m.clippingPlanes
    const nPlanes = renderer.localClippingEnabled && planes !== null && planes.length > 0 ? planes.length : 0
    if (mp.numClippingPlanes !== undefined && (mp.numClippingPlanes !== nPlanes || mp.numIntersection !== (m.clipIntersection ? nPlanes : 0))) return 'clip'
    const attrs = geometry.attributes
    const color = attrs.color as THREE.BufferAttribute | undefined
    const vertexAlphas = m.vertexColors === true && !!color && color.itemSize === 4
    if (mp.vertexAlphas !== vertexAlphas) return 'vertexAlphas'
    const vertexTangents = !!attrs.tangent && (!!m.normalMap || (m as unknown as { anisotropy?: number }).anisotropy! > 0)
    if (mp.vertexTangents !== vertexTangents) return 'vertexTangents'
    const toneMapping = m.toneMapped ? (target === null || xr ? renderer.toneMapping : THREE.NoToneMapping) : THREE.NoToneMapping
    if (mp.toneMapping !== toneMapping) return 'toneMapping'
    // The VAO three built is still the right one: same index and attributes, same versions.
    const index = geometry.index
    if (index !== entry.index || (index !== null && index.version !== entry.indexVer)) return 'geometry'
    const ea = entry.attrs
    let n = 0
    for (const k in attrs) {
      const a = attrs[k] as THREE.BufferAttribute
      if (ea[n] !== a || a.version !== entry.attrVers[n]) return 'geometry'
      n++
    }
    if (n !== ea.length) return 'geometry'
    if (entry.vao === null || entry.geoGen !== geoGen.get(geometry)) return 'vao'
    const span = drawSpan(geometry, group)
    if (span === null) return 'empty'
    const type = index !== null ? indexType(index.array) : null
    if (index !== null && type === null) return 'indexType'

    // The lean draw: what three's setProgram + renderBufferDirect do for this case.
    const frontFaceCW = object.matrixWorld.determinant() < 0
    textures.resetTextureUnits()
    if (nPlanes > 0) {
      // WebGLClipping.setState + projectPlanes for a material with its own planes and no global ones.
      const u = mU.clippingPlanes
      let dst = mp.clippingState ?? null
      const flat = nPlanes * 4
      if (dst === null || dst.length < flat) dst = new Float32Array(flat)
      const view = camera.matrixWorldInverse
      _viewNormal.getNormalMatrix(view)
      for (let i = 0, i4 = 0; i !== nPlanes; ++i, i4 += 4) {
        _plane.copy(planes![i]).applyMatrix4(view, _viewNormal)
        _plane.normal.toArray(dst, i4)
        dst[i4 + 3] = _plane.constant
      }
      u.value = dst
      u.needsUpdate = true
      mp.clippingState = dst
    }
    const pU = program.getUniforms()
    const switched = state.useProgram(program.program)
    const refreshMaterial = switched || material.id !== lastMatId
    if (refreshMaterial || mp.receiveShadow !== object.receiveShadow) {
      mp.receiveShadow = object.receiveShadow
      pU.setValue(gl, 'receiveShadow', object.receiveShadow)
    }
    if (m.envMap === null && scene.environment !== null) mU.envMapIntensity.value = scene.environmentIntensity
    if (refreshMaterial) {
      pU.setValue(gl, 'toneMappingExposure', renderer.toneMappingExposure)
      // The program has this render call's lights (`epochs.ready`): three's rule for a draw that needs no light refresh.
      if (mp.needsLights) for (const k of LIGHT_UNIFORMS) mU[k].needsUpdate = false
      const fog = scene.fog
      if (fog && m.fog === true) {
        // three's getUnlitUniformColorSpace
        fog.color.getRGB(mU.fogColor.value as THREE.Color, target === null ? renderer.outputColorSpace : (xr ? target.texture.colorSpace : THREE.ColorManagement.workingColorSpace))
        if ((fog as THREE.Fog).isFog) { mU.fogNear.value = (fog as THREE.Fog).near; mU.fogFar.value = (fog as THREE.Fog).far } else if ((fog as THREE.FogExp2).isFogExp2) mU.fogDensity.value = (fog as THREE.FogExp2).density
      }
      refreshStandard(mU, m, mp)
      uploadCtor.upload(gl, mp.uniformsList, mU, textures)
    }
    pU.setValue(gl, 'modelViewMatrix', object.modelViewMatrix)
    pU.setValue(gl, 'normalMatrix', object.normalMatrix)
    pU.setValue(gl, 'modelMatrix', object.matrixWorld)
    state.setMaterial(material, frontFaceCW)
    if (glVao !== entry.vao) { bindVao.call(gl, entry.vao); glVao = entry.vao }
    const [start, count] = span
    if (type !== null) gl.drawElements(gl.TRIANGLES, count, type[0], start * type[1])
    else gl.drawArrays(gl.TRIANGLES, start, count)
    renderer.info.update(count, gl.TRIANGLES, 1)
    lastMatId = material.id
    leanSince = true
    fastDrawCounters.fast++
    fastDrawCounters.frame.fast++
    return null
  }

  if (typeof window !== 'undefined') {
    window.__it3dFastDraw = Object.assign(fastDrawCounters, {
      reset: () => { fastDrawCounters.fast = 0; fastDrawCounters.slow = {} },
    })
  }
}
