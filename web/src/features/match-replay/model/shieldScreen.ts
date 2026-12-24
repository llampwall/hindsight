// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shieldScreen.ts — the shield bar screen (`cusc 9299c419`) evaluated from its own data (the HUD set's
 * `reticle-screens.json`, `hud["9299c419"]`, written by `internal/weaponicons/reticle_screens.go`): the
 * elements' layout, the states and animations the shield's value plays, the tint chain, and each drawn
 * quad's two-tone program inputs, in HUD canvas units (3840 x 2160, before the HUD warp).
 *
 * Drawn from it so far: the empty-shield alert, the full-screen group #8538acf3 (blend 41, tint ARGB
 * 1, 1, 0.242, 0.242): the helmet-contour glow (stack #e9508852, two 1080 x 256 two-tone quads of
 * bitmap f47d743f, the second mirrored) and the break burst (#a06468e2, bitmap 7139ad8e); and the bar,
 * the group #cd9666b3 (`shieldBarQuads`: track, cmasked fill, chase band, frame flash, recharge layers).
 *
 * CONFIRMED (the data, the exe and the program; Library hud-reticle.md and TODO item 18):
 * - Layout: the CUI rules of `reticleScreens.layoutBox` (alignment -1 stretches, else start + margin +
 *   align x (room - size), traced in the exe); a stack across lays its children side by side; a quad
 *   with `prop_scale_to_bounds` 0 is laid out at its bitmap's size, any other widget at its width and
 *   height, unset 240 x 160 (exe; see `declared` in `screenQuads`).
 * - The two-tone program (`shbc 631fd86e`, inputs named by vertex program ca7b3cad_03f2db57): mask =
 *   smooth((Max + MaxEdge - B) / 2 MaxEdge) x (1 - smooth((Min + MinEdge - B) / 2 MinEdge)), c =
 *   smooth((Cur + Edge - B) / 2 Edge), color = Right + c (Left - Right), rgb out = mask R color.rgb a
 *   with a = mask A color.a, alpha out = a (1 - Additiveness); B, R, A the bitmap's channels.
 * - Additiveness is 1 for `prop_alpha_blend_mode` 41 only (0x1415872f2).
 * - The tint chain (widget update 0x1415249a0): the node's tint combines with its parent's running
 *   tint by `prop_tint_blend_mode`: 0 multiply, 1 lerp(parent, own, w), 3 own; w the blend alpha.
 * - The running opacity multiplies down the tree unclamped (0x14152430a).
 * - The empty state: expression #43378592 "a <= 0 && !b" (a the shield, #18c0763a) plays #a9dafe19
 *   (stack opacity 1, the glow quads' Cur 0 -> 1 at 333 ms -> 0 at 666 ms, looping), its negation
 *   #ba40f348 (stack opacity 0). The burst: custom animation #092c0e96 on expression #b108c55d
 *   "a<=0 && b == 0" plays #9bf271b8 (scale 1 -> 9 x 1 -> 5, margin_top 0 -> 555, opacity 1 to
 *   433 ms then 0 at 766 ms).
 *
 * INFERRED (named, not traced):
 * - b of both expressions (#b3121981) is "shields disabled", 0 here.
 * - A node that sets no tint keeps its parent's, whatever its blend mode; the blend weight w is
 *   `prop_tint_blend_alpha` (default 0.5, CONFIRMED: the base widget constructor) times the own tint's alpha. The tint multiplies the program's
 *   color. Checked on shields_broken_from_behind.mp4 (frame 124, the glow over a dark wall at the
 *   frame's center column): green over red in linear light reads 0.19 to 0.25 where red is below
 *   clipping, against the group's 0.242; an unset tint taken as white would lerp the glow quads
 *   (mode 1, alpha 0.1) to 0.318.
 * - An unset two-tone color is opaque white; an unset Cur is 1.
 * - `prop_alpha_blend_mode` is inherited from the parent when a node sets none (the context's
 *   [ctx+0x434] is written per node; whether a child without the field keeps the parent's is not
 *   traced). The glow quads set only `prop_additive_blend`, which the exe does not read for
 *   Additiveness; under #8538acf3's 41 they add, as the video shows.
 * - A key's `fn` is its incoming segment's curve (the authored curves sit on the keys that end a
 *   change), the Blam mapping function: type 2 transition with its curve index (Library census order:
 *   linear, late, very late, early, very early, cosine, zero, one) and type 9 exponent; the curve
 *   shapes (late x^2, very late x^4, early 1 - (1 - x)^2, very early 1 - (1 - x)^4, cosine) are the
 *   names' usual reading, not decoded from the exe.
 * - A looping track (`iterations` -1) repeats over its last key's time.
 * - A textured quad's light is its bitmap's rgb times its alpha, the tint and the opacity.
 */
import { hudOpacityContext } from './hudOpacity'
import { cuiVertexColor, evalExpression, layoutBox, type Argb, type Mat, type SpecAnim, type SpecBind, type SpecNode, type SpecPart, type SpecTrack } from './reticleScreens'

/** The shield bar screen. */
export const SHIELD_SCREEN = '9299c419'
/**
 * The full-screen alert group (blend 41, the red tint): the glow and the burst. Screen 9299c419,
 * element #8538acf3, keyed by its element id (a game update can rename an element and keep its id).
 */
export const SHIELD_ALERT_GROUP = '9299c419:4bedf790c35c51db'

/**
 * The bar's group: the track, the fill (a cmask container), the chase band, the frame flash, the
 * recharge layers. Screen 9299c419, element #cd9666b3, by element id.
 */
export const SHIELD_BAR_GROUP = '9299c419:42f5e223a2a583f0'

/** The data context's values the screen reads (`shieldbardc`). */
export interface ShieldScreenInputs {
  /** The shield, 0..1. */
  shield: number
  /** How long the shield has been empty (ms), null while it is not. */
  brokenAgeMs: number | null
  /** The lagging shield the chase band runs to (the number animator #7e601067 on the shield), 0..1; the shield when absent. */
  chase?: number
  /** Whether the shield is recharging (#9e356c87). */
  recharging?: boolean
  /** The health, 0..1 (#0788ddf6: the health strip's Cur and min); 1 when absent. */
  health?: number
}

/** A two-tone quad's program inputs; colors RGBA, linear. */
export interface TwoToneProgram { cur: number; min: number; max: number; edge: number; minEdge: number; maxEdge: number; left: Argb; right: Argb }

/** One drawn quad of light (an additive quad), in canvas units. */
export interface ShieldLightQuad {
  bitmap: string
  /** Box-local (0..w, 0..h) to canvas units. */
  m: Mat
  w: number
  h: number
  flipX: boolean
  flipY: boolean
  /** The running tint, linear RGB. */
  tint: [number, number, number]
  /** The running opacity (unclamped). */
  opacity: number
  twoTone?: TwoToneProgram
  /** Whether the quad adds (blend 41: alpha out 0); a quad without the field adds. */
  additive?: boolean
  /** UV repeat (`tileu`, `tilev`): the bitmap's u, v run 0..tile across the box, wrapping. */
  tile?: [number, number]
  /** The cmask quads (the container's explicit_shader `prop_cmask`): the quad's output times their alpha. */
  clip?: ShieldLightQuad[]
  /** The quad's custom geometry (`prop_custom_geo`, an rtgo id), drawn instead of the box (`hudWires.ts`). */
  geo?: string
}

const mul = (m: Mat, n: Mat): Mat => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]]
const translate = (x: number, y: number): Mat => [1, 0, 0, 1, x, y]

const QUADS = new Set(['fui_textured_quad_widget', 'fui_two_tone_gradient_quad_widget', 'fui_meter_two_tone_quad_widget'])
const LAYOUT = new Set(['layout_container_widget', 'container_widget', 'stacked_layout_container_widget'])
const STACK = 'stacked_layout_container_widget'
const ADDITIVE = 41

/** The shield's data context fields, by name hash (the names do not hash-resolve). */
const CTX_SHIELD = '#18c0763a'
const CTX_DISABLED = '#b3121981'
/** INFERRED "recharging": it shows the recharge layers (#d40d2706) and switches the fill's tint state group. */
const CTX_RECHARGING = '#9e356c87'
/** INFERRED the recharge's progress (it drives the recharge layers' Cur), taken as the shield. */
const CTX_RECHARGE = '#a5c02a70'
/** The health: the Cur of the strip's quads (#28cfebae, #9b72b82f, #99f777cc) and the min of the lost band. */
const CTX_HEALTH = '#0788ddf6'

/**
 * The health strip's group under the bar (tint ARGB 1, 0.553, 0.784, 1, blend 1): a black backing
 * (#28cfebae: tint 0, multiply; normal blend), the health lost in red (#9b72b82f: own tint 1, 0.242,
 * 0.242, blend 41, additive) and the health (#99f777cc: normal blend, its `prop_additive_blend` 1 not
 * read for Additiveness and no blend 41 above it; tint lerped from the group's toward the tint of
 * the animation #91607cab, whose input is the shield: ARGB (1, 1, 0.721, 0.249) at weight 1 with
 * the shield empty, white at weight 0.65 with it full). All on bitmap 30099cc7. Screen 9299c419,
 * element #7d136844, by element id.
 */
export const SHIELD_HEALTH_GROUP = '9299c419:4b3628b4d166ad55'
/** The two expressions whose truth is "the shield is empty": screen 9299c419, #43378592 and #b108c55d, by element id. */
export const SHIELD_EMPTY_EXPRESSIONS = ['9299c419:401b8955609941d4', '9299c419:4978631d75c95cb4'] as const
const EMPTY_EXPRESSIONS = new Set<string>(SHIELD_EMPTY_EXPRESSIONS)

function defaultReal(prop: string): number {
  switch (prop) {
    case 'prop_opacity': case 'prop_visible': case 'prop_scale_x': case 'prop_scale_y':
    case 'prop_current_meter_value': case 'prop_max_meter_value': return 1
    // CONFIRMED: the base widget constructor (0x14151fd80) sets the tint blend alpha to 0.5.
    case 'prop_tint_blend_alpha': return 0.5
    default: return 0
  }
}

/**
 * mappingCurve: a key's `fn` (hex bytes of a Blam mapping function: +0 type, +0x1c the sub-function's
 * size, +0x20 the sub-function) at x in 0..1; linear when empty or not read. See the header.
 */
export function mappingCurve(fn: string | undefined, x: number): number {
  if (!fn || fn.length < 0x2c * 2) return x
  const byte = (i: number) => parseInt(fn.slice(2 * i, 2 * i + 2), 16)
  const u32 = (i: number) => (byte(i) | (byte(i + 1) << 8) | (byte(i + 2) << 16) | (byte(i + 3) << 24)) >>> 0
  const f32 = (i: number) => { const v = new DataView(new ArrayBuffer(4)); v.setUint32(0, u32(i), true); return v.getFloat32(0, true) }
  const t = Math.min(1, Math.max(0, x))
  const type = byte(0)
  if (type === 2) {
    switch (u32(0x20)) {
      case 1: return t * t
      case 2: return t ** 4
      case 3: return 1 - (1 - t) ** 2
      case 4: return 1 - (1 - t) ** 4
      case 5: return (1 - Math.cos(Math.PI * t)) / 2
      case 6: return 0
      case 7: return 1
      default: return t
    }
  }
  if (type === 9) {
    const lo = f32(0x20), hi = f32(0x24), e = f32(0x28)
    return lo + (hi - lo) * (e > 0 ? t ** e : t)
  }
  return t
}

/** trackAt: a track's value at `t` ms (looping when it repeats, each segment through its key's curve; a first key after 0 starts from `from`). */
export function trackAt(tr: SpecTrack, t: number, from: number[]): number[] {
  const keys = tr.keys
  if (keys.length === 0) return from
  const end = keys[keys.length - 1][0]
  let at = t
  if (tr.iterations === -1 && end > 0 && at > end) at %= end
  const lead = keys[0][0] > 0
  const ks = lead ? [[0, ...from], ...keys] : keys
  const fns = lead ? ['', ...(tr.fn ?? [])] : tr.fn ?? []
  if (at <= ks[0][0]) return ks[0].slice(1)
  for (let i = 1; i < ks.length; i++) {
    if (at <= ks[i][0]) {
      const a = ks[i - 1], b = ks[i]
      const u = mappingCurve(fns[i], b[0] > a[0] ? (at - a[0]) / (b[0] - a[0]) : 1)
      return a.slice(1).map((v, j) => v + (b[j + 1] - v) * u)
    }
  }
  return ks[ks.length - 1].slice(1)
}

/** The screen indexed once per served part. */
interface Indexed {
  nodes: Map<string, SpecNode>
  children: Map<string, SpecNode[]>
  roots: SpecNode[]
  binds: Map<string, SpecBind>
  anims: Map<string, SpecAnim>
  exprs: Map<string, string>
}
const indexes = new WeakMap<SpecPart, Indexed>()
function indexOf(part: SpecPart): Indexed {
  const hit = indexes.get(part)
  if (hit) return hit
  const nodes = new Map<string, SpecNode>()
  for (const n of part.nodes) nodes.set(n.id, n)
  const children = new Map<string, SpecNode[]>(), roots: SpecNode[] = []
  for (const n of nodes.values()) {
    if (n.parent && nodes.has(n.parent)) { const l = children.get(n.parent) ?? []; l.push(n); children.set(n.parent, l) } else roots.push(n)
  }
  for (const l of children.values()) l.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  roots.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const binds = new Map<string, SpecBind>()
  for (const b of part.binds) if (!b.target.startsWith('anim:')) binds.set(`${b.target}|${b.prop}`, b)
  const anims = new Map<string, SpecAnim>()
  for (const a of part.anims) if (a.tracks?.length || !anims.get(a.name)?.tracks?.length) anims.set(a.name, a)
  const exprs = new Map<string, string>()
  for (const e of part.exprs) exprs.set(e.id, e.text)
  const out = { nodes, children, roots, binds, anims, exprs }
  indexes.set(part, out)
  return out
}

/** The canvas the screen is laid out in. */
const CANVAS_W = 3840
const CANVAS_H = 2160

/**
 * shieldLightQuads: the additive quads of the alert group (`SHIELD_ALERT_GROUP`) at `inputs`, in
 * paint order; empty while nothing of it shows.
 */
export function shieldLightQuads(part: SpecPart, inputs: ShieldScreenInputs, bitmapSize: (bitmap: string) => [number, number] | null): ShieldLightQuad[] {
  return screenQuads(part, inputs, bitmapSize, SHIELD_ALERT_GROUP, false)?.quads ?? []
}

/**
 * shieldBarQuads: every quad of the bar's group (`SHIELD_BAR_GROUP`) at `inputs`, in paint order,
 * in the group's own units (its box at the origin, `w` x `h`), each with its blend (normal or
 * additive), its running tint and opacity, its two-tone program and its cmask; null when the screen
 * has no such group.
 */
export function shieldBarQuads(part: SpecPart, inputs: ShieldScreenInputs, bitmapSize: (bitmap: string) => [number, number] | null): { quads: ShieldLightQuad[]; w: number; h: number } | null {
  return screenQuads(part, inputs, bitmapSize, SHIELD_BAR_GROUP, true)
}

/**
 * shieldHealthQuads: every quad of the health strip's group (`SHIELD_HEALTH_GROUP`) at `inputs`
 * (the shield drives its tint, the health its fill), as `shieldBarQuads` gives the bar's.
 */
export function shieldHealthQuads(part: SpecPart, inputs: ShieldScreenInputs, bitmapSize: (bitmap: string) => [number, number] | null): { quads: ShieldLightQuad[]; w: number; h: number } | null {
  return screenQuads(part, inputs, bitmapSize, SHIELD_HEALTH_GROUP, true, true)
}

/**
 * screenLightQuads: the additive quads of any group `groupId` (its element id) of a served HUD screen, laid out from
 * the canvas root down with the tint and opacity chains above (the alert's walk, `shieldLightQuads`),
 * at rest; empty when the screen has no such group.
 */
export function screenLightQuads(part: SpecPart, groupId: string, bitmapSize: (bitmap: string) => [number, number] | null): ShieldLightQuad[] {
  return screenQuads(part, { shield: 1, brokenAgeMs: null }, bitmapSize, groupId, false)?.quads ?? []
}

/** A box on the HUD canvas (units, y down). */
export interface CanvasBox { x: number; y: number; w: number; h: number }

/**
 * shieldGroupBox: where the screen's layout rule (`layoutBox`, from the canvas root down) puts the
 * group `groupId` (its element id) on the HUD canvas, before the warp; null when the screen has no such group. The
 * bar's group (`SHIELD_BAR_GROUP`) lands at (1480, 80, 880 x 64): the panel #cca12790 at the canvas's
 * 120 padding less its margin_top 120 (y 0), the row #5274dfaf at margin_top 80, the group at its top.
 */
export function shieldGroupBox(part: SpecPart, groupId: string, bitmapSize: (bitmap: string) => [number, number] | null): CanvasBox | null {
  let found: CanvasBox | null = null
  screenQuads(part, { shield: 1, brokenAgeMs: null }, bitmapSize, groupId, false, false, (b) => { found = b })
  return found
}

function screenQuads(part: SpecPart, inputs: ShieldScreenInputs, bitmapSize: (bitmap: string) => [number, number] | null, groupId: string, all: boolean, inputAnims = false, onBox?: (box: CanvasBox) => void): { quads: ShieldLightQuad[]; w: number; h: number } | null {
  const s = indexOf(part)
  const shieldNow = Math.max(0, Math.min(1, inputs.shield))
  const healthNow = Math.max(0, Math.min(1, inputs.health ?? 1))
  const ctxValue = (name: string): number | undefined => {
    if (name === CTX_SHIELD) return shieldNow
    if (name === CTX_HEALTH) return healthNow
    if (name === CTX_DISABLED) return 0
    if (name === CTX_RECHARGING) return inputs.recharging ? 1 : 0
    if (name === CTX_RECHARGE) return shieldNow
    if (name === 'hudopacity') return hudOpacityContext()
    if (name === 'isvisible') return 1
    return undefined
  }
  const animated = new Map<string, number[]>()
  const visiting = new Set<string>()
  const real = (id: string, prop: string, fallback = defaultReal(prop)): number => {
    const a = animated.get(`${id}|${prop}`)
    if (a) return a[0]
    const b = s.binds.get(`${id}|${prop}`)
    if (b) { const v = sourceValue(b, `${id}|${prop}`); if (typeof v === 'number') return v }
    return s.nodes.get(id)?.r?.[prop] ?? fallback
  }
  const color = (id: string, prop: string): Argb | undefined => {
    const a = animated.get(`${id}|${prop}`)
    if (a) return a as Argb
    return s.nodes.get(id)?.c?.[prop]
  }
  const sourceValue = (b: SpecBind, key: string): number | undefined => {
    if (visiting.has(key)) return undefined
    visiting.add(key)
    try {
      const src = b.sourceNode ? s.nodes.get(b.sourceNode) : undefined
      if (b.ctx || !src || src.type === 'shieldbardc' || b.sourceType === 'shieldbardc' || b.sourceType === 'hudvisibilitydc') return ctxValue(b.source)
      if (src.type === 'expression' && b.source === 'prop_result_value') {
        const text = s.exprs.get(src.id)
        if (text === undefined) return undefined
        const vars: Record<string, number> = {}
        for (const v of ['a', 'b', 'c', 'd', 'e']) vars[v] = real(src.id, `prop_variable_${v}`, 0)
        return evalExpression(text, vars)
      }
      // A number animator that follows the shield (#7e601067: its current value bound to it) lags
      // behind it: the chase band's far end.
      if (src.type === 'number_animator' && b.source === 'prop_animated_value') {
        const cur = s.binds.get(`${src.id}|prop_current_value`)
        if (cur && (cur.source === CTX_SHIELD)) return Math.max(0, Math.min(1, inputs.chase ?? shieldNow))
        // INFERRED: an animator on the health taken at the health (no lost-health band drawn yet).
        if (cur && cur.source === CTX_HEALTH) return healthNow
      }
      return undefined
    } finally { visiting.delete(key) }
  }
  const baseOf = (tr: SpecTrack): number[] => {
    const n = s.nodes.get(tr.node)
    if (tr.color) return n?.c?.[tr.prop] ?? [1, 1, 1, 1]
    return [n?.r?.[tr.prop] ?? defaultReal(tr.prop)]
  }
  const play = (anim: SpecAnim | undefined, t: number) => {
    for (const tr of anim?.tracks ?? []) animated.set(`${tr.node}|${tr.prop}`, trackAt(tr, t, baseOf(tr)))
  }
  // How long the source of a trigger has held: the empty expressions since the shield emptied; any
  // other long ago (its animation at its end).
  const ageOf = (node: SpecNode | undefined) => (node && EMPTY_EXPRESSIONS.has(node.id) ? inputs.brokenAgeMs ?? Infinity : Infinity)

  // The states whose trigger reads a value known here: active when it holds (`conv` 1: when it does not).
  for (const st of part.states) {
    const tr = st.trigger
    if (st.context || !tr.source || tr.source.startsWith('#0000')) continue
    const conv = tr.conv ?? 0
    if (conv > 1) continue
    const v = sourceValue(tr, `state|${st.group}|${st.anim.name}`)
    if (typeof v !== 'number') continue
    const on = (v !== 0) !== (conv === 1)
    if (!on) continue
    const src = tr.sourceNode ? s.nodes.get(tr.sourceNode) : undefined
    play(st.anim, conv === 1 ? Infinity : ageOf(src))
  }
  // Custom animations on a bound trigger play from the trigger's rise.
  for (const n of s.nodes.values()) {
    if (n.type !== 'custom_animation') continue
    const b = s.binds.get(`${n.id}|prop_trigger`)
    if (!b) continue
    const v = sourceValue(b, `${n.id}|prop_trigger`)
    if (!v) continue
    play(s.anims.get(n.t?.prop_trigger_on_animation_name ?? ''), ageOf(b.sourceNode ? s.nodes.get(b.sourceNode) : undefined))
  }
  // Animations driven by a value (`prop_animation_input` bound, the animation's input 1), played at
  // the value's place along their keys: INFERRED 0..1 spans 0 to the last key's time (#91607cab keys
  // 0 and 999/1000 ms). Only where asked: the bar's own (#3851e8fa, #86dce405) are not drawn yet.
  if (inputAnims) for (const b of part.binds) {
    if (!b.target.startsWith('anim:') || b.prop !== 'prop_animation_input') continue
    const anim = s.anims.get(b.target.slice('anim:'.length))
    if (!anim?.tracks?.length) continue
    const v = sourceValue(b, `${b.target}|prop_animation_input`)
    if (typeof v !== 'number') continue
    const end = Math.max(0, ...anim.tracks.map((tr) => tr.keys[tr.keys.length - 1]?.[0] ?? 0))
    play(anim, Math.max(0, Math.min(1, v)) * end)
  }

  const group = s.nodes.get(groupId)
  if (!group) return null
  const shown = (id: string) => real(id, 'prop_visible', 1) !== 0
  const across = (id: string) => real(id, 'prop_orientation', 0) === 1
  const margins = (id: string, x: boolean) => (x ? real(id, 'prop_margin_left', 0) + real(id, 'prop_margin_right', 0) : real(id, 'prop_margin_top', 0) + real(id, 'prop_margin_bottom', 0))
  const bitmapOf = (n: SpecNode | undefined) => (n && QUADS.has(n.type) ? n.t?.prop_bitmap_reference?.replace(/^bitm:/, '') : undefined)
  // A quad's size (CONFIRMED, exe): with `prop_scale_to_bounds` 0 its content's, the bitmap's own
  // size (the quad's size vfunc 0x14157bd40 -> 0x14157b910 takes the content size, vfunc +0x220 =
  // 0x14157a620 / 0x14157c250, the bitmap's size times a scale the constructor sets to 1, while flag
  // bit 19 is clear; `prop_scale_to_bounds` is that bit, setter 0x14157b0c0, set by default in the
  // quad constructor 0x14157b1d0); otherwise its width and height. An unset width is 240 and an
  // unset height 160 (the base widget constructor 0x14151fd80), for containers too.
  const nativeSize = (id: string): [number, number] | null => {
    if (real(id, 'prop_scale_to_bounds', 1) !== 0) return null
    const b = bitmapOf(s.nodes.get(id))
    return b ? bitmapSize(b) : null
  }
  const declared = (id: string, x: boolean): number => {
    const own = nativeSize(id)
    if (own) return own[x ? 0 : 1]
    const v = real(id, x ? 'prop_width' : 'prop_height', NaN)
    return Number.isNaN(v) ? (x ? 240 : 160) : v
  }
  const sizeOf = (id: string, x: boolean, depth = 0): number => {
    const fits = real(id, x ? 'prop_resize_width_to_content' : 'prop_resize_height_to_content', 0) !== 0
    if (!fits || depth > 8) return declared(id, x)
    const kids = (s.children.get(id) ?? []).filter((c) => shown(c.id))
    const each = kids.map((c) => sizeOf(c.id, x, depth + 1) + margins(c.id, x))
    if (s.nodes.get(id)?.type === STACK && across(id) === x) return each.reduce((a, b) => a + b, 0)
    return each.length ? Math.max(...each) : 0
  }
  const sized = (id: string, prop: string, fallback?: number) => {
    if (prop === 'prop_width' || prop === 'prop_height') return sizeOf(id, prop === 'prop_width')
    return real(id, prop, fallback)
  }
  // The cmask a container's explicit shader names (`prop_shader` -> explicit_shader `prop_cmask`).
  const cmaskOf = (n: SpecNode): string | undefined => {
    const sh = n.t?.prop_shader ? s.nodes.get(n.t.prop_shader) : undefined
    return sh?.type === 'explicit_shader' ? sh.t?.prop_cmask : undefined
  }

  type Frame = { m: Mat; w: number; h: number; pad: [number, number, number, number] }
  const walk = (out: ShieldLightQuad[], n: SpecNode, parent: Frame, opacity: number, tint: [number, number, number], blend: number, inGroup: boolean, clip: ShieldLightQuad[] | undefined, slot?: { x: boolean; at: number; size: number }) => {
    if (!LAYOUT.has(n.type) && !QUADS.has(n.type)) return
    if (!shown(n.id)) return
    const op = opacity * Math.max(0, real(n.id, 'prop_opacity', 1))
    if (op <= 0) return
    const own = color(n.id, 'prop_tint_color')
    const mode = real(n.id, 'prop_tint_blend_mode', 0)
    const w = own ? Math.max(0, Math.min(1, real(n.id, 'prop_tint_blend_alpha') * own[0])) : 0
    const ownRgb = own ? [own[1], own[2], own[3]].map((v) => Math.max(0, Math.min(1, v))) as [number, number, number] : tint
    const ink: [number, number, number] = !own ? tint : mode === 3 ? ownRgb : mode === 1 ? [0, 1, 2].map((i) => tint[i] + (ownRgb[i] - tint[i]) * w) as [number, number, number] : [tint[0] * ownRgb[0], tint[1] * ownRgb[1], tint[2] * ownRgb[2]]
    const myBlend = n.r && 'prop_alpha_blend_mode' in n.r ? n.r.prop_alpha_blend_mode : blend
    const box = layoutBox(sized, n.id, parent.w, parent.h, parent.pad)
    if (slot?.x) { box.x = slot.at; box.w = slot.size } else if (slot) { box.y = slot.at; box.h = slot.size }
    // The content size holds even where the quad stretches (0x14157b910 replaces the stretched size).
    const native = QUADS.has(n.type) ? nativeSize(n.id) : null
    if (native) { box.w = native[0]; box.h = native[1] }
    const px = real(n.id, 'prop_pivot_x', 0) * box.w, py = real(n.id, 'prop_pivot_y', 0) * box.h
    const rot = (real(n.id, 'prop_rotation_z', 0) * Math.PI) / 180
    const sx = real(n.id, 'prop_scale_x', 1), sy = real(n.id, 'prop_scale_y', 1)
    const cos = Math.cos(rot), sin = Math.sin(rot)
    const m = mul(mul(mul(parent.m, translate(box.x + px, box.y + py)), [cos * sx, sin * sx, -sin * sy, cos * sy, 0, 0]), translate(-px, -py))
    const inside = inGroup || n.id === group.id
    if (inside && QUADS.has(n.type) && (all || myBlend === ADDITIVE)) {
      const bitmap = bitmapOf(n)
      if (bitmap) {
        const rgba = (c: Argb | undefined): Argb => (c ? [c[1], c[2], c[3], c[0]] : [1, 1, 1, 1])
        // Every CUI quad's color reaches its program times the running tint, packed to 8 bits and
        // sRGB-decoded by the CUI vertex program (`cuiVertexColor`): a two-tone or meter quad's two
        // colors (its tint is then in them), a textured quad's tint.
        const gradient = n.type === 'fui_two_tone_gradient_quad_widget'
        const vertex = (c: Argb): Argb => cuiVertexColor([c[0] * ink[0], c[1] * ink[1], c[2] * ink[2], c[3]] as Argb)
        const twoTone = n.type !== 'fui_textured_quad_widget' ? {
          cur: real(n.id, 'prop_current_meter_value'), min: real(n.id, 'prop_min_meter_value'), max: real(n.id, 'prop_max_meter_value'),
          edge: real(n.id, 'prop_edge_filter_amount', 0), minEdge: real(n.id, 'minedgefilteramount', 0), maxEdge: real(n.id, 'maxedgefilteramount', 0),
          left: vertex(rgba(color(n.id, 'prop_color_left'))), right: vertex(rgba(color(n.id, 'prop_color_right'))),
        } : undefined
        const qm = m, qw = box.w, qh = box.h
        const tu = real(n.id, 'tileu', 0), tv = real(n.id, 'tilev', 0)
        const drawsTwoTone = !!twoTone && (all || gradient)
        out.push({
          bitmap, m: qm, w: qw, h: qh, flipX: real(n.id, 'prop_bitmap_flipx', 0) !== 0, flipY: real(n.id, 'prop_bitmap_flipy', 0) !== 0, tint: drawsTwoTone ? [1, 1, 1] : cuiVertexColor(ink), opacity: op,
          ...(drawsTwoTone ? { twoTone } : {}),
          ...(all ? { additive: myBlend === ADDITIVE } : {}),
          ...(all && (tu > 0 || tv > 0) ? { tile: [tu || 1, tv || 1] as [number, number] } : {}),
          ...(clip ? { clip } : {}),
          ...(n.t?.prop_custom_geo ? { geo: n.t.prop_custom_geo.replace(/^rtgo:/, '') } : {}),
        })
      }
    }
    const pad: [number, number, number, number] = [real(n.id, 'prop_padding_left', 0), real(n.id, 'prop_padding_top', 0), real(n.id, 'prop_padding_right', 0), real(n.id, 'prop_padding_bottom', 0)]
    const frame = { m, w: box.w, h: box.h, pad }
    // A cmask: its subtree is not drawn, its quads clip the container's other children.
    const maskId = all ? cmaskOf(n) : undefined
    let kidsClip = clip
    if (maskId) {
      const mask = s.nodes.get(maskId)
      const masks: ShieldLightQuad[] = []
      if (mask) walk(masks, mask, frame, 1, [1, 1, 1], 0, true, undefined)
      kidsClip = masks.map((q) => ({ ...q, additive: false }))
    }
    const kids = (s.children.get(n.id) ?? []).filter((c) => shown(c.id) && c.id !== maskId)
    if (n.type === STACK) {
      const x = across(n.id)
      let at = x ? pad[0] : pad[1]
      for (const c of kids) {
        const size = sizeOf(c.id, x)
        const start = real(c.id, x ? 'prop_margin_left' : 'prop_margin_top', 0)
        walk(out, c, frame, op, ink, myBlend, inside, kidsClip, { x, at: at + start, size })
        at += start + size + real(c.id, x ? 'prop_margin_right' : 'prop_margin_bottom', 0)
      }
    } else for (const c of kids) walk(out, c, frame, op, ink, myBlend, inside, kidsClip)
  }

  const out: ShieldLightQuad[] = []
  if (all) {
    // In the group's own units: its box at the origin (its ancestors set no tint; their running
    // opacity, the root's `hudopacity` binding included, multiplies in unclamped).
    let above = 1
    for (let n = group.parent ? s.nodes.get(group.parent) : undefined; n; n = n.parent ? s.nodes.get(n.parent) : undefined) above *= Math.max(0, real(n.id, 'prop_opacity', 1))
    const gw = sizeOf(group.id, true), gh = sizeOf(group.id, false)
    const own = { ...group, r: { ...group.r, prop_horizontal_alignment: 0, prop_vertical_alignment: 0, prop_margin_left: 0, prop_margin_top: 0, prop_position_x: 0, prop_position_y: 0 } }
    s.nodes.set(group.id, own)
    try { walk(out, own, { m: [1, 0, 0, 1, 0, 0], w: gw, h: gh, pad: [0, 0, 0, 0] }, above, [1, 1, 1], 0, true, undefined) } finally { s.nodes.set(group.id, group) }
    return { quads: out, w: gw, h: gh }
  }
  // Only the branch that leads to the group is walked.
  const leads = new Set<string>()
  for (let n: SpecNode | undefined = group; n; n = n.parent ? s.nodes.get(n.parent) : undefined) leads.add(n.id)
  const walkTo = (n: SpecNode, parent: Frame, opacity: number, tint: [number, number, number], blend: number) => {
    if (n.id === group.id) {
      if (!onBox) return walk(out, n, parent, opacity, tint, blend, true, undefined)
      // The chain above the group sets no scale or rotation: its frame is a translation.
      const box = layoutBox(sized, n.id, parent.w, parent.h, parent.pad)
      onBox({ x: parent.m[4] + box.x, y: parent.m[5] + box.y, w: box.w, h: box.h })
      return
    }
    if (!leads.has(n.id) || !shown(n.id)) return
    const op = opacity * Math.max(0, real(n.id, 'prop_opacity', 1))
    if (op <= 0) return
    const box = layoutBox(sized, n.id, parent.w, parent.h, parent.pad)
    const pad: [number, number, number, number] = [real(n.id, 'prop_padding_left', 0), real(n.id, 'prop_padding_top', 0), real(n.id, 'prop_padding_right', 0), real(n.id, 'prop_padding_bottom', 0)]
    const own = color(n.id, 'prop_tint_color')
    const ink: [number, number, number] = own ? [tint[0] * own[1], tint[1] * own[2], tint[2] * own[3]] : tint
    const myBlend = n.r && 'prop_alpha_blend_mode' in n.r ? n.r.prop_alpha_blend_mode : blend
    for (const c of s.children.get(n.id) ?? []) walkTo(c, { m: mul(parent.m, translate(box.x, box.y)), w: box.w, h: box.h, pad }, op, ink, myBlend)
  }
  for (const r of s.roots) walkTo(r, { m: [1, 0, 0, 1, 0, 0], w: CANVAS_W, h: CANVAS_H, pad: [0, 0, 0, 0] }, 1, [1, 1, 1], 0)
  return { quads: out, w: CANVAS_W, h: CANVAS_H }
}
