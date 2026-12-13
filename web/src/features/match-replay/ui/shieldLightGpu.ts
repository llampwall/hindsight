// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shieldLightGpu.ts — the shield's light quads (`shieldLightPaint.rasterizeLight`) rasterized on the
 * GPU, the CPU path's per-pixel program run as a fragment program.
 *
 * The CPU raster cost 88-138 ms a paint at a shield break (pkg83 Streets, 2026-12-04; the burst
 * quads cover much of the region). Here every step is the CPU path's twin: each quad is drawn over
 * the same pixel bounds (`quadBounds`, as a scissor), samples the same mip level (`prepare`, its
 * raw channels uploaded as float texels) with the same manual bilinear tap (`texelFetch`, clamped or
 * wrapped), runs the same two-tone or textured program, its cmask, tint and opacity, and adds into
 * a float32 target; the bar's extra light is resampled and added the same way. The encode pass then
 * writes what the CPU path's canvas holds: srgb(L) as unpremultiplied bytes (rounded half to even, as
 * a Uint8ClampedArray does), premultiplied with Skia's mul-div-255 rounding (the 2D canvas's
 * putImageData). The result is this module's canvas, which the warp (`paintWarped`) takes as it
 * took the flat 2D canvas.
 *
 * The arithmetic is float32 here and float64 there, so a pixel can land one level apart; the gate
 * (`window.__it3dShieldLightGate`, `shieldLightPaint`) paints both and records every difference.
 * The programs are made and drawn once at load, and the float target allocated at its largest
 * (`warmShieldLightGpu`, from the HUD warm-up). The CPU path (`shieldLightPaint.paintLightCpu`) paints
 * instead when: there is no WebGL2 context; EXT_color_buffer_float or EXT_float_blend is missing; a
 * program does not link; the context was lost (for the rest of the page: a GPU-process recovery
 * reopens the page, which makes a new one); the HUD warp has no GPU path (only it takes a WebGL
 * canvas as its layer); a quad has more than four cmask quads; or a texture or the target cannot be
 * made.
 *
 * The same program and target also run the bar's and the health strip's composite
 * (`rasterizeQuadsGpu`, from `shieldLightPaint.rasterizeQuadsBest`): covering quads (`cover`, the CPU
 * path's not-additive) write a out = a m and every quad blends ONE, ONE_MINUS_SRC_ALPHA, which is
 * `rasterizeQuads`' premultiplied blend (an additive quad's a out is 0, so the light raster is
 * unchanged); the float target is read back as the CPU raster's rgb and alpha arrays, asynchronously:
 * drawn and copied into a pixel-pack buffer behind a fence, the fence polled every call and the
 * buffer read only on a call after the one that first saw it signaled (`readbackStep`: Chromium's
 * `getBufferSubData` is a synchronous round trip that answers only after every command queued before
 * it, the whole 3D frame, so reading on the tick the fence is first seen signaled stalls the main
 * thread on the GPU queue; never a blocking readPixels).
 */
import type { ShieldLightQuad } from '../model/shieldScreen'
import type { CanvasRegion } from './hudWarpPaint'
import type { Level, Prepared, ShieldExtraLight } from './shieldLightPaint'

/** shieldLightPaint.SHIELD_LIGHT_MAX_K (not imported: that module imports this one). */
const SHIELD_LIGHT_TARGET_MAX_K = 0.5

/** The most cmask quads one quad may have here (more: the CPU path). */
export const GPU_MAX_CLIPS = 4

/** One quad to draw: its prepared program, its prepared cmask quads, its pixel bounds. */
export interface GpuLightQuad { p: Prepared; clips: Prepared[] | null; xs: number; xe: number; ys: number; ye: number; cover?: boolean }

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`

const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
out vec4 o;
`

/** The quad program (`shieldLightPaint.sampleAt` and the raster's add). The FBO row is the CPU row. */
export const QUAD_FRAGMENT = `${HEAD}
struct Q {
  vec4 inv;   // ia, ib, ic, id
  vec2 rel;   // at - (m4, m5): the region's origin from the quad's
  vec2 wh;    // w, h
  vec2 flip;  // flipX, flipY (1 or 0)
  vec3 tile;  // tile u, v, on (1 or 0)
  float op;
  vec4 tt0;   // two-tone on, max, maxEdge, min
  vec4 tt1;   // minEdge, cur, edge, 0
  vec4 left;
  vec4 right;
};
uniform float u_k;
uniform Q u_q;
uniform vec3 u_tint;
uniform float u_cover;  // 1: the quad covers (a out = a m, rasterizeQuads' normal blend); 0: additive
uniform sampler2D u_tex;
uniform int u_nclip;
uniform Q u_c0;
uniform Q u_c1;
uniform Q u_c2;
uniform Q u_c3;
uniform sampler2D u_t0;
uniform sampler2D u_t1;
uniform sampler2D u_t2;
uniform sampler2D u_t3;
float smooth1(float t) { float x = clamp(t, 0.0, 1.0); return x * x * (3.0 - 2.0 * x); }
float edgeOf(float num, float edge) { return edge > 0.0 ? smooth1(num / (2.0 * edge)) : (num > 0.0 ? 1.0 : 0.0); }
bool sampleAt(Q p, sampler2D tex, vec2 f, out vec4 res) {
  float dx = p.rel.x + f.x, dy = p.rel.y + f.y;
  float lx = p.inv.x * dx + p.inv.z * dy, ly = p.inv.y * dx + p.inv.w * dy;
  if (lx < 0.0 || ly < 0.0 || lx >= p.wh.x || ly >= p.wh.y) return false;
  float u = lx / p.wh.x, v = ly / p.wh.y;
  if (p.flip.x > 0.5) u = 1.0 - u;
  if (p.flip.y > 0.5) v = 1.0 - v;
  ivec2 sz = textureSize(tex, 0);
  int lw = sz.x, lh = sz.y;
  int x0, y0, x1, y1;
  float gx, gy;
  if (p.tile.z > 0.5) {
    float fx = u * p.tile.x * float(lw) - 0.5, fy = v * p.tile.y * float(lh) - 0.5;
    float flx = floor(fx), fly = floor(fy);
    gx = fx - flx; gy = fy - fly;
    int ix = int(flx), iy = int(fly);
    x0 = ((ix % lw) + lw) % lw; y0 = ((iy % lh) + lh) % lh; x1 = (x0 + 1) % lw; y1 = (y0 + 1) % lh;
  } else {
    float fx = min(float(lw - 1), max(0.0, u * float(lw) - 0.5)), fy = min(float(lh - 1), max(0.0, v * float(lh) - 0.5));
    x0 = int(fx); y0 = int(fy); x1 = min(lw - 1, x0 + 1); y1 = min(lh - 1, y0 + 1);
    gx = fx - float(x0); gy = fy - float(y0);
  }
  vec4 s = (texelFetch(tex, ivec2(x0, y0), 0) * (1.0 - gx) + texelFetch(tex, ivec2(x1, y0), 0) * gx) * (1.0 - gy)
         + (texelFetch(tex, ivec2(x0, y1), 0) * (1.0 - gx) + texelFetch(tex, ivec2(x1, y1), 0) * gx) * gy;
  if (p.tt0.x > 0.5) {
    float B = s.b;
    float mask = edgeOf(p.tt0.y + p.tt0.z - B, p.tt0.z) * (1.0 - edgeOf(p.tt0.w + p.tt1.x - B, p.tt1.x));
    if (mask <= 0.0) return false;
    float cc = edgeOf(p.tt1.y + p.tt1.z - B, p.tt1.z);
    float colA = p.right.a + cc * (p.left.a - p.right.a);
    float alpha = mask * s.a * colA * p.op;
    if (alpha <= 0.0) return false;
    float k2 = mask * s.r * alpha;
    // The quad program saturates each output (ca7b3cad_54c8b114, as sampleAt).
    res = clamp(vec4(k2 * (p.right.rgb + cc * (p.left.rgb - p.right.rgb)), alpha), 0.0, 1.0);
    return true;
  }
  float alpha = s.a * p.op;
  if (alpha <= 0.0) return false;
  res = clamp(vec4(s.rgb * alpha, alpha), 0.0, 1.0);
  return true;
}
void main() {
  // The pixel's center from the region's origin: (px + 0.5) / k, px + 0.5 being gl_FragCoord.
  vec2 f = gl_FragCoord.xy / u_k;
  vec4 px;
  if (!sampleAt(u_q, u_tex, f, px)) discard;
  float m = 1.0;
  if (u_nclip > 0) {
    m = 0.0;
    vec4 c;
    if (sampleAt(u_c0, u_t0, f, c)) m += c.a;
    if (u_nclip > 1 && sampleAt(u_c1, u_t1, f, c)) m += c.a;
    if (u_nclip > 2 && sampleAt(u_c2, u_t2, f, c)) m += c.a;
    if (u_nclip > 3 && sampleAt(u_c3, u_t3, f, c)) m += c.a;
    if (m <= 0.0) discard;
    m = min(1.0, m);
  }
  // Blended ONE, ONE_MINUS_SRC_ALPHA: rgb = src + dst (1 - a out), alpha = a out + alpha (1 - a out).
  o = vec4(px.rgb * m * u_tint, u_cover > 0.5 ? px.a * m : 0.0);
}
`

/** The extra light's resample and add (`shieldLightPaint.addExtraLight`). */
export const EXTRA_FRAGMENT = `${HEAD}
uniform vec2 u_at;
uniform float u_k;
uniform vec4 u_eat;  // the extra's region x, y, w, h
uniform vec2 u_es;   // its texels a unit across, down
uniform sampler2D u_e;
vec3 e(int x, int y) { return texelFetch(u_e, ivec2(x, y), 0).rgb; }
void main() {
  ivec2 sz = textureSize(u_e, 0);
  float fy = (u_at.y + gl_FragCoord.y / u_k - u_eat.y) * u_es.y - 0.5;
  if (fy < -0.5 || fy > float(sz.y) - 0.5) discard;
  float fx = (u_at.x + gl_FragCoord.x / u_k - u_eat.x) * u_es.x - 0.5;
  if (fx < -0.5 || fx > float(sz.x) - 0.5) discard;
  int y0 = clamp(int(floor(fy)), 0, sz.y - 1), y1 = min(sz.y - 1, y0 + 1);
  float gy = clamp(fy - float(y0), 0.0, 1.0);
  int x0 = clamp(int(floor(fx)), 0, sz.x - 1), x1 = min(sz.x - 1, x0 + 1);
  float gx = clamp(fx - float(x0), 0.0, 1.0);
  o = vec4((e(x0, y0) * (1.0 - gx) + e(x1, y0) * gx) * (1.0 - gy) + (e(x0, y1) * (1.0 - gx) + e(x1, y1) * gx) * gy, 0.0);
}
`

/** The encode (`shieldLightPaint.encodeLightRgb`, then the 2D canvas's premultiply). Canvas row 0 is the top. */
export const ENCODE_FRAGMENT = `${HEAD}
uniform sampler2D u_acc;
uniform int u_h;
float srgb1(float v) { float c = clamp(v, 0.0, 1.0); return c <= 0.0031308 ? 12.92 * c : 1.055 * pow(c, 1.0 / 2.4) - 0.055; }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 L = texelFetch(u_acc, ivec2(p.x, u_h - 1 - p.y), 0).rgb;
  if (L.r <= 0.0 && L.g <= 0.0 && L.b <= 0.0) { o = vec4(0.0); return; }
  vec3 s = vec3(srgb1(L.r), srgb1(L.g), srgb1(L.b));
  float m = max(s.r, max(s.g, s.b));
  if (m <= 0.0) { o = vec4(0.0); return; }
  vec3 u8 = clamp(roundEven(255.0 * s / m), 0.0, 255.0);
  float a8 = clamp(roundEven(255.0 * m), 0.0, 255.0);
  vec3 prod = u8 * a8 + 128.0;
  vec3 p8 = floor((prod + floor(prod / 256.0)) / 256.0);
  o = vec4(p8, a8) / 255.0;
}
`

interface Prog { program: WebGLProgram; u: (name: string) => WebGLUniformLocation | null }
interface Gpu {
  canvas: HTMLCanvasElement
  gl: WebGL2RenderingContext
  quad: Prog
  extra: Prog
  encode: Prog
  vao: WebGLVertexArrayObject
  fbo: WebGLFramebuffer
  acc: WebGLTexture | null
  accW: number
  accH: number
  levels: WeakMap<Float32Array, WebGLTexture>
  extraTex: WebGLTexture
  /** rasterizeQuadsGpu's readbacks in flight (oldest first), each slot's newest landed one, the free buffers. */
  inFlight: InFlight[]
  landed: Map<string, { key: string; r: QuadRaster }>
  freeBufs: WebGLBuffer[]
  bufBytes: WeakMap<WebGLBuffer, number>
}

let gpu: Gpu | null | undefined

function program(gl: WebGL2RenderingContext, fragment: string): Prog | null {
  const vs = gl.createShader(gl.VERTEX_SHADER), fs = gl.createShader(gl.FRAGMENT_SHADER), p = gl.createProgram()
  if (!vs || !fs || !p) return null
  gl.shaderSource(vs, VERTEX); gl.compileShader(vs)
  gl.shaderSource(fs, fragment); gl.compileShader(fs)
  gl.attachShader(p, vs); gl.attachShader(p, fs)
  gl.linkProgram(p)
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    console.warn('shield light: GPU program did not link, CPU path used', gl.getProgramInfoLog(p), gl.getShaderInfoLog(fs))
    return null
  }
  const cache = new Map<string, WebGLUniformLocation | null>()
  return { program: p, u: (n) => { if (!cache.has(n)) cache.set(n, gl.getUniformLocation(p, n)); return cache.get(n) ?? null } }
}

function floatTexture(gl: WebGL2RenderingContext): WebGLTexture | null {
  const t = gl.createTexture()
  if (!t) return null
  gl.bindTexture(gl.TEXTURE_2D, t)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  return t
}

/** The module's context and programs, made at the first call (the warm-up); null where the GPU path cannot run. */
function gpuNow(): Gpu | null {
  if (gpu !== undefined) return gpu
  gpu = null
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false }) as WebGL2RenderingContext | null
  if (!gl || !gl.getExtension('EXT_color_buffer_float') || !gl.getExtension('EXT_float_blend')) return null
  const quad = program(gl, QUAD_FRAGMENT), extra = program(gl, EXTRA_FRAGMENT), encode = program(gl, ENCODE_FRAGMENT)
  const vao = gl.createVertexArray(), fbo = gl.createFramebuffer(), extraTex = floatTexture(gl)
  if (!quad || !extra || !encode || !vao || !fbo || !extraTex) return null
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  gl.disable(gl.DEPTH_TEST)
  canvas.addEventListener('webglcontextlost', () => { gpu = null })
  gpu = { canvas, gl, quad, extra, encode, vao, fbo, acc: null, accW: 0, accH: 0, levels: new WeakMap(), extraTex, inFlight: [], landed: new Map(), freeBufs: [], bufBytes: new WeakMap() }
  return gpu
}

/** shieldLightGpuReady: the GPU path can paint now. */
export function shieldLightGpuReady(): boolean {
  const g = gpuNow()
  return !!g && !g.gl.isContextLost()
}

/** A mip level's raw channels as float texels, uploaded once per level. */
function levelTexture(g: Gpu, L: Level): WebGLTexture | null {
  const hit = g.levels.get(L.px)
  if (hit) return hit
  const { gl } = g
  const t = floatTexture(gl)
  if (!t) return null
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, L.w, L.h, 0, gl.RGBA, gl.FLOAT, L.px)
  g.levels.set(L.px, t)
  return t
}

/** The accumulation target, grown to at least w x h (float32 RGBA). */
function accumulator(g: Gpu, w: number, h: number): boolean {
  const { gl } = g
  if (!g.acc || g.accW < w || g.accH < h) {
    if (g.acc) gl.deleteTexture(g.acc)
    g.acc = floatTexture(gl)
    if (!g.acc) return false
    g.accW = Math.max(w, g.accW); g.accH = Math.max(h, g.accH)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, g.accW, g.accH, 0, gl.RGBA, gl.FLOAT, null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, g.fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, g.acc, 0)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return false
  }
  return true
}

function setQuad(gl: WebGL2RenderingContext, u: Prog['u'], name: string, p: Prepared, at: CanvasRegion): void {
  const q = p.q, tt = q.twoTone
  gl.uniform4f(u(`${name}.inv`), p.ia, p.ib, p.ic, p.id)
  gl.uniform2f(u(`${name}.rel`), at.x - q.m[4], at.y - q.m[5])
  gl.uniform2f(u(`${name}.wh`), q.w, q.h)
  gl.uniform2f(u(`${name}.flip`), q.flipX ? 1 : 0, q.flipY ? 1 : 0)
  gl.uniform3f(u(`${name}.tile`), q.tile?.[0] ?? 1, q.tile?.[1] ?? 1, q.tile ? 1 : 0)
  gl.uniform1f(u(`${name}.op`), p.op)
  gl.uniform4f(u(`${name}.tt0`), tt ? 1 : 0, tt?.max ?? 0, tt?.maxEdge ?? 0, tt?.min ?? 0)
  gl.uniform4f(u(`${name}.tt1`), tt?.minEdge ?? 0, tt?.cur ?? 0, tt?.edge ?? 0, 0)
  gl.uniform4f(u(`${name}.left`), tt?.left[0] ?? 0, tt?.left[1] ?? 0, tt?.left[2] ?? 0, tt?.left[3] ?? 0)
  gl.uniform4f(u(`${name}.right`), tt?.right[0] ?? 0, tt?.right[1] ?? 0, tt?.right[2] ?? 0, tt?.right[3] ?? 0)
}

/**
 * rasterizeLightGpu: the quads' and the extras' light over `at` at `k` (a W x H raster), encoded as
 * the CPU path's flat canvas holds it, into this module's canvas (W x H); null when the GPU path
 * cannot draw it (the caller paints on the CPU).
 */
export function rasterizeLightGpu(at: CanvasRegion, k: number, W: number, H: number, quads: readonly GpuLightQuad[], extra: readonly ShieldExtraLight[]): HTMLCanvasElement | null {
  const g = gpuNow()
  if (!g || g.gl.isContextLost()) return null
  // The light raster is all additive (`rasterizeLight`): no quad covers.
  if (!drawQuads(g, at, k, W, H, quads.map((x) => (x.cover ? { ...x, cover: false } : x)))) return null
  const { gl, canvas } = g
  gl.bindVertexArray(g.vao)
  gl.bindFramebuffer(gl.FRAMEBUFFER, g.fbo)
  gl.viewport(0, 0, W, H)
  gl.enable(gl.BLEND)
  gl.disable(gl.SCISSOR_TEST)
  if (extra.length) {
    const ep = g.extra
    gl.useProgram(ep.program)
    gl.uniform2f(ep.u('u_at'), at.x, at.y)
    gl.uniform1f(ep.u('u_k'), k)
    gl.uniform1i(ep.u('u_e'), 0)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, g.extraTex)
    for (const e of extra) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB32F, e.w, e.h, 0, gl.RGB, gl.FLOAT, e.rgb)
      gl.uniform4f(ep.u('u_eat'), e.at.x, e.at.y, e.at.w, e.at.h)
      gl.uniform2f(ep.u('u_es'), e.w / e.at.w, e.h / e.at.h)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
  }
  gl.disable(gl.BLEND)
  // The encode, into this module's canvas.
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  if (canvas.width !== W) canvas.width = W
  if (canvas.height !== H) canvas.height = H
  gl.viewport(0, 0, W, H)
  const en = g.encode
  gl.useProgram(en.program)
  gl.uniform1i(en.u('u_acc'), 0)
  gl.uniform1i(en.u('u_h'), H)
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, g.acc)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
  gl.bindVertexArray(null)
  return canvas
}

// The completed readback's staging array, reused across completions.
let readback = new Float32Array(0)

// The landing passes `landReadbacks` advances on every call, and the entries waiting for the
// animation frame after their fence was first seen signaled (one pending rAF marks them all).
let landPasses = 0
const frameWaiters: InFlight[] = []
let frameMarkScheduled = false

/**
 * readbackMayRead: whether an in-flight raster whose fence was first seen signaled on pass
 * `signaledPass` may have its buffer read on pass `tick` with `ready` set by the animation frame
 * after that pass (`queueFrameMark`). False on the pass that first saw the fence signaled, and
 * whenever the frame mark has not run: Chromium's `getBufferSubData` is a synchronous round trip to
 * the GPU process that answers only after every command queued before it (the whole 3D frame), so a
 * read on the pass the fence is first seen signaled stalls the main thread on the GPU queue (1.85 s
 * of it in 6 s, the Recharge fight profile, 2026-12-13); the documented non-blocking pattern polls
 * in one frame and reads in the next.
 */
export function readbackMayRead(signaledPass: number | null, ready: boolean, tick: number): boolean {
  return ready && signaledPass !== null && signaledPass < tick
}

/**
 * shouldStartReadback: whether `rasterizeQuadsGpu` starts a raster for `key` now: never for a key
 * whose result already landed for the slot (`current`), never for a key already in flight, and never
 * past `max` in flight for the slot. Together with the landed key check these keep a raster whose
 * inputs did not change from being redrawn or read again, and one in flight from being duplicated.
 */
export function shouldStartReadback(current: boolean, key: string, inFlightForSlot: readonly { key: string }[], max: number): boolean {
  return !current && !inFlightForSlot.some((f) => f.key === key) && inFlightForSlot.length < max
}

/**
 * queueFrameMark: `f` may be read from the animation frame after the one that first saw its fence
 * signaled: one pending rAF marks every waiter, so a raster costs at most one callback. Without
 * requestAnimationFrame (a context outside a page) the mark is immediate, and `readbackMayRead`'s
 * pass check still keeps the read off the pass that saw the fence.
 */
function queueFrameMark(f: InFlight): void {
  frameWaiters.push(f)
  if (frameMarkScheduled) return
  if (typeof requestAnimationFrame !== 'function') {
    for (const w of frameWaiters.splice(0)) w.ready = true
    return
  }
  frameMarkScheduled = true
  requestAnimationFrame(() => {
    frameMarkScheduled = false
    for (const w of frameWaiters.splice(0)) w.ready = true
  })
}

/** A composite (`rasterizeQuads`' shape): premultiplied linear `rgb` and coverage `alpha`, row-major. */
export interface QuadRaster { w: number; h: number; rgb: Float32Array; alpha: Float32Array }

/** The most rasters one slot may have in flight (the ring); past it, no new one starts until one lands. */
export const QUADS_IN_FLIGHT = 2

/**
 * A raster copied into a pixel-pack buffer on the GPU, waiting on its fence. `signaledPass`: the
 * `landReadbacks` pass that first saw its fence signaled (null until then); `ready`: set by the
 * animation frame after that pass (`queueFrameMark`), the frame whose paint may read the buffer.
 */
interface InFlight { slot: string; key: string; w: number; h: number; buf: WebGLBuffer; sync: WebGLSync; signaledPass: number | null; ready: boolean }

/**
 * landReadbacks: every in-flight raster whose fence has signaled, copied out of its buffer
 * (`getBufferSubData`) into the slot's newest result, oldest first. Never blocks: the fence is polled
 * with a zero timeout, and the buffer is read only on a pass after the one that first saw the fence
 * signaled and after an animation frame has marked it (`readbackMayRead`, `queueFrameMark`), so the
 * synchronous round trip never queues behind the frame's own GPU work.
 */
function landReadbacks(g: Gpu): void {
  const tick = ++landPasses
  const { gl } = g
  const left: InFlight[] = []
  for (const f of g.inFlight) {
    if (f.signaledPass === null) {
      const s = gl.clientWaitSync(f.sync, 0, 0)
      if (s === gl.TIMEOUT_EXPIRED) { left.push(f); continue }
      gl.deleteSync(f.sync)
      if (s === gl.WAIT_FAILED) { g.freeBufs.push(f.buf); continue }
      // First seen signaled: the state is latched, the sync is done. The read waits for a later pass
      // and an animation frame; this one must not queue its synchronous round trip behind the GPU.
      f.signaledPass = tick
      queueFrameMark(f)
      left.push(f)
      continue
    }
    if (!readbackMayRead(f.signaledPass, f.ready, tick)) { left.push(f); continue }
    const n = f.w * f.h * 4
    if (readback.length < n) readback = new Float32Array(n)
    const px = readback.subarray(0, n)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, f.buf)
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    g.freeBufs.push(f.buf)
    const rgb = new Float32Array(f.w * f.h * 3), alpha = new Float32Array(f.w * f.h)
    for (let i = 0, o = 0; i < f.w * f.h; i++, o += 4) {
      rgb[i * 3] = px[o]; rgb[i * 3 + 1] = px[o + 1]; rgb[i * 3 + 2] = px[o + 2]; alpha[i] = px[o + 3]
    }
    g.landed.set(f.slot, { key: f.key, r: { w: f.w, h: f.h, rgb, alpha } })
  }
  g.inFlight = left
}

/**
 * rasterizeQuadsGpu: `shieldLightPaint.rasterizeQuads` on the GPU, read back asynchronously: the
 * quads composited in order over `at` at `k` (a W x H raster, row-major, CPU row 0 first), `rgb`
 * premultiplied linear light and `alpha` the coverage, as float32. Each item's `cover` is the CPU
 * path's not-additive; the same program and blend as the light raster (an additive quad's a out is 0).
 *
 * The raster for `key` (the inputs' identity) is drawn and copied into a pixel-pack buffer with a
 * fence (`readPixels` into PIXEL_PACK_BUFFER, no wait); a later call takes it once the fence has
 * signaled and an animation frame after that (`landReadbacks`, `readbackMayRead`): reading on the
 * pass the fence is first seen signaled stalls, because Chromium's `getBufferSubData` answers only
 * after every command queued before it. A raster is never started for a key that landed or is in
 * flight (`shouldStartReadback`). Before, a synchronous float readPixels stalled the main thread on
 * the GPU queue at every frame of a recharge (7.6% self, frames 42-47 ms against 24.5-27, fable-fps
 * Live Fire). Answers the slot's newest landed raster of the same size, `behind` when it is not this
 * key's (one or two repaints old: the caller repaints until it is not), or null when none has landed
 * yet or the GPU path cannot draw (the caller rasterizes on the CPU, once).
 */
export function rasterizeQuadsGpu(slot: string, key: string, at: CanvasRegion, k: number, W: number, H: number, quads: readonly GpuLightQuad[]): { r: QuadRaster; behind: boolean } | null {
  const g = gpuNow()
  if (!g || g.gl.isContextLost()) return null
  landReadbacks(g)
  const have = g.landed.get(slot)
  const current = !!have && have.key === key && have.r.w === W && have.r.h === H
  const mine = g.inFlight.filter((f) => f.slot === slot)
  if (shouldStartReadback(current, key, mine, QUADS_IN_FLIGHT)) {
    if (!startReadback(g, slot, key, at, k, W, H, quads)) return null
  }
  if (!have || have.r.w !== W || have.r.h !== H) return null
  return { r: have.r, behind: !current }
}

/** startReadback: the raster drawn and copied into a free pixel-pack buffer behind a fence. False when it cannot. */
function startReadback(g: Gpu, slot: string, key: string, at: CanvasRegion, k: number, W: number, H: number, quads: readonly GpuLightQuad[]): boolean {
  if (!drawQuads(g, at, k, W, H, quads)) return false
  const { gl } = g
  const buf = g.freeBufs.pop() ?? gl.createBuffer()
  if (!buf) return false
  const bytes = W * H * 16
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf)
  if ((g.bufBytes.get(buf) ?? 0) < bytes) { gl.bufferData(gl.PIXEL_PACK_BUFFER, bytes, gl.STREAM_READ); g.bufBytes.set(buf, bytes) }
  gl.bindFramebuffer(gl.FRAMEBUFFER, g.fbo)
  gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, 0)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
  // No gl.getError() here: it is a synchronous GPU round trip (0.4 to 0.9 ms a frame, profiled
  // 2026-12-05); a fence that was not made is the failure this checks.
  if (!sync) { g.freeBufs.push(buf); return false }
  // A fence signals only once its commands reach the GPU.
  gl.flush()
  g.inFlight.push({ slot, key, w: W, h: H, buf, sync, signaledPass: null, ready: false })
  return true
}

/**
 * drawQuads: the accumulation target (W x H of it) cleared and every quad drawn into it in order,
 * blended ONE, ONE_MINUS_SRC_ALPHA (`rasterizeQuads`' premultiplied blend; an additive quad's a out
 * is 0, so it adds). Leaves the target bound with blending on. False when it cannot draw.
 */
function drawQuads(g: Gpu, at: CanvasRegion, k: number, W: number, H: number, quads: readonly GpuLightQuad[]): boolean {
  if (quads.some((x) => (x.clips?.length ?? 0) > GPU_MAX_CLIPS)) return false
  const { gl } = g
  if (!accumulator(g, W, H)) return false
  gl.bindVertexArray(g.vao)
  gl.bindFramebuffer(gl.FRAMEBUFFER, g.fbo)
  gl.viewport(0, 0, W, H)
  gl.disable(gl.SCISSOR_TEST)
  gl.clearColor(0, 0, 0, 0)
  gl.clear(gl.COLOR_BUFFER_BIT)
  gl.enable(gl.BLEND)
  gl.blendEquation(gl.FUNC_ADD)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  gl.enable(gl.SCISSOR_TEST)
  const qp = g.quad
  gl.useProgram(qp.program)
  gl.uniform1f(qp.u('u_k'), k)
  gl.uniform1i(qp.u('u_tex'), 0)
  for (let i = 0; i < GPU_MAX_CLIPS; i++) gl.uniform1i(qp.u(`u_t${i}`), i + 1)
  for (const item of quads) {
    const tex = levelTexture(g, item.p.L)
    if (!tex) return false
    setQuad(gl, qp.u, 'u_q', item.p, at)
    gl.uniform3f(qp.u('u_tint'), item.p.q.tint[0], item.p.q.tint[1], item.p.q.tint[2])
    gl.uniform1f(qp.u('u_cover'), item.cover ? 1 : 0)
    const clips = item.clips ?? []
    gl.uniform1i(qp.u('u_nclip'), item.clips ? clips.length : 0)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, tex)
    for (let i = 0; i < GPU_MAX_CLIPS; i++) {
      const c = clips[i]
      const ct = c ? levelTexture(g, c.L) : tex
      if (!ct) return false
      if (c) setQuad(gl, qp.u, `u_c${i}`, c, at)
      gl.activeTexture(gl.TEXTURE1 + i)
      gl.bindTexture(gl.TEXTURE_2D, ct)
    }
    gl.scissor(item.xs, item.ys, item.xe - item.xs, item.ye - item.ys)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }
  gl.disable(gl.SCISSOR_TEST)
  return true
}

/**
 * warmShieldLightGpu: makes the context and its three programs and draws them once (a small quad,
 * a cmask and an extra), so the first shield paint after ready links nothing. Answers its canvas
 * (for the caller to warp once too), or null when the GPU path is off.
 */
export function warmShieldLightGpu(unitPx?: number): HTMLCanvasElement | null {
  const g = gpuNow()
  if (!g) return null
  // The float target at the largest region a paint can ask for (`lightRegionOf` clamps the quads to
  // -200..4040 x -400..2160 canvas units) at this view's scale, so the first break allocates nothing
  // (pkg84-sg: its first paint was 22 ms, the allocation and its completeness check part of it).
  if (unitPx && unitPx > 0) {
    const k = Math.min(SHIELD_LIGHT_TARGET_MAX_K, Math.max(0.05, unitPx))
    accumulator(g, Math.ceil(4240 * k) + 1, Math.ceil(2560 * k) + 1)
  }
  const L: Level = { w: 2, h: 2, px: new Float32Array(16).fill(1) }
  const q = { bitmap: 'warm', m: [1, 0, 0, 1, 0, 0], w: 4, h: 4, flipX: false, flipY: false, tint: [1, 1, 1], opacity: 1 } as unknown as ShieldLightQuad
  const p: Prepared = { q, L, ia: 1, ib: 0, ic: 0, id: 1, op: 1 }
  const at = { x: 0, y: 0, w: 4, h: 4 }
  const extra: ShieldExtraLight = { at, w: 1, h: 1, rgb: new Float32Array(3) }
  // The bar's composite (a covering quad, its pixel-pack copy and fence) once too.
  rasterizeQuadsGpu('warm', 'warm', at, 1, 4, 4, [{ p, clips: [p], xs: 0, xe: 4, ys: 0, ye: 4, cover: true }])
  return rasterizeLightGpu(at, 1, 4, 4, [{ p, clips: [p], xs: 0, xe: 4, ys: 0, ye: 4 }], [extra])
}
