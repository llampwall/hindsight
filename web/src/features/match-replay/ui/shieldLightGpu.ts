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
 * drawn and copied into a pixel-pack buffer behind a fence; the fences are polled (zero timeout) on
 * every composite call, and the buffers are read only at the next animation frame's start, in
 * `landShieldReadbacks`, which `ReplayScene3d.render` calls before the scene queues its draws:
 * Chromium's `getBufferSubData` is a synchronous round trip that answers only after every command
 * queued before it, so a read inside the HUD's paint (after the 3D frame's draws) stalls the main
 * thread on the whole frame's GPU work (never a blocking readPixels).
 */
import type { ShieldLightQuad } from '../model/shieldScreen'
import type { CanvasRegion } from './hudWarpPaint'
import type { Level, Prepared, ShieldExtraLight } from './shieldLightPaint'
import { noteGpuRead } from '../scene3d/gpuReads3d'
import { SHIELD_BLOOM_AMBIENT, SHIELD_BLOOM_BLUR, SHIELD_BLOOM_HIGHLIGHT, SHIELD_BLOOM_LAYERS, SHIELD_BLOOM_THRESHOLD } from '../model/shieldBloom'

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

const glf = (n: number) => (Number.isInteger(n) ? n.toFixed(1) : String(n))
const SRGB_GLSL = `
float lin1(float c) { return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4); }
float enc1(float c) { return c <= 0.0031308 ? 12.92 * c : 1.055 * pow(c, 1.0 / 2.4) - 0.055; }
`

/**
 * The bloom's source curve (`shieldScreenPaint.bloomOf`'s BLOOM_LUT, without its 8-bit rounding) on
 * the straight bytes of the bloom source (uploaded unpremultiplied, as `getImageData` reads them),
 * kept premultiplied as the canvas stores the LUT's output: e = srgb(source(linear(c))) x a, into a
 * target `u_pad` texels larger on every side. Canvas row r is target row r throughout the bloom.
 */
export const BLOOM_CURVE_FRAGMENT = `${HEAD}${SRGB_GLSL}
uniform sampler2D u_src;
uniform int u_pad;
float curve(float v) { float c = lin1(v); return enc1(min(1.0, ${glf(SHIELD_BLOOM_AMBIENT)} * c + ${glf(SHIELD_BLOOM_HIGHLIGHT)} * max(0.0, c - ${glf(SHIELD_BLOOM_THRESHOLD)}))); }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) - ivec2(u_pad);
  ivec2 sz = textureSize(u_src, 0);
  if (p.x < 0 || p.y < 0 || p.x >= sz.x || p.y >= sz.y) { o = vec4(0.0); return; }
  vec4 s = texelFetch(u_src, p, 0);
  o = s.a > 0.0 ? vec4(vec3(curve(s.r), curve(s.g), curve(s.b)) * s.a, s.a) : vec4(0.0);
}
`

/**
 * One direction of a layer's blur: a normalized Gaussian of standard deviation `u_sd` texels out to
 * 3 sd (the CPU stand-in, `blurByScale`, aims at this Gaussian by shrinking and upscaling), times
 * `u_w` (the layer's weight times the intensity, the canvas path's globalAlpha). Outside the target
 * is transparent, as the canvas path's padding.
 */
export const BLOOM_BLUR_FRAGMENT = `${HEAD}
uniform sampler2D u_in;
uniform ivec2 u_dir;
uniform float u_sd;
uniform float u_w;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 sz = textureSize(u_in, 0);
  int r = int(ceil(3.0 * u_sd));
  float inv = -0.5 / (u_sd * u_sd);
  vec3 sum = vec3(0.0);
  float wsum = 0.0;
  for (int i = 0; i < 2048; i++) {
    if (i > 2 * r) break;
    int j = i - r;
    float w = exp(float(j * j) * inv);
    wsum += w;
    ivec2 q = p + u_dir * j;
    if (q.x >= 0 && q.y >= 0 && q.x < sz.x && q.y < sz.y) sum += texelFetch(u_in, q, 0).rgb * w;
  }
  o = vec4(sum * (u_w / wsum), 0.0);
}
`

/** The layers' sum saturated as 'lighter' saturates, decoded to linear light (`linearLightOf`). */
export const BLOOM_OUT_FRAGMENT = `${HEAD}${SRGB_GLSL}
uniform sampler2D u_sum;
void main() {
  vec3 e = min(texelFetch(u_sum, ivec2(gl_FragCoord.xy), 0).rgb, vec3(1.0));
  o = vec4(lin1(e.r), lin1(e.g), lin1(e.b), 0.0);
}
`

interface Prog { program: WebGLProgram; u: (name: string) => WebGLUniformLocation | null }

/** The bloom's programs, its own framebuffer, the source texture and four float targets (curve, one direction, sum, out). */
interface Bloom { curve: Prog; blur: Prog; out: Prog; fbo: WebGLFramebuffer; src: WebGLTexture; t: WebGLTexture[]; w: number; h: number; key: unknown; keyS: string }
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
  /** The bloom (`bloomLightGpu`), made at its first call (the warm-up); null when it cannot run. */
  bloom?: Bloom | null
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
      // A bloom drawn here already (`bloomLightGpu`) is bound as it is; any other extra is uploaded.
      if (e.tex) gl.bindTexture(gl.TEXTURE_2D, e.tex)
      else {
        gl.bindTexture(gl.TEXTURE_2D, g.extraTex)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB32F, e.w, e.h, 0, gl.RGB, gl.FLOAT, e.rgb)
      }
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

// The landing passes `landShieldReadbacks` advances on: one per animation frame, at the frame's
// start, before the 3D scene queues its draws.
let landPasses = 0

/**
 * readbackMayRead: whether an in-flight raster whose fence was first seen signaled on pass
 * `signaledPass` (stamped by `pollFences` with the last frame's landing pass) may have its buffer
 * read on pass `tick`. False on the pass that first saw the fence signaled: the read waits for the
 * next frame's start, `landShieldReadbacks`. Chromium's `getBufferSubData` is a synchronous round
 * trip to the GPU process that answers only after every command queued before it (the whole 3D
 * frame), so a read after the frame's draws stalls the main thread on the GPU queue (1.85 s of it
 * in 6 s, the Recharge fight profile, 2026-12-13); at the frame's start nothing of this frame is
 * queued in the GPU process yet, and the previous frame's work has run.
 */
export function readbackMayRead(signaledPass: number | null, tick: number): boolean {
  return signaledPass !== null && signaledPass < tick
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

/** A composite (`rasterizeQuads`' shape): premultiplied linear `rgb` and coverage `alpha`, row-major. */
export interface QuadRaster { w: number; h: number; rgb: Float32Array; alpha: Float32Array }

/** The most rasters one slot may have in flight (the ring); past it, no new one starts until one lands. */
export const QUADS_IN_FLIGHT = 2

/**
 * A raster copied into a pixel-pack buffer on the GPU, waiting on its fence. `signaledPass`: the
 * landing pass number (`landPasses`) stamped when `pollFences` first saw its fence signaled (null
 * until then); `landShieldReadbacks` reads the buffer on a pass after that (`readbackMayRead`).
 */
interface InFlight { slot: string; key: string; w: number; h: number; buf: WebGLBuffer; sync: WebGLSync; signaledPass: number | null }

/**
 * pollFences: every in-flight raster whose fence has signaled, latched: the fence is polled with a
 * zero timeout (`clientWaitSync`, which Chromium answers on the client: no round trip) and a
 * signaled fence stamps `signaledPass` with the last frame's landing pass. The buffer itself is
 * never read here: the read runs at the next frame's start (`landShieldReadbacks`), before the
 * scene queues its draws, so the synchronous round trip never queues behind the frame's GPU work.
 * A fence that failed (`WAIT_FAILED`: the context was lost or the commands never ran) frees its
 * buffer and drops the entry; the slot then answers an older raster or none, and the caller
 * repaints (the CPU path).
 */
function pollFences(g: Gpu): void {
  const { gl } = g
  const inFlight = g.inFlight
  let write = 0
  for (let read = 0; read < inFlight.length; read++) {
    const f = inFlight[read]
    if (f.signaledPass !== null) { inFlight[write++] = f; continue }
    const t0 = performance.now()
    const s = gl.clientWaitSync(f.sync, 0, 0)
    noteGpuRead('shield light', 'clientWaitSync', t0, performance.now())
    if (s === gl.TIMEOUT_EXPIRED) { inFlight[write++] = f; continue }
    gl.deleteSync(f.sync)
    if (s === gl.WAIT_FAILED) { g.freeBufs.push(f.buf); continue }
    // First seen signaled: the state is latched, the sync is done. The read waits for the next
    // frame's start; this paint must not queue its synchronous round trip behind the GPU.
    f.signaledPass = landPasses
    inFlight[write++] = f
  }
  inFlight.length = write
}

/**
 * landShieldReadbacks: the readbacks' landing, called at the top of the 3D view's frame
 * (`ReplayScene3d.render`), before any draw of this frame is queued in the GPU process: every
 * in-flight raster whose fence was signaled on an earlier pass (`readbackMayRead`) is copied out of
 * its buffer (`getBufferSubData`, the only read) into the slot's newest result, oldest first. Never
 * blocks: the fences were polled with a zero timeout on earlier passes (`pollFences`). The read runs
 * here because `getBufferSubData` answers only after every command queued before it: inside the
 * HUD's paint (after the scene's render for the frame) it waits on the whole frame's GPU draws; at
 * the frame's start it waits only on the previous frame's, already run.
 */
export function landShieldReadbacks(): void {
  const g = gpu
  if (!g || g.gl.isContextLost()) return
  const tick = ++landPasses
  const { gl } = g
  const inFlight = g.inFlight
  let write = 0
  for (let read = 0; read < inFlight.length; read++) {
    const f = inFlight[read]
    if (!readbackMayRead(f.signaledPass, tick)) { inFlight[write++] = f; continue }
    const n = f.w * f.h * 4
    if (readback.length < n) readback = new Float32Array(n)
    const px = readback.subarray(0, n)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, f.buf)
    const t0 = performance.now()
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px)
    noteGpuRead('shield light', 'getBufferSubData', t0, performance.now())
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    g.freeBufs.push(f.buf)
    const rgb = new Float32Array(f.w * f.h * 3), alpha = new Float32Array(f.w * f.h)
    for (let i = 0, o = 0; i < f.w * f.h; i++, o += 4) {
      rgb[i * 3] = px[o]; rgb[i * 3 + 1] = px[o + 1]; rgb[i * 3 + 2] = px[o + 2]; alpha[i] = px[o + 3]
    }
    g.landed.set(f.slot, { key: f.key, r: { w: f.w, h: f.h, rgb, alpha } })
  }
  inFlight.length = write
}

/**
 * rasterizeQuadsGpu: `shieldLightPaint.rasterizeQuads` on the GPU, read back asynchronously: the
 * quads composited in order over `at` at `k` (a W x H raster, row-major, CPU row 0 first), `rgb`
 * premultiplied linear light and `alpha` the coverage, as float32. Each item's `cover` is the CPU
 * path's not-additive; the same program and blend as the light raster (an additive quad's a out is 0).
 *
 * This call never reads a buffer: it polls the in-flight rasters' fences (`pollFences`), takes the
 * slot's newest landed result and starts new rasters. The buffers are read at the frame's start, in
 * `landShieldReadbacks` (`readbackMayRead`): Chromium's `getBufferSubData` answers only after every
 * command queued before it, so a read inside this paint (the HUD's, after the scene's render for
 * the frame) queues behind the whole frame of GPU draws. A raster is never started for a key that
 * landed or is in flight (`shouldStartReadback`). Before, a synchronous float readPixels stalled the
 * main thread on the GPU queue at every frame of a recharge (7.6% self, frames 42-47 ms against
 * 24.5-27, fable-fps Live Fire). Answers the slot's newest landed raster of the same size, `behind`
 * when it is not this key's (one or two repaints old: the caller repaints until it is not), or null
 * when none has landed yet or the GPU path cannot draw (the caller rasterizes on the CPU, once).
 */
export function rasterizeQuadsGpu(slot: string, key: string, at: CanvasRegion, k: number, W: number, H: number, quads: readonly GpuLightQuad[]): { r: QuadRaster; behind: boolean } | null {
  const g = gpuNow()
  if (!g || g.gl.isContextLost()) return null
  pollFences(g)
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
  g.inFlight.push({ slot, key, w: W, h: H, buf, sync, signaledPass: null })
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

function bloomNow(g: Gpu): Bloom | null {
  if (g.bloom !== undefined) return g.bloom
  g.bloom = null
  const { gl } = g
  const curve = program(gl, BLOOM_CURVE_FRAGMENT), blur = program(gl, BLOOM_BLUR_FRAGMENT), out = program(gl, BLOOM_OUT_FRAGMENT)
  const fbo = gl.createFramebuffer(), src = floatTexture(gl)
  const t = [floatTexture(gl), floatTexture(gl), floatTexture(gl), floatTexture(gl)]
  if (!curve || !blur || !out || !fbo || !src || t.some((x) => !x)) return null
  g.bloom = { curve, blur, out, fbo, src, t: t as WebGLTexture[], w: 0, h: 0, key: null, keyS: '' }
  return g.bloom
}

const attach = (gl: WebGL2RenderingContext, fbo: WebGLFramebuffer, tex: WebGLTexture) => {
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
}

/** A bloom on the shield GPU context: its linear light, `w` x `h` texels, canvas row r at texel row r. */
export interface BloomGpu { tex: WebGLTexture; w: number; h: number }

/**
 * bloomLightGpu: `shieldScreenPaint.bloomOf` plus `linearLightOf` on this module's context (the
 * the default path, FRAME-RATE.md section 10 "UI Bloom"): the source canvas (`source`, called
 * only when the bloom is drawn again) through the curve, blurred at each layer's size (`unitPx`
 * pixels a quad unit), the layers summed with min(1, intensity x weight) and saturated, decoded to
 * linear light, into a float texture `pad` pixels larger than the source on every side. The
 * extra-light pass binds it (`ShieldExtraLight.tex`), so nothing is read back or uploaded but the
 * source. Kept while `key` (the bar's frame) and `keyS` (the intensity, density, pad) hold. Null
 * where it cannot run (the caller blooms on the CPU).
 */
export function bloomLightGpu(source: () => HTMLCanvasElement | null, pad: number, unitPx: number, intensity: number, key: object, keyS: string): BloomGpu | null {
  const g = gpuNow()
  if (!g || g.gl.isContextLost()) return null
  const b = bloomNow(g)
  if (!b) return null
  if (b.w && b.key === key && b.keyS === keyS) return { tex: b.t[3], w: b.w, h: b.h }
  const src = source()
  if (!src || !src.width || !src.height) return null
  const { gl } = g
  const W = src.width + 2 * pad, H = src.height + 2 * pad
  if (b.w !== W || b.h !== H) {
    for (const t of b.t) { gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, W, H, 0, gl.RGBA, gl.FLOAT, null) }
    attach(gl, b.fbo, b.t[0])
    // Only at a size change (a view resize), never per paint.
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) { gl.bindFramebuffer(gl.FRAMEBUFFER, null); b.w = 0; return null }
    b.w = W; b.h = H
  }
  b.key = null
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, b.src)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src)
  gl.bindVertexArray(g.vao)
  gl.viewport(0, 0, W, H)
  gl.disable(gl.SCISSOR_TEST)
  gl.disable(gl.BLEND)
  // The curve, into t0.
  attach(gl, b.fbo, b.t[0])
  gl.useProgram(b.curve.program)
  gl.uniform1i(b.curve.u('u_src'), 0)
  gl.uniform1i(b.curve.u('u_pad'), pad)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
  // Each layer: across into t1, then down, added into the sum (t2).
  attach(gl, b.fbo, b.t[2])
  gl.clearColor(0, 0, 0, 0)
  gl.clear(gl.COLOR_BUFFER_BIT)
  gl.useProgram(b.blur.program)
  gl.uniform1i(b.blur.u('u_in'), 0)
  gl.blendEquation(gl.FUNC_ADD)
  gl.blendFunc(gl.ONE, gl.ONE)
  SHIELD_BLOOM_BLUR.forEach((sd, i) => {
    gl.uniform1f(b.blur.u('u_sd'), Math.max(0.5, sd * unitPx))
    attach(gl, b.fbo, b.t[1])
    gl.disable(gl.BLEND)
    gl.uniform2i(b.blur.u('u_dir'), 1, 0)
    gl.uniform1f(b.blur.u('u_w'), 1)
    gl.bindTexture(gl.TEXTURE_2D, b.t[0])
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    attach(gl, b.fbo, b.t[2])
    gl.enable(gl.BLEND)
    gl.uniform2i(b.blur.u('u_dir'), 0, 1)
    gl.uniform1f(b.blur.u('u_w'), Math.min(1, intensity * SHIELD_BLOOM_LAYERS[i]))
    gl.bindTexture(gl.TEXTURE_2D, b.t[1])
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  })
  gl.disable(gl.BLEND)
  // The rest of this context blends premultiplied (`drawQuads` sets it too; restored for any reader).
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  // Saturate and decode, into t3.
  attach(gl, b.fbo, b.t[3])
  gl.useProgram(b.out.program)
  gl.uniform1i(b.out.u('u_sum'), 0)
  gl.bindTexture(gl.TEXTURE_2D, b.t[2])
  gl.drawArrays(gl.TRIANGLES, 0, 3)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  gl.bindVertexArray(null)
  b.key = key; b.keyS = keyS
  return { tex: b.t[3], w: W, h: H }
}

/**
 * extraRgbGpu: an extra drawn on this context (`tex`) read back as RGB linear light, row-major, for
 * the CPU raster (a fallback paint or the gate's compare); null when it cannot be read.
 */
export function extraRgbGpu(e: ShieldExtraLight): Float32Array | null {
  const g = gpuNow()
  const b = g?.bloom
  if (!g || !b || !e.tex || g.gl.isContextLost()) return null
  const { gl } = g
  attach(gl, b.fbo, e.tex)
  const px = new Float32Array(e.w * e.h * 4)
  gl.readPixels(0, 0, e.w, e.h, gl.RGBA, gl.FLOAT, px)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  const out = new Float32Array(e.w * e.h * 3)
  for (let i = 0, o = 0; i < px.length; i += 4, o += 3) { out[o] = px[i]; out[o + 1] = px[i + 1]; out[o + 2] = px[i + 2] }
  return out
}

/**
 * warmShieldLightGpu: makes the context and its programs (the bloom's too) and draws them once (a
 * small quad, a cmask, a bloom and both kinds of extra), so the first shield paint after ready links
 * nothing. Answers its canvas (for the caller to warp once too), or null when the GPU path is off.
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
  const extra: ShieldExtraLight[] = [{ at, w: 1, h: 1, rgb: new Float32Array(3) }]
  // The bar's composite (a covering quad, its pixel-pack copy and fence) once too.
  rasterizeQuadsGpu('warm', 'warm', at, 1, 4, 4, [{ p, clips: [p], xs: 0, xe: 4, ys: 0, ye: 4, cover: true }])
  // The bloom's programs, drawn on a small source; its texture as the second extra.
  if (typeof document !== 'undefined') {
    const src = document.createElement('canvas')
    src.width = 8; src.height = 4
    const c = src.getContext('2d')
    if (c) { c.fillStyle = '#4cf'; c.fillRect(0, 0, 8, 4) }
    const bloom = bloomLightGpu(() => src, 2, 0.1, 0.8, src, 'warm')
    if (bloom) extra.push({ at, w: bloom.w, h: bloom.h, rgb: new Float32Array(0), tex: bloom.tex })
  }
  return rasterizeLightGpu(at, 1, 4, 4, [{ p, clips: [p], xs: 0, xe: 4, ys: 0, ye: 4 }], extra)
}
