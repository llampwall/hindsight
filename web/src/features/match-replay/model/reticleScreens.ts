// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * reticleScreens.ts — THE GAME'S HIP RETICLES, drawn from their CUI screens.
 *
 * Each weapon's `weap` names its hip reticle screen (`cusc`, `player interface/hip fire reticle
 * screen reference`), and every one of them instantiates the shared reticle template cusc b12b25bd,
 * which holds the hit ticks (`hit_tick_list`) and the kill marker. The HUD set serves those screens as
 * `reticle-screens.json` (Go `weaponicons.ReticleScreens`, read from the user's install with himap's
 * CUI reader): elements with their values, bindings to the weapon's data context (`weaponreticledc`),
 * expressions, states and animations, in Res4k canvas units (3840 x 2160). Every weapon draws its own
 * screen whole; there is no drawn stand-in and no weapon list. Until the file answers no reticle draws.
 *
 * This module lays a screen out and turns it into flat primitives (filled polygons, polylines,
 * images) in canvas units around the screen center; `paintReticleScreen` draws them on a 2D canvas,
 * for the live HUD (`ReplayHud3d`) and the video export (`exportHud`) alike.
 *
 * CONFIRMED (tags): the elements, their values, the resources (`cure`), the bindings, the hit and
 * kill animations and states, the tick persist time (uihg `hit tick persist time` 0.25 s).
 * INFERRED (how the engine reads them, self-consistent with the BR75 4K screenshot): the layout rules
 * (`layoutBox`), a line starting at its box's origin along `angle`, the tapers as lengths, an arc's
 * angles from 12 o'clock clockwise, `strokealignment` 2 as outside, a single-key track starting from
 * the un-animated value, linear keys, the outline shader as a dark stroke under its subtree, and the
 * cone sizes (`reticleCones`).
 */
import { GAME_FOV_DEFAULT, verticalFovOf } from './fovLogic'
import { hudOpacityContext } from './hudOpacity'
import { setServedHudWarps, type ServedHudWarp } from './hudWarp'
import { type CornerLayout, parseCornerLayout } from './weaponCornerLayout'

/**
 * A mapping function as the HUD set writes it (Go `library.MappingFunction`): type (0 identity, 1
 * constant, 2 transition, 8 multi-spline), output range and, for a multi-spline, its curves.
 */
export interface PenaltyFunction {
  type: number
  min: number
  max: number
  ranged?: boolean
  curves?: { end: number; coefs: number[]; start?: number; width?: number; exponent?: number }[][]
}

/** A color as the tags store it: alpha, red, green, blue, 0..1. */
export type Argb = [number, number, number, number]

export interface SpecNode {
  id: string
  parent?: string
  order?: number
  type: string
  name: string
  screen: string
  /** Reals and longs (resources resolved). */
  r?: Record<string, number>
  /** Colors. */
  c?: Record<string, Argb>
  /** Tag references ("bitm:eb1ce02e"), string ids and element references. */
  t?: Record<string, string>
}
/** `cmp`: a "compare long" conversion's (operator, value) pairs (conversion 2; format 18). */
export interface SpecBind { target: string; prop: string; source: string; sourceNode?: string; sourceType?: string; conv?: number; cmp?: readonly (readonly [number, number])[]; ctx?: boolean; screen: string }
/** One animated property: keys are [ms, value] or, for a color, [ms, a, r, g, b], absolute times. */
export interface SpecTrack { node: string; prop: string; color?: boolean; ending?: number; iterations?: number; keys: number[][]; fn?: string[] }
export interface SpecAnim { name: string; input: number; screen: string; tracks: SpecTrack[] | null }
export interface SpecState { group: string; context?: string; trigger: SpecBind; anim: SpecAnim }
export interface SpecExpr { id: string; text: string }
export interface SpecPart { nodes: SpecNode[]; binds: SpecBind[]; exprs: SpecExpr[]; anims: SpecAnim[]; states: SpecState[] }
export interface WeaponReticle {
  weap: string
  screen: string
  /** `Aim Assist Diameter In Pixels` [min, max]: the aim cone's bounds (0, 0 = unbounded). */
  aimAssistPixels: [number, number]
  /** `Bloom Diameter In Pixels` [min, max]. */
  bloomPixels: [number, number]
  /** `aim assist/autoaim angle` (radians). */
  autoaimAngle: number
  /** The first barrel's `projectile error/error angle` [min, max] (radians); 0, 0 without a barrel. */
  errorAngle: [number, number] | null
  /**
   * The first barrel's live error (`reticleBloom.ts`): `errorDecel` the error fraction lost per second
   * (`runtime error deceleration rate`), `firingPenalty` / `crouchedPenalty` the fraction a shot adds as
   * a mapping function of the fraction before it (absent: the block is empty, a shot adds nothing).
   */
  errorDecel?: number
  firingPenalty?: PenaltyFunction
  crouchedPenalty?: PenaltyFunction
  /** `player interface/ui flags`: bit 4 Don't animate bloom, bit 5 Don't animate Aim Assist. */
  uiFlags: number
  /** The weapon screen's own part (its elements, the template elements it changes, its bindings...). */
  spec: SpecPart
  /** Its sight's screen (`west` 0x1b8), a key of `ReticleScreens.scopes`; absent without one. */
  scope?: string
  /** Its sight's zoom levels (index = level - 1). */
  mags?: number[]
  /**
   * Its sight's ADS fraction fields (format 10, Go `Sight`): `adsEnabled` west +0x188 "ads state
   * enabled fraction", `adsCurve` west +0x18c "ads enabled to complete" and `adsCurveClamp` its header
   * byte +1 bit 2. They give the zoom divisor's t (`reticleBloom.adsEnabledFraction`).
   */
  adsEnabled?: number
  adsCurve?: PenaltyFunction
  adsCurveClamp?: boolean
  /** weap +0xa40 "aim assist/flags": bit 0 skips the aim cone's zoom divisor (0x140613c04). */
  aimAssistFlags?: number
  /** The rounds its first magazine holds loaded (the weap tag's `rounds loaded maximum`); absent without one. */
  magazine?: number
  /** The weap tag was read and has no `magazines` entry (format 23): no magazine count, ever. Absent with no `magazine`: not read. */
  noMagazine?: boolean
  /** Its first charging trigger's charging time in seconds (format 22); absent for a weapon that does not charge. */
  chargeSeconds?: number
}
/** reticle-screens.json: the template, the weapons, and the HUD set's file of each bitmap they draw. */
export interface ReticleScreens {
  template: SpecPart
  weapons: Record<string, WeaponReticle>
  bitmaps?: Record<string, string>
  scopes?: Record<string, SpecPart>
  /** Each bitmap's own size [w, h] (sprite frames keyed "<id>#<frame>"): a quad that sets no size has it. */
  bitmapSizes?: Record<string, [number, number]>
  /** The text widgets' strings by `prop_text_id` ("#6e748641": "Mag"), from the screens' string lists. */
  strings?: Record<string, string>
  /** The HUD's own screens read whole (the shield bar's `9299c419`), by screen id; absent before format 6. */
  hud?: Record<string, SpecPart>
  /** The HUD globals' warp entries (`uihg 0000397e` warp params) by name; absent before format 11. */
  warps?: Record<string, ServedHudWarp>
  /** The weapon corner's layout record by screen id (weaponCornerLayout.ts); absent before format 12. */
  layout?: Record<string, unknown>
}

/** The hit tick's life on screen: uihg 0000397e `hit tick persist time`, 0.25 s. */
export const HIT_TICK_PERSIST_MS = 250
/** The overlay animations the events play (template b12b25bd). */
export const HIT_IN_ANIMATION = 'hit_in_animation'
/**
 * The hit tick item's out animation (template b12b25bd, #079beb0a): played when the item leaves the
 * list at the persist time. Its three tracks (container #14292226 110 x 110, opacity 0) each hold one
 * key at 0 ms, so it hides the tick at once: the list item ends at 250 ms, where `hit_in_animation`'s
 * 333 ms fade has reached 0.25 (libtool cui b12b25bd; hud-reticle.md "The hit tick").
 */
export const HIT_OUT_ANIMATION = 'hit_out_animation'
/** The kill marker's animation (its name's string id is not in the vocabulary: #7735873d). */
export const KILL_ANIMATION = '#7735873d'
/**
 * The reticle's intro (template root #94ade9b1, overlay animation #0e73db54): pivot at the center,
 * scale 1.4 -> 1 and opacity 0 -> 1 over 1667 ms. The screen plays it when it is shown, so at each
 * weapon brought into hand and at spawn (`ReticleMoment.drawn`). Its twin #5c52892c is the out
 * (1 -> 1.4, opacity -> 0 at 733 ms, an eased transition); the viewer swaps screens at the hand
 * change and does not play it.
 */
export const RETICLE_IN_ANIMATION = '#0e73db54'
/** The data context property the template's #c1331299 pair switches on: the reticle at 1 or 0.35. */
export const CAN_SHOOT_SOURCE = 'canshootweapon'
/** The kill marker's length: its animation's last key (933 ms). */
export const KILL_MARKER_MS = 933
/** The template's hit tick list (b12b25bd `hit_tick_list`) and the kill marker's container (#2428981b), by element id. */
export const HIT_TICK_LIST = 'b12b25bd:49796c72c0de3b5e'
export const KILL_CONTAINER = 'b12b25bd:4cfc99344774eb29'
/** The reticle body (its tint is `reticletintcolor`, the red-on-target ink). */
export const RETICLE_BODY = 'b12b25bd:4ddf3892262e15d4'

/** The canvas the screens are laid out in (Res4k). */
export const CANVAS_W = 3840
export const CANVAS_H = 2160

/** The kind of hit the tick shows (the hit tick item's states). */
export type HitTickKind = 'other' | 'friendly' | 'headshot'
const HIT_STATE_SOURCE: Record<HitTickKind, string> = { other: 'ishitother', friendly: 'ishitfriendly', headshot: 'ishitenemyheadshotorcritical' }

/** One weapon's screen, merged with the template and indexed. */
export interface ReticleScreen {
  key: string
  weapon: WeaponReticle
  nodes: Map<string, SpecNode>
  children: Map<string, SpecNode[]>
  roots: SpecNode[]
  /** Bindings by "<node>|<prop>". */
  binds: Map<string, SpecBind>
  /** Animation inputs: animation name -> its binding. */
  animInputs: Map<string, SpecBind>
  exprs: Map<string, string>
  anims: Map<string, SpecAnim>
  states: SpecState[]
  /** The screen's own state groups (not the template's): played from their sources (`reticlePrims`). */
  ownStates: SpecState[]
  /** Element types this engine does not draw (named in the report, never guessed). */
  unsupported: string[]
  /** A sight's screen: its states are evaluated from their sources (`reticlePrims`). */
  scope?: boolean
}

const DRAWN = new Set(['vectorlinewidget', 'vectorarcwidget', 'vectorpolygonwidget', 'fui_textured_quad_widget', 'fui_two_tone_gradient_quad_widget', 'fui_meter_two_tone_quad_widget', 'fui_text_widget', 'fui_numeric_display'])
/** The bitmap quads: one that sets no size has its bitmap's. */
const QUADS = new Set(['fui_textured_quad_widget', 'fui_two_tone_gradient_quad_widget', 'fui_meter_two_tone_quad_widget'])
const LAYOUT = new Set(['layout_container_widget', 'container_widget', 'viewonlylistwidget', 'viewonlylistitemwidget', 'stacked_layout_container_widget'])
const STACK = 'stacked_layout_container_widget'
// Elements that draw nothing: data contexts (at rest: no heat, no lock), logic and event triggers.
const LOGIC = new Set(['weaponreticledc', 'overheatdc', 'weaponlockingdc', 'expression', 'number_animator', 'custom_animation', 'explicit_shader', 'decision_maker', 'eventfromanimatedstringidcomponent', 'weaponsightdc', 'number_formatter'])
/**
 * The data contexts: their properties are runtime values (`contextValue`), never the node's own. The
 * overheat (`overheatdc`, the shared heat screen 98901cd9 the plasma weapons instantiate) and locking
 * (`weaponlockingdc`, the Hydra's) contexts' properties are unnamed hashes the viewer has no value for,
 * so what they drive keeps its data value.
 */
const DATA_CONTEXTS = new Set(['weaponreticledc', 'weaponsightdc', 'overheatdc', 'weaponlockingdc'])

/** The HUD set's reticle screens (eticle-screens.json). */
export const RETICLE_SCREENS_URL = '/static/weapons-assets/halo_infinite/hud/reticle-screens.json'

let served: ReticleScreens | null = null
let servedLayout: CornerLayout | null = null
let screenCache = new Map<string, ReticleScreen | null>()

const servedListeners = new Set<() => void>()
/** onReticleScreens: `cb` runs each time the screens change (a rebuilt HUD set replacing a stale one); returns the unsubscribe. */
export function onReticleScreens(cb: () => void): () => void {
  servedListeners.add(cb)
  return () => servedListeners.delete(cb)
}

/** setReticleScreens: the screens to draw from (the served file; a test's own). */
export function setReticleScreens(data: ReticleScreens | null): void {
  served = data
  screenCache = new Map()
  // The HUD warps the screens bend through (absent from a file before format 11: no warp yet).
  setServedHudWarps(data?.warps ?? null)
  // The weapon corner's layout record (absent or malformed: null, the corner is not placed from it).
  servedLayout = parseCornerLayout(data)
  for (const cb of servedListeners) cb()
}

/** parseReticleScreens: the served file, null when it is not one. */
export function parseReticleScreens(v: unknown): ReticleScreens | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Partial<ReticleScreens>
  if (!o.template || !Array.isArray(o.template.nodes) || !o.weapons || typeof o.weapons !== 'object') return null
  return o as ReticleScreens
}

let pending: Promise<void> | null = null

/**
 * The file format this viewer draws (Go `weaponicons.ReticleScreensVersion`; keep the two equal). An
 * older file is the HUD set before its rebuild, which runs as a background job after an update.
 * 11 adds the HUD globals' warp entries (`warps`, hudWarp.ts `servedHudWarp`), 12 the weapon corner's
 * layout record (`layout`, `servedCornerLayout`) and its cradle screen 869eb7e0 in `hud`, 13 the
 * record's ammo digits (numeric displays' sheets, the `ammo:` cases' glyph cells, `digitGroups`) and
 * the digit sheets served with their frames, 14 what each corner widget draws (the record's `spec`
 * joined by each widget's `node`, `strings`, the named run-time `bindings`) and its bitmaps served,
 * 15 the weapon slot cases from per-instance solves (`cases.slots`, `slotInstances`, each widget's
 * `settled`, `hidden` and `instance`, the stowed silhouette's box per slot) with the pickup flash
 * hidden at rest, 16 the record's color-setting visual states (`spec.states`: the stowed slot's grey
 * tint, which the layout solver does not apply), 17 the atlases the corner's sprite quads bind at run
 * time served with their frames (the weapon contour `bc17adf1`, the grenade and equipment glyphs),
 * 18 each binding's comparisons (`SpecBind.cmp`: the ability slots' empty-state triggers), 19 the LB / RB
 * labels (the record's `buttons` and `buttonGlyphs`, the gamepad glyph atlas 1814877d served with its
 * frames), 20 a template's later instances as their own elements (ids "<screen>:<local>/<n>": the
 * Stalker's four chevrons; 11 on its own branch), 21 frame 0 of a multi-image bitmap read from its own
 * resource (the MA40's contour and the Thruster were another frame's bytes), 22 each weapon's
 * charging time (`WeaponReticle.chargeSeconds`; 11 on the weapon charge branch) with everything of 21,
 * 23 each magazine-less weapon's `noMagazine`.
 */
export const RETICLE_SCREENS_VERSION = 23
/** How often an older file is fetched again while the HUD set rebuilds, and for how long at most. */
const STALE_RETRY_MS = 5000
const STALE_RETRY_LIMIT_MS = 15 * 60 * 1000

async function fetchReticleScreens(): Promise<{ data: ReticleScreens; version: number } | null> {
  const res = await fetch(RETICLE_SCREENS_URL, { cache: 'no-store' })
  if (!res.ok) return null
  const raw = (await res.json()) as { version?: number }
  const data = parseReticleScreens(raw)
  return data ? { data, version: typeof raw?.version === 'number' ? raw.version : 0 } : null
}

/**
 * ensureReticleScreens fetches the HUD set's reticle screens once. An older file is drawn meanwhile and
 * fetched again every few seconds until the rebuilt one arrives: a viewer opened during the rebuild kept
 * the old file until a reload (pkg-nit22: the page held the v4 file without `bitmapSizes`, 537,515
 * bytes against v5's 539,917, so the S7's zoom tabs drew at no size, both on one spot).
 */
export function ensureReticleScreens(): Promise<void> {
  if (pending) return pending
  pending = (async () => {
    try {
      const got = await fetchReticleScreens()
      if (!got) return
      setReticleScreens(got.data)
      if (got.version < RETICLE_SCREENS_VERSION) {
        const until = Date.now() + STALE_RETRY_LIMIT_MS
        const retry = () => {
          if (Date.now() > until) return
          setTimeout(() => {
            fetchReticleScreens()
              .then((next) => {
                if (next && next.version >= RETICLE_SCREENS_VERSION) setReticleScreens(next.data)
                else retry()
              })
              .catch(retry)
          }, STALE_RETRY_MS)
        }
        retry()
      }
    } catch {
      // A HUD set without the screens draws no reticle.
    }
  })()
  return pending
}

/** servedCornerLayout: the weapon corner's layout record from the served file, null without one. */
export function servedCornerLayout(): CornerLayout | null {
  return servedLayout
}

/** reticleScreenOf: the merged screen of the weapon family key (hinf_br75), null when the game names none. */
export function reticleScreenOf(key: string | undefined): ReticleScreen | null {
  if (!key || !served) return null
  const cached = screenCache.get(key)
  if (cached !== undefined) return cached
  const weapon = served.weapons[key]
  const screen = weapon ? mergeScreen(key, weapon, served.template) : null
  screenCache.set(key, screen)
  return screen
}

const EMPTY_PART: SpecPart = { nodes: [], binds: [], exprs: [], anims: [], states: [] }

/** hudScreenPart: a HUD screen the served file carries whole (`ReticleScreens.hud`), null without it. */
export function hudScreenPart(screen: string): SpecPart | null {
  return served?.hud?.[screen] ?? null
}

/** servedBitmapSize: a served bitmap's own size [w, h] (`ReticleScreens.bitmapSizes`), null when unknown. */
export function servedBitmapSize(bitmap: string): [number, number] | null {
  return served?.bitmapSizes?.[bitmap] ?? null
}

/**
 * scopeScreenOf: the weapon family's sight screen (the scope's CUI screen the game draws over the zoomed
 * view, read whole with its templates), null when its sight names none.
 */
export function scopeScreenOf(key: string | undefined): ReticleScreen | null {
  if (!key || !served) return null
  const cacheKey = `scope:${key}`
  const cached = screenCache.get(cacheKey)
  if (cached !== undefined) return cached
  const weapon = served.weapons[key]
  const part = weapon?.scope ? served.scopes?.[weapon.scope] : undefined
  const screen = weapon && part ? { ...mergeScreen(key, { ...weapon, spec: part }, EMPTY_PART), scope: true } : null
  screenCache.set(cacheKey, screen)
  return screen
}

function mergeScreen(key: string, weapon: WeaponReticle, template: SpecPart): ReticleScreen {
  const nodes = new Map<string, SpecNode>()
  for (const n of template.nodes) nodes.set(n.id, n)
  for (const n of weapon.spec.nodes) nodes.set(n.id, n)
  const children = new Map<string, SpecNode[]>()
  const roots: SpecNode[] = []
  for (const n of nodes.values()) {
    if (n.parent && nodes.has(n.parent)) {
      const list = children.get(n.parent) ?? []
      list.push(n)
      children.set(n.parent, list)
    } else roots.push(n)
  }
  for (const list of children.values()) list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  roots.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const binds = new Map<string, SpecBind>()
  const animInputs = new Map<string, SpecBind>()
  for (const b of [...template.binds, ...weapon.spec.binds]) {
    if (b.target.startsWith('anim:')) animInputs.set(b.target.slice(5), b)
    else binds.set(`${b.target}|${b.prop}`, b)
  }
  const exprs = new Map<string, string>()
  for (const e of [...template.exprs, ...weapon.spec.exprs]) if (e.id.includes(':')) exprs.set(e.id, e.text)
  const anims = new Map<string, SpecAnim>()
  // A screen can list one animation name twice, the template's with its tracks and the screen's own
  // empty entry (the Vestige's sight lists #823c0a58 empty after its 3 tracks, the Stalker's the other
  // way round); an empty entry never replaces tracks, or the sight's fade-in never plays and the
  // screen stays at opacity 0.
  for (const a of [...template.anims, ...weapon.spec.anims]) if (a.tracks?.length || !anims.get(a.name)?.tracks?.length) anims.set(a.name, a)
  const unsupported = [...new Set([...nodes.values()].map((n) => n.type).filter((t) => !DRAWN.has(t) && !LAYOUT.has(t) && !LOGIC.has(t)))].sort()
  const bound = (st: SpecState) => withBoundTrigger(st, binds)
  return { key, weapon, nodes, children, roots, binds, animInputs, exprs, anims, states: [...template.states, ...weapon.spec.states].map(bound), ownStates: weapon.spec.states.map(bound), unsupported }
}

/**
 * withBoundTrigger: a state whose own trigger names no source, switched by a screen binding into the
 * state's `prop_active` instead. The template's can-shoot pair (#c1331299) is such: its two states'
 * triggers are empty (#00000000) and the screen binds `weaponreticledc.canshootweapon` to the first
 * state's `prop_active` and, `conv 1`, to the second's (libtool cui b12b25bd -states: "bind
 * weaponreticledc@98745e.canshootweapon -> #6891966e@8ec89c.prop_active" and "-> #2e59e01c@bf84a8
 * .prop_active conv 1"). The HUD set exports both with the state's own id as their target, so the
 * binding is the trigger.
 */
export function withBoundTrigger(st: SpecState, binds: ReadonlyMap<string, SpecBind>): SpecState {
  if (st.trigger.source && !st.trigger.source.startsWith('#0000')) return st
  const b = binds.get(`${st.trigger.target}|prop_active`)
  return b ? { ...st, trigger: b } : st
}

/** A weapon with no screen of its own: the template alone, its cones at 0. */
const NO_WEAPON: WeaponReticle = { weap: '', screen: '', aimAssistPixels: [0, 0], bloomPixels: [0, 0], autoaimAngle: 0, errorAngle: null, uiFlags: 0, spec: EMPTY_PART }

/**
 * markerScreen: the shared template alone (its hit tick list and kill marker), for a weapon whose data
 * names no hip reticle screen; null before the screens are served.
 */
export function markerScreen(): ReticleScreen | null {
  if (!served) return null
  const cached = screenCache.get('markers:')
  if (cached !== undefined) return cached
  const screen = mergeScreen('', NO_WEAPON, served.template)
  screenCache.set('markers:', screen)
  return screen
}

/**
 * reticleCones: the aim-assist and bloom cones in canvas units (`fovadjustedaimassist_` and
 * `fovadjustedbloom_adjustedconeincanvasunits`) under the vertical field `vfovRad`, the bloom cone at
 * the barrel's error fraction `error` (0 at rest; `reticleBloom.errorFractionAt`).
 *
 * CONFIRMED (HaloInfinite.exe, infinite-library docs/research/hud-reticle.md "The live error"): the
 * bloom cone's angle is lerp(error angle min, max, clamp01(fraction)) (0x1406152a4, stored by
 * 0x140613a34), projected to the screen and then held to the `Bloom Diameter In Pixels` bounds when
 * they are set (0x140615060: the projection first, the clamp 0x140475500 after it). So a weapon whose
 * error angle is [0, 0] (the Bandits, the BR75) has a bloom cone of 0, held to its pixel minimum.
 *
 * CONFIRMED (HaloInfinite.exe, the projection 0x1409b589c): a cone of half-angle `a` is projected
 * as two view-space points (-tan a, 0, -1/16) and (+tan a, 0, -1/16) (both scaled by 1/16, offset by
 * the same [view+0x64] vector, so the offset cancels), each through the camera's projection to the
 * viewport rect, and the cone is the distance between them: a diameter of `2160 * tan(a) / tan(vfov / 2)`
 * canvas units for the 3840 x 2160 canvas. The bloom cone passes its angle as is ([0x298] into
 * xmm2, 0x1406151e2), the aim cone passes half the autoaim angle (0x140613d71: x 0.5), so the autoaim
 * angle is a full cone and the error angle a half-angle. Both are then held with 0x140475500,
 * min(max(R, min), max), to the weapon's pixel bounds x [0x28c] whenever either bound is > 0
 * (aim: 0x140613c3d..0x140613c69 and 0x1422dde34; bloom: 0x14061526d..0x140615288), and scaled by
 * [0x284] = 1 / [0x28c] for x and [0x288] = 1 for y, so the bounds are canvas units.
 *
 * CONFIRMED (HaloInfinite.exe): the field is the drawn vertical (`verticalFovOf`), not the camera's
 * own. The projection's matrix is the render view `0x1405571e0` builds (read at view +0x78), and both
 * of its camera paths pass the camera through `0x1405daa3c`, which scales the vertical angle (camera
 * +0x70) by `.rdata 0x143cd8a74` 0.785 first: `0x141472040` (0x141472105) when the weapon's "Don't
 * animate bloom" / "Don't animate Aim Assist" ui flag (bit 4 / bit 5 of +0xbe4) is clear, and
 * `0x1414721a0` (0x141472255) when it is set, after overriding +0x70 with the unzoomed vertical
 * 2 atan(tan(h / 2) / aspect), h the user's horizontal field `0x1405db7b0` (0x14236b3c0..0x14236b444).
 * So a flagged cone (the BR75's aim cone, flag 0x20) is held at the unzoomed drawn field.
 *
 * `vfovRad` is the unzoomed drawn vertical field and `zoomedVfovRad` the zoomed one
 * (`zoomedVerticalFovOf`; the same as `vfovRad` at the hip). A cone whose ui flag is set
 * (`UI_FLAG_BLOOM_HELD`, `UI_FLAG_AIM_HELD`, the byte `uiFlags` the HUD set reads from weap +0xbe4)
 * projects through `vfovRad` at every zoom; a cone whose flag is clear projects through
 * `zoomedVfovRad`. In the installed build (reticle-screens.json, every weapon family): the aim flag
 * 0x20 is set on the BR75, S7, Energy Sword, M41 and Fuel Rod; the bloom flag 0x10 on the Energy
 * Sword, M41 and Fuel Rod.
 *
 * INFERRED: [0x28c] is 1 on a 16:9 viewport (the x scale is the aspect correction).
 *
 * The zoom divisor `d` (CONFIRMED, `libtool exe func 0x14049b57c`): d = 1 + (m - 1) x t, m the held
 * sight's (`west`, the object's +0x430) "weapon zoom" magnification (west +0x26c, at the zoom level
 * 0x1407f9220 gives, block [0] for level -1), t = 0x14049b808 (`reticleBloom.adsEnabledFraction`,
 * CONFIRMED whole, the "ads enabled to complete" function at west +0x18c included). The aim cone's
 * angle is divided by d before the projection (0x140613d6c) unless weap +0xbe4 bit 5 is set
 * (`UI_FLAG_AIM_HELD`), weap +0xa40 "aim assist/flags" bit 0 is set (`aimAssistFlags`), d <= 0, or
 * the weapon object's word +0x350 is above 0 (a runtime state the film does not carry: not applied).
 * The bloom angle is divided by d too, inside the error angle itself (0x1406152a4: 0x14061535e, then x
 * the error bounds), with no ui-flag test, so a bloom-flagged weapon keeps the unzoomed field and
 * still shrinks by d. Its own gates (barrel flags 0x4000, object +0x350, handles +0x340 / +0x2dc) and
 * its level source (caller r9w or byte +0x461) are INFERRED and not applied.
 */
export function reticleCones(w: WeaponReticle, vfovRad: number, error = 0, zoomedVfovRad = vfovRad, d = 1): { aim: number; bloom: number } {
  const span = (halfAngle: number, held: boolean) => (CANVAS_H * Math.tan(halfAngle)) / Math.tan((held ? vfovRad : zoomedVfovRad) / 2)
  const bound = (v: number, [min, max]: [number, number]) => (min > 0 || max > 0 ? Math.min(Math.max(v, min), max) : v)
  const [lo, hi] = w.errorAngle ?? [0, 0]
  const f = Math.min(1, Math.max(0, error))
  const flags = w.uiFlags ?? 0
  const aimHeld = (flags & UI_FLAG_AIM_HELD) !== 0
  const aimDiv = d > 0 && !aimHeld && ((w.aimAssistFlags ?? 0) & AIM_ASSIST_FLAG_NO_ZOOM_DIVISOR) === 0 ? d : 1
  const bloomDiv = d > 0 ? d : 1
  return {
    aim: bound(span(w.autoaimAngle / 2 / aimDiv, aimHeld), w.aimAssistPixels),
    bloom: bound(span((lo + (hi - lo) * f) / bloomDiv, (flags & UI_FLAG_BLOOM_HELD) !== 0), w.bloomPixels),
  }
}

/** weap +0xa40 "aim assist/flags" bit 0: the aim cone is not divided by the zoom divisor (0x140613c04). */
export const AIM_ASSIST_FLAG_NO_ZOOM_DIVISOR = 0x01

/** weap +0xbe4 bit 4, "Don't animate bloom": the bloom cone keeps the unzoomed field (read at 0x140615140). */
export const UI_FLAG_BLOOM_HELD = 0x10
/** weap +0xbe4 bit 5, "Don't animate Aim Assist": the aim cone keeps the unzoomed field (read at 0x140613c78). */
export const UI_FLAG_AIM_HELD = 0x20

/**
 * normalizedBloom: the screen's `normalizedbloom` at the barrel's error fraction `error`: (angle -
 * min) / (max - min), clamped (0x140615060's [0x1d4]; 0 when the bounds are equal, as the exe skips
 * the division). The exe also scales the angle by a unit factor (0x14049af70) that is 1 at the hip
 * (INFERRED), so this is the fraction itself.
 */
export function normalizedBloom(w: WeaponReticle, error: number): number {
  const [lo, hi] = w.errorAngle ?? [0, 0]
  if (!(hi - lo > 0)) return 0
  return Math.min(1, Math.max(0, error))
}

/** The vertical field of the default game field (`GAME_FOV_DEFAULT`), in radians. */
export const DEFAULT_VFOV_RAD = (verticalFovOf(GAME_FOV_DEFAULT) * Math.PI) / 180

/** What drives a screen at a moment. */
export interface ReticleMoment {
  aimCone: number
  bloomCone: number
  /** `normalizedbloom`, 0..1 (`normalizedBloom`); absent: at rest. */
  bloom?: number
  /** `reticletintcolor`: the body's ink (white, or the red-on-target ink), ARGB. */
  tint?: Argb
  /** The hit tick playing: its age and kind; null without one. */
  hit?: { ageMs: number; kind: HitTickKind } | null
  /** The kill marker playing: its age; null without one. */
  kill?: { ageMs: number } | null
  /** Only the template's hit tick and kill marker (`markerScreen`: a weapon with no hip screen in its data). */
  markersOnly?: boolean
  /**
   * The sight (`weaponsightdc`) for a scope screen: `amount` the zoom-in transition 0..1
   * (`altmodetransitionfraction`), `level` the zoom level (1 the first), `mag` its magnification.
   */
  sight?: { amount: number; level: number; mag: number }
  /** The weapon in hand's magazine: the rounds in it and the rounds it holds (`WeaponReticle.magazine`). */
  ammo?: { mag: number; size: number }
  /** The Reticle Outline settings as the screen reads them (`reticleOutlineValues`: the setting / 100). */
  outline?: { thickness: number; opacity: number }
  /**
   * `issprinting`, from the film's sprint stance (`aimHud.sprintAt`): `on` the state, `ageMs` since it
   * was entered, `priorMs` how long the other state ran before it (undefined: the screen's rest).
   * Absent: never sprinted, the screen at rest (the weapon's reticle).
   */
  sprint?: StateMoment
  /**
   * `isinaltmode` at the hip, from the film's record of the player's alternate mode (`aimHud.altModeAt`),
   * the same way. Absent: never switched, or a weapon whose screen has no such mode; the property then
   * follows the sight (`contextValue`).
   */
  alt?: StateMoment
  /** `charge`, 0..1: how charged the weapon is (`weaponCharge.chargeFractionAt`). Absent: 0. */
  charge?: number
  /** Once the weapon is fully charged, for how long it has been (ms, `ChargeMoment.fullMs`). */
  chargedMs?: number
  /**
   * `canshootweapon` (`aimHud.canShootAt`): `on` while the weapon can fire, aged from the last change.
   * The template's pair plays from it: the reticle body group #5da220ac to opacity 0.35 over 133 ms
   * when it cannot fire, back to 1 over 167 ms. Absent: the screen at rest (it can fire).
   */
  canShoot?: StateMoment
  /** The time since the weapon came into hand (`aimHud.drawnAt`): the intro `RETICLE_IN_ANIMATION` plays over it. Absent: long ago. */
  drawn?: { ageMs: number }
}

/** An on/off state at a moment (`ReticleMoment.sprint`, `alt`, `canShoot`). */
export interface StateMoment { on: boolean; ageMs: number; priorMs?: number }

/** The data context property the template's sprint state group (#8ca0a756) switches on. */
const SPRINT_SOURCE = 'issprinting'
/** The one a weapon's own alternate mode switches on (the Heatwave's, the Hydra's and the Mutilator's screens). */
const ALT_MODE_SOURCE = 'isinaltmode'

/** The state group a fully charged weapon plays (`playHooked`). */
const CHARGE_GROUP = 'charge'

type States = readonly SpecState[]

/** The pair of states on `source`: the one played while it holds and the one (`conv 1`) after. */
function statePair(states: States, source: string): { on?: SpecAnim; off?: SpecAnim } {
  const of = (st: SpecState) => st.trigger.source === source
  return {
    on: states.find((st) => of(st) && (st.trigger.conv ?? 0) === 0)?.anim,
    off: states.find((st) => of(st) && st.trigger.conv === 1)?.anim,
  }
}

/** The longest transition of the pair on `source` (ms); 0 without it. */
function pairSettleMs(states: States, source: string): number {
  const { on, off } = statePair(states, source)
  let ms = 0
  for (const a of [on, off]) for (const tr of a?.tracks ?? []) for (const k of tr.keys) ms = Math.max(ms, k[0])
  return ms
}

/**
 * pairValues: the values the state pair on `source` sets at `m`, by "node|prop": the state's tracks at its
 * age, each starting from where the other state's track had brought it (at `priorMs`, itself from the
 * screen's rest value).
 */
function pairValues(states: States, source: string, m: StateMoment | undefined, base: (node: string, prop: string, color: boolean) => number[]): Map<string, number[]> {
  const out = new Map<string, number[]>()
  if (!m) return out
  const { on, off } = statePair(states, source)
  const cur = m.on ? on : off, prev = m.on ? off : on
  for (const tr of cur?.tracks ?? []) {
    const rest = base(tr.node, tr.prop, tr.color === true)
    const before = m.priorMs === undefined ? undefined : prev?.tracks?.find((p) => p.node === tr.node && p.prop === tr.prop)
    const from = before ? evalTrack(before.keys, m.priorMs!, rest) : rest
    out.set(`${tr.node}|${tr.prop}`, evalTrack(tr.keys, m.ageMs, from))
  }
  return out
}

/** canShootSettleMs: the can-shoot pair's longest transition (the template's: 167 ms); 0 without it. */
export function canShootSettleMs(s: Pick<ReticleScreen, 'states'>): number {
  return pairSettleMs(s.states, CAN_SHOOT_SOURCE)
}

/** animLengthMs: an animation's last key (ms); 0 without tracks. */
export function animLengthMs(a: SpecAnim | undefined): number {
  let ms = 0
  for (const tr of a?.tracks ?? []) for (const k of tr.keys) ms = Math.max(ms, k[0])
  return ms
}

/** sprintSettleMs: the sprint states' longest transition (the template's: 66 ms); 0 without them. */
export function sprintSettleMs(s: Pick<ReticleScreen, 'states'>): number {
  return pairSettleMs(s.states, SPRINT_SOURCE)
}

/** hasAltMode: the weapon's own screen has an alternate mode (its state pair on `isinaltmode`). */
export function hasAltMode(s: Pick<ReticleScreen, 'ownStates'>): boolean {
  return s.ownStates.some((st) => st.trigger.source === ALT_MODE_SOURCE)
}

/** altModeSettleMs: the alternate mode states' longest transition (400 ms on the Heatwave's and the Hydra's). */
export function altModeSettleMs(s: Pick<ReticleScreen, 'ownStates'>): number {
  return pairSettleMs(s.ownStates, ALT_MODE_SOURCE)
}

/**
 * sprintValues: the values the sprint state group sets at `sprint`. The template (hud-reticle.md, libtool
 * cui b12b25bd): sprinting shows the center dot container #7980b255 at once (opacity 0 -> 1 at 0 ms) and
 * fades the body #1946c16a out over 66 ms; the other state hides the dot at once and fades the body back
 * in over 66 ms.
 */
export function sprintValues(s: Pick<ReticleScreen, 'states'>, sprint: StateMoment | undefined, base: (node: string, prop: string, color: boolean) => number[]): Map<string, number[]> {
  return pairValues(s.states, SPRINT_SOURCE, sprint, base)
}

/** A drawn primitive, in canvas units around the screen center; colors are RGBA 0..1. */
export type ReticlePrim =
  | { kind: 'fill'; pts: number[]; rgba: Argb; fade?: { x0: number; y0: number; x1: number; y1: number; a0: number; a1: number }; outline: number; additive: boolean; multiply?: boolean }
  | { kind: 'stroke'; pts: number[]; closed: boolean; width: number; rgba: Argb; outline: number; additive: boolean; multiply?: boolean; ring?: Ring }
  | ({ kind: 'image'; bitmap: string; m: Mat; w: number; h: number; rgba: Argb; additive: boolean; multiply?: boolean; twoTone?: TwoTone; meter?: Meter } & ImageLook)
  | ({ kind: 'text'; m: Mat; w: number; h: number; rgba: Argb; additive: boolean; multiply?: boolean } & TextLook)

/**
 * A text widget's look (`fui_text_widget`): `text` already formatted and upper-cased; `size` the em on
 * the 2160-row canvas and `tracking` thousandths of the em (the HUD texts' units, `hudFonts.GAME_TEXT`);
 * `face` from its `typeface` (`TYPEFACES`). `align`/`valign`: `prop_text_horizontal_alignment` and
 * `prop_text_vertical_alignment` as 0, 0.5, 1 of its box (the exe's tables: 0 left, 1 center, 2 right;
 * 0 top, 1 center, 2 bottom). A box without a width anchors the text at its x.
 */
export interface TextLook { text: string; size: number; tracking: number; face: TextFace; align: number; valign: number }

/** A typeface: its family (one of the HUD build's, `hudFonts.HUD_FONT_FACES`) and weight. */
export interface TextFace { family: 'Industry' | 'Normative Pro' | 'Consolas'; weight: number }

/**
 * The `typeface` string ids the screens name, by murmur3 hash (Library docs/research/hud-fonts.md).
 * Light faces are not in the build and draw at the next weight up. The unset typeface (#00000000: the
 * Commando and small-arms scopes' "Mag" / "Ammo" labels and magnification) draws as the HUD default,
 * Normative Pro: INFERRED, the exe's default for an unset Typeface (widget field +0x1f38) is not found.
 */
export const TYPEFACES: Readonly<Record<string, TextFace>> = {
  '#f7e5726e': { family: 'Industry', weight: 600 },
  '#72e40d6d': { family: 'Industry', weight: 500 },
  '#ae5b9d31': { family: 'Industry', weight: 400 },
  '#31a571dd': { family: 'Industry', weight: 700 },
  '#02e07620': { family: 'Industry', weight: 400 },
  '#50848cd6': { family: 'Normative Pro', weight: 400 },
  '#9d9883f8': { family: 'Normative Pro', weight: 500 },
  '#2be6e3cb': { family: 'Normative Pro', weight: 700 },
  '#2fd1df05': { family: 'Normative Pro', weight: 400 },
  '#c3bc7b78': { family: 'Consolas', weight: 400 },
  '#2567d89d': { family: 'Consolas', weight: 700 },
}
const DEFAULT_FACE: TextFace = { family: 'Normative Pro', weight: 400 }

/**
 * The glyphs of a `fui_numeric_display`'s sprite font, by frame (704476dd's 14 frames read off the
 * decoded images: the digits 0 to 9, then % . + x).
 */
const SPRITE_GLYPHS = '0123456789%.+x'

/**
 * formatNumber: `prop_number_value` as a text widget's formatter or a number_formatter writes it:
 * `decimals` places, and with `leadingZeroes` the whole part padded to `digits`.
 */
export function formatNumber(v: number, decimals: number, digits = 0, leadingZeroes = false): string {
  const s = Math.max(0, v).toFixed(Math.max(0, Math.round(decimals)))
  if (!leadingZeroes || digits <= 0) return s
  const [whole, frac] = s.split('.')
  return whole.padStart(Math.round(digits), '0') + (frac !== undefined ? `.${frac}` : '')
}

/**
 * expandTokens: a CUI string's value tokens filled in. A token is U+E305 and eight characters, each
 * a byte in its low eight bits: two little-endian ids, the node whose output it shows (its `name`, a
 * number_formatter's: the Commando's "3.0x" is the token of #9552d18e then "x") and that output's
 * property (INFERRED: 0x8892d2c8, the formatter's text). An unknown node leaves the text undrawn (null).
 */
export function expandTokens(text: string, value: (nodeName: string) => string | undefined): string | null {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) !== 0xe305) { out += text[i]; continue }
    if (i + 8 >= text.length) return null
    let id = 0
    for (let j = 0; j < 4; j++) id |= (text.charCodeAt(i + 1 + j) & 0xff) << (8 * j)
    const v = value(`#${(id >>> 0).toString(16).padStart(8, '0')}`)
    if (v === undefined) return null
    out += v
    i += 8
  }
  return out
}

/**
 * `prop_alpha_blend_mode`, from the exe's alpha_blend_mode table (value, name hash, name; the first
 * entry's hash is "opaque"): 0 Opaque, 2 Multiply, 25 AlphaBlend, 41 Additive, -2 HighContrastAdditive.
 * 43 and 24, also in the screens, are not in the table and draw as AlphaBlend; -2 is used by no screen
 * drawn here and is not drawn as its own mode.
 */
const ALPHA_MULTIPLY = 2
const ALPHA_ADDITIVE = 41

/**
 * How a quad samples and tints its bitmap. `flipX`/`flipY`: `prop_bitmap_flipx`/`flipy`, the bitmap mirrored
 * in its box. `tileU`/`tileV`: `autotileu`/`autotilev`, the bitmap repeating along that axis at its own size
 * (one texel a canvas unit; INFERRED) instead of stretching; the S7's lines set v with `prop_sampler_mode` 4,
 * Bilinear Wrap (the exe's sampler_mode table: 0 Point Clamp, 1 Point Wrap, 2 Point Mirror, 3 Bilinear
 * Clamp, 4 Bilinear Wrap, 5 Bilinear Mirror, 6 White Border, 12 Black Border). `tint`: `prop_tint_blend_mode`,
 * the node's own, not inherited: the S7's 5x tab under a mode-3 stack keeps its dark letters, and its color
 * is its tint times its parent's (the capture's (122, 217, 250) against (120, 221, 254); its own tint alone
 * is (176, 238, 255)). The exe's table names 0 ModulatedRGB, 1 LinearBlendRGB, 2 Linearble, 3 Override.
 * Modulate multiplies; LinearBlendRGB goes from the bitmap's color to the tint by `prop_tint_blend_alpha`
 * (`tintAlpha`); Override takes the tint's color and the bitmap's alpha. Those two are INFERRED from their
 * names (the shader is not decoded); mode 2 draws as Modulate.
 */
export interface ImageLook { flipX?: boolean; flipY?: boolean; tileU?: boolean; tileV?: boolean; tint?: 'modulate' | 'linear' | 'override'; tintAlpha?: number }

/**
 * A meter quad's fill (`fui_meter_two_tone_quad_widget`, the S7 scope's magazine): its bitmap's alpha is
 * the shape (four segments) and carries no coordinate (red 1, green and blue 0), so the fill runs along the
 * quad's width: left of `value` takes `left`, the rest `right` (INFERRED from the widget's name and the
 * bitmap; the capture's full four-round magazine lights all four). Colors RGBA 0..1, linear.
 */
export interface Meter { left: Argb; right: Argb; value: number }

/**
 * A two-tone gradient quad's meter (`fui_two_tone_gradient_quad_widget`, the plasma weapons' heat
 * arcs): its bitmap's blue channel is a coordinate along the shape (ea77a829: 0 at the left end to 1 at
 * the right; 16c4e6bf: 0 at the middle to 1 at both ends, read off the decoded pixels) and its alpha
 * the shape. INFERRED (the shader is not decoded): a pixel below `meter` takes `left`, above it
 * `right`, blended over `edge` either side. Colors RGBA 0..1, linear.
 */
export interface TwoTone { left: Argb; right: Argb; meter: number; edge: number }

/**
 * quadAlpha: the alpha a CUI quad's program gets as its color's alpha (col.a) for a running opacity
 * (times the tint's alpha): the running opacity itself, unclamped above 1 (only a negative value is
 * 0). CONFIRMED (Library hud-reticle.md:124, cui-colors-linear.md): each node's own opacity
 * (+0x170) multiplies into the running opacity unclamped (0x14152430a), the two-tone fetch multiplies
 * the color's alpha by it with no clamp (0x141576607), the quad vertex program carries alpha
 * unclamped, and the pixel program computes color x alpha and only then saturates (f421c46b_472ace07
 * L177-L189). So a quad whose running opacity is 2 draws its color up to 2x bright until a channel
 * saturates; `paintReticleScreen` (`boostedImage`) and the shield raster (`shieldLightPaint`) do
 * that saturate at the end. Glyph text is the exception: its alpha is clamped (0x141491cfc), and the
 * text primitive's CSS color holds it to 1. This replaces the earlier per-element clamp to 1.
 */
export function quadAlpha(a: number): number {
  return a < 0 ? 0 : a
}

/**
 * cuiVertexRgb: one rgb channel of a two-tone quad's color (its prop_color_left or _right times the
 * running tint) as the two-tone program receives it. CONFIRMED (exe and listings, 2026-12-05): the
 * two-tone draw 0x141575db0 fetches each color times the running tint, rgb clamped to 0..1
 * (0x1415765d0); the CUI batch 0x14147dad0 packs it to 8 bits with no encoding (0x1405b0d0c: x 255,
 * rounded, alpha a separate float); the vertex program shbc 03f2db57 (shdv ca7b3cad) unpacks it
 * (x 1/255) and applies the sRGB decode before TEXCOORD1/2. Alpha is not decoded. CONFIRMED for every
 * CUI kind (Library cui-colors-linear.md, `libtool cuibatch`): all 18 batch types (table 0x1437e9fc0,
 * flush 0x14147f930, draw 0x1414803a0) pack each element's color times its running tint this way and
 * the vertex programs decode it: text, bitmaps, meters, gradients, lit HUD quads, lines, arcs,
 * polygons, beziers. Only the UI blur (15) and the render-to-texture surface (17) carry no color.
 */
export function cuiVertexRgb(c: number): number {
  const q = Math.round(255 * (c > 1 ? 1 : c < 0 ? 0 : c)) / 255
  return q <= 0.04045 ? q / 12.92 : ((q + 0.055) / 1.055) ** 2.4
}

/** cuiVertexColor: an RGBA color (the element's color times its running tint) as the CUI vertex program hands it over, rgb decoded (`cuiVertexRgb`), alpha untouched. */
export function cuiVertexColor<T extends readonly number[]>(c: T): T {
  return c.map((v, i) => (i < 3 ? cuiVertexRgb(v) : v)) as unknown as T
}

/** A 2D affine matrix [a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f. */
export type Mat = [number, number, number, number, number, number]
const mul = (m: Mat, n: Mat): Mat => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]]
const apply = (m: Mat, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
const scaleOf = (m: Mat) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]))
const translate = (x: number, y: number): Mat => [1, 0, 0, 1, x, y]

/** evalTrack: a track's value at `t` ms (linear keys; a first key after 0 starts from `from`). */
export function evalTrack(keys: readonly number[][], t: number, from: number[]): number[] {
  if (keys.length === 0) return from
  const ks = keys[0][0] > 0 ? [[0, ...from], ...keys] : keys
  if (t <= ks[0][0]) return ks[0].slice(1)
  for (let i = 1; i < ks.length; i++) {
    if (t <= ks[i][0]) {
      const a = ks[i - 1], b = ks[i]
      const u = b[0] > a[0] ? (t - a[0]) / (b[0] - a[0]) : 1
      return a.slice(1).map((v, j) => v + (b[j + 1] - v) * u)
    }
  }
  return ks[ks.length - 1].slice(1)
}

/**
 * evalExpression: a CUI expression over its variables a..e (arithmetic, comparisons, && || !). The
 * game's texts write the variables in either case (10 of the served 28 are upper case, e.g. the Bandit
 * Evo's `C+(A*B)`), so the text is read case-blind.
 */
export function evalExpression(source: string, vars: Record<string, number>): number | undefined {
  const text = source.toLowerCase()
  const toks = text.match(/\d+\.?\d*|\.\d+|&&|\|\||==|!=|<=|>=|[a-e]|[-+*/()<>!]/g)
  if (!toks || toks.join('') !== text.replace(/\s+/g, '')) return undefined
  let i = 0
  const peek = () => toks[i]
  const take = () => toks[i++]
  const primary = (): number => {
    const t = take()
    if (t === '(') { const v = or(); take(); return v }
    if (t === '-') return -primary()
    if (t === '!') return primary() ? 0 : 1
    if (/^[a-e]$/.test(t)) return vars[t] ?? 0
    return Number(t)
  }
  const bin = (next: () => number, ops: Record<string, (a: number, b: number) => number>) => (): number => {
    let v = next()
    while (Object.hasOwn(ops, peek() ?? '')) { const op = take(); v = ops[op](v, next()) }
    return v
  }
  const mulE = bin(primary, { '*': (a, b) => a * b, '/': (a, b) => (b ? a / b : 0) })
  const add = bin(mulE, { '+': (a, b) => a + b, '-': (a, b) => a - b })
  const cmp = bin(add, { '<': (a, b) => +(a < b), '>': (a, b) => +(a > b), '<=': (a, b) => +(a <= b), '>=': (a, b) => +(a >= b) })
  const eq = bin(cmp, { '==': (a, b) => +(a === b), '!=': (a, b) => +(a !== b) })
  const and = bin(eq, { '&&': (a, b) => +(!!a && !!b) })
  const or = bin(and, { '||': (a, b) => +(!!a || !!b) })
  const v = or()
  return i === toks.length && Number.isFinite(v) ? v : undefined
}

/** The data context's values at rest, by property name (the cones and tint come from the moment). */
function contextValue(name: string, moment: ReticleMoment): number | Argb | undefined {
  switch (name) {
    case 'fovadjustedaimassist_adjustedconeincanvasunitsx':
    case 'fovadjustedaimassist_adjustedconeincanvasunitsy': return moment.aimCone
    case 'fovadjustedbloom_adjustedconeincanvasunitsx':
    case 'fovadjustedbloom_adjustedconeincanvasunitsy': return moment.bloomCone
    // At rest, white: the template body's own (no tint), as the BR75 capture shows. A weapon screen's
    // own base under the binding is an authoring value the game replaces (the Bandit's is magenta).
    // INFERRED: the data context's rest value is runtime, not in the tags.
    case 'reticletintcolor': return moment.tint ?? [1, 1, 1, 1]
    // The game's Reticle Outline settings (`reticleOutline`), the setting / 100; without them the
    // outline shader's own 1 and 1 (the game's defaults are 1 and 0.6, which the viewer passes).
    case 'reticleoutlinethickness': return moment.outline?.thickness
    case 'reticleoutlineopacity': return moment.outline?.opacity
    // The HUD Opacity setting's part above the HUD group's (`hudOpacityContext`).
    case 'hudopacity': return hudOpacityContext()
    case 'isvisible': return 1
    // `normalizedbloom`: the barrel's error fraction (`normalizedBloom`). `normalizedspread`'s writer
    // is not decoded: it stays at rest.
    case 'normalizedbloom': return moment.bloom ?? 0
    case 'normalizedspread': return 0
    // INFERRED: the property is the weapon's charge fraction (`primary_charged`), read by its name and by
    // the screens' own 0..1 animations; its writer in the HUD is not traced.
    case 'charge': return moment.charge ?? 0
    case 'issprinting': return moment.sprint?.on ? 1 : 0
    // The weapon can fire (`aimHud.canShootAt`); unknown without it, so the pair is not played.
    case CAN_SHOOT_SOURCE: return moment.canShoot ? (moment.canShoot.on ? 1 : 0) : undefined
    // The sight's data context (a scope screen): its zoom level and transition, at rest 0.
    case 'zoomlevel': return moment.sight?.level ?? 0
    // At the hip, a weapon's alternate mode with no zoom (the Heatwave's spread, the Hydra's tracking):
    // all the way in as soon as the film says so. INFERRED: the game's own ramp is not decoded.
    case 'altmodetransitionfraction': return moment.alt ? (moment.alt.on ? 1 : 0) : moment.sight?.amount ?? 0
    // In the alt mode: as the film records it at the hip; else zoomed in, as the transition says.
    case 'isinaltmode': return moment.alt ? (moment.alt.on ? 1 : 0) : (moment.sight?.amount ?? 0) > 0 ? 1 : 0
    case 'magnificationlevel': return moment.sight?.mag ?? 0
    // `hudweapon`'s magazine fill, 0..1: the Shock Rifle scope's side meters (scope-zoom.md) and the S7's
    // four-segment meter bind it. Unknown without the magazine (the screen's own value stays).
    case '#fb7c58fa': return moment.ammo && moment.ammo.size > 0 ? Math.min(1, Math.max(0, moment.ammo.mag / moment.ammo.size)) : undefined
    // `hudweapon`'s rounds in the magazine: a number (the Commando and Bandit Evo scopes' "Ammo"
    // formatter text) and the same as text (the small-arms scope's sprite counter, `asciitext`).
    // INFERRED from their users (both sit under the "Ammo" label). Unknown without the magazine.
    case '#a71641c5':
    case '#eb870048': return moment.ammo ? Math.max(0, Math.round(moment.ammo.mag)) : undefined
    default: return undefined
  }
}

/**
 * reticlePrims: the primitives screen `s` draws at `moment`, in canvas units around the screen
 * center. The hit tick list draws only while a hit tick lives, the kill marker while it plays.
 */
export function reticlePrims(s: ReticleScreen, moment: ReticleMoment): ReticlePrim[] {
  // The animated values: the overlay animations the events play, the hit tick's state, and the
  // animations whose input a value drives (evaluated at that value, 0..1 over 0..1000 ms).
  const animated = new Map<string, number[]>()
  const play = (anim: SpecAnim | undefined, t: number) => {
    for (const tr of anim?.tracks ?? []) {
      const key = `${tr.node}|${tr.prop}`
      animated.set(key, evalTrack(tr.keys, t, baseOf(tr.node, tr.prop, tr.color === true)))
    }
  }
  const baseOf = (id: string, prop: string, color: boolean): number[] => {
    const n = s.nodes.get(id)
    if (color) return n?.c?.[prop] ?? [1, 1, 1, 1]
    return [n?.r?.[prop] ?? defaultReal(prop)]
  }
  for (const [name, bind] of s.animInputs) {
    const anim = s.anims.get(name)
    if (!anim?.tracks) continue
    const v = contextValue(bind.source, moment)
    if (typeof v === 'number') play(anim, v * 1000)
  }
  // The sprint state group (`issprinting`): the center dot while sprinting, the body faded out.
  for (const [key, v] of sprintValues(s, moment.sprint, baseOf)) animated.set(key, v)
  // The can-shoot pair (`canshootweapon`, bound into the states' `prop_active`): the body group at
  // 0.35 while the weapon cannot fire, each way over the state's own track.
  for (const [key, v] of pairValues(s.states, CAN_SHOOT_SOURCE, moment.canShoot, baseOf)) animated.set(key, v)
  // The intro, over its own length from the moment the weapon came into hand.
  const intro = s.anims.get(RETICLE_IN_ANIMATION)
  if (moment.drawn && moment.drawn.ageMs < animLengthMs(intro)) play(intro, moment.drawn.ageMs)
  // The hit tick: its kind's state, the in animation from the hit, and the out animation from the
  // persist time on, when the item leaves the list (`hitTickShown`).
  if (moment.hit) {
    const source = HIT_STATE_SOURCE[moment.hit.kind]
    play(s.states.find((st) => st.trigger.source === source)?.anim, Infinity)
    play(s.anims.get(HIT_IN_ANIMATION), moment.hit.ageMs)
    if (moment.hit.ageMs >= HIT_TICK_PERSIST_MS) play(s.anims.get(HIT_OUT_ANIMATION), moment.hit.ageMs - HIT_TICK_PERSIST_MS)
  }
  if (moment.kill) play(s.anims.get(KILL_ANIMATION), moment.kill.ageMs)

  const visiting = new Set<string>()
  const real = (id: string, prop: string, fallback = defaultReal(prop)): number => {
    const a = animated.get(`${id}|${prop}`)
    if (a) return a[0]
    const bound = boundValue(id, prop)
    if (typeof bound === 'number') return bound
    return s.nodes.get(id)?.r?.[prop] ?? fallback
  }
  const color = (id: string, prop: string): Argb | undefined => {
    const a = animated.get(`${id}|${prop}`)
    if (a) return a as Argb
    const bound = boundValue(id, prop)
    if (Array.isArray(bound)) return bound
    return s.nodes.get(id)?.c?.[prop]
  }
  const boundValue = (id: string, prop: string): number | Argb | undefined => {
    const b = s.binds.get(`${id}|${prop}`)
    if (!b) return undefined
    const key = `${id}|${prop}`
    if (visiting.has(key)) return undefined
    visiting.add(key)
    try { return sourceValue(b) } finally { visiting.delete(key) }
  }
  // A bind with `conv` 1 hands over whether its source does NOT hold, as a state's trigger does: the
  // Heatwave's box (73a17690) is 45 high unless in the alt mode (@f47ee5) and 45 wide in it (@c8d932),
  // the other side the aim cone's: a level box at rest, an upright one in the alt mode.
  const sourceValue = (b: SpecBind): number | Argb | undefined => {
    const v = rawValue(b)
    return b.conv === 1 && typeof v === 'number' ? (v === 0 ? 1 : 0) : v
  }
  const rawValue = (b: SpecBind): number | Argb | undefined => {
    const src = b.sourceNode ? s.nodes.get(b.sourceNode) : undefined
    if (!src || DATA_CONTEXTS.has(src.type) || DATA_CONTEXTS.has(b.sourceType ?? '') || b.ctx) return contextValue(b.source, moment)
    if (src.type === 'expression' && b.source === 'prop_result_value') {
      const text = s.exprs.get(src.id)
      if (text === undefined) return undefined
      const vars: Record<string, number> = {}
      for (const v of ['a', 'b', 'c', 'd', 'e']) vars[v] = real(src.id, `prop_variable_${v}`, 0)
      return evalExpression(text, vars)
    }
    if (src.type === 'number_animator' && b.source === 'prop_animated_value') {
      const v = boundValue(src.id, 'prop_current_value') ?? boundValue(src.id, 'prop_initial_value')
      return typeof v === 'number' ? v : undefined
    }
    // A decision maker answers prop_then when prop_if holds, else prop_else (its one output,
    // #4c6b7e16, is the only property bound from it).
    if (src.type === 'decision_maker') return real(src.id, 'prop_if', 0) ? real(src.id, 'prop_then', 0) : real(src.id, 'prop_else', 0)
    if (DRAWN.has(src.type) || LAYOUT.has(src.type)) return real(src.id, b.source)
    return undefined
  }
  /**
   * playHooked plays a weapon's state that names no trigger of its own (source #00000000) when the
   * shared template declares a state of the same group and animation name on the charge: the template
   * holds the trigger and an empty animation, the weapon's screen the tracks (the Plasma Pistol's
   * group `charge`, anim #988f8a49, on the template's expression `a==1` of `charge`: once full, its
   * arcs' strokes pulse 6, 4, 6 every 433 ms and its body turns half a turn). INFERRED: the two states
   * are one by those names. Aged from the full charge; a track of endless iterations (-1) repeats.
   */
  const playHooked = (st: SpecState) => {
    if (st.group !== CHARGE_GROUP || moment.chargedMs === undefined) return
    const hook = s.states.find((h) => h !== st && h.group === st.group && h.anim.name === st.anim.name && !!h.trigger.source && !h.trigger.source.startsWith('#0000'))
    if (!hook || !rawValue(hook.trigger)) return
    for (const tr of st.anim.tracks ?? []) {
      const last = tr.keys.at(-1)?.[0] ?? 0
      const t = tr.iterations === -1 && last > 0 ? moment.chargedMs % last : moment.chargedMs
      animated.set(`${tr.node}|${tr.prop}`, evalTrack(tr.keys, t, baseOf(tr.node, tr.prop, tr.color === true)))
    }
  }
  // A screen's own state groups play from their sources: a state is active when its source holds
  // (or, with `conv` 1, when it does not; libtool cui prints `conv 1` on the second of a pair). A
  // state with another conversion (a comparison, `conv` 2), no source, or a source whose value the
  // viewer has no runtime for (`contextValue` undefined) is not played: the screen keeps its data
  // values. A scope screen plays all its states; a hip screen its own (`ownStates`: the Heatwave's
  // alt-mode orientation, the plasma weapons' overheat pair, the Cindershot's zoom pair...), the
  // template's being its events and the sprint group, played above.
  {
    for (const st of s.scope ? s.states : s.ownStates) {
      if (st.trigger.source?.startsWith('#0000') && !s.scope) { playHooked(st); continue }
      if (!st.trigger.source || st.trigger.source.startsWith('#0000') || st.trigger.source === SPRINT_SOURCE || st.trigger.source === CAN_SHOOT_SOURCE) continue
      // The alternate mode with its age plays its transition (the Heatwave's 400 ms turn), below.
      if (moment.alt && st.trigger.source === ALT_MODE_SOURCE) continue
      const conv = st.trigger.conv ?? 0
      if (conv > 1) continue
      const v = rawValue(st.trigger)
      if (typeof v !== 'number') continue
      if ((v !== 0) !== (conv === 1)) play(st.anim, Infinity)
    }
    for (const [key, v] of pairValues(s.ownStates, ALT_MODE_SOURCE, moment.alt, baseOf)) animated.set(key, v)
  }

  // A stacked layout container (INFERRED from its users: the SPNKr's bars wider than tall and the
  // Ravager's width-stretched rows stack down the default orientation, the Heatwave's 4-unit dots
  // set `prop_orientation` 1 and stack across) lays its shown children one after another along its
  // axis, a gutter apart, each with its margins; it and its children that resize to their
  // content measure it (a stack: the sum along, the largest across; another container: its largest
  // child).
  const shown = (id: string) => real(id, 'prop_visible', 1) !== 0
  const across = (id: string) => real(id, 'prop_orientation', 0) === 1
  // The gap: `gutterwidth` across, `gutterheight` down (the M41's, bound to a x 0.09).
  const gutter = (id: string) => real(id, across(id) ? 'gutterwidth' : 'gutterheight', 0)
  const margins = (id: string, x: boolean) => (x ? real(id, 'prop_margin_left', 0) + real(id, 'prop_margin_right', 0) : real(id, 'prop_margin_top', 0) + real(id, 'prop_margin_bottom', 0))
  // A quad that sets no size has its bitmap's (the frame it shows), scaled to the one side it sets
  // (`ReticleScreens.bitmapSizes`): the S7's zoom tabs set none, and their stack lays them out at 172.
  const bitmapSizeOf = (id: string): [number, number] | null => {
    const node = s.nodes.get(id)
    const b = node && QUADS.has(node.type) ? node.t?.prop_bitmap_reference?.replace(/^bitm:/, '') : undefined
    if (!b) return null
    const frame = Math.round(real(id, 'prop_sprite_frame', 0))
    const sz = served?.bitmapSizes?.[frame > 0 ? `${b}#${frame}` : b] ?? served?.bitmapSizes?.[b]
    return sz && sz[0] > 0 && sz[1] > 0 ? sz : null
  }
  const natural = (id: string, x: boolean): number => {
    const sz = bitmapSizeOf(id)
    if (!sz) return 0
    const other = real(id, x ? 'prop_height' : 'prop_width', 0)
    return other > 0 ? (x ? (other * sz[0]) / sz[1] : (other * sz[1]) / sz[0]) : sz[x ? 0 : 1]
  }
  // `quadContentSize`: a quad with `prop_scale_to_bounds` 0 is its bitmap's own size whatever width
  // and height it sets (the BR75 sight's range numbers, #c508c063: a 32 x 160 bitmap in an 800 x 800
  // box, drawn 25x wide and 5x tall).
  const nativeSize = (id: string): [number, number] | null => {
    const node = s.nodes.get(id)
    return node && QUADS.has(node.type) ? quadContentSize(real(id, 'prop_scale_to_bounds', 1), bitmapSizeOf(id)) : null
  }
  const declared = (id: string, x: boolean): number => {
    const own = nativeSize(id)
    if (own) return own[x ? 0 : 1]
    // A text widget that sets no size has the base widget's (`TEXT_DEFAULT_SIZE`).
    if (s.nodes.get(id)?.type === 'fui_text_widget') {
      const v = real(id, x ? 'prop_width' : 'prop_height', NaN)
      return Number.isNaN(v) ? TEXT_DEFAULT_SIZE[x ? 0 : 1] : v
    }
    const v = real(id, x ? 'prop_width' : 'prop_height', 0)
    return v > 0 ? v : natural(id, x)
  }
  // A container that resizes to its content is its padding plus its content on that axis, the
  // padding taken as authored, negative included, and the sum held at 0 or more (CONFIRMED,
  // HaloInfinite.exe): the layout container's content measure 0x141572db0 and the stacked one
  // 0x1415730b0 write width = padding_left (+0x780) + padding_right (+0x7d0) + content and height =
  // padding_top (+0x6e0) + padding_bottom (+0x730) + content (0x141572f99..0x141573066), then clamp
  // each to [max(0, min size +0x640/+0x660), max size +0x650/+0x670] (0x1415207f0). Arrange then
  // starts the children at (padding_left, padding_top) in the size less both paddings (0x141572ae0,
  // 0x141572b50), so a negative trailing padding lets a child hang past the box by that much and no
  // further. The Stalker chevron's group (bf243f01 #182b4df6, `prop_padding_bottom` -10, a 28-unit
  // wedge box) is 18 tall: its wedge runs from 21 to 5 units out at a 10-unit cone. Measured without
  // its padding it was 28 tall, the wedge sat 10 units in, and the four tips crossed the center.
  // A stretched axis (alignment -1) never resizes: the measure takes the resize flag only with the
  // stretch flag clear (bits 12 / 13 of +0xf0, 0x141572dfc..0x141572e3a). The Hydra's corner group
  // (d2162ac9 #6d3d207d, padding -8 each side, alignment -1 both ways) is its room, not its content.
  const paddingOf = (id: string, x: boolean) => (x ? real(id, 'prop_padding_left', 0) + real(id, 'prop_padding_right', 0) : real(id, 'prop_padding_top', 0) + real(id, 'prop_padding_bottom', 0))
  const sizeOf = (id: string, x: boolean, depth = 0): number => {
    const fits = real(id, x ? 'prop_resize_width_to_content' : 'prop_resize_height_to_content', 0) !== 0 && real(id, x ? 'prop_horizontal_alignment' : 'prop_vertical_alignment', 0) !== -1
    if (!fits || depth > 8) return declared(id, x)
    const kids = (s.children.get(id) ?? []).filter((c) => shown(c.id))
    const each = kids.map((c) => sizeOf(c.id, x, depth + 1) + margins(c.id, x))
    const content = s.nodes.get(id)?.type === STACK && across(id) === x
      ? each.reduce((a, b) => a + b, 0) + Math.max(0, kids.length - 1) * gutter(id)
      : each.length ? Math.max(...each) : 0
    return Math.max(0, paddingOf(id, x) + content)
  }
  // A container that resizes to its content takes its content's size whether it stacks or not. The
  // BR75 sight's #fc4daca8 (centered, resize 1/1, no size of its own) holds the tick ring #ad3c3311,
  // which sets no alignment (0: top-left, as the Evo sight's corner pieces show, each setting only
  // the axes it moves off 0); measured at 0 x 0 the container put the ring's corner on the screen's
  // center and the ring hung a ring's half down and right. Measured, it is 1600 x 1600 and centered.
  // A centered child lands at the same place either way (its offset is half the margins).
  const resizes = (id: string, x: boolean) => real(id, x ? 'prop_resize_width_to_content' : 'prop_resize_height_to_content', 0) !== 0
  const sized: Real = (id, prop, fallback) => {
    if (prop !== 'prop_width' && prop !== 'prop_height') return real(id, prop, fallback)
    const x = prop === 'prop_width'
    const stacked = s.nodes.get(id)?.type === STACK || s.nodes.get(s.nodes.get(id)?.parent ?? '')?.type === STACK
    if (stacked || (LAYOUT.has(s.nodes.get(id)?.type ?? '') && resizes(id, x))) return sizeOf(id, x)
    return declared(id, x)
  }

  // A text widget's text: its formatter's number (`prop_formatter` 1: `prop_number_value` with its
  // decimal and digit counts), else its string (`prop_text_id`, from the screens' string lists) with
  // its value tokens filled from the screen's number_formatters, upper-cased by `prop_text_uppercasing`.
  // A number bound to a value unknown here (no magazine, an unread data context) is not drawn.
  const formatters = new Map<string, SpecNode>()
  for (const f of s.nodes.values()) if (f.type === 'number_formatter' && f.name) formatters.set(f.name, f)
  const numberOf = (id: string): number | undefined => {
    if (s.binds.has(`${id}|prop_number_value`)) {
      const v = boundValue(id, 'prop_number_value')
      return typeof v === 'number' ? v : undefined
    }
    return real(id, 'prop_number_value', 0)
  }
  const textOf = (n: SpecNode): string | null => {
    let text: string | null
    if (real(n.id, 'prop_formatter', 0) === 1) {
      const v = numberOf(n.id)
      text = v === undefined ? null : formatNumber(v, real(n.id, 'prop_decimal_count', 0), real(n.id, 'prop_digit_count', 0), real(n.id, 'prop_leading_zeroes', 0) !== 0)
    } else {
      const raw = n.t?.prop_text_id ? served?.strings?.[n.t.prop_text_id] : undefined
      text = raw === undefined ? null : expandTokens(raw, (name) => {
        const f = formatters.get(name)
        const v = f ? numberOf(f.id) : undefined
        return f && v !== undefined ? formatNumber(v, real(f.id, 'prop_decimal_count', 0)) : undefined
      })
    }
    if (!text) return null
    return real(n.id, 'prop_text_uppercasing', 0) !== 0 ? text.toUpperCase() : text
  }

  const prims: ReticlePrim[] = []
  // The hit tick item lives the persist time, then plays its out animation (`HIT_OUT_ANIMATION`).
  const hitTickLife = HIT_TICK_PERSIST_MS + animLengthMs(s.anims.get(HIT_OUT_ANIMATION))
  type Slot = { x: boolean; at: number; size: number }
  const walk = (n: SpecNode, parent: { m: Mat; w: number; h: number; pad: [number, number, number, number] }, opacity: number, tint: Argb, outline: number, inMarker: boolean, slot?: Slot) => {
    if (n.id === HIT_TICK_LIST && !(moment.hit && moment.hit.ageMs <= hitTickLife)) return
    if (n.id === KILL_CONTAINER && !(moment.kill && moment.kill.ageMs < KILL_MARKER_MS)) return
    if (!LAYOUT.has(n.type) && !DRAWN.has(n.type)) return
    // The template alone (`markerScreen`: a weapon whose data names no hip screen) draws only its
    // hit tick and kill marker.
    const marker = inMarker || n.id === HIT_TICK_LIST || n.id === KILL_CONTAINER
    if (moment.markersOnly && !marker && DRAWN.has(n.type)) return
    if (real(n.id, 'prop_visible', 1) === 0) return
    // The running opacity is not held to 1: the exe's widget update multiplies the node's opacity into
    // its parent's and stores it unclamped (0x14152430a, stored at 0x141524904 as the children's
    // [+0x420]); only the tint's color channels are held to 0..1. The S7 tab stack's 1.5 reaches its
    // 0.8 tabs as 1.2, the kill marker's flare starts at 2. A quad's col.a keeps it too (`quadAlpha`):
    // its program saturates color x alpha at the end (`boostedImage`); vector primitives keep it (an
    // additive one over 1 draws as whole passes, paintReticleScreen); text holds it to 1.
    const op = opacity * Math.max(0, real(n.id, 'prop_opacity', 1))
    if (op <= 0) return
    const t = color(n.id, 'prop_tint_color')
    const ink: Argb = t ? [tint[0] * t[0], tint[1] * t[1], tint[2] * t[2], tint[3] * t[3]] : tint
    const box = layoutBox(sized, n.id, parent.w, parent.h, parent.pad)
    if (slot?.x) { box.x = slot.at; box.w = slot.size } else if (slot) { box.y = slot.at; box.h = slot.size }
    // The content size holds even where the quad stretches (alignment -1, a stack's filler).
    const native = nativeSize(n.id)
    if (native) { box.w = native[0]; box.h = native[1] }
    const px = real(n.id, 'prop_pivot_x', 0) * box.w, py = real(n.id, 'prop_pivot_y', 0) * box.h
    const rot = (real(n.id, 'prop_rotation_z', 0) * Math.PI) / 180
    const sx = real(n.id, 'prop_scale_x', 1), sy = real(n.id, 'prop_scale_y', 1)
    const cos = Math.cos(rot), sin = Math.sin(rot)
    const m = mul(mul(mul(parent.m, translate(box.x + px, box.y + py)), [cos * sx, sin * sx, -sin * sy, cos * sy, 0, 0]), translate(-px, -py))
    // The outline shader a container names (`prop_shader` -> explicit_shader): a dark stroke under its subtree.
    const shader = n.t?.prop_shader ? s.nodes.get(n.t.prop_shader) : undefined
    const outlined = shader?.type === 'explicit_shader' ? real(shader.id, 'prop_stroke_width', 1) * real(shader.id, 'prop_stroke_alpha', 1) : outline
    const blend = real(n.id, 'prop_alpha_blend_mode', 0)
    // `prop_additive_blend` also adds: the Shock sight's mirrored housing glow (#315882d6) sets only
    // it, its twin (#9a2e6398) sets it with blend 41 (INFERRED: the flag alone means Additive).
    const additive = blend === ALPHA_ADDITIVE || real(n.id, 'prop_additive_blend', 0) !== 0
    const first = prims.length
    if (n.type === 'vectorlinewidget') linePrims(prims, real, color, n.id, m, op, ink, outlined, additive)
    else if (n.type === 'vectorarcwidget') arcPrims(prims, real, color, n.id, m, box.w, box.h, op, ink, outlined, additive)
    else if (n.type === 'vectorpolygonwidget') polygonPrims(prims, real, color, n.id, m, box.w, box.h, op, ink, outlined, additive)
    else if (n.type === 'fui_textured_quad_widget' || n.type === 'fui_two_tone_gradient_quad_widget' || n.type === 'fui_meter_two_tone_quad_widget') {
      const id = n.t?.prop_bitmap_reference?.replace(/^bitm:/, '')
      // `prop_sprite_frame` picks one image of a sprite set (frame k > 0 is served as "<id>#<k>").
      const frame = Math.round(real(n.id, 'prop_sprite_frame', 0))
      const bitmap = id && frame > 0 ? `${id}#${frame}` : id
      const rgbaOf = (k: Argb | undefined): Argb => (k ? [k[1], k[2], k[3], k[0]] : [1, 1, 1, 1])
      const tintMode = real(n.id, 'prop_tint_blend_mode', 0)
      const look: ImageLook = {
        ...(real(n.id, 'prop_bitmap_flipx', 0) !== 0 ? { flipX: true } : {}),
        ...(real(n.id, 'prop_bitmap_flipy', 0) !== 0 ? { flipY: true } : {}),
        ...(real(n.id, 'autotileu', 0) !== 0 ? { tileU: true } : {}),
        ...(real(n.id, 'autotilev', 0) !== 0 ? { tileV: true } : {}),
        ...(tintMode === 3 ? { tint: 'override' as const } : tintMode === 1 ? { tint: 'linear' as const, tintAlpha: real(n.id, 'prop_tint_blend_alpha', 1) } : {}),
      }
      const prim = { kind: 'image' as const, bitmap: bitmap ?? '', m, w: box.w, h: box.h, rgba: [ink[1], ink[2], ink[3], quadAlpha(ink[0] * op)] as Argb, additive, ...look }
      if (!bitmap) { /* nothing to draw */ }
      else if (n.type === 'fui_two_tone_gradient_quad_widget') {
        const twoTone: TwoTone = { left: rgbaOf(color(n.id, 'prop_color_left')), right: rgbaOf(color(n.id, 'prop_color_right')), meter: real(n.id, 'prop_current_meter_value', 0), edge: real(n.id, 'prop_edge_filter_amount', 0) }
        prims.push({ ...prim, twoTone })
      } else if (n.type === 'fui_meter_two_tone_quad_widget') {
        prims.push({ ...prim, meter: { left: rgbaOf(color(n.id, 'prop_color_left')), right: rgbaOf(color(n.id, 'prop_color_right')), value: real(n.id, 'prop_meter_value_current', 0) } })
      } else prims.push(prim)
    } else if (n.type === 'fui_text_widget') {
      const text = textOf(n)
      if (text) {
        const face = TYPEFACES[n.t?.typeface ?? ''] ?? DEFAULT_FACE
        const align = [0, 0.5, 1][Math.round(real(n.id, 'prop_text_horizontal_alignment', 0))] ?? 0
        const valign = [0, 0.5, 1][Math.round(real(n.id, 'prop_text_vertical_alignment', 0))] ?? 0
        prims.push({ kind: 'text', m, w: box.w, h: box.h, rgba: [ink[1], ink[2], ink[3], ink[0] * op], additive, text, size: real(n.id, 'prop_text_font_size', 0), tracking: real(n.id, 'prop_text_tracking_horizontal', 0), face, align, valign })
      }
    } else if (n.type === 'fui_numeric_display') {
      // A sprite-font counter (the small-arms scope's rounds): one square glyph a frame, the box's
      // height tall, from its left edge; `paddingcount` digits at least, the padding zeroes at
      // `paddingopacity`. INFERRED: `tracking` is canvas units off each glyph's advance (the glyph
      // frames are 64 x 64 cells with no advance of their own); not seen beside a capture.
      const id = n.t?.prop_bitmap_reference?.replace(/^bitm:/, '')
      const v = boundValue(n.id, 'asciitext')
      if (id && typeof v === 'number') {
        const digits = String(Math.max(0, Math.round(v)))
        const pad = Math.max(0, Math.round(real(n.id, 'paddingcount', 0)) - digits.length)
        const cell = box.h, advance = cell + real(n.id, 'tracking', 0)
        const glyphs = '0'.repeat(pad) + digits
        for (let i = 0; i < glyphs.length; i++) {
          const frame = SPRITE_GLYPHS.indexOf(glyphs[i])
          if (frame < 0) continue
          const a = quadAlpha(ink[0] * op * (i < pad ? real(n.id, 'paddingopacity', 1) : 1))
          prims.push({ kind: 'image', bitmap: frame > 0 ? `${id}#${frame}` : id, m: mul(m, translate(i * advance, 0)), w: cell, h: cell, rgba: [ink[1], ink[2], ink[3], a], additive })
        }
      }
    }
    if (blend === ALPHA_MULTIPLY) for (let i = first; i < prims.length; i++) prims[i].multiply = true
    const pad: [number, number, number, number] = [real(n.id, 'prop_padding_left', 0), real(n.id, 'prop_padding_top', 0), real(n.id, 'prop_padding_right', 0), real(n.id, 'prop_padding_bottom', 0)]
    if (n.type === STACK) {
      const x = across(n.id)
      let at = x ? pad[0] : pad[1]
      const kids = (s.children.get(n.id) ?? []).filter((c) => shown(c.id))
      // `childrenstretchtofillremaining`: the children stretched along the stack (alignment -1 on its
      // axis) share the room the others leave. The S7 scope's vignette stack is a 1x1 black filler, the
      // 4050-wide lens mask, and another filler, each filler -1: in the stack's 3840 + 2 x 550 the
      // fillers take 445 each and the lens is centered (laid at their own 3500 the lens sat off the
      // screen's right and the first filler covered the view).
      const stretches = (c: SpecNode) => real(n.id, 'childrenstretchtofillremaining', 0) !== 0 && real(c.id, x ? 'prop_horizontal_alignment' : 'prop_vertical_alignment', 0) === -1
      const room = x ? box.w - pad[0] - pad[2] : box.h - pad[1] - pad[3]
      const fixed = kids.reduce((t, c) => t + margins(c.id, x) + (stretches(c) ? 0 : sizeOf(c.id, x)), 0) + Math.max(0, kids.length - 1) * gutter(n.id)
      const flexible = kids.filter(stretches).length
      const share = flexible > 0 ? Math.max(0, room - fixed) / flexible : 0
      for (const c of kids) {
        const size = stretches(c) ? share : sizeOf(c.id, x)
        const start = real(c.id, x ? 'prop_margin_left' : 'prop_margin_top', 0)
        walk(c, { m, w: box.w, h: box.h, pad }, op, ink, outlined, marker, { x, at: at + start, size })
        at += start + size + real(c.id, x ? 'prop_margin_right' : 'prop_margin_bottom', 0) + gutter(n.id)
      }
    } else for (const c of s.children.get(n.id) ?? []) walk(c, { m, w: box.w, h: box.h, pad }, op, ink, outlined, marker)
  }
  const center = translate(-CANVAS_W / 2, -CANVAS_H / 2)
  for (const r of s.roots) walk(r, { m: center, w: CANVAS_W, h: CANVAS_H, pad: [0, 0, 0, 0] }, 1, [1, 1, 1, 1], 0, false)
  return prims
}

export function defaultReal(prop: string): number {
  switch (prop) {
    case 'prop_opacity': case 'prop_visible': case 'prop_scale_x': case 'prop_scale_y':
    case 'strokeopacity': case 'startstrokeopacity': case 'endstrokeopacity': case 'endcompletion': return 1
    default: return 0
  }
}

/**
 * CONFIRMED from the exe (2026-12-02, libtool exe): a container lays each child out (0x1415721e0) as
 * size = the child's size (vfunc +0x150, 0x141521a80: its own size, or with the stretch flag the room
 * less both margins), then position (vfunc +0x148, 0x141521830) = content origin + (margin_left,
 * margin_top) + alignment x (room - (size + both margins)) (the outer size, vfunc +0x170,
 * 0x141521c70); the alignment term is skipped under the stretch flag. That is this function's rule.
 * An absent alignment, margin or offset is 0, an absent width 240 and height 160, opacity, scale
 * and visible 1, `prop_tint_blend_alpha` 0.5 (the base widget constructor 0x14151fd80).
 *
 * layoutBox: an element's box in its parent's frame (first read off the BR75 screen):
 * the margins take their room off the parent's (inside its padding); alignment a in 0..1 places the
 * element at a x (that room - size) from the room's start, and the offset moves it; alignment -1
 * stretches it to that room. So a centered element moves by half its margins: the S7 scope's
 * horizontal lines (1850df17, margins -1170) sit 585 out, and scoped_shield_break_kill.mp4 shows them
 * 588 out. Vertically the same rule puts the zoom tabs (`prop_margin_bottom` 1370) and the magazine
 * meter (`prop_margin_top` 1364) 685 and 682 from center where the capture shows about 562 and 556
 * (a whole margin would put both off the screen): OPEN, nothing in the screen's data scales its
 * vertical axis. At alignment 0 or 1 with one margin this is the margin itself. Resize-to-content
 * comes in through `real`'s sizes (`reticlePrims`' `sized`).
 */
export function layoutBox(real: (id: string, prop: string, fallback?: number) => number, id: string, pw: number, ph: number, pad: [number, number, number, number]) {
  const axis = (size: number, room: number, start: number, align: number, offset: number, m0: number, m1: number) =>
    align === -1 ? { at: start + m0 + offset, size: room - m0 - m1 } : { at: start + m0 + align * (room - m0 - m1 - size) + offset, size }
  const x = axis(real(id, 'prop_width', 0), pw - pad[0] - pad[2], pad[0], real(id, 'prop_horizontal_alignment', 0), real(id, 'prop_offset_x', 0), real(id, 'prop_margin_left', 0), real(id, 'prop_margin_right', 0))
  const y = axis(real(id, 'prop_height', 0), ph - pad[1] - pad[3], pad[1], real(id, 'prop_vertical_alignment', 0), real(id, 'prop_offset_y', 0), real(id, 'prop_margin_top', 0), real(id, 'prop_margin_bottom', 0))
  return { x: x.at, y: y.at, w: x.size, h: y.size }
}

/**
 * TEXT_DEFAULT_SIZE: a `fui_text_widget`'s width and height when it sets none. CONFIRMED from the exe:
 * the text widget's constructor 0x141526af0 calls the base widget constructor (0x14151fd50 ->
 * 0x14151fd80: width 240 at +0x1e0, height 160 at +0x230) and sets no size of its own; it clears
 * ResizeToTextWidth (+0x311b, the high byte of `mov dword [rbx+0x3118], 0x101`) and
 * ResizeToTextHeight (+0x311c), the `prop_text_resize_to_width/height` flags (getters 0x141525bd0,
 * 0x141525bb0; property table 0x1400dc980), so an unset text box neither fits its text nor shrinks
 * to nothing. The Commando sight's MAG/AMMO texts (cusc 0cebbdc9) set only a height.
 */
export const TEXT_DEFAULT_SIZE: readonly [number, number] = [240, 160]

/**
 * quadContentSize:a bitmap quad's laid-out size when its content decides it, null when its width
 * and height do. CONFIRMED from the exe (shieldScreen.ts `nativeSize`): the quad's size vfunc
 * 0x14157bd40 -> 0x14157b910 takes the content size (vfunc +0x220, the bitmap's size times a scale
 * the constructor sets to 1) while flag bit 19 is clear; `prop_scale_to_bounds` is that bit (setter
 * 0x14157b0c0), set by default in the quad constructor 0x14157b1d0. So `scaleToBounds` 0 is the
 * bitmap's own size [w, h] in canvas units, one texel a unit, whatever width and height the quad sets;
 * anything else (and an unknown bitmap size) leaves the quad its width and height.
 */
export function quadContentSize(scaleToBounds: number, bitmapSize: readonly [number, number] | null | undefined): [number, number] | null {
  if (scaleToBounds !== 0 || !bitmapSize || bitmapSize[0] <= 0 || bitmapSize[1] <= 0) return null
  return [bitmapSize[0], bitmapSize[1]]
}

export type Real = (id: string, prop: string, fallback?: number) => number
export type Color = (id: string, prop: string) => Argb | undefined

const inked = (c: Argb | undefined, ink: Argb, opacity: number): Argb => {
  const k = c ?? [1, 1, 1, 1]
  return [k[1] * ink[1], k[2] * ink[2], k[3] * ink[3], k[0] * ink[0] * opacity]
}

/**
 * A line: from its box's ORIGIN (local 0, 0, after the box's rotation about its pivot) along `angle`
 * for `length`, tapered at both ends, its opacity fading start to end (Library hud-reticle.md: "A line
 * starts at its box's origin").
 *
 * The template's own geometry settles origin against pivot (`libtool cui 9bbb23ec`, template b12b25bd):
 * - The hit tick's single lines (#6a081e4a, #54776280, #2c7a97f5, #e9dc5fd5) and the kill marker's
 *   (#641d5cee, #56ecbfd9, #890593d6, #ac3486b8) are 32 x 32 boxes aligned to the four corners of
 *   their container (alignments 0/0, 1/0, 1/1, 0/1), pivot 0.5, rotated 0/90/180/270, angle -135.
 *   Rotating a corner-aligned box about its center by those quarter turns carries its origin exactly
 *   onto the container's corner (0,0), (W,0), (W,H), (0,H), and the angle points each line outward.
 * - The headshot double lines (8 x 16 groups, pivot (0, 0.5), offsets +-8) start on those same
 *   corners by construction.
 * So every hit tick and kill line starts on its container's corner and runs out from it, whatever the
 * container's size; the center stays clear. Started at the pivot instead (2026-12-01, 80f81082, fitted
 * to an MA40 capture under the INFERRED cone size), the singles started 16 units inside each corner, so
 * a cone under 32 units (Commando 37 starts at 3.5, Shock and Sentinel 40, S7 6, Skewer 10, a weapon
 * with no hip screen 0) put the starts across the center and the four lines formed an X through it; the
 * kill marker's lines, closing to a 6-unit box, crossed the center the same way. These eight template
 * lines are the only ones in every served screen whose pivot is off their box's origin.
 */
export function linePrims(out: ReticlePrim[], real: Real, color: Color, id: string, m: Mat, opacity: number, ink: Argb, outline: number, additive: boolean) {
  const len = real(id, 'length', 0)
  const thick = real(id, 'strokethickness', 0)
  // The completions cut the line without moving its widths or opacities (CONFIRMED, vertex program
  // a2593777 / 288b673b): each vertex's place along the line t (0, 0.5, 1) is clamped to
  // [startCompleteness, endCompleteness] (the line's +0x70 / +0x74, from the widget's startcompletion
  // +0x6c0 and endcompletion +0x6dc, line build 0x1415872b5 / 0x1415872ea) BEFORE both its position and
  // its control-point lerp, so a half-complete line is the first half of the whole line, its fade cut.
  const c0 = Math.max(0, Math.min(1, real(id, 'startcompletion', 0))), c1 = Math.max(c0, Math.min(1, real(id, 'endcompletion', 1)))
  if (len <= 0 || thick <= 0 || c1 <= c0) return
  const a = (real(id, 'angle', 0) * Math.PI) / 180
  const ux = Math.cos(a), uy = Math.sin(a), nx = -uy, ny = ux
  // The tapers are the line's WIDTHS at its two ends, the stroke thickness its width at the middle,
  // linear between (CONFIRMED, HaloInfinite.exe): the line build 0x1415873e3 writes per end an edge
  // pair from startTaper (+0x6f8), strokeThickness (+0x7a8) and endTaper (+0x714), a negative taper
  // taking the thickness, and the CUI line batch's vertex program (type 13, shdv a2593777, program
  // 288b673b) lerps start -> middle over t 0..0.5 and middle -> end over 0.5..1. The hit tick's
  // singles (8, 4, 2) are wedges, not even strokes with pointed ends.
  const width = (w: number) => (w < 0 ? thick : w) / 2
  const h0 = width(real(id, 'starttaper', -1)), h1 = thick / 2, h2 = width(real(id, 'endtaper', -1))
  const at = (s: number, h: number) => apply(m, ux * s + nx * h, uy * s + ny * h)
  // The half-width at t along the line: start -> middle over 0..0.5, middle -> end over 0.5..1.
  const half = (t: number) => (t <= 0.5 ? h0 + (h1 - h0) * 2 * t : h1 + (h2 - h1) * (2 * t - 1))
  const ts = [c0, ...(c0 < 0.5 && c1 > 0.5 ? [0.5] : []), c1]
  const side = ts.map((t) => at(len * t, half(t)))
  const other = ts.map((t) => at(len * t, -half(t))).reverse()
  const pts = [...side, ...other].flat()
  const rgba = inked(color(id, 'strokecolor'), ink, opacity * real(id, 'strokeopacity', 1))
  // The end opacities (CONFIRMED, line build 0x1415875e9 / 0x141587725): each end's colour takes its
  // startstrokeopacity / endstrokeopacity (+0x81c / +0x890), or the stroke opacity (+0x788) when that is
  // below 0; the middle takes the stroke opacity. 0 is a real 0 (`jb`, strictly below).
  const end = (v: number) => (v < 0 ? 1 : v)
  const a0 = end(real(id, 'startstrokeopacity', 1)), a1 = end(real(id, 'endstrokeopacity', 1))
  // The fade spans the whole line, so a cut line keeps its own part of it.
  const [x0, y0] = apply(m, 0, 0), [x1, y1] = apply(m, ux * len, uy * len)
  out.push({ kind: 'fill', pts, rgba, fade: a0 !== 1 || a1 !== 1 ? { x0, y0, x1, y1, a0, a1 } : undefined, outline, additive })
}

/** A line's opacity factor at t along it (0 its start, 1 its end): `a0` -> 1 over the first half, 1 -> `a1` over the second (`linePrims`). */
export function lineFadeAt(a0: number, a1: number, t: number): number {
  return t <= 0.5 ? a0 + (1 - a0) * 2 * t : 1 + (a1 - 1) * (2 * t - 1)
}

/**
 * Ring: a full circle's stroke in its widget's own units, centered at (`x`, `y`) under `m`, with its inner
 * and outer edges.
 */
export interface Ring { m: Mat; x: number; y: number; inner: number; outer: number }

/**
 * ringFade: the radii at which a ring's alpha starts, is full, starts to fall and ends. CONFIRMED
 * (HaloInfinite.exe, the arc build 0x141582f90): the core runs from the inner edge + 0.5 to the outer
 * edge - 0.5 (0x141583564..0x1415835b6), and a record on each side carries the color on to alpha 0 one
 * unit further (0x141583d83, 0x14158400d; their alpha is 0 at 0x141583e1e, 0x1415840b0). The unit is the
 * WIDGET's, so its scale widens the fade: the BR75 sight's shade #b47acae3 is a 10-unit circle at scale
 * 146, black from 657 to 803 canvas units. Null for a stroke thinner than its two fades. A disc (an
 * inner edge at the center, `arcPrims`) has no inner fade: solid from the center (INFERRED: the
 * exe's inner records then lie across the center, under the other side's core).
 */
export function ringFade(r: Ring): [number, number, number, number] | null {
  if (r.outer - r.inner <= 1) return null
  return r.inner <= 0 ? [0, 0, r.outer - 0.5, r.outer + 0.5] : [r.inner - 0.5, r.inner + 0.5, r.outer - 0.5, r.outer + 0.5]
}

/**
 * An arc: the ellipse of its box between `startingangle` and `endingangle` (12 o'clock, clockwise),
 * trimmed by its completions along the way from the start to the end; an end below its start runs
 * back to it, as the polygon's outline does. CONFIRMED (HaloInfinite.exe, the arc build 0x141582f90):
 * the build takes the two angles as they are, with no wrap through 360 and no swap by size
 * (0x1415832e0..0x141583378: start +0x7a4 and end +0x7c0 times pi/180), swaps them only when the
 * arc's `flip` (+0xad0, getter 0x141581580, registered as "Flip" at 0x1400f34d3) is set, and hands the
 * draw their mean as the arc's middle (0x1415833f5..0x14158341e: (start + end) x 0.5). It draws
 * nothing only when both the angles and the completions (+0x76c, +0x788) are equal
 * (0x14158301a..0x1415830a5). So 41 to -41 is the 82 degrees across 12 o'clock, its middle at 0;
 * read as a clockwise wrap it would be the other 278 degrees, its middle at 180. INFERRED: the span
 * drawn is the interval between them (the vector program's own angle test is not read). Before this
 * rule such arcs drew nothing: the Bandit's #03e6a68e (41 to -41), the Hydra's #1eae9409 and
 * #e8b00204 (106 to 74), and the heat ring's four arcs (98901cd9, 45 to -45).
 */
function arcPrims(out: ReticlePrim[], real: Real, color: Color, id: string, m: Mat, w: number, h: number, opacity: number, ink: Argb, outline: number, additive: boolean) {
  let a0 = real(id, 'startingangle', 0), a1Raw = real(id, 'endingangle', 360)
  let a1 = a1Raw === 0 && a0 === 0 ? 360 : a1Raw
  if (real(id, 'flip', 0) !== 0) [a0, a1] = [a1, a0]
  const first = a0 + (a1 - a0) * real(id, 'startcompletion', 0), last = a0 + (a1 - a0) * real(id, 'endcompletion', 1)
  const from = Math.min(first, last), to = Math.max(first, last)
  if (to <= from) return
  const full = to - from >= 360
  const segs = Math.max(8, Math.ceil(real(id, 'segmentcount', 0) || (64 * (to - from)) / 360))
  const ring = (grow: number) => {
    const pts: number[] = []
    for (let i = 0; i <= segs; i++) {
      const t = (((from + ((to - from) * i) / segs) - 90) * Math.PI) / 180
      pts.push(...apply(m, w / 2 + (w / 2 + grow) * Math.cos(t), h / 2 + (h / 2 + grow) * Math.sin(t)))
    }
    return pts
  }
  const fillColor = color(id, 'fillcolor')
  const fillOpacity = real(id, 'fillopacity', fillColor ? 1 : 0)
  if (fillOpacity > 0) {
    const pts = ring(0)
    if (!full) pts.push(...apply(m, w / 2, h / 2))
    out.push({ kind: 'fill', pts, rgba: inked(fillColor, ink, opacity * fillOpacity), outline, additive })
  }
  const own = real(id, 'strokethickness', 0)
  if (own * scaleOf(m) > 0) {
    // The stroke against the ellipse (CONFIRMED, HaloInfinite.exe): `strokealignment` (+0x8c0, getter
    // 0x14152c840, setter 0x141581d70: 0 to 2) picks a pair from .rdata 0x14384ba78, (-1, 0), (-0.5,
    // 0.5), (0, 1), by which the arc build 0x141582f90 (0x141583204..0x1415835b6) puts the stroke's
    // edges at radius + thickness x each: 0 inside, 1 centered on the edge, 2 outside. The arc's
    // constructor 0x141582a60 sets it to 1 (0x141582cf1), so a screen that sets none is centered.
    const align = real(id, 'strokealignment', 1)
    let grow = align === 2 ? own / 2 : align === 0 ? -own / 2 : 0
    // A full circle whose stroke reaches past its center is a disc, its inner edge the center; stroked
    // along a centerline of radius 0 or less it drew nothing, so the stroke kept is the part from the
    // center out. The Shock Rifle's dot #536bab00 (4 x 4, stroke 4, alignment 1) reaches just to it:
    // a disc of radius 4.
    let stroke = own
    if (full && w === h && w / 2 + grow - own / 2 < 0) {
      stroke = w / 2 + grow + own / 2
      grow = stroke / 2 - w / 2
    }
    // A full circle also carries its exact edges: a stroke along the ring's segments cannot give them
    // when it is wide (the BR75 shade's 80 chords at radius 132,130 cut 102 units into its opening).
    const half = stroke / 2
    const circle = full && w === h ? { ring: { m, x: w / 2, y: h / 2, inner: w / 2 + grow - half, outer: w / 2 + grow + half } } : {}
    out.push({ kind: 'stroke', pts: ring(grow), closed: full, width: stroke * scaleOf(m), rgba: inked(color(id, 'strokecolor'), ink, opacity * real(id, 'strokeopacity', 1)), outline, additive, ...circle })
  }
}

/**
 * A polygon: `sidecount` corners on the ellipse of its box, the first `baseangle` degrees clockwise
 * from 12 o'clock; `expandtobounds` stretches the corners to fill the box; `chamfer` cuts each
 * corner that many units along both edges; the outline runs from `startingangle` to `endingangle`
 * (around the box center, clockwise from its FIRST CORNER, the base angle), trimmed by its
 * completions; an end before its start runs back to it. Read off the screens' own twins, which differ in
 * their base alone and sit where only this puts them: the Mangler's halves (0 to 180 both, base 0 on the
 * right edge, 180 on the left), the Hydra's four corners (the middle of 0 to 180, base -135, -225, -45
 * and 45), the Ravager's sides (base 0, 120 to 60; base 180, 62 to 118), the Heatwave's end brackets
 * (base 135, 78 to 192: centered on the outer side). INFERRED from them, not read in the exe.
 * INFERRED: a polygon without a side count has four, as the M41's center bars (base 45, expanded)
 * draw as the rectangles of its capture (mk-vi-hud.png). Not drawn:
 * `roundness`, the tapers. The stroke's alignment is CONFIRMED on a 1440p capture of the Cindershot: its
 * corner pieces, end bracket and side brackets sit 2 units (half their stroke) outside their boxes.
 */
export function polygonPrims(out: ReticlePrim[], real: Real, color: Color, id: string, m: Mat, w: number, h: number, opacity: number, ink: Argb, outline: number, additive: boolean) {
  const sides = Math.max(3, Math.round(real(id, 'sidecount', 4)))
  const base = (real(id, 'baseangle', 0) * Math.PI) / 180
  const unit: [number, number][] = []
  for (let i = 0; i < sides; i++) {
    const t = -Math.PI / 2 + base + (2 * Math.PI * i) / sides
    unit.push([Math.cos(t), Math.sin(t)])
  }
  // The corners' extent: the unit ellipse's, or their own bounds when expanded to the box.
  let [x0, x1, y0, y1] = [-1, 1, -1, 1]
  if (real(id, 'expandtobounds', 0)) {
    x0 = Math.min(...unit.map(([x]) => x)); x1 = Math.max(...unit.map(([x]) => x))
    y0 = Math.min(...unit.map(([, y]) => y)); y1 = Math.max(...unit.map(([, y]) => y))
  }
  let corners: [number, number][] = unit.map(([x, y]) => [x1 > x0 ? (w * (x - x0)) / (x1 - x0) : w / 2, y1 > y0 ? (h * (y - y0)) / (y1 - y0) : h / 2])
  const chamfer = real(id, 'chamfer', 0)
  if (chamfer > 0) {
    corners = corners.flatMap((c, i) => {
      const toward = (o: [number, number]): [number, number] => {
        const dx = o[0] - c[0], dy = o[1] - c[1], len = Math.hypot(dx, dy)
        const k = len > 0 ? Math.min(0.5, chamfer / len) : 0
        return [c[0] + dx * k, c[1] + dy * k]
      }
      return [toward(corners[(i + sides - 1) % sides]), toward(corners[(i + 1) % sides])]
    })
  }
  const a0 = real(id, 'startingangle', 0), a1Raw = real(id, 'endingangle', 360)
  const a1 = a1Raw === 0 && a0 === 0 ? 360 : a1Raw
  const turn = real(id, 'baseangle', 0)
  const at = (completion: number) => turn + a0 + (a1 - a0) * completion
  const first = at(real(id, 'startcompletion', 0)), last = at(real(id, 'endcompletion', 1))
  const from = Math.min(first, last), to = Math.max(first, last)
  if (to <= from) return
  const full = to - from >= 360
  const path = full ? corners : polygonSpan(corners, w / 2, h / 2, from, to)
  const pts: number[] = []
  for (const [x, y] of path) pts.push(...apply(m, x, y))
  const fillColor = color(id, 'fillcolor')
  const fillOpacity = real(id, 'fillopacity', fillColor ? 1 : 0)
  if (fillOpacity > 0) out.push({ kind: 'fill', pts: full ? pts : [...pts, ...apply(m, w / 2, h / 2)], rgba: inked(fillColor, ink, opacity * fillOpacity), outline, additive })
  const own = real(id, 'strokethickness', 0), thick = own * scaleOf(m)
  if (thick <= 0) return
  // The stroke against the outline, the arc's rule (CONFIRMED, HaloInfinite.exe): the polygon's
  // `strokealignment` (+0x850, setter 0x141589790: 0 to 2, registration 0x1400f5bf2) indexes its own
  // copy of the arc's table, .rdata 0x14384c208 = (-1, 0), (-0.5, 0.5), (0, 1), and the polygon build
  // (0x14158b0b1..0x14158b35e) puts the stroke's two edges at the outline + thickness x each: 0
  // inside, 1 centered on the outline, 2 outside. The constructor sets 1 (0x14158a6b5), so a screen
  // that sets none is centered. INFERRED: positive is outward, as for the arc (the sign of the
  // polygon's edge normal is not traced).
  const align = real(id, 'strokealignment', 1)
  let line = pts
  if (align === 0 || align === 2) {
    const moved = offsetOutline(corners, align === 2 ? own / 2 : -own / 2)
    line = (full ? moved : polygonSpan(moved, w / 2, h / 2, from, to)).flatMap(([x, y]) => apply(m, x, y))
  }
  out.push({ kind: 'stroke', pts: line, closed: full, width: thick, rgba: inked(color(id, 'strokecolor'), ink, opacity * real(id, 'strokeopacity', 1)), outline, additive })
}

/** offsetOutline: the closed convex outline `poly` (clockwise on screen) with every edge moved `d` units out (in when negative), its corners mitered. */
function offsetOutline(poly: [number, number][], d: number): [number, number][] {
  const pts = poly.filter(([x, y], i) => { const [px, py] = poly[(i + poly.length - 1) % poly.length]; return Math.hypot(x - px, y - py) > 1e-6 })
  const n = pts.length
  if (n < 3) return poly
  const normal = (i: number): [number, number] => {
    const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % n], len = Math.hypot(bx - ax, by - ay)
    return [(by - ay) / len, -(bx - ax) / len]
  }
  return pts.map(([x, y], i) => {
    const [ax, ay] = normal((i + n - 1) % n), [bx, by] = normal(i)
    const k = d / (1 + ax * bx + ay * by)
    return [x + (ax + bx) * k, y + (ay + by) * k]
  })
}

/**
 * polygonSpan: the part of the closed outline `poly` (box coordinates) seen from the center (cx, cy)
 * between the angles `from` and `to` (degrees, 12 o'clock clockwise, measured on the box scaled to a
 * square as an arc's are): the ray points at both ends and every corner between.
 */
function polygonSpan(poly: [number, number][], cx: number, cy: number, from: number, to: number): [number, number][] {
  const sx = cx || 1, sy = cy || 1
  const angleOf = ([x, y]: [number, number]) => ((Math.atan2((y - cy) / sy, (x - cx) / sx) * 180) / Math.PI + 90 + 720) % 360
  const hit = (deg: number): [number, number] | null => {
    const t = ((deg - 90) * Math.PI) / 180
    const dx = Math.cos(t) * sx, dy = Math.sin(t) * sy
    let best: [number, number] | null = null, bestK = Infinity
    for (let i = 0; i < poly.length; i++) {
      const [ax, ay] = poly[i], [bx, by] = poly[(i + 1) % poly.length]
      const ex = bx - ax, ey = by - ay
      const den = dx * ey - dy * ex
      if (Math.abs(den) < 1e-12) continue
      const k = ((ax - cx) * ey - (ay - cy) * ex) / den
      const u = ((ax - cx) * dy - (ay - cy) * dx) / den
      if (k > 0 && u >= -1e-9 && u <= 1 + 1e-9 && k < bestK) { bestK = k; best = [cx + dx * k, cy + dy * k] }
    }
    return best
  }
  const start = hit(from), end = hit(to)
  if (!start || !end) return []
  const span = to - from
  const between = poly.map((p) => ({ p, d: (angleOf(p) - (from % 360) + 360) % 360 })).filter((c) => c.d > 0 && c.d < span).sort((a, b) => a.d - b.d)
  return [start, ...between.map((c) => c.p), end]
}

/** The HUD set's folder, where the screens' bitmaps are served beside `reticle-screens.json`. */
const HUD_SET_URL = '/static/weapons-assets/halo_infinite/hud/'

/** reticleBitmapUrls: the bitmaps the served screens draw, by tag id (`eb1ce02e`), with their URLs. */
export function reticleBitmapUrls(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [id, file] of Object.entries(served?.bitmaps ?? {})) if (/^[\w.-]+\.png$/.test(file)) out[id] = HUD_SET_URL + file
  return out
}

/**
 * srgb: a linear channel (0..1) sRGB-encoded. A CUI color, once decoded by the vertex program
 * (`cuiVertexColor`), is linear light in the UI surface the game composites in linear light; the
 * canvas takes sRGB. A prim's `rgba` is the color before the decode (`paintReticleScreen` applies it).
 */
const srgb = (v: number) => {
  const c = Math.min(1, Math.max(0, v))
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055
}
const css = ([r, g, b, a]: Argb) => `rgba(${Math.round(srgb(r) * 255)},${Math.round(srgb(g) * 255)},${Math.round(srgb(b) * 255)},${Math.max(0, Math.min(1, a))})`
const tinted = new Map<string, HTMLCanvasElement>()

/**
 * tintedImage: `img` under an RGB ink by the quad's tint blend (`ImageLook.tint`; cached by bitmap, ink
 * and blend): multiplied (Modulate), taken from the ink (Override), or moved toward the ink by `tintAlpha`
 * (LinearBlendRGB). The bitmap's alpha is kept.
 */
function tintedImage(bitmap: string, img: CanvasImageSource & { width: number; height: number }, rgba: Argb, mode: ImageLook['tint'] = 'modulate', amount = 1): HTMLCanvasElement | null {
  const key = `${bitmap}|${rgba.slice(0, 3).map((v) => v.toFixed(3)).join(',')}|${mode}|${amount.toFixed(3)}`
  let c = tinted.get(key)
  if (c) return c
  if (typeof document === 'undefined' || !img.width) return null
  c = document.createElement('canvas')
  c.width = img.width
  c.height = img.height
  // CPU-backed (willReadFrequently): the light layer draws this canvas and then reads itself
  // (`paintReticleScreen`); a GPU-backed source made that read wait on the GPU, behind the 3D frame
  // (Live Fire 0:34 on test.86: one 448 ms getImageData; 8 ms against 0.6 ms per read in the page).
  const g = c.getContext('2d', { willReadFrequently: true })
  if (!g) return null
  g.drawImage(img, 0, 0)
  g.fillStyle = css([rgba[0], rgba[1], rgba[2], 1])
  if (mode === 'override') {
    g.globalCompositeOperation = 'source-in'
    g.fillRect(0, 0, c.width, c.height)
  } else if (mode === 'linear') {
    g.globalCompositeOperation = 'source-atop'
    g.globalAlpha = Math.max(0, Math.min(1, amount))
    g.fillRect(0, 0, c.width, c.height)
  } else if (rgba[0] < 1 || rgba[1] < 1 || rgba[2] < 1) {
    // Modulate per texel. The canvas's 'multiply' fill cannot do it: it blends the ink over the
    // texel by the texel's alpha (ink x (1 - a) + ink x color x a), so a partly clear dark texel
    // comes out near the ink. The Vestige sight's black rims (28f93cf0, white tint, alpha 0.73 at
    // the edges and a faint hex grid inside) drew as a grey hex wash over the whole view that way.
    const px = g.getImageData(0, 0, c.width, c.height)
    modulateTexels(px.data, [srgb(rgba[0]), srgb(rgba[1]), srgb(rgba[2])])
    g.putImageData(px, 0, 0)
  }
  // A white ink modulates nothing: the bitmap as it is.
  if (tinted.size > 256) tinted.clear()
  tinted.set(key, c)
  return c
}

/**
 * modulateTexels: RGBA texels (0..255, unpremultiplied, as `getImageData` reads them) times an
 * sRGB-encoded ink (0..1) in place, the alpha kept (Modulate: the bitmap's color times the tint).
 */
export function modulateTexels(d: Uint8ClampedArray, ink: readonly [number, number, number]): void {
  for (let i = 0; i < d.length; i += 4) {
    d[i] = Math.round(d[i] * ink[0])
    d[i + 1] = Math.round(d[i + 1] * ink[1])
    d[i + 2] = Math.round(d[i + 2] * ink[2])
  }
}

/** meterImage: a meter quad's bitmap filled along its width (`Meter`) under the ink (cached). */
function meterImage(bitmap: string, img: CanvasImageSource & { width: number; height: number }, rgba: Argb, t: Meter, linearOut = false): HTMLCanvasElement | null {
  const key = `${bitmap}|meter|${linearOut ? 'L' : 'S'}|${[...rgba.slice(0, 3), ...t.left, ...t.right, t.value].map((v) => v.toFixed(3)).join(',')}`
  const enc = linearOut ? (v: number) => v : srgb
  let c = tinted.get(key)
  if (c) return c
  if (typeof document === 'undefined' || !img.width) return null
  c = document.createElement('canvas')
  c.width = img.width
  c.height = img.height
  const g = c.getContext('2d', { willReadFrequently: true })
  if (!g) return null
  g.drawImage(img, 0, 0)
  const px = g.getImageData(0, 0, c.width, c.height)
  const d = px.data
  for (let i = 0; i < d.length; i += 4) {
    // Each color times the ink as the CUI vertex program hands it over (`cuiVertexRgb`).
    const k = ((i / 4) % c.width + 0.5) / c.width < t.value ? t.left : t.right
    d[i] = Math.round(enc(cuiVertexRgb(k[0] * rgba[0])) * 255)
    d[i + 1] = Math.round(enc(cuiVertexRgb(k[1] * rgba[1])) * 255)
    d[i + 2] = Math.round(enc(cuiVertexRgb(k[2] * rgba[2])) * 255)
    d[i + 3] = Math.round(Math.max(0, Math.min(1, (d[i + 3] / 255) * k[3])) * 255)
  }
  g.putImageData(px, 0, 0)
  if (tinted.size > 256) tinted.clear()
  tinted.set(key, c)
  return c
}

/** smoothstep01: the two-tone program's s(t) = t t (3 - 2 t) of t held to 0..1. */
const smoothstep01 = (t: number) => { const x = t < 0 ? 0 : t > 1 ? 1 : t; return x * x * (3 - 2 * x) }

/**
 * twoToneImage: a two-tone quad's bitmap colored by its meter (`TwoTone`) and the ink (cached). The
 * left color's weight is the program's w = 0.999 s((Cur + Edge - B) / 2 Edge) (Library hud-wires.md
 * "The color formula", pixel 631fd86e L214-L224, CONFIRMED); an edge of 0 is a step (B below Cur
 * takes left). `linearOut`: the texels are written as linear light (the light layer's bytes, as
 * `litImage` writes them); otherwise sRGB-encoded for a covering canvas.
 */
function twoToneImage(bitmap: string, img: CanvasImageSource & { width: number; height: number }, rgba: Argb, t: TwoTone, linearOut = false): HTMLCanvasElement | null {
  const key = `${bitmap}|${linearOut ? 'L' : 'S'}|${[...rgba.slice(0, 3), ...t.left, ...t.right, t.meter, t.edge].map((v) => v.toFixed(3)).join(',')}`
  let c = tinted.get(key)
  if (c) return c
  if (typeof document === 'undefined' || !img.width) return null
  c = document.createElement('canvas')
  c.width = img.width
  c.height = img.height
  const g = c.getContext('2d', { willReadFrequently: true })
  if (!g) return null
  g.drawImage(img, 0, 0)
  const px = g.getImageData(0, 0, c.width, c.height)
  const d = px.data
  // Each color times the ink as the CUI vertex program hands it over (`cuiVertexRgb`), then lerped.
  const left = [0, 1, 2].map((j) => cuiVertexRgb(t.left[j] * rgba[j])), right = [0, 1, 2].map((j) => cuiVertexRgb(t.right[j] * rgba[j]))
  for (let i = 0; i < d.length; i += 4) {
    const u = d[i + 2] / 255
    // f: the right color's weight (1 - w).
    const f = t.edge > 0 ? 1 - 0.999 * smoothstep01((t.meter + t.edge - u) / (2 * t.edge)) : u < t.meter ? 0 : 1
    const ch = (j: number) => (t.left[j] + (t.right[j] - t.left[j]) * f)
    const rgb = (j: number) => left[j] + (right[j] - left[j]) * f
    const enc = linearOut ? (v: number) => v : srgb
    const a = (d[i + 3] / 255) * ch(3)
    d[i] = Math.round(enc(rgb(0)) * 255)
    d[i + 1] = Math.round(enc(rgb(1)) * 255)
    d[i + 2] = Math.round(enc(rgb(2)) * 255)
    d[i + 3] = Math.round(Math.max(0, Math.min(1, a)) * 255)
  }
  g.putImageData(px, 0, 0)
  if (tinted.size > 256) tinted.clear()
  tinted.set(key, c)
  return c
}

/** The CSS family of a text face: the HUD build's (`hudFonts.HUD_FONT_FACES`), then the app's display faces. */
const TEXT_FAMILY: Readonly<Record<TextFace['family'], string>> = {
  Industry: "Industry, Bahnschrift, 'Segoe UI', system-ui, sans-serif",
  'Normative Pro': "'Normative Pro', Bahnschrift, 'Segoe UI', system-ui, sans-serif",
  Consolas: "Consolas, 'Cascadia Mono', monospace",
}

/** linear: an sRGB-encoded channel (0..1) as linear light. */
const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
/** cssLight: a linear color written as is, for the linear light layer (`addLight`). */
const cssLight = ([r, g, b, a]: Argb) => `rgba(${Math.round(Math.min(1, Math.max(0, r)) * 255)},${Math.round(Math.min(1, Math.max(0, g)) * 255)},${Math.round(Math.min(1, Math.max(0, b)) * 255)},${Math.max(0, Math.min(1, a))})`
const lit = new Map<string, HTMLCanvasElement>()

/**
 * litImage: `img` under its ink as linear light (cached by bitmap, ink and tint blend): each texel's
 * sRGB color made linear, then tinted as `tintedImage` does, the bitmap's alpha kept.
 */
function litImage(bitmap: string, img: CanvasImageSource & { width: number; height: number }, rgba: Argb, mode: ImageLook['tint'] = 'modulate', amount = 1): HTMLCanvasElement | null {
  const key = `${bitmap}|${rgba.slice(0, 3).map((v) => v.toFixed(3)).join(',')}|${mode}|${amount.toFixed(3)}`
  let c = lit.get(key)
  if (c) return c
  if (typeof document === 'undefined' || !img.width) return null
  c = document.createElement('canvas')
  c.width = img.width
  c.height = img.height
  const g = c.getContext('2d', { willReadFrequently: true })
  if (!g) return null
  g.drawImage(img, 0, 0)
  const px = g.getImageData(0, 0, c.width, c.height)
  const d = px.data
  const t = Math.max(0, Math.min(1, amount))
  for (let i = 0; i < d.length; i += 4) {
    for (let j = 0; j < 3; j++) {
      const v = linear(d[i + j] / 255)
      const ink = Math.max(0, Math.min(1, rgba[j]))
      d[i + j] = Math.round(255 * (mode === 'override' ? ink : mode === 'linear' ? v + (ink - v) * t : v * ink))
    }
  }
  g.putImageData(px, 0, 0)
  if (lit.size > 256) lit.clear()
  lit.set(key, c)
  return c
}

/**
 * boostTexels: RGBA texels (0..255, unpremultiplied) as a quad's pixel program writes them at a col.a
 * `a` over 1 (`quadAlpha`): per texel, alpha x = A x a, the premultiplied color saturate(color x x) in
 * linear light and the alpha saturate(x), stored unpremultiplied (color / alpha) in the texels'
 * encoding (`linearTexels`: the light layer's linear bytes; otherwise sRGB). A texel whose A x a stays
 * at or under 1 keeps its color; above it the texel covers fully and brightens until a channel
 * saturates.
 */
export function boostTexels(src: ArrayLike<number>, a: number, linearTexels: boolean, out: Uint8ClampedArray): void {
  for (let i = 0; i < out.length; i += 4) {
    const x = (src[i + 3] / 255) * a
    const cover = x > 1 ? 1 : x
    if (cover <= 0) { out[i] = out[i + 1] = out[i + 2] = out[i + 3] = 0; continue }
    for (let j = 0; j < 3; j++) {
      const v = linearTexels ? src[i + j] / 255 : linear(src[i + j] / 255)
      const c = Math.min(1, v * x) / cover
      out[i + j] = Math.round(255 * (linearTexels ? c : srgb(c)))
    }
    out[i + 3] = Math.round(255 * cover)
  }
}

const boosted = new WeakMap<CanvasImageSource, { px: Uint8ClampedArray; by: Map<string, HTMLCanvasElement> }>()

/**
 * boostedImage: `src` (a drawn quad's image, `tintedImage` and the like) at a col.a over 1
 * (`boostTexels`), drawn at globalAlpha 1. The source's texels are read once per source canvas; each
 * col.a (to 0.01) is one put, cached.
 */
function boostedImage(src: HTMLCanvasElement, a: number, linearTexels: boolean): HTMLCanvasElement | null {
  let e = boosted.get(src)
  if (!e) {
    const g = src.getContext('2d', { willReadFrequently: true })
    if (!g) return null
    e = { px: g.getImageData(0, 0, src.width, src.height).data, by: new Map() }
    boosted.set(src, e)
  }
  const key = `${a.toFixed(2)}|${linearTexels ? 1 : 0}`
  let c = e.by.get(key)
  if (c) return c
  c = document.createElement('canvas')
  c.width = src.width
  c.height = src.height
  // CPU-backed, as `tintedImage`'s: the light layer reads after drawing it.
  const g = c.getContext('2d', { willReadFrequently: true })
  if (!g) return null
  const px = g.createImageData(c.width, c.height)
  boostTexels(e.px, Number(a.toFixed(2)), linearTexels, px.data)
  g.putImageData(px, 0, 0)
  if (e.by.size > 64) e.by.clear()
  e.by.set(key, c)
  return c
}

/**
 * encodeLight: linear light (`src`, RGBA unpremultiplied, alpha scaled by `scale` to 0..1, as
 * `getImageData` reads a layer drawn with 'lighter') sRGB-encoded into `out` (RGBA 0..255,
 * unpremultiplied), with the alpha of its brightest channel, so adding it ('lighter') adds the encoded
 * light and nothing more.
 */
export function encodeLight(src: ArrayLike<number>, scale: number, out: Uint8ClampedArray): void {
  for (let i = 0; i < out.length; i += 4) {
    const a = src[i + 3] / scale
    if (a <= 0) { out[i] = out[i + 1] = out[i + 2] = out[i + 3] = 0; continue }
    const r = srgb((src[i] / scale) * a), g = srgb((src[i + 1] / scale) * a), b = srgb((src[i + 2] / scale) * a)
    const m = Math.max(r, g, b)
    if (m <= 0) { out[i] = out[i + 1] = out[i + 2] = out[i + 3] = 0; continue }
    out[i] = (255 * r) / m
    out[i + 1] = (255 * g) / m
    out[i + 2] = (255 * b) / m
    out[i + 3] = 255 * m
  }
}

export type Layer = { c: HTMLCanvasElement; g: CanvasRenderingContext2D; f16: boolean }
let lightLayer: Layer | null = null
let lightOut: Layer | null = null
/** layerOf: a grow-only canvas of at least `w` x `h`; `readable` false makes it GPU-backed (no `willReadFrequently`), never to be read back. */
const layerOf = (prev: Layer | null, w: number, h: number, f16: boolean, readable = true): Layer | null => {
  if (prev && prev.c.width >= w && prev.c.height >= h) return prev
  const c = prev?.c ?? document.createElement('canvas')
  c.width = Math.max(w, prev?.c.width ?? 0)
  c.height = Math.max(h, prev?.c.height ?? 0)
  const settings = { ...(readable ? { willReadFrequently: true } : {}), ...(f16 ? { colorType: 'float16' } : {}) } as CanvasRenderingContext2DSettings
  const g = c.getContext('2d', settings)
  if (!g) return null
  const attrs = g.getContextAttributes() as CanvasRenderingContext2DSettings & { colorType?: string }
  return { c, g, f16: attrs.colorType === 'float16' }
}

/** What `paintReticleScreen` adds its light layer's step times to when given one (`stats`). */
export interface LightStats {
  readMs: number
  encodeMs: number
  putMs: number
  drawMs: number
  boxPx: number
}

/**
 * A caller-owned linear light layer (`paintReticleScreen`'s `linear`, the `scopeLinear` knob, docs/FRAME-RATE.md
 * Round 5 step 1): a float16 canvas WITHOUT `willReadFrequently` (GPU-backed, never read back), grow-only, its
 * own instance. After a paint, `box` is where the layer's top-left sits in `ctx`'s device pixels (the whole
 * layer canvas holds the light: premultiplied linear light, cleared outside the box), or null without light.
 * `unsupported`: the browser gave no float16 context; the paint then takes the readback path.
 */
export interface LinearLight {
  layer: Layer | null
  unsupported: boolean
  box: { x: number; y: number; w: number; h: number } | null
}

/** linearLight: an empty caller-owned linear light layer (`LinearLight`). */
export function linearLight(): LinearLight {
  return { layer: null, unsupported: false, box: null }
}

/**
 * paintReticleScreen draws primitives centered at (cx, cy), `k` screen pixels per canvas unit:
 * first the outline pass (black, under every outlined primitive), then the primitives.
 *
 * Additive primitives (blend 41) add light. The CUI colors are linear light, and the game adds an
 * additive widget's color over the scene in linear light (its quad shader writes alpha x (1 -
 * Additiveness); Library hud-reticle.md), so they are summed in a linear layer (float16 where the
 * browser has it) and added over the scene in linear light: summing their encoded colors instead (the
 * canvas's own 'lighter') clamps two overlapping pink layers, as the kill marker's two flare quads at
 * its opacity 2, to white, and dims every partial alpha (a line's fade, a glow's edge); adding the
 * encoded light to the encoded scene (a CSS blend) whitens it on any lit scene.
 *
 * `light`: where the light goes when `ctx` is a transparent canvas over the scene (the viewer's HUD):
 * a canvas the size of `ctx`, cleared by the caller, which gets the light sRGB-encoded and
 * premultiplied (a pixel stores srgb(L)) for the 3D output pass to add (`hudLight3d`). Without it (the
 * video export, whose canvas holds the frame) the light is added into `ctx` in linear light
 * (`addLinearLight`). Returns whether there were additive primitives (whether `light` got any).
 *
 * `inOrder`: the screen composites in its draw order, as the game's UI surface does (scene x (1 - a) +
 * rgb, Library hud-reticle.md): a covering primitive drawn after an additive one takes that light
 * away by its alpha, one drawn before it leaves it whole. `ctx` then holds the covering layer alone,
 * for the 3D pass to lay under the light (`hudLight3d`), never over it.
 *
 * `stats`: when given (the frame record, docs/FRAME-RATE.md Round 5), the light layer's steps are timed
 * and ADDED to it: the layer's read (`readMs`), its encode (`encodeMs`), the encoded put (`putMs`), the
 * draw into `light` (`drawMs`) and the box's pixels (`boxPx`). Without it, no timing call is made.
 *
 * `linear`: the light goes into the caller's own float16 layer (`LinearLight`) and stays there for the
 * 3D pass to take as a half-float texture (`hudLight3d`'s linear mode): no read, encode, put or draw into
 * `light`. `light` must still be given (it gets the light if the browser has no float16 context).
 */
export function paintReticleScreen(ctx: CanvasRenderingContext2D, prims: readonly ReticlePrim[], cx: number, cy: number, k: number, images: (bitmap: string) => (CanvasImageSource & { width: number; height: number }) | null | undefined, light?: CanvasRenderingContext2D | null, inOrder = false, stats?: LightStats, linear?: LinearLight): boolean {
  const path = (g: CanvasRenderingContext2D, pts: readonly number[], closed: boolean) => {
    g.beginPath()
    for (let i = 0; i < pts.length; i += 2) {
      const x = cx + pts[i] * k, y = cy + pts[i + 1] * k
      if (i === 0) g.moveTo(x, y)
      else g.lineTo(x, y)
    }
    if (closed) g.closePath()
  }
  ctx.save()
  ctx.shadowColor = 'transparent'
  ctx.lineJoin = 'round'
  ctx.lineCap = 'butt'
  for (const p of prims) {
    if ((p.kind !== 'fill' && p.kind !== 'stroke') || p.outline <= 0) continue
    ctx.globalAlpha = 1
    ctx.strokeStyle = ctx.fillStyle = `rgba(0,0,0,${Math.min(1, p.rgba[3])})`
    if (p.kind === 'fill') { path(ctx, p.pts, true); ctx.lineWidth = 2 * p.outline * k; ctx.stroke(); ctx.fill() }
    else { path(ctx, p.pts, p.closed); ctx.lineWidth = (p.width + 2 * p.outline) * k; ctx.stroke() }
  }
  // `light`: drawn into the linear layer (colors as they are, bitmaps made linear).
  const drawPrim = (g: CanvasRenderingContext2D, raw: ReticlePrim, light: boolean, op?: GlobalCompositeOperation) => {
    const ink = light ? cssLight : css
    // Every CUI element's color times its tint reaches its program packed to 8 bits and sRGB-decoded
    // (`cuiVertexColor`); two-tone and meter quads decode each of their colors times the ink themselves.
    const p = raw.kind === 'image' && (raw.twoTone || raw.meter) ? raw : ({ ...raw, rgba: cuiVertexColor(raw.rgba) } as ReticlePrim)
    g.globalCompositeOperation = op ?? (p.additive ? 'lighter' : p.multiply ? 'multiply' : 'source-over')
    g.globalAlpha = 1
    if (p.kind === 'fill') {
      path(g, p.pts, true)
      if (p.fade) {
        const grad = g.createLinearGradient(cx + p.fade.x0 * k, cy + p.fade.y0 * k, cx + p.fade.x1 * k, cy + p.fade.y1 * k)
        // The end opacities sit at the ends and the stroke's own at the middle, linear between (`lineFadeAt`;
        // CONFIRMED: vertex program a2593777 lerps each control point's packed colour, alpha byte included,
        // start -> center over t 0..0.5 and center -> end over 0.5..1).
        for (const t of [0, 0.5, 1]) grad.addColorStop(t, ink([p.rgba[0], p.rgba[1], p.rgba[2], p.rgba[3] * lineFadeAt(p.fade.a0, p.fade.a1, t)]))
        g.fillStyle = grad
      } else g.fillStyle = ink(p.rgba)
      g.fill()
    } else if (p.kind === 'stroke') {
      // A ring whose fade is wider than a pixel is drawn with it (`ringFade`); under that the canvas's
      // own antialiasing is the fade.
      const fade = p.ring && scaleOf(p.ring.m) * k > 1 ? ringFade(p.ring) : null
      if (p.ring && fade) {
        const { m: [a, b, c, d, e, f], x, y } = p.ring
        const from = Math.max(0, fade[0]), end = fade[3]
        const at = (r: number) => Math.max(0, Math.min(1, (r - from) / (end - from)))
        const clear = ink([p.rgba[0], p.rgba[1], p.rgba[2], 0]), solid = ink(p.rgba)
        g.save()
        g.setTransform(g.getTransform().multiply(new DOMMatrix([a * k, b * k, c * k, d * k, cx + e * k, cy + f * k])))
        const grad = g.createRadialGradient(x, y, from, x, y, end)
        grad.addColorStop(0, fade[1] > from ? clear : solid)
        grad.addColorStop(at(fade[1]), solid)
        grad.addColorStop(at(fade[2]), solid)
        grad.addColorStop(1, clear)
        g.fillStyle = grad
        g.fillRect(x - end, y - end, 2 * end, 2 * end)
        g.restore()
        return
      }
      path(g, p.pts, p.closed)
      g.strokeStyle = ink(p.rgba)
      g.lineWidth = p.width * k
      g.stroke()
    } else if (p.kind === 'text') {
      if (p.size <= 0) return
      const [a, b, c, d, e, f] = p.m
      g.save()
      g.setTransform(g.getTransform().multiply(new DOMMatrix([a * k, b * k, c * k, d * k, cx + e * k, cy + f * k])))
      g.font = `${p.face.weight} ${p.size}px ${TEXT_FAMILY[p.face.family]}`
      // Tracking: thousandths of the em between letters (canvas letterSpacing where the browser has it).
      const spaced = g as CanvasRenderingContext2D & { letterSpacing?: string }
      if ('letterSpacing' in spaced) spaced.letterSpacing = `${(p.tracking / 1000) * p.size}px`
      g.textAlign = p.align === 0.5 ? 'center' : p.align === 1 ? 'right' : 'left'
      g.textBaseline = p.valign === 0.5 ? 'middle' : p.valign === 1 ? 'bottom' : 'top'
      g.fillStyle = ink(p.rgba)
      g.fillText(p.text, p.align * p.w, p.valign * p.h)
      g.restore()
    } else {
      const img = images(p.bitmap)
      // Into the light layer every source is linear light (two-tone and meter quads included: written
      // sRGB-encoded there, their light was encoded twice, brighter and whiter than the game's).
      const src = img ? (p.twoTone ? twoToneImage(p.bitmap, img, p.rgba, p.twoTone, light) : p.meter ? meterImage(p.bitmap, img, p.rgba, p.meter, light) : light ? litImage(p.bitmap, img, p.rgba, p.tint, p.tintAlpha) : tintedImage(p.bitmap, img, p.rgba, p.tint, p.tintAlpha)) : null
      if (!img || !src) return
      // A col.a over 1 brightens the quad until a channel saturates (`quadAlpha`, `boostedImage`).
      const over = p.rgba[3] > 1
      const drawn = over ? boostedImage(src, p.rgba[3], light) : src
      if (!drawn) return
      // A quad without a size draws at its bitmap's own size, centered on its box.
      const w = p.w > 0 ? p.w : img.width, h = p.h > 0 ? p.h : img.height
      const x0 = p.w > 0 ? 0 : -w / 2, y0 = p.h > 0 ? 0 : -h / 2
      const [a, b, c, d, e, f] = p.m
      g.save()
      g.globalAlpha = over ? 1 : Math.max(0, p.rgba[3])
      g.setTransform(g.getTransform().multiply(new DOMMatrix([a * k, b * k, c * k, d * k, cx + e * k, cy + f * k])))
      // A flip mirrors the bitmap in its box.
      g.translate(x0 + w / 2, y0 + h / 2)
      g.scale(p.flipX ? -1 : 1, p.flipY ? -1 : 1)
      if (p.tileU || p.tileV) {
        // A tiled axis repeats the bitmap at its own size (one texel a canvas unit); the other stretches.
        const pattern = g.createPattern(drawn, p.tileU && p.tileV ? 'repeat' : p.tileU ? 'repeat-x' : 'repeat-y')
        if (pattern) {
          pattern.setTransform(new DOMMatrix([p.tileU ? 1 : w / drawn.width, 0, 0, p.tileV ? 1 : h / drawn.height, -w / 2, -h / 2]))
          g.fillStyle = pattern
          g.fillRect(-w / 2, -h / 2, w, h)
        }
      } else g.drawImage(drawn, -w / 2, -h / 2, w, h)
      g.restore()
    }
  }
  // A vector primitive's additive alpha over 1 (a running opacity over 1) draws as whole passes and the
  // remainder, which adds the same light as one pass at that alpha; any other blend draws at 1. A quad
  // over 1 draws once, saturated per texel as its program does (`boostedImage`).
  const draw = (g: CanvasRenderingContext2D, p: ReticlePrim, light: boolean) => {
    const a = p.rgba[3]
    const passes = p.additive && a > 1 && p.kind !== 'image' ? Math.ceil(a) : 1
    for (let i = 0; i < passes; i++) drawPrim(g, passes > 1 ? ({ ...p, rgba: [p.rgba[0], p.rgba[1], p.rgba[2], Math.min(1, a - i)] } as ReticlePrim) : p, light)
  }
  const additive = prims.some((p) => p.additive)
  const box = lightBox(prims, cx, cy, k, images, ctx.getTransform(), ctx.canvas.width, ctx.canvas.height)
  // The caller's own float16 layer (`linear`), GPU-backed; without float16 the readback path below.
  let own: Layer | null = null
  if (linear) {
    linear.box = null
    if (box && !linear.unsupported && typeof document !== 'undefined') {
      own = linear.layer = layerOf(linear.layer, box.w, box.h, true, false)
      if (!own?.f16) { linear.unsupported = true; linear.layer = own = null }
    }
  }
  const layer = own ?? (box && typeof document !== 'undefined' ? (lightLayer = layerOf(lightLayer, box.w, box.h, true)) : null)
  const out = own ? null : layer && box ? (lightOut = layerOf(lightOut, box.w, box.h, false)) : null
  for (const p of prims) if (!p.additive) draw(ctx, p, false)
  if (!layer || (!out && !own)) {
    if (light) { light.save(); light.setTransform(ctx.getTransform()) }
    for (const p of prims) if (p.additive) draw(light ?? ctx, p, false)
    light?.restore()
  }
  if (layer && (out || own) && box) {
    // The layer has the canvas's transform, moved to the light's box.
    const t = ctx.getTransform()
    const g = layer.g
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.globalCompositeOperation = 'source-over'
    // The caller's layer is taken whole as a texture: all of it cleared, not only the box.
    if (own) g.clearRect(0, 0, own.c.width, own.c.height)
    else g.clearRect(0, 0, box.w, box.h)
    g.setTransform(t.a, t.b, t.c, t.d, t.e - box.x, t.f - box.y)
    g.lineJoin = 'round'
    g.lineCap = 'butt'
    // In order, a covering primitive takes away the light drawn before it by its alpha (`inOrder`).
    for (const p of prims) {
      if (p.additive) draw(g, p, true)
      else if (inOrder && !p.multiply) drawPrim(g, p, true, 'destination-out')
    }
    if (own && linear) {
      // Left in the caller's layer for the 3D pass (`hudLight3d` linear mode): no readback.
      g.setTransform(1, 0, 0, 1, 0, 0)
      linear.box = box
      ctx.restore()
      return additive
    }
    if (!out) { ctx.restore(); return additive }
    let ts = stats ? performance.now() : 0
    const read = layer.f16
      ? (g.getImageData(0, 0, box.w, box.h, { pixelFormat: 'rgba-float16' } as ImageDataSettings).data as ArrayLike<number>)
      : g.getImageData(0, 0, box.w, box.h).data
    if (stats) { const n = performance.now(); stats.readMs += n - ts; ts = n }
    const px = out.g.createImageData(box.w, box.h)
    encodeLight(read, layer.f16 ? 1 : 255, px.data)
    if (stats) { const n = performance.now(); stats.encodeMs += n - ts; ts = n }
    out.g.putImageData(px, 0, 0)
    if (stats) { const n = performance.now(); stats.putMs += n - ts; ts = n; stats.boxPx += box.w * box.h }
    if (light) {
      // The caller adds it over the scene (the viewer's 3D output pass, `hudLight3d`).
      light.save()
      light.setTransform(1, 0, 0, 1, 0, 0)
      light.globalCompositeOperation = 'source-over'
      light.globalAlpha = 1
      light.drawImage(out.c, 0, 0, box.w, box.h, box.x, box.y, box.w, box.h)
      light.restore()
      if (stats) stats.drawMs += performance.now() - ts
    } else {
      // Onto the frame (the export): added in linear light, as the game's composite does.
      const frame = ctx.getImageData(box.x, box.y, box.w, box.h)
      addLinearLight(frame.data, read, layer.f16 ? 1 : 255)
      ctx.putImageData(frame, box.x, box.y)
    }
  }
  ctx.restore()
  return additive
}

/**
 * addLinearLight: linear light (`light`, RGBA unpremultiplied, scaled by `scale` to 0..1, as
 * `getImageData` reads the light layer) added over an sRGB-encoded image (`frame`, RGBA 0..255) in
 * linear light, the image's alpha kept: each channel becomes srgb(linear(frame) + light x alpha).
 */
export function addLinearLight(frame: Uint8ClampedArray, light: ArrayLike<number>, scale: number): void {
  for (let i = 0; i < frame.length; i += 4) {
    const a = light[i + 3] / scale
    if (a <= 0) continue
    for (let j = 0; j < 3; j++) frame[i + j] = Math.round(255 * srgb(linear(frame[i + j] / 255) + (light[i + j] / scale) * a))
  }
}

/**
 * lightBox: the canvas pixels the additive primitives can reach (their points, a stroke's half width,
 * a quad's or a text's box), under the canvas transform `t`, inside the canvas; null without any.
 */
function lightBox(prims: readonly ReticlePrim[], cx: number, cy: number, k: number, images: (bitmap: string) => { width: number; height: number } | null | undefined, t: DOMMatrix, cw: number, ch: number): { x: number; y: number; w: number; h: number } | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  const add = (x: number, y: number, pad: number) => {
    const px = t.a * x + t.c * y + t.e, py = t.b * x + t.d * y + t.f
    const s = pad * Math.hypot(t.a, t.b)
    x0 = Math.min(x0, px - s); y0 = Math.min(y0, py - s); x1 = Math.max(x1, px + s); y1 = Math.max(y1, py + s)
  }
  for (const p of prims) {
    if (!p.additive || p.rgba[3] <= 0) continue
    if (p.kind === 'fill' || p.kind === 'stroke') {
      const pad = p.kind === 'stroke' ? (p.width * k) / 2 + 1 : 1
      for (let i = 0; i < p.pts.length; i += 2) add(cx + p.pts[i] * k, cy + p.pts[i + 1] * k, pad)
    } else {
      const img = p.kind === 'image' ? images(p.bitmap) : null
      const w = p.w > 0 ? p.w : img?.width ?? 0, h = p.h > 0 ? p.h : img?.height ?? 0
      const ox = p.w > 0 ? 0 : -w / 2, oy = p.h > 0 ? 0 : -h / 2
      // Text can reach past its box (a left-aligned line runs on): its size around the box.
      const extra = p.kind === 'text' ? p.size * 4 : 0
      const [a, b, c, d, e, f] = p.m
      for (const [u, v] of [[ox - extra, oy - extra], [ox + w + extra, oy - extra], [ox - extra, oy + h + extra], [ox + w + extra, oy + h + extra]]) add(cx + (a * u + c * v + e) * k, cy + (b * u + d * v + f) * k, 1)
    }
  }
  if (x1 < x0) return null
  const x = Math.max(0, Math.floor(x0)), y = Math.max(0, Math.floor(y0))
  const w = Math.min(cw, Math.ceil(x1)) - x, h = Math.min(ch, Math.ceil(y1)) - y
  return w > 0 && h > 0 ? { x, y, w, h } : null
}


