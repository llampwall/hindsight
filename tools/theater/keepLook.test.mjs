// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { keptLine, lookRestorePlan, nothingToPutBack, storedLiveJs } from './keepLook.mjs'

const measured = { only: true, stored: { 'replay-3d-resolution': '1080p', 'replay-3d-fov': '104' } }
const layers = (minimap) => [{ name: 'minimap', on: minimap }, { name: 'hud', on: true }]

test('compare on the measuring settings: the mode, the fov, the player\'s minimap all go back', () => {
  // What compare --view 1st left: the player's own settings at 1080p and fov 108, the player's minimap off.
  const now = { s: { only: false, stored: { 'replay-3d-resolution': '1080p', 'replay-3d-fov': '108', 'replay-3d-minimap': 'false' } }, layers: layers(false) }
  const plan = lookRestorePlan({ s: measured, layers: layers(true) }, now)
  assert.equal(plan.mode, 'measured')
  assert.deepEqual(plan.stored, { remove: ['replay-3d-minimap'], set: [['replay-3d-fov', '104']] })
  assert.deepEqual(plan.layers, ['minimap'])
  const line = keptLine('compare', plan, { reopened: 'm1' })
  assert.match(line, /^kept: compare changed the look for its capture; put back the measuring settings mode \(a page load, m1 reopened\), replay-3d-fov=104, replay-3d-minimap unset, layers minimap \(read back\)$/)
})

test('the same mode: only the stored settings and layers that differ; nothing changed says so', () => {
  const start = { s: { only: false, stored: { 'replay-3d-fov': '96' } }, layers: layers(true) }
  const plan = lookRestorePlan(start, { s: { only: false, stored: { 'replay-3d-fov': '108', 'replay-3d-resolution': '1080p' } }, layers: layers(true) })
  assert.equal(plan.mode, null)
  assert.deepEqual(plan.stored, { remove: ['replay-3d-resolution'], set: [['replay-3d-fov', '96']] })
  assert.deepEqual(plan.layers, [])
  const same = lookRestorePlan(start, structuredClone(start))
  assert.ok(nothingToPutBack(same))
  assert.match(keptLine('compare', same), /left the settings and layers as they were/)
})

test('a restore that does not read back is a FAIL line naming what still differs', () => {
  const plan = lookRestorePlan({ s: measured, layers: layers(true) }, { s: { ...measured, stored: { ...measured.stored, 'replay-3d-fov': '108' } }, layers: layers(false) })
  const line = keptLine('compare', plan, { leftStored: [{ key: 'replay-3d-fov', want: '104', got: '108' }], leftLayers: ['minimap is off, wanted on'] })
  assert.match(line, /^FAIL kept: compare changed the look and it did not all go back: replay-3d-fov is 108, was 104; minimap is off, wanted on/)
})

test('the live restore resets an absent key and sets the rest through the page\'s own setters', () => {
  const js = storedLiveJs({ remove: ['replay-3d-minimap'], set: [['replay-3d-fov', '104']] })
  assert.ok(js.includes('p.reset(k)') && js.includes('["replay-3d-minimap"]'))
  assert.ok(js.includes('p.set(k, v)') && js.includes('[["replay-3d-fov","104"]]'))
})
