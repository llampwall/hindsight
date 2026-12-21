// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changedLayers, routeOfHash, stateLine, stateRecord, wedgeOf } from './stateLib.mjs'

const ready = { route: 'match', matchId: 'm1', match: { stage: 'ready' }, at: 1 }
const page = (over = {}) => ({ hash: '#/matches/m1', root: 1, state: ready, now: { seconds: 12.3456, frame: 370.4, playing: false, speed: 1 }, pov: { camera: '1st', followed: 'x1', name: 'Player One', view: '3d', map: 'Live Fire' }, layers: null, ...over })

test('routeOfHash reads the hash as App.tsx parseHash does', () => {
  assert.deepEqual(routeOfHash('#/matches/a%20b'), { name: 'match', id: 'a b' })
  assert.deepEqual(routeOfHash('#/matches?signin=1'), { name: 'list', id: null })
  assert.deepEqual(routeOfHash('#/lab/webgpu'), { name: 'lab', id: null })
  assert.deepEqual(routeOfHash(''), { name: 'home', id: null })
})

test('wedgeOf: an empty #root, a missing #root, a route or id the hash disagrees with', () => {
  assert.equal(wedgeOf(page()), null)
  assert.match(wedgeOf(page({ root: 0 })), /#root is empty/)
  assert.match(wedgeOf(page({ root: -1 })), /no #root/)
  assert.match(wedgeOf(page({ hash: '#/matches' })), /route list, but __it3dState says match/)
  assert.match(wedgeOf(page({ hash: '#/matches/m2' })), /names m2, but __it3dState says m1/)
  assert.equal(wedgeOf(page({ state: null })), null, 'an old build without __it3dState is not wedged')
  assert.match(wedgeOf(null), /answered nothing/)
})

test('changedLayers: n/a without a registry, the rows off their default', () => {
  assert.equal(changedLayers(null), null)
  assert.deepEqual(changedLayers([]), [])
  assert.deepEqual(changedLayers([{ name: 'hud', on: false, default: true }, { name: 'plates', on: true, default: true }, { name: 'bloom', changed: true }, { id: 'markers', value: 1, def: 0 }]), ['hud', 'bloom', 'markers'])
})

test('stateLine: one line with every field', () => {
  const rec = stateRecord({ page: page(), build: { version: '0.2.0', commit: 'abc1234', exe: 'ffee', from: 'server' }, diag: true, pid: 4242 })
  assert.equal(rec.film.frame, 370)
  assert.equal(rec.wedged, null)
  assert.equal(stateLine(rec), 'match match m1 Live Fire | at 12.35 s frame 370 paused (speed x1) | pov Player One 1st | view 3d | exposure n/a | layers: n/a | diagnostics on | build 0.2.0 commit abc1234 exe ffee | pid 4242')
  const playing = stateRecord({ page: page({ now: { seconds: 1, frame: 30, playing: true, speed: 2 }, layers: [{ name: 'hud', on: false, default: true }] }), diag: false, build: { version: '0.2.0', commit: 'c', exe: null, from: 'last load report' } })
  assert.match(stateLine(playing), /at 1\.00 s frame 30 playing x2 \| .* \| layers: changed hud \| diagnostics off \| build 0\.2\.0 commit c exe - \(last load report\) \| pid -$/)
  const home = stateRecord({ page: { hash: '', root: 3, state: { route: 'home', at: 1 }, now: null, pov: null, layers: null } })
  assert.equal(stateLine(home), 'home | no film | pov n/a | view n/a | exposure n/a | layers: n/a | diagnostics - | build - | pid -')
  assert.equal(stateRecord({ page: page({ root: 0 }) }).wedged.startsWith('#root is empty'), true)
})

test('stateLine: the exposure and the ribbon compensation, both in --json', () => {
  const rec = stateRecord({ page: page({ pov: { camera: 'free', followed: null, name: null, view: '3d', map: 'Live Fire', exposure: { exposure: 0.2773, ribbon: 6.9599 } } }) })
  assert.deepEqual(rec.exposure, { exposure: 0.2773, ribbon: 6.9599 })
  assert.match(stateLine(rec), / \| view 3d \| exposure 0\.277 \(ribbon x6\.96\) \| /)
  assert.deepEqual(JSON.parse(JSON.stringify(rec)).exposure, { exposure: 0.2773, ribbon: 6.9599 })
})

test('stateLine: the exposure alone on a page with no light ribbons', () => {
  const rec = stateRecord({ page: page({ pov: { camera: 'free', followed: null, name: null, view: '3d', map: 'Live Fire', exposure: { exposure: 0.2773 } } }) })
  assert.deepEqual(rec.exposure, { exposure: 0.2773 })
  assert.match(stateLine(rec), / \| view 3d \| exposure 0\.277 \| /)
})