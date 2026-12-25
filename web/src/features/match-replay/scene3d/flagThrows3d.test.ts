// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { expect, it } from 'vitest'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { flagCarryEnds, flagThrowsBySlot } from './flagThrows3d'

/** At the films' 33 ms a frame is 0.033 s: 0.4 s is 12 frames. */
const doc = {
  tracks: [
    { slot: 1, xuid: 'x', startFrame: 0, endFrame: 300, points: [] },
    // Throws at 80 and dies 12 frames (0.4 s) later.
    { slot: 2, xuid: 'y', startFrame: 0, endFrame: 92, points: [] },
    // Dies with the flag: the drop lands the frame before the life ends.
    { slot: 3, xuid: 'z', startFrame: 0, endFrame: 221, points: [] },
  ],
  weaponChanges: [
    { slot: 1, t: 79, kind: 'dropped', from: 'flag', k: 1 },
    { slot: 2, t: 79, kind: 'dropped', from: 'flag', k: 1 },
    // A capture also lets the flag weapon go, but the flag goes home: no throw.
    { slot: 1, t: 149, kind: 'dropped', from: 'flag', k: 1 },
  ],
  flagCarries: [
    { team: 0, spans: [
      { xuid: 'x', state: 'carried', t0: 50, t1: 79 }, { state: 'dropped', t0: 80, t1: 99 },
      { xuid: 'x', state: 'carried', t0: 100, t1: 149 }, { state: 'home', t0: 150, t1: 199 },
      { xuid: 'z', state: 'carried', t0: 200, t1: 219 }, { state: 'dropped', t0: 220, t1: 260 },
    ] },
    { team: 1, spans: [{ xuid: 'y', state: 'carried', t0: 40, t1: 79 }, { state: 'dropped', t0: 80, t1: 120 }] },
  ],
} as unknown as ReplayDocumentReady

it('calls a let-go by a living carrier a throw, and neither a drop at death nor a capture', () => {
  expect(flagCarryEnds(doc).get(1)?.map((e) => [e.drop, e.thrown])).toEqual([[80, true], [150, false]])
  expect(flagCarryEnds(doc).get(3)?.map((e) => [e.drop, e.thrown])).toEqual([[220, false]])
})

it('keeps a throw whose thrower dies 0.4 s later a throw', () => {
  expect(flagThrowsBySlot(doc)).toEqual(new Map([[1, [80]], [2, [80]]]))
})

it('does not call a drop on the death frame a throw, even with a let-go row', () => {
  const dead = { ...doc, tracks: [{ slot: 3, xuid: 'z', startFrame: 0, endFrame: 219, points: [] }], weaponChanges: [{ slot: 3, t: 219, kind: 'dropped', from: 'flag', k: 1 }] } as unknown as ReplayDocumentReady
  expect(flagThrowsBySlot(dead).get(3)).toBeUndefined()
})
