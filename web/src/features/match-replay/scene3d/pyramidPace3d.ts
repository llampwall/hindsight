// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * pyramidPace3d.ts — the depth pyramid's read pacing experiment (docs/FRAME-RATE.md, Round 6 step 2), a
 * diagnostic only, off by default.
 *
 * The question: does `getBufferSubData`, the blocking read of the pyramid's answer after its fence passed,
 * cost the frame its pacing, with the GPU work and the visibility held the same? A plain A/B (read against
 * no read) changes what is drawn, since the answer is what hides units; `mapCullState.frozen` skips the whole
 * pipeline. So the knob `__it3dPerfToggles.pyramidPace`:
 *
 *  - 'off' (default): today's path.
 *  - 'record': today's path, and each frame's flags (`cullUnits.visible`, after the answer) are kept by
 *    integer film frame (`paceMasks`). Run one reference window with it.
 *  - 'read' and 'skip' (the two arms): the pyramid, the test, the PBO `readPixels` issue and the fence run
 *    as always; at a passed fence 'read' calls `getBufferSubData` and discards the answer, 'skip' does not
 *    call it. Neither applies an answer: each frame shows the recorded flags of its film frame (or the
 *    nearest of the `PACE_REACH` frames before it), so both arms draw the same units.
 *
 * `window.__it3dPyramidPace`: `stats()` (masks kept, frames replayed, misses) and `clear()`.
 */

export type PyramidPace = 'off' | 'record' | 'read' | 'skip'

/** Film frames back a replay looks for a recorded mask when its own frame has none. */
export const PACE_REACH = 3

const PACES: readonly PyramidPace[] = ['off', 'record', 'read', 'skip']

/** pyramidPaceNow: the console's `pyramidPace` knob now (read at each pyramid frame), 'off' when unset or malformed. */
export function pyramidPaceNow(): PyramidPace {
  if (typeof window === 'undefined') return 'off'
  const v = (window.__it3dPerfToggles as { pyramidPace?: unknown } | undefined)?.pyramidPace
  return PACES.includes(v as PyramidPace) ? (v as PyramidPace) : 'off'
}

/**
 * Where the pyramid's answer is read (`__it3dPerfToggles.pyramidLand`, Round 6, docs/FRAME-RATE.md section 14). Chromium's
 * `getBufferSubData` answers only after every command queued before it; on a heavy view the read inside the frame's step
 * (after the frame's shadow pass and uploads are queued) cost 10 to 14 ms on the frames that read.
 *  - 'mid': polled and read inside the frame's step (`MapCullPyramid.frame`), as before 2026-12-21. Behind the frame's own
 *    draws, the read waited out every first draw's D3D build queued before it: 1.0 s and 0.6 s of the 2.9 s and 1.9 s
 *    first-play freezes on Live Fire (round 6, the freeze records' JS stacks: fetch < frame < render).
 *  - 'start': polled and read at the frame's start (`MapCullPyramid.land`, beside `landShieldReadbacks`), before any of
 *    the frame's GL work is queued.
 *  - 'thread' (default since 2026-12-24): the answer goes to another thread as a picture and comes back as bytes
 *    (`cullAnswer3d`); this thread never waits. Without it (an old browser, or it broke) 'latch' is what runs.
 *  - 'latch' (default 2026-12-21 to 2026-12-24): polled at the frame's start; a fence first seen passed is read at the next
 *    frame's start (the shield readback's rule, `readbackMayRead`): one frame more latency, and nothing of the frame
 *    queued ahead of the read.
 * The answer is applied in the frame's step in every mode.
 */
export type PyramidLand = 'mid' | 'start' | 'latch' | 'thread'

const LANDS: readonly PyramidLand[] = ['mid', 'start', 'latch', 'thread']

/** pyramidLandNow: the console's `pyramidLand` knob now, 'thread' when unset or malformed. */
export function pyramidLandNow(): PyramidLand {
  if (typeof window === 'undefined') return 'thread'
  const v = (window.__it3dPerfToggles as { pyramidLand?: unknown } | undefined)?.pyramidLand
  return LANDS.includes(v as PyramidLand) ? (v as PyramidLand) : 'thread'
}

/** The most frames `pyramidEvery` may space the tests. */
export const PYRAMID_EVERY_MAX = 8

/**
 * pyramidEveryNow: the console's `pyramidEvery` knob (Round 6, docs/FRAME-RATE.md section 14): a new pyramid test
 * starts at most once every this many frames, so the answer's read (`getBufferSubData`, a round trip that waits behind
 * the GPU process's queue wherever the frame issues it) runs that much less often. 1 (unset, default) is today's
 * path: a test whenever no answer is in flight. Whole numbers 1 to `PYRAMID_EVERY_MAX`; anything else is 1.
 */
export function pyramidEveryNow(): number {
  if (typeof window === 'undefined') return 1
  const v = (window.__it3dPerfToggles as { pyramidEvery?: unknown } | undefined)?.pyramidEvery
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= PYRAMID_EVERY_MAX ? v : 1
}

/**
 * pyramidBlitGateNow: the console's `pyramidBlitGate` knob (Round 6, docs/FRAME-RATE.md section 14), on unless
 * set to false: the prepass depth is copied only on a frame that can start a test, the only frames that read the
 * copy (Codex: on the heavy view an answer is in flight about two frames in three, and each of those copied
 * the full depth for nothing).
 */
export function pyramidBlitGateNow(): boolean {
  if (typeof window === 'undefined') return true
  return (window.__it3dPerfToggles as { pyramidBlitGate?: unknown } | undefined)?.pyramidBlitGate !== false
}

/** The recorded flags by integer film frame, for the map's units at the time (cleared on `clear`). */
export const paceMasks = new Map<number, Uint8Array>()

export const paceStats = { replayed: 0, misses: 0, sizeMisses: 0 }

/** recordMask: keep `visible`'s first `units` flags for film frame `film` (a copy). */
export function recordMask(masks: Map<number, Uint8Array>, film: number, visible: Uint8Array, units: number): void {
  masks.set(Math.floor(film), visible.slice(0, units))
}

/**
 * pickMask: the recorded flags for `film`, or for the nearest of the `PACE_REACH` film frames before it;
 * null when none is kept, or the one found was kept for a different unit count.
 */
export function pickMask(masks: ReadonlyMap<number, Uint8Array>, film: number, units: number): { mask: Uint8Array | null; sizeMiss: boolean } {
  const k = Math.floor(film)
  for (let d = 0; d <= PACE_REACH; d++) {
    const m = masks.get(k - d)
    if (m) return m.length === units ? { mask: m, sizeMiss: false } : { mask: null, sizeMiss: true }
  }
  return { mask: null, sizeMiss: false }
}

/** applyMask: set every unit whose flag differs from `mask` (through `setVisible`, which bumps the version on a change only). */
export function applyMask(mask: Uint8Array, visible: Uint8Array, setVisible: (u: number, on: boolean) => void): void {
  for (let u = 0; u < mask.length; u++) if (visible[u] !== mask[u]) setVisible(u, mask[u] === 1)
}

declare global {
  interface Window {
    __it3dPyramidPace?: { stats: () => { masks: number; replayed: number; misses: number; sizeMisses: number }; clear: () => string }
  }
}

/** installPyramidPace: `window.__it3dPyramidPace` (once per page). */
export function installPyramidPace(): void {
  if (typeof window === 'undefined' || window.__it3dPyramidPace) return
  window.__it3dPyramidPace = {
    stats: () => ({ masks: paceMasks.size, ...paceStats }),
    clear: () => {
      paceMasks.clear()
      paceStats.replayed = 0
      paceStats.misses = 0
      paceStats.sizeMisses = 0
      return 'cleared'
    },
  }
}
