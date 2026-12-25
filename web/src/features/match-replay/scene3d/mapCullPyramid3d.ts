// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * mapCullPyramid3d.ts — THE DEPTH PYRAMID TEST THAT HIDES THE INSTANCED BATCHES' UNSEEN PLACED OBJECTS
 * (docs/design/hidden-map-culling.md, 2a, the depth pyramid test after round 3's queries failed on fill).
 *
 * Same knob (`mapCull`, on by default), same units and flags (`cullUnits`), same draw-list swap
 * (`mapCull3d`) as rounds 2 and 3's query loop, which it replaced (the queries failed on fill and were
 * removed, 2026-12-17); it is the flags' only source.
 *
 * PER FRAME, three steps, every unit tested singly, no budget:
 * 1. THE DEPTH. A hook mesh on the prepass layer at render order -0.5 (right after the depth prepass,
 *    inside the main scene pass) blits the scene target's depth (DEPTH_BUFFER_BIT, same size, NEAREST,
 *    raw GL) into our own DEPTH24_STENCIL8 depth texture. The scene target's own depth texture cannot
 *    be read there: it is attached to the framebuffer being drawn (a feedback loop). Both framebuffer
 *    bindings are read before and bound back after, so three's binding cache stays true. It also keeps
 *    the camera's view-projection the depth was drawn with (the TAA's jitter included).
 * 2. THE PYRAMID AND THE TEST (after the scene pass's render, `onAfterMainPass`, through three's own
 *    render targets and materials). Level 0 is the max of each 4 x 4 block of that depth (quarter
 *    size, R32F); each next level the max of 2 x 2 (sizes rounded up) down to 8 px or 8 levels. Then one
 *    full-screen draw into a `RESULT_COLS`-wide RGBA8 target, one texel per unit: the shader projects
 *    the unit's inflated finest-level world box (a float texture packed at rebuild), takes its screen
 *    rectangle and nearest window depth, picks the level where the rectangle covers at most 2 x 2
 *    texels (`pickLevel`), and writes visible when the nearest depth is at most the farthest there
 *    (`occluded`). A box crossing the near plane is written visible. A box wholly behind the camera,
 *    off the (turn-grown) screen rectangle or past the far plane is written hidden: the map batches
 *    run with `perObjectFrustumCulled` off on purpose, so this test is their frustum cull too.
 * 3. THE ANSWER. Drawn into a corner of the canvas and read by another thread (`cullAnswer3d`, the default).
 *    Where that cannot run: `readPixels` into our own PIXEL_PACK buffer, unbound at once, plus a fence, polled
 *    (never waited) at each next frame; the answer is read when the fence has passed, inside the frame's
 *    step by default or at the frame's start (`land`, the `pyramidLand` knob, `pyramidPace3d`). r170 has
 *    `readRenderTargetPixelsAsync`, but it leaves its pack buffer bound until the answer lands, so any
 *    synchronous `readRenderTargetPixels` in between (the highlight meter, the minimap) would write
 *    into it; ours is unbound before the call returns. One answer in flight at a time.
 *
 * THE RULES (the query loop's, kept in `mapCullLoop3d`). A unit is dropped after HIDE_AFTER hidden answers in
 * a row; one visible answer shows it at once. Boxes are inflated by INFLATE_FLOOR plus the camera's
 * travel times the measured latency (frames from test to answer), and the screen rectangle by the
 * camera's turn times the latency. A cut (travel above 2 m or a turn above 30 degrees in a frame)
 * draws everything (and three's frustum cull) that frame and drops every answer in flight; travel above
 * 1 m a frame draws everything. Answers from before a cut are ignored (`epoch`).
 *
 * DEPTH CONVENTION. three's standard WebGL depth (`sessionRenderer3d`: no logarithmic, no reversed
 * buffer; `fpDepth3d` notes the same): NDC z in [-1, 1], window depth (z / w + 1) / 2, 0 near, 1 far,
 * cleared to 1. The pyramid keeps the FARTHEST depth, so a unit is hidden only when its nearest
 * point is behind the farthest prepass depth over its whole rectangle: conservative.
 *
 * MADE AT LOAD. The three programs (reduce from depth, reduce 2 x 2, test) are compiled and drawn
 * once at construction (`warm`, with the view, before the warm-up), each into a target of the kind
 * it draws to later. A window resize or a new map makes new targets and textures only, never a
 * program.
 *
 * `window.__it3dMapCull.loop()`: the last frame's `PyramidReport` (pyramidMs: CPU in the blit, the
 * pyramid and the test draws; readbackMs: CPU in readPixels, the fence poll and the buffer read).
 */
import * as THREE from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'

import { CullAnswerReader } from './cullAnswer3d'
import { DEPTH_PREPASS_LAYER, DEPTH_PREPASS_ORDER } from './depthPrepass3d'
import { cullRegistrations, cullUnits, mapCullState, onAfterMainPass, setLoopReport, unitBounds } from './mapCull3d'
import { cameraMove, inflation } from './mapCullLoop3d'
import { frameColumn, frameRecorder } from './frameRecord3d'
import { noteGpuRead } from './gpuReads3d'
import { applyMask, installPyramidPace, paceMasks, paceStats, pickMask, pyramidBlitGateNow, pyramidEveryNow, pyramidLandNow, pyramidPaceNow, recordMask, type PyramidPace } from './pyramidPace3d'

const RECORD_PYRAMID_ISSUE = frameColumn('pyramidIssueMs')
const RECORD_PYRAMID_POLL = frameColumn('pyramidPollMs')
const RECORD_PYRAMID_READ = frameColumn('pyramidReadMs')

/** Hidden answers in a row before a unit is dropped (the pyramid answers every unit every test). */
export const HIDE_AFTER = 2
/** The result target's width (units per row). */
export const RESULT_COLS = 128
/** Pyramid levels at most (the test binds one sampler per level). */
export const MAX_LEVELS = 8
/** The pyramid stops at this size (px, largest side). */
export const PYRAMID_MIN = 8
/** Level 0 is this many full-size pixels a side. */
export const LEVEL0_SCALE = 4
/** A level whose rectangle spans more texels than this a side (the coarsest only) answers visible. */
export const MAX_SPAN = 8
/** Window-depth slack in the compare (24-bit depth and float rounding). */
export const DEPTH_EPS = 1e-5
/** The latency (frames) assumed before the first answer is measured. */
export const LATENCY_START = 2

/** The hook mesh's name (a census or the inspector skips it). */
export const PYRAMID_HOOK_NAME = 'map-cull-pyramid-hook'

/** pyramidSizes: each level's size for a `width` x `height` depth: level 0 a quarter (rounded up), then halves rounded up, until the largest side is at most PYRAMID_MIN or MAX_LEVELS. */
export function pyramidSizes(width: number, height: number): [number, number][] {
  const out: [number, number][] = []
  let w = Math.max(1, Math.ceil(width / LEVEL0_SCALE))
  let h = Math.max(1, Math.ceil(height / LEVEL0_SCALE))
  out.push([w, h])
  while (out.length < MAX_LEVELS && Math.max(w, h) > PYRAMID_MIN) {
    w = Math.ceil(w / 2)
    h = Math.ceil(h / 2)
    out.push([w, h])
  }
  return out
}

/**
 * pickLevel: the finest level where full-size pixel columns x0..x1 and rows y0..y1 (inclusive,
 * on screen) cover at most 2 texels a side (level k's texel is a pixel >> (k + 2)); the coarsest when
 * none does. Mirrored by the test shader.
 */
export function pickLevel(x0: number, x1: number, y0: number, y1: number, levels: number): number {
  for (let k = 0; k < levels; k++) {
    const s = k + 2
    if ((x1 >> s) - (x0 >> s) <= 1 && (y1 >> s) - (y0 >> s) <= 1) return k
  }
  return Math.max(0, levels - 1)
}

/** windowDepth: three's standard window depth of a clip-space point (0 near, 1 far). */
export function windowDepth(clipZ: number, clipW: number): number {
  return (clipZ / clipW + 1) / 2
}

/** occluded: a box whose nearest window depth is `nearest` is hidden by a region whose farthest prepass depth is `farthest`. */
export function occluded(nearest: number, farthest: number): boolean {
  return nearest > farthest + DEPTH_EPS
}

/** resultLayout: the result target's size for `units` (RESULT_COLS wide). */
export function resultLayout(units: number, cols = RESULT_COLS): { cols: number; rows: number } {
  return { cols, rows: Math.max(1, Math.ceil(units / cols)) }
}

/**
 * packUnitBoxes: each unit's world box (6 floats: min xyz, max xyz) as two RGBA float texels on the
 * result grid's row: (2 col, row) = min xyz and 1 (a box), (2 col + 1, row) = max xyz. A unit with an
 * empty box (no batch holds it) has w 0: the shader answers visible.
 */
export function packUnitBoxes(boxes: ArrayLike<number>, units: number, cols = RESULT_COLS): { data: Float32Array<ArrayBuffer>; width: number; height: number } {
  const { rows } = resultLayout(units, cols)
  const width = cols * 2
  const data = new Float32Array(width * rows * 4)
  for (let u = 0; u < units; u++) {
    const o = u * 6
    const at = ((Math.floor(u / cols) * width) + (u % cols) * 2) * 4
    const ok = boxes[o] <= boxes[o + 3] && boxes[o + 1] <= boxes[o + 4] && boxes[o + 2] <= boxes[o + 5]
    data[at] = ok ? boxes[o] : 0
    data[at + 1] = ok ? boxes[o + 1] : 0
    data[at + 2] = ok ? boxes[o + 2] : 0
    data[at + 3] = ok ? 1 : 0
    data[at + 4] = ok ? boxes[o + 3] : 0
    data[at + 5] = ok ? boxes[o + 4] : 0
    data[at + 6] = ok ? boxes[o + 5] : 0
    data[at + 7] = 0
  }
  return { data, width, height: rows }
}

/** Per unit: hidden answers in a row; a unit is dropped at `hideAfter`, shown at once by a visible answer. */
export class HideCounts {
  counts: Uint8Array
  readonly hideAfter: number
  constructor(units: number, hideAfter = HIDE_AFTER) {
    this.hideAfter = hideAfter
    this.counts = new Uint8Array(units)
  }
  /** answer: one answer for unit `u`; returns whether the unit is drawn after it. */
  answer(u: number, visible: boolean): boolean {
    if (visible) {
      this.counts[u] = 0
      return true
    }
    if (this.counts[u] < 255) this.counts[u]++
    return this.counts[u] < this.hideAfter
  }
  reset(): void {
    this.counts.fill(0)
  }
}

/** applyAnswer: one landed answer (RGBA8, one texel per unit, R above 127 = visible) into the flags. */
export function applyAnswer(bytes: Uint8Array, units: number, counts: HideCounts, setVisible: (u: number, on: boolean) => void): void {
  const n = Math.min(units, counts.counts.length, bytes.length >> 2)
  for (let u = 0; u < n; u++) setVisible(u, counts.answer(u, bytes[u * 4] > 127))
}

/** The pyramid source's last frame, for the console (`window.__it3dMapCull.loop()`): plain numbers only. */
export interface PyramidReport {
  source: 'pyramid'
  on: boolean
  units: number
  keptUnits: number
  keptTriangles: number
  hiddenUnits: number
  /** Frames from test to answer (running average). */
  latencyFrames: number
  framesSinceCut: number
  cutsSeen: number
  frozen: boolean
  /** CPU ms last frame in the depth blit, the pyramid and the test draws. */
  pyramidMs: number
  /** CPU ms last frame in readPixels, the fence poll and the buffer read. */
  readbackMs: number
  /** Pyramid levels and level 0's size. */
  levels: number
  level0: [number, number]
  /** Tests issued and answers applied since the view was made. */
  tests: number
  answers: number
}

const QUAD_VERTEX = `void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`

const REDUCE_DEPTH = `precision highp float;
precision highp int;
uniform highp sampler2D tDepth;
void main() {
  ivec2 lim = textureSize(tDepth, 0) - 1;
  ivec2 base = ivec2(gl_FragCoord.xy) * ${LEVEL0_SCALE};
  float m = 0.0;
  for (int j = 0; j < ${LEVEL0_SCALE}; j++) for (int i = 0; i < ${LEVEL0_SCALE}; i++) m = max(m, texelFetch(tDepth, min(base + ivec2(i, j), lim), 0).r);
  gl_FragColor = vec4(m, 0.0, 0.0, 1.0);
}`

const REDUCE_2X2 = `precision highp float;
precision highp int;
uniform highp sampler2D tPrev;
void main() {
  ivec2 lim = textureSize(tPrev, 0) - 1;
  ivec2 base = ivec2(gl_FragCoord.xy) * 2;
  float m = texelFetch(tPrev, min(base, lim), 0).r;
  m = max(m, texelFetch(tPrev, min(base + ivec2(1, 0), lim), 0).r);
  m = max(m, texelFetch(tPrev, min(base + ivec2(0, 1), lim), 0).r);
  m = max(m, texelFetch(tPrev, min(base + ivec2(1, 1), lim), 0).r);
  gl_FragColor = vec4(m, 0.0, 0.0, 1.0);
}`

const levelSamplers = Array.from({ length: MAX_LEVELS }, (_, k) => `uniform highp sampler2D tL${k};`).join('\n')
const levelFetch = Array.from({ length: MAX_LEVELS }, (_, k) => `  if (l == ${k}) return texelFetch(tL${k}, p, 0).r;`).join('\n')

const TEST = `precision highp float;
precision highp int;
uniform highp sampler2D tBoxes;
${levelSamplers}
uniform int uCols;
uniform int uUnits;
uniform int uLevels;
uniform mat4 uViewProj;
uniform float uGrow;
uniform float uRectGrow;
uniform vec2 uScreen;
float levelMax(int l, ivec2 p) {
${levelFetch}
  return 1.0;
}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  int u = c.y * uCols + c.x;
  gl_FragColor = vec4(1.0);
  if (u >= uUnits) return;
  vec4 mn = texelFetch(tBoxes, ivec2(c.x * 2, c.y), 0);
  vec4 mx = texelFetch(tBoxes, ivec2(c.x * 2 + 1, c.y), 0);
  if (mn.w < 0.5) return;
  vec3 lo = mn.xyz - uGrow;
  vec3 hi = mx.xyz + uGrow;
  vec2 rmin = vec2(1e9);
  vec2 rmax = vec2(-1e9);
  float nearest = 1.0;
  int behind = 0;
  vec4 qs[8];
  for (int i = 0; i < 8; i++) {
    vec3 k = vec3((i & 1) == 0 ? lo.x : hi.x, (i & 2) == 0 ? lo.y : hi.y, (i & 4) == 0 ? lo.z : hi.z);
    qs[i] = uViewProj * vec4(k, 1.0);
    if (qs[i].w <= 1e-5 || qs[i].z < -qs[i].w) behind++;
  }
  // Wholly behind the near plane: hidden (the batches have no per-object frustum cull). Crossing it: drawn.
  if (behind == 8) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  if (behind > 0) return;
  for (int i = 0; i < 8; i++) {
    vec4 q = qs[i];
    vec3 n = q.xyz / q.w;
    rmin = min(rmin, n.xy);
    rmax = max(rmax, n.xy);
    nearest = min(nearest, n.z * 0.5 + 0.5);
  }
  rmin -= uRectGrow;
  rmax += uRectGrow;
  // Off the (turn-grown) screen or past the far plane: hidden, this is the batches' frustum cull.
  if (rmax.x < -1.0 || rmin.x > 1.0 || rmax.y < -1.0 || rmin.y > 1.0 || nearest >= 1.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  ivec2 top = ivec2(uScreen) - 1;
  ivec2 p0 = clamp(ivec2(floor((clamp(rmin, -1.0, 1.0) * 0.5 + 0.5) * uScreen)), ivec2(0), top);
  ivec2 p1 = clamp(ivec2(floor((clamp(rmax, -1.0, 1.0) * 0.5 + 0.5) * uScreen)), ivec2(0), top);
  int lvl = uLevels - 1;
  for (int k = 0; k < ${MAX_LEVELS}; k++) {
    if (k >= uLevels) break;
    ivec2 span = (p1 >> (k + 2)) - (p0 >> (k + 2));
    if (span.x <= 1 && span.y <= 1) { lvl = k; break; }
  }
  ivec2 t0 = p0 >> (lvl + 2);
  ivec2 t1 = p1 >> (lvl + 2);
  if (t1.x - t0.x >= ${MAX_SPAN} || t1.y - t0.y >= ${MAX_SPAN}) return;
  float farthest = 0.0;
  for (int y = 0; y < ${MAX_SPAN}; y++) {
    if (t0.y + y > t1.y) break;
    for (int x = 0; x < ${MAX_SPAN}; x++) {
      if (t0.x + x > t1.x) break;
      farthest = max(farthest, levelMax(lvl, ivec2(t0.x + x, t0.y + y)));
    }
  }
  if (nearest > farthest + ${DEPTH_EPS.toExponential()}) gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
}`

/** The answer onto the canvas (`showAnswer`): the quad cut to the answer's part of it, one texel a pixel. */
const SHOW_VERTEX = `
uniform vec2 uPart;
void main() { gl_Position = vec4((position.xy * 0.5 + 0.5) * uPart * 2.0 - 1.0, 0.0, 1.0); }`
const SHOW = `
uniform sampler2D tAnswer;
void main() { gl_FragColor = vec4(texelFetch(tAnswer, ivec2(gl_FragCoord.xy), 0).rgb, 1.0); }`

function shader(fragmentShader: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({ vertexShader: QUAD_VERTEX, fragmentShader, uniforms, depthTest: false, depthWrite: false, blending: THREE.NoBlending })
  m.name = 'map-cull-pyramid'
  m.toneMapped = false
  return m
}

function floatTarget(w: number, h: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(w, h, { type: THREE.FloatType, format: THREE.RedFormat, depthBuffer: false, stencilBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false })
}

function depthCopyTarget(w: number, h: number): THREE.WebGLRenderTarget {
  const depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedInt248Type, undefined, undefined, undefined, THREE.NearestFilter, THREE.NearestFilter, undefined, THREE.DepthStencilFormat)
  // The color attachment is never drawn: the smallest three allows beside the depth.
  return new THREE.WebGLRenderTarget(w, h, { type: THREE.UnsignedByteType, depthBuffer: true, stencilBuffer: true, depthTexture, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false })
}

interface InFlight {
  /** The buffer read's fence; null when another thread reads the answer (`cullAnswer3d`). */
  sync: WebGLSync | null
  frame: number
  epoch: number
  units: number
  /** The fence was seen passed (and deleted); the buffer is not read yet ('latch', `pyramidLand`). */
  passed: boolean
}

/** The pyramid source: one per view, made with the scene (its hook and programs before the warm-up). */
export class MapCullPyramid {
  private readonly renderer: THREE.WebGLRenderer
  private readonly gl: WebGL2RenderingContext | null
  private readonly hook: THREE.Mesh
  private readonly quad = new FullScreenQuad()
  private readonly reduceDepth: THREE.ShaderMaterial
  private readonly reduce2: THREE.ShaderMaterial
  private readonly test: THREE.ShaderMaterial
  /** The other thread's reader, and the draw that puts the answer on the canvas for it; null without a canvas or that thread. */
  private readonly reader: CullAnswerReader | null = null
  private readonly show: THREE.ShaderMaterial | null = null
  private copy: THREE.WebGLRenderTarget
  private levels: THREE.WebGLRenderTarget[]
  private levelCount = 1
  private result: THREE.WebGLRenderTarget
  private boxTexture: THREE.DataTexture
  private readonly pack: WebGLBuffer | null
  private packBytes = 0
  private answer: Uint8Array<ArrayBuffer> = new Uint8Array(4)
  private inFlight: InFlight | null = null
  /** An answer read into `answer`, not applied yet (`fetch` reads, `applyLanded` applies in `frame`). */
  private landed: InFlight | null = null
  private counts = new HideCounts(0)
  private triangles: ArrayLike<number> = new Float64Array(0)
  private builtFor = -1
  private builtUnits = -1
  private units = 0
  private readonly viewProj = new THREE.Matrix4()
  private readonly screen = new THREE.Vector2(1, 1)
  /** This frame may test (set in `frame`). */
  private armed = false
  /** The hook blitted this frame's depth. */
  private blitted = false
  private wantSize: [number, number] | null = null
  private epoch = 0
  private frameNo = 0
  private latency = LATENCY_START
  private framesSinceCut = 0
  private cutsSeen = 0
  private wasOn = false
  /** The clip export captures this test has seen end (`mapCullState.captureEnds`): a new one is a cut. */
  private captureEnds = mapCullState.captureEnds
  private pyramidMs = 0
  /** The readback's three parts since the last frame (`readbackMs` is their sum): the readPixels issue, the fence poll, the buffer read. */
  private issueMs = 0
  private pollMs = 0
  private readMs = 0
  private tests = 0
  /** The frame the last test was issued on (`pyramidEvery` spaces the next one); -Infinity after a cut. */
  private lastTestFrame = -Infinity
  private answers = 0
  private readonly prevPos = new THREE.Vector3()
  private readonly prevDir = new THREE.Vector3()
  private readonly pos = new THREE.Vector3()
  private readonly dir = new THREE.Vector3()
  private report: PyramidReport
  private readonly offAfterPass: () => void

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Object3D) {
    installPyramidPace()
    this.renderer = renderer
    const ctx = renderer.getContext()
    this.gl = ctx && 'fenceSync' in ctx ? (ctx as WebGL2RenderingContext) : null
    this.pack = this.gl?.createBuffer() ?? null
    this.copy = depthCopyTarget(1, 1)
    this.levels = Array.from({ length: MAX_LEVELS }, () => floatTarget(1, 1))
    this.result = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false, stencilBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false })
    this.boxTexture = this.makeBoxTexture(new Float32Array(8), 2, 1)
    this.reduceDepth = shader(REDUCE_DEPTH, { tDepth: { value: this.copy.depthTexture } })
    this.reduce2 = shader(REDUCE_2X2, { tPrev: { value: null } })
    const testUniforms: Record<string, THREE.IUniform> = {
      tBoxes: { value: this.boxTexture },
      uCols: { value: RESULT_COLS },
      uUnits: { value: 0 },
      uLevels: { value: 1 },
      uViewProj: { value: this.viewProj },
      uGrow: { value: 0 },
      uRectGrow: { value: 0 },
      uScreen: { value: this.screen },
    }
    for (let k = 0; k < MAX_LEVELS; k++) testUniforms[`tL${k}`] = { value: this.levels[k].texture }
    this.test = shader(TEST, testUniforms)
    if (this.gl?.canvas) {
      const reader = new CullAnswerReader()
      if (!reader.failed) {
        this.reader = reader
        this.show = shader(SHOW, { tAnswer: { value: this.result.texture }, uPart: { value: new THREE.Vector2(1, 1) } })
        this.show.vertexShader = SHOW_VERTEX
      }
    }

    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(9), 3))
    geometry.setDrawRange(0, 0)
    const hook = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }))
    hook.name = PYRAMID_HOOK_NAME
    hook.layers.set(DEPTH_PREPASS_LAYER)
    hook.renderOrder = DEPTH_PREPASS_ORDER + 0.5
    hook.frustumCulled = false
    hook.matrixAutoUpdate = false
    hook.castShadow = hook.receiveShadow = false
    hook.raycast = () => {}
    hook.onAfterRender = (r, _s, camera) => this.blit(r, camera)
    this.hook = hook
    scene.add(hook)

    // Warm: every program drawn once now (load), on 1 x 1 targets, so none links after ready.
    if (this.gl) {
      this.withTarget(this.copy, () => {})
      this.warm()
    }
    this.offAfterPass = onAfterMainPass(() => this.afterPass())
    this.report = this.emptyReport()
    setLoopReport(() => this.report)
  }

  private makeBoxTexture(data: Float32Array<ArrayBuffer>, width: number, height: number): THREE.DataTexture {
    const t = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType)
    t.minFilter = t.magFilter = THREE.NearestFilter
    t.generateMipmaps = false
    t.needsUpdate = true
    return t
  }

  /** withTarget: `draw` into `target`, the renderer's target (face, level) given back after. */
  private withTarget(target: THREE.WebGLRenderTarget | null, draw: () => void): void {
    const r = this.renderer
    const prev = r.getRenderTarget()
    const face = r.getActiveCubeFace()
    const level = r.getActiveMipmapLevel()
    r.setRenderTarget(target)
    try {
      draw()
    } finally {
      r.setRenderTarget(prev, face, level)
    }
  }

  /**
   * warm: each of the three programs drawn once, into a target of the kind it draws to later (R32F
   * levels, the RGBA8 result). Not `runPyramid`: the level count is 1 until the first resize, so the
   * 2 x 2 reduction would never draw here and would link at its first real draw (838 ms on the app,
   * 2026-12-17, `map-cull-pyramid` into the 244 x 138 level 1).
   */
  private warm(): void {
    this.quad.material = this.reduceDepth
    this.withTarget(this.levels[0], () => this.quad.render(this.renderer))
    this.reduce2.uniforms.tPrev.value = this.levels[0].texture
    this.quad.material = this.reduce2
    this.withTarget(this.levels[1], () => this.quad.render(this.renderer))
    this.runTest()
    this.showAnswer()
  }

  /** The programs (reduce from depth, reduce 2 x 2, test, and the answer's draw when another thread reads it): what `warm` draws (tests). */
  get programs(): THREE.ShaderMaterial[] {
    return [this.reduceDepth, this.reduce2, this.test, ...(this.show ? [this.show] : [])]
  }

  /**
   * showAnswer draws the answer texel for pixel into the canvas's bottom left corner, for the other thread's
   * picture of it. A draw, not a blit: the canvas is multisampled. The frame's last pass covers it.
   */
  private showAnswer(): void {
    const canvas = this.gl?.canvas
    if (!this.show || !canvas) return
    this.show.uniforms.uPart.value.set(this.result.width / canvas.width, this.result.height / canvas.height)
    this.quad.material = this.show
    const clear = this.renderer.autoClear
    this.renderer.autoClear = false
    try {
      this.withTarget(null, () => this.quad.render(this.renderer))
    } finally {
      this.renderer.autoClear = clear
    }
  }

  /**
   * handOff gives this test's answer to the other thread. False when it cannot (the knob asks for a buffer read,
   * the pacing experiment runs, the thread broke, a canvas smaller than the answer): the buffer is read instead.
   */
  private handOff(): boolean {
    const canvas = this.gl?.canvas
    if (!this.reader || this.reader.failed || !canvas || pyramidLandNow() !== 'thread' || pyramidPaceNow() !== 'off') return false
    const { width, height } = this.result
    if (canvas.width < width || canvas.height < height) return false
    this.showAnswer()
    const flight: InFlight = { sync: null, frame: this.frameNo, epoch: this.epoch, units: this.units, passed: true }
    this.inFlight = flight
    this.reader.read(canvas, width, height, (bytes) => {
      if (this.inFlight !== flight) return
      this.inFlight = null
      if (!bytes || bytes.length !== this.answer.length) return
      this.answer = bytes
      this.landed = flight
    })
    return true
  }

  private runPyramid(): void {
    this.quad.material = this.reduceDepth
    this.withTarget(this.levels[0], () => this.quad.render(this.renderer))
    this.quad.material = this.reduce2
    for (let k = 1; k < this.levelCount; k++) {
      this.reduce2.uniforms.tPrev.value = this.levels[k - 1].texture
      this.withTarget(this.levels[k], () => this.quad.render(this.renderer))
    }
  }

  private runTest(): void {
    this.quad.material = this.test
    this.withTarget(this.result, () => this.quad.render(this.renderer))
  }

  /** resize: the depth copy and the pyramid for a `w` x `h` scene target (new targets, no program). */
  private resize(w: number, h: number): void {
    this.copy.setSize(w, h)
    this.withTarget(this.copy, () => {})
    const sizes = pyramidSizes(w, h)
    this.levelCount = sizes.length
    for (let k = 0; k < sizes.length; k++) this.levels[k].setSize(sizes[k][0], sizes[k][1])
    this.test.uniforms.uLevels.value = sizes.length
    this.screen.set(w, h)
  }

  private rebuild(): void {
    const units = cullUnits.size
    const b = unitBounds()
    const packed = packUnitBoxes(b.boxes, units)
    this.boxTexture.dispose()
    this.boxTexture = this.makeBoxTexture(packed.data, packed.width, packed.height)
    this.test.uniforms.tBoxes.value = this.boxTexture
    this.test.uniforms.uUnits.value = units
    const { cols, rows } = resultLayout(units)
    this.result.setSize(cols, rows)
    this.packBytes = cols * rows * 4
    this.answer = new Uint8Array(this.packBytes)
    const gl = this.gl
    if (gl && this.pack) {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pack)
      gl.bufferData(gl.PIXEL_PACK_BUFFER, this.packBytes, gl.STREAM_READ)
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    }
    this.counts = new HideCounts(units)
    this.triangles = b.triangles
    this.units = units
    this.builtFor = cullRegistrations
    this.builtUnits = units
    this.epoch++
  }

  /** mayStartTest: no answer in flight, a pack buffer, and `pyramidEvery` frames since the last test. */
  private mayStartTest(): boolean {
    return !this.inFlight && !this.landed && !!this.pack && this.frameNo - this.lastTestFrame >= pyramidEveryNow()
  }

  /** blit: the hook's turn in the scene pass, right after the prepass: its depth into ours. */
  private blit(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    const gl = this.gl
    // Never while the clip export renders: its frames are not the screen's, no test runs on them.
    if (!gl || !this.armed || !mapCullState.mainPass || mapCullState.capturing) return
    // Only a frame that can start a test reads the copy (afterPass's own checks, the same this frame:
    // nothing lands an answer between the prepass and the pass's end).
    if (pyramidBlitGateNow() && !this.mayStartTest()) return
    const t0 = performance.now()
    const rt = renderer.getRenderTarget()
    const dt = rt?.depthTexture
    if (!rt || !dt || rt.samples > 0 || dt.type !== THREE.UnsignedInt248Type || dt.format !== THREE.DepthStencilFormat) return
    if (rt.width !== this.copy.width || rt.height !== this.copy.height) {
      this.wantSize = [rt.width, rt.height]
      return
    }
    const props = renderer.properties
    const src = (props.get(rt) as { __webglFramebuffer?: WebGLFramebuffer }).__webglFramebuffer
    const dst = (props.get(this.copy) as { __webglFramebuffer?: WebGLFramebuffer }).__webglFramebuffer
    if (!src || !dst) return
    const prevDraw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null
    const prevRead = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null
    const scissor = gl.isEnabled(gl.SCISSOR_TEST)
    if (scissor) gl.disable(gl.SCISSOR_TEST)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, src)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dst)
    gl.blitFramebuffer(0, 0, rt.width, rt.height, 0, 0, rt.width, rt.height, gl.DEPTH_BUFFER_BIT, gl.NEAREST)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prevRead)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, prevDraw)
    if (scissor) gl.enable(gl.SCISSOR_TEST)
    this.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    this.blitted = true
    this.pyramidMs += performance.now() - t0
  }

  /** afterPass: after the main scene pass's render: the pyramid, the test and the readback. */
  private afterPass(): void {
    const gl = this.gl
    if (!gl || !this.blitted) return
    this.blitted = false
    if (!this.mayStartTest()) return
    this.lastTestFrame = this.frameNo
    const t0 = performance.now()
    this.runPyramid()
    this.runTest()
    const t1 = performance.now()
    this.tests++
    this.pyramidMs += t1 - t0
    if (this.handOff()) {
      this.issueMs += performance.now() - t1
      return
    }
    this.withTarget(this.result, () => {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pack)
      gl.readPixels(0, 0, this.result.width, this.result.height, gl.RGBA, gl.UNSIGNED_BYTE, 0)
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    })
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    gl.flush()
    if (sync) this.inFlight = { sync, frame: this.frameNo, epoch: this.epoch, units: this.units, passed: false }
    this.issueMs += performance.now() - t1
  }

  /**
   * land: the frame's start (`ReplayScene3d.render`, beside `landShieldReadbacks`), before any of this frame's GL
   * work is queued (the frame before's may still be). With `pyramidLand` 'start' or 'latch' the answer in flight is
   * polled and read here instead of inside `frame` (`getBufferSubData` answers only after every command queued before it); `frame` applies it.
   * 'thread' (the default) reads here, as 'latch' does, only an answer the other thread did not take; 'mid': nothing here.
   */
  land(): void {
    const mode = pyramidLandNow()
    if (mode !== 'mid') this.fetch(pyramidPaceNow(), mode === 'latch' || mode === 'thread')
  }

  /**
   * fetch: the answer in flight, if its fence has passed (never waits), read into `answer` and kept in `landed`.
   * `latch`: a fence first seen passed now is read at the next call (the shield readback's rule).
   */
  private fetch(pace: PyramidPace, latch: boolean): void {
    const gl = this.gl
    const f = this.inFlight
    if (!gl || !f || !this.pack || this.landed || (f.passed && !f.sync)) return
    if (!f.passed && f.sync) {
      const t0 = performance.now()
      const status = gl.clientWaitSync(f.sync, 0, 0)
      const polled = performance.now()
      this.pollMs += polled - t0
      noteGpuRead('cull pyramid', 'clientWaitSync', t0, polled)
      if (status === gl.TIMEOUT_EXPIRED) return
      gl.deleteSync(f.sync)
      if (status === gl.WAIT_FAILED) {
        this.inFlight = null
        return
      }
      f.passed = true
      if (latch) return
    }
    const t1 = performance.now()
    this.inFlight = null
    // The pacing experiment's 'skip' arm: the fence passed, the read is not made (`pyramidPace3d`).
    if (pace !== 'skip') {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pack)
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.answer)
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    }
    const read = performance.now()
    this.readMs += read - t1
    noteGpuRead('cull pyramid', 'getBufferSubData', t1, read)
    this.landed = f
  }

  /** applyLanded: the answer `fetch` read, applied to the flags (unless from before a cut, or the pacing arms). */
  private applyLanded(pace: PyramidPace): void {
    const f = this.landed
    if (!f) return
    this.landed = null
    this.latency += (this.frameNo - f.frame - this.latency) * 0.2
    // Both arms show the recorded flags instead of any answer.
    if (pace === 'read' || pace === 'skip') return
    if (f.epoch !== this.epoch || f.units !== this.units) return
    applyAnswer(this.answer, this.units, this.counts, (u, on) => cullUnits.setVisible(u, on))
    this.answers++
  }

  /** dropInFlight: an answer from before a cut is never applied. */
  private restart(): void {
    this.epoch++
    this.counts.reset()
    cullUnits.setAll(true)
    this.lastTestFrame = -Infinity
  }

  /**
   * frame: one step, before the frame's draw. `on`: the knob is on, the view is the perspective one
   * (not orbit), and this source is chosen. Off (or forced from the console), every unit goes back to
   * drawn once. Frozen, the flags stay and nothing is tested. `film`: the film frame this draw shows,
   * for the read pacing experiment's masks (`pyramidPace3d`); without it the experiment does nothing.
   */
  frame(camera: THREE.Camera, on: boolean, film?: number): void {
    const pyramidMs = this.pyramidMs
    const readbackMs = this.issueMs + this.pollMs + this.readMs
    if (frameRecorder.active) {
      frameRecorder.set(RECORD_PYRAMID_ISSUE, this.issueMs)
      frameRecorder.set(RECORD_PYRAMID_POLL, this.pollMs)
      frameRecorder.set(RECORD_PYRAMID_READ, this.readMs)
    }
    this.pyramidMs = 0
    this.issueMs = 0
    this.pollMs = 0
    this.readMs = 0
    this.frameNo++
    this.armed = false
    this.blitted = false
    if (this.wantSize) {
      this.resize(this.wantSize[0], this.wantSize[1])
      this.wantSize = null
    }
    // A clip export ran since the last frame (its frames render without this step): resume as after
    // a cut, so no answer from before the export, nor one tested on its frames, is ever applied.
    if (this.captureEnds !== mapCullState.captureEnds) {
      this.captureEnds = mapCullState.captureEnds
      this.wasOn = false
    }
    if (!on || mapCullState.forced || !this.gl || mapCullState.capturing) {
      if (this.wasOn && !mapCullState.forced) cullUnits.setAll(true)
      this.wasOn = false
      this.report = { ...this.report, on: false, frozen: mapCullState.frozen, pyramidMs, readbackMs }
      return
    }
    if (mapCullState.frozen && this.wasOn) {
      this.report = { ...this.report, on: true, frozen: true, pyramidMs, readbackMs }
      return
    }
    let cut = !this.wasOn
    this.wasOn = true
    if (this.builtFor !== cullRegistrations || this.builtUnits !== cullUnits.size) {
      this.rebuild()
      cut = true
    }
    camera.updateMatrixWorld()
    camera.getWorldPosition(this.pos)
    camera.getWorldDirection(this.dir)
    const turn = Math.acos(Math.min(1, Math.max(-1, this.prevDir.dot(this.dir))))
    const move = cameraMove(this.prevPos, this.prevDir, this.pos, this.dir)
    this.prevPos.copy(this.pos)
    this.prevDir.copy(this.dir)
    if (move.cut) cut = true
    if (cut) {
      this.restart()
      this.framesSinceCut = 0
      this.cutsSeen++
    } else this.framesSinceCut++
    const pace = film === undefined ? 'off' : pyramidPaceNow()
    if (move.fast) this.restart()
    else {
      if (pyramidLandNow() === 'mid') this.fetch(pace, false)
      this.applyLanded(pace)
    }
    if (film !== undefined && pace === 'record') recordMask(paceMasks, film, cullUnits.visible, this.units)
    else if (film !== undefined && (pace === 'read' || pace === 'skip')) {
      const { mask, sizeMiss } = pickMask(paceMasks, film, this.units)
      if (mask) {
        applyMask(mask, cullUnits.visible, (u, v) => cullUnits.setVisible(u, v))
        paceStats.replayed++
      } else if (sizeMiss) paceStats.sizeMisses++
      else paceStats.misses++
    }
    // Tests spaced by `pyramidEvery` leave an answer up to that many frames older: the boxes and the rectangle grow for it.
    const stale = this.latency + pyramidEveryNow() - 1
    const lat = Math.max(1, stale)
    this.test.uniforms.uGrow.value = inflation(cut ? 0 : move.travel, stale)
    // The turn over the latency, in NDC (vertical field of view; NDC x per radian is smaller).
    const fov = ((camera as THREE.PerspectiveCamera).fov ?? 60) * Math.PI / 180
    this.test.uniforms.uRectGrow.value = cut ? 0 : (2 * turn * lat) / Math.max(1e-3, fov)
    this.armed = !move.fast
    const visible = cullUnits.visible
    let kept = 0
    let keptTriangles = 0
    for (let u = 0; u < this.units; u++) if (visible[u] === 1) {
      kept++
      keptTriangles += this.triangles[u]
    }
    this.report = {
      source: 'pyramid',
      on: true,
      units: this.units,
      keptUnits: kept,
      keptTriangles,
      hiddenUnits: this.units - kept,
      latencyFrames: Math.round(this.latency * 100) / 100,
      framesSinceCut: this.framesSinceCut,
      cutsSeen: this.cutsSeen,
      frozen: false,
      pyramidMs: Math.round(pyramidMs * 1000) / 1000,
      readbackMs: Math.round(readbackMs * 1000) / 1000,
      levels: this.levelCount,
      level0: [this.levels[0].width, this.levels[0].height],
      tests: this.tests,
      answers: this.answers,
    }
  }

  private emptyReport(): PyramidReport {
    return {
      source: 'pyramid', on: false, units: 0, keptUnits: 0, keptTriangles: 0, hiddenUnits: 0, latencyFrames: LATENCY_START,
      framesSinceCut: 0, cutsSeen: 0, frozen: false, pyramidMs: 0, readbackMs: 0, levels: 1, level0: [1, 1], tests: 0, answers: 0,
    }
  }

  dispose(): void {
    this.offAfterPass()
    setLoopReport(null)
    const gl = this.gl
    if (gl && this.inFlight?.sync && !this.inFlight.passed) gl.deleteSync(this.inFlight.sync)
    this.reader?.dispose()
    this.show?.dispose()
    this.inFlight = null
    this.landed = null
    if (gl && this.pack) gl.deleteBuffer(this.pack)
    this.hook.removeFromParent()
    this.hook.geometry.dispose()
    ;(this.hook.material as THREE.Material).dispose()
    this.quad.dispose()
    this.reduceDepth.dispose()
    this.reduce2.dispose()
    this.test.dispose()
    this.copy.depthTexture?.dispose()
    this.copy.dispose()
    for (const t of this.levels) t.dispose()
    this.result.dispose()
    this.boxTexture.dispose()
  }
}
