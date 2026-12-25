// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// cropLib.mjs — a crop shot of one page element: `look ui:<name|selector>`, `look hud:<element>`
// (in the followed player's first-person view only) and `shot <out.jpg> --crop <selector>` all go through `shootCrop`. It finds the
// element's rect on the page, proves it is shown and not covered, and shoots exactly that rect; a
// hidden or covered element is exit 7 with the reason, never a picture of whatever sits there.
//
// Shown: the element is in the document, `checkVisibility` (display, visibility, opacity, its
// ancestors' too) holds, its rect has a size and lies at least half inside the viewport.
// Not covered: `elementFromPoint` at the rect's center (clamped into the viewport) is the element,
// inside it, or, for an element that takes no pointer events (`pointer-events: none`: the HUD, a
// mark's art), one of its own ancestors or the 3D view's canvas, which sit under it: anything else
// there (a popup, a drawer, a dialog) covers it.
//
// The pure parts (the names, the crop rect, the verdict) are covered by cropLib.test.mjs.
import { awaitPicture, writePicture } from './cdp.mjs'
import { notEvidenceLine } from './markLib.mjs'

/**
 * The UI elements `ui:<name>` names (anything else after `ui:` is a CSS selector). `n` takes a
 * number (`mark:3`, the fourth); `row` a player's name (the scoreboard row whose name cell is his).
 */
export const UI_NAMES = {
  scoreboard: { selector: '.bc-sb', does: 'the scoreboard (hold Tab: key Tab)' },
  row: { selector: 'tr', row: true, does: 'row:<player>: his scoreboard row' },
  plate: { selector: 'button.bc-tl-plate', does: 'the followed player\'s plate on the transport' },
  followed: { selector: '[aria-label^="Followed player"]', does: 'the follow control ("Followed player: <name>")' },
  // `viewpoint` was the viewpoint <select>, which the viewer replaced with the follow control: an alias of `followed`.
  viewpoint: { selector: '[aria-label^="Followed player"]', does: 'an alias of followed (the viewpoint picker is gone)' },
  timeline: { selector: '.bc-scrub', does: 'the timeline (scrub bar)' },
  mark: { selector: 'button.bc-lane-mark', n: true, does: 'mark:<n>: the timeline\'s n-th event mark' },
}

/**
 * The first-person HUD elements `hud:<element>` names: the DOM ones, each with its own box
 * (`ReplayHud3d`, its `data-hud-*` attributes). The reticle, the scope and the damage arc are
 * canvases over the whole view, so a crop by their rect is the whole view: they are not named here.
 */
export const HUD_NAMES = {
  callout: { selector: '[data-hud-callout]', does: 'the place name under the motion tracker' },
  grenades: { selector: '[data-hud-grenade]', does: 'the grenade slot' },
  equipment: { selector: '[data-hud-equipment]', does: 'the equipment slot' },
  nametag: { selector: '[data-hud-name-tag]', does: 'the followed player\'s name tag' },
  pickup: { selector: '[data-hud-pickup]', does: 'the weapon pickup prompt' },
  medals: { selector: '[data-hud-medal-feed]', does: 'the medal feed' },
  killband: { selector: '[data-hud-kill-band]', does: 'the kill band' },
  combo: { selector: '[data-hud-combo-score]', does: 'the combo score' },
  // The weapon corner drawn from the game's layout record (the `it3d.weaponCornerV2` switch on):
  // empty boxes at the warped places of its parts (`WeaponCorner3d`).
  weapon: { selector: '[data-hud-weapon]', does: 'the record corner\'s held weapon icon' },
  ammo: { selector: '[data-hud-ammo]', does: 'the record corner\'s ammo digits' },
  corner: { selector: '[data-hud-corner]', does: 'the whole record weapon corner' },
}

/** hudViewReason: why the page's view (`window.__it3dPov()`, povRead.ts) shows no first-person HUD to crop; null when it does. */
export function hudViewReason(pov) {
  if (!pov) return 'this build has no window.__it3dPov; package a current build'
  if (pov.camera !== '1st' || !pov.followed) return `the HUD is the followed player's first-person view, and the view is ${pov.camera}${pov.followed ? '' : ' with nobody followed'}: run pov <gamertag> 1st first`
  return null
}

/** The padding around a crop (CSS px): the element's own border and shadow stay in the picture. */
export const CROP_PAD_PX = 4

/**
 * cropTargetOf: what `ui:<text>` (kind 'ui') or `hud:<text>` (kind 'hud') names, as
 * { selector, nth, row, label }; a bare selector for 'ui' (a CSS selector, its first match), and
 * `--crop <selector>` is kind 'ui' too. Throws on an unknown HUD name or a malformed name argument.
 */
export function cropTargetOf(kind, text) {
  const t = String(text ?? '').trim()
  if (!t) throw new Error(`${kind}: needs a name or a selector`)
  if (kind === 'hud') {
    const h = HUD_NAMES[t.toLowerCase()]
    if (!h) throw new Error(`no HUD element ${t}; have: ${Object.keys(HUD_NAMES).join(', ')} (the reticle, scope and damage arc draw over the whole view: shoot the view)`)
    return { selector: h.selector, nth: 0, row: null, label: `hud:${t}`, hud: true }
  }
  if (kind !== 'ui') throw new Error(`no crop kind ${kind}`)
  const m = /^([a-z]+)(?::(.+))?$/.exec(t)
  const named = m ? UI_NAMES[m[1]] : undefined
  if (!named) return { selector: t, nth: 0, row: null, label: `selector ${t}`, hud: false }
  if (named.n) {
    if (m[2] === undefined || !/^\d+$/.test(m[2])) throw new Error(`ui:${m[1]}:<n> takes a number: ${t}`)
    return { selector: named.selector, nth: Number(m[2]), row: null, label: `ui:${t}`, hud: false }
  }
  if (named.row) {
    if (!m[2]) throw new Error(`ui:row:<player> names a player: ${t}`)
    return { selector: named.selector, nth: 0, row: m[2], label: `ui:${t}`, hud: false }
  }
  if (m[2] !== undefined) throw new Error(`ui:${m[1]} takes nothing after it: ${t}`)
  return { selector: named.selector, nth: 0, row: null, label: `ui:${t}`, hud: false }
}

/**
 * cropReadJs: the page expression that finds the target and reads it: { count, rect, viewport,
 * visible, why, hit, covered } (CSS px), or { count: 0 }. A read; nothing on the page changes.
 */
export function cropReadJs(target) {
  return `(() => {
    const sel = ${JSON.stringify(target.selector)}
    let list
    try { list = [...document.querySelectorAll(sel)] } catch (e) { return { error: 'not a CSS selector: ' + sel } }
    const row = ${JSON.stringify(target.row)}
    if (row !== null) { const want = row.toLowerCase(); list = list.filter((tr) => [...tr.querySelectorAll('td.bc-sb-name')].some((td) => td.textContent.trim().toLowerCase() === want)) }
    const count = list.length
    const el = list[${Number(target.nth) || 0}]
    if (!el) return { count }
    const r = el.getBoundingClientRect()
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const shown = typeof el.checkVisibility === 'function' ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : el.getClientRects().length > 0
    const cx = Math.min(viewport.width - 1, Math.max(0, r.left + r.width / 2))
    const cy = Math.min(viewport.height - 1, Math.max(0, r.top + r.height / 2))
    const at = document.elementFromPoint(cx, cy)
    const passive = getComputedStyle(el).pointerEvents === 'none'
    const canvas = [...document.querySelectorAll('canvas')].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0] ?? null
    const own = !!at && (at === el || el.contains(at) || (passive && (at.contains(el) || at === canvas)))
    const name = (n) => !n ? 'nothing' : n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + (typeof n.className === 'string' && n.className.trim() ? '.' + n.className.trim().split(/\\s+/).slice(0, 2).join('.') : '') + (n.getAttribute('aria-label') ? '[aria-label=' + n.getAttribute('aria-label') + ']' : '')
    return { count, rect: { x: r.left, y: r.top, width: r.width, height: r.height }, viewport, visible: shown, covered: !own, hit: name(at), passive, tag: name(el) }
  })()`
}

/** cropRect: the read's rect padded by `pad` and clamped into the viewport (CSS px, rounded out), or null when nothing is left. */
export function cropRect(rect, viewport, pad = CROP_PAD_PX) {
  const x0 = Math.max(0, Math.floor(rect.x - pad))
  const y0 = Math.max(0, Math.floor(rect.y - pad))
  const x1 = Math.min(viewport.width, Math.ceil(rect.x + rect.width + pad))
  const y1 = Math.min(viewport.height, Math.ceil(rect.y + rect.height + pad))
  return x1 - x0 >= 1 && y1 - y0 >= 1 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null
}

/** The share of an element's area that must lie inside the viewport for a crop of it to count. */
export const CROP_MIN_INSIDE = 0.5

/** cropReasons: why the read element cannot be cropped (empty: it can): absent, hidden, sizeless, out of the viewport, covered. */
export function cropReasons(target, read) {
  if (read.error) return [read.error]
  if (!read.rect) return [read.count === 0 ? `${target.label}: nothing on the page matches ${target.selector}${target.row ? ` for ${target.row}` : ''}` : `${target.label}: #${target.nth} not found (${read.count} match)`]
  const out = []
  const r = read.rect
  if (!read.visible) out.push(`${target.label} is hidden (display, visibility or opacity)`)
  if (!(r.width >= 1 && r.height >= 1)) out.push(`${target.label} has no size (${r.width}x${r.height} px)`)
  else {
    const w = Math.max(0, Math.min(read.viewport.width, r.x + r.width) - Math.max(0, r.x))
    const h = Math.max(0, Math.min(read.viewport.height, r.y + r.height) - Math.max(0, r.y))
    const inside = (w * h) / (r.width * r.height)
    if (inside < CROP_MIN_INSIDE) out.push(`${target.label} is ${Math.round(inside * 100)}% inside the viewport (< ${CROP_MIN_INSIDE * 100}%)`)
  }
  if (out.length === 0 && read.covered) out.push(`${target.label} is covered at its center by ${read.hit}`)
  return out
}

/**
 * shootCrop: find the target, prove it shown and uncovered, wake a resting view, shoot its padded
 * rect to `out`. Returns { ok, lines, reasons }: the lines name the element, its rect and the file.
 */
export async function shootCrop({ send, evaluate }, target, out, { fs, path }) {
  const read = await evaluate(cropReadJs(target))
  if (!read) return { ok: false, lines: [], reasons: ['the page answered nothing'] }
  const reasons = cropReasons(target, read)
  const lines = []
  if (read.rect) lines.push(`${target.label}: ${read.tag} at ${Math.round(read.rect.x)},${Math.round(read.rect.y)} ${Math.round(read.rect.width)}x${Math.round(read.rect.height)} px (${target.nth + 1} of ${read.count} matching); center hit: ${read.hit}${read.passive ? ' (takes no pointer events: its ancestors and the 3D view lie under it)' : ''}`)
  if (reasons.length > 0) return { ok: false, lines, reasons }
  const clip = cropRect(read.rect, read.viewport)
  if (!clip) return { ok: false, lines, reasons: [`${target.label}: no area left inside the viewport`] }
  // A resting paused view (Replay3DView's IdleDraw) draws again before the picture is taken, and a
  // scene on its own thread has drawn the page's frame (awaitPicture).
  const pic = await awaitPicture(send)
  const m = await send('Page.captureScreenshot', { format: 'jpeg', quality: 90, clip: { ...clip, scale: 1 } })
  if (!m.result?.data) return { ok: false, lines, reasons: ['no screenshot (page busy?)'] }
  if (!pic.proven) {
    const w = writePicture(out, Buffer.from(m.result.data, 'base64'), pic, { log: () => {} })
    return { ok: false, lines, reasons: [`${pic.why}; ${notEvidenceLine(path.resolve(out), w.marked, 'the picture is marked UNPROVEN')}`] }
  }
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
  fs.writeFileSync(out, Buffer.from(m.result.data, 'base64'))
  lines.push(`crop: ${clip.width}x${clip.height} px at ${clip.x},${clip.y} -> ${path.resolve(out)}`)
  return { ok: true, lines, reasons: [] }
}
