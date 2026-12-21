// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * introChrome — the classes of what the match view shows while the map intro plays (the fade's
 * black layer and the Skip intro button), in one place so the load's HUD paint warm-up
 * (`hudPaintWarm`) paints the same elements the intro adds right after ready.
 */

/** The intro's fade layer (its opacity is driven by the intro). */
export const INTRO_BLACK_CLASS = 'pointer-events-none absolute inset-0 bg-black'

/** The Skip intro button. */
export const SKIP_INTRO_CLASS = 'absolute bottom-4 right-4 rounded-md border border-border bg-card/80 px-3 py-1.5 text-xs font-medium text-foreground hover:bg-card'
