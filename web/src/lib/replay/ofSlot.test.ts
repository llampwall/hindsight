// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** ofSlot.test.ts: the readers that go through a slot's own entries answer as a scan of the whole list does. */
import { describe, expect, it } from 'vitest'
import type { ReplayEquipmentChange, ReplayWeaponChange } from '@/lib/api/types'
import { refineAbilityReading, refineWeaponsReading } from './changeRefine'
import { ofSlot } from './ofSlot'
import { isAliveAt } from './replayLogic'
import type { ReplayDocumentReady } from './replayNormalize'
import { currentLifeOf, nearestReading } from './rosterLogic'

function numbers(seed: number): (n: number) => number {
  let s = seed
  return (n) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return Math.floor((s / 4294967296) * n) }
}

describe('ofSlot', () => {
  it('gives the entries of a slot in the order of the list, and none for a slot without any', () => {
    const list = [{ slot: 3, n: 0 }, { slot: 1, n: 1 }, { slot: 3, n: 2 }, { slot: 3, n: 3 }, { slot: 1, n: 4 }]
    expect(ofSlot(list, 3).map((e) => e.n)).toEqual([0, 2, 3])
    expect(ofSlot(list, 1).map((e) => e.n)).toEqual([1, 4])
    expect(ofSlot(list, 2)).toEqual([])
    expect(ofSlot([], 3)).toEqual([])
    // The same answer, not a copy, on the next reading.
    expect(ofSlot(list, 3)).toBe(ofSlot(list, 3))
  })

  it('sorts a list that grew again', () => {
    const list = [{ slot: 1, n: 0 }]
    expect(ofSlot(list, 2)).toEqual([])
    list.push({ slot: 2, n: 1 }, { slot: 1, n: 2 })
    expect(ofSlot(list, 2).map((e) => e.n)).toEqual([1])
    expect(ofSlot(list, 1).map((e) => e.n)).toEqual([0, 2])
  })
})

describe('the readers over a slot', () => {
  it('a life, the nearest reading and the changes are those of a scan of the whole list, ties included', () => {
    const pick = numbers(0x2545f491)
    // Lives that overlap on a slot, readings that share a frame, changes out of order.
    const tracks = Array.from({ length: 90 }, (_, n) => { const start = pick(900); return { id: n, slot: pick(9), startFrame: start, endFrame: start + pick(140), points: [] } })
    const samples = Array.from({ length: 700 }, (_, n) => ({ id: n, slot: pick(9), t: pick(1000) }))
    const weapons = ['0x0000000A', '0x0000000B', '0x0000000C', '0x0000000D']
    const changes = Array.from({ length: 260 }, () => ({ t: pick(1000), slot: pick(9), kind: 'taken', w: pick(5) ? weapons[pick(4)] : '', from: pick(3) ? weapons[pick(4)] : undefined, k: pick(3) ? pick(2) : undefined })) as unknown as ReplayWeaponChange[]
    const equipment = Array.from({ length: 160 }, () => ({ t: pick(1000), slot: pick(9), r: pick(12) })) as unknown as ReplayEquipmentChange[]
    const doc = { tracks } as unknown as ReplayDocumentReady
    let lives = 0, read = 0, refined = 0
    for (let n = 0; n < 6000; n++) {
      const slot = pick(10), frame = pick(1000)
      const life = tracks.find((t) => t.slot === slot && isAliveAt(t as never, frame))
      expect(currentLifeOf(doc, slot, frame)).toBe(life)
      if (life) lives++
      const window = { start: pick(500), end: 500 + pick(500) }, ahead = pick(2) === 0
      const near = nearestReading(samples, slot, frame, window, ahead)
      const own = samples.filter((s) => s.slot === slot)
      expect(near).toEqual(nearestReading(own.map((s) => ({ ...s })), slot, frame, window, ahead))
      let past: (typeof samples)[number] | null = null
      for (const s of samples) if (s.slot === slot && s.t >= window.start && s.t <= window.end && s.t <= frame && (!past || s.t > past.t)) past = s
      if (past) { expect(near!.value).toBe(past); read++ }
      const base = { weapons: [weapons[pick(4)], weapons[pick(4)]], age: pick(300) - 20, k: pick(2) ? [0, 1] : undefined }
      const row = refineWeaponsReading(base, changes, slot, frame)
      expect(row).toEqual(refineWeaponsReading(base, changes.filter((c) => c.slot === slot), slot, frame))
      if (row !== base) refined++
      const rank = { rank: 3, age: pick(200), src: 'kf' }
      expect(refineAbilityReading(rank, equipment, slot, frame, window.start)).toEqual(refineAbilityReading(rank, equipment.filter((c) => c.slot === slot), slot, frame, window.start))
    }
    expect(lives).toBeGreaterThan(500)
    expect(read).toBeGreaterThan(2000)
    expect(refined).toBeGreaterThan(500)
  })
})