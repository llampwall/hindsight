// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// exportStall.mjs: when `autoexport` stops waiting, and when it also closes the app.
//
// 2026-12-24, 5:41 PM: an export sat at "rendering 0/391" for over three and a half minutes, then the
// graphics driver stopped answering and Jordan's desktop froze until the app was gone. The run had
// `--stall 1200`, and a stall only ended the waiting: the app went on. First frames had taken 3 to 67 s
// in the exports before it. So a rendering that stands still has a limit of its own, whatever `--stall`
// allows the load, and passing it closes the app that is rendering.

/** Seconds a rendering may stand still (`--render-stall`). */
export const RENDER_STALL_S = 150

/**
 * exportStall: null to go on waiting, else what to do: `close` the app too, or only stop. `status` is the
 * export pill's last known state, `stillMs` how long nothing has changed.
 */
export function exportStall({ status, stillMs, stallS, renderStallS = RENDER_STALL_S }) {
  if (status === 'rendering' && stillMs > renderStallS * 1000) return { close: true, afterS: renderStallS }
  return stillMs > stallS * 1000 ? { close: false, afterS: stallS } : null
}
