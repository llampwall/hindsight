// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** onDrawThread.ts — whether this code runs on the draw thread (`drawWorker`), set by its first import (`workerPage`). */

const HERE = globalThis as { __it3dOnDrawThread?: boolean }

export function onDrawThread(): boolean {
  return HERE.__it3dOnDrawThread === true
}

export function markDrawThread(): void {
  HERE.__it3dOnDrawThread = true
}
