// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// clickLib.mjs — the pure parts of `click`, `type`, `choose`, `key` and `drawer`: the page script that finds a control
// (by CSS selector, else by its aria-label or visible text, case and spaces ignored; one that is
// exactly the words wins over those that only hold them) and reports where it
// is and whether it can take a click (on screen, not hidden, not covered at its center), and the
// script that reads whether the settings drawer is open.

/**
 * Scrolls `el` just into view when its center is off the page or under something (a scroll box that
 * clips it), and says in `scrolled` whether that moved it. An element with no size is left alone.
 */
const SCROLL_JS = `
  let scrolled = false
  {
    const b = el.getBoundingClientRect()
    const cx = b.left + b.width / 2
    const cy = b.top + b.height / 2
    const top = cx >= 0 && cy >= 0 && cx <= innerWidth && cy <= innerHeight ? document.elementFromPoint(cx, cy) : null
    if (b.width >= 1 && b.height >= 1 && !(top && (top === el || el.contains(top)))) {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
      const a = el.getBoundingClientRect()
      scrolled = Math.abs(a.left - b.left) > 0.5 || Math.abs(a.top - b.top) > 0.5
    }
  }`

/**
 * The page script that finds a control and returns { x, y, w, h, label, covered, hidden } or { error }.
 * With `scroll`, one that is out of view is scrolled into it first (`scrolled`).
 */
export function findControlJs(target, { scroll = false } = {}) {
  return `(() => {
  const want = ${JSON.stringify(String(target))}
  const fold = (s) => String(s ?? '').toLowerCase().replace(/\\s+/g, ' ').trim()
  let el = null
  try { el = document.querySelector(want) } catch {}
  if (!el) {
    const w = fold(want)
    const all = [...document.querySelectorAll('button, [role=button], a, [role=menuitem], [role=tab], input[type=checkbox], select, summary')]
    const text = (e) => fold(e.innerText ?? e.textContent)
    const label = (e) => fold(e.getAttribute('aria-label')) || text(e)
    el = all.find((e) => label(e) === w) ?? null
    if (!el) {
      const said = all.filter((e) => text(e) === w)
      const part = said.length ? said : all.filter((e) => label(e).includes(w) || text(e).includes(w))
      if (part.length > 1) return { error: 'more than one control matches "' + want + '": ' + part.slice(0, 8).map(label).join(' | ') }
      el = part[0] ?? null
    }
  }
  if (!el) return { error: 'no control matches "' + want + '" (a CSS selector, or a button\\'s aria-label or text)' }${scroll ? SCROLL_JS : ''}
  const r = el.getBoundingClientRect()
  const cs = getComputedStyle(el)
  const hidden = r.width < 1 || r.height < 1 || cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0
  const x = r.left + r.width / 2
  const y = r.top + r.height / 2
  const onScreen = x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight
  const top = onScreen ? document.elementFromPoint(x, y) : null
  const covered = onScreen && top !== null && top !== el && !el.contains(top)
  return { x, y, w: r.width, h: r.height, label: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 60), hidden, onScreen, covered, coveredBy: covered ? (top.getAttribute('aria-label') || top.className || top.tagName).toString().slice(0, 60) : null${scroll ? ', scrolled' : ''} }
})()`
}

/** Why a found control cannot take a real click, or null when it can. */
export function unclickable(found) {
  if (!found || found.error) return found?.error ?? 'no answer from the page'
  if (found.hidden) return `"${found.label}" is hidden (zero size, display none, visibility hidden or opacity 0)`
  if (!found.onScreen) return `"${found.label}" is off screen (center ${Math.round(found.x)},${Math.round(found.y)})`
  if (found.covered) return `"${found.label}" is covered at its center by ${found.coveredBy}`
  return null
}

// The settings drawer: ReplaySettingsDrawer renders role=region with the settings label while
// open; its trigger is the transport's settings button (the same label).
export const DRAWER_OPEN_JS = `!!document.querySelector('[role=region][aria-label="Settings"]')`
export const DRAWER_BUTTON = 'button[aria-label="Settings"]'
export const DRAWER_CLOSE = 'button[aria-label="Close settings"]'

/**
 * The page script that finds a text field (by CSS selector, else by its aria-label, placeholder,
 * label or name) and returns what findControlJs returns plus { value, focused, readOnly }. With
 * `select`, it also selects all the field holds, so the next key replaces it; `scroll` as findControlJs's.
 */
export function findFieldJs(target, { select = false, scroll = false } = {}) {
  return `(() => {
  const want = ${JSON.stringify(String(target))}
  const fold = (s) => String(s ?? '').toLowerCase().replace(/\\s+/g, ' ').trim()
  const NOT_TEXT = ['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'file', 'color', 'image', 'hidden']
  const isField = (e) => e.isContentEditable || e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT' && !NOT_TEXT.includes(e.type))
  const names = (e) => [e.getAttribute('aria-label'), e.getAttribute('placeholder'), ...[...(e.labels ?? [])].map((l) => l.textContent), e.getAttribute('name')].map(fold).filter(Boolean)
  let el = null
  try { el = document.querySelector(want) } catch {}
  if (el && !isField(el)) return { error: '"' + want + '" is not a text field (' + el.tagName.toLowerCase() + ')' }
  if (!el) {
    const w = fold(want)
    const all = [...document.querySelectorAll('input, textarea, [contenteditable]')].filter(isField)
    const exact = all.filter((e) => names(e).includes(w))
    const hits = exact.length ? exact : all.filter((e) => names(e).some((n) => n.includes(w)))
    if (hits.length > 1) return { error: 'more than one text field matches "' + want + '": ' + hits.slice(0, 8).map((e) => names(e)[0]).join(' | ') }
    el = hits[0] ?? null
    if (!el) return { error: 'no text field matches "' + want + '" (a CSS selector, or its aria-label, placeholder or label); on the page: ' + (all.slice(0, 8).map((e) => names(e)[0] ?? e.tagName.toLowerCase()).join(' | ') || 'none') }
  }
  if (${select ? 'true' : 'false'}) { if (el.isContentEditable) getSelection().selectAllChildren(el); else el.select() }${scroll ? SCROLL_JS : ''}
  const r = el.getBoundingClientRect()
  const cs = getComputedStyle(el)
  const hidden = r.width < 1 || r.height < 1 || cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0
  const x = r.left + r.width / 2
  const y = r.top + r.height / 2
  const onScreen = x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight
  const top = onScreen ? document.elementFromPoint(x, y) : null
  const covered = onScreen && top !== null && top !== el && !el.contains(top)
  return { x, y, w: r.width, h: r.height, label: (names(el)[0] ?? want).slice(0, 60), hidden, onScreen, covered, coveredBy: covered ? (top.getAttribute('aria-label') || top.className || top.tagName).toString().slice(0, 60) : null,
    value: el.isContentEditable ? el.textContent : el.value, focused: document.activeElement === el, readOnly: Boolean(el.disabled || el.readOnly)${scroll ? ', scrolled' : ''} }
})()`
}

/**
 * The page script that finds a native dropdown (by CSS selector, else by its aria-label, label or name)
 * and returns { label, index, options: [{ text, off }], hidden, off, list, focused } or { error }. With
 * `focus` it takes the keyboard focus, which scrolls it into view; `fresh` lets go of the focus first,
 * which closes a list a click left open.
 */
export function findSelectJs(target, { focus = false, fresh = false } = {}) {
  return `(() => {
  const want = ${JSON.stringify(String(target))}
  const fold = (s) => String(s ?? '').toLowerCase().replace(/\\s+/g, ' ').trim()
  // A label wrapped around its dropdown holds the options' text too.
  const said = (l) => { const c = l.cloneNode(true); for (const s of c.querySelectorAll('select')) s.remove(); return c.textContent }
  const names = (e) => [e.getAttribute('aria-label'), ...[...(e.labels ?? [])].map(said), e.getAttribute('name')].map(fold).filter(Boolean)
  let el = null
  try { el = document.querySelector(want) } catch {}
  if (el && el.tagName !== 'SELECT') return { error: '"' + want + '" is not a dropdown (' + el.tagName.toLowerCase() + ')' }
  if (!el) {
    const w = fold(want)
    const all = [...document.querySelectorAll('select')]
    const exact = all.filter((e) => names(e).includes(w))
    const hits = exact.length ? exact : all.filter((e) => names(e).some((n) => n.includes(w)))
    if (hits.length > 1) return { error: 'more than one dropdown matches "' + want + '": ' + hits.slice(0, 8).map((e) => names(e)[0]).join(' | ') }
    el = hits[0] ?? null
    if (!el) return { error: 'no dropdown matches "' + want + '" (a CSS selector, or its aria-label or label); on the page: ' + (all.slice(0, 8).map((e) => names(e)[0] ?? 'one with no name').join(' | ') || 'none') }
  }
  if (${Boolean(fresh)} && document.activeElement === el) el.blur()
  if (${Boolean(focus)} && document.activeElement !== el) el.focus()
  const r = el.getBoundingClientRect()
  const cs = getComputedStyle(el)
  return { label: (names(el)[0] ?? want).slice(0, 60), index: el.selectedIndex,
    options: [...el.options].map((o) => ({ text: (o.label || o.text).replace(/\\s+/g, ' ').trim(), off: Boolean(o.disabled || o.parentElement?.disabled) })),
    hidden: r.width < 1 || r.height < 1 || cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0,
    off: Boolean(el.disabled), list: Boolean(el.multiple || el.size > 1), focused: document.activeElement === el }
})()`
}

/** The option the words mean: exactly the words first, else the one that holds them. { index } or { error }. */
export function pickOption(options, words) {
  const fold = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim()
  const w = fold(words)
  const at = options.map((o, i) => i)
  const exact = at.filter((i) => fold(options[i].text) === w)
  const hits = exact.length ? exact : at.filter((i) => w && fold(options[i].text).includes(w))
  if (hits.length > 1) return { error: `more than one option matches "${words}": ${hits.slice(0, 8).map((i) => options[i].text).join(' | ')}` }
  if (!hits.length) return { error: `no option matches "${words}"; it has: ${options.slice(0, 20).map((o) => o.text).join(' | ') || 'none'}` }
  return { index: hits[0] }
}

/**
 * Chooses an option of a native dropdown as the keyboard does: focused with its list closed, one arrow
 * key at a time, each read back. `read(opts)` runs findSelectJs(target, opts) on the page, `press(key)`
 * sends a real key. Resolves to { code, line }: 0 chosen and read back, 2 no such dropdown or option,
 * 7 it cannot be used or did not take the option.
 */
export async function chooseOption({ read, press, words, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), waitMs = 5000, settleMs = 300 }) {
  const POLL = 50
  // The page may put a new dropdown in the old one's place as it takes a choice.
  const until = async (ok, opts) => {
    for (let t = 0; ; t += POLL) {
      const s = await read(opts)
      if ((s && !s.error && ok(s)) || t >= waitMs) return s
      await sleep(POLL)
    }
  }
  const shown = (s) => s?.options?.[s.index]?.text ?? 'nothing'
  let s = await read()
  if (!s || s.error) return { code: 2, line: `FAIL ${s?.error ?? 'no answer from the page'}` }
  const { label } = s
  const why = s.hidden ? 'is hidden' : s.off ? 'is disabled' : s.list ? 'is a list box, not a dropdown' : null
  if (why) return { code: 7, line: `FAIL "${label}" ${why}` }
  const goal = pickOption(s.options, words)
  if (goal.error) return { code: 2, line: `FAIL "${label}": ${goal.error}` }
  const { text, off } = s.options[goal.index]
  if (off) return { code: 7, line: `FAIL "${label}": the option "${text}" is disabled` }
  if (s.index === goal.index) return { code: 0, line: `READ BACK "${label}" is already "${text}"` }
  const was = shown(s)
  s = await read({ focus: true, fresh: true })
  for (let keys = 0; ; ) {
    if (!s || s.error) return { code: 7, line: `FAIL "${label}" is gone after ${keys} key(s): ${s?.error ?? 'no answer from the page'}` }
    if (!s.focused) return { code: 7, line: `FAIL "${label}" did not take the focus` }
    // A choice on the way may change the list, so the option is found by its text each time.
    const at = pickOption(s.options, text)
    if (at.error) return { code: 7, line: `FAIL "${label}" after ${keys} key(s): ${at.error}` }
    if (s.index === at.index) {
      await sleep(settleMs)
      s = await until((n) => shown(n) === text)
      return !s?.error && shown(s) === text
        ? { code: 0, line: `READ BACK "${label}" reads "${text}" (was "${was}", ${keys} arrow key(s))` }
        : { code: 7, line: `FAIL "${label}" ${s?.error ? `is gone: ${s.error}` : `reads "${shown(s)}", not "${text}"`}: the page did not keep it` }
    }
    if (keys > s.options.length) return { code: 7, line: `FAIL "${label}" did not reach "${text}" after ${keys} keys; it reads "${shown(s)}"` }
    const from = s.index
    await press(from < at.index ? 'ArrowDown' : 'ArrowUp')
    keys++
    s = await until((n) => n.index !== from, { focus: true })
    if (s && !s.error && s.index === from) return { code: 7, line: `FAIL "${label}" stayed on "${shown(s)}" after an arrow key` }
  }
}

// `key`'s read back: the real key events the page's window got, listened for from before the press.
export const KEY_WATCH_JS = `(() => {
  window.__it3dToolKeys?.off()
  const got = []
  const on = (e) => { if (e.isTrusted) got.push(e.type + ' ' + e.code) }
  for (const t of ['keydown', 'keyup']) addEventListener(t, on, true)
  window.__it3dToolKeys = { got, off: () => { for (const t of ['keydown', 'keyup']) removeEventListener(t, on, true); delete window.__it3dToolKeys } }
  return true
})()`
export const KEY_READ_JS = `(() => { const k = window.__it3dToolKeys; k?.off(); return k?.got ?? null })()`

/** Why a press of <code> is not proven, or null when the page got it down and up. */
export function keyProblem(got, code) {
  if (!Array.isArray(got)) return 'the page did not say which keys it got'
  const missing = ['keydown', 'keyup'].filter((t) => !got.includes(`${t} ${code}`))
  return missing.length ? `the page got no ${missing.join(' and no ')} of ${code}` : null
}

/** One typed character as the keyboard sends it: the key's events, the keydown carrying its text. */
export function charKeyEvents(ch) {
  const up = ch.toUpperCase()
  const code = /^[A-Z]$/.test(up) ? `Key${up}` : /^\d$/.test(ch) ? `Digit${ch}` : ch === ' ' ? 'Space' : ''
  const vk = code ? { code, windowsVirtualKeyCode: up.charCodeAt(0), nativeVirtualKeyCode: up.charCodeAt(0) } : {}
  const key = { key: ch, ...vk, modifiers: /^[A-Z]$/.test(ch) ? 8 : 0 }
  return [{ type: 'keyDown', ...key, text: ch, unmodifiedText: ch }, { type: 'keyUp', ...key }]
}

// The kill feed's search (`type`'s drill case) and the button that opens its panel.
export const FEED_BUTTON = 'button[aria-label="Kill feed"]'
export const FEED_SEARCH = 'input[aria-label="Search kills"]'

// The picture in its own window (pictureWindow.ts): the transport's button, the box the picture left,
// and, read in that window, its size in device px once the picture is drawn there.
export const POPOUT_BUTTON = 'button[aria-label="Pop out picture"]'
export const POPOUT_JS = `!!document.querySelector('[data-testid="picture-out-slot"]')`
export const POPOUT_SIZE_JS = `(() => { const c = document.querySelector('[data-testid="replay-view"] canvas'); const r = devicePixelRatio || 1; return c && c.getBoundingClientRect().width > 0 ? { w: Math.round(innerWidth * r), h: Math.round(innerHeight * r) } : null })()`
