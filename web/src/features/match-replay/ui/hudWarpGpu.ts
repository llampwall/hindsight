// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * hudWarpGpu.ts — the HUD warp (`model/hudWarp`) drawn on the GPU, as the game draws it.
 *
 * The flat layer (a 2D canvas) is uploaded as a texture with a one-texel transparent border, the
 * region's grid (`warpBox`: the same cells and triangles as the CPU lookup) is drawn as a mesh
 * whose vertices go through the warp in the vertex program (`HUD_WARP_VERTEX`, the GLSL twin of
 * `warpNdc` / `warpCanvasToView`), and the fragment program samples the texture bilinearly. The
 * texture is uploaded premultiplied, so the bilinear blend is on premultiplied values as in the
 * CPU reference (`resampleWarped`): a transparent neighbor adds no dark fringe, and the border
 * fades the layer's outer half texel exactly as the CPU path's padded buffer does. No
 * antialiasing and no blending: each output pixel whose center is inside a triangle takes one
 * sample, as the CPU lookup does. The output box and its density `q` are the CPU path's, and the
 * result goes onto the view with the same drawImage, so the picture is the CPU path's.
 *
 * The context is this module's own (one hidden canvas, outside the three.js renderer). Its one
 * program is compiled and drawn once at load by `warmHudWarpGpu` (called from the HUD warm-up,
 * `hudWarm.warmSightScreens`), so no HUD paint after ready links a program. When WebGL is not
 * available, `paintWarpedGpu` answers false and the caller uses the CPU path.
 */
import { HUD_CANVAS_H, HUD_CANVAS_W, type HudWarp } from '../model/hudWarp'
import { warpBox, type CanvasRegion, type WarpBox } from './hudWarpPaint'

const f = (n: number) => n.toFixed(1)

/** The vertex program: a grid place `a_uv` (0..1 across the region) through the warp, to the output box. */
export const HUD_WARP_VERTEX = `
attribute vec2 a_uv;
uniform vec4 u_region; // x, y, w, h of the region (canvas units)
uniform vec3 u_scale;
uniform vec3 u_center;
uniform vec3 u_offset;
uniform vec4 u_view;   // view w, h (CSS px), dpr, q
uniform vec4 u_box;    // x0, y0 (device px), w, h (output px)
uniform vec4 u_tex;    // texcoord scale x, y, offset x, y
varying vec2 v_st;
vec2 warpNdc(vec2 p) {
  vec3 d = normalize(vec3(p.x / u_scale.x, p.y / u_scale.y, 1.0 / u_scale.z));
  float dc = dot(d, u_center);
  float disc = dc * dc - dot(u_center, u_center) + 1.0;
  if (!(disc > 0.0)) return p;
  float t = dc + sqrt(disc);
  float pz = t * d.z - u_offset.z;
  return (t * d.xy - u_offset.xy) / pz;
}
void main() {
  vec2 c = u_region.xy + u_region.zw * a_uv;
  vec2 n = warpNdc(vec2(2.0 * c.x / ${f(HUD_CANVAS_W)} - 1.0, 1.0 - 2.0 * c.y / ${f(HUD_CANVAS_H)}));
  float s = u_view.y / ${f(HUD_CANVAS_H)};
  vec2 view = vec2(u_view.x * 0.5 + n.x * ${f(HUD_CANVAS_W / 2)} * s, u_view.y * 0.5 - n.y * ${f(HUD_CANVAS_H / 2)} * s);
  vec2 px = (view * u_view.z - u_box.xy) * u_view.w;
  gl_Position = vec4(px.x / u_box.z * 2.0 - 1.0, 1.0 - px.y / u_box.w * 2.0, 0.0, 1.0);
  v_st = u_tex.zw + a_uv * u_tex.xy;
}
`

/** The fragment program: one bilinear sample of the premultiplied flat layer. */
export const HUD_WARP_FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D u_src;
varying vec2 v_st;
void main() { gl_FragColor = texture2D(u_src, v_st); }
`

const fr = Math.fround

/**
 * warpVertexTwin: `HUD_WARP_VERTEX`'s output for one grid place, evaluated in JS in float32 step
 * by step as the program does: the output pixel (x right, y down, in the box's `w` x `h`) and the
 * texcoord. Used by the tests to hold the program to `warpCanvasToView` and the CPU lookup.
 */
export function warpVertexTwin(warp: HudWarp, at: CanvasRegion, u: number, v: number, viewW: number, viewH: number, dpr: number, box: Pick<WarpBox, 'x0' | 'y0' | 'q'>, tex: readonly [number, number, number, number]): { px: number; py: number; s: number; t: number } {
  const cx = fr(at.x + fr(at.w * u)), cy = fr(at.y + fr(at.h * v))
  let x = fr(fr(fr(2 * cx) / HUD_CANVAS_W) - 1), y = fr(1 - fr(fr(2 * cy) / HUD_CANVAS_H))
  let dx = fr(x / warp.scale[0]), dy = fr(y / warp.scale[1]), dz = fr(1 / warp.scale[2])
  const len = fr(Math.sqrt(fr(fr(fr(dx * dx) + fr(dy * dy)) + fr(dz * dz))))
  dx = fr(dx / len); dy = fr(dy / len); dz = fr(dz / len)
  const [kx, ky, kz] = warp.center
  const dc = fr(fr(fr(dx * kx) + fr(dy * ky)) + fr(dz * kz))
  const disc = fr(fr(fr(dc * dc) - fr(fr(fr(kx * kx) + fr(ky * ky)) + fr(kz * kz))) + 1)
  if (disc > 0) {
    const t = fr(dc + fr(Math.sqrt(disc)))
    const pz = fr(fr(t * dz) - warp.offset[2])
    x = fr(fr(fr(t * dx) - warp.offset[0]) / pz); y = fr(fr(fr(t * dy) - warp.offset[1]) / pz)
  }
  const s = fr(viewH / HUD_CANVAS_H)
  const vx = fr(fr(viewW * 0.5) + fr(fr(x * (HUD_CANVAS_W / 2)) * s)), vy = fr(fr(viewH * 0.5) - fr(fr(y * (HUD_CANVAS_H / 2)) * s))
  return {
    px: fr(fr(fr(vx * dpr) - box.x0) * box.q), py: fr(fr(fr(vy * dpr) - box.y0) * box.q),
    s: fr(tex[2] + fr(u * tex[0])), t: fr(tex[3] + fr(v * tex[1])),
  }
}

/**
 * warpTexcoords: the texcoord scale and offset for a flat layer `sw` x `sh` covering `at`, on a
 * texture with a one-texel border ((sw + 2) x (sh + 2), the layer at 1, 1). The layer's pixel
 * place (u * sw, v * at.h * k), k = sw / at.w as the CPU lookup counts it, lands on texel place
 * + 1 (the border), so the bilinear tap reads the same four texels with the same fractions.
 */
export function warpTexcoords(at: CanvasRegion, sw: number, sh: number): [number, number, number, number] {
  const k = sw / at.w
  return [sw / (sw + 2), (at.h * k) / (sh + 2), 1 / (sw + 2), 1 / (sh + 2)]
}

/** warpMeshIndices: the grid's triangles, as the CPU lookup cuts each cell. */
export function warpMeshIndices(cols: number, rows: number): Uint32Array {
  const out = new Uint32Array(cols * rows * 6)
  for (let j = 0, o = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const p = j * (cols + 1) + i
      out[o++] = p; out[o++] = p + 1; out[o++] = p + cols + 2
      out[o++] = p; out[o++] = p + cols + 2; out[o++] = p + cols + 1
    }
  }
  return out
}

/** warpMeshPlaces: each grid vertex's place `a_uv` (i / cols, j / rows). */
export function warpMeshPlaces(cols: number, rows: number): Float32Array {
  const out = new Float32Array((cols + 1) * (rows + 1) * 2)
  for (let j = 0, o = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) { out[o++] = i / cols; out[o++] = j / rows }
  return out
}

interface Gpu {
  canvas: HTMLCanvasElement
  gl: WebGLRenderingContext
  program: WebGLProgram
  loc: Record<'region' | 'scale' | 'center' | 'offset' | 'view' | 'box' | 'tex' | 'src', WebGLUniformLocation | null>
  aUv: number
  meshes: Map<string, { places: WebGLBuffer; indices: WebGLBuffer; count: number; type: number }>
  textures: Map<string, WebGLTexture>
}

let gpu: Gpu | null | undefined
const boxes = new Map<string, WarpBox>()

function compile(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type)
  if (!sh) return null
  gl.shaderSource(sh, src)
  gl.compileShader(sh)
  return sh
}

/** The module's context and program, made at the first call (the warm-up); null without WebGL. */
function gpuNow(): Gpu | null {
  if (gpu !== undefined) return gpu
  gpu = null
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false }) as WebGLRenderingContext | null
  if (!gl) return null
  const vs = compile(gl, gl.VERTEX_SHADER, HUD_WARP_VERTEX), fs = compile(gl, gl.FRAGMENT_SHADER, HUD_WARP_FRAGMENT)
  const program = gl.createProgram()
  if (!vs || !fs || !program) return null
  gl.attachShader(program, vs); gl.attachShader(program, fs)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('HUD warp: GPU program did not link, CPU path used', gl.getProgramInfoLog(program), gl.getShaderInfoLog(vs), gl.getShaderInfoLog(fs))
    return null
  }
  gl.useProgram(program)
  const u = (n: string) => gl.getUniformLocation(program, n)
  const loc = { region: u('u_region'), scale: u('u_scale'), center: u('u_center'), offset: u('u_offset'), view: u('u_view'), box: u('u_box'), tex: u('u_tex'), src: u('u_src') }
  gl.uniform1i(loc.src, 0)
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
  gl.getExtension('OES_element_index_uint')
  canvas.addEventListener('webglcontextlost', () => { gpu = null })
  gpu = { canvas, gl, program, loc, aUv: gl.getAttribLocation(program, 'a_uv'), meshes: new Map(), textures: new Map() }
  return gpu
}

function meshOf(g: Gpu, cols: number, rows: number) {
  const key = `${cols}x${rows}`
  let m = g.meshes.get(key)
  if (m) return m
  const { gl } = g
  const uint = !!gl.getExtension('OES_element_index_uint')
  const all = warpMeshIndices(cols, rows)
  if (!uint && (cols + 1) * (rows + 1) > 65535) return null
  const places = gl.createBuffer(), indices = gl.createBuffer()
  if (!places || !indices) return null
  gl.bindBuffer(gl.ARRAY_BUFFER, places)
  gl.bufferData(gl.ARRAY_BUFFER, warpMeshPlaces(cols, rows), gl.STATIC_DRAW)
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices)
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, uint ? all : Uint16Array.from(all), gl.STATIC_DRAW)
  m = { places, indices, count: all.length, type: uint ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT }
  if (g.meshes.size > 16) g.meshes.clear()
  g.meshes.set(key, m)
  return m
}

/** The texture for a flat layer `sw` x `sh`: (sw + 2) x (sh + 2), its border left transparent. */
function textureOf(g: Gpu, sw: number, sh: number): WebGLTexture | null {
  const key = `${sw}x${sh}`
  let tex = g.textures.get(key)
  const { gl } = g
  if (!tex) {
    tex = gl.createTexture() ?? undefined
    if (!tex) return null
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, sw + 2, sh + 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    if (g.textures.size >= 6) { for (const t of g.textures.values()) gl.deleteTexture(t); g.textures.clear() }
    g.textures.set(key, tex)
  }
  gl.bindTexture(gl.TEXTURE_2D, tex)
  return tex
}

function boxOf(at: CanvasRegion, warp: HudWarp, viewW: number, viewH: number, dpr: number): WarpBox | null {
  const key = `${warp.name}|${at.x},${at.y},${at.w},${at.h}|${viewW}x${viewH}@${dpr}`
  const hit = boxes.get(key)
  if (hit) return hit
  const box = warpBox(at, warp, viewW, viewH, dpr)
  if (!box) return null
  if (boxes.size > 16) boxes.clear()
  boxes.set(key, box)
  return box
}

/**
 * hudWarpGpuInfo: the GPU warp's context as a read hook reports it (whether it paints, its renderer,
 * its largest texture); read only when asked.
 */
export function hudWarpGpuInfo(): { ready: boolean; renderer: string | null; maxTexture: number | null; drawingBuffer: [number, number] | null } {
  const g = gpuNow()
  if (!g || g.gl.isContextLost()) return { ready: false, renderer: null, maxTexture: null, drawingBuffer: null }
  const { gl } = g
  const dbg = gl.getExtension('WEBGL_debug_renderer_info')
  const renderer = String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '')
  return { ready: true, renderer, maxTexture: Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)), drawingBuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight] }
}

/** hudWarpGpuReady: the GPU warp can paint now (it is the only path that takes a WebGL canvas as its layer). */
export function hudWarpGpuReady(): boolean {
  const g = gpuNow()
  return !!g && !g.gl.isContextLost()
}

/**
 * paintWarpedGpu: `hudWarpPaint.paintWarped` on the GPU (same arguments); false when WebGL is not
 * available, so the caller paints on the CPU instead.
 */
/**
 * readbackToImageData: `gl.readPixels` output of a `w` x `h` box (rows bottom up, premultiplied, as a
 * premultiplied-alpha context holds them) as straight RGBA rows top down, as `putImageData` takes them.
 */
export function readbackToImageData(px: Uint8Array, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    let s = (h - 1 - y) * w * 4, d = y * w * 4
    for (let x = 0; x < w; x++, s += 4, d += 4) {
      const a = px[s + 3]
      if (a === 0) continue
      out[d] = (px[s] * 255) / a; out[d + 1] = (px[s + 1] * 255) / a; out[d + 2] = (px[s + 2] * 255) / a; out[d + 3] = a
    }
  }
  return out
}

let readbackCanvas: HTMLCanvasElement | null = null

/**
 * paintWarpedGpu: the GPU warp itself (see the note above `readbackToImageData`). `origin`: where
 * `ctx`'s canvas sits in the view's device pixels (`hudWarpPaint.paintWarped`); `readback`: the
 * pixels are read back now, for a canvas that is kept or later copied.
 */
export function paintWarpedGpu(ctx: CanvasRenderingContext2D, src: HTMLCanvasElement, at: CanvasRegion, warp: HudWarp, viewW: number, viewH: number, dpr: number, alpha = 1, origin?: { x: number; y: number }, readback = false): boolean {
  const g = gpuNow()
  if (!g || g.gl.isContextLost()) return false
  if (!src.width || !src.height || viewW <= 0 || viewH <= 0) return true
  const box = boxOf(at, warp, viewW, viewH, dpr)
  if (!box) return true
  const mesh = meshOf(g, box.cols, box.rows)
  if (!mesh) return false
  const { gl, canvas, loc } = g
  // The drawing buffer only grows, so layers of different sizes do not reallocate it each paint;
  // the output is drawn in its top-left w x h.
  if (canvas.width < box.w) canvas.width = box.w
  if (canvas.height < box.h) canvas.height = box.h
  const tex = textureOf(g, src.width, src.height)
  if (!tex) return false
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, src)
  gl.useProgram(g.program)
  gl.viewport(0, canvas.height - box.h, box.w, box.h)
  gl.clearColor(0, 0, 0, 0)
  gl.clear(gl.COLOR_BUFFER_BIT)
  gl.uniform4f(loc.region, at.x, at.y, at.w, at.h)
  gl.uniform3f(loc.scale, warp.scale[0], warp.scale[1], warp.scale[2])
  gl.uniform3f(loc.center, warp.center[0], warp.center[1], warp.center[2])
  gl.uniform3f(loc.offset, warp.offset[0], warp.offset[1], warp.offset[2])
  gl.uniform4f(loc.view, viewW, viewH, dpr, box.q)
  gl.uniform4f(loc.box, box.x0, box.y0, box.w, box.h)
  const tc = warpTexcoords(at, src.width, src.height)
  gl.uniform4f(loc.tex, tc[0], tc[1], tc[2], tc[3])
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.bindBuffer(gl.ARRAY_BUFFER, mesh.places)
  gl.enableVertexAttribArray(g.aUv)
  gl.vertexAttribPointer(g.aUv, 2, gl.FLOAT, false, 0, 0)
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indices)
  gl.drawElements(gl.TRIANGLES, mesh.count, mesh.type, 0)
  // readback: the pixels leave the context now, in its own command stream, so a kept canvas holds
  // this warp and nothing the shared drawing buffer is given later (see `prepareHudWires`).
  let from: HTMLCanvasElement = canvas
  if (readback) {
    const px = new Uint8Array(box.w * box.h * 4)
    gl.readPixels(0, canvas.height - box.h, box.w, box.h, gl.RGBA, gl.UNSIGNED_BYTE, px)
    if (!readbackCanvas) readbackCanvas = document.createElement('canvas')
    if (readbackCanvas.width !== box.w) readbackCanvas.width = box.w
    if (readbackCanvas.height !== box.h) readbackCanvas.height = box.h
    const r = readbackCanvas.getContext('2d', { willReadFrequently: true })
    if (!r) return false
    r.putImageData(new ImageData(readbackToImageData(px, box.w, box.h) as unknown as Uint8ClampedArray<ArrayBuffer>, box.w, box.h), 0, 0)
    from = readbackCanvas
  }
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = alpha
  ctx.imageSmoothingEnabled = true
  ctx.drawImage(from, 0, 0, box.w, box.h, box.x0 - (origin?.x ?? 0), box.y0 - (origin?.y ?? 0), box.w / box.q, box.h / box.q)
  ctx.restore()
  return true
}

/**
 * warmHudWarpGpu: makes the context, compiles and links the program, and draws it once (a small
 * layer through each warp onto `ctx`, which the caller clears), so the first HUD paint after ready
 * links nothing, in WebGL or in the 2D canvas's copy from it. Answers whether the GPU path is on.
 */
export function warmHudWarpGpu(ctx: CanvasRenderingContext2D, warps: readonly HudWarp[], viewW: number, viewH: number): boolean {
  if (!gpuNow() || typeof document === 'undefined') return false
  const flat = document.createElement('canvas')
  flat.width = 32; flat.height = 8
  const fctx = flat.getContext('2d', { willReadFrequently: true })
  if (fctx) { fctx.fillStyle = '#fff'; fctx.fillRect(0, 0, 32, 8) }
  let ok = true
  for (const w of warps) ok = paintWarpedGpu(ctx, flat, { x: 1600, y: 1900, w: 640, h: 160 }, w, viewW, viewH, 1) && ok
  return ok
}
