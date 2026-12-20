// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * drawCapture3d.ts — capture the live viewer's WebGL2 call stream for n frames
 * (`window.__it3dDrawCapture = { frames: n }`), for the frame-rate plan's step 6 screen: the lean
 * WebGL and WebGPU replays (`replayScreen3d.ts`) resubmit exactly this stream's state changes with
 * trivial shaders and degenerate geometry, to price main-thread submission alone.
 *
 * Arming: the render loop checks `window.__it3dDrawCapture` once per frame (off, that check is the
 * whole cost and nothing is wrapped). Set, the next n rendered frames are captured: at each frame's
 * start the listed methods are wrapped ON THE RENDERER'S CONTEXT INSTANCE (`renderer.getContext()`,
 * never the prototype) and on the `WEBGL_multi_draw` extension object three uses; at its end they are
 * restored. Every wrapper calls the original first with the same arguments and returns its result;
 * the recording after it is in try/catch, so the capture never changes what is drawn. After the n-th
 * frame the capture is written to `window.__it3dDrawCaptureData`, its summary to
 * `window.__it3dDrawCaptureResult`, and `window.__it3dDrawCapture` is cleared.
 *
 * Data shape (`DrawCaptureData`, plain JSON-able, `version: 1`):
 *   { version, multiDraw, canvas: {width, height},
 *     ids: { programs, vaos, textures, framebuffers, buffers },   // how many ids each kind got
 *     textureTargets: { [textureId]: target },                     // first target each texture bound to
 *     frames: [{ ms, passes: string[], calls: CaptureCall[] }] }
 * GL objects are small integer ids per kind, 1-based, in first-seen order (0 is null). A
 * `CaptureCall` is `{ k, p, ...fields }`: `k` the method name verbatim (so a replay can call the same
 * method), `p` the index into its frame's `passes` (the pass `PassGpuTimer` had open). Fields by kind:
 *   useProgram {id} · bindVertexArray {id} · activeTexture {a:[unit enum]} · bindTexture {t, id}
 *   bindBuffer {t, id} · bindBufferBase {t, a:[index], id} · bindBufferRange {t, a:[index, offset, size], id}
 *   bindFramebuffer {t, id}
 *   uniform* / uniformMatrix* {n: floats or ints sent} (values are not recorded)
 *   bufferData {t, n: bytes, a:[usage]} · bufferSubData {t, n: bytes}
 *   texImage2D/3D, texSubImage2D/3D, compressedTex* {t, n: bytes, a:[level, width, height, depth]};
 *     n is the source view's byte length when it is a view, the compressed image size when given as a
 *     number, 0 for a null source (an allocation only), else width x height x depth x 4
 *   texStorage2D/3D {t, a:[levels, internalformat, width, height, depth]} · generateMipmap {t}
 *   readPixels {a:[x, y, w, h], n: w*h*4} · getBufferSubData {t, n: bytes} · fenceSync {} · clientWaitSync {}
 *   drawElements / drawElementsInstanced {mode, count, type, end, inst, vao}
 *   drawArrays / drawArraysInstanced {mode, count, end, inst, vao}
 *   multiDrawElements[Instanced]WEBGL / multiDrawArrays[Instanced]WEBGL
 *     {mode, type?, n: entries, count: total indices, end, counts, offsets, insts?, vao}
 *     (`end`: the largest element index + 1 the draw reaches, offset/indexSize + count; `offsets` are
 *     the byte offsets for elements, the firsts for arrays; `insts` the per-entry instance counts)
 *   every other state call (viewport, scissor, clear, enable/disable, blend*, depth*, colorMask,
 *     cullFace, frontFace, stencil*, polygonOffset, clearBuffer*, drawBuffers, blitFramebuffer,
 *     invalidateFramebuffer, pixelStorei, texParameter*) {a: its numeric arguments verbatim,
 *     booleans as 0/1, arrays as their length}
 * A frame's `ms` is its wall time from the wrapped start to the end, capture overhead included.
 *
 * The pure parts (`recordCall`, `drawStateChanges`, `summarizeCapture`) are tested in
 * `drawCapture3d.test.ts`.
 */
import type * as THREE from 'three'

import type { ReplayScreenAll, ReplayScreenOptions, ReplayScreenResult } from './replayScreen3d'

/** The pass a call fell in (`PassGpuTimer.currentPass()`). */
export interface CapturePassSource {
  currentPass(): string
}

/** One recorded GL call (see the header for the fields each kind fills). */
export interface CaptureCall {
  k: string
  p: number
  id?: number
  t?: number
  n?: number
  a?: number[]
  mode?: number
  count?: number
  type?: number
  end?: number
  inst?: number
  vao?: number
  counts?: number[]
  offsets?: number[]
  insts?: number[]
}

export interface CapturedFrame {
  ms: number
  passes: string[]
  calls: CaptureCall[]
}

export interface DrawCaptureData {
  version: 1
  multiDraw: boolean
  canvas: { width: number; height: number }
  ids: { programs: number; vaos: number; textures: number; framebuffers: number; buffers: number }
  textureTargets: Record<number, number>
  frames: CapturedFrame[]
}

export interface DrawCaptureFrameSummary {
  ms: number
  calls: number
  /** Draw calls (a multi-draw counts once). */
  draws: number
  /** Entries submitted through the multi-draw calls. */
  multiDrawEntries: number
  uploadBytes: number
  passes: Array<{ pass: string; draws: number }>
}

/** The summary (`window.__it3dDrawCaptureResult`). */
export interface DrawCaptureResult {
  frames: number
  perFrame: DrawCaptureFrameSummary[]
  callsByKind: Record<string, number>
  /** Distinct objects the captured frames used. */
  distinct: { programs: number; vaos: number; textures: number; framebuffers: number }
  uploadBytes: number
  /** Draw calls per pass, all frames together. */
  passDraws: Array<{ pass: string; draws: number }>
}

/** What changed since the previous draw of the same frame (the first draw: against nothing bound). */
export interface DrawStateRecord {
  /** The draw's index in the frame's `calls`. */
  call: number
  pass: string
  kind: string
  program: number
  programChanged: boolean
  vao: number
  vaoChanged: boolean
  /** The texture units whose bound texture differs from the previous draw's. */
  textureUnits: number[]
  /** Every unit with a texture bound at this draw, [unit, textureId], by unit. */
  textures: Array<[number, number]>
  uniformCalls: number
  /** Floats or ints sent by uniform calls since the previous draw. */
  uniformFloats: number
  /** Fixed-function state calls since the previous draw (blend, depth, stencil, cull, viewport...). */
  stateCalls: number
  framebuffer: number
  targetChanged: boolean
  uploadBytes: number
}

declare global {
  interface Window {
    /** Set to `{ frames: n }` to capture the next n rendered frames; cleared when the capture is written. */
    __it3dDrawCapture?: { frames?: number } | null
    __it3dDrawCaptureData?: DrawCaptureData
    __it3dDrawCaptureResult?: DrawCaptureResult
  }
}

// ---- GL constants (WebGL2) ----
const TEXTURE0 = 0x84c0
const FRAMEBUFFER = 0x8d40
const DRAW_FRAMEBUFFER = 0x8ca9
const UNSIGNED_BYTE = 0x1401
const UNSIGNED_SHORT = 0x1403

const UPLOAD_KINDS = new Set([
  'bufferData', 'bufferSubData', 'texImage2D', 'texImage3D', 'texSubImage2D', 'texSubImage3D',
  'compressedTexImage2D', 'compressedTexImage3D', 'compressedTexSubImage2D', 'compressedTexSubImage3D',
])
const DRAW_KINDS = new Set([
  'drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced',
  'multiDrawElementsWEBGL', 'multiDrawElementsInstancedWEBGL', 'multiDrawArraysWEBGL', 'multiDrawArraysInstancedWEBGL',
])
/** Fixed-function state calls recorded with their numeric arguments verbatim. */
const STATE_KINDS = [
  'viewport', 'scissor', 'clear', 'enable', 'disable', 'blendFunc', 'blendFuncSeparate', 'blendEquation',
  'blendEquationSeparate', 'blendColor', 'depthFunc', 'depthMask', 'depthRange', 'colorMask', 'cullFace', 'frontFace',
  'stencilFunc', 'stencilFuncSeparate', 'stencilOp', 'stencilOpSeparate', 'stencilMask', 'stencilMaskSeparate',
  'polygonOffset', 'clearColor', 'clearDepth', 'clearStencil', 'clearBufferfv', 'clearBufferiv', 'clearBufferuiv',
  'clearBufferfi', 'drawBuffers', 'blitFramebuffer', 'invalidateFramebuffer', 'pixelStorei', 'texParameteri',
  'texParameterf',
]
const STATE_SET = new Set(STATE_KINDS)
const UNIFORM_KINDS = [
  'uniform1f', 'uniform2f', 'uniform3f', 'uniform4f', 'uniform1i', 'uniform2i', 'uniform3i', 'uniform4i',
  'uniform1ui', 'uniform2ui', 'uniform3ui', 'uniform4ui',
  'uniform1fv', 'uniform2fv', 'uniform3fv', 'uniform4fv', 'uniform1iv', 'uniform2iv', 'uniform3iv', 'uniform4iv',
  'uniform1uiv', 'uniform2uiv', 'uniform3uiv', 'uniform4uiv',
  'uniformMatrix2fv', 'uniformMatrix3fv', 'uniformMatrix4fv', 'uniformMatrix2x3fv', 'uniformMatrix2x4fv',
  'uniformMatrix3x2fv', 'uniformMatrix3x4fv', 'uniformMatrix4x2fv', 'uniformMatrix4x3fv',
]
/** Every context method the capture wraps. */
export const CAPTURED_GL_METHODS = [
  'useProgram', 'bindVertexArray', 'activeTexture', 'bindTexture', 'bindBuffer', 'bindBufferBase', 'bindBufferRange',
  'bindFramebuffer', ...UNIFORM_KINDS, ...STATE_KINDS, ...UPLOAD_KINDS, 'texStorage2D', 'texStorage3D',
  'generateMipmap', 'readPixels', 'fenceSync', 'clientWaitSync', 'getBufferSubData',
  'drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced',
]
const MULTI_DRAW_METHODS = ['multiDrawElementsWEBGL', 'multiDrawElementsInstancedWEBGL', 'multiDrawArraysWEBGL', 'multiDrawArraysInstancedWEBGL']

/** Integer ids for GL objects, one counter per kind, held for one capture. */
export class CaptureIds {
  private maps = {
    programs: new WeakMap<object, number>(),
    vaos: new WeakMap<object, number>(),
    textures: new WeakMap<object, number>(),
    framebuffers: new WeakMap<object, number>(),
    buffers: new WeakMap<object, number>(),
  }
  readonly counts = { programs: 0, vaos: 0, textures: 0, framebuffers: 0, buffers: 0 }
  id(kind: keyof CaptureIds['counts'], obj: unknown): number {
    if (obj === null || obj === undefined || typeof obj !== 'object') return 0
    const map = this.maps[kind]
    let id = map.get(obj)
    if (id === undefined) map.set(obj, (id = ++this.counts[kind]))
    return id
  }
}

function num(v: unknown): number {
  if (typeof v === 'number') return v
  if (typeof v === 'boolean') return v ? 1 : 0
  if (v && typeof (v as ArrayLike<unknown>).length === 'number') return (v as ArrayLike<unknown>).length
  return 0
}

/** Values sent by a `uniform*v` / `uniformMatrix*fv` call from `data` with the optional srcOffset/srcLength. */
function sentCount(data: unknown, srcOffset: unknown, srcLength: unknown): number {
  const len = num(data)
  if (typeof srcLength === 'number' && srcLength > 0) return srcLength
  return Math.max(0, len - (typeof srcOffset === 'number' ? srcOffset : 0))
}

function viewBytes(v: unknown, srcOffset: unknown): number | null {
  if (!ArrayBuffer.isView(v)) return null
  const per = (v as unknown as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1
  return Math.max(0, v.byteLength - (typeof srcOffset === 'number' ? srcOffset * per : 0))
}

function sourceSize(s: unknown): [number, number] {
  const o = s as { videoWidth?: number; videoHeight?: number; naturalWidth?: number; naturalHeight?: number; displayWidth?: number; displayHeight?: number; width?: number; height?: number } | null
  if (!o) return [0, 0]
  return [o.videoWidth || o.naturalWidth || o.displayWidth || o.width || 0, o.videoHeight || o.naturalHeight || o.displayHeight || o.height || 0]
}

/** Bytes per index of a draw's index type. */
export function indexBytes(type: number): number {
  return type === UNSIGNED_BYTE ? 1 : type === UNSIGNED_SHORT ? 2 : 4
}

/** A texture upload's entry: [level, width, height, depth] and its byte count (see the header). */
function texUpload(k: string, a: unknown[]): { t: number; n: number; a: number[] } {
  const t = num(a[0]), level = num(a[1])
  let w = 0, h = 0, d = 1, src: unknown, srcOffset: unknown
  let compressed = false
  switch (k) {
    case 'texImage2D':
      if (a.length === 6) { [w, h] = sourceSize(a[5]); src = a[5] } else { w = num(a[3]); h = num(a[4]); src = a[8]; srcOffset = a[9] }
      break
    case 'texSubImage2D':
      if (a.length === 7) { [w, h] = sourceSize(a[6]); src = a[6] } else { w = num(a[4]); h = num(a[5]); src = a[8]; srcOffset = a[9] }
      break
    case 'texImage3D': w = num(a[3]); h = num(a[4]); d = num(a[5]); src = a[9]; srcOffset = a[10]; break
    case 'texSubImage3D': w = num(a[5]); h = num(a[6]); d = num(a[7]); src = a[10]; srcOffset = a[11]; break
    case 'compressedTexImage2D': compressed = true; w = num(a[3]); h = num(a[4]); src = a[6]; srcOffset = a[7]; break
    case 'compressedTexSubImage2D': compressed = true; w = num(a[4]); h = num(a[5]); src = a[7]; srcOffset = a[8]; break
    case 'compressedTexImage3D': compressed = true; w = num(a[3]); h = num(a[4]); d = num(a[5]); src = a[7]; srcOffset = a[8]; break
    case 'compressedTexSubImage3D': compressed = true; w = num(a[5]); h = num(a[6]); d = num(a[7]); src = a[9]; srcOffset = a[10]; break
  }
  let n: number
  const vb = viewBytes(src, srcOffset)
  if (vb !== null) n = vb
  else if (src === null || src === undefined) n = 0
  else if (compressed && typeof src === 'number') n = src // the PBO form: imageSize, offset
  else n = w * h * d * 4
  return { t, n, a: [level, w, h, d] }
}

/**
 * recordCall: one GL call as a `CaptureCall` (`p` filled by the caller). `vao` is the VAO id bound
 * at the call (draws keep it). Pure apart from the id table it extends.
 */
export function recordCall(k: string, a: unknown[], ids: CaptureIds, vao: number): Omit<CaptureCall, 'p'> {
  switch (k) {
    case 'useProgram': return { k, id: ids.id('programs', a[0]) }
    case 'bindVertexArray': return { k, id: ids.id('vaos', a[0]) }
    case 'activeTexture': return { k, a: [num(a[0])] }
    case 'bindTexture': return { k, t: num(a[0]), id: ids.id('textures', a[1]) }
    case 'bindBuffer': return { k, t: num(a[0]), id: ids.id('buffers', a[1]) }
    case 'bindBufferBase': return { k, t: num(a[0]), a: [num(a[1])], id: ids.id('buffers', a[2]) }
    case 'bindBufferRange': return { k, t: num(a[0]), a: [num(a[1]), num(a[3]), num(a[4])], id: ids.id('buffers', a[2]) }
    case 'bindFramebuffer': return { k, t: num(a[0]), id: ids.id('framebuffers', a[1]) }
    case 'bufferData': {
      const n = typeof a[1] === 'number' ? a[1] : (viewBytes(a[1], a[3]) ?? num((a[1] as ArrayBuffer | null)?.byteLength))
      return { k, t: num(a[0]), n: typeof a[4] === 'number' && a[4] > 0 ? a[4] * ((a[1] as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1) : n, a: [num(a[2])] }
    }
    case 'bufferSubData': {
      const n = viewBytes(a[2], a[3]) ?? num((a[2] as ArrayBuffer | null)?.byteLength)
      return { k, t: num(a[0]), n: typeof a[4] === 'number' && a[4] > 0 ? a[4] * ((a[2] as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1) : n }
    }
    case 'texImage2D': case 'texImage3D': case 'texSubImage2D': case 'texSubImage3D':
    case 'compressedTexImage2D': case 'compressedTexImage3D': case 'compressedTexSubImage2D': case 'compressedTexSubImage3D':
      return { k, ...texUpload(k, a) }
    case 'texStorage2D': return { k, t: num(a[0]), a: [num(a[1]), num(a[2]), num(a[3]), num(a[4]), 1] }
    case 'texStorage3D': return { k, t: num(a[0]), a: [num(a[1]), num(a[2]), num(a[3]), num(a[4]), num(a[5])] }
    case 'generateMipmap': return { k, t: num(a[0]) }
    case 'readPixels': return { k, a: [num(a[0]), num(a[1]), num(a[2]), num(a[3])], n: num(a[2]) * num(a[3]) * 4 }
    case 'getBufferSubData': {
      const n = typeof a[4] === 'number' && a[4] > 0 ? a[4] * ((a[2] as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1) : (viewBytes(a[2], a[3]) ?? 0)
      return { k, t: num(a[0]), n }
    }
    case 'fenceSync': case 'clientWaitSync': return { k }
    case 'drawElements': {
      const count = num(a[1]), type = num(a[2])
      return { k, mode: num(a[0]), count, type, end: Math.floor(num(a[3]) / indexBytes(type)) + count, inst: 1, vao }
    }
    case 'drawElementsInstanced': {
      const count = num(a[1]), type = num(a[2])
      return { k, mode: num(a[0]), count, type, end: Math.floor(num(a[3]) / indexBytes(type)) + count, inst: num(a[4]), vao }
    }
    case 'drawArrays': return { k, mode: num(a[0]), count: num(a[2]), end: num(a[1]) + num(a[2]), inst: 1, vao }
    case 'drawArraysInstanced': return { k, mode: num(a[0]), count: num(a[2]), end: num(a[1]) + num(a[2]), inst: num(a[3]), vao }
    // multiDrawElementsWEBGL(mode, counts, countsOffset, type, offsets, offsetsOffset, drawcount)
    // multiDrawElementsInstancedWEBGL(mode, counts, countsOffset, type, offsets, offsetsOffset, instances, instancesOffset, drawcount)
    // multiDrawArraysWEBGL(mode, firsts, firstsOffset, counts, countsOffset, drawcount)
    // multiDrawArraysInstancedWEBGL(mode, firsts, firstsOffset, counts, countsOffset, instances, instancesOffset, drawcount)
    case 'multiDrawElementsWEBGL': case 'multiDrawElementsInstancedWEBGL': {
      const inst = k === 'multiDrawElementsInstancedWEBGL'
      const type = num(a[3]), n = num(inst ? a[8] : a[6])
      const per = indexBytes(type)
      const cs = a[1] as ArrayLike<number>, c0 = num(a[2]), os = a[4] as ArrayLike<number>, o0 = num(a[5])
      const is = inst ? (a[6] as ArrayLike<number>) : null, i0 = inst ? num(a[7]) : 0
      const counts: number[] = [], offsets: number[] = [], insts: number[] = []
      let count = 0, end = 0
      for (let i = 0; i < n; i++) {
        const c = cs[c0 + i], o = os[o0 + i]
        counts.push(c); offsets.push(o); count += c
        end = Math.max(end, Math.floor(o / per) + c)
        if (is) insts.push(is[i0 + i])
      }
      return inst ? { k, mode: num(a[0]), type, n, count, end, counts, offsets, insts, vao } : { k, mode: num(a[0]), type, n, count, end, counts, offsets, vao }
    }
    case 'multiDrawArraysWEBGL': case 'multiDrawArraysInstancedWEBGL': {
      const inst = k === 'multiDrawArraysInstancedWEBGL'
      const n = num(inst ? a[7] : a[5])
      const fs = a[1] as ArrayLike<number>, f0 = num(a[2]), cs = a[3] as ArrayLike<number>, c0 = num(a[4])
      const is = inst ? (a[5] as ArrayLike<number>) : null, i0 = inst ? num(a[6]) : 0
      const counts: number[] = [], offsets: number[] = [], insts: number[] = []
      let count = 0, end = 0
      for (let i = 0; i < n; i++) {
        const c = cs[c0 + i], f = fs[f0 + i]
        counts.push(c); offsets.push(f); count += c
        end = Math.max(end, f + c)
        if (is) insts.push(is[i0 + i])
      }
      return inst ? { k, mode: num(a[0]), n, count, end, counts, offsets, insts, vao } : { k, mode: num(a[0]), n, count, end, counts, offsets, vao }
    }
  }
  if (k.startsWith('uniformMatrix')) return { k, n: sentCount(a[2], a[3], a[4]) }
  if (k.startsWith('uniform')) {
    if (k.endsWith('v')) return { k, n: sentCount(a[1], a[2], a[3]) }
    return { k, n: Number(k.charAt(7)) || 1 } // uniform4f(loc, x, y, z, w): 4
  }
  return { k, a: a.map(num) }
}

/**
 * drawStateChanges: one frame's call stream as per-draw state-change records: what the GL state at
 * each draw differs in from the previous draw (program, VAO, texture units, target), and the uniform
 * values, state calls and upload bytes sent between them.
 */
export function drawStateChanges(frame: CapturedFrame): DrawStateRecord[] {
  const out: DrawStateRecord[] = []
  let program = 0, vao = 0, unit = 0, fb = 0
  const units = new Map<number, number>()
  let prevProgram = 0, prevVao = 0, prevFb = 0
  let prevUnits = new Map<number, number>()
  let uniformCalls = 0, uniformFloats = 0, stateCalls = 0, uploadBytes = 0
  frame.calls.forEach((c, i) => {
    const k = c.k
    if (k === 'useProgram') program = c.id ?? 0
    else if (k === 'bindVertexArray') vao = c.id ?? 0
    else if (k === 'activeTexture') unit = (c.a?.[0] ?? TEXTURE0) - TEXTURE0
    else if (k === 'bindTexture') { if (c.id) units.set(unit, c.id); else units.delete(unit) }
    else if (k === 'bindFramebuffer') { if (c.t === FRAMEBUFFER || c.t === DRAW_FRAMEBUFFER) fb = c.id ?? 0 }
    else if (k.startsWith('uniform')) { uniformCalls++; uniformFloats += c.n ?? 0 }
    else if (UPLOAD_KINDS.has(k)) uploadBytes += c.n ?? 0
    else if (STATE_SET.has(k)) stateCalls++
    else if (DRAW_KINDS.has(k)) {
      const changedUnits: number[] = []
      for (const [u, id] of units) if (prevUnits.get(u) !== id) changedUnits.push(u)
      for (const u of prevUnits.keys()) if (!units.has(u)) changedUnits.push(u)
      changedUnits.sort((x, y) => x - y)
      const first = out.length === 0
      out.push({
        call: i,
        pass: frame.passes[c.p] ?? 'none',
        kind: k,
        program,
        programChanged: first || program !== prevProgram,
        vao: c.vao ?? vao,
        vaoChanged: first || (c.vao ?? vao) !== prevVao,
        textureUnits: changedUnits,
        textures: [...units].sort((x, y) => x[0] - y[0]),
        uniformCalls,
        uniformFloats,
        stateCalls,
        framebuffer: fb,
        targetChanged: first || fb !== prevFb,
        uploadBytes,
      })
      prevProgram = program; prevVao = c.vao ?? vao; prevFb = fb
      prevUnits = new Map(units)
      uniformCalls = uniformFloats = stateCalls = uploadBytes = 0
    }
  })
  return out
}

/** summarizeCapture: the capture's summary (`window.__it3dDrawCaptureResult`). */
export function summarizeCapture(data: DrawCaptureData): DrawCaptureResult {
  const callsByKind: Record<string, number> = {}
  const passTotals = new Map<string, number>()
  const used = { programs: new Set<number>(), vaos: new Set<number>(), textures: new Set<number>(), framebuffers: new Set<number>() }
  let uploadTotal = 0
  const perFrame = data.frames.map((f): DrawCaptureFrameSummary => {
    let draws = 0, multi = 0, upload = 0
    const passDraws = new Map<string, number>()
    for (const c of f.calls) {
      callsByKind[c.k] = (callsByKind[c.k] ?? 0) + 1
      if (c.k === 'useProgram' && c.id) used.programs.add(c.id)
      else if (c.k === 'bindVertexArray' && c.id) used.vaos.add(c.id)
      else if (c.k === 'bindTexture' && c.id) used.textures.add(c.id)
      else if (c.k === 'bindFramebuffer' && c.id) used.framebuffers.add(c.id)
      else if (UPLOAD_KINDS.has(c.k)) upload += c.n ?? 0
      else if (DRAW_KINDS.has(c.k)) {
        draws++
        if (c.k.startsWith('multiDraw')) multi += c.n ?? 0
        const pass = f.passes[c.p] ?? 'none'
        passDraws.set(pass, (passDraws.get(pass) ?? 0) + 1)
        passTotals.set(pass, (passTotals.get(pass) ?? 0) + 1)
      }
    }
    uploadTotal += upload
    return {
      ms: f.ms,
      calls: f.calls.length,
      draws,
      multiDrawEntries: multi,
      uploadBytes: upload,
      passes: [...passDraws].map(([pass, d]) => ({ pass, draws: d })),
    }
  })
  return {
    frames: data.frames.length,
    perFrame,
    callsByKind,
    distinct: { programs: used.programs.size, vaos: used.vaos.size, textures: used.textures.size, framebuffers: used.framebuffers.size },
    uploadBytes: uploadTotal,
    passDraws: [...passTotals].map(([pass, draws]) => ({ pass, draws })).sort((x, y) => y.draws - x.draws),
  }
}

// ---- the live wrapping ----

type Fn = (...args: unknown[]) => unknown
type Wrapped = Fn & { __it3dCaptureOriginal?: Fn; __it3dCaptureHadOwn?: boolean }

/** Wrap `target[name]` (an instance, never a prototype); push its restore. A leaked capture wrapper
 *  is unwrapped to its true original first, so a leak can never double-wrap. */
function wrapMethod(target: Record<string, unknown>, name: string, record: (k: string, args: unknown[]) => void, restores: Array<() => void>): void {
  const current = target[name] as Wrapped | undefined
  if (typeof current !== 'function') return
  const base = current.__it3dCaptureOriginal ?? current
  const hadOwn = current.__it3dCaptureOriginal ? current.__it3dCaptureHadOwn === true : Object.prototype.hasOwnProperty.call(target, name)
  const w: Wrapped = function (this: unknown, ...args: unknown[]) {
    const ret = base.apply(this, args)
    try { record(name, args) } catch { /* the capture must never break the draw */ }
    return ret
  }
  w.__it3dCaptureOriginal = base
  w.__it3dCaptureHadOwn = hadOwn
  target[name] = w
  restores.push(() => { if (hadOwn) target[name] = base; else delete target[name] })
}

interface CaptureSession {
  request: object
  want: number
  ids: CaptureIds
  data: DrawCaptureData
  vao: number
}

let session: CaptureSession | null = null

/**
 * installReplayScreenHook: `window.__it3dReplayScreen.run(opts)`, the step 6 screen
 * (`replayScreen3d`). The module loads by a dynamic import on the first run, so the viewer's own
 * bundle path is unchanged.
 */
export function installReplayScreenHook(): void {
  if (typeof window === 'undefined') return
  window.__it3dReplayScreen = {
    run: (opts?: ReplayScreenOptions): Promise<ReplayScreenResult | ReplayScreenAll> => import('./replayScreen3d').then((m) => m.runReplayScreen(opts)),
  }
}

/**
 * armDrawCaptureFrame: called by the render loop when `window.__it3dDrawCapture` is set. Wraps the
 * context and the multi-draw extension for the frame in progress and returns its finish function,
 * which restores them, appends the frame, and after the n-th frame writes the data and the summary
 * and clears the request. Arm it after the other one-frame censuses and finish it before them, so
 * the wrappers unwind in order.
 */
export function armDrawCaptureFrame(renderer: THREE.WebGLRenderer, passSource: CapturePassSource): () => void {
  const request = window.__it3dDrawCapture as object
  const gl = renderer.getContext() as WebGL2RenderingContext
  if (!session || session.request !== request) {
    const want = Math.max(1, Math.floor(Number((request as { frames?: number }).frames) || 1))
    let multiDraw = false
    try { multiDraw = renderer.extensions.has('WEBGL_multi_draw') } catch { multiDraw = false }
    session = {
      request,
      want,
      ids: new CaptureIds(),
      vao: 0,
      data: {
        version: 1,
        multiDraw,
        canvas: { width: gl.drawingBufferWidth, height: gl.drawingBufferHeight },
        ids: { programs: 0, vaos: 0, textures: 0, framebuffers: 0, buffers: 0 },
        textureTargets: {},
        frames: [],
      },
    }
    // The VAO bound when the capture starts (three leaves its last one bound between frames).
    try { session.vao = session.ids.id('vaos', gl.getParameter(gl.VERTEX_ARRAY_BINDING)) } catch { /* read only */ }
  }
  const s = session
  const t0 = performance.now()
  const calls: CaptureCall[] = []
  const passes: string[] = []
  const passIndex = new Map<string, number>()
  const record = (k: string, args: unknown[]) => {
    let pass = 'none'
    try { pass = passSource.currentPass() } catch { /* read only */ }
    let p = passIndex.get(pass)
    if (p === undefined) { p = passes.length; passes.push(pass); passIndex.set(pass, p) }
    const c = recordCall(k, args, s.ids, s.vao) as CaptureCall
    c.p = p
    if (k === 'bindVertexArray') s.vao = c.id ?? 0
    else if (k === 'bindTexture' && c.id && s.data.textureTargets[c.id] === undefined) s.data.textureTargets[c.id] = c.t ?? 0
    calls.push(c)
  }
  const restores: Array<() => void> = []
  const target = gl as unknown as Record<string, unknown>
  for (const name of CAPTURED_GL_METHODS) wrapMethod(target, name, record, restores)
  if (s.data.multiDraw) {
    try {
      const ext = renderer.extensions.get('WEBGL_multi_draw') as Record<string, unknown> | null
      if (ext) for (const name of MULTI_DRAW_METHODS) wrapMethod(ext, name, record, restores)
    } catch { /* read only */ }
  }
  return () => {
    for (let i = restores.length - 1; i >= 0; i--) restores[i]()
    s.data.frames.push({ ms: performance.now() - t0, passes, calls })
    if (s.data.frames.length < s.want) return
    s.data.ids = { ...s.ids.counts }
    window.__it3dDrawCaptureData = s.data
    try { window.__it3dDrawCaptureResult = summarizeCapture(s.data) } catch { /* read only */ }
    window.__it3dDrawCapture = null
    session = null
  }
}
