// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// povLib.mjs — the pure parts of `pov` and `view` (moves/povMoves.mjs): parsing what was asked,
// whether the page's read (`window.__it3dPov()`, povRead.ts) shows it landed, and the read as one
// phrase. povLib.test.mjs covers them.
//
// `follow` and `view` used to call the setter (or click the button) and return, so a caller had
// to poll `state` to learn whether the view switched (the lead's C line, gap 22). Both now return
// only when the page reads back the new view, polling every 100 ms for up to 10 s and printing
// each read that differs; a view that does not land is exit 7 with the last read.

export const POLL_MS = 100
export const LAND_MS = 10000

/** The camera button labels the transport shows, by the word a caller types. */
export const VIEW_BUTTONS = { '1st': '1st', '3rd': '3rd', free: 'Free', orbit: 'Orbit', '3d': '3D', '2d': '2D' }

/** `pov <gamertag|xuid|free> [1st|3rd]`: { who, free, camera } or { error }. */
export function parsePovArgs(argv) {
  const words = [...argv]
  let camera = null
  if (words.length > 1 && /^(1st|3rd)$/i.test(words.at(-1))) camera = words.pop().toLowerCase()
  const who = words.join(' ').trim()
  if (!who) return { error: 'pov <gamertag|xuid|free> [1st|3rd]' }
  const free = who.toLowerCase() === 'free'
  if (free && camera) return { error: 'pov free takes no 1st/3rd: the free camera follows nobody' }
  return { who, free, camera }
}

/** `view <1st|3rd|free|orbit|2d|3d>`: { word, label } or { error }. */
export function parseViewArg(word) {
  const w = String(word ?? '').toLowerCase()
  const label = VIEW_BUTTONS[w]
  return label ? { word: w, label } : { error: 'view <1st|3rd|free|orbit|2d|3d>' }
}

/**
 * Whether `pov` must leave the 2D view first: the page reads view 2d and the ask is a 3D view
 * (1st, 3rd or the free camera). The follow alone (no camera) is kept in 2D, which follows a
 * player too. Without this, `pov <player> 1st` from 2D changed the follow and stayed in 2D, and
 * exit 7 read "3rd, view 2d" (the firstplay cold run, 2026-12-21). It leaves 2D the way `view 3d`
 * enters a 3D view: the transport's 3D button, then the readback.
 */
export function povLeaves2d(read, { free, camera }) {
  return read?.view === '2d' && !!(free || camera)
}

/** Whether the read shows `pov` landed: the free camera, or <xuid> followed (in <camera> when asked); in the 3D view when a 3D view was asked. */
export function povLanded(read, { free, xuid, camera }) {
  if (!read) return false
  if ((free || camera) && read.view === '2d') return false
  if (free) return read.camera === 'free'
  return read.followed === xuid && (!camera || read.camera === camera)
}

/** Whether the read shows `view <word>` landed. */
export function viewLanded(read, word) {
  if (!read) return false
  if (word === '2d' || word === '3d') return read.view === word
  return read.camera === word
}

/** A read as one phrase: "Player One 1st, view 3d" / "free, view 2d". */
export function readPhrase(read) {
  if (!read) return 'no read (no match open, or a build without window.__it3dPov)'
  return `${read.name ? `${read.name} ` : ''}${read.camera}, view ${read.view}`
}

/** The page expression that clicks the first button whose text is one of <labels> (spaces and case ignored). */
export function clickButtonJs(labels) {
  const want = labels.map((l) => l.replace(/\s+/g, '').toLowerCase())
  return `(() => { const norm = (s) => s.replace(/\\s+/g, '').toLowerCase(); const want = ${JSON.stringify(want)}; const all = [...document.querySelectorAll('button')]; for (const w of want) { const b = all.find((x) => norm(x.textContent) === w); if (b) { b.click(); return true } } return false })()`
}
