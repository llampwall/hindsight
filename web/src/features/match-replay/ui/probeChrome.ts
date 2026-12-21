// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * probeChrome — the classes of the 3D view's click readouts (the surface pick line and the view
 * grip line), in one place so the load's HUD paint warm-up (`hudPaintWarm`) paints the same
 * elements a first click adds.
 */

/** The surface pick readout (a button: a click clears it). */
export const PROBE_READOUT_CLASS = 'absolute bottom-3 left-3 max-w-[90%] rounded-md border border-border bg-card/90 px-2 py-1 text-left font-mono text-xs text-foreground'

/** The view grip readout. */
export const VIEW_GRIP_CLASS = 'absolute bottom-3 right-3 select-all whitespace-pre rounded-md border border-border bg-card/90 px-2 py-1 font-mono text-xs text-foreground'
