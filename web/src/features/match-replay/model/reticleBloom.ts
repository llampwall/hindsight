// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * reticleBloom.ts — THE HIP RETICLE'S LIVE BLOOM, from the film's shots and the weapon's own barrel.
 *
 * The game's chain (HaloInfinite.exe, infinite-library docs/research/hud-reticle.md "The live error",
 * every step CONFIRMED by disassembly unless marked):
 * - Each barrel has a runtime error state (0x54 bytes a barrel, the weapon object's block at
 *   +0x44c); its float +0x2c is the ERROR FRACTION.
 * - Every tick it decays by dt x `runtime error deceleration rate` (barrel +0xc8, = 1 / `deceleration
 *   time` +0xc0), floored at 0 (0x14060ccdc).
 * - Every shot (0x1408e1e04, from the projectile spawn 0x14202f3a0) clamps it to [0, 1] and adds the
 *   barrel's accuracy penalty error function evaluated at that clamped fraction: `firing penalty
 *   function` (barrel +0x110), or `firing crouched penalty function` (+0x124) when the shooter's
 *   [unit+0x544] is 1 (INFERRED: fully crouched). An empty block adds nothing (0x1406d2e48).
 * - The reticle reads barrel 0's fraction, clamped to [0, 1] (0x140613a34), as the error angle
 *   lerp(error angle min, max, fraction) (0x1406152a4): `reticleCones`, `normalizedBloom`.
 *
 * Here the fraction is a pure function of the film: the followed player's shots in his current life
 * (`doc.shots`, his life's slot, the held weapon), crouched when a `crouch` stance covers the shot.
 * INFERRED: every shot of the held weapon counts against barrel 0 (the film does not say which barrel
 * fired); the decay runs continuously between shots (the game's per-tick steps, 1/60 s).
 * NOT MODELED: the moving and turning penalty functions (barrel +0x138, +0x14c: their applier is not
 * traced), the dual-wield blocks (no dual wielding in multiplayer).
 */
import { frameToMs, isAliveAt, trackWindow } from '@/lib/replay/replayLogic'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import type { PenaltyFunction, WeaponReticle } from './reticleScreens'

/** One shot as the bloom reads it: film time (s) and whether the shooter was crouched. */
export interface BloomShot { s: number; crouched: boolean }

/**
 * penaltyValue evaluates a mapping function at x: Min + (Max - Min) x its sub-function (identity:
 * x; transition: x clamped to [Min, Max]; constant: Min; multi-spline: the first curve's piece whose
 * end is at or past x, a kind-10 piece in u = sign(t)|t|^e of t = (x - start) / width), as
 * third_party/map-images/library/effect_functions.go reads them. Another type adds nothing.
 */
export function penaltyValue(fn: PenaltyFunction | undefined, x: number): number {
  if (!fn) return 0
  switch (fn.type) {
    case 0: return fn.min + (fn.max - fn.min) * x
    case 1: return fn.min
    case 2: return Math.min(fn.max, Math.max(fn.min, x))
    case 8: {
      const curve = fn.curves?.[0]
      if (!curve?.length) return 0
      const seg = curve.find((p) => x <= p.end) ?? curve[curve.length - 1]
      let u = x
      if ((seg.width ?? 0) > 0) {
        const t = (x - (seg.start ?? 0)) / (seg.width as number)
        u = Math.sign(t) * Math.abs(t) ** (seg.exponent ?? 1)
      }
      let v = 0
      for (const c of seg.coefs) v = v * u + c
      return fn.min + (fn.max - fn.min) * v
    }
    default: return 0
  }
}

/**
 * adsEnabledFraction: the zoom divisor's ADS fraction t at ADS state `s` (0 at the hip, 1 fully
 * aimed), CONFIRMED from HaloInfinite.exe 0x14049b808: e = west +0x188 (`adsEnabled`); when |e - 1| <
 * 1e-4, t is 1 if |s - 1| < 1e-4, else 0 (0x1422511f2); otherwise x = clamp01((s - e) / (1 - e)) and
 * t is the west +0x18c function (`adsCurve`) at x through the generic evaluator 0x140473ba0: its
 * sub-function's value, clamped to [0, 1] when its header byte +1 bit 2 is set (`adsCurveClamp`,
 * 0x14049b951), then Min + (Max - Min) x it. A sight without the function data gives 0 (INFERRED: the
 * evaluator's empty function).
 */
export function adsEnabledFraction(w: Pick<WeaponReticle, 'adsEnabled' | 'adsCurve' | 'adsCurveClamp'>, s: number): number {
  const e = w.adsEnabled ?? 0
  if (Math.abs(e - 1) < 1e-4) return Math.abs(s - 1) < 1e-4 ? 1 : 0
  const x = Math.min(1, Math.max(0, (s - e) / (1 - e)))
  const fn = w.adsCurve
  if (!fn) return 0
  // A constant's sub-function is its Min; the others' value is read on a 0..1 range, then mapped.
  let v = fn.type === 1 ? fn.min : penaltyValue({ ...fn, min: 0, max: 1 }, x)
  if (w.adsCurveClamp) v = Math.min(1, Math.max(0, v))
  return fn.type === 1 ? v : fn.min + (fn.max - fn.min) * v
}

/**
 * zoomDivisor: the reticle cones' zoom divisor d = 1 + (m - 1) x t (0x14049b57c, CONFIRMED) for the
 * viewer's zoom `level` (0 at the hip) at ADS state `s`. m is the sight's magnification at that level,
 * level 0 reading block [0] as the exe does for its level -1 (INFERRED: that the viewer's 0 is the
 * exe's -1). A weapon without a sight has d = 1.
 */
export function zoomDivisor(w: Pick<WeaponReticle, 'mags' | 'adsEnabled' | 'adsCurve' | 'adsCurveClamp'>, level: number, s: number): number {
  const mags = w.mags ?? []
  if (!mags.length) return 1
  const m = mags[Math.min(mags.length, Math.max(1, level)) - 1]
  return 1 + (m - 1) * adsEnabledFraction(w, s)
}

/**
 * errorFractionAt: the barrel's error fraction at film time `nowS` (seconds), clamped to [0, 1], after
 * `shots` (sorted by time; those after `nowS` are ignored), for a weapon losing `decel` per second.
 */
export function errorFractionAt(shots: readonly BloomShot[], nowS: number, decel: number, firing?: PenaltyFunction, crouched?: PenaltyFunction): number {
  let e = 0
  let last = Number.NEGATIVE_INFINITY
  const decay = (to: number) => {
    if (Number.isFinite(last)) e = Math.max(0, e - Math.max(0, decel) * (to - last))
  }
  for (const shot of shots) {
    if (shot.s > nowS) break
    decay(shot.s)
    const c = Math.min(1, Math.max(0, e))
    e = c + penaltyValue(shot.crouched ? crouched : firing, c)
    last = shot.s
  }
  decay(nowS)
  return Math.min(1, Math.max(0, e))
}

/** A model key: the first eight hex digits of a weapon id, lowercase. */
const modelKey = (id: string | null | undefined) => id?.replace(/^0x/i, '').slice(0, 8).toLowerCase()

/** The document's shots by slot, cached per shots array (a live update replaces the array). */
const bySlotCache = new WeakMap<object, Map<number, ReplayDocumentReady['shots']>>()
function shotsBySlot(doc: ReplayDocumentReady): Map<number, ReplayDocumentReady['shots']> {
  const hit = bySlotCache.get(doc.shots)
  if (hit) return hit
  const m = new Map<number, ReplayDocumentReady['shots']>()
  for (const s of doc.shots) {
    const list = m.get(s.slot)
    if (list) list.push(s)
    else m.set(s.slot, [s])
  }
  for (const list of m.values()) list.sort((a, b) => a.t - b.t || a.o - b.o)
  bySlotCache.set(doc.shots, m)
  return m
}

/**
 * bloomFractionAt: the error fraction of the weapon `weaponId` (`w`: its reticle data) held by player
 * `xuid` at `frame`: his shots with that weapon in the life `frame` falls in (a track's slot is a life,
 * aimHud.sprintAt), crouched by the film's crouch stances. 0 without a life, a decel rate or shots.
 */
export function bloomFractionAt(doc: ReplayDocumentReady, xuid: string, frame: number, weaponId: string | null | undefined, w: WeaponReticle | undefined): number {
  if (!w || !w.errorAngle || !(w.errorAngle[1] > w.errorAngle[0])) return 0
  if (!w.firingPenalty && !w.crouchedPenalty) return 0
  const life = doc.tracks.find((t) => t.xuid === xuid && isAliveAt(t, frame))
  if (!life) return 0
  const key = modelKey(weaponId)
  const nowS = frameToMs(frame, doc) / 1000
  const decel = w.errorDecel ?? 0
  // Every shot of the life counts (a run of shots chains its state), at most a few hundred.
  const crouches = (doc.stances ?? []).filter((s) => s.kind === 'crouch' && s.slot === life.slot)
  const start = trackWindow(life).start
  const shots: BloomShot[] = []
  for (const s of shotsBySlot(doc).get(life.slot) ?? []) {
    if (s.t > frame) break
    if (s.t < start) continue
    const sk = modelKey((s as { w?: string }).w)
    if (key && sk && sk !== key) continue
    const at = (frameToMs(s.t, doc) + (s.o ?? 0)) / 1000
    shots.push({ s: at, crouched: crouches.some((c) => s.t >= c.t0 && s.t <= c.t1) })
  }
  return errorFractionAt(shots, nowS, decel, w.firingPenalty, w.crouchedPenalty)
}
