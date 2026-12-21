// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parsePovArgs, parseViewArg, povLanded, povLeaves2d, readPhrase, viewLanded } from './povLib.mjs'

test('parsePovArgs: a player with spaces, a trailing camera, free', () => {
  assert.deepEqual(parsePovArgs(['Player', 'One', '3rd']), { who: 'Player One', free: false, camera: '3rd' })
  assert.deepEqual(parsePovArgs(['x1']), { who: 'x1', free: false, camera: null })
  assert.deepEqual(parsePovArgs(['FREE']), { who: 'FREE', free: true, camera: null })
  assert.match(parsePovArgs(['free', '1st']).error, /no 1st\/3rd/)
  assert.match(parsePovArgs([]).error, /^pov </)
  assert.deepEqual(parsePovArgs(['1st']), { who: '1st', free: false, camera: null }, 'a lone word is the player')
})

test('parseViewArg', () => {
  assert.deepEqual(parseViewArg('2D'), { word: '2d', label: '2D' })
  assert.deepEqual(parseViewArg('orbit'), { word: 'orbit', label: 'Orbit' })
  assert.match(parseViewArg('side').error, /^view </)
})

test('povLanded and viewLanded read the page back', () => {
  const r = { camera: '1st', followed: 'x1', name: 'Player One', view: '3d', map: null }
  assert.equal(povLanded(r, { xuid: 'x1' }), true)
  assert.equal(povLanded(r, { xuid: 'x1', camera: '1st' }), true)
  assert.equal(povLanded(r, { xuid: 'x1', camera: '3rd' }), false)
  assert.equal(povLanded(r, { xuid: 'x2' }), false)
  assert.equal(povLanded({ ...r, camera: 'free', followed: null }, { free: true }), true)
  assert.equal(povLanded(null, { free: true }), false)
  assert.equal(viewLanded(r, '1st'), true)
  assert.equal(viewLanded(r, '2d'), false)
  assert.equal(viewLanded({ ...r, view: '2d' }, '2d'), true)
  assert.equal(viewLanded(r, 'orbit'), false)
})

test('povLeaves2d: a 3D ask from 2D leaves 2D first; the follow alone stays; a 3D ask lands only in 3D', () => {
  const flat = { camera: '3rd', followed: 'x1', name: 'Player One', view: '2d' }
  assert.equal(povLeaves2d(flat, { xuid: 'x1', camera: '1st' }), true)
  assert.equal(povLeaves2d(flat, { free: true }), true)
  assert.equal(povLeaves2d(flat, { xuid: 'x1', camera: null }), false)
  assert.equal(povLeaves2d({ ...flat, view: '3d' }, { xuid: 'x1', camera: '1st' }), false)
  assert.equal(povLeaves2d(null, { camera: '1st' }), false)
  assert.equal(povLanded({ ...flat, camera: '1st' }, { xuid: 'x1', camera: '1st' }), false, 'still in 2D')
  assert.equal(povLanded(flat, { xuid: 'x1' }), true, 'the follow alone lands in 2D')
  assert.equal(povLanded({ ...flat, camera: 'free', followed: null }, { free: true }), false)
})

// The player resolver moved to playersLib.mjs (playersLib.test.mjs).
test('readPhrase', () => {
  assert.equal(readPhrase({ camera: '3rd', followed: 'x1', name: 'Player One', view: '3d' }), 'Player One 3rd, view 3d')
  assert.equal(readPhrase({ camera: 'free', followed: null, name: null, view: '2d' }), 'free, view 2d')
  assert.match(readPhrase(null), /^no read/)
})
