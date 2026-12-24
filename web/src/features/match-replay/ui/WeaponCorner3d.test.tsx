// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// @vitest-environment jsdom
import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const backdrop = vi.hoisted(() => ({ cover: null as HTMLCanvasElement | null, light: null as HTMLCanvasElement | null }))
vi.mock('./weaponCornerPaint', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  paintWeaponCorner: vi.fn(() => ({ box: null, skipped: [] })),
  paintCornerBackdrop: vi.fn(() => {
    backdrop.cover = document.createElement('canvas')
    backdrop.light = document.createElement('canvas')
    return { cover: backdrop.cover, light: backdrop.light, box: { x: 0, y: 0, w: 10, h: 10 } }
  }),
}))
vi.mock('./slotBackdropPaint', async (importOriginal) => ({ ...(await importOriginal<object>()), servedSlotLayers: vi.fn(() => []) }))

import { HUD_WARP_MODE } from '../model/hudWarp.testdata'
import type { CornerHudReading, CornerStateInputs } from '../model/weaponCornerState'
import { cornerLayout } from '../model/weaponCornerState.fixture'
import { WEAPON_CORNER_V2_KEY, WeaponCorner3d, weaponCornerV2On, type CornerScene } from './WeaponCorner3d'
import { paintCornerBackdrop, paintWeaponCorner } from './weaponCornerPaint'

const layout = cornerLayout()
const inputs: CornerStateInputs = { spriteOf: (id) => (id === 'w1' ? 2 : 5), magazineSize: 36, hudOpacity: 100 }
const reading = (over: Partial<CornerHudReading> = {}): CornerHudReading => ({
  weaponId: 'w1', ammo: { mag: 15, res: 45 }, grenade: { rank: 0, name: 'Frag', count: 2, markers: [] }, equipment: null, away: null, nameTag: null, ...over,
})

let viewW = 1920
const draws = vi.fn()
const paints = () => vi.mocked(paintWeaponCorner).mock.calls.map((c) => c[8]?.layers?.[0])

beforeEach(() => {
  viewW = 1920
  draws.mockClear()
  vi.mocked(paintWeaponCorner).mockClear()
  vi.mocked(paintCornerBackdrop).mockClear()
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => viewW)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => 1080)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({ setTransform() {}, clearRect() {}, drawImage: draws, save() {}, restore() {} })) as never)
})
afterEach(() => vi.restoreAllMocks())

function mount(r: CornerHudReading | null) {
  const scene: CornerScene = { hudLight: vi.fn() }
  const ref = { current: scene }
  const view = render(<WeaponCorner3d reading={r} inputs={inputs} hudAlpha={1} sceneRef={ref} layout={layout} warp={() => HUD_WARP_MODE} />)
  return { ...view, scene, ref, again: (next: CornerHudReading | null) => view.rerender(<WeaponCorner3d reading={next} inputs={inputs} hudAlpha={1} sceneRef={ref} layout={layout} warp={() => HUD_WARP_MODE} />) }
}

describe('WeaponCorner3d', () => {
  it('paints each layer once with its light, hides both canvases, and lays one composed cover and light', () => {
    const { container, scene } = mount(reading())
    expect(paints()).toEqual(['static', 'live'])
    // Each layer's additive light goes to its own canvas (never added into the transparent layer), at alpha 1.
    for (const c of vi.mocked(paintWeaponCorner).mock.calls) {
      expect(c[8]?.light).toBeTruthy()
      expect(c[8]?.alpha).toBe(1)
    }
    const canvases = container.querySelectorAll('canvas')
    expect(canvases).toHaveLength(2)
    for (const c of canvases) {
      expect(c.style.width).not.toBe('')
      expect(c.style.visibility).toBe('hidden')
    }
    expect(paintCornerBackdrop).toHaveBeenCalledTimes(1)
    expect(scene.hudLight).toHaveBeenCalledTimes(1)
    const [slot, light, over, gain, cover] = vi.mocked(scene.hudLight).mock.calls[0]
    expect(slot).toBe('corner')
    expect(light).toBeInstanceOf(HTMLCanvasElement)
    expect(cover).toBeInstanceOf(HTMLCanvasElement)
    expect(light).not.toBe(cover)
    expect(over).toBe(container.querySelector('[data-weapon-corner-layer="static"]'))
    expect(gain).toBe(1)
    // The cover is the backdrop's, then the static and live layers; the light the backdrop's and both layers'.
    const drawn = draws.mock.calls.map((c) => c[0])
    expect(drawn).toContain(backdrop.cover)
    expect(drawn).toContain(backdrop.light)
    for (const c of canvases) expect(drawn).toContain(c)
  })

  it('a magazine change repaints the live layer only, and lays the slot again', () => {
    const { again, scene } = mount(reading())
    vi.mocked(paintWeaponCorner).mockClear()
    again(reading({ ammo: { mag: 14, res: 45 } }))
    expect(paints()).toEqual(['live'])
    expect(paintCornerBackdrop).toHaveBeenCalledTimes(1)
    expect(scene.hudLight).toHaveBeenCalledTimes(2)
  })

  it('the same reading again repaints nothing', () => {
    const { again } = mount(reading())
    vi.mocked(paintWeaponCorner).mockClear()
    again(reading())
    expect(paints()).toEqual([])
  })

  it('a weapon swap repaints the static layer', () => {
    const { again } = mount(reading())
    vi.mocked(paintWeaponCorner).mockClear()
    again(reading({ weaponId: 'w2' }))
    expect(paints()).toContain('static')
  })

  it('a swap between two carried weapons repaints the static layer with the new held and stowed sprites on the same reading as the digits', () => {
    const { again, scene } = mount(reading({ weaponId: 'w1', heldSlot: 1, away: { id: 'w2', weaponSlot: 0 }, ammo: { mag: 36, res: 87 } }))
    vi.mocked(paintWeaponCorner).mockClear()
    again(reading({ weaponId: 'w2', heldSlot: 0, away: { id: 'w1', weaponSlot: 1 }, ammo: { mag: 9, res: 45 } }))
    const calls = vi.mocked(paintWeaponCorner).mock.calls
    expect(calls.map((c) => c[8]?.layers?.[0])).toEqual(['static', 'live'])
    for (const c of calls) {
      expect(c[2].held).toEqual({ sprite: 5 })
      expect(c[2].stowed).toEqual({ sprite: 2 })
      expect(c[2].slot).toBe('a+b')
      expect(c[2].ammo).toEqual({ magazine: '9', reserve: '45' })
    }
    expect(scene.hudLight).toHaveBeenCalledTimes(2)
  })

  it('clears its light when it unmounts (free camera and the top view drop the corner)', () => {
    const { unmount, scene } = mount(reading())
    unmount()
    expect(vi.mocked(scene.hudLight).mock.calls.at(-1)).toEqual(['corner', null, null, 0])
  })

  it('a resize repaints both layers and lays the backdrop again', () => {
    const { again, scene } = mount(reading())
    vi.mocked(paintWeaponCorner).mockClear()
    viewW = 1280
    again(reading())
    expect(paints()).toEqual(['static', 'live'])
    expect(scene.hudLight).toHaveBeenCalledTimes(2)
  })

  it('a pickup into the empty equipment slot lays the backdrop again', () => {
    const { again, scene } = mount(reading())
    again(reading({ equipment: { rank: 3, uses: 1 } as CornerHudReading['equipment'] }))
    expect(scene.hudLight).toHaveBeenCalledTimes(2)
  })

  it('draws nothing and clears the backdrop without a reading', () => {
    const { again, scene } = mount(reading())
    vi.mocked(paintWeaponCorner).mockClear()
    again(null)
    expect(paints()).toEqual([])
    expect(vi.mocked(scene.hudLight).mock.calls.at(-1)).toEqual(['corner', null, null, 0])
  })

  it('carries the theater boxes (weapon, ammo, corner)', () => {
    const { container } = mount(reading())
    for (const sel of ['[data-hud-weapon]', '[data-hud-ammo]', '[data-hud-corner]']) {
      const el = container.querySelector<HTMLElement>(sel)
      expect(el, sel).not.toBeNull()
      expect(el!.style.display, sel).toBe('block')
      expect(parseFloat(el!.style.width), sel).toBeGreaterThan(0)
    }
  })
})

describe('the switch', () => {
  afterEach(() => localStorage.removeItem(WEAPON_CORNER_V2_KEY))
  it('is off unless it3d.weaponCornerV2 is "1"', () => {
    expect(weaponCornerV2On()).toBe(false)
    localStorage.setItem(WEAPON_CORNER_V2_KEY, 'true')
    expect(weaponCornerV2On()).toBe(false)
    localStorage.setItem(WEAPON_CORNER_V2_KEY, '1')
    expect(weaponCornerV2On()).toBe(true)
  })
})
