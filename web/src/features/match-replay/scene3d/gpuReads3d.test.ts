// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { expect, it } from 'vitest'

import { gpuReadCauses, gpuReadsIn, noteGpuRead } from './gpuReads3d'

it('keeps the calls that held the page, answers those overlapping a window, and sums them by owner and call', () => {
  noteGpuRead('cull pyramid', 'getBufferSubData', 100, 101) // too short to keep
  noteGpuRead('cull pyramid', 'getBufferSubData', 900, 1100) // started before the window
  noteGpuRead('cull pyramid', 'getBufferSubData', 1500, 1600)
  noteGpuRead('shield light', 'clientWaitSync', 1700, 1750)
  noteGpuRead('cull pyramid', 'getBufferSubData', 3000, 3400) // after it
  const list = gpuReadsIn(1000, 2000)
  expect(list.map((r) => r.at)).toEqual([900, 1500, 1700])
  expect(gpuReadCauses(list)).toEqual(['GPU readback: cull pyramid getBufferSubData 300 ms'])
})