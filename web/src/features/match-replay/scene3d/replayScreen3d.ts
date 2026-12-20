// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * replayScreen3d.ts — the frame-rate plan's step 6 screen: replay a captured GL stream
 * (`drawCapture3d`, `window.__it3dDrawCaptureData`) as lean as a hand-written renderer could submit
 * it, to price main-thread submission alone. Reached only through `window.__it3dReplayScreen.run(opts)`
 * (installed by the scene, `installReplayScreenHook`), which loads this module by a dynamic import, so
 * the viewer's bundle path is unchanged.
 *
 * `run({ frames? })`: with `frames`, a fresh capture of that many frames is taken first (the request
 * is set and the data awaited across animation frames, `timeoutMs`); without it the capture already on
 * `window.__it3dDrawCaptureData` is replayed.
 *
 * The lean WebGL replay (`renderer: 'webgl'`, the default). Its own 1920x1080 canvas (not attached)
 * and WebGL2 context. Setup, untimed (`planReplay` sizes everything from the capture):
 *  - one program per captured program id (distinct program objects, one shared shader pair): the
 *    vertex shader declares one uniform array per GLSL type the capture's uniform calls use, sized for
 *    the largest call of that type, every element kept live (`arr[gl_VertexID % N]`), its sum written
 *    to gl_Position; the fragment shader writes a constant;
 *  - one VAO per captured VAO id (0 is the default VAO): attribute 0 on a vertex buffer as long as
 *    the furthest `drawArrays` reach, an index buffer of zeros as long as the furthest element reach;
 *    every draw is degenerate (all indices 0), so there is no fill and almost no vertex work;
 *  - one 4x4 RGBA8 texture per captured texture id of its captured target;
 *  - one framebuffer per captured framebuffer id: colour renderbuffers (as many as `drawBuffers`
 *    asked) and depth-stencil, sized by the largest viewport set while it was bound;
 *  - one buffer per captured buffer id, sized for the uploads, ranges and reads it took.
 * Timed: each captured frame's calls in order with the same kinds and sizes, one captured frame per
 * requestAnimationFrame, one warm round then `reps` rounds. Uniform calls send the same counts into
 * the type's array; buffer uploads send the same bytes to the dummy bound to that target (element
 * array and unbound targets to a sink buffer on COPY_WRITE_BUFFER); texture uploads send the same
 * bytes into a sink texture on a spare unit; state calls go verbatim; draws go verbatim against the
 * degenerate VAOs (multi-draws through the context's own `WEBGL_multi_draw`). Skipped and counted:
 * element-array buffer binds (they would rebind a VAO's index buffer), allocations (`texStorage*`,
 * `texImage*` with a null source), and, with `reads: false`, `readPixels` / fences /
 * `getBufferSubData`. `submitMs` is performance.now around the frame's call loop; `submitFlushMs` adds
 * an explicit gl.flush() at the frame's end (the like-for-like number against WebGPU's submit).
 *
 * The WebGPU replay (`renderer: 'webgpu'`, `bundles: false | true`): `translateForWebgpu` (pure, see its
 * section) turns the stream into pipelines, bind groups, 256-aligned dynamic uniform blocks, render
 * passes and uploads; setup makes every GPU object; timed per frame: the uniform staging fill and its one
 * writeBuffer, the uploads, the encoding, finish and queue.submit. With bundles, each pass segment is
 * encoded into a GPURenderBundle, reused while its signature matches the previous frame's for that slot,
 * else rebuilt (counted and timed). `renderer: 'all'` replays one capture three ways back to back.
 */
import {
  indexBytes,
  type CaptureCall,
  type DrawCaptureData,
} from './drawCapture3d'

export interface ReplayScreenOptions {
  /** Capture this many fresh frames first; omitted, the capture already held is replayed. */
  frames?: number
  /** Timed rounds over the captured frames after the warm round (default 5). */
  reps?: number
  /** 'webgl' (the lean WebGL replay), 'webgpu' (the WebGPU replay), or 'all': one capture, the
   *  three replays (webgl, webgpu, webgpu with bundles) back to back on it. */
  renderer?: 'webgl' | 'webgpu' | 'all'
  /** WebGPU only: encode each pass into render bundles, reused while a pass is unchanged. */
  bundles?: boolean
  /** Replay `readPixels`, fences and `getBufferSubData` (default true; WebGPU always skips them). */
  reads?: boolean
  /** How long a fresh capture may take (default 15 s). */
  timeoutMs?: number
}

export interface Spread {
  median: number
  p90: number
}

export interface ReplayScreenFrame {
  frame: number
  liveMs: number
  calls: number
  draws: number
  /** WebGL: the call loop alone. WebGPU: uniform staging, uploads, encoding, finish and queue.submit. */
  submitMs: Spread
  /** WebGL only: the call loop plus an explicit gl.flush() at the frame's end (the like-for-like number). */
  submitFlushMs?: Spread
  /** WebGPU with bundles: bundles rebuilt on this frame. */
  rebuilds?: number
}

export interface ReplayScreenResult {
  renderer: 'webgl' | 'webgpu'
  bundles: boolean
  captured: { frames: number; fresh: boolean; liveMs: Spread; canvas: { width: number; height: number } }
  /** WebGL: the call loop alone. WebGPU: everything the frame submits, queue.submit included. */
  submitMs: Spread
  /** WebGL only: the call loop plus gl.flush(). */
  submitFlushMs?: Spread
  intervalMs: Spread
  perFrame: ReplayScreenFrame[]
  rounds: { warm: number; timed: number }
  setupMs: number
  counts: Record<string, number>
  created: Record<string, number>
  uniformArrays?: Array<{ glsl: string; length: number }>
  uniformClamped?: boolean
  glErrors?: number[]
  /** WebGPU: the first validation errors (at most 10). */
  gpuErrors?: string[]
  /** WebGPU with bundles: bundles rebuilt per timed frame, and each timed frame's rebuild ms. */
  bundleRebuilds?: Spread
  bundleRebuildMs?: Spread
}

/** `run({ renderer: 'all' })`: the three replays on one capture, and their medians side by side. */
export interface ReplayScreenAll {
  webgl: ReplayScreenResult
  webgpu: ReplayScreenResult
  webgpuBundles: ReplayScreenResult
  medians: { liveMs: number; webgl: number; webglFlush: number; webgpu: number; webgpuBundles: number }
}

/** The median and 90th percentile (nearest rank) of `xs`; zeros for none. */
export function spread(xs: number[]): Spread {
  if (xs.length === 0) return { median: 0, p90: 0 }
  const s = [...xs].sort((a, b) => a - b)
  const at = (q: number) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))]
  return { median: at(0.5), p90: at(0.9) }
}

// ---- the plan (pure) ----

const ELEMENT_ARRAY_BUFFER = 0x8893
const PIXEL_PACK_BUFFER = 0x88eb
const FRAMEBUFFER = 0x8d40
const DRAW_FRAMEBUFFER = 0x8ca9
const READ_FRAMEBUFFER = 0x8ca8

/** One GLSL uniform array type the replay's vertex shader declares. */
export interface UniformType {
  glsl: string
  /** Components per element (a mat4: 16). */
  comps: number
  /** Uniform vectors per element (a mat4: 4). */
  vectors: number
  /** Array length, sized for the largest call of this type. */
  length: number
  /** How an element turns into a float in the shader (`x` is the element). */
  read: string
}

/** The GLSL type a uniform method sets, or null for a name that is not one. */
export function uniformTypeOf(kind: string): Omit<UniformType, 'length'> | null {
  const v = /^uniform([1-4])(f|i|ui)v?$/.exec(kind)
  if (v) {
    const n = Number(v[1])
    const base = v[2] === 'f' ? (n === 1 ? 'float' : `vec${n}`) : v[2] === 'i' ? (n === 1 ? 'int' : `ivec${n}`) : n === 1 ? 'uint' : `uvec${n}`
    const comp = n === 1 ? 'x' : 'x.x'
    return { glsl: base, comps: n, vectors: 1, read: v[2] === 'f' ? comp : `float(${comp})` }
  }
  const m = /^uniformMatrix([2-4])(?:x([2-4]))?fv$/.exec(kind)
  if (m) {
    const cols = Number(m[1]), rows = m[2] ? Number(m[2]) : cols
    return { glsl: m[2] ? `mat${cols}x${rows}` : `mat${cols}`, comps: cols * rows, vectors: cols, read: 'x[0][0]' }
  }
  return null
}

export interface ReplayPlan {
  programs: number
  uniforms: UniformType[]
  /** Uniform method name -> index into `uniforms`. */
  uniformOf: Record<string, number>
  uniformClamped: boolean
  /** Per VAO id (0 the default VAO): index buffer bytes and vertex count needed. */
  vaos: Map<number, { indexBytes: number; vertices: number }>
  /** Per buffer id: bytes needed. */
  buffers: Map<number, number>
  /** Per framebuffer id (non-zero): size and colour attachments. */
  framebuffers: Map<number, { width: number; height: number; colors: number }>
  /** Bytes the buffer sink and the texture sink must take at once. */
  bufferSink: number
  textureSink: number
  /** Bytes a client-side read (`readPixels` without a pack buffer, `getBufferSubData`) needs. */
  readScratch: number
  /** The VAO bound when the first captured frame starts (its first draw's, if no bind precedes it). */
  initialVao: number
}

/**
 * planReplay: everything the replay must create, sized from the capture: the uniform arrays (clamped
 * to `maxVectors` uniform vectors, shrinking the longest first), the VAOs' index and vertex reach,
 * each buffer's largest use, each framebuffer's viewport and colour count, and the sinks.
 */
export function planReplay(data: DrawCaptureData, maxVectors = 4096): ReplayPlan {
  const uniformMax = new Map<string, number>()
  const vaos = new Map<number, { indexBytes: number; vertices: number }>()
  const buffers = new Map<number, number>()
  const framebuffers = new Map<number, { width: number; height: number; colors: number }>()
  const bound = new Map<number, number>()
  let drawFb = 0
  let bufferSink = 0, textureSink = 0, readScratch = 0
  let initialVao = -1
  let sawVaoBind = false
  const need = (id: number, bytes: number) => { if (id) buffers.set(id, Math.max(buffers.get(id) ?? 0, bytes)) }
  const fb = (id: number) => {
    let f = framebuffers.get(id)
    if (!f) framebuffers.set(id, (f = { width: 0, height: 0, colors: 1 }))
    return f
  }
  const vao = (id: number) => {
    let v = vaos.get(id)
    if (!v) vaos.set(id, (v = { indexBytes: 0, vertices: 1 }))
    return v
  }
  for (const frame of data.frames) {
    for (const c of frame.calls) {
      const k = c.k
      const ut = uniformTypeOf(k)
      if (ut) {
        const key = ut.glsl
        const n = k.endsWith('v') ? (c.n ?? ut.comps) : ut.comps
        uniformMax.set(key, Math.max(uniformMax.get(key) ?? 0, n))
        continue
      }
      switch (k) {
        case 'bindVertexArray': sawVaoBind = true; vao(c.id ?? 0); break
        case 'bindBuffer': bound.set(c.t ?? 0, c.id ?? 0); if (c.id) need(c.id, 0); break
        case 'bindBufferBase': need(c.id ?? 0, 256); break
        case 'bindBufferRange': need(c.id ?? 0, (c.a?.[1] ?? 0) + (c.a?.[2] ?? 0)); break
        case 'bindFramebuffer':
          if (c.t === FRAMEBUFFER || c.t === DRAW_FRAMEBUFFER) drawFb = c.id ?? 0
          if (c.id) fb(c.id)
          break
        case 'viewport': if (drawFb) { const f = fb(drawFb); f.width = Math.max(f.width, c.a?.[2] ?? 0); f.height = Math.max(f.height, c.a?.[3] ?? 0) } break
        case 'drawBuffers': if (drawFb) { const f = fb(drawFb); f.colors = Math.max(f.colors, c.a?.[0] ?? 1) } break
        case 'bufferData': case 'bufferSubData': {
          const n = c.n ?? 0
          const id = c.t === ELEMENT_ARRAY_BUFFER ? 0 : (bound.get(c.t ?? 0) ?? 0)
          if (id) need(id, n); else bufferSink = Math.max(bufferSink, n)
          break
        }
        case 'texImage2D': case 'texImage3D': case 'texSubImage2D': case 'texSubImage3D':
        case 'compressedTexImage2D': case 'compressedTexImage3D': case 'compressedTexSubImage2D': case 'compressedTexSubImage3D':
          textureSink = Math.max(textureSink, c.n ?? 0)
          break
        case 'readPixels': {
          const id = bound.get(PIXEL_PACK_BUFFER) ?? 0
          if (id) need(id, c.n ?? 0); else readScratch = Math.max(readScratch, c.n ?? 0)
          break
        }
        case 'getBufferSubData': need(bound.get(c.t ?? 0) ?? 0, c.n ?? 0); readScratch = Math.max(readScratch, c.n ?? 0); break
        case 'drawElements': case 'drawElementsInstanced': case 'multiDrawElementsWEBGL': case 'multiDrawElementsInstancedWEBGL': {
          const v = vao(c.vao ?? 0)
          v.indexBytes = Math.max(v.indexBytes, (c.end ?? 0) * indexBytes(c.type ?? 0))
          if (initialVao < 0 && !sawVaoBind) initialVao = c.vao ?? 0
          break
        }
        case 'drawArrays': case 'drawArraysInstanced': case 'multiDrawArraysWEBGL': case 'multiDrawArraysInstancedWEBGL': {
          const v = vao(c.vao ?? 0)
          v.vertices = Math.max(v.vertices, c.end ?? 1)
          if (initialVao < 0 && !sawVaoBind) initialVao = c.vao ?? 0
          break
        }
      }
    }
  }
  vao(0) // the default VAO always exists
  for (const id of framebuffers.keys()) {
    const f = framebuffers.get(id)!
    if (!f.width || !f.height) { f.width = data.canvas.width || 1920; f.height = data.canvas.height || 1080 }
  }
  for (let id = 1; id <= data.ids.buffers; id++) need(id, 256)
  // The uniform arrays: one per GLSL type, as long as its largest call; over budget, the longest shrink first.
  const uniforms: UniformType[] = []
  const uniformOf: Record<string, number> = {}
  for (const [glsl, n] of uniformMax) {
    const t = uniformTypeOf(kindOfGlsl(glsl))!
    uniforms.push({ ...t, length: Math.max(1, Math.ceil(n / t.comps)) })
  }
  const budget = Math.max(16, maxVectors - 16)
  let used = uniforms.reduce((s, u) => s + u.length * u.vectors, 0)
  const uniformClamped = used > budget
  while (used > budget) {
    let big = uniforms[0]
    for (const u of uniforms) if (u.length * u.vectors > big.length * big.vectors) big = u
    const cut = Math.min(big.length - 1, Math.ceil((used - budget) / big.vectors))
    if (cut <= 0) break
    big.length -= cut
    used -= cut * big.vectors
  }
  for (const frame of data.frames) for (const c of frame.calls) {
    if (uniformOf[c.k] !== undefined) continue
    const t = uniformTypeOf(c.k)
    if (t) uniformOf[c.k] = uniforms.findIndex((u) => u.glsl === t.glsl)
  }
  return {
    programs: data.ids.programs,
    uniforms,
    uniformOf,
    uniformClamped,
    vaos,
    buffers,
    framebuffers,
    bufferSink,
    textureSink,
    readScratch,
    initialVao: Math.max(0, initialVao),
  }
}

/** A uniform method name that sets `glsl` (the inverse of `uniformTypeOf`, for its other fields). */
function kindOfGlsl(glsl: string): string {
  const m = /^mat([2-4])(?:x([2-4]))?$/.exec(glsl)
  if (m) return m[2] ? `uniformMatrix${m[1]}x${m[2]}fv` : `uniformMatrix${m[1]}fv`
  const v = /^(i|u)?vec([2-4])$/.exec(glsl)
  if (v) return `uniform${v[2]}${v[1] === 'i' ? 'i' : v[1] === 'u' ? 'ui' : 'f'}v`
  return glsl === 'float' ? 'uniform1fv' : glsl === 'int' ? 'uniform1iv' : 'uniform1uiv'
}

/** The replay's vertex shader for the planned uniform arrays. */
export function vertexShaderSource(uniforms: UniformType[]): string {
  const decl = uniforms.map((u, i) => `uniform ${u.glsl} u${i}[${u.length}];`).join('\n')
  const sum = uniforms.map((u, i) => {
    const x = `u${i}[gl_VertexID % ${u.length}]`
    return `  s += ${u.read.replace(/x/, x)};`
  }).join('\n')
  return `#version 300 es
precision highp float;
precision highp int;
in float a;
${decl}
void main() {
  float s = a;
${sum}
  gl_Position = vec4(s, 0.0, 0.0, 1.0);
}
`
}

const FRAGMENT_SHADER = `#version 300 es
precision mediump float;
out vec4 o;
void main() { o = vec4(1.0, 0.0, 1.0, 1.0); }
`

// ---- the run ----

declare global {
  interface Window {
    __it3dReplayScreen?: { run(opts?: ReplayScreenOptions): Promise<ReplayScreenResult | ReplayScreenAll> }
  }
}

const raf = () => new Promise<number>((resolve) => requestAnimationFrame(resolve))

/** Set a fresh capture request and await its data across animation frames. */
async function captureFresh(frames: number, timeoutMs: number): Promise<DrawCaptureData> {
  const before = window.__it3dDrawCaptureData
  window.__it3dDrawCapture = { frames }
  const start = performance.now()
  for (;;) {
    await raf()
    const d = window.__it3dDrawCaptureData
    if (d && d !== before) return d
    if (performance.now() - start > timeoutMs) {
      window.__it3dDrawCapture = null
      throw new Error(`drawCapture: no capture of ${frames} frames after ${timeoutMs} ms (is the viewer rendering?)`)
    }
  }
}

/** runReplayScreen: `window.__it3dReplayScreen.run`. */
export async function runReplayScreen(opts: ReplayScreenOptions = {}): Promise<ReplayScreenResult | ReplayScreenAll> {
  const renderer = opts.renderer ?? 'webgl'
  const fresh = typeof opts.frames === 'number' && opts.frames > 0
  const data = fresh ? await captureFresh(Math.floor(opts.frames!), opts.timeoutMs ?? 15000) : window.__it3dDrawCaptureData
  if (!data || data.frames.length === 0) throw new Error('replayScreen: no capture (pass frames, or set window.__it3dDrawCapture first)')
  const reps = Math.max(1, Math.floor(opts.reps ?? 5))
  if (renderer === 'webgl') return replayWebgl(data, fresh, reps, opts.reads !== false)
  if (renderer === 'webgpu') return replayWebgpu(data, fresh, reps, opts.bundles === true)
  if (renderer !== 'all') throw new Error(`replayScreen: unknown renderer '${String(renderer)}'`)
  const webgl = await replayWebgl(data, fresh, reps, opts.reads !== false)
  const webgpu = await replayWebgpu(data, fresh, reps, false)
  const webgpuBundles = await replayWebgpu(data, fresh, reps, true)
  return {
    webgl,
    webgpu,
    webgpuBundles,
    medians: {
      liveMs: webgl.captured.liveMs.median,
      webgl: webgl.submitMs.median,
      webglFlush: webgl.submitFlushMs?.median ?? 0,
      webgpu: webgpu.submitMs.median,
      webgpuBundles: webgpuBundles.submitMs.median,
    },
  }
}

type Op = () => void

async function replayWebgl(data: DrawCaptureData, fresh: boolean, reps: number, reads: boolean): Promise<ReplayScreenResult> {
  const setup0 = performance.now()
  const canvas = document.createElement('canvas')
  canvas.width = 1920
  canvas.height = 1080
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: true, stencil: true, powerPreference: 'high-performance', preserveDrawingBuffer: false })
  if (!gl) throw new Error('replayScreen: no WebGL2 context')
  const plan = planReplay(data, gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS) as number)
  const counts: Record<string, number> = {
    calls: 0, draws: 0, skippedElementBinds: 0, skippedAllocations: 0, skippedReads: 0, compressedAsRgba: 0,
    multiDrawExpanded: 0, bufferResized: 0, uniformsWithoutProgram: 0,
  }

  // Programs: one shader pair, one program object per captured id.
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)!
    gl.shaderSource(s, src)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`replayScreen: shader: ${gl.getShaderInfoLog(s)}`)
    return s
  }
  const vs = compile(gl.VERTEX_SHADER, vertexShaderSource(plan.uniforms))
  const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER)
  const programs: Array<WebGLProgram | null> = [null]
  const locs: Array<Array<WebGLUniformLocation | null>> = [plan.uniforms.map(() => null)]
  for (let id = 1; id <= plan.programs; id++) {
    const p = gl.createProgram()!
    gl.attachShader(p, vs)
    gl.attachShader(p, fs)
    gl.bindAttribLocation(p, 0, 'a')
    gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`replayScreen: link: ${gl.getProgramInfoLog(p)}`)
    programs.push(p)
    locs.push(plan.uniforms.map((_, i) => gl.getUniformLocation(p, `u${i}`)))
  }

  // VAOs: attribute 0 and a zero index buffer each; id 0 is the default VAO.
  const vaos: Array<WebGLVertexArrayObject | null> = []
  for (const [id, v] of plan.vaos) {
    const obj = id === 0 ? null : gl.createVertexArray()
    gl.bindVertexArray(obj)
    const vb = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, vb)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(Math.max(1, v.vertices)), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 1, gl.FLOAT, false, 0, 0)
    const ib = gl.createBuffer()
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint8Array(Math.max(4, v.indexBytes)), gl.STATIC_DRAW)
    vaos[id] = obj
  }
  gl.bindVertexArray(null)
  gl.bindBuffer(gl.ARRAY_BUFFER, null)

  // Textures: 4x4 RGBA8 of the captured target, made on a spare unit.
  const spareUnit = Math.min(gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) as number, 32) - 1
  gl.activeTexture(gl.TEXTURE0 + spareUnit)
  const textures: Array<WebGLTexture | null> = [null]
  for (let id = 1; id <= data.ids.textures; id++) {
    const target = data.textureTargets[id] ?? gl.TEXTURE_2D
    const t = gl.createTexture()
    const known = target === gl.TEXTURE_2D || target === gl.TEXTURE_CUBE_MAP || target === gl.TEXTURE_2D_ARRAY || target === gl.TEXTURE_3D
    const tt = known ? target : gl.TEXTURE_2D
    gl.bindTexture(tt, t)
    if (tt === gl.TEXTURE_2D_ARRAY || tt === gl.TEXTURE_3D) gl.texStorage3D(tt, 1, gl.RGBA8, 4, 4, 1)
    else gl.texStorage2D(tt, 1, gl.RGBA8, 4, 4)
    gl.bindTexture(tt, null)
    textures.push(t)
  }
  const sinkRows = Math.max(1, Math.min(16384, Math.ceil(plan.textureSink / 4096)))
  const texSink = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, texSink)
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1024, sinkRows)
  gl.bindTexture(gl.TEXTURE_2D, null)
  gl.activeTexture(gl.TEXTURE0)

  // Buffers and the sinks.
  const maxBytes = Math.max(256, plan.bufferSink, plan.readScratch, ...plan.buffers.values())
  const bytes = new Uint8Array(Math.max(maxBytes, 1024 * sinkRows * 4))
  const buffers: Array<WebGLBuffer | null> = [null]
  const sizes = new Map<WebGLBuffer, number>()
  for (let id = 1; id <= data.ids.buffers; id++) {
    const b = gl.createBuffer()!
    const n = plan.buffers.get(id) ?? 256
    gl.bindBuffer(gl.COPY_READ_BUFFER, b)
    gl.bufferData(gl.COPY_READ_BUFFER, n, gl.DYNAMIC_DRAW)
    sizes.set(b, n)
    buffers.push(b)
  }
  gl.bindBuffer(gl.COPY_READ_BUFFER, null)
  const sink = gl.createBuffer()!
  gl.bindBuffer(gl.COPY_WRITE_BUFFER, sink)
  gl.bufferData(gl.COPY_WRITE_BUFFER, Math.max(256, plan.bufferSink), gl.DYNAMIC_DRAW)

  // Framebuffers: colour renderbuffers and depth-stencil at the captured viewport.
  const framebuffers: Array<WebGLFramebuffer | null> = [null]
  for (let id = 1; id <= data.ids.framebuffers; id++) {
    const f = plan.framebuffers.get(id) ?? { width: 1920, height: 1080, colors: 1 }
    const fbo = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    const colors = Math.min(f.colors, gl.getParameter(gl.MAX_COLOR_ATTACHMENTS) as number)
    for (let i = 0; i < colors; i++) {
      const rb = gl.createRenderbuffer()
      gl.bindRenderbuffer(gl.RENDERBUFFER, rb)
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, f.width, f.height)
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.RENDERBUFFER, rb)
    }
    const ds = gl.createRenderbuffer()
    gl.bindRenderbuffer(gl.RENDERBUFFER, ds)
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, f.width, f.height)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, ds)
    framebuffers.push(fbo)
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  gl.bindRenderbuffer(gl.RENDERBUFFER, null)
  const multi = gl.getExtension('WEBGL_multi_draw') as null | {
    multiDrawElementsWEBGL(mode: number, counts: Int32Array, co: number, type: number, offsets: Int32Array, oo: number, n: number): void
    multiDrawElementsInstancedWEBGL(mode: number, counts: Int32Array, co: number, type: number, offsets: Int32Array, oo: number, insts: Int32Array, io: number, n: number): void
    multiDrawArraysWEBGL(mode: number, firsts: Int32Array, fo: number, counts: Int32Array, co: number, n: number): void
    multiDrawArraysInstancedWEBGL(mode: number, firsts: Int32Array, fo: number, counts: Int32Array, co: number, insts: Int32Array, io: number, n: number): void
  }
  gl.bindVertexArray(vaos[plan.initialVao] ?? null)

  // The replay's own state: the program in use (uniform locations), the unit, the bound buffers, the draw framebuffer.
  let curProg = 0
  let curUnit = 0
  let drawFb = 0
  const boundBuf = new Map<number, number>()
  let syncs: WebGLSync[] = []
  const uniformData = new Map<string, Float32Array | Int32Array | Uint32Array>()
  const dataFor = (kind: string, n: number) => {
    const glsl = uniformTypeOf(kind)?.glsl ?? 'float'
    const key = `${glsl.startsWith('u') ? 'u' : glsl.startsWith('i') ? 'i' : 'f'}:${n}`
    let d = uniformData.get(key)
    if (!d) uniformData.set(key, (d = key[0] === 'u' ? new Uint32Array(n) : key[0] === 'i' ? new Int32Array(n) : new Float32Array(n)))
    return d
  }
  const readScratch = new Uint8Array(Math.max(16, plan.readScratch))
  const g = gl as unknown as Record<string, (...a: unknown[]) => unknown>

  const opFor = (c: CaptureCall): Op | null => {
    const k = c.k
    const ui = plan.uniformOf[k]
    if (ui !== undefined) {
      const isMatrix = k.startsWith('uniformMatrix')
      const fn = g[k]
      if (k.endsWith('v')) {
        const d = dataFor(k, c.n ?? 1)
        return isMatrix
          ? () => { const l = locs[curProg][ui]; if (l) fn.call(gl, l, false, d); else counts.uniformsWithoutProgram++ }
          : () => { const l = locs[curProg][ui]; if (l) fn.call(gl, l, d); else counts.uniformsWithoutProgram++ }
      }
      const zeros = new Array(uniformTypeOf(k)!.comps).fill(0)
      return () => { const l = locs[curProg][ui]; if (l) fn.call(gl, l, ...zeros); else counts.uniformsWithoutProgram++ }
    }
    switch (k) {
      case 'useProgram': { const id = c.id ?? 0, p = programs[id] ?? null; return () => { curProg = p ? id : 0; gl.useProgram(p) } }
      case 'bindVertexArray': { const v = vaos[c.id ?? 0] ?? null; return () => gl.bindVertexArray(v) }
      case 'activeTexture': { const e = c.a?.[0] ?? gl.TEXTURE0; return () => { curUnit = e - gl.TEXTURE0; gl.activeTexture(e) } }
      case 'bindTexture': { const t = c.t ?? gl.TEXTURE_2D, tex = textures[c.id ?? 0] ?? null; return () => gl.bindTexture(t, tex) }
      case 'bindBuffer': {
        if (c.t === ELEMENT_ARRAY_BUFFER) { counts.skippedElementBinds++; return null }
        const t = c.t ?? gl.ARRAY_BUFFER, id = c.id ?? 0, b = buffers[id] ?? null
        return () => { boundBuf.set(t, id); gl.bindBuffer(t, b) }
      }
      case 'bindBufferBase': { const t = c.t ?? 0, i = c.a?.[0] ?? 0, b = buffers[c.id ?? 0] ?? null; return () => gl.bindBufferBase(t, i, b) }
      case 'bindBufferRange': {
        const t = c.t ?? 0, i = c.a?.[0] ?? 0, off = c.a?.[1] ?? 0, size = c.a?.[2] ?? 0, b = buffers[c.id ?? 0] ?? null
        return () => gl.bindBufferRange(t, i, b, off, size)
      }
      case 'bindFramebuffer': {
        const t = c.t ?? FRAMEBUFFER, id = c.id ?? 0, f = framebuffers[id] ?? null
        return () => { if (t !== READ_FRAMEBUFFER) drawFb = id; gl.bindFramebuffer(t, f) }
      }
      case 'bufferData': case 'bufferSubData': {
        const n = c.n ?? 0, t = c.t ?? gl.ARRAY_BUFFER, usage = c.a?.[0] ?? gl.DYNAMIC_DRAW, isData = k === 'bufferData'
        if (n <= 0) return isData ? () => gl.bufferData(t, 0, usage) : null // a zero length would mean "the whole view"
        return () => {
          const id = t === ELEMENT_ARRAY_BUFFER ? 0 : (boundBuf.get(t) ?? 0)
          const b = buffers[id]
          if (!b) { gl.bufferSubData(gl.COPY_WRITE_BUFFER, 0, bytes, 0, n); return }
          if (isData) { gl.bufferData(t, bytes, usage, 0, n); sizes.set(b, n); return }
          if ((sizes.get(b) ?? 0) < n) { counts.bufferResized++; gl.bufferData(t, bytes, gl.DYNAMIC_DRAW, 0, n); sizes.set(b, n); return }
          gl.bufferSubData(t, 0, bytes, 0, n)
        }
      }
      case 'texImage2D': case 'texImage3D': case 'texSubImage2D': case 'texSubImage3D':
      case 'compressedTexImage2D': case 'compressedTexImage3D': case 'compressedTexSubImage2D': case 'compressedTexSubImage3D': {
        const n = c.n ?? 0
        if (n <= 0) { counts.skippedAllocations++; return null }
        if (k.startsWith('compressed')) counts.compressedAsRgba++
        const rows = Math.max(1, Math.min(sinkRows, Math.ceil(n / 4096)))
        return () => {
          gl.activeTexture(gl.TEXTURE0 + spareUnit)
          gl.bindTexture(gl.TEXTURE_2D, texSink)
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1024, rows, gl.RGBA, gl.UNSIGNED_BYTE, bytes, 0)
          gl.activeTexture(gl.TEXTURE0 + curUnit)
        }
      }
      case 'texStorage2D': case 'texStorage3D': counts.skippedAllocations++; return null
      case 'generateMipmap': { const t = c.t ?? gl.TEXTURE_2D; return () => gl.generateMipmap(t) }
      case 'readPixels': {
        if (!reads) { counts.skippedReads++; return null }
        const [x, y, w, h] = c.a ?? [0, 0, 1, 1]
        return () => {
          if (boundBuf.get(PIXEL_PACK_BUFFER)) gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0)
          else gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, readScratch)
        }
      }
      case 'fenceSync': {
        if (!reads) { counts.skippedReads++; return null }
        return () => { const s = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); if (s) syncs.push(s) }
      }
      case 'clientWaitSync': {
        if (!reads) { counts.skippedReads++; return null }
        return () => { const s = syncs[syncs.length - 1]; if (s) gl.clientWaitSync(s, 0, 0) }
      }
      case 'getBufferSubData': {
        if (!reads) { counts.skippedReads++; return null }
        const t = c.t ?? PIXEL_PACK_BUFFER, n = c.n ?? 0
        if (n <= 0) return null
        return () => {
          const b = buffers[boundBuf.get(t) ?? 0]
          if (b && (sizes.get(b) ?? 0) >= n) gl.getBufferSubData(t, 0, readScratch, 0, n)
        }
      }
      case 'drawElements': { const m = c.mode ?? 4, n = c.count ?? 0, ty = c.type ?? gl.UNSIGNED_SHORT; return () => gl.drawElements(m, n, ty, 0) }
      case 'drawElementsInstanced': { const m = c.mode ?? 4, n = c.count ?? 0, ty = c.type ?? gl.UNSIGNED_SHORT, i = c.inst ?? 1; return () => gl.drawElementsInstanced(m, n, ty, 0, i) }
      case 'drawArrays': { const m = c.mode ?? 4, n = c.count ?? 0, f = (c.end ?? n) - n; return () => gl.drawArrays(m, f, n) }
      case 'drawArraysInstanced': { const m = c.mode ?? 4, n = c.count ?? 0, f = (c.end ?? n) - n, i = c.inst ?? 1; return () => gl.drawArraysInstanced(m, f, n, i) }
      case 'multiDrawElementsWEBGL': case 'multiDrawElementsInstancedWEBGL': case 'multiDrawArraysWEBGL': case 'multiDrawArraysInstancedWEBGL': {
        const m = c.mode ?? 4, ty = c.type ?? gl.UNSIGNED_SHORT, n = c.n ?? 0
        const cs = Int32Array.from(c.counts ?? []), os = Int32Array.from(c.offsets ?? []), is = Int32Array.from(c.insts ?? [])
        const elements = k.startsWith('multiDrawElements'), instanced = k.includes('Instanced')
        if (multi) {
          if (elements && instanced) return () => multi.multiDrawElementsInstancedWEBGL(m, cs, 0, ty, os, 0, is, 0, n)
          if (elements) return () => multi.multiDrawElementsWEBGL(m, cs, 0, ty, os, 0, n)
          if (instanced) return () => multi.multiDrawArraysInstancedWEBGL(m, os, 0, cs, 0, is, 0, n)
          return () => multi.multiDrawArraysWEBGL(m, os, 0, cs, 0, n)
        }
        counts.multiDrawExpanded++
        return () => {
          for (let j = 0; j < n; j++) {
            if (elements) gl.drawElementsInstanced(m, cs[j], ty, os[j], instanced ? is[j] : 1)
            else gl.drawArraysInstanced(m, os[j], cs[j], instanced ? is[j] : 1)
          }
        }
      }
      case 'clearBufferfv': case 'clearBufferiv': case 'clearBufferuiv': {
        const [buf, db, len] = c.a ?? [gl.COLOR, 0, 4]
        const v = k === 'clearBufferfv' ? new Float32Array(Math.max(4, len)) : k === 'clearBufferiv' ? new Int32Array(Math.max(4, len)) : new Uint32Array(Math.max(4, len))
        const fn = g[k]
        return () => fn.call(gl, buf, db, v)
      }
      case 'drawBuffers': {
        const n = c.a?.[0] ?? 1
        const fbList = Array.from({ length: n }, (_, i) => gl.COLOR_ATTACHMENT0 + i)
        const back = [gl.BACK]
        return () => gl.drawBuffers(drawFb ? fbList : back)
      }
      case 'invalidateFramebuffer': {
        const [t, n] = c.a ?? [gl.FRAMEBUFFER, 1]
        const fbList = [gl.DEPTH_STENCIL_ATTACHMENT, ...Array.from({ length: 8 }, (_, i) => gl.COLOR_ATTACHMENT0 + i)].slice(0, Math.max(1, n))
        const back = [gl.COLOR, gl.DEPTH, gl.STENCIL].slice(0, Math.max(1, Math.min(3, n)))
        return () => gl.invalidateFramebuffer(t, drawFb ? fbList : back)
      }
      case 'pixelStorei': {
        const [pname, value] = c.a ?? [gl.UNPACK_ALIGNMENT, 4]
        // The row and skip settings shape a real upload; the sink upload is a plain one.
        const shaping = pname === gl.UNPACK_ROW_LENGTH || pname === gl.UNPACK_SKIP_ROWS || pname === gl.UNPACK_SKIP_PIXELS || pname === gl.UNPACK_IMAGE_HEIGHT || pname === gl.UNPACK_SKIP_IMAGES
        const v = shaping ? 0 : value
        return () => gl.pixelStorei(pname, v)
      }
    }
    const fn = g[k]
    if (typeof fn !== 'function') return null
    const args = c.a ?? []
    return () => { fn.apply(gl, args) }
  }

  const frameOps: Op[][] = data.frames.map((f) => {
    const ops: Op[] = []
    for (const c of f.calls) {
      const op = opFor(c)
      if (op) ops.push(op)
    }
    return ops
  })
  const frameDraws = data.frames.map((f) => f.calls.filter((c) => (c.k.startsWith('draw') && c.k !== 'drawBuffers') || c.k.startsWith('multiDraw')).length)
  gl.finish()
  const setupMs = performance.now() - setup0

  // Timed: one captured frame per animation frame, one warm round, then `reps` rounds.
  const perFrameMs: number[][] = data.frames.map(() => [])
  const perFrameFlushMs: number[][] = data.frames.map(() => [])
  const all: number[] = []
  const allFlush: number[] = []
  const intervals: number[] = []
  let lastStamp = -1
  const F = data.frames.length
  for (let round = 0; round <= reps; round++) {
    for (let i = 0; i < F; i++) {
      const stamp = await raf()
      const ops = frameOps[i]
      const t0 = performance.now()
      for (let j = 0; j < ops.length; j++) ops[j]()
      const t1 = performance.now()
      gl.flush()
      const t2 = performance.now()
      for (const s of syncs) gl.deleteSync(s)
      syncs = []
      if (round > 0) {
        perFrameMs[i].push(t1 - t0)
        perFrameFlushMs[i].push(t2 - t0)
        all.push(t1 - t0)
        allFlush.push(t2 - t0)
        if (lastStamp >= 0) intervals.push(stamp - lastStamp)
        lastStamp = stamp
      }
    }
  }
  counts.calls = frameOps.reduce((s, ops) => s + ops.length, 0)
  counts.draws = frameDraws.reduce((s, d) => s + d, 0)
  const glErrors: number[] = []
  for (let e = gl.getError(), guard = 0; e !== gl.NO_ERROR && guard < 16; e = gl.getError(), guard++) glErrors.push(e)
  const created = { programs: plan.programs, vaos: plan.vaos.size, textures: data.ids.textures, framebuffers: data.ids.framebuffers, buffers: data.ids.buffers }
  try { (gl.getExtension('WEBGL_lose_context') as { loseContext(): void } | null)?.loseContext() } catch { /* cleanup only */ }

  return {
    renderer: 'webgl',
    bundles: false,
    captured: { frames: F, fresh, liveMs: spread(data.frames.map((f) => f.ms)), canvas: data.canvas },
    submitMs: spread(all),
    submitFlushMs: spread(allFlush),
    intervalMs: spread(intervals),
    perFrame: data.frames.map((f, i) => ({ frame: i, liveMs: f.ms, calls: frameOps[i].length, draws: frameDraws[i], submitMs: spread(perFrameMs[i]), submitFlushMs: spread(perFrameFlushMs[i]) })),
    rounds: { warm: 1, timed: reps },
    setupMs,
    counts,
    created,
    uniformArrays: plan.uniforms.map((u) => ({ glsl: u.glsl, length: u.length })),
    uniformClamped: plan.uniformClamped,
    glErrors,
  }
}

// ---- the WebGPU translation (pure) ----
//
// How a hand-written WebGPU renderer would submit the captured frames: the program and the GL state in
// force at a draw (blend, depth, stencil, cull, colour mask, polygon offset, topology) and its target's
// colour count -> a render pipeline; the textures bound at the draw (by unit, at most 16) -> a bind
// group; the uniform floats sent since the previous draw -> a 256-aligned block in the frame's staging
// array, bound by a dynamic offset; a framebuffer change or a clear after draws -> a new render pass
// (clears become load ops); a blit -> copyTextureToTexture between passes; buffer and texture uploads
// -> writeBuffer / writeTexture of the same bytes; a multi-draw of k entries -> k drawIndexed. Reads,
// fences and UBO binds are skipped and counted. A pass splits into segments at viewport changes (a
// bundle cannot set the viewport); each segment has a signature, equal exactly when its pipelines,
// bind groups, offsets, buffers and draw arguments are.

const GLC = {
  BLEND: 0x0be2, DEPTH_TEST: 0x0b71, STENCIL_TEST: 0x0b90, CULL_FACE: 0x0b44, POLYGON_OFFSET_FILL: 0x8037,
  FRONT: 0x0404, BACK: 0x0405, CW: 0x0900, COLOR_BIT: 0x4000, DEPTH_BIT: 0x0100, STENCIL_BIT: 0x0400,
  UNSIGNED_INT: 0x1405, TEXTURE0: 0x84c0, FUNC_ADD: 0x8006, LESS: 0x0201, ALWAYS: 0x0207, KEEP: 0x1e00,
} as const
const BLEND_FACTOR: Record<number, GPUBlendFactor> = {
  0: 'zero', 1: 'one', 0x300: 'src', 0x301: 'one-minus-src', 0x302: 'src-alpha', 0x303: 'one-minus-src-alpha',
  0x304: 'dst-alpha', 0x305: 'one-minus-dst-alpha', 0x306: 'dst', 0x307: 'one-minus-dst', 0x308: 'src-alpha-saturated',
  0x8001: 'constant', 0x8002: 'one-minus-constant', 0x8003: 'constant', 0x8004: 'one-minus-constant',
}
const BLEND_OP: Record<number, GPUBlendOperation> = { 0x8006: 'add', 0x800a: 'subtract', 0x800b: 'reverse-subtract', 0x8007: 'min', 0x8008: 'max' }
const COMPARE: Record<number, GPUCompareFunction> = {
  0x200: 'never', 0x201: 'less', 0x202: 'equal', 0x203: 'less-equal', 0x204: 'greater', 0x205: 'not-equal', 0x206: 'greater-equal', 0x207: 'always',
}
const STENCIL_OP: Record<number, GPUStencilOperation> = {
  0x1e00: 'keep', 0: 'zero', 0x1e01: 'replace', 0x1e02: 'increment-clamp', 0x1e03: 'decrement-clamp', 0x150a: 'invert', 0x8507: 'increment-wrap', 0x8508: 'decrement-wrap',
}
const TOPOLOGY: Record<number, GPUPrimitiveTopology> = { 0: 'point-list', 1: 'line-list', 2: 'line-strip', 3: 'line-strip', 4: 'triangle-list', 5: 'triangle-strip', 6: 'triangle-list' }
const VIEW_DIM: Record<number, GPUTextureViewDimension> = { 0x0de1: '2d', 0x8513: 'cube', 0x8c1a: '2d-array', 0x806f: '3d' }

export interface GpuPipelineKey {
  program: number
  colors: number
  topology: GPUPrimitiveTopology
  stripIndexFormat?: GPUIndexFormat
  cullMode: GPUCullMode
  frontFace: GPUFrontFace
  blend: GPUBlendState | null
  writeMask: number
  depthCompare: GPUCompareFunction
  depthWrite: boolean
  stencil: { front: GPUStencilFaceState; back: GPUStencilFaceState; readMask: number; writeMask: number } | null
  depthBias: number
  depthBiasSlopeScale: number
  /** The texture bind group's layout: its view dimensions, by binding, joined with ','. */
  texDims: string
}

export interface GpuDraw {
  pipe: number
  tex: number
  /** Uniform floats this draw sent (0: none; it keeps the previous block's offset). */
  floats: number
  /** Its dynamic offset (bytes) into the frame's uniform staging. */
  offset: number
  vao: number
  indexed: boolean
  format: GPUIndexFormat
  count: number
  inst: number
  first: number
  /** A multi-draw, expanded: per entry count, first index (or vertex) and instances. */
  entries?: { counts: number[]; firsts: number[]; insts: number[] }
}

export interface GpuSegment {
  /** [x, y, w, h], or null for the whole target. */
  viewport: [number, number, number, number] | null
  draws: GpuDraw[]
  /** Equal exactly when two segments submit the same thing (an interned id). */
  sig: number
  /** The segment's place in its frame (pass ordinal * 256 + segment index): the bundle cache key. */
  slot: number
}

export interface GpuPass {
  target: number
  clear: { color: boolean; depth: boolean; stencil: boolean }
  segments: GpuSegment[]
}

export type GpuStep = { kind: 'pass'; pass: GpuPass } | { kind: 'blit'; src: number; dst: number }

export interface GpuFrame {
  uploads: Array<{ kind: 'buffer' | 'texture'; bytes: number }>
  steps: GpuStep[]
  /** The frame's uniform staging size (bytes, 256-aligned, at least 256). */
  uniformBytes: number
}

export interface GpuTranslation {
  pipelines: GpuPipelineKey[]
  texSets: Array<{ ids: number[]; dims: string }>
  frames: GpuFrame[]
  vaos: Map<number, { indexBytes: number; vertices: number }>
  /** Render targets by framebuffer id; 0 is the default target. */
  targets: Map<number, { width: number; height: number; colors: number }>
  /** The dynamic uniform binding's size (the largest block). */
  uniformBinding: number
  maxUniformBytes: number
  maxUpload: { buffer: number; texture: number }
  counts: Record<string, number>
}

const align = (n: number, a: number) => Math.ceil(n / a) * a

/** translateForWebgpu: the captured frames as a hand-written WebGPU renderer would submit them. */
export function translateForWebgpu(data: DrawCaptureData, plan: ReplayPlan): GpuTranslation {
  const counts: Record<string, number> = {
    draws: 0, drawCalls: 0, multiDrawEntries: 0, passes: 0, segments: 0, blits: 0, clearSplits: 0, skippedReads: 0,
    skippedUboBinds: 0, skippedAllocations: 0, uint8Indices: 0, texturesClamped: 0, uniformBlocksClamped: 0,
  }
  const pipelines: GpuPipelineKey[] = []
  const pipeIndex = new Map<string, number>()
  const texSets: Array<{ ids: number[]; dims: string }> = []
  const texIndex = new Map<string, number>()
  const sigIndex = new Map<string, number>()
  const vaos = new Map<number, { indexBytes: number; vertices: number }>()
  const targets = new Map<number, { width: number; height: number; colors: number }>()
  targets.set(0, { width: data.canvas.width || 1920, height: data.canvas.height || 1080, colors: 1 })
  for (const [id, f] of plan.framebuffers) targets.set(id, { width: f.width, height: f.height, colors: Math.min(8, Math.max(1, f.colors)) })
  for (let id = 1; id <= data.ids.framebuffers; id++) if (!targets.has(id)) targets.set(id, { width: 1920, height: 1080, colors: 1 })
  const st = {
    blend: false, srcRGB: 1, dstRGB: 0, srcA: 1, dstA: 0, eqRGB: GLC.FUNC_ADD as number, eqA: GLC.FUNC_ADD as number,
    depthTest: false, depthFunc: GLC.LESS as number, depthMask: true, cull: false, cullFace: GLC.BACK as number, frontFace: 0x0901,
    colorMask: 15, stencil: false, sFuncF: [GLC.ALWAYS as number, 0, 0xff], sFuncB: [GLC.ALWAYS as number, 0, 0xff],
    sOpF: [GLC.KEEP as number, GLC.KEEP as number, GLC.KEEP as number], sOpB: [GLC.KEEP as number, GLC.KEEP as number, GLC.KEEP as number],
    sMaskF: 0xff, poly: false, polyFactor: 0, polyUnits: 0, viewport: [0, 0, 0, 0] as [number, number, number, number], viewportSet: false,
  }
  let program = 0, unit = 0, drawFb = 0, readFb = 0, floats = 0
  const units = new Map<number, number>()
  let uniformBinding = 256, maxUniformBytes = 256, maxBuf = 4, maxTex = 0
  const comp = (s: number, d: number, e: number): GPUBlendComponent => {
    const operation = BLEND_OP[e] ?? 'add'
    const mm = operation === 'min' || operation === 'max'
    return { srcFactor: mm ? 'one' : (BLEND_FACTOR[s] ?? 'one'), dstFactor: mm ? 'one' : (BLEND_FACTOR[d] ?? 'zero'), operation }
  }
  const face = (fn: number[], op: number[]): GPUStencilFaceState => ({
    compare: COMPARE[fn[0]] ?? 'always', failOp: STENCIL_OP[op[0]] ?? 'keep', depthFailOp: STENCIL_OP[op[1]] ?? 'keep', passOp: STENCIL_OP[op[2]] ?? 'keep',
  })
  const faces = (f: number) => ({ front: f !== GLC.BACK, back: f !== GLC.FRONT })
  const intern = <T>(map: Map<string, number>, list: T[], key: string, make: () => T) => {
    let i = map.get(key)
    if (i === undefined) { i = list.length; list.push(make()); map.set(key, i) }
    return i
  }
  const sigList: string[] = []

  const frames = data.frames.map((frame): GpuFrame => {
    const uploads: GpuFrame['uploads'] = []
    const steps: GpuStep[] = []
    let cursor = 0, lastOffset = 0, passOrdinal = 0
    const cur: { pass: GpuPass | null } = { pass: null }
    const close = () => {
      const p = cur.pass
      cur.pass = null
      if (!p || (!p.segments.length && !p.clear.color && !p.clear.depth && !p.clear.stencil)) return
      const ord = passOrdinal++
      p.segments.forEach((s, i) => {
        s.slot = ord * 256 + i
        const key = `${p.target}|${s.viewport?.join(',') ?? ''}|` + s.draws.map((d) =>
          `${d.pipe}.${d.tex}.${d.offset}.${d.vao}.${d.indexed ? d.format : 'a'}.${d.count}.${d.inst}.${d.first}` +
          (d.entries ? `:${d.entries.counts.join('/')}|${d.entries.firsts.join('/')}|${d.entries.insts.join('/')}` : '')).join(';')
        s.sig = intern(sigIndex, sigList, key, () => key)
      })
      steps.push({ kind: 'pass', pass: p })
      counts.passes++
      counts.segments += p.segments.length
    }
    const open = (clear: GpuPass['clear']) => { cur.pass = { target: drawFb, clear, segments: [] } }
    const draw = (c: CaptureCall) => {
      if (!cur.pass || cur.pass.target !== drawFb) { close(); open({ color: false, depth: false, stencil: false }) }
      const pass = cur.pass!
      const tgt = targets.get(drawFb) ?? targets.get(0)!
      const indexed = c.k.includes('Elements')
      if (indexed && c.type === 0x1401) counts.uint8Indices++
      const format: GPUIndexFormat = c.type === GLC.UNSIGNED_INT ? 'uint32' : 'uint16'
      const topology = TOPOLOGY[c.mode ?? 4] ?? 'triangle-list'
      const tri = topology.startsWith('triangle')
      // Textures bound at the draw, by unit.
      const bound = [...units].filter(([, id]) => id > 0).sort((a, b) => a[0] - b[0])
      if (bound.length > 16) counts.texturesClamped++
      const ids = bound.slice(0, 16).map(([, id]) => id)
      const dims = ids.map((id) => VIEW_DIM[data.textureTargets[id]] ?? '2d').join(',')
      const tex = intern(texIndex, texSets, ids.join(','), () => ({ ids, dims }))
      const key: GpuPipelineKey = {
        program,
        colors: tgt.colors,
        topology,
        ...(indexed && (topology === 'triangle-strip' || topology === 'line-strip') ? { stripIndexFormat: format } : {}),
        cullMode: st.cull ? (st.cullFace === GLC.FRONT ? 'front' : 'back') : 'none',
        frontFace: st.frontFace === GLC.CW ? 'cw' : 'ccw',
        blend: st.blend ? { color: comp(st.srcRGB, st.dstRGB, st.eqRGB), alpha: comp(st.srcA, st.dstA, st.eqA) } : null,
        writeMask: st.colorMask,
        depthCompare: st.depthTest ? (COMPARE[st.depthFunc] ?? 'less') : 'always',
        depthWrite: st.depthTest && st.depthMask,
        stencil: st.stencil ? { front: face(st.sFuncF, st.sOpF), back: face(st.sFuncB, st.sOpB), readMask: st.sFuncF[2] & 0xff, writeMask: st.sMaskF & 0xff } : null,
        depthBias: st.poly && tri ? Math.round(st.polyUnits) : 0,
        depthBiasSlopeScale: st.poly && tri ? st.polyFactor : 0,
        texDims: dims,
      }
      const keyStr = JSON.stringify(key)
      const pipe = intern(pipeIndex, pipelines, keyStr, () => key)
      // The uniforms sent since the previous draw: a new 256-aligned block, bound by its offset.
      let offset = lastOffset
      const sent = floats
      if (floats > 0) {
        let block = align(floats * 4, 256)
        if (block > 65536) { block = 65536; counts.uniformBlocksClamped++ }
        offset = cursor
        cursor += block
        lastOffset = offset
        uniformBinding = Math.max(uniformBinding, block)
      }
      floats = 0
      const vaoId = c.vao ?? 0
      let v = vaos.get(vaoId)
      if (!v) vaos.set(vaoId, (v = { indexBytes: 4, vertices: 1 }))
      if (indexed) v.indexBytes = Math.max(v.indexBytes, align((c.end ?? 0) * (format === 'uint32' ? 4 : 2), 4))
      else v.vertices = Math.max(v.vertices, c.end ?? 1)
      const count = c.count ?? 0
      const d: GpuDraw = {
        pipe, tex, floats: Math.min(sent, 16384), offset, vao: vaoId, indexed, format, count, inst: c.inst ?? 1,
        first: indexed ? 0 : (c.end ?? count) - count,
      }
      if (c.k.startsWith('multiDraw')) {
        const glBytes = indexBytes(c.type ?? 0x1403)
        const n = c.n ?? 0
        d.entries = {
          counts: (c.counts ?? []).slice(0, n),
          firsts: (c.offsets ?? []).slice(0, n).map((o) => (indexed ? Math.floor(o / glBytes) : o)),
          insts: c.insts ? c.insts.slice(0, n) : new Array<number>(n).fill(1),
        }
        counts.multiDrawEntries += n
        counts.drawCalls += n
      } else counts.drawCalls++
      counts.draws++
      // The viewport, clamped to the target; null when it is the whole target.
      let vp: GpuSegment['viewport'] = null
      if (st.viewportSet) {
        const [x0, y0, w0, h0] = st.viewport
        const x = Math.min(Math.max(0, x0), tgt.width), y = Math.min(Math.max(0, y0), tgt.height)
        const w = Math.max(0, Math.min(w0, tgt.width - x)), h = Math.max(0, Math.min(h0, tgt.height - y))
        if (x !== 0 || y !== 0 || w !== tgt.width || h !== tgt.height) vp = [x, y, w, h]
      }
      let seg = pass.segments[pass.segments.length - 1]
      if (!seg || (seg.viewport?.join(',') ?? '') !== (vp?.join(',') ?? '')) {
        seg = { viewport: vp, draws: [], sig: 0, slot: 0 }
        pass.segments.push(seg)
      }
      seg.draws.push(d)
    }

    for (const c of frame.calls) {
      const k = c.k
      const a = c.a ?? []
      if (k.startsWith('uniform')) { floats += c.n ?? 0; continue }
      switch (k) {
        case 'useProgram': program = c.id ?? 0; break
        case 'activeTexture': unit = (a[0] ?? GLC.TEXTURE0) - GLC.TEXTURE0; break
        case 'bindTexture': if (c.id) units.set(unit, c.id); else units.delete(unit); break
        case 'bindFramebuffer':
          if (c.t === READ_FRAMEBUFFER) readFb = c.id ?? 0
          else if (c.t === DRAW_FRAMEBUFFER) drawFb = c.id ?? 0
          else { drawFb = c.id ?? 0; readFb = drawFb }
          break
        case 'enable': case 'disable': {
          const on = k === 'enable'
          if (a[0] === GLC.BLEND) st.blend = on
          else if (a[0] === GLC.DEPTH_TEST) st.depthTest = on
          else if (a[0] === GLC.STENCIL_TEST) st.stencil = on
          else if (a[0] === GLC.CULL_FACE) st.cull = on
          else if (a[0] === GLC.POLYGON_OFFSET_FILL) st.poly = on
          break
        }
        case 'blendFunc': st.srcRGB = st.srcA = a[0]; st.dstRGB = st.dstA = a[1]; break
        case 'blendFuncSeparate': st.srcRGB = a[0]; st.dstRGB = a[1]; st.srcA = a[2]; st.dstA = a[3]; break
        case 'blendEquation': st.eqRGB = st.eqA = a[0]; break
        case 'blendEquationSeparate': st.eqRGB = a[0]; st.eqA = a[1]; break
        case 'depthFunc': st.depthFunc = a[0]; break
        case 'depthMask': st.depthMask = !!a[0]; break
        case 'colorMask': st.colorMask = (a[0] ? 1 : 0) | (a[1] ? 2 : 0) | (a[2] ? 4 : 0) | (a[3] ? 8 : 0); break
        case 'cullFace': st.cullFace = a[0]; break
        case 'frontFace': st.frontFace = a[0]; break
        case 'stencilFunc': st.sFuncF = [a[0], a[1], a[2]]; st.sFuncB = [a[0], a[1], a[2]]; break
        case 'stencilFuncSeparate': { const f = faces(a[0]); if (f.front) st.sFuncF = [a[1], a[2], a[3]]; if (f.back) st.sFuncB = [a[1], a[2], a[3]]; break }
        case 'stencilOp': st.sOpF = [a[0], a[1], a[2]]; st.sOpB = [a[0], a[1], a[2]]; break
        case 'stencilOpSeparate': { const f = faces(a[0]); if (f.front) st.sOpF = [a[1], a[2], a[3]]; if (f.back) st.sOpB = [a[1], a[2], a[3]]; break }
        case 'stencilMask': st.sMaskF = a[0]; break
        case 'stencilMaskSeparate': if (faces(a[0]).front) st.sMaskF = a[1]; break
        case 'polygonOffset': st.polyFactor = a[0]; st.polyUnits = a[1]; break
        case 'viewport': st.viewport = [a[0], a[1], a[2], a[3]]; st.viewportSet = true; break
        case 'clear': {
          const m = a[0] ?? 0
          const flags = { color: (m & GLC.COLOR_BIT) !== 0, depth: (m & GLC.DEPTH_BIT) !== 0, stencil: (m & GLC.STENCIL_BIT) !== 0 }
          const p = cur.pass
          if (p && p.target === drawFb && p.segments.length === 0) {
            p.clear.color ||= flags.color; p.clear.depth ||= flags.depth; p.clear.stencil ||= flags.stencil
          } else {
            if (p && p.segments.length) counts.clearSplits++
            close()
            open(flags)
          }
          break
        }
        case 'blitFramebuffer': close(); steps.push({ kind: 'blit', src: readFb, dst: drawFb }); counts.blits++; break
        case 'bufferData': case 'bufferSubData': {
          const n = c.n ?? 0
          if (n > 0) { uploads.push({ kind: 'buffer', bytes: align(n, 4) }); maxBuf = Math.max(maxBuf, align(n, 4)) }
          break
        }
        case 'texImage2D': case 'texImage3D': case 'texSubImage2D': case 'texSubImage3D':
        case 'compressedTexImage2D': case 'compressedTexImage3D': case 'compressedTexSubImage2D': case 'compressedTexSubImage3D': {
          const n = c.n ?? 0
          if (n > 0) { uploads.push({ kind: 'texture', bytes: n }); maxTex = Math.max(maxTex, n) } else counts.skippedAllocations++
          break
        }
        case 'texStorage2D': case 'texStorage3D': counts.skippedAllocations++; break
        case 'readPixels': case 'fenceSync': case 'clientWaitSync': case 'getBufferSubData': counts.skippedReads++; break
        case 'bindBufferBase': case 'bindBufferRange': counts.skippedUboBinds++; break
        case 'drawElements': case 'drawArrays': case 'drawElementsInstanced': case 'drawArraysInstanced':
        case 'multiDrawElementsWEBGL': case 'multiDrawElementsInstancedWEBGL': case 'multiDrawArraysWEBGL': case 'multiDrawArraysInstancedWEBGL':
          draw(c)
          break
      }
    }
    close()
    const uniformBytes = Math.max(256, cursor)
    maxUniformBytes = Math.max(maxUniformBytes, uniformBytes)
    return { uploads, steps, uniformBytes }
  })
  vaos.set(0, vaos.get(0) ?? { indexBytes: 4, vertices: 1 })
  return { pipelines, texSets, frames, vaos, targets, uniformBinding, maxUniformBytes, maxUpload: { buffer: maxBuf, texture: maxTex }, counts }
}

// ---- the WebGPU replay ----

interface RtDraw {
  pipe: GPURenderPipeline
  tex: GPUBindGroup
  offset: number
  vb: GPUBuffer
  ib: GPUBuffer
  format: GPUIndexFormat
  indexed: boolean
  count: number
  inst: number
  first: number
  entries?: { counts: Int32Array; firsts: Int32Array; insts: Int32Array }
}

/** The fragment shader writes one constant per colour target; each program id is its own module. */
function wgslFor(program: number, colors: number): string {
  const fields = Array.from({ length: colors }, (_, i) => `@location(${i}) c${i}: vec4f,`).join(' ')
  const writes = Array.from({ length: colors }, (_, i) => `o.c${i} = vec4f(1.0, 0.0, 1.0, 1.0);`).join(' ')
  return `// replay program ${program}
const P: f32 = ${program}.0;
struct O { ${fields} }
@vertex fn vs(@location(0) a: f32) -> @builtin(position) vec4f { return vec4f(a * P, 0.0, 0.0, 1.0); }
@fragment fn fs() -> O { var o: O; ${writes} return o; }
`
}

async function replayWebgpu(data: DrawCaptureData, fresh: boolean, reps: number, bundles: boolean): Promise<ReplayScreenResult> {
  const setup0 = performance.now()
  if (!navigator.gpu) throw new Error('replayScreen: no WebGPU (navigator.gpu)')
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) throw new Error('replayScreen: no WebGPU adapter')
  const device = await adapter.requestDevice()
  const gpuErrors: string[] = []
  device.addEventListener('uncapturederror', (e) => {
    if (gpuErrors.length < 10) gpuErrors.push(String((e as GPUUncapturedErrorEvent).error?.message ?? e))
  })
  const plan = planReplay(data)
  const tr = translateForWebgpu(data, plan)
  const COLOR: GPUTextureFormat = 'rgba8unorm'
  const DEPTH: GPUTextureFormat = 'depth24plus-stencil8'

  // Render targets: colour textures (copy-able for blits) and depth-stencil per framebuffer id.
  const targets = new Map<number, { colors: GPUTexture[]; views: GPUTextureView[]; depth: GPUTextureView; width: number; height: number }>()
  for (const [id, t] of tr.targets) {
    const colors = Array.from({ length: t.colors }, () => device.createTexture({
      size: [t.width, t.height], format: COLOR, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
    }))
    const depth = device.createTexture({ size: [t.width, t.height], format: DEPTH, usage: GPUTextureUsage.RENDER_ATTACHMENT })
    targets.set(id, { colors, views: colors.map((c) => c.createView()), depth: depth.createView(), width: t.width, height: t.height })
  }
  // Textures: 4x4 RGBA8 of each captured target's view dimension.
  const texViews = new Map<number, GPUTextureView>()
  for (let id = 1; id <= data.ids.textures; id++) {
    const dim = VIEW_DIM[data.textureTargets[id]] ?? '2d'
    const t = device.createTexture({
      size: [4, 4, dim === 'cube' ? 6 : 1], dimension: dim === '3d' ? '3d' : '2d', format: COLOR, usage: GPUTextureUsage.TEXTURE_BINDING,
    })
    texViews.set(id, t.createView({ dimension: dim }))
  }
  // Layouts, bind groups, the uniform buffer.
  const bglU = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true } }] })
  const bglTex = new Map<string, GPUBindGroupLayout>()
  const layouts = new Map<string, GPUPipelineLayout>()
  const texLayout = (dims: string) => {
    let l = bglTex.get(dims)
    if (!l) {
      const list = dims ? dims.split(',') as GPUTextureViewDimension[] : []
      l = device.createBindGroupLayout({ entries: list.map((d, i) => ({ binding: i, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' as const, viewDimension: d } })) })
      bglTex.set(dims, l)
      layouts.set(dims, device.createPipelineLayout({ bindGroupLayouts: [l, bglU] }))
    }
    return l
  }
  const texGroups = tr.texSets.map((s) => device.createBindGroup({
    layout: texLayout(s.dims),
    entries: s.ids.map((id, i) => ({ binding: i, resource: texViews.get(id)! })),
  }))
  const ubuf = device.createBuffer({ size: tr.maxUniformBytes + tr.uniformBinding, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const ubg = device.createBindGroup({ layout: bglU, entries: [{ binding: 0, resource: { buffer: ubuf, size: tr.uniformBinding } }] })
  // Pipelines: one shader module per (program, colour count).
  const modules = new Map<string, GPUShaderModule>()
  const pipelines = tr.pipelines.map((k) => {
    texLayout(k.texDims)
    const mk = `${k.program}:${k.colors}`
    let module = modules.get(mk)
    if (!module) modules.set(mk, (module = device.createShaderModule({ code: wgslFor(k.program, k.colors) })))
    const target: GPUColorTargetState = { format: COLOR, writeMask: k.writeMask, ...(k.blend ? { blend: k.blend } : {}) }
    return device.createRenderPipeline({
      layout: layouts.get(k.texDims)!,
      vertex: { module, entryPoint: 'vs', buffers: [{ arrayStride: 4, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32' }] }] },
      fragment: { module, entryPoint: 'fs', targets: Array.from({ length: k.colors }, () => target) },
      primitive: { topology: k.topology, cullMode: k.cullMode, frontFace: k.frontFace, ...(k.stripIndexFormat ? { stripIndexFormat: k.stripIndexFormat } : {}) },
      depthStencil: {
        format: DEPTH, depthWriteEnabled: k.depthWrite, depthCompare: k.depthCompare, depthBias: k.depthBias, depthBiasSlopeScale: k.depthBiasSlopeScale,
        ...(k.stencil ? { stencilFront: k.stencil.front, stencilBack: k.stencil.back, stencilReadMask: k.stencil.readMask, stencilWriteMask: k.stencil.writeMask } : {}),
      },
    })
  })
  // Degenerate geometry: a vertex buffer as long as the furthest vertex, an index buffer of zeros.
  const vbs = new Map<number, GPUBuffer>(), ibs = new Map<number, GPUBuffer>()
  for (const [id, v] of tr.vaos) {
    vbs.set(id, device.createBuffer({ size: align(Math.max(4, v.vertices * 4), 4), usage: GPUBufferUsage.VERTEX }))
    ibs.set(id, device.createBuffer({ size: align(Math.max(4, v.indexBytes), 4), usage: GPUBufferUsage.INDEX }))
  }
  // Upload sinks and the uniform staging.
  const sinkRows = Math.max(1, Math.min(8192, Math.ceil(tr.maxUpload.texture / 4096)))
  const bytes = new Uint8Array(Math.max(tr.maxUpload.buffer, sinkRows * 4096))
  const bufSink = device.createBuffer({ size: align(Math.max(4, tr.maxUpload.buffer), 4), usage: GPUBufferUsage.COPY_DST })
  const texSink = device.createTexture({ size: [1024, sinkRows], format: COLOR, usage: GPUTextureUsage.COPY_DST })
  const staging = new Float32Array(tr.maxUniformBytes / 4)
  const source = new Float32Array(16384)
  const sourceViews = new Map<number, Float32Array>()
  const sourceOf = (n: number) => {
    let v = sourceViews.get(n)
    if (!v) sourceViews.set(n, (v = source.subarray(0, n)))
    return v
  }
  // Per frame, everything resolved to GPU objects: uniform writes, uploads, passes with their descriptors.
  type RtSegment = { viewport: [number, number, number, number] | null; draws: RtDraw[]; sig: number; slot: number }
  type RtStep =
    | { kind: 'pass'; desc: GPURenderPassDescriptor; colors: number; width: number; height: number; segments: RtSegment[] }
    | { kind: 'blit'; src: GPUTexture; dst: GPUTexture; size: [number, number] }
  const rtFrames = tr.frames.map((f) => {
    const writes: Array<[Float32Array, number]> = []
    const steps: RtStep[] = []
    for (const s of f.steps) {
      if (s.kind === 'blit') {
        const a = targets.get(s.src), b = targets.get(s.dst)
        if (a && b && a !== b) steps.push({ kind: 'blit', src: a.colors[0], dst: b.colors[0], size: [Math.min(a.width, b.width), Math.min(a.height, b.height)] })
        continue
      }
      const p = s.pass
      const t = targets.get(p.target) ?? targets.get(0)!
      const desc: GPURenderPassDescriptor = {
        colorAttachments: t.views.map((view) => ({ view, loadOp: p.clear.color ? 'clear' as const : 'load' as const, storeOp: 'store' as const, clearValue: [0, 0, 0, 1] })),
        depthStencilAttachment: {
          view: t.depth, depthLoadOp: p.clear.depth ? 'clear' : 'load', depthStoreOp: 'store', depthClearValue: 1,
          stencilLoadOp: p.clear.stencil ? 'clear' : 'load', stencilStoreOp: 'store', stencilClearValue: 0,
        },
      }
      steps.push({
        kind: 'pass', desc, colors: t.views.length, width: t.width, height: t.height,
        segments: p.segments.map((seg) => ({
          viewport: seg.viewport, sig: seg.sig, slot: seg.slot,
          draws: seg.draws.map((d): RtDraw => {
            if (d.floats > 0) writes.push([sourceOf(d.floats), d.offset / 4])
            return {
              pipe: pipelines[d.pipe], tex: texGroups[d.tex], offset: d.offset, vb: vbs.get(d.vao)!, ib: ibs.get(d.vao)!, format: d.format,
              indexed: d.indexed, count: d.count, inst: d.inst, first: d.first,
              ...(d.entries ? { entries: { counts: Int32Array.from(d.entries.counts), firsts: Int32Array.from(d.entries.firsts), insts: Int32Array.from(d.entries.insts) } } : {}),
            }
          }),
        })),
      })
    }
    return { writes, uploads: f.uploads, steps, uniformFloats: f.uniformBytes / 4 }
  })
  await device.queue.onSubmittedWorkDone()
  const setupMs = performance.now() - setup0

  // Encoding: the state a draw needs, set only when it changes (a pass or a bundle starts empty).
  const offArr = new Uint32Array(1)
  const encodeDraws = (enc: GPURenderPassEncoder | GPURenderBundleEncoder, draws: RtDraw[]) => {
    let pipe: GPURenderPipeline | null = null, tex: GPUBindGroup | null = null, off = -1
    let vb: GPUBuffer | null = null, ib: GPUBuffer | null = null, fmt = ''
    for (let i = 0; i < draws.length; i++) {
      const d = draws[i]
      if (d.pipe !== pipe) { enc.setPipeline(d.pipe); pipe = d.pipe }
      if (d.tex !== tex) { enc.setBindGroup(0, d.tex); tex = d.tex }
      if (d.offset !== off) { offArr[0] = d.offset; enc.setBindGroup(1, ubg, offArr, 0, 1); off = d.offset }
      if (d.vb !== vb) { enc.setVertexBuffer(0, d.vb); vb = d.vb }
      if (d.indexed && (d.ib !== ib || d.format !== fmt)) { enc.setIndexBuffer(d.ib, d.format); ib = d.ib; fmt = d.format }
      const e = d.entries
      if (e) {
        for (let j = 0; j < e.counts.length; j++) {
          if (d.indexed) enc.drawIndexed(e.counts[j], e.insts[j], e.firsts[j], 0, 0)
          else enc.draw(e.counts[j], e.insts[j], e.firsts[j], 0)
        }
      } else if (d.indexed) enc.drawIndexed(d.count, d.inst, 0, 0, 0)
      else enc.draw(d.count, d.inst, d.first, 0)
    }
  }
  const bundleCache = new Map<number, { sig: number; bundle: GPURenderBundle }>()
  const bundleList: GPURenderBundle[] = [null as unknown as GPURenderBundle]
  let rebuilds = 0, rebuildMs = 0

  const perFrameMs: number[][] = rtFrames.map(() => [])
  const perFrameRebuilds: number[] = rtFrames.map(() => 0)
  const all: number[] = [], intervals: number[] = [], rebuildsPerFrame: number[] = [], rebuildMsPerFrame: number[] = []
  let lastStamp = -1
  const F = rtFrames.length
  for (let round = 0; round <= reps; round++) {
    for (let i = 0; i < F; i++) {
      const stamp = await raf()
      const f = rtFrames[i]
      rebuilds = 0
      rebuildMs = 0
      const t0 = performance.now()
      for (let w = 0; w < f.writes.length; w++) staging.set(f.writes[w][0], f.writes[w][1])
      device.queue.writeBuffer(ubuf, 0, staging, 0, f.uniformFloats)
      for (let u = 0; u < f.uploads.length; u++) {
        const up = f.uploads[u]
        if (up.kind === 'buffer') device.queue.writeBuffer(bufSink, 0, bytes, 0, up.bytes)
        else device.queue.writeTexture({ texture: texSink }, bytes, { bytesPerRow: 4096 }, { width: 1024, height: Math.min(sinkRows, Math.ceil(up.bytes / 4096)) })
      }
      const enc = device.createCommandEncoder()
      for (let s = 0; s < f.steps.length; s++) {
        const step = f.steps[s]
        if (step.kind === 'blit') { enc.copyTextureToTexture({ texture: step.src }, { texture: step.dst }, step.size); continue }
        const pass = enc.beginRenderPass(step.desc)
        let vpSet = false
        for (let g = 0; g < step.segments.length; g++) {
          const seg = step.segments[g]
          if (seg.viewport) { pass.setViewport(seg.viewport[0], seg.viewport[1], seg.viewport[2], seg.viewport[3], 0, 1); vpSet = true }
          else if (vpSet) { pass.setViewport(0, 0, step.width, step.height, 0, 1); vpSet = false }
          if (!bundles) { encodeDraws(pass, seg.draws); continue }
          let cached = bundleCache.get(seg.slot)
          if (!cached || cached.sig !== seg.sig) {
            const r0 = performance.now()
            const be = device.createRenderBundleEncoder({ colorFormats: Array.from({ length: step.colors }, () => COLOR), depthStencilFormat: DEPTH })
            encodeDraws(be, seg.draws)
            cached = { sig: seg.sig, bundle: be.finish() }
            bundleCache.set(seg.slot, cached)
            rebuilds++
            rebuildMs += performance.now() - r0
          }
          bundleList[0] = cached.bundle
          pass.executeBundles(bundleList)
        }
        pass.end()
      }
      device.queue.submit([enc.finish()])
      const ms = performance.now() - t0
      if (round > 0) {
        perFrameMs[i].push(ms)
        perFrameRebuilds[i] += rebuilds
        all.push(ms)
        rebuildsPerFrame.push(rebuilds)
        rebuildMsPerFrame.push(rebuildMs)
        if (lastStamp >= 0) intervals.push(stamp - lastStamp)
        lastStamp = stamp
      }
    }
  }
  await device.queue.onSubmittedWorkDone()
  const created = {
    pipelines: pipelines.length, shaderModules: modules.size, textureBindGroups: texGroups.length, targets: targets.size,
    vaos: tr.vaos.size, textures: texViews.size, uniformBinding: tr.uniformBinding, maxUniformBytes: tr.maxUniformBytes,
  }
  device.destroy()
  const frameDraws = tr.frames.map((f) => f.steps.reduce((s, st) => s + (st.kind === 'pass' ? st.pass.segments.reduce((a, g) => a + g.draws.length, 0) : 0), 0))
  return {
    renderer: 'webgpu',
    bundles,
    captured: { frames: F, fresh, liveMs: spread(data.frames.map((f) => f.ms)), canvas: data.canvas },
    submitMs: spread(all),
    intervalMs: spread(intervals),
    perFrame: data.frames.map((f, i) => ({
      frame: i, liveMs: f.ms, calls: f.calls.length, draws: frameDraws[i], submitMs: spread(perFrameMs[i]),
      ...(bundles ? { rebuilds: perFrameRebuilds[i] } : {}),
    })),
    rounds: { warm: 1, timed: reps },
    setupMs,
    counts: { ...tr.counts, multiDrawAsDrawIndexed: tr.counts.multiDrawEntries },
    created,
    gpuErrors,
    ...(bundles ? { bundleRebuilds: spread(rebuildsPerFrame), bundleRebuildMs: spread(rebuildMsPerFrame) } : {}),
  }
}
