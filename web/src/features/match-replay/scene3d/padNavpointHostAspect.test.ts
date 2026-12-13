// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it, vi } from 'vitest'
import { PadNavpoints3dLayer } from './padNavpointMarkers3d'

/** A ResizeObserver double that keeps its callback and element so the test can fire it. */
class FakeResizeObserver {
  static readonly instances: FakeResizeObserver[] = []
  readonly cb: ResizeObserverCallback
  el: Element | null = null
  constructor(cb: ResizeObserverCallback) { this.cb = cb; FakeResizeObserver.instances.push(this) }
  observe(el: Element): void { this.el = el }
  unobserve(): void {}
  disconnect(): void {}
  fire(): void { if (this.el) this.cb([{ target: this.el } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver) }
}

const makeLayer = (): PadNavpoints3dLayer =>
  new PadNavpoints3dLayer(
    { root: {} as never, doc: { titleSlug: undefined, weaponLabels: {} } } as never,
    { spots: [] } as never,
  )

describe('the navpoint host aspect: kept by the observer until the host changes', () => {
  it('reads the host direct until it answers, then the cache, until it changes', () => {
    FakeResizeObserver.instances.length = 0
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const el = document.createElement('div')
    let w = 1920, h = 1080
    Object.defineProperty(el, 'clientWidth', { get: () => w })
    Object.defineProperty(el, 'clientHeight', { get: () => h })
    const layer = makeLayer()
    const inner = layer as unknown as { bindHost(el: HTMLElement): void; hostAspect(): number; hostBox: FakeResizeObserver | null }
    inner.bindHost(el)
    // Unanswered: the host's own box (16:9 here).
    expect(inner.hostAspect()).toBeCloseTo(16 / 9, 9)
    const ro = inner.hostBox!
    expect(ro.el).toBe(el) // one observer, bound to the host
    // The host resizes: the observer's answer is the new box, and the cache holds until the next.
    w = 1280; h = 720
    ro.fire()
    expect(inner.hostAspect()).toBe(16 / 9) // same ratio: the cache and the read agree
    w = 1600; h = 720
    ro.fire()
    expect(inner.hostAspect()).toBeCloseTo(1600 / 720, 9)
    // The box reads on: only the observer's answers move it (no forced layout per frame).
    w = 800; h = 720
    expect(inner.hostAspect()).toBeCloseTo(1600 / 720, 9)
    // Rebinding to another host resets the cache to that host's own box.
    const el2 = document.createElement('div')
    Object.defineProperty(el2, 'clientWidth', { get: () => 1000 })
    Object.defineProperty(el2, 'clientHeight', { get: () => 500 })
    inner.bindHost(el2)
    expect(inner.hostAspect()).toBe(2)
    layer.dispose()
    vi.unstubAllGlobals()
  })

  it('an empty host (no box yet) answers the 16:9 stand-in', () => {
    FakeResizeObserver.instances.length = 0
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const el = document.createElement('div')
    Object.defineProperty(el, 'clientWidth', { get: () => 0 })
    Object.defineProperty(el, 'clientHeight', { get: () => 0 })
    const layer = makeLayer()
    const inner = layer as unknown as { bindHost(el: HTMLElement): void; hostAspect(): number }
    inner.bindHost(el)
    expect(inner.hostAspect()).toBe(16 / 9)
    layer.dispose()
    vi.unstubAllGlobals()
  })
})
