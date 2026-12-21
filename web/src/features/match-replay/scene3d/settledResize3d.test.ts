// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { bufferPixels, resolutionPixelRatio, screenPixelRatio, SettledResize, sizeComposerToBuffer, type ResizeTimers } from './settledResize3d'

function fakeTimers() {
  let next = 1
  const live = new Map<number, () => void>()
  const timers: ResizeTimers = {
    set: (fn) => { const id = next++; live.set(id, fn); return id },
    clear: (h) => { live.delete(h as number) },
  }
  const fire = () => { const fns = [...live.values()]; live.clear(); for (const f of fns) f() }
  return { timers, fire, pending: () => live.size }
}

function harness() {
  const t = fakeTimers()
  const previews: string[] = []
  const applies: string[] = []
  const s = new SettledResize((w, h) => previews.push(`${w}x${h}`), (w, h) => applies.push(`${w}x${h}`), 150, t.timers)
  return { s, t, previews, applies }
}

describe('SettledResize', () => {
  it('applies the first size at once', () => {
    const { s, applies, previews } = harness()
    s.request(800, 450)
    expect(applies).toEqual(['800x450'])
    expect(previews).toEqual([])
  })

  it('previews every later size but reallocates once, for the last, after it settles', () => {
    const { s, t, applies, previews } = harness()
    s.request(800, 450)
    s.request(900, 500)
    s.request(1000, 560)
    s.request(1200, 675)
    expect(previews).toEqual(['900x500', '1000x560', '1200x675'])
    expect(applies).toEqual(['800x450'])
    expect(t.pending()).toBe(1)
    t.fire()
    expect(applies).toEqual(['800x450', '1200x675'])
  })

  it('ignores empty sizes and drops a pending size on cancel', () => {
    const { s, t, applies } = harness()
    s.request(0, 450)
    expect(applies).toEqual([])
    s.request(800, 450)
    s.request(900, 500)
    s.cancel()
    t.fire()
    expect(applies).toEqual(['800x450'])
  })
})

describe('screenPixelRatio', () => {
  it('follows the monitor the window is on, capped at 2, unless the knob sets it', () => {
    expect(screenPixelRatio(null, 1.5)).toBe(1.5)
    expect(screenPixelRatio(null, 1)).toBe(1)
    expect(screenPixelRatio(null, 3)).toBe(2)
    expect(screenPixelRatio(null, 0)).toBe(1)
    expect(screenPixelRatio(0.5, 1.5)).toBe(0.5)
  })
})

describe('resolutionPixelRatio', () => {
  it('leaves the ratio as is when native (no cap) or the CSS size is not known yet', () => {
    expect(resolutionPixelRatio(1200, 1, null)).toBe(1)
    expect(resolutionPixelRatio(0, 1, 1080)).toBe(1)
  })

  it('caps the buffer height to exactly 1920x1080 at the 16:9 lock, window large enough', () => {
    const cssHeight = 1200 // the 16:9 box at this window: cssWidth = 1200 * 16/9 = 2133.33
    const ratio = resolutionPixelRatio(cssHeight, screenPixelRatio(null, 1), 1080)
    expect(ratio).toBeCloseTo(0.9)
    expect(cssHeight * ratio).toBeCloseTo(1080)
    expect((cssHeight * (16 / 9)) * ratio).toBeCloseTo(1920)
  })

  it('never raises the ratio: a CSS box already smaller than the cap is left alone', () => {
    expect(resolutionPixelRatio(600, 1, 1080)).toBe(1)
  })
})

describe('sizeComposerToBuffer', () => {
  it('sizes every target whole at a 1079.7 px tall box under the 1080p cap', () => {
    const cssW = 1920.24
    const cssH = 1079.7
    const ratio = resolutionPixelRatio(cssH, 1.25, 1080)
    expect(ratio).toBeGreaterThan(1)
    expect(bufferPixels(cssW, cssH, ratio)).toEqual({ w: 1920, h: 1080 })
    const calls: string[] = []
    const composer = { setPixelRatio: (r: number) => calls.push(`ratio ${r}`), setSize: (w: number, h: number) => calls.push(`size ${w}x${h}`) }
    expect(sizeComposerToBuffer(composer, cssW, cssH, ratio)).toEqual({ w: 1920, h: 1080 })
    // The ratio goes to 1 once; later sizes only resize.
    sizeComposerToBuffer(composer, cssW, cssH, ratio)
    expect(calls).toEqual(['ratio 1', 'size 1920x1080', 'size 1920x1080'])
    for (const c of calls.filter((line) => line.startsWith('size'))) expect(c).not.toMatch(/\./)
  })

  it('floors as the renderer does, never below one pixel', () => {
    expect(bufferPixels(800.6, 450.4, 1.5)).toEqual({ w: 1200, h: 675 })
    expect(bufferPixels(0, 0, 1)).toEqual({ w: 1, h: 1 })
  })
})
