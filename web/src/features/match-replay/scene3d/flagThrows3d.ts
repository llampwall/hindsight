// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * flagThrows3d.ts — WHEN A CARRIER THROWS THE FLAG: the one rule both views read (the
 * first-person rig's `throw_weapon`, `firstPersonEvents3d`, and the third-person body's
 * `combat:hammer:ctf:throw_ball`, `motion3d`).
 *
 * A flag carry span that ends in a drop (the next span is `dropped`) is a throw (a juggle or a
 * pass) when the film records the carrier dropping the flag weapon himself: a `weaponChanges`
 * `dropped` row of his life on the carry's last frame or the drop frame, with the carrier alive on
 * the drop frame. However soon he dies after, it is a throw; a death mid-throw cuts the throw at
 * the death, in both views (a dead life draws no first-person rig and no live body).
 *
 * The data's own rule, read over the 44 stored films with flag carries: of the 138 carries whose
 * drop falls within 2 frames of the carrier's life end (a death drop), 135 carry no such row; of
 * the 1,716 drops 3 frames or more before the life end, 1,703 carry one. The life end alone cannot
 * tell them apart: a death drop lands from 1 frame after to 4 frames before it, a throw followed by
 * a death as little as 3 frames before it (Origin `4cfc34a9`: drop 2864, death 2876, the row and
 * the next weapon drawn on frame 2863). A capture ends the carry with no drop span (the next span
 * is `home`).
 */
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { isAliveAt } from '@/lib/replay/replayLogic'

/** A flag carry span: its carrier, its frames and how it ended (the next span's state). */
export interface FlagCarryEnd {
  xuid: string
  t0: number
  /** The frame after the last carried one: where the flag leaves the hand. */
  drop: number
  /** A throw by the rule above. */
  thrown: boolean
}

type ThrowDoc = Pick<ReplayDocumentReady, 'flagCarries' | 'tracks'> & Partial<Pick<ReplayDocumentReady, 'weaponChanges'>>

/** flagCarryEnds: every flag carry span of the document, by carrier slot, with its end judged. */
export function flagCarryEnds(doc: ThrowDoc): Map<number, FlagCarryEnd[]> {
  const out = new Map<number, FlagCarryEnd[]>()
  const tracks = doc.tracks ?? []
  const slotsOf = new Map<string, number[]>()
  for (const t of tracks) if (t.xuid) slotsOf.set(t.xuid, [...(slotsOf.get(t.xuid) ?? []), t.slot])
  const dropsOf = new Map<number, number[]>()
  for (const c of doc.weaponChanges ?? []) if (c.kind === 'dropped') dropsOf.set(c.slot, [...(dropsOf.get(c.slot) ?? []), c.t])
  for (const f of doc.flagCarries ?? []) for (const [k, sp] of f.spans.entries()) {
    if (!sp.xuid || (sp.state !== 'carried' && sp.state !== 'carried_open')) continue
    const drop = sp.t1 + 1
    const dropped = f.spans[k + 1]?.state === 'dropped'
    for (const slot of slotsOf.get(sp.xuid) ?? []) {
      const alive = tracks.some((t) => t.slot === slot && t.xuid === sp.xuid && isAliveAt(t, drop))
      const letGo = (dropsOf.get(slot) ?? []).some((t) => t === sp.t1 || t === drop)
      const list = out.get(slot) ?? []
      list.push({ xuid: sp.xuid, t0: sp.t0, drop, thrown: dropped && alive && letGo })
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
