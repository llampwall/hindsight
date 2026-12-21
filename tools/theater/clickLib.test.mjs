// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// clickLib.test.mjs — `click`'s refusal rule (node --test) and that its page script parses.
import test from 'node:test'
import assert from 'node:assert/strict'
import { DRAWER_OPEN_JS, findControlJs, unclickable } from './clickLib.mjs'

test('a control is refused when hidden, off screen or covered, with the reason; else clickable', () => {
  const base = { x: 10, y: 10, w: 20, h: 20, label: 'Settings', hidden: false, onScreen: true, covered: false, coveredBy: null }
  assert.equal(unclickable(base), null)
  assert.match(unclickable({ ...base, hidden: true }), /"Settings" is hidden/)
  assert.match(unclickable({ ...base, onScreen: false }), /off screen/)
  assert.match(unclickable({ ...base, covered: true, coveredBy: 'side-menu' }), /covered at its center by side-menu/)
  assert.match(unclickable({ error: 'no control matches "x"' }), /no control matches/)
  assert.equal(unclickable(null), 'no answer from the page')
})

test('the page scripts are valid JavaScript, with the target quoted safely', () => {
  assert.doesNotThrow(() => new Function(`return ${findControlJs('button[aria-label="Settings"]')}`))
  assert.doesNotThrow(() => new Function(`return ${findControlJs("it's \"odd\" \\ text")}`))
  assert.doesNotThrow(() => new Function(`return ${DRAWER_OPEN_JS}`))
})
