// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * gpuReads3d.ts — HOW LONG THE PAGE'S GPU READBACKS HELD THE MAIN THREAD, by owner and GL call.
 *
 * A readback's poll and its copy out of the pixel buffer are where the page meets the GPU process: the copy
 * answers only after the commands queued before it, so a busy GPU process shows up as a long call here, whatever
 * kept it busy. The freeze watch (`freezeWatch3d`) puts the calls that ran inside a freeze in its record. A call
 * under `GPU_READ_MIN_MS` is not kept.
 */
export const GPU_READ_MIN_MS = 5
const KEPT = 200

export interface GpuRead {
  /** performance.now() at the call. */
  at: number
  ms: number
  owner: string
  /** The GL call. */
  call: string
}

const reads: GpuRead[] = []

/** noteGpuRead: `call`, made for `owner`, ran from `from` to `to` (performance.now()). */
export function noteGpuRead(owner: string, call: string, from: number, to: number): void {
  const ms = to - from
  if (!(ms >= GPU_READ_MIN_MS)) return
  reads.push({ at: from, ms, owner, call })
  if (reads.length > KEPT) reads.shift()
}

/** gpuReadsIn: the calls that overlap [from, to]. */
export function gpuReadsIn(from: number, to: number): GpuRead[] {
  return reads.filter((r) => r.at < to && r.at + r.ms > from)
}

/** gpuReadCauses: one line for each owner and call that held `minMs` or more in all, longest first. */
export function gpuReadCauses(list: readonly GpuRead[], minMs = 100): string[] {
  const sums = new Map<string, number>()
  for (const r of list) sums.set(`${r.owner} ${r.call}`, (sums.get(`${r.owner} ${r.call}`) ?? 0) + r.ms)
  return [...sums].filter(([, ms]) => ms >= minMs).sort((a, b) => b[1] - a[1]).map(([k, ms]) => `GPU readback: ${k} ${Math.round(ms)} ms`)
}