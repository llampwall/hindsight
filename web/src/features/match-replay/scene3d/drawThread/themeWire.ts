// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * themeWire.ts — THE PAGE'S COLORS, KEPT CURRENT ON THE DRAW THREAD.
 *
 * The page writes some of its custom properties on its root while it runs: the two team colors
 * (`useTeamColors`: a team keeps its color, so the ally's and the enemy's change places with the
 * team of the player followed), the game's HUD inks and the weapon corner's. The scene reads them as
 * tokens and `var(--name)` inks. A match opens with all of them (`readPageState`), and every later
 * change goes over as it is made: with the opening set alone, the zone and flag waypoints wore each
 * other's color for every player of the other team (2026-12-26).
 */

/** rootVars: the custom properties written on the root itself, and those of `known`, as they resolve now. */
function rootVars(known: readonly string[] = []): Record<string, string> {
  const root = document.documentElement
  const now = getComputedStyle(root)
  const names = new Set([...known, ...Array.from(root.style).filter((name) => name.startsWith('--'))])
  return Object.fromEntries([...names].map((name) => [name, now.getPropertyValue(name).trim()]))
}

/** forwardTheme sends the custom properties that change on the page's root from now on; returns the stop. */
export function forwardTheme(send: (cssVars: Record<string, string>) => void): () => void {
  let sent = rootVars()
  const watch = new MutationObserver(() => {
    const now = rootVars(Object.keys(sent))
    const changed = Object.entries(now).filter(([name, value]) => sent[name] !== value)
    sent = now
    if (changed.length > 0) send(Object.fromEntries(changed))
  })
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
  return () => watch.disconnect()
}
