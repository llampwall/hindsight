// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { drawOverviewSource } from '../features/match-replay/scene3d/drawThread/drawOverviewSource'
import { MINIMAP_SPAN_U } from '../features/match-replay/scene3d/minimapLogic'
import { nameLeft, OverviewMap, overviewFrame, overviewPoint, overviewScale, pickPlayer, placeNames } from './OverviewMap'

// An image of a 100 u walked area plus the minimap's room, 1024 px, centered at (10, -20).
const side = 100 + MINIMAP_SPAN_U * Math.SQRT2
const image = { px: 1024, center: [10, -20] as [number, number], side }

describe('pickPlayer', () => {
  const marks = [
    { xuid: 'a', x: 100, y: 100, nameX: 121, nameY: 100, nameW: 80 },
    { xuid: 'b', x: 120, y: 100, nameX: 141, nameY: 100, nameW: 60 },
    { xuid: 'c', x: 500, y: 500, nameX: 521, nameY: 500, nameW: 60 },
    { xuid: 'd', x: 900, y: 300, nameX: 819, nameY: 300, nameW: 60 },
  ]

  it('takes the nearest disc under the point, with some slop', () => {
    expect(pickPlayer(marks, 103, 98)).toBe('a')
    expect(pickPlayer(marks, 118, 101)).toBe('b')
    expect(pickPlayer(marks, 500, 521)).toBe('c')
  })
  it('takes a click on the name, on either side of the disc', () => {
    expect(pickPlayer(marks, 560, 505)).toBe('c')
    expect(pickPlayer(marks, 830, 305)).toBe('d')
  })
  it('takes the player whose name is clicked, though another stands nearer', () => {
    const close = [{ xuid: 'a', x: 100, y: 100, nameX: 121, nameY: 100, nameW: 80 }, { xuid: 'b', x: 103, y: 100, nameX: 124, nameY: 72, nameW: 80 }]
    expect([pickPlayer(close, 150, 100), pickPlayer(close, 150, 72)]).toEqual(['a', 'b'])
  })
  it('takes nothing off the players, and less around a smaller disc', () => {
    expect(pickPlayer(marks, 300, 300)).toBeNull()
    expect(pickPlayer(marks, 500, 540)).toBeNull()
    expect(pickPlayer(marks, 500, 521, 0.55)).toBeNull()
    expect(pickPlayer([], 0, 0)).toBeNull()
  })
})

describe('placeNames', () => {
  // A meter is about a third of a unit: a few px on the map, so the two discs all but share one place.
  const close = [{ xuid: 'a', x: 500, y: 500, nameW: 90 }, { xuid: 'b', x: 503, y: 501, nameW: 120 }]
  const clash = (players: typeof close, names: ReturnType<typeof placeNames>) => players.flatMap((p, i) => players.slice(i + 1).filter((q) => {
    const a = names.get(p.xuid)!, b = names.get(q.xuid)!
    return a.x < b.x + q.nameW && b.x < a.x + p.nameW && Math.abs(a.y - b.y) < 24
  }))

  it('puts the names of two players a meter apart on either side of them', () => {
    const names = placeNames(close, 1000, 1000, 1)
    expect(names.get('a')).toMatchObject({ x: 521, y: 500 })
    expect(names.get('b')).toMatchObject({ x: 503 - 21 - 120, y: 501 })
    expect(clash(close, names)).toEqual([])
  })
  it('leaves a player alone where he always was, and keeps eight on one spot readable, in the corner too', () => {
    expect(placeNames(close.slice(0, 1), 1000, 1000, 1).get('a')).toMatchObject({ x: 521, y: 500 })
    for (const [x, y] of [[500, 500], [970, 40]]) {
      const all = Array.from({ length: 8 }, (_, i) => ({ xuid: `p${i}`, x: x! + i, y: y!, nameW: 100 }))
      const names = placeNames(all, 1000, 1000, 1)
      expect(clash(all, names)).toEqual([])
      for (const n of names.values()) expect(n.x >= 0 && n.x + 100 <= 1000 && n.y >= 12 && n.y <= 988).toBe(true)
    }
  })
  it('a name keeps its place until there is clear room in its first one', () => {
    const at = (dx: number, was?: ReadonlyMap<string, number>) => placeNames([close[0]!, { ...close[1]!, x: 500 + dx }], 1000, 1000, 1, was).get('b')!
    // Standing to the left, his name on the right would cover the other's disc (from 487 on).
    const left = at(-50)
    expect(left.x).toBeLessThan(450)
    const was = new Map([['b', left.spot]])
    // At 344 the name on the right ends at 485: only just clear.
    expect(at(-156).spot).toBe(0)
    expect(at(-156, was).spot).toBe(left.spot)
    expect(at(-170, was).spot).toBe(0)
  })
})

describe('the map in its box', () => {
  it('crops the walked area out of the image and fits it in the box, centered', () => {
    const f = overviewFrame(image, 1920, 1080)
    expect(f.span).toBeCloseTo(100)
    expect(f.crop.side).toBeCloseTo((100 / side) * 1024)
    expect(f.crop.x).toBeCloseTo((1024 - f.crop.side) / 2)
    expect(f.box).toEqual({ x: (1920 - 1024) / 2, y: 28, side: 1024 })
  })
  it('puts north (scene -Z) up and east (+X) right', () => {
    const f = overviewFrame(image, 1920, 1080)
    expect(overviewPoint(f, 10, -20)).toEqual([960, 540])
    expect(overviewPoint(f, 60, -20)[0]).toBeCloseTo(960 + 512)
    expect(overviewPoint(f, 10, -70)[1]).toBeCloseTo(540 - 512)
  })
  it('stays inside a box of any size and shape', () => {
    for (const [w, h] of [[640, 300], [300, 900], [2560, 1300], [40, 40]]) {
      const { box } = overviewFrame(image, w, h)
      expect(box.side).toBeGreaterThan(0)
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.x + box.side).toBeLessThanOrEqual(w)
      expect(box.y + box.side).toBeLessThanOrEqual(h)
    }
    expect([overviewScale(300, 200), overviewScale(1920, 1080), overviewScale(5000, 5000)]).toEqual([0.55, 1, 1.6])
  })
  it('puts a name left of its disc where the box would cut it', () => {
    expect(nameLeft(100, 80, 1000, 1)).toBe(121)
    expect(nameLeft(950, 80, 1000, 1)).toBe(849)
    expect(nameLeft(50, 80, 100, 1)).toBe(71)
  })
})

describe('OverviewMap', () => {
  let box: [number, number]
  let frames: FrameRequestCallback[]
  const drawn = { images: vi.fn(), names: vi.fn() }
  const step = async () => {
    for (const fn of frames.splice(0)) fn(0)
    await new Promise((r) => setTimeout(r))
  }

  beforeEach(() => {
    box = [1920, 1080]
    frames = []
    drawn.images.mockClear()
    drawn.names.mockClear()
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn))
    vi.stubGlobal('cancelAnimationFrame', () => { frames = [] })
    vi.stubGlobal('ImageData', class {})
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => box[0])
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => box[1])
    const none = () => {}
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
      setTransform: none, fillRect: none, putImageData: none, drawImage: drawn.images, beginPath: none, moveTo: none, lineTo: none, closePath: none,
      fill: none, arc: none, stroke: none, strokeText: none, fillText: drawn.names, measureText: (s: string) => ({ width: s.length * 10 }),
    })) as never)
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

  function setup() {
    const scene = {
      frame: { overview: 3 },
      call: vi.fn(async (method: string) => method === 'overviewImage'
        ? { ...image, version: scene.frame.overview, pixels: new Uint8ClampedArray(4) }
        : [{ xuid: 'a1', x: 10, z: -20, heading: 0 }, { xuid: 'b1', x: 60, z: -20, heading: 90 }]),
    }
    const onPick = vi.fn()
    const view = render(<OverviewMap source={drawOverviewSource(scene as never)} colorOf={(x) => (x === 'a1' ? '#3366ff' : null)} nameOf={(x) => ({ a1: 'Alpha', b1: 'Bravo' })[x] ?? x} followed="a1" onPick={onPick} />)
    const canvas = screen.getByTestId('overview-map')
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: box[0], height: box[1], right: box[0], bottom: box[1], x: 0, y: 0, toJSON: () => ({}) })
    return { scene, onPick, view, canvas }
  }

  it('gets the map and the players from the draw thread, the followed player drawn last', async () => {
    const { scene } = setup()
    for (let i = 0; i < 4; i++) await step()
    expect(scene.call.mock.calls.filter(([m]) => m === 'overviewImage')).toHaveLength(1)
    expect(drawn.names.mock.calls.map(([name]) => name).slice(-2)).toEqual(['Bravo', 'Alpha'])
  })

  it('paints again only when something moved or the map changed', async () => {
    const { scene } = setup()
    for (let i = 0; i < 5; i++) await step()
    const before = drawn.names.mock.calls.length
    for (let i = 0; i < 3; i++) await step()
    expect(drawn.names).toHaveBeenCalledTimes(before)
    scene.frame = { overview: 4 }
    for (let i = 0; i < 3; i++) await step()
    expect(drawn.names.mock.calls.length).toBeGreaterThan(before)
  })

  it('a click on a player picks him, in the box he was drawn in; a click on the map picks nobody', async () => {
    box = [800, 500]
    const { onPick, canvas } = setup()
    for (let i = 0; i < 5; i++) await step()
    // Alpha stands at the walked area's center, so at the box's.
    fireEvent.pointerDown(canvas, { button: 0, clientX: 400, clientY: 250 })
    expect(onPick).toHaveBeenCalledExactlyOnceWith('a1')
    fireEvent.pointerDown(canvas, { button: 0, clientX: 20, clientY: 20 })
    fireEvent.pointerDown(canvas, { button: 2, clientX: 400, clientY: 250 })
    expect(onPick).toHaveBeenCalledTimes(1)
  })
})
