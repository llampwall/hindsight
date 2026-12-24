// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const served = vi.hoisted(() => ({ part: { nodes: [] } as object | null }))

vi.mock('../model/reticleScreens', () => ({ hudScreenPart: () => served.part, servedBitmapSize: () => [4, 4] }))
vi.mock('../model/shieldScreen', () => ({ screenLightQuads: () => [{ bitmap: 'b', geo: 'g' }, { bitmap: 'b', geo: 'g' }] }))
vi.mock('./slotBackdropPaint', () => ({ bitmapPixels: () => ({ w: 1, h: 1, data: new Uint8ClampedArray(4) }) }))
vi.mock('./reticleImages', () => ({ ensureReticleImages: () => Promise.resolve() }))
vi.mock('./hudWarpPaint', () => ({ CPU_2D: { willReadFrequently: true }, paintWarpedCpu: vi.fn() }))
vi.mock('./hudWarpGpu', () => ({ paintWarpedGpu: vi.fn(() => true), hudWarpGpuInfo: vi.fn() }))
vi.mock('../model/hudWires', async (importOriginal) => ({ ...(await importOriginal<object>()), rasterizeWires: vi.fn(() => 1) }))

import { setServedHudWarps } from '../model/hudWarp'
import { SERVED_HUD_WARPS } from '../model/hudWarp.testdata'
import { HUD_WIRES_GROUPS, rasterizeWires } from '../model/hudWires'
import { paintWarpedGpu } from './hudWarpGpu'
import { paintWarpedCpu } from './hudWarpPaint'
import { hudWiresCanvas, hudWiresKey, prepareHudWires, resetHudWiresForTests } from './hudWiresPaint'

/** Two quads per wire group (the stand-in `screenLightQuads`), each rastered once. */
const QUADS = HUD_WIRES_GROUPS.length * 2
const MESHES = { g: { positions: [], uvs: [], indices: [] } }
let getContext: typeof HTMLCanvasElement.prototype.getContext
/** The options each stand-in 2D context was asked with, by canvas. */
const contextOptions: { canvas: HTMLCanvasElement; options: unknown }[] = []

beforeEach(() => {
  served.part = { nodes: [] }
  setServedHudWarps(SERVED_HUD_WARPS)
  resetHudWiresForTests(MESHES)
  vi.mocked(rasterizeWires).mockClear()
  vi.mocked(paintWarpedGpu).mockClear()
  vi.mocked(paintWarpedGpu).mockImplementation(() => true)
  vi.mocked(paintWarpedCpu).mockClear()
  contextOptions.length = 0
  getContext = HTMLCanvasElement.prototype.getContext
  // jsdom has no 2D context: a stand-in that takes the flat raster's pixels.
  HTMLCanvasElement.prototype.getContext = (function (this: HTMLCanvasElement, _kind: string, options?: unknown) {
    contextOptions.push({ canvas: this, options })
    return {
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: () => {},
    }
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext
})
afterEach(() => { HTMLCanvasElement.prototype.getContext = getContext; setServedHudWarps(null) })

it('the key names the view size and the device pixel ratio', () => {
  expect(hudWiresKey(1280, 720, 1)).toBe('1280x720@1')
  expect(new Set([hudWiresKey(1280, 720, 1), hudWiresKey(720, 1280, 1), hudWiresKey(1280, 720, 2)]).size).toBe(3)
})

it('the canvas is built at load and the first show takes it, never rastering', async () => {
  expect(hudWiresCanvas(1280, 720, 1)).toBeNull()
  const [a, again] = await Promise.all([prepareHudWires(1280, 720, 1), prepareHudWires(1280, 720, 1)])
  expect(a).not.toBeNull()
  expect(again).toBe(a)
  expect(a!.width).toBe(1280)
  expect(a!.height).toBe(720)
  // Quad by quad, once.
  expect(rasterizeWires).toHaveBeenCalledTimes(QUADS)
  expect(hudWiresCanvas(1280, 720, 1)).toBe(a)
  expect(rasterizeWires).toHaveBeenCalledTimes(QUADS)
  expect(paintWarpedGpu).toHaveBeenCalledTimes(1)
})

it('a new size warps again from the kept raster, and the old size keeps its canvas', async () => {
  const a = await prepareHudWires(1280, 720, 1)
  const b = await prepareHudWires(1920, 1080, 1.5)
  expect(b).not.toBe(a)
  expect(b!.width).toBe(2880)
  expect(rasterizeWires).toHaveBeenCalledTimes(QUADS)
  expect(paintWarpedGpu).toHaveBeenCalledTimes(2)
  expect(hudWiresCanvas(1280, 720, 1)).toBe(a)
  expect(hudWiresCanvas(1920, 1080, 1.5)).toBe(b)
})

it('a set that serves no wires gives null, without rejecting', async () => {
  served.part = null
  await expect(prepareHudWires(1280, 720, 1)).resolves.toBeNull()
  await expect(prepareHudWires(0, 720, 1)).resolves.toBeNull()
  expect(hudWiresCanvas(1280, 720, 1)).toBeNull()
})

it('without the served warp (an old HUD set) no canvas is made, and a later call makes it', async () => {
  setServedHudWarps(null)
  await expect(prepareHudWires(1280, 720, 1)).resolves.toBeNull()
  expect(paintWarpedGpu).not.toHaveBeenCalled()
  expect(hudWiresCanvas(1280, 720, 1)).toBeNull()
  setServedHudWarps(SERVED_HUD_WARPS)
  const a = await prepareHudWires(1280, 720, 1)
  expect(a).not.toBeNull()
  expect(vi.mocked(paintWarpedGpu).mock.calls[0]![3]).toMatchObject({ name: 'e2d732b0' })
})

it('the kept canvas is a CPU one and takes the GPU warp read back at once', async () => {
  // On a second PC the kept GPU canvas, filled by drawImage from the warp context's shared drawing
  // buffer, later held 96% (0, 255, 0, 60) where the same flat warped again was right: the copy took
  // the buffer after the context moved on. The canvas must hold this warp's own pixels.
  const a = await prepareHudWires(1399.109375, 787, 1)
  expect(a).not.toBeNull()
  expect(contextOptions.find((c) => c.canvas === a)?.options).toEqual({ willReadFrequently: true })
  expect(paintWarpedGpu).toHaveBeenCalledTimes(1)
  expect(vi.mocked(paintWarpedGpu).mock.calls[0][9]).toBe(true)
  expect(paintWarpedCpu).not.toHaveBeenCalled()
})

it('without WebGL the kept canvas is warped on the CPU', async () => {
  vi.mocked(paintWarpedGpu).mockImplementation(() => false)
  const a = await prepareHudWires(1280, 720, 1)
  expect(a).not.toBeNull()
  expect(paintWarpedCpu).toHaveBeenCalledTimes(1)
})
