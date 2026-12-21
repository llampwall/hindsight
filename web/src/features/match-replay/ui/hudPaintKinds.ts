// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * hudPaintKinds.ts — WHAT KIND A PAINTED PAGE ELEMENT IS, AND WHICH KINDS THE LOAD PAINTED.
 *
 * A kind (`paintKindOf`) is the element's first `data-hud-*` attribute (without `data-`), else
 * `tag.firstClass` (the freeze watch's key), else its bare tag. The load's warm-up notes every
 * element of every sample it paints (`noteWarmed`, `hudPaintWarm`); the freeze watch names the
 * added elements whose named kind (one with a class or a data-hud attribute: a bare tag says
 * nothing stable) was never warmed (`unwarmedKinds`). No React here, so the watch stays light.
 */

/** ownKindOf: the element's own kind (its data-hud attribute, else tag.firstClass, else its bare tag). */
function ownKindOf(e: Element): string {
  for (const a of e.getAttributeNames()) if (a.startsWith('data-hud-')) return a.slice(5)
  // An SVG element's className is an SVGAnimatedString: its class attribute is read instead.
  const cls = (e.getAttribute('class') ?? '').trim().split(/\s+/)[0] ?? ''
  return cls ? `${e.tagName.toLowerCase()}.${cls}` : e.tagName.toLowerCase()
}

/**
 * paintKindOf: an element's kind; see the file's comment. A bare tag is named by its nearest
 * ancestor with a kind of its own, as `svg<div.bc-tl-row` (an svg inside a lane row), so an added
 * bare element is never anonymous in the freeze record (a lone svg froze 370 ms at Live Fire 2:19,
 * 2026-12-21, with nothing to name it by). A bare tag with no such ancestor stays bare.
 */
export function paintKindOf(e: Element): string {
  const own = ownKindOf(e)
  if (namedOwn(own)) return own
  for (let p = e.parentElement; p; p = p.parentElement) {
    const up = ownKindOf(p)
    if (namedOwn(up)) return `${own}<${up}`
  }
  return own
}

const namedOwn = (kind: string) => kind.includes('.') || kind.startsWith('hud-')

/** namedKind: a kind the unwarmed list can name (a class, a data-hud attribute, or a named ancestor). */
export const namedKind = (kind: string) => namedOwn(kind) || kind.includes('<')

/**
 * The world labels' kinds (`labelRenderer3d`): a label's root is appended to the bare label layer
 * at its first visible frame, so without its own attribute every one was named `div<div.absolute`
 * (the renderer's host). Each layer marks its label roots, and its warm samples, with its own.
 */
export const LABEL_KIND = {
  navpoint: 'data-hud-navpoint',
  ping: 'data-hud-ping',
  teamMark: 'data-hud-team-mark',
  padNavpoint: 'data-hud-pad-navpoint',
} as const

/** markLabelKind: `el` carries the world label kind `kind` (`LABEL_KIND`); returns `el`. */
export function markLabelKind<E extends Element>(el: E, kind: keyof typeof LABEL_KIND): E {
  el.setAttribute(LABEL_KIND[kind], '')
  return el
}

const warmed = new Set<string>()

/** noteWarmed: every element of `roots` (roots included) counts as warmed from now on. */
export function noteWarmed(roots: Iterable<Element>): void {
  for (const r of roots) {
    warmed.add(paintKindOf(r))
    for (const d of r.querySelectorAll('*')) warmed.add(paintKindOf(d))
  }
}

/** unwarmedKinds: the named kinds among `kinds` that no warm-up sample painted, each once, in order. */
export function unwarmedKinds(kinds: Iterable<string>): string[] {
  return [...new Set([...kinds].filter((k) => namedKind(k) && !warmed.has(k)))]
}

/** resetWarmedForTests: forget what was warmed. */
export function resetWarmedForTests(): void {
  warmed.clear()
}
