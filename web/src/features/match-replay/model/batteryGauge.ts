// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * Battery weapons: the HUD's percent readout and the held-charge interval, both read from the
 * film's own consumption gauge.
 *
 * WHAT THE FILM RECORDS (film-decoder `replay/inventory.go` AmmoSlot.Gauge, `replay/ammo_reads.go`
 * buildAmmoReads): for a weapon without a magazine (the game's age/battery weapons: the Plasma
 * Pistol, Pulse Carbine, Stalker Rifle, Ravager, Energy Sword, Gravity Hammer; Library
 * `hud-pickup-prompt.md` B.2, root +0x0b74), each delta packet carries the CONSUMED fraction on
 * 4096 levels (`gauge`, quantum 1/4095), never the remaining one; a full weapon writes nothing
 * (the stream is differential, full is the default). The HUD shows the complement as a percent.
 *
 * Match 19628ee2, slot 603 (TasteThePainbow, Plasma Pistol c3542946 taken at frame 12948): the
 * gauge climbs one quantum every ~16.7 ms from 429 618 ms (frame 13018) to 441 474 ms, the held
 * charge, then jumps from 0.167 to 0.246 at frame 13378 (441 503 ms), the release, the same frame
 * as the film's shot 1085 and its projectile.
 */
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'

/** One quantum of the film's gauge: 4096 levels over [0, 1]. */
export const GAUGE_QUANTUM = 1 / 4095

/**
 * batteryPercent: the remaining battery the HUD shows, in whole percent, from the film's consumed
 * fraction. Rounded to the nearest whole percent (INFERRED: the game's rounding is not decoded).
 */
export function batteryPercent(gauge: number): number {
  const left = 1 - Math.min(1, Math.max(0, gauge))
  return Math.round(left * 100)
}

/**
 * ammoText: the HUD's main ammo figure: a battery weapon's remaining percent ("76%"), else the
 * magazine count; undefined when the film says neither.
 */
export function ammoText(ammo: { mag?: number; pct?: number } | undefined): string | undefined {
  if (ammo?.pct != null) return `${ammo.pct}%`
  return ammo?.mag != null ? String(ammo.mag) : undefined
}

/** The family key of a weapon id (`0x` + the high 8 hex digits, upper case), as `weaponInHand` gives it. */
export function weaponFamilyKey(w: string): string {
  const m = /^0x([0-9a-f]{8})/i.exec(w)
  return m ? `0x${m[1].toUpperCase()}` : w
}

/**
 * gaugeWeapons: the weapon families the film writes a gauge for anywhere in this document (a read
 * of an emplacement, placed on the loadout its life carried at that frame). A weapon of this set
 * that has no gauge read since it came into the hand is full: the film writes nothing for a full
 * battery.
 *
 * A family the film gives a magazine count anywhere in the document is a magazine weapon, whatever
 * gauge it also carries: match 1af6fa99 has 1885 magazine reads of the Bandit Evo and 4 stray gauge
 * reads on its emplacements (one on slot 560 at its kill frame, 259 146 ms, 0.160), which turned the
 * HUD's "14" into "84%" until the next read; the Plasma Pistol there has gauge reads and no magazine.
 */
export function gaugeWeapons(doc: ReplayDocumentReady): Set<string> {
  const loadouts = new Map<number, ReplayDocumentReady['loadouts']>()
  for (const l of doc.loadouts ?? []) {
    let list = loadouts.get(l.slot)
    if (!list) loadouts.set(l.slot, (list = []))
    list.push(l)
  }
  const familyOf = (r: { slot: number; t: number; w: number }): string | undefined => {
    const list = loadouts.get(r.slot)
    if (!list) return undefined
    let id: string | undefined
    for (const l of list) {
      if (l.t > r.t) break
      id = l.w?.[r.w] ?? id
    }
    return id ? weaponFamilyKey(id) : undefined
  }
  const gauged = new Set<string>()
  const magazine = new Set<string>()
  const note = (set: Set<string>, r: { slot: number; t: number; w: number }) => {
    const family = familyOf(r)
    if (family) set.add(family)
  }
  // A magazine of 0 says nothing of the kind: the game stores 0 in the magazine of an empty
  // magazine weapon and of every battery weapon (the reader FUN_140ea1018 with the gate closed), so
  // only a count above 0 makes a magazine weapon. This set is the FALLBACK for a weapon its tag does
  // not name (`weaponMagazine.isBatteryWeapon`): the tag decides every weapon it names, so an unfired
  // battery weapon, which the film never gauges, still reads full.
  for (const r of doc.ammoReads) {
    if (r.gauge != null) note(gauged, r)
    if (r.mag != null && r.mag > 0) note(magazine, r)
  }
  for (const inv of doc.inventory ?? []) {
    ;(inv.am ?? []).forEach((a, w) => {
      if (a?.gauge != null) note(gauged, { slot: inv.slot, t: inv.t, w })
      if (a?.mag != null && a.mag > 0) note(magazine, { slot: inv.slot, t: inv.t, w })
    })
  }
  return new Set([...gauged].filter((family) => !magazine.has(family)))
}

/**
 * A held charge, read from the gauge: the run of reads where the consumed fraction climbs by
 * exactly one quantum per read (the charged drain), and the release, the read that ends it with a
 * jump of more than one quantum (the charged shot's cost). `releaseMs` is absent when the run ends
 * otherwise (a weapon change, a death, the end of the film).
 */
export interface HeldCharge {
  slot: number
  /** The emplacement (`ammoReads[].w`). */
  w: number
  startMs: number
  endMs: number
  releaseMs?: number
  /** The consumed fraction at the start and at the end of the hold. */
  startGauge: number
  endGauge: number
}

/** A drain read follows the previous one within this many ms (the film's delta packets are ~16.7 ms apart). */
const DRAIN_READ_GAP_MS = 50
/** The fewest consecutive one-quantum steps that make a hold (about 0.1 s at the film's packet rate). */
const MIN_DRAIN_STEPS = 6

/**
 * heldCharges: every held charge of the document, per life and emplacement, from `doc.ammoReads`
 * (sorted by instant). The film records no charge button; the hold is read only from the gauge's
 * one-quantum drain, so the charge-up before the drain starts (the tag's charge time) is not in it.
 */
export function heldCharges(doc: Pick<ReplayDocumentReady, 'ammoReads'>): HeldCharge[] {
  const out: HeldCharge[] = []
  const open = new Map<number, { run: HeldCharge; steps: number; lastMs: number; lastGauge: number }>()
  const key = (slot: number, w: number) => slot * 8 + w
  const close = (k: number) => {
    const o = open.get(k)
    if (o && o.steps >= MIN_DRAIN_STEPS) out.push(o.run)
    open.delete(k)
  }
  const last = new Map<number, { ms: number; gauge: number }>()
  for (const r of doc.ammoReads) {
    if (r.gauge == null) continue
    const k = key(r.slot, r.w)
    const prev = last.get(k)
    last.set(k, { ms: r.ms, gauge: r.gauge })
    if (!prev) continue
    const step = Math.round((r.gauge - prev.gauge) / GAUGE_QUANTUM)
    const near = r.ms - prev.ms <= DRAIN_READ_GAP_MS
    const o = open.get(k)
    if (near && step === 1) {
      if (o && o.lastMs === prev.ms) {
        o.steps++
        o.lastMs = r.ms
        o.lastGauge = r.gauge
        o.run.endMs = r.ms
        o.run.endGauge = r.gauge
      } else {
        close(k)
        open.set(k, { run: { slot: r.slot, w: r.w, startMs: prev.ms, endMs: r.ms, startGauge: prev.gauge, endGauge: r.gauge }, steps: 1, lastMs: r.ms, lastGauge: r.gauge })
      }
      continue
    }
    if (o && o.lastMs === prev.ms && near && step > 1) o.run.releaseMs = r.ms
    close(k)
  }
  for (const k of [...open.keys()]) close(k)
  return out.sort((a, b) => a.startMs - b.startMs)
}

/** chargeHeldAt: `gaugeChargeAt` finds one. */
export function chargeHeldAt(charges: readonly HeldCharge[], slot: number, w: number, ms: number): boolean {
  return gaugeChargeAt(charges, slot, w, ms) !== null
}

/**
 * gaugeChargeAt is the hold in which life `slot` holds a charge of emplacement `w` at `ms`, or null: from the hold's
 * start (the drain's first read) up to its release (the shot's jump; without one, the last drain read),
 * the release frame included. The charge-up before the drain is not in the film, so it is not covered.
 */
export function gaugeChargeAt(charges: readonly HeldCharge[], slot: number, w: number, ms: number): HeldCharge | null {
  for (const c of charges) {
    if (c.startMs > ms) break
    if (c.slot === slot && c.w === w && ms <= (c.releaseMs ?? c.endMs)) return c
  }
  return null
}

/** heldChargeAt: the held charge of life `slot` that covers `ms`, or null. */
export function heldChargeAt(charges: readonly HeldCharge[], slot: number, ms: number): HeldCharge | null {
  for (const c of charges) {
    if (c.startMs > ms) break
    if (c.slot === slot && ms <= c.endMs) return c
  }
  return null
}
