// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { expect, it } from 'vitest'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { ALIVE_AFTER_THROW, flagCarryEnds, flagThrowsBySlot } from './flagThrows3d'

const doc = {
  tracks: [{ slot: 1, xuid: 'x', startFrame: 0, endFrame: 300, points: [] }, { slot: 2, xuid: 'y', startFrame: 0, endFrame: 225, points: [] }],
  flagCarries: [{ team: 0, spans: [
    // A drop with the carrier alive: a throw.
    { xuid: 'x', state: 'carried', t0: 50, t1: 79 }, { state: 'dropped', t0: 80, t1: 99 },
    // A capture (the flag goes home, no drop span): not a throw.
    { xuid: 'x', state: 'carried', t0: 100, t1: 149 }, { state: 'home', t0: 150, t1: 199 },
    // A drop at death (the track ends 5 frames after it): not a throw.
    { xuid: 'y', state: 'carried', t0: 200, t1: 219 }, { state: 'dropped', t0: 220, t1: 260 },
  ] }],
} as unknown as ReplayDocumentReady

it('calls a drop with the carrier alive a throw, and neither a drop at death nor a capture', () => {
  expect(flagThrowsBySlot(doc)).toEqual(new Map([[1, [80]]]))
  expect(flagCarryEnds(doc).get(1)?.map((e) => [e.drop, e.thrown])).toEqual([[80, true], [150, false]])
  expect(flagCarryEnds(doc).get(2)?.map((e) => [e.drop, e.thrown])).toEqual([[220, false]])
})

it('needs the carrier alive the whole wait after the drop', () => {
  const late = { ...doc, tracks: [{ slot: 2, xuid: 'y', startFrame: 0, endFrame: 220 + ALIVE_AFTER_THROW, points: [] }] } as unknown as ReplayDocumentReady
  expect(flagThrowsBySlot(late).get(2)).toEqual([220])
})
