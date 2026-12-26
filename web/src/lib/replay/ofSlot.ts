// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * ofSlot.ts: A FILM LIST'S ENTRIES OF ONE SLOT, in the list's own order.
 *
 * A match's lists (`tracks`, `loadouts`, `inventory`, `weaponChanges`, `shots`) hold every player's entries in one
 * row, up to thousands. The readers of a player's life, loadout and hand went over the whole row for each of the
 * players at every film frame. Here a list is sorted into its slots at its first reading, and that is kept with it.
 *
 * The order inside a slot is the list's, so a reader that takes the first, the last or the nearest entry takes the
 * same one as from the whole list. A document's lists do not change in place (a live match gets a new document); one
 * that grew all the same is sorted again.
 */
const NONE: readonly never[] = []
const sorted = new WeakMap<object, { length: number; of: Map<number, unknown[]> }>()

export function ofSlot<T extends { slot: number }>(list: readonly T[], slot: number): readonly T[] {
  if (list.length === 0) return NONE
  let kept = sorted.get(list)
  if (kept === undefined || kept.length !== list.length) {
    const of = new Map<number, T[]>()
    for (const e of list) {
      const own = of.get(e.slot)
      if (own === undefined) of.set(e.slot, [e])
      else own.push(e)
    }
    sorted.set(list, (kept = { length: list.length, of }))
  }
  return (kept.of.get(slot) as T[] | undefined) ?? NONE
}