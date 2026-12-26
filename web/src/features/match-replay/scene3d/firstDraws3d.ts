// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * firstDraws3d.ts — WITH DIAGNOSTICS ON, every draw in a state the session never drew before is
 * timed once the match is shown, recorded as `window.__it3dFirstDraws`.
 *
 * A program linked ahead (`renderer.compile`, `lateLinks3d`) can still freeze its first draw: ANGLE's
 * D3D11 backend builds the D3D vertex shader for the draw's vertex input layout (an integer or
 * unconverted attribute format, a per-instance attribute), the pixel shader for the bound draw
 * buffers, and a geometry shader for point sprites, at the first draw that needs each, on the GPU
 * process's main thread. The page's next synchronous GL call waits for it: the freezes of 6 to 22 s
 * on the demo call (2026-12-03) blocked one rAF callback with the app at one core, the GPU idle and
 * no new program linked.
 *
 * The watch keys each draw by (program, the bound vertex array's enabled attribute formats, the
 * render target's draw buffers and formats, primitive mode). Keys seen before the match shows are
 * the warm-up's (counted, not timed). A new key while it shows is recorded with the draw call's
 * main-thread time and NO GPU round trip (2026-12-08: the `getError` pair that used to bracket it
 * made the page wait for the GPU process's whole queue, a 1516 ms freeze of its own on Live Fire).
 * The GPU process's work for that draw (a D3D executable takes hundreds of ms to seconds) lands at
 * the page's next synchronous call: the freeze record of that frame, matched by `at`. Each record
 * names the material, the object, the attribute formats, the target and the film time.
 *
 * Installed once on the session renderer. Off (`setOn(false)`), its cost is one flag test per draw;
 * the attribute bookkeeping runs always (only at vertex array setup) so a watch switched on later
 * still knows the formats.
 */
import type * as THREE from 'three'

/** One draw in a state not drawn before while the match was shown. */
export interface FirstDraw {
  /** performance.now() at the draw. */
  at: number
  /** The draw call's main-thread time (no GPU round trip: the GPU process's work shows later). */
  ms: number
  stage: string | null
  matchId: string | null
  /** Film time (s) at the draw, null off a film. */
  filmS: number | null
  /** `name type` of the drawn material. */
  material: string
  /** The drawn object and up to five ancestors, innermost first. */
  path: string
  /** The render target: `screen`, or its name or size with its draw buffers' formats. */
  target: string
  /** The enabled vertex attributes, `location:size type[n][i][/divisor]`. */
  layout: string
  /** The primitive mode (`triangles`, `points`, ...). */
  mode: string
  /**
   * What is new against the program's earlier draws: `program`, `layout`, `mode`, and for the target
   * `format` (a draw buffer count, format or MSAA the program never drew into) or `size-only` (a target
   * of a format it drew into, at another size: kept apart until the records show whether it costs).
   */
  newIn: string
}

export interface FirstDrawLog {
  list: FirstDraw[]
  /** Keys first drawn before the match showed (the warm-up's coverage). */
  warmed: number
  /** Keys first drawn while it showed (each one in `list`, or dropped past the cap). */
  late: number
  on: boolean
  setOn(on: boolean): void
  /** What the next draw calls draw, told by a draw path that does not go through `renderBufferDirect`. */
  drawing(object: THREE.Object3D | null, material: THREE.Material | null): void
  reset(): void
}

declare global {
  interface Window {
    __it3dFirstDraws?: FirstDrawLog
  }
}

const MAX_RECORDS = 400
const INSTALLED = Symbol('firstDrawWatch')
const SHOWN_STAGES = new Set(['countdown', 'ready'])
/** A first draw this slow is logged to the console as well. */
export const SLOW_FIRST_DRAW_MS = 100

const MODES = ['points', 'lines', 'line-loop', 'line-strip', 'triangles', 'triangle-strip', 'triangle-fan']
const TYPES: Record<number, string> = {
  0x1400: 'i8', 0x1401: 'u8', 0x1402: 'i16', 0x1403: 'u16', 0x1404: 'i32', 0x1405: 'u32', 0x1406: 'f32', 0x140b: 'f16', 0x8d61: 'f16', 0x8368: 'u2_10_10_10', 0x8d9f: 'i2_10_10_10',
}

type Attrib = { fmt: string; on: boolean }
/** `sig`: the attributes' layout, or -1. `era` to `mode`: the last draw with it that was known; `era` -1 for none. */
type Vao = { attribs: Map<number, Attrib>; sig: number; era: number; program: number; target: number; mode: unknown }
/** What the watch keeps on a program and on a vertex array: every draw asks for both. */
type Watched = { it3dWatch?: number }
type WatchedVao = { it3dWatch?: Vao }
type RendererInternals = THREE.WebGLRenderer & { [INSTALLED]?: boolean }
type Drawable = Record<string, unknown>

function pathOf(object: THREE.Object3D | null): string {
  const parts: string[] = []
  for (let o = object, i = 0; o && i < 6; o = o.parent, i++) parts.push(o.name || o.type)
  return parts.join(' < ')
}

function labelOf(material: THREE.Material | null): string {
  if (!material) return '(no material)'
  const uniforms = (material as THREE.ShaderMaterial).uniforms
  if (!material.name && uniforms) {
    const names = Object.keys(uniforms).slice(0, 4)
    if (names.length) return `(${names.join(',')}) ${material.type}`
  }
  return `${material.name || '(unnamed)'} ${material.type}`
}

/** targetLabel: `screen`, or the target's name or size, its draw buffer count and each buffer's format/type. */
export function targetLabel(t: THREE.WebGLRenderTarget | null): string {
  if (!t) return 'screen'
  const textures = ((t as { textures?: THREE.Texture[] }).textures ?? [t.texture]).filter(Boolean)
  const formats = textures.map((x) => `${x.format}/${x.type}`).join(',')
  const samples = (t as { samples?: number }).samples ? ` msaa${(t as { samples?: number }).samples}` : ''
  return `${t.texture?.name || `rt ${t.width}x${t.height}`} [${textures.length}: ${formats}]${samples}`
}

/** targetFormat: a target's draw buffer count, each buffer's format/type and its MSAA, without its name or size. */
export function targetFormat(t: THREE.WebGLRenderTarget): string {
  const textures = ((t as { textures?: THREE.Texture[] }).textures ?? [t.texture]).filter(Boolean)
  const samples = (t as { samples?: number }).samples ?? 0
  return `${textures.length}: ${textures.map((x) => `${x.format}/${x.type}`).join(',')}${samples ? ` msaa${samples}` : ''}`
}

/** layoutLabel: a vertex array's enabled attributes, by location. */
export function layoutLabel(attribs: Map<number, Attrib>): string {
  return [...attribs.entries()].filter(([, a]) => a.on).sort((a, b) => a[0] - b[0]).map(([loc, a]) => `${loc}:${a.fmt}`).join(' ')
}

/**
 * installFirstDrawWatch wraps the context's program, vertex array and draw calls (and the multi-draw
 * extension's) and the renderer's `renderBufferDirect` (to name what is drawn), and publishes the
 * records as `window.__it3dFirstDraws`. Idempotent per renderer. Starts off.
 */
export function installFirstDrawWatch(renderer: THREE.WebGLRenderer, now: () => number = () => performance.now()): FirstDrawLog {
  const r = renderer as RendererInternals
  const list: FirstDraw[] = []
  const seen = new Set<number>()
  let drawObject: THREE.Object3D | null = null
  let drawMaterial: THREE.Material | null = null
  const log: FirstDrawLog = {
    list,
    warmed: 0,
    late: 0,
    on: false,
    setOn(on: boolean) { log.on = on },
    drawing(object, material) { drawObject = object; drawMaterial = material },
    reset() { list.length = 0; seen.clear(); era++; log.warmed = 0; log.late = 0 },
  }
  /** Moves when `seen` is emptied. */
  let era = 0
  if (r[INSTALLED]) return (typeof window !== 'undefined' && window.__it3dFirstDraws) || log
  r[INSTALLED] = true
  if (typeof window !== 'undefined') window.__it3dFirstDraws = log

  const gl = r.getContext() as WebGL2RenderingContext
  // Interned signatures: a vertex array's attribute formats and a target's layout, as small numbers.
  const interner = () => {
    const ids = new Map<string, number>()
    const names: string[] = []
    return { names, id: (s: string): number => {
      let id = ids.get(s)
      if (id === undefined) { id = names.length; ids.set(s, id); names.push(s) }
      return id
    } }
  }
  const layouts = interner()
  const targets = interner()
  // A target's format: its draw buffer count, each buffer's format/type and its MSAA, without its size.
  const formats = interner()
  let nextProgram = 1
  let program = 0
  const newVao = (): Vao => ({ attribs: new Map(), sig: -1, era: -1, program: 0, target: 0, mode: 0 })
  const defaultVao = newVao()
  let vao = defaultVao
  const targetIds = new WeakMap<THREE.WebGLRenderTarget, { n: number; id: number; fmt: number }>()
  const screenId = targets.id('screen')
  const screenFmt = formats.id('screen')
  let tgtFmt = screenFmt
  // The target asked for last: a pass draws all of its things into one.
  let lastTarget: THREE.WebGLRenderTarget | null = null
  let lastParts = 0, lastId = 0, lastFmt = 0
  // Per program: the layouts, targets and modes it was drawn with (what a new key is new in).
  const programSeen = new Map<number, { layouts: Set<number>; targets: Set<number>; formats: Set<number>; modes: Set<number> }>()

  const draw = r.renderBufferDirect
  r.renderBufferDirect = function (this: THREE.WebGLRenderer, camera, scene, geometry, material, object, group) {
    const outer = drawObject
    const worn = drawMaterial
    drawMaterial = material
    drawObject = object
    try { return draw.call(this, camera, scene, geometry, material, object, group) } finally { drawObject = outer; drawMaterial = worn }
  } as typeof draw

  const wrap = (target: Drawable, name: string, before: (args: unknown[]) => void) => {
    const f = target[name] as ((...a: unknown[]) => unknown) | undefined
    if (typeof f !== 'function') return
    target[name] = function (this: unknown, ...args: unknown[]) {
      before(args)
      return f.apply(this, args)
    }
  }
  const g = gl as unknown as Drawable
  // The calls below run at every draw, so they take their arguments as they are named: no lists, no lookups.
  const use = gl.useProgram as (this: unknown, p: WebGLProgram | null) => void
  gl.useProgram = function (this: unknown, p: (WebGLProgram & Watched) | null) {
    program = p === null ? 0 : (p.it3dWatch ??= nextProgram++)
    use.call(this, p)
  }
  const bind = gl.bindVertexArray as (this: unknown, v: WebGLVertexArrayObject | null) => void
  gl.bindVertexArray = function (this: unknown, v: (WebGLVertexArrayObject & WatchedVao) | null) {
    vao = v === null ? defaultVao : (v.it3dWatch ??= newVao())
    bind.call(this, v)
  }
  /** changed: the bound vertex array's attributes are another layout from here on. */
  const changed = () => { vao.sig = -1; vao.era = -1 }
  const attrib = (loc: number): Attrib => {
    let a = vao.attribs.get(loc)
    if (!a) { a = { fmt: 'f32x4', on: false }; vao.attribs.set(loc, a) }
    return a
  }
  const setFmt = (loc: number, fmt: string) => {
    const a = attrib(loc)
    const divisor = a.fmt.includes('/') ? a.fmt.slice(a.fmt.indexOf('/')) : ''
    a.fmt = fmt + divisor
    changed()
  }
  wrap(g, 'enableVertexAttribArray', ([loc]) => { attrib(loc as number).on = true; changed() })
  wrap(g, 'disableVertexAttribArray', ([loc]) => { attrib(loc as number).on = false; changed() })
  wrap(g, 'vertexAttribPointer', ([loc, size, type, norm]) => setFmt(loc as number, `${TYPES[type as number] ?? type}x${size}${norm ? 'n' : ''}`))
  wrap(g, 'vertexAttribIPointer', ([loc, size, type]) => setFmt(loc as number, `${TYPES[type as number] ?? type}x${size}i`))
  wrap(g, 'vertexAttribDivisor', ([loc, d]) => {
    const a = attrib(loc as number)
    const base = a.fmt.includes('/') ? a.fmt.slice(0, a.fmt.indexOf('/')) : a.fmt
    a.fmt = d ? `${base}/${d}` : base
    changed()
  })

  const layoutId = (): number => {
    if (vao.sig < 0) vao.sig = layouts.id(layoutLabel(vao.attribs))
    return vao.sig
  }
  const targetId = (): number => {
    const t = r.getRenderTarget()
    if (!t) { tgtFmt = screenFmt; return screenId }
    const n = (t as { textures?: THREE.Texture[] }).textures?.length ?? 1
    if (t === lastTarget && n === lastParts) { tgtFmt = lastFmt; return lastId }
    let c = targetIds.get(t)
    if (c === undefined || c.n !== n) targetIds.set(t, (c = { n, id: targets.id(targetLabel(t)), fmt: formats.id(targetFormat(t)) }))
    lastTarget = t
    lastParts = n
    lastId = c.id
    tgtFmt = lastFmt = c.fmt
    return lastId
  }

  // The state of the draw about to be made, set by `drawnBefore` for `timed`.
  let m = 0, lay = 0, tgt = 0
  /** drawnBefore: whether this draw's state was drawn already (or the watch is off): nearly every draw. */
  const drawnBefore = (mode: unknown): boolean => {
    if (!log.on) return true
    tgt = targetId()
    if (vao.era === era && vao.program === program && vao.target === tgt && vao.mode === mode) return true
    m = typeof mode === 'number' && mode >= 0 && mode < 8 ? mode : 7
    lay = layoutId()
    vao.era = era
    vao.program = program
    vao.target = tgt
    vao.mode = mode
    // program < 2^20, layout < 2^14, target < 2^12, mode < 2^3: 49 bits, exact in a double.
    const key = ((program * 16384 + (lay & 16383)) * 4096 + (tgt & 4095)) * 8 + m
    if (seen.has(key)) return true
    seen.add(key)
    return false
  }
  const timed = (mode: unknown, run: () => unknown): unknown => {
    let ps = programSeen.get(program)
    if (!ps) { ps = { layouts: new Set(), targets: new Set(), formats: new Set(), modes: new Set() }; programSeen.set(program, ps) }
    const newIn = ps.layouts.size === 0 ? 'program' : [!ps.layouts.has(lay) && 'layout', !ps.targets.has(tgt) && (ps.formats.has(tgtFmt) ? 'size-only' : 'format'), !ps.modes.has(m) && 'mode'].filter(Boolean).join(',')
    ps.layouts.add(lay)
    ps.targets.add(tgt)
    ps.formats.add(tgtFmt)
    ps.modes.add(m)
    const state = typeof window !== 'undefined' ? window.__it3dState : undefined
    const stage = state?.match?.stage ?? null
    if (stage === null || !SHOWN_STAGES.has(stage)) {
      log.warmed++
      return run()
    }
    log.late++
    // No GPU round trip here: a `getError` before the draw made the page wait for the GPU process's
    // whole queue (one 1516 ms on Live Fire, rc.9, 2026-12-08) and so ADDED the freezes it was there
    // to explain. The draw call's own main-thread time only; the GPU process's work for it shows as
    // a stall at the page's next synchronous call, in the freeze record whose frame holds `at`.
    const t = now()
    const out = run()
    const ms = now() - t
    if (list.length < MAX_RECORDS) {
      let filmS: number | null = null
      try { filmS = (window as { __it3dPlayer?: { now(): { seconds: number } | null } }).__it3dPlayer?.now()?.seconds ?? null } catch { filmS = null }
      const record: FirstDraw = {
        at: Math.round(t),
        ms: Math.round(ms * 10) / 10,
        stage,
        matchId: state?.matchId ?? null,
        filmS: filmS === null ? null : Math.round(filmS * 10) / 10,
        material: labelOf(drawMaterial),
        path: pathOf(drawObject),
        target: targets.names[tgt],
        layout: layouts.names[lay],
        mode: MODES[m] ?? String(mode),
        newIn,
      }
      list.push(record)
      if (record.ms >= SLOW_FIRST_DRAW_MS) console.warn(`[first-draw] ${record.ms} ms ${record.material} at ${record.path} into ${record.target}, ${record.mode}, layout ${record.layout} (new ${record.newIn})`)
    }
    return out
  }

  const wrapDraw = (target: Drawable, name: string) => {
    const f = target[name] as ((...a: unknown[]) => unknown) | undefined
    if (typeof f !== 'function') return
    // Nine places: as many as the longest of these calls takes. The context looks at no more than its call has.
    target[name] = function (this: unknown, mode: unknown, b: unknown, c: unknown, d: unknown, e: unknown, h: unknown, i: unknown, j: unknown, k: unknown) {
      return drawnBefore(mode) ? f.call(this, mode, b, c, d, e, h, i, j, k) : timed(mode, () => f.call(this, mode, b, c, d, e, h, i, j, k))
    }
  }
  for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements']) wrapDraw(g, name)
  // The multi-draw extension (BatchedMesh) draws too; its object is the same on every getExtension.
  const multi = gl.getExtension('WEBGL_multi_draw') as Drawable | null
  if (multi) for (const name of ['multiDrawArraysWEBGL', 'multiDrawElementsWEBGL', 'multiDrawArraysInstancedWEBGL', 'multiDrawElementsInstancedWEBGL']) wrapDraw(multi, name)

  return log
}
