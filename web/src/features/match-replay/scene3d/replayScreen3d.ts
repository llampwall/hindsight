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
 * `getBufferSubData`. The submission ms is performance.now around the frame's call loop; the context
 * is flushed after it, untimed (a displayed canvas is flushed after the animation frame).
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
  /** 'webgl' (the lean WebGL replay). */
  renderer?: 'webgl' | 'webgpu'
  /** Replay `readPixels`, fences and `getBufferSubData` (default true). */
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
  submitMs: Spread
}

export interface ReplayScreenResult {
  renderer: 'webgl'
  captured: { frames: number; fresh: boolean; liveMs: Spread; canvas: { width: number; height: number } }
  submitMs: Spread
  intervalMs: Spread
  perFrame: ReplayScreenFrame[]
  rounds: { warm: number; timed: number }
  setupMs: number
  counts: Record<string, number>
  created: { programs: number; vaos: number; textures: number; framebuffers: number; buffers: number }
  uniformArrays: Array<{ glsl: string; length: number }>
  uniformClamped: boolean
  glErrors: number[]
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
    __it3dReplayScreen?: { run(opts?: ReplayScreenOptions): Promise<ReplayScreenResult> }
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
export async function runReplayScreen(opts: ReplayScreenOptions = {}): Promise<ReplayScreenResult> {
  const renderer = opts.renderer ?? 'webgl'
  if (renderer !== 'webgl') throw new Error(`replayScreen: renderer '${renderer}' is not built yet`)
  const fresh = typeof opts.frames === 'number' && opts.frames > 0
  const data = fresh ? await captureFresh(Math.floor(opts.frames!), opts.timeoutMs ?? 15000) : window.__it3dDrawCaptureData
  if (!data || data.frames.length === 0) throw new Error('replayScreen: no capture (pass frames, or set window.__it3dDrawCapture first)')
  return replayWebgl(data, fresh, Math.max(1, Math.floor(opts.reps ?? 5)), opts.reads !== false)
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
  const all: number[] = []
  const intervals: number[] = []
  let lastStamp = -1
  const F = data.frames.length
  for (let round = 0; round <= reps; round++) {
    for (let i = 0; i < F; i++) {
      const stamp = await raf()
      const ops = frameOps[i]
      const t0 = performance.now()
      for (let j = 0; j < ops.length; j++) ops[j]()
      const ms = performance.now() - t0
      gl.flush()
      for (const s of syncs) gl.deleteSync(s)
      syncs = []
      if (round > 0) {
        perFrameMs[i].push(ms)
        all.push(ms)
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
    captured: { frames: F, fresh, liveMs: spread(data.frames.map((f) => f.ms)), canvas: data.canvas },
    submitMs: spread(all),
    intervalMs: spread(intervals),
    perFrame: data.frames.map((f, i) => ({ frame: i, liveMs: f.ms, calls: frameOps[i].length, draws: frameDraws[i], submitMs: spread(perFrameMs[i]) })),
    rounds: { warm: 1, timed: reps },
    setupMs,
    counts,
    created,
    uniformArrays: plan.uniforms.map((u) => ({ glsl: u.glsl, length: u.length })),
    uniformClamped: plan.uniformClamped,
    glErrors,
  }
}
