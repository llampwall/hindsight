// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import test from 'node:test'
import assert from 'node:assert/strict'

import { parseLookSubject, verdictLines } from './lookLib.mjs'

test('parseLookSubject reads every subject form', () => {
  assert.deepEqual(parseLookSubject('shot/12'), { ledgerId: 'shot/12' })
  assert.deepEqual(parseLookSubject('detonation/frag/3'), { ledgerId: 'detonation/frag/3' })
  assert.deepEqual(parseLookSubject('player:Some Tag'), { player: 'Some Tag' })
  assert.deepEqual(parseLookSubject('point:1,-2.5,3'), { point: [1, -2.5, 3] })
  assert.deepEqual(parseLookSubject('points:1,2,3;4,5,6'), { points: [[1, 2, 3], [4, 5, 6]] })
  assert.deepEqual(parseLookSubject('object:weaponPad#2'), { object: 'weaponPad', index: 2 })
  assert.deepEqual(parseLookSubject('object:weaponPad'), { object: 'weaponPad' })
  assert.throws(() => parseLookSubject('point:1,2'))
  assert.throws(() => parseLookSubject('nonsense'))
  assert.throws(() => parseLookSubject(''))
})

test('verdictLines prints the verdict and its reasons', () => {
  const lines = verdictLines({
    ok: false, at: 1.5, tried: 3, camera: { position: [0, 0, 0], target: [1, 1, 1] },
    subject: { points: [[1, 1, 1]], extent: 0.35 },
    screen: { bbox: { x: 1, y: 2, w: 3, h: 4 }, fraction: 0.1, inFrustum: true },
    sight: { clear: false, blockedBy: 2 }, reasons: ['too small'],
  })
  assert.match(lines[0], /^NOT OK at 1\.50 s/)
  assert.match(lines.at(-1), /reason: too small/)
})
