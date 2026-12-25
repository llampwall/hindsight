// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * flagThrows3d.ts — WHEN A LIVING CARRIER THROWS THE FLAG: the one rule both views read (the
 * first-person rig's `throw_weapon`, `firstPersonEvents3d`, and the third-person body's
 * `combat:hammer:ctf:throw_ball`, `motion3d`).
 *
 * A flag carry span that ends in a drop (the next span is `dropped`) is a throw (a juggle or a
 * pass) when the carrier still lives `ALIVE_AFTER_THROW` frames after it: a carrier killed with
 * the flag drops it as their life ends, and a capture ends the carry with no drop span.
 */
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { isAliveAt } from '@/lib/replay/replayLogic'

/** About half a second at the films' 33 ms. */
export const ALIVE_AFTER_THROW = 15

/** A flag carry span: its carrier, its frames and how it ended (the next span's state). */
export interface FlagCarryEnd {
  xuid: string
  t0: number
  /** The frame after the last carried one: where the flag leaves the hand. */
  drop: number
  /** A throw by the rule above. */
  thrown: boolean
}

type ThrowDoc = Pick<ReplayDocumentReady, 'flagCarries' | 'tracks'>

/** flagCarryEnds: every flag carry span of the document, by carrier slot, with its end judged. */
export function flagCarryEnds(doc: ThrowDoc): Map<number, FlagCarryEnd[]> {
  const out = new Map<number, FlagCarryEnd[]>()
  const tracks = doc.tracks ?? []
  const slotsOf = new Map<string, number[]>()
  for (const t of tracks) if (t.xuid) slotsOf.set(t.xuid, [...(slotsOf.get(t.xuid) ?? []), t.slot])
  for (const f of doc.flagCarries ?? []) for (const [k, sp] of f.spans.entries()) {
    if (!sp.xuid || (sp.state !== 'carried' && sp.state !== 'carried_open')) continue
    const drop = sp.t1 + 1
    const dropped = f.spans[k + 1]?.state === 'dropped'
    for (const slot of slotsOf.get(sp.xuid) ?? []) {
      const alive = tracks.some((t) => t.slot === slot && t.xuid === sp.xuid && isAliveAt(t, drop + ALIVE_AFTER_THROW))
      const list = out.get(slot) ?? []
      list.push({ xuid: sp.xuid, t0: sp.t0, drop, thrown: dropped && alive })
      out.set(slot, list)
    }
  }
  for (const list of out.values()) list.sort((a, b) => a.drop - b.drop)
  return out
}

/** flagThrowsBySlot: each slot's throw frames (the drop frames of its throws), sorted. */
export function flagThrowsBySlot(doc: ThrowDoc): Map<number, number[]> {
  const out = new Map<number, number[]>()
  for (const [slot, ends] of flagCarryEnds(doc)) {
    const drops = ends.filter((e) => e.thrown).map((e) => e.drop)
    if (drops.length > 0) out.set(slot, drops)
  }
  return out
}
