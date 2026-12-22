// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** onDrawThread.ts — whether this code runs on the draw thread (`drawWorker`), set by its first import (`workerPage`). */

const HERE = globalThis as { __it3dOnDrawThread?: boolean }

export function onDrawThread(): boolean {
  return HERE.__it3dOnDrawThread === true
}

export function markDrawThread(): void {
  HERE.__it3dOnDrawThread = true
}

/** The page's chrome over the canvas (`chromeInsets`), which the page reads and sends. */
let pageInsets = { top: 0, bottom: 0 }
export const setPageInsets = (insets: { top: number; bottom: number }): void => { pageInsets = insets }
export const sentPageInsets = (): { top: number; bottom: number } => pageInsets

/** The warm-up's label samples go to the page at once: it draws them under the loading page, before any frame. */
let sendLabels = (): void => {}
export const setLabelSender = (send: () => void): void => { sendLabels = send }
export const sendWarmLabels = (): void => sendLabels()
