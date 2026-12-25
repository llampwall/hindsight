// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import test from 'node:test'
import assert from 'node:assert/strict'

import { CROP_PAD_PX, cropReadJs, cropReasons, cropRect, cropTargetOf, HUD_NAMES, hudViewReason } from './cropLib.mjs'

test('cropTargetOf reads a UI name, a numbered one, a scoreboard row, or a bare selector', () => {
  assert.deepEqual(cropTargetOf('ui', 'timeline'), { selector: '.bc-scrub', nth: 0, row: null, label: 'ui:timeline', hud: false })
  assert.equal(cropTargetOf('ui', 'mark:3').nth, 3)
  assert.equal(cropTargetOf('ui', 'mark:3').selector, 'button.bc-lane-mark')
  assert.throws(() => cropTargetOf('ui', 'mark'), /takes a number/)
  assert.equal(cropTargetOf('ui', 'row:Some Player').row, 'Some Player')
  assert.throws(() => cropTargetOf('ui', 'timeline:2'), /takes nothing/)
  assert.deepEqual(cropTargetOf('ui', 'div.bc-sb > table'), { selector: 'div.bc-sb > table', nth: 0, row: null, label: 'selector div.bc-sb > table', hud: false })
  assert.throws(() => cropTargetOf('ui', ' '), /needs a name/)
})

test('cropTargetOf names the DOM HUD elements only, and hudViewReason wants a followed first-person view', () => {
  assert.deepEqual(cropTargetOf('hud', 'Grenades'), { selector: '[data-hud-grenade]', nth: 0, row: null, label: 'hud:Grenades', hud: true })
  assert.throws(() => cropTargetOf('hud', 'reticle'), /no HUD element reticle; have: callout, .*draw over the whole view/)
  assert.ok(Object.values(HUD_NAMES).every((h) => /^\[data-hud-[a-z-]+\]$/.test(h.selector)))
  // The record weapon corner's parts (`WeaponCorner3d`'s empty boxes).
  assert.equal(cropTargetOf('hud', 'weapon').selector, '[data-hud-weapon]')
  assert.equal(cropTargetOf('hud', 'ammo').selector, '[data-hud-ammo]')
  assert.equal(cropTargetOf('hud', 'corner').selector, '[data-hud-corner]')
  assert.equal(hudViewReason({ camera: '1st', followed: 'x1' }), null)
  assert.match(hudViewReason({ camera: '3rd', followed: 'x1' }), /first-person view, and the view is 3rd: run pov <gamertag> 1st/)
  assert.match(hudViewReason({ camera: 'free', followed: null }), /free with nobody followed/)
  assert.match(hudViewReason(null), /no window.__it3dPov/)
})

test('cropRect pads the rect and clamps it into the viewport', () => {
  const vp = { width: 100, height: 50 }
  assert.deepEqual(cropRect({ x: 10.4, y: 10.6, width: 20, height: 10 }, vp), { x: 10 - CROP_PAD_PX, y: 10 - CROP_PAD_PX + 0, width: 20 + 2 * CROP_PAD_PX + 1, height: 10 + 2 * CROP_PAD_PX + 1 })
  assert.deepEqual(cropRect({ x: -5, y: 40, width: 20, height: 20 }, vp, 0), { x: 0, y: 40, width: 15, height: 10 })
  assert.equal(cropRect({ x: 200, y: 0, width: 10, height: 10 }, vp, 0), null)
})

test('cropReasons names an absent, hidden, sizeless, off-viewport or covered element', () => {
  const t = cropTargetOf('ui', 'timeline')
  const vp = { width: 100, height: 100 }
  const ok = { count: 1, rect: { x: 10, y: 10, width: 20, height: 20 }, viewport: vp, visible: true, covered: false, hit: 'div' }
  assert.deepEqual(cropReasons(t, ok), [])
  assert.match(cropReasons(t, { count: 0 })[0], /nothing on the page matches \.bc-scrub/)
  assert.match(cropReasons(cropTargetOf('ui', 'mark:4'), { count: 2 })[0], /#4 not found \(2 match\)/)
  assert.match(cropReasons(t, { ...ok, visible: false })[0], /hidden/)
  assert.match(cropReasons(t, { ...ok, rect: { x: 0, y: 0, width: 0, height: 5 } })[0], /no size/)
  assert.match(cropReasons(t, { ...ok, rect: { x: 90, y: 10, width: 40, height: 10 } })[0], /25% inside the viewport/)
  assert.deepEqual(cropReasons(t, { ...ok, covered: true, hit: 'div.bc-drawer' }), ['ui:timeline is covered at its center by div.bc-drawer'])
  assert.deepEqual(cropReasons(t, { error: 'not a CSS selector: ][' }), ['not a CSS selector: ]['])
})

test('cropReadJs is one expression that names the selector and the row', () => {
  const js = cropReadJs(cropTargetOf('ui', 'row:A B'))
  assert.match(js, /^\(\(\) => \{/)
  assert.ok(js.includes('"tr"') && js.includes('"A B"'))
  assert.doesNotThrow(() => new Function(`return ${js}`))
})

test('ui:followed names the follow control; ui:viewpoint is its alias (the viewpoint select is gone)', () => {
  const f = cropTargetOf('ui', 'followed')
  assert.equal(f.selector, '[aria-label^="Followed player"]')
  assert.equal(cropTargetOf('ui', 'viewpoint').selector, f.selector)
  assert.doesNotMatch(cropTargetOf('ui', 'viewpoint').selector, /select\[/)
})