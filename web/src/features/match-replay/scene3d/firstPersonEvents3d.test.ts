// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { expect, it } from 'vitest'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { prepareFirstPersonEvents } from './firstPersonEvents3d'

it('sorts the events by slot and keeps only the real changes', () => {
  const doc = {
    grenades: [{ slot: 1, t: 30 }, { slot: 1, t: 10 }],
    stances: [{ slot: 1, kind: 'sprint', t0: 40, t1: 50 }, { slot: 1, kind: 'sprint', t0: 10, t1: 20 }],
    loadouts: [{ slot: 1, t: 20 }, { slot: 1, t: 10 }], inventory: [], weaponChanges: [{ slot: 1, t: 30 }],
    drawnWeapons: [], ammoReads: [],
  } as unknown as ReplayDocumentReady
  const result = prepareFirstPersonEvents(doc, (_slot, t) => ({ id: t < 20 ? 'a' : 'b', name: '', tint: 'kinetic' }))
  expect(result.grenades.get(1)).toEqual([10, 30])
  expect(result.weaponSwitches.get(1)).toEqual([{ frame: 20, before: null, after: null }])
  expect(result.sprints.get(1)?.map((s) => s.t0)).toEqual([10, 40])
})

it('sees the switch between two weapons carried: selector and magazine read', () => {
  const doc = {
    grenades: [], stances: [], loadouts: [{ slot: 1, t: 0 }], inventory: [], weaponChanges: [],
    drawnWeapons: [{ slot: 1, t: 20, d: 1 }], ammoReads: [{ slot: 2, t: 39, ms: 3950, src: 'delta' }, { slot: 2, t: 10, ms: 1000, src: 'key' }],
  } as unknown as ReplayDocumentReady
  const held = (slot: number, t: number) => ({ id: t < (slot === 1 ? 20 : 40) ? 'a' : 'b', name: '', tint: 'kinetic' as const })
  const result = prepareFirstPersonEvents(doc, held)
  expect(result.weaponSwitches.get(1)?.map((c) => c.frame)).toEqual([20])
  expect(result.weaponSwitches.get(2)?.map((c) => c.frame)).toEqual([40])
})

it('marks the end of a flag carry that drops with the carrier alive as a throw, not a death', () => {
  const doc = {
    grenades: [], stances: [], loadouts: [], inventory: [], drawnWeapons: [], ammoReads: [],
    // The film's own let-go: slot 1 drops the flag weapon on its carry's last frame; slot 2 dies with it.
    weaponChanges: [{ slot: 1, t: 79, kind: 'dropped', from: 'flag', k: 1 }, { slot: 1, t: 149, kind: 'dropped', from: 'flag', k: 1 }],
    tracks: [{ slot: 1, xuid: 'x', startFrame: 0, endFrame: 300, points: [] }, { slot: 2, xuid: 'y', startFrame: 0, endFrame: 221, points: [] }],
    flagCarries: [{ team: 0, spans: [
      { xuid: 'x', state: 'carried', t0: 50, t1: 79 }, { state: 'dropped', t0: 80, t1: 99 },
      { xuid: 'x', state: 'carried', t0: 100, t1: 149 }, { state: 'home', t0: 150, t1: 199 },
      { xuid: 'y', state: 'carried', t0: 200, t1: 219 }, { state: 'dropped', t0: 220, t1: 260 },
    ] }],
  } as unknown as ReplayDocumentReady
  const carrying = (slot: number, t: number) => (slot === 1 ? (t >= 50 && t <= 79) || (t >= 100 && t <= 149) : t >= 200 && t <= 219)
  const result = prepareFirstPersonEvents(doc, (slot, t) => ({ id: carrying(slot, t) ? 'flag' : 'gun', name: '', tint: 'kinetic' }))
  // Slot 1: taken at 50, thrown at 80 (the next span is dropped, he lives on), taken at 100, captured at 150.
  expect(result.weaponSwitches.get(1)?.map((c) => [c.frame, !!c.thrown])).toEqual([[50, false], [80, true], [100, false], [150, false]])
  // Slot 2 dies with the flag (the track ends on 221, no let-go row): no throw.
  expect(result.weaponSwitches.get(2)?.some((c) => c.thrown)).toBe(false)
})
