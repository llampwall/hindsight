// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * weaponCharge.ts: a weapon's held charge (the Plasma Pistol's, the Ravager's), from the film's own
 * record of the held trigger.
 *
 * THE SPAN IS THE WHOLE HOLD (`doc.controlSpans` kind `trigger`, control_spans.go): on the stored
 * films a Plasma Pistol's battery starts to drain 1200 to 1202 ms after its span starts, the 1.2 s
 * charging time of its tag, so the span starts with the charge-up; the shot leaves just before the
 * span ends. The film also writes a few spans for a weapon that does not charge, so every reader asks
 * for the weapon's own charging time (or charge sound) and no weapon is named here.
 *
 * THE FRACTION is the game's `primary_charged` (exe 0x140613234): 1 - time left / charging time while
 * it charges, 1 once charged, 0 otherwise.
 */
import { frameToMs, msToFrames } from '@/lib/replay/replayLogic'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { gaugeChargeAt, heldCharges, type HeldCharge } from './batteryGauge'
import { weaponInHand } from './weaponInHand'

/** One hold of the trigger: the life, the weapon in hand when it started, and its bounds (doc ms). */
export interface ChargeHold {
  slot: number
  weaponSlot: number
  /** The weapon's id (`weaponInHand`). */
  id: string
  ms0: number
  ms1: number
}

const holdsOfDoc = new WeakMap<ReplayDocumentReady, Map<number, ChargeHold[]>>()
const gaugeHoldsOfDoc = new WeakMap<ReplayDocumentReady, HeldCharge[]>()

/** handLeft: the first moment after `ms` life `slot` draws another emplacement than `weaponSlot` (Infinity: never). */
function handLeft(doc: ReplayDocumentReady, slot: number, weaponSlot: number, ms: number): number {
  let left = Infinity
  for (const d of doc.drawnWeapons ?? []) {
    if (d.slot !== slot || d.d == null || d.d === weaponSlot) continue
    const at = frameToMs(d.t, doc)
    if (at > ms && at < left) left = at
  }
  return left
}

/** chargeHolds: the document's trigger holds by life (each ends early when the weapon leaves the hand), each list sorted by start; read once per document. */
export function chargeHolds(doc: ReplayDocumentReady): ReadonlyMap<number, readonly ChargeHold[]> {
  let by = holdsOfDoc.get(doc)
  if (by) return by
  by = new Map()
  for (const s of doc.controlSpans ?? []) {
    if (s.kind !== 'trigger') continue
    const hand = weaponInHand(doc, s.slot, msToFrames(s.ms0, doc))
    if (!hand) continue
    const hold: ChargeHold = { slot: s.slot, weaponSlot: hand.weaponSlot, id: hand.id, ms0: s.ms0, ms1: Math.min(s.ms1, handLeft(doc, s.slot, hand.weaponSlot, s.ms0)) }
    const list = by.get(s.slot)
    if (list) list.push(hold)
    else by.set(s.slot, [hold])
  }
  for (const list of by.values()) list.sort((a, b) => a.ms0 - b.ms0)
  holdsOfDoc.set(doc, by)
  return by
}

/**
 * ChargeMoment: how charged a weapon is, 0..1, and, once it is full, for how long it has been (ms).
 */
export interface ChargeMoment { fraction: number; fullMs?: number }

/** Not charging. */
export const NO_CHARGE: ChargeMoment = { fraction: 0 }

/** chargeFractionAt: `chargeMomentAt`'s fraction alone. */
export function chargeFractionAt(doc: ReplayDocumentReady, slot: number, weaponSlot: number, ms: number, seconds: number | undefined): number {
  return chargeMomentAt(doc, slot, weaponSlot, ms, seconds).fraction
}

/**
 * chargeMomentAt: how charged the weapon in emplacement `weaponSlot` of life `slot` is at `ms`,
 * `seconds` being its tag's charging time (0 or absent: it does not charge). A document without control
 * spans (an older one) only shows a full charge, from the battery's drain (`heldCharges`).
 */
export function chargeMomentAt(doc: ReplayDocumentReady, slot: number, weaponSlot: number, ms: number, seconds: number | undefined): ChargeMoment {
  if (!seconds || seconds <= 0) return NO_CHARGE
  if (!doc.controlSpans) {
    let gauge = gaugeHoldsOfDoc.get(doc)
    if (!gauge) gaugeHoldsOfDoc.set(doc, (gauge = heldCharges(doc)))
    const held = gaugeChargeAt(gauge, slot, weaponSlot, ms)
    return held ? { fraction: 1, fullMs: ms - held.startMs } : NO_CHARGE
  }
  for (const h of chargeHolds(doc).get(slot) ?? []) {
    if (h.ms0 > ms) break
    if (h.weaponSlot !== weaponSlot || ms >= h.ms1) continue
    const full = ms - h.ms0 - seconds * 1000
    return full >= 0 ? { fraction: 1, fullMs: full } : { fraction: (ms - h.ms0) / (seconds * 1000) }
  }
  return NO_CHARGE
}

/**
 * releasesCharge: shot `s` is a held charge's release. The film's battery marks some (`Shot.charged`);
 * the others left the weapon's second barrel (`Shot.secondBarrel`, the fire record's own flag) during a
 * trigger hold. The second barrel alone is not enough: the Heatwave's upright fan and the Hydra's
 * lock-on use it too, and those are no trigger hold.
 */
export function releasesCharge(doc: ReplayDocumentReady, s: { slot: number; t: number; o?: number; charged?: boolean; secondBarrel?: boolean }): boolean {
  if (s.charged) return true
  if (!s.secondBarrel) return false
  const ms = frameToMs(s.t, doc) + (s.o ?? 0)
  return (chargeHolds(doc).get(s.slot) ?? []).some((h) => h.ms0 <= ms && ms <= h.ms1)
}
