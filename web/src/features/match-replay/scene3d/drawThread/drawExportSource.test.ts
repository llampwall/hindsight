// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it, vi } from 'vitest'

import { renderComplete } from '../../export/useReplayExport'
import { testReplayDoc } from '../../test/testDoc'
import { drawExportSource, type ExportScene } from './drawExportSource'
import type { ExportFrameWire, SceneOrder } from './exportWire'

/** A draw thread that draws numbered pictures; `pendingAt`: the pictures that still wait for a model. */
function fakeScene(pendingAt: number[] = []) {
  let drawn = 0
  let recording: SceneOrder[] | null = null
  const closed: number[] = []
  const frames: ExportFrameWire[] = []
  const scene = {
    orders: 0,
    call: vi.fn(async (method: string, wire: ExportFrameWire) => {
      if (method === 'exportWait') return false
      const n = ++drawn
      frames.push(wire)
      return { image: { n, close: () => closed.push(n) }, tags: [{ name: 'tag' + n }], marks: [], camera: { fov: n }, exposure: null, pending: pendingAt.includes(n) }
    }),
    ask: vi.fn(),
    tell: (method: string, ...args: unknown[]) => { if (recording) recording.push([method, args]); else scene.orders++ },
    record: (run: () => void) => { const kept: SceneOrder[] = []; recording = kept; run(); recording = null; return kept },
  }
  return { scene, closed, frames }
}
const doc = testReplayDoc({} as never)

describe('drawExportSource', () => {
  it('composes a frame from the picture and the tags that belong to it', async () => {
    const { scene, closed } = fakeScene()
    const source = drawExportSource(scene as unknown as ExportScene, doc)
    const paint = (frame: number) => {
      const image = source.exportFrame(frame) as unknown as { n: number }
      return [image.n, source.exportTags()[0]!.name] as never
    }
    expect(await renderComplete(paint, source, 10)).toEqual([1, 'tag1'])
    expect(await renderComplete(paint, source, 11)).toEqual([2, 'tag2'])
    expect(source.exportCamera!().fov).toBe(2)
    expect(scene.call).toHaveBeenCalledTimes(2)
    expect(closed).toEqual([1])
  })

  it('asks for the frame again once its model has loaded', async () => {
    const { scene } = fakeScene([1])
    const source = drawExportSource(scene as unknown as ExportScene, doc)
    const image = await renderComplete((f) => source.exportFrame(f), source, 10) as unknown as { n: number }
    expect(image.n).toBe(2)
    expect(scene.call).toHaveBeenCalledWith('exportWait')
  })

  it('draws a frozen film frame again when the script time moved', async () => {
    const { scene } = fakeScene()
    const source = drawExportSource(scene as unknown as ExportScene, doc)
    await renderComplete((f) => source.exportFrame(f), source, 10)
    scene.tell('setCameraScriptTime', 40)
    const image = await renderComplete((f) => source.exportFrame(f), source, 10) as unknown as { n: number }
    expect(image.n).toBe(2)
  })

  it('sends each subframe its own script time', async () => {
    const { scene, frames } = fakeScene()
    const source = drawExportSource(scene as unknown as ExportScene, doc)
    const subframes = [1, 2].map((s) => ({ frame: 10 + s / 10, render: true, center: s === 1, before: () => scene.tell('setCameraScriptTime', s) }))
    await renderComplete((f) => source.exportFrame(f, subframes), source, 10)
    expect(frames[0]!.subframes!.map((s) => s.before)).toEqual([[['setCameraScriptTime', [1]]], [['setCameraScriptTime', [2]]]])
    expect(scene.orders).toBe(0)
  })

  it('asks the red reticle with the sides of the clip\'s own player', () => {
    const { scene } = fakeScene()
    const roster = testReplayDoc({ roster: [{ xuid: 'a', team: 0 }, { xuid: 'b', team: 1 }, { xuid: 'c', team: 1 }] } as never)
    const source = drawExportSource(scene as unknown as ExportScene, roster)
    const seenFrom = (friend: string) => ({ ofXuid: (x: string | null | undefined) => x === friend })
    source.redReticle!(10, seenFrom('a') as never, null)
    source.redReticle!(10, seenFrom('b') as never, null)
    expect(scene.ask.mock.calls.map((c) => [...(c[3] as string[])].sort())).toEqual([['b', 'c'], ['a', 'c']])
  })

  it('fails the export with the draw thread\'s own error', async () => {
    const { scene } = fakeScene()
    scene.call.mockRejectedValueOnce(new Error('context lost'))
    const source = drawExportSource(scene as unknown as ExportScene, doc)
    await expect(renderComplete((f) => source.exportFrame(f), source, 10)).rejects.toThrow('context lost')
  })
})
