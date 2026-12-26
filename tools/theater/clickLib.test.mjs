// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// clickLib.test.mjs — `click`'s refusal rule (node --test), that the page scripts parse, and how
// `type` finds a field and sends a character.
import test from 'node:test'
import assert from 'node:assert/strict'
import { keyEventOf } from './cdp.mjs'
import { charKeyEvents, choosePressed, chooseOption, CONTROL_SELECTOR, DRAWER_OPEN_JS, findPressedJs, findControlJs, findFieldJs, findSelectJs, KEY_READ_JS, KEY_WATCH_JS, keyProblem, pickOption, POPOUT_JS, POPOUT_SIZE_JS, unclickable } from './clickLib.mjs'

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
  for (const js of [findControlJs('a', { scroll: true }), findFieldJs('a', { scroll: true, select: true }), findSelectJs("it's \"odd\"", { focus: true, fresh: true }), KEY_WATCH_JS, KEY_READ_JS]) assert.doesNotThrow(() => new Function(`return ${js}`))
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

test('a row that acts as a control by its role (a menu option, a tab, a switch) is found by its words like a button', () => {
  // The page answers only for the roles the search asks for: a div with role=option is a Home menu row.
  const row = (text, role, aria = null) => ({ tagName: 'DIV', role, textContent: text, contains: () => false,
    getAttribute: (n) => (n === 'aria-label' ? aria : n === 'role' ? role : null),
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 200, height: 30 }) })
  const els = [row('Matches', 'option'), row('Replays', 'option'), row('Weapons', 'tab'), row('Sound', 'switch', 'Sound on'), row('Matches', null)]
  const asked = (sel) => els.filter((e) => e.role && sel.includes(`[role=${e.role}]`))
  const on = (target) => new Function('document', 'getComputedStyle', 'innerWidth', 'innerHeight', `return ${findControlJs(target)}`)(
    { querySelector: () => null, querySelectorAll: asked, elementFromPoint: () => null }, () => ({ visibility: 'visible', display: 'block', opacity: '1' }), 1280, 720)
  assert.equal(on('Matches').label, 'Matches')
  assert.equal(unclickable(on('Matches')), null)
  assert.equal(on('weapons').label, 'Weapons')
  assert.equal(on('sound on').label, 'Sound on')
  assert.match(on('s').error, /more than one control matches "s"/)
  assert.match(on('Medals').error, /no control matches "Medals" \(a CSS selector, or the aria-label or text of .*role .*option, tab/)
  for (const r of ['option', 'tab', 'menuitem', 'menuitemradio', 'radio', 'button', 'link', 'switch']) assert.ok(CONTROL_SELECTOR.includes(`[role=${r}]`), r)
  for (const t of ['button', 'a', 'summary']) assert.ok(CONTROL_SELECTOR.split(', ').includes(t), t)
})

test('a menu row is found by its first line (its name) even when another row\'s line under it holds the same word', () => {
  // A Home row's text is its name and a line under it; the second row's line holds the first row's name.
  const row = (name, sub) => ({ tagName: 'DIV', innerText: `${name}\n${sub}`, textContent: `${name}${sub}`, contains: () => false,
    getAttribute: (n) => (n === 'role' ? 'option' : null), getBoundingClientRect: () => ({ left: 10, top: 10, width: 200, height: 30 }) })
  const els = [row('Matches', 'Every film you copied'), row('Replays', 'Open the matches you saved')]
  const on = (target) => new Function('document', 'getComputedStyle', 'innerWidth', 'innerHeight', `return ${findControlJs(target)}`)(
    { querySelector: () => null, querySelectorAll: () => els, elementFromPoint: () => null }, () => ({ visibility: 'visible', display: 'block', opacity: '1' }), 1280, 720)
  const m = on('Matches')
  assert.equal(m.error, undefined)
  // The success line names the row by its name, not its name and sub line run together.
  assert.equal(m.label, 'Matches')
  assert.equal(on('replays').label, 'Replays')
  // Words on no row's first line still go by the holds-them rule, and refuse when several hold them.
  assert.match(on('you').error, /more than one control matches "you"/)
})

/** Runs findControlJs on a 1280x720 page whose one button's top is at <y>, in a box that scrolls it to <to>. */
function clickAt(y, to, opts) {
  const el = { scrolls: 0, innerText: 'Tile', textContent: 'Tile', contains: () => false, getAttribute: () => null,
    getBoundingClientRect: () => ({ left: 10, top: y, width: 100, height: 20 }), scrollIntoView(o) { this.scrolls++; this.how = o; y = to } }
  const doc = { querySelector: () => el, elementFromPoint: () => (y < 700 ? el : null) }
  const style = () => ({ visibility: 'visible', display: 'block', opacity: '1' })
  const found = new Function('document', 'getComputedStyle', 'innerWidth', 'innerHeight', `return ${findControlJs('#tile', opts)}`)(doc, style, 1280, 720)
  return { found, el }
}

test('a control below the fold is scrolled into view before the click; one in view is not moved', () => {
  const low = clickAt(1291, 690, { scroll: true })
  assert.deepEqual([low.el.scrolls, low.found.scrolled, low.found.y, unclickable(low.found)], [1, true, 700, null])
  assert.equal(low.el.how.block, 'nearest')
  const seen = clickAt(100, 0, { scroll: true })
  assert.deepEqual([seen.el.scrolls, seen.found.scrolled, seen.found.y], [0, false, 110])
  // Nothing scrolls it: still refused by name.
  assert.match(unclickable(clickAt(1291, 1291, { scroll: true }).found), /off screen/)
  assert.match(unclickable(clickAt(1291, 690).found), /off screen/)
})

/** A native dropdown and its page: an arrow key chooses the next option that can be. `held(from, to)` is what the page leaves it on. */
function dropdown({ options, index = 0, held = (from, to) => to, ...more }) {
  const d = { index, keys: [], opts: [] }
  const off = (i) => options[i].startsWith('-')
  return { d, words: null, waitMs: 100, settleMs: 0, sleep: async () => {},
    read: async (o) => { d.opts.push(o); return { label: 'map', index: d.index, options: options.map((t, i) => ({ text: t.replace(/^-/, ''), off: off(i) })), hidden: false, off: false, list: false, focused: true, ...more } },
    press: async (key) => {
      d.keys.push(key)
      const by = key === 'ArrowDown' ? 1 : -1
      let i = d.index + by
      while (i >= 0 && i < options.length && off(i)) i += by
      if (i >= 0 && i < options.length) d.index = held(d.index, i)
    } }
}

test('choose steps to the option by arrow keys, past a disabled one, and reads it back', async () => {
  const maps = ['All maps', '-Bazaar', 'Live Fire', 'Recharge']
  const go = dropdown({ options: maps })
  const r = await chooseOption({ ...go, words: 'recharge' })
  assert.deepEqual([r.code, go.d.index, go.d.keys], [0, 3, ['ArrowDown', 'ArrowDown']])
  assert.match(r.line, /reads "Recharge" \(was "All maps", 2 arrow key/)
  // An open list is closed (the focus let go and taken again) before the first key.
  assert.deepEqual(go.d.opts[1], { focus: true, fresh: true })
  const back = dropdown({ options: maps, index: 3 })
  assert.deepEqual([(await chooseOption({ ...back, words: 'all' })).code, back.d.index], [0, 0])
  const there = dropdown({ options: maps, index: 2 })
  assert.match((await chooseOption({ ...there, words: 'Live Fire' })).line, /already "Live Fire"/)
  assert.deepEqual(there.d.keys, [])
})

test('choose refuses what it cannot do, by name', async () => {
  const say = async (page, words) => { const r = await chooseOption({ ...dropdown(page), words }); return `${r.code} ${r.line}` }
  const options = ['All maps', '-Bazaar', 'Live Fire']
  assert.match(await say({ options }, 'Bazaar'), /^7 .*"Bazaar" is disabled/)
  assert.match(await say({ options }, 'Streets'), /^2 .*no option matches "Streets"; it has: All maps \| Bazaar \| Live Fire/)
  assert.match(await say({ options, hidden: true }, 'Live Fire'), /^7 .*is hidden/)
  assert.match(await say({ options, focused: false }, 'Live Fire'), /^7 .*did not take the focus/)
  assert.match(await say({ options, error: 'no dropdown matches "x"' }, 'Live Fire'), /^2 FAIL no dropdown matches/)
  // The page keeps the old choice.
  assert.match(await say({ options, held: (from) => from }, 'Live Fire'), /^7 .*stayed on "All maps"/)
})

/**
 * A page with a pressed group (Recent / All matches, aria-pressed), a lone toggle (Sound, pressed, its
 * own parent) and one dropdown; a click on a group button presses it unless `stuck`.
 */
function pressedPage({ stuck = false, pressedAt = 0 } = {}) {
  const grp = { getAttribute: (n) => (n === 'aria-label' ? null : null) }
  const btn = (text, i) => ({ tagName: 'BUTTON', textContent: text, parentElement: grp, contains: () => false,
    getAttribute: (n) => (n === 'aria-pressed' ? String(page.at === i) : null),
    getBoundingClientRect: () => ({ left: 10 + i * 100, top: 10, width: 90, height: 20 }) })
  const sel = { tagName: 'SELECT', labels: [], getAttribute: (n) => (n === 'aria-label' ? 'map' : null) }
  const page = { at: pressedAt, clicks: 0 }
  const buttons = [btn('Recent', 0), btn('All matches', 1)]
  const solo = { tagName: 'BUTTON', textContent: 'Sound', parentElement: { getAttribute: () => null }, contains: () => false,
    getAttribute: (n) => (n === 'aria-pressed' ? 'true' : null), getBoundingClientRect: () => ({ left: 400, top: 10, width: 30, height: 20 }) }
  const doc = { querySelector: () => null, elementFromPoint: () => null, querySelectorAll: (s) => (s === 'select' ? [sel] : s.includes('aria-pressed') ? [...buttons, solo] : []) }
  const run = (target, o) => new Function('document', 'getComputedStyle', 'innerWidth', 'innerHeight', `return ${findPressedJs(target, o)}`)(doc, () => ({ visibility: 'visible', display: 'block', opacity: '1' }), 1280, 720)
  return { page, run, args: (target, o) => ({ read: async () => run(target, o), click: async () => { page.clicks++; if (!stuck) page.at = buttons.findIndex((b) => b.textContent.toLowerCase().includes(target.toLowerCase())); return { found: run(target, o) } }, sleep: async () => {}, waitMs: 100 }) }
}

test('choose presses a button of a pressed group by a real click and reads it pressed, printing before and after', async () => {
  const p = pressedPage()
  const r = await choosePressed(p.args('All matches'))
  assert.deepEqual([r.code, p.page.at, p.page.clicks], [0, 1, 1])
  assert.match(r.line, /^READ BACK "All matches" reads pressed \(group recent \/ all matches; pressed before: recent, after: all matches\)/)
  // Already pressed: said, and not clicked.
  const there = pressedPage({ pressedAt: 1 })
  const again = await choosePressed(there.args('all matches'))
  assert.deepEqual([again.code, there.page.clicks], [0, 0])
  assert.match(again.line, /already pressed/)
  // A group word list that names the group keeps its buttons.
  assert.equal(pressedPage().run('Recent', { group: 'recent / all' }).label, 'Recent')
})

test('choose with group words that name no group refuses and clicks nothing (a mistyped dropdown never presses a toggle)', async () => {
  const p = pressedPage()
  const r = await choosePressed(p.args('All matches', { group: 'no such dropdown here' }))
  assert.equal(p.page.clicks, 0)
  assert.match(`${r.code} ${r.line}`, /^2 FAIL no dropdown or pressed group matches "no such dropdown here"; dropdowns on the page: map; pressed groups: recent \/ all matches$/)
  // A group that is named but holds no such button says so.
  assert.match(p.run('Social', { group: 'recent' }).error, /^no pressed button of the group "recent" matches "Social"/)
})

test('a lone toggle is not a pressed group: choose never acts on it and refusals do not list it', async () => {
  const p = pressedPage()
  const r = await choosePressed(p.args('Sound'))
  assert.equal(p.page.clicks, 0)
  assert.match(`${r.code} ${r.line}`, /^2 FAIL no dropdown or pressed button matches "Sound"; dropdowns on the page: map; pressed groups: recent \/ all matches$/)
})

test('choose refuses a pressed button it cannot find or the page does not press, listing dropdowns and pressed groups', async () => {
  const say = async (target, o, page = pressedPage()) => { const r = await choosePressed(page.args(target, o)); return `${r.code} ${r.line}` }
  assert.match(await say('Social'), /^2 FAIL no dropdown or pressed button matches "Social"; dropdowns on the page: map; pressed groups: recent \/ all matches$/)
  assert.match(await say('Social', { group: 'Playlist' }), /^2 FAIL no dropdown or pressed group matches "Playlist"/)
  assert.match(await say('e'), /^2 FAIL more than one pressed button matches "e": recent \| all matches/)
  assert.match(await say('All matches', {}, pressedPage({ stuck: true })), /^7 FAIL "All matches" is not pressed after the click \(pressed: recent\)/)
  for (const js of [findPressedJs("it's \"odd\"", { scroll: true, group: 'x' }), findPressedJs('a')]) assert.doesNotThrow(() => new Function(`return ${js}`))
})

test('an option is the one that says exactly the words, else the only one that holds them', () => {
  const options = ['Slayer', 'Ranked Slayer', 'Ranked CTF'].map((text) => ({ text, off: false }))
  assert.deepEqual(pickOption(options, 'slayer'), { index: 0 })
  assert.deepEqual(pickOption(options, 'ctf'), { index: 2 })
  assert.match(pickOption(options, 'ranked').error, /more than one option/)
  assert.match(pickOption(options, ' ').error, /no option/)
})

test('a dropdown is found by its label without its options, and never taken for another control', () => {
  const sel = (aria, wrap) => ({ tagName: 'SELECT', selectedIndex: 0, options: [{ label: 'All', text: 'All' }], getAttribute: (n) => (n === 'aria-label' ? aria : null),
    labels: wrap ? [{ cloneNode: () => { const c = { textContent: `${wrap} All`, querySelectorAll: () => [{ remove: () => { c.textContent = wrap } }] }; return c } }] : [],
    getBoundingClientRect: () => ({ width: 80, height: 20 }) })
  const page = (els, target, hit = null) => new Function('document', 'getComputedStyle', `return ${findSelectJs(target)}`)(
    { querySelector: () => hit, querySelectorAll: () => els, activeElement: null }, () => ({ visibility: 'visible', display: 'block', opacity: '1' }))
  const els = [sel('Map'), sel(null, 'Mode')]
  assert.deepEqual([page(els, 'map').label, page(els, 'mode').label], ['map', 'mode'])
  assert.match(page(els, 'all').error, /no dropdown matches "all".*on the page: map \| mode/)
  assert.match(page(els, 'm').error, /more than one dropdown/)
  assert.match(page(els, '#x', { tagName: 'BUTTON' }).error, /is not a dropdown \(button\)/)
})

test('key knows the punctuation the page uses and the arrows, and is proven by what the page got', () => {
  assert.deepEqual(['[', ']', ',', '.', 'ArrowLeft', 'up', 'b', '7'].map((k) => { const e = keyEventOf(k); return [e.key, e.code, e.windowsVirtualKeyCode] }), [
    ['[', 'BracketLeft', 219], [']', 'BracketRight', 221], [',', 'Comma', 188], ['.', 'Period', 190],
    ['ArrowLeft', 'ArrowLeft', 37], ['ArrowUp', 'ArrowUp', 38], ['b', 'KeyB', 66], ['7', 'Digit7', 55]])
  // The keys a long page scrolls by, in any case.
  assert.deepEqual(['PageDown', 'pageup', 'End', 'home'].map((k) => { const e = keyEventOf(k); return [e.key, e.code, e.windowsVirtualKeyCode] }), [
    ['PageDown', 'PageDown', 34], ['PageUp', 'PageUp', 33], ['End', 'End', 35], ['Home', 'Home', 36]])
  assert.equal(keyProblem(['keydown Comma', 'keyup Comma'], 'Comma'), null)
  assert.match(keyProblem(['keydown Comma'], 'Comma'), /no keyup of Comma/)
  assert.match(keyProblem([], 'Comma'), /no keydown and no keyup/)
  assert.match(keyProblem(undefined, 'Comma'), /did not say/)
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
