// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * canShoot.ts — WHEN THE FOLLOWED PLAYER'S WEAPON CANNOT FIRE, from the film: the reticle's
 * `canshootweapon` input (`ReticleMoment.canShoot`), which dims the hip reticle to 0.35. NOT FED: game
 * footage keeps the reticle whole through a reload (docs/TODO.md), so `aimHudAt` does not call this.
 *
 * What the game computes (CONFIRMED, HaloInfinite.exe): the reticle data context's `CanShootWeapon`
 * (registered at 0x1403f5e70, getter 0x14355275c -> 0x141186fa0, byte +0x25c of the reticle data) is
 * written by the reticle update 0x140611238 at 0x1406117b3: it is 1 unless one of four holds.
 *   1. +0x240, from 0x1407e2ab4 (0x140611678): one of the weapon's magazines is in a state 1 to 5
 *      (the magazine runtime entry's word +0x2, 0x1407e2b75..0x1407e2b91); states 1 to 3 also hand
 *      two progress floats (+0x24, +0x28). INFERRED: those states are the reload (the next property
 *      registered after CanShootWeapon is NormalizedReloadTime, 0x1403f5ef1).
 *   2. +0x25b, 0x140613610: the heat block (+0x458) reports bit 0 of its flags, the overheated bit
 *      (film-weapon-handling.md section 11).
 *   3. 0x14061362c(weapon, 1): every magazine and its reserve are empty (the sum of the two counts per
 *      magazine, 0x1406136d5..0x14061371a), or a battery weapon is used up (0x1408e1b34 >= 1); never
 *      with bottomless ammo (0x1406137cc).
 *   4. +0x256, 0x14061236c: the heat block is venting (its word +0x1c is nonzero, `is_venting`).
 * A weapon swap, a melee, sprint or a grenade throw is not among them.
 *
 * What the film can prove and this feeds: case 1 and case 4 from the film's `weapon_reload` messages
 * (`reloadReadings`: a single message starts a reload on a magazine weapon and a vent on a heat weapon,
 * film-weapon-handling.md section 11 "The manual vent"). The span ends at the first of: the
 * magazine's refill (the first per-shot read of the hand's emplacement after the start that holds more
 * rounds than the last read before it), a reload cut or a melee or throw from the same instant on
 * (`reloadSound`'s cancellers), a shot, a weapon change, a selector flip, the next reload, the end of
 * the life. INFERRED: the refill read dates the end of the magazine's reload state; a vent has no
 * refill and runs to the next canceller (its own end is not decoded). Not fed: the overheat (the film
 * carries no heat, film-weapon-handling.md section 11) and the empty weapon (case 3).
 */
import { frameToMs, msToFrames, trackWindow } from '@/lib/replay/replayLogic'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { currentLifeOf } from '@/lib/replay/rosterLogic'
import type { StateMoment } from './reticleScreens'
import { reloadReadings } from './reloadStarts'

/** One span in which the weapon cannot fire, in doc ms: [start, end). */
export interface NoShootSpan { start: number; end: number }

/** The actions that end a reload from the instant they share with it (`reloadSound.INTERRUPTING_ACTIONS`). */
const INTERRUPTS: ReadonlySet<string> = new Set(['melee', 'throwStart'])

const spansCache = new WeakMap<ReplayDocumentReady, Map<number, NoShootSpan[]>>()

/** noShootSpans: the spans of life slot `slot` in which its weapon cannot fire (reloads and vents), sorted. */
export function noShootSpans(doc: ReplayDocumentReady, slot: number): NoShootSpan[] {
  let bySlot = spansCache.get(doc)
  if (!bySlot) spansCache.set(doc, (bySlot = new Map()))
  let spans = bySlot.get(slot)
  if (!spans) bySlot.set(slot, (spans = buildSpans(doc, slot)))
  return spans
}

function buildSpans(doc: ReplayDocumentReady, slot: number): NoShootSpan[] {
  // A hand-built test document may lack the arrays a normalized one always has.
  const actions = doc.actions ?? []
  const reading = reloadReadings({ actions }).get(slot)
  if (!reading) return []
  const cuts = [...reading.cuts]
  for (const a of actions) if (a.slot === slot && INTERRUPTS.has(a.kind)) cuts.push(a.ms)
  cuts.sort((a, b) => a - b)
  const shots = (doc.shots ?? []).filter((s) => s.slot === slot).map((s) => frameToMs(s.t, doc) + (s.o ?? 0)).sort((a, b) => a - b)
  const changes = (doc.weaponChanges ?? []).filter((c) => c.slot === slot).map((c) => frameToMs(c.t, doc)).sort((a, b) => a - b)
  const flips = (doc.drawnWeapons ?? []).filter((d) => d.slot === slot && d.d != null).map((d) => frameToMs(d.t, doc)).sort((a, b) => a - b)
  const reads = (doc.ammoReads ?? []).filter((r) => r.slot === slot && r.mag != null).sort((a, b) => a.ms - b.ms)
  const out: NoShootSpan[] = []
  for (let i = 0; i < reading.starts.length; i++) {
    const start = reading.starts[i]
    const life = currentLifeOf(doc, slot, Math.floor(msToFrames(start, doc)))
    const lifeEnd = life ? frameToMs(trackWindow(life).end, doc) : Infinity
    // The refill: the first read after the start, of the emplacement last read before it, that
    // holds more rounds than that read.
    const before = reads.filter((r) => r.ms <= start).at(-1)
    const refill = before ? reads.find((r) => r.ms > start && r.w === before.w && (r.mag ?? 0) > (before.mag ?? 0))?.ms ?? Infinity : Infinity
    const end = Math.min(lifeEnd, reading.starts[i + 1] ?? Infinity, firstAfter(cuts, start, true), firstAfter(shots, start, false), firstAfter(changes, start, false), firstAfter(flips, start, false), refill)
    if (end > start && Number.isFinite(end)) out.push({ start, end })
  }
  return out
}

/** firstAfter: the first instant of a sorted list after `ms` (at `ms` too when `inclusive`), or Infinity. */
function firstAfter(sorted: readonly number[], ms: number, inclusive: boolean): number {
  for (const t of sorted) if (inclusive ? t >= ms : t > ms) return t
  return Infinity
}

/**
 * canShootAt: `canshootweapon` for life slot `slot` at doc time `nowMs` (`ReticleMoment.canShoot`):
 * off inside a span (aged from its start, the time it could fire before as `priorMs`), on after the
 * last span begun in this life (aged from its end). Undefined before the life's first span.
 */
export function canShootAt(doc: ReplayDocumentReady, slot: number, nowMs: number, lifeStartMs: number): StateMoment | undefined {
  const spans = noShootSpans(doc, slot)
  let k = -1
  for (let i = 0; i < spans.length; i++) if (spans[i].start <= nowMs && spans[i].start >= lifeStartMs) k = i
  if (k < 0) return undefined
  const s = spans[k], prev = k > 0 && spans[k - 1].start >= lifeStartMs ? spans[k - 1] : undefined
  if (nowMs < s.end) return { on: false, ageMs: nowMs - s.start, priorMs: prev ? s.start - prev.end : undefined }
  return { on: true, ageMs: nowMs - s.end, priorMs: s.end - s.start }
}
