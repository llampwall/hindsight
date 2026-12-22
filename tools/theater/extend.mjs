// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// extend.mjs — the theater tool's extension points: named lists that an optional module (the
// registry's optional moves/features.mjs) adds to at import time, and that a core move reads when
// it runs. The core moves name each point and what its items are; nothing here knows any item.
// A checkout with no such module leaves every list empty, and each point then does exactly what
// the core move does alone.
//
// registry.mjs imports moves/features.mjs (when it is there) before any move runs, so every
// `extend` call has happened by the time a move or the drill reads its point.
//
// The points (each one's reader says what an item is):
//   drill.layer.switches   layer names the `layer` drill round-trips by name besides its own
//                          (moves/layers.mjs SWITCH_LAYERS: in-memory page switches)
//   drill.look.steps       async (ctx, at, { zeroOr }) => [[label, { code, last }], ...]: more
//                          steps for the `look` drill's area round (moves/lookMove.mjs areaSteps)
//   page.routes            { name, hash: RegExp, idKey?, match? }: a page route App.tsx's parseHash
//                          knows besides the core ones (stateLib.mjs routeOfHash)
//   id.lists               { key, what, path, ids(body), complete? }: another list of ids a move's
//                          usage may start with (idLib.mjs)

const POINTS = new Map()

/** Adds <items> to the extension point <point>; returns how many it now holds. */
export function extend(point, ...items) {
  if (typeof point !== 'string' || !point) throw new Error('extend: a point name is needed')
  const list = POINTS.get(point) ?? []
  list.push(...items)
  POINTS.set(point, list)
  return list.length
}

/** The items added to <point>, in the order they were added (a copy; [] when none). */
export function extensionsOf(point) {
  return [...(POINTS.get(point) ?? [])]
}

/** Empties <point> (for tests). */
export function clearExtensions(point) {
  POINTS.delete(point)
}
