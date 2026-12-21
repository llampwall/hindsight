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

/** paintKindOf: an element's kind; see the file's comment. */
export function paintKindOf(e: Element): string {
  for (const a of e.getAttributeNames()) if (a.startsWith('data-hud-')) return a.slice(5)
  const cls = typeof e.className === 'string' ? e.className.split(' ')[0] : ''
  return cls ? `${e.tagName.toLowerCase()}.${cls}` : e.tagName.toLowerCase()
}

/** namedKind: a kind the unwarmed list can name (it has a class or a data-hud attribute). */
export const namedKind = (kind: string) => kind.includes('.') || kind.startsWith('hud-')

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
