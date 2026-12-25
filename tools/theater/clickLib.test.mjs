// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// clickLib.test.mjs — `click`'s refusal rule (node --test), that the page scripts parse, and how
// `type` finds a field and sends a character.
import test from 'node:test'
import assert from 'node:assert/strict'
import { charKeyEvents, DRAWER_OPEN_JS, findControlJs, findFieldJs, POPOUT_JS, POPOUT_SIZE_JS, unclickable } from './clickLib.mjs'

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
  assert.doesNotThrow(() => new Function(`return ${findFieldJs("it's \"odd\" \\ text")}`))
  assert.doesNotThrow(() => new Function(`return ${DRAWER_OPEN_JS}`))
  for (const js of [POPOUT_JS, POPOUT_SIZE_JS]) assert.doesNotThrow(() => new Function(`return ${js}`))
})

/** Runs findControlJs on a page that holds these buttons, each [visible text, aria-label]. */
function clickOn(buttons, target) {
  const els = buttons.map(([text, aria]) => ({
    tagName: 'BUTTON', textContent: text, contains: () => false,
    getAttribute: (n) => (n === 'aria-label' ? aria ?? null : null),
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 100, height: 20 }),
  }))
  const doc = { querySelector: () => null, querySelectorAll: () => els, elementFromPoint: () => null }
  const style = () => ({ visibility: 'visible', display: 'block', opacity: '1' })
  return new Function('document', 'getComputedStyle', 'innerWidth', 'innerHeight', `return ${findControlJs(target)}`)(doc, style, 1280, 720)
}

test('the control that says exactly the words wins over those that only hold them', () => {
  const lanes = [['Expand', 'Expand Eagle to player lanes'], ['Player', 'Player timeline'], ['Expand', 'Expand Cobra to player lanes']]
  assert.equal(clickOn(lanes, 'player').label, 'Player timeline')
  assert.equal(clickOn([['Player', 'Player timeline'], ['x', 'Player']], 'Player').label, 'Player')
  assert.equal(clickOn(lanes, 'cobra').label, 'Expand Cobra to player lanes')
  assert.match(clickOn(lanes, 'lanes').error, /more than one control matches/)
  assert.match(clickOn(lanes, 'Expand').error, /more than one control matches/)
  assert.match(clickOn(lanes, 'medals').error, /no control matches/)
})

/** Runs findFieldJs on a page that holds these fields, each { type, aria, placeholder, value }. */
function onPage(fields, target, opts) {
  const els = fields.map((f) => ({
    tagName: 'INPUT', type: f.type ?? 'text', value: f.value ?? '', labels: [], contains: () => false, selected: false,
    getAttribute: (n) => ({ 'aria-label': f.aria, placeholder: f.placeholder })[n] ?? null,
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 100, height: 20 }),
    select() { this.selected = true },
  }))
  const doc = { querySelector: () => { throw new Error('not a selector') }, querySelectorAll: () => els, elementFromPoint: () => null, activeElement: els[0] }
  const style = () => ({ visibility: 'visible', display: 'block', opacity: '1' })
  const found = new Function('document', 'getComputedStyle', 'innerWidth', 'innerHeight', `return ${findFieldJs(target, opts)}`)(doc, style, 1280, 720)
  return { found, els }
}

test('type finds a text field by its label or placeholder, never another control, and says what it holds', () => {
  const fields = [{ aria: 'Search kills', value: 'br' }, { aria: 'Volume', type: 'range' }, { placeholder: 'Find a player' }]
  const { found, els } = onPage(fields, 'search KILLS', { select: true })
  assert.deepEqual([found.label, found.value, found.focused, found.readOnly], ['search kills', 'br', true, false])
  assert.equal(els[0].selected, true)
  const other = onPage(fields, 'player')
  assert.deepEqual([other.found.label, other.found.focused, other.els[2].selected], ['find a player', false, false])
  assert.match(onPage(fields, 'volume').found.error, /no text field matches "volume".*on the page: search kills \| find a player/)
  assert.match(onPage([{ aria: 'Search kills' }, { aria: 'Search players' }], 'search').found.error, /more than one text field/)
})

test('a typed character is a key press that carries its text', () => {
  const [down, up] = charKeyEvents('B')
  assert.deepEqual(down, { type: 'keyDown', key: 'B', code: 'KeyB', windowsVirtualKeyCode: 66, nativeVirtualKeyCode: 66, modifiers: 8, text: 'B', unmodifiedText: 'B' })
  assert.deepEqual([up.type, up.text], ['keyUp', undefined])
  assert.deepEqual([charKeyEvents('7')[0].code, charKeyEvents(' ')[0].code, charKeyEvents('.')[0].code], ['Digit7', 'Space', undefined])
})
