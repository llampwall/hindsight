// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// clickLib.mjs — the pure parts of `click`, `type` and `drawer`: the page script that finds a control
// (by CSS selector, else by its aria-label or visible text, case and spaces ignored; one that is
// exactly the words wins over those that only hold them) and reports where it
// is and whether it can take a click (on screen, not hidden, not covered at its center), and the
// script that reads whether the settings drawer is open.

/** The page script that finds a control and returns { x, y, w, h, label, covered, hidden } or { error }. */
export function findControlJs(target) {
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
  if (!el) return { error: 'no control matches "' + want + '" (a CSS selector, or a button\\'s aria-label or text)' }
  const r = el.getBoundingClientRect()
  const cs = getComputedStyle(el)
  const hidden = r.width < 1 || r.height < 1 || cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0
  const x = r.left + r.width / 2
  const y = r.top + r.height / 2
  const onScreen = x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight
  const top = onScreen ? document.elementFromPoint(x, y) : null
  const covered = onScreen && top !== null && top !== el && !el.contains(top)
  return { x, y, w: r.width, h: r.height, label: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 60), hidden, onScreen, covered, coveredBy: covered ? (top.getAttribute('aria-label') || top.className || top.tagName).toString().slice(0, 60) : null }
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
 * `select`, it also selects all the field holds, so the next key replaces it.
 */
export function findFieldJs(target, { select = false } = {}) {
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
  if (${select ? 'true' : 'false'}) { if (el.isContentEditable) getSelection().selectAllChildren(el); else el.select() }
  const r = el.getBoundingClientRect()
  const cs = getComputedStyle(el)
  const hidden = r.width < 1 || r.height < 1 || cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0
  const x = r.left + r.width / 2
  const y = r.top + r.height / 2
  const onScreen = x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight
  const top = onScreen ? document.elementFromPoint(x, y) : null
  const covered = onScreen && top !== null && top !== el && !el.contains(top)
  return { x, y, w: r.width, h: r.height, label: (names(el)[0] ?? want).slice(0, 60), hidden, onScreen, covered, coveredBy: covered ? (top.getAttribute('aria-label') || top.className || top.tagName).toString().slice(0, 60) : null,
    value: el.isContentEditable ? el.textContent : el.value, focused: document.activeElement === el, readOnly: Boolean(el.disabled || el.readOnly) }
})()`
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
