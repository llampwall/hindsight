// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * webgpuLab.ts — a measurement spike, not a port: does three's WebGPURenderer cut the main
 * thread's draw submission and the load-time program/pipeline stalls for our map geometry,
 * compared with WebGLRenderer, inside the app's own WebView2?
 *
 * It loads the match's map GLB exactly as the viewer does (`fetchMesh`, `fetchBVHCache`,
 * `loadMapModel`, the renderer's own KTX2 loader), then draws the meshes as they come out of the
 * load (the exported merged meshes and the instanced draws; the viewer's later `batchDraws` is not
 * run, it needs the scene's lighting) with ONE simple material per base color texture: a
 * MeshBasicMaterial on WebGL, a MeshBasicNodeMaterial on WebGPU (unlit: the merged surfaces carry
 * no normal attribute). Every mesh's geometry is
 * reduced to float32 position / normal / uv, on both renderers alike, so both draw the same
 * vertices and WebGPU never meets a vertex format it lacks (three-component 8/16-bit).
 *
 * A fixed orbit through the map's bounds runs for `seconds`; the result lands on
 * `window.__it3dLab` (`LabResult`), read by `tools/theater.mjs lab`.
 *
 * Timing: `cpuRenderMs` is the wall time of the synchronous part of one frame's render call. On
 * WebGL that is `renderer.render`. On WebGPU it is `renderer.renderAsync` up to the promise it
 * returns (r170: once initialized, `renderAsync` runs `_renderScene` synchronously and only then
 * awaits the timestamp read-back), so the read-back wait is not counted. `compileMs` is
 * `renderer.compileAsync(scene, camera)` before the first frame. `firstFrameMs` runs from the end
 * of that compile to the next animation frame after the first render (what a load would still
 * stall on). `gpuMs` is the timestamp query on WebGPU (`trackTimestamp`, `info.render.timestamp`)
 * and EXT_disjoint_timer_query_webgl2 on WebGL, null when absent.
 *
 * Everything from `three/webgpu` is behind a dynamic import, and this module itself is only
 * reached through the lazy lab route (`App.tsx`), so the viewer's bundle and load are unchanged.
 */
import * as THREE from 'three'

import { fetchBVHCache } from '../lib/api/standalone'
import { createKtx2Loader, type Ktx2Renderer } from '../features/match-replay/scene3d/ktx2Textures3d'
import { isShadowOnlyNode, loadMapModel } from '../features/match-replay/scene3d/mapModel'
import { fetchMesh } from '../features/match-replay/scene3d/meshFetch'

export type LabRenderer = 'webgl' | 'webgpu'

export interface Spread { median: number; p90: number }

export interface LabResult {
  renderer: LabRenderer
  stage: string
  done: boolean
  error?: string
  gpuAvailable?: boolean
  /** The backend three actually ran (WebGPURenderer falls back to WebGL2 without a device). */
  backend?: string
  adapterInfo?: Record<string, string> | null
  drawCalls?: number
  triangles?: number
  meshes?: { plain: number; instanced: number; batched: number; skipped: number; noNormal: number; materials: number }
  /** Each BatchedMesh rebuilt as plain / instanced meshes over float32 data: batches in, draws out. */
  batchedRebuilt?: { batches: number; instances: number; draws: number }
  /** Base color textures on (&textures=on) or off (the default: both renderers draw untextured). */
  textures?: boolean
  /** Textures dropped on both renderers because r170's WebGPU backend has no format for them (BC7, BC5...). */
  texturesDropped?: number
  /** Uncaptured GPU errors and the renderer's console errors and warnings during the run (deduplicated, counted). */
  errors?: string[]
  firstFrameMs?: number
  compileMs?: number
  cpuRenderMs?: Spread
  frameMs?: Spread
  gpuMs?: Spread | null
  frames?: number
  /** Which call `cpuRenderMs` timed. */
  renderCall?: string
  loadMs?: number
  /** Bytes the lab allocated converting vertex attributes to float32 (`FloatAttributes`). */
  geometryBytes?: number
}

declare global {
  interface Window { __it3dLab?: LabResult }
}

function publish(result: LabResult): void {
  window.__it3dLab = { ...result }
}

export function spread(samples: readonly number[]): Spread | null {
  if (samples.length === 0) return null
  const sorted = [...samples].sort((a, b) => a - b)
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
  return { median: round(at(0.5)), p90: round(at(0.9)) }
}

function round(v: number): number {
  return Math.round(v * 1000) / 1000
}

const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve))

type AnyAttribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute

/**
 * FloatAttributes converts attributes to plain float32 once per underlying data: a map GLB's
 * surfaces share one vertex buffer (`mapModel.ts` `tightenBounds`, each surface an index over it)
 * and `geometryPerMaterial`'s copies share attributes and index, so a conversion per geometry
 * copied the whole shared buffer for every mesh ("Array buffer allocation failed" on Aquarius and
 * Recharge). Keyed by the source array (and, interleaved, its offset and size). A plain
 * non-interleaved Float32 attribute is used as it is. `bytes` counts what was allocated.
 */
export class FloatAttributes {
  bytes = 0
  private readonly done = new Map<ArrayLike<number>, Map<string, THREE.BufferAttribute>>()

  private readonly indices = new Map<ArrayLike<number>, THREE.BufferAttribute>()

  /** index: `a` as it is, or a uint8 index widened to uint16 once (WebGPU takes uint16 / uint32 only). */
  index(a: THREE.BufferAttribute): THREE.BufferAttribute {
    if (!(a.array instanceof Uint8Array)) return a
    let out = this.indices.get(a.array)
    if (!out) {
      const data = Uint16Array.from(a.array)
      this.bytes += data.byteLength
      this.indices.set(a.array, out = new THREE.BufferAttribute(data, 1))
    }
    return out
  }

  of(a: AnyAttribute): THREE.BufferAttribute {
    const interleaved = (a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute === true
    if (!interleaved && (a as THREE.BufferAttribute).array instanceof Float32Array) return a as THREE.BufferAttribute
    const source = interleaved ? (a as THREE.InterleavedBufferAttribute).data.array : (a as THREE.BufferAttribute).array
    const key = interleaved ? `${(a as THREE.InterleavedBufferAttribute).offset}:${a.itemSize}:${a.normalized}` : `${a.itemSize}:${a.normalized}`
    let bySource = this.done.get(source)
    if (!bySource) this.done.set(source, bySource = new Map())
    let out = bySource.get(key)
    if (!out) {
      const size = a.itemSize
      const data = new Float32Array(a.count * size)
      for (let i = 0; i < a.count; i++) {
        data[i * size] = a.getX(i)
        if (size > 1) data[i * size + 1] = a.getY(i)
        if (size > 2) data[i * size + 2] = a.getZ(i)
        if (size > 3) data[i * size + 3] = a.getW(i)
      }
      this.bytes += data.byteLength
      bySource.set(key, out = new THREE.BufferAttribute(data, size))
    }
    return out
  }
}

/**
 * floatGeometry: a geometry over `geometry`'s position / normal / uv as float32 (`floats`, shared
 * across geometries), its own index, groups and draw range kept as they are.
 */
export function floatGeometry(geometry: THREE.BufferGeometry, floats: FloatAttributes): THREE.BufferGeometry {
  const out = new THREE.BufferGeometry()
  for (const name of ['position', 'normal', 'uv']) {
    const a = geometry.getAttribute(name) as AnyAttribute | undefined
    if (a) out.setAttribute(name, floats.of(a))
  }
  if (geometry.index) out.setIndex(floats.index(geometry.index))
  for (const g of geometry.groups) out.addGroup(g.start, g.count, g.materialIndex)
  out.setDrawRange(geometry.drawRange.start, geometry.drawRange.count)
  out.boundingBox = geometry.boundingBox?.clone() ?? null
  out.boundingSphere = geometry.boundingSphere?.clone() ?? null
  return out
}

/** The compressed formats r170's WebGPU backend maps (WebGPUTextureUtils): S3TC, ETC2 and ASTC. */
const WEBGPU_COMPRESSED: ReadonlySet<number> = new Set([
  THREE.RGBA_S3TC_DXT1_Format, THREE.RGBA_S3TC_DXT3_Format, THREE.RGBA_S3TC_DXT5_Format, THREE.RGB_ETC2_Format, THREE.RGBA_ETC2_EAC_Format,
  THREE.RGBA_ASTC_4x4_Format, THREE.RGBA_ASTC_5x4_Format, THREE.RGBA_ASTC_5x5_Format, THREE.RGBA_ASTC_6x5_Format, THREE.RGBA_ASTC_6x6_Format,
  THREE.RGBA_ASTC_8x5_Format, THREE.RGBA_ASTC_8x6_Format, THREE.RGBA_ASTC_8x8_Format, THREE.RGBA_ASTC_10x5_Format, THREE.RGBA_ASTC_10x6_Format,
  THREE.RGBA_ASTC_10x8_Format, THREE.RGBA_ASTC_10x10_Format, THREE.RGBA_ASTC_12x10_Format, THREE.RGBA_ASTC_12x12_Format,
])

/** webgpuDrawable: three r170's WebGPU backend can upload the texture (uncompressed, or a format it maps). */
export function webgpuDrawable(t: THREE.Texture): boolean {
  return !(t as THREE.CompressedTexture).isCompressedTexture || WEBGPU_COMPRESSED.has(t.format as number)
}

/** withTimeout: `p`, or an error naming `label` after `ms` (a GPU wait never hangs the lab). */
export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const out = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${label}: no answer in ${ms / 1000} s`)), ms) })
  return Promise.race([p, out]).finally(() => clearTimeout(timer))
}

const GPU_TIMEOUT_MS = 90_000

/** baseColorOf: the material's base color texture, when it has a plain one. */
function baseColorOf(m: THREE.Material): THREE.Texture | null {
  const map = (m as THREE.MeshStandardMaterial).map
  return map && (map as THREE.Texture).isTexture ? map : null
}

interface LabRendererApi {
  backend: string
  info: () => { drawCalls: number; triangles: number }
  compile: (scene: THREE.Scene, camera: THREE.Camera) => Promise<void>
  /** Submits one frame; returns the synchronous wall time and a promise of the GPU ms (null if none). */
  frame: (scene: THREE.Scene, camera: THREE.Camera) => { cpu: number; gpu: Promise<number | null> }
  makeMaterial: (map: THREE.Texture | null, side: THREE.Side) => THREE.Material
  makeScene: () => { scene: THREE.Scene; camera: THREE.PerspectiveCamera }
  /** The two lights, from the renderer's own three build (WebGPU maps a light to its node by constructor). */
  makeLights: () => THREE.Object3D[]
  ktx2Host: Ktx2Renderer
  /** The WebGPU device, for its uncaptured errors; null on WebGL. */
  device: EventTarget | null
  dispose: () => void
}

/** lights: one sky light and one sun, made by `three` (whichever build the renderer is). */
function lights(three: typeof THREE): THREE.Object3D[] {
  const sun = new three.DirectionalLight(0xffffff, 2)
  sun.position.set(0.3, 1, 0.2)
  return [new three.HemisphereLight(0xdde6ff, 0x404040, 1.5), sun]
}

async function webglRenderer(canvas: HTMLCanvasElement, width: number, height: number): Promise<LabRendererApi> {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' })
  renderer.setPixelRatio(1)
  renderer.setSize(width, height, false)
  const gl = renderer.getContext() as WebGL2RenderingContext
  const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2') as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null
  const pending: { query: WebGLQuery; resolve: (v: number | null) => void }[] = []
  const poll = () => {
    while (pending.length > 0 && timer) {
      const { query, resolve } = pending[0]
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) break
      pending.shift()
      const disjoint = gl.getParameter(timer.GPU_DISJOINT_EXT) as boolean
      const ns = gl.getQueryParameter(query, gl.QUERY_RESULT) as number
      gl.deleteQuery(query)
      resolve(disjoint ? null : ns / 1e6)
    }
  }
  return {
    backend: 'WebGL2',
    info: () => ({ drawCalls: renderer.info.render.calls, triangles: renderer.info.render.triangles }),
    compile: async (scene, camera) => { await renderer.compileAsync(scene, camera) },
    frame(scene, camera) {
      poll()
      let gpu: Promise<number | null> = Promise.resolve(null)
      const query = timer ? gl.createQuery() : null
      if (timer && query) {
        gl.beginQuery(timer.TIME_ELAPSED_EXT, query)
        gpu = new Promise((resolve) => pending.push({ query, resolve }))
      }
      const t0 = performance.now()
      renderer.render(scene, camera)
      const cpu = performance.now() - t0
      if (timer && query) gl.endQuery(timer.TIME_ELAPSED_EXT)
      return { cpu, gpu }
    },
    makeMaterial: (map, side) => new THREE.MeshBasicMaterial({ map, side, color: 0xb0b0b0 }),
    makeScene: () => ({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(70, width / height, 0.1, 5000) }),
    makeLights: () => lights(THREE),
    ktx2Host: renderer,
    device: null,
    dispose: () => { renderer.dispose() },
  }
}

async function webgpuRenderer(canvas: HTMLCanvasElement, width: number, height: number): Promise<LabRendererApi> {
  const W = await import('three/webgpu')
  const renderer = new W.WebGPURenderer({ canvas, antialias: false, trackTimestamp: true })
  renderer.setPixelRatio(1)
  renderer.setSize(width, height, false)
  await withTimeout(renderer.init(), GPU_TIMEOUT_MS, 'WebGPURenderer.init')
  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2 (WebGPURenderer fallback)'
  return {
    backend,
    info: () => ({ drawCalls: renderer.info.render.drawCalls, triangles: renderer.info.render.triangles }),
    compile: async (scene, camera) => { await renderer.compileAsync(scene, camera) },
    frame(scene, camera) {
      const t0 = performance.now()
      const done = renderer.renderAsync(scene, camera)
      const cpu = performance.now() - t0
      const gpu = done.then(() => {
        const ms = renderer.info.render.timestamp
        return typeof ms === 'number' && ms > 0 ? ms : null
      }, () => null)
      return { cpu, gpu }
    },
    makeMaterial: (map, side) => {
      // Unlit, as on WebGL: the map's merged surfaces carry no normal attribute, and this measures
      // submission and pipelines, not lighting.
      const m = new W.MeshBasicNodeMaterial({ side, color: 0xb0b0b0 })
      if (map) m.map = map as unknown as typeof m.map
      return m as unknown as THREE.Material
    },
    makeScene: () => ({
      scene: new W.Scene() as unknown as THREE.Scene,
      camera: new W.PerspectiveCamera(70, width / height, 0.1, 5000) as unknown as THREE.PerspectiveCamera,
    }),
    makeLights: () => lights(W as unknown as typeof THREE),
    ktx2Host: renderer as unknown as Ktx2Renderer,
    device: ((renderer.backend as unknown as { device?: EventTarget }).device) ?? null,
    dispose: () => { renderer.dispose() },
  }
}

export interface LabOptions {
  matchId: string
  renderer: LabRenderer
  seconds: number
  meshPath: string
  canvas: HTMLCanvasElement
  signal: AbortSignal
  /** Draw base color textures (off by default: both renderers then draw the same untextured surfaces). */
  textures?: boolean
}

/** runLab loads the map, draws the orbit and publishes the result on `window.__it3dLab`. */
export async function runLab(o: LabOptions): Promise<LabResult> {
  const result: LabResult = { renderer: o.renderer, stage: 'starting', done: false }
  const step = (stage: string) => { result.stage = stage; publish(result) }
  let api: LabRendererApi | null = null
  let dispose: (() => void) | null = null
  // Every GPU error and every console error or warning during the run (three reports pipeline and
  // texture-format failures there), deduplicated with a count.
  const seen = new Map<string, number>()
  const note = (text: string) => { const k = text.slice(0, 300); seen.set(k, (seen.get(k) ?? 0) + 1) }
  const flushErrors = () => { result.errors = [...seen].map(([k, n]) => (n > 1 ? `${n}x ${k}` : k)) }
  const { error: origError, warn: origWarn } = console
  console.error = (...args: unknown[]) => { note(args.map(String).join(' ')); origError.apply(console, args) }
  console.warn = (...args: unknown[]) => { note(args.map(String).join(' ')); origWarn.apply(console, args) }
  const onGpuError = (e: Event) => note(`GPU uncaptured: ${(e as Event & { error?: { message?: string } }).error?.message ?? 'unknown'}`)
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(o?: object): Promise<{ info?: Record<string, string> } | null> } }).gpu
    result.gpuAvailable = gpu !== undefined
    if (gpu) {
      const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null)
      const info = adapter?.info
      result.adapterInfo = info ? { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description } : null
    } else result.adapterInfo = null
    if (o.renderer === 'webgpu' && !gpu) throw new Error('navigator.gpu is missing: WebGPU is not exposed in this page')

    const width = Math.max(320, o.canvas.clientWidth || window.innerWidth)
    const height = Math.max(240, o.canvas.clientHeight || window.innerHeight)
    step('renderer')
    api = o.renderer === 'webgpu' ? await webgpuRenderer(o.canvas, width, height) : await webglRenderer(o.canvas, width, height)
    result.backend = api.backend
    api.device?.addEventListener('uncapturederror', onGpuError)

    step('download')
    const ktx2 = createKtx2Loader(api.ktx2Host)
    const loadStart = performance.now()
    const [buffer, bvhCache] = await Promise.all([fetchMesh(o.meshPath, () => {}, o.signal), fetchBVHCache(o.meshPath, o.signal)])
    step('decode')
    const model = await loadMapModel(buffer, () => {}, ktx2, bvhCache, o.meshPath)
    result.loadMs = round(performance.now() - loadStart)
    dispose = () => { model.dispose(); ktx2.dispose() }

    step('materials')
    const { scene, camera } = api.makeScene()
    const materials = new Map<string, THREE.Material>()
    const counts = { plain: 0, instanced: 0, batched: 0, skipped: 0, noNormal: 0, materials: 0 }
    const rebuilt = { batches: 0, instances: 0, draws: 0 }
    result.textures = o.textures === true
    const dropped = new Set<string>()
    const simple = (m: THREE.Material): THREE.Material => {
      let map = o.textures === true ? baseColorOf(m) : null
      // Dropped on both renderers alike, so both draw the same thing.
      if (map && !webgpuDrawable(map)) { dropped.add(map.uuid); map = null }
      const key = `${map?.uuid ?? 'none'}:${m.side}`
      let out = materials.get(key)
      if (!out) materials.set(key, out = api!.makeMaterial(map, m.side))
      return out
    }
    const geometries = new Map<THREE.BufferGeometry, THREE.BufferGeometry>()
    const floats = new FloatAttributes()
    const drawn: THREE.Object3D[] = []
    model.root.updateMatrixWorld(true)
    model.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (!mesh.isMesh) {
        const other = obj as THREE.Object3D & { isLine?: boolean; isPoints?: boolean; isSprite?: boolean }
        if (other.isLine || other.isPoints || other.isSprite) counts.skipped++
        return
      }
      if (!mesh.visible || isShadowOnlyNode(mesh) || (mesh as THREE.Mesh & { isSkinnedMesh?: boolean }).isSkinnedMesh) { counts.skipped++; return }
      const batched = (mesh as unknown as { isBatchedMesh?: boolean }).isBatchedMesh === true
      const instanced = (mesh as THREE.InstancedMesh).isInstancedMesh === true
      // No normal: counted only; the unlit materials draw it on both renderers.
      if (!mesh.geometry.getAttribute('normal')) counts.noNormal++
      const mats = Array.isArray(mesh.material) ? mesh.material.map(simple) : simple(mesh.material)
      let draw: THREE.Mesh
      if (batched) {
        // A BatchedMesh's storage keeps the source vertex formats (three-component 8-bit ones WebGPU
        // refuses): each of its geometries is rebuilt over the float32 data, one plain mesh per
        // instance, or one InstancedMesh for a geometry placed several times.
        counts.batched++
        rebuilt.batches++
        const batch = mesh as unknown as THREE.BatchedMesh & { _instanceInfo: unknown[] }
        const byGeometry = new Map<number, THREE.Matrix4[]>()
        for (let i = 0; i < batch._instanceInfo.length; i++) {
          if (!batch.getVisibleAt(i)) continue
          const gid = batch.getGeometryIdAt(i)
          const m = batch.getMatrixAt(i, new THREE.Matrix4()).premultiply(batch.matrixWorld)
          let list = byGeometry.get(gid)
          if (!list) byGeometry.set(gid, list = [])
          list.push(m)
          rebuilt.instances++
        }
        const base = floatGeometry(batch.geometry, floats)
        for (const [gid, matrices] of byGeometry) {
          const range = batch.getGeometryRangeAt(gid)
          if (!range) continue
          const g = new THREE.BufferGeometry()
          for (const [name, a] of Object.entries(base.attributes)) g.setAttribute(name, a)
          if (base.index) g.setIndex(base.index)
          g.setDrawRange(range.start, range.count)
          g.boundingBox = batch.getBoundingBoxAt(gid, new THREE.Box3())
          g.boundingSphere = batch.getBoundingSphereAt(gid, new THREE.Sphere())
          const one = matrices.length === 1
          const d = one ? new THREE.Mesh(g, mats) : new THREE.InstancedMesh(g, mats, matrices.length)
          if (!one) {
            matrices.forEach((m, k) => (d as THREE.InstancedMesh).setMatrixAt(k, m))
            ;(d as THREE.InstancedMesh).computeBoundingSphere()
          }
          d.matrixAutoUpdate = false
          if (one) { d.matrix.copy(matrices[0]); d.matrixWorld.copy(matrices[0]) }
          drawn.push(d)
          rebuilt.draws++
        }
        return
      } else {
        let geometry = geometries.get(mesh.geometry)
        if (!geometry) geometries.set(mesh.geometry, geometry = floatGeometry(mesh.geometry, floats))
        if (instanced) {
          const src = mesh as THREE.InstancedMesh
          const inst = new THREE.InstancedMesh(geometry, mats, src.count)
          inst.instanceMatrix.copy(src.instanceMatrix)
          draw = inst
          counts.instanced++
        } else {
          draw = new THREE.Mesh(geometry, mats)
          counts.plain++
        }
      }
      draw.matrixAutoUpdate = false
      draw.matrix.copy(mesh.matrixWorld)
      draw.matrixWorld.copy(mesh.matrixWorld)
      draw.frustumCulled = mesh.frustumCulled
      drawn.push(draw)
    })
    for (const d of drawn) {
      d.removeFromParent()
      scene.add(d)
    }
    counts.materials = materials.size
    result.geometryBytes = floats.bytes
    result.batchedRebuilt = rebuilt
    result.texturesDropped = dropped.size
    result.meshes = counts
    for (const light of api.makeLights()) scene.add(light)
    // The meshes' matrices are fixed (the camera updates its own): no per-frame world-matrix walk.
    scene.updateMatrixWorld(true)
    scene.matrixWorldAutoUpdate = false
    if (o.signal.aborted) throw new Error('aborted')

    // The orbit: deterministic, through the map's bounds.
    const box = new THREE.Box3()
    for (const d of drawn) {
      const g = (d as THREE.Mesh).geometry
      if (!g.boundingBox) g.computeBoundingBox()
      if (g.boundingBox) box.union(g.boundingBox.clone().applyMatrix4(d.matrixWorld))
    }
    const center = box.getCenter(new THREE.Vector3())
    const size = box.getSize(new THREE.Vector3())
    const radius = 0.35 * Math.max(size.x, size.z)
    const placeCamera = (t: number) => {
      const a = (t / o.seconds) * Math.PI * 2
      camera.position.set(center.x + Math.cos(a) * radius, center.y + 0.15 * size.y, center.z + Math.sin(a) * radius)
      camera.lookAt(center.x - Math.cos(a) * radius * 0.3, center.y, center.z - Math.sin(a) * radius * 0.3)
      camera.updateMatrixWorld(true)
    }
    placeCamera(0)

    step('compile')
    const compileStart = performance.now()
    await withTimeout(api.compile(scene, camera), GPU_TIMEOUT_MS, 'compileAsync')
    result.compileMs = round(performance.now() - compileStart)
    const firstStart = performance.now()
    api.frame(scene, camera)
    await withTimeout(nextFrame(), GPU_TIMEOUT_MS, 'first frame')
    result.firstFrameMs = round(performance.now() - firstStart)

    step('orbit')
    const cpu: number[] = []
    const frames: number[] = []
    const gpuSamples: number[] = []
    const gpuWaits: Promise<void>[] = []
    const start = performance.now()
    let last = start
    let info = api.info()
    for (;;) {
      const now = await withTimeout(nextFrame(), GPU_TIMEOUT_MS, 'orbit frame')
      if (o.signal.aborted) throw new Error('aborted')
      const t = (performance.now() - start) / 1000
      if (t >= o.seconds) break
      frames.push(now - last)
      last = now
      placeCamera(t)
      const f = api.frame(scene, camera)
      cpu.push(f.cpu)
      info = api.info()
      gpuWaits.push(f.gpu.then((ms) => { if (ms !== null) gpuSamples.push(ms) }))
      if (frames.length % 30 === 0) { result.frames = frames.length; publish(result) }
    }
    await Promise.race([Promise.all(gpuWaits), new Promise((r) => setTimeout(r, 2000))])
    frames.shift() // the first gap includes the orbit's own start
    result.drawCalls = info.drawCalls
    result.triangles = info.triangles
    result.frames = cpu.length
    result.cpuRenderMs = spread(cpu) ?? undefined
    result.frameMs = spread(frames) ?? undefined
    result.gpuMs = spread(gpuSamples)
    result.renderCall = o.renderer === 'webgpu' ? 'WebGPURenderer.renderAsync (synchronous part)' : 'WebGLRenderer.render'
    result.stage = 'done'
    result.done = true
  } catch (error) {
    result.error = error instanceof Error ? `${error.message}` : String(error)
    result.done = true
    result.stage = 'failed'
  } finally {
    console.error = origError
    console.warn = origWarn
    api?.device?.removeEventListener('uncapturederror', onGpuError)
    flushErrors()
    try { dispose?.() } catch { /* best effort */ }
    try { api?.dispose() } catch { /* best effort */ }
  }
  publish(result)
  return result
}
