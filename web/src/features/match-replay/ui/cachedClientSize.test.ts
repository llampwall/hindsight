// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it, vi } from 'vitest'
import { cachedClientSize } from './ReplayHud3d'

/**
 * A ResizeObserver double that keeps its callback so the test can fire it: one per observed
 * element, as `cachedClientSize` makes one per element.
 */
class FakeResizeObserver {
  static readonly instances: FakeResizeObserver[] = []
  readonly callback: ResizeObserverCallback
  observed: Element[] = []
  disconnected = false
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    FakeResizeObserver.instances.push(this)
  }
  observe(el: Element): void { this.observed.push(el) }
  unobserve(): void {}
  disconnect(): void { this.disconnected = true }
  /** The observer reports the element's current size on its callback. */
  fire(): void {
    for (const el of this.observed) this.callback([{ target: el } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver)
  }
}

describe('cachedClientSize: the view box, kept by the observer until it changes', () => {
  it('reads the box direct until the observer answers, then keeps the cache', () => {
    FakeResizeObserver.instances.length = 0
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const el = document.createElement('div')
    let w = 1920, h = 1080
    Object.defineProperty(el, 'clientWidth', { get: () => w })
    Object.defineProperty(el, 'clientHeight', { get: () => h })
    // First read: the box is not answered yet, the direct read stands in.
    expect(cachedClientSize(el)).toEqual({ w: 1920, h: 1080 })
    const ro = FakeResizeObserver.instances[0]
    expect(ro.observed).toEqual([el]) // one observer per element
    // The resize: the observer's answer is the new box.
    w = 1280; h = 720
    ro.fire()
    expect(cachedClientSize(el)).toEqual({ w: 1280, h: 720 })
    // The cache holds while the element reads on (no layout forced): only the observer's answers
    // move it.
    w = 640; h = 360
    expect(cachedClientSize(el)).toEqual({ w: 1280, h: 720 })
    ro.fire()
    expect(cachedClientSize(el)).toEqual({ w: 640, h: 360 })
    // A second element gets its own observer and box.
    const el2 = document.createElement('div')
    Object.defineProperty(el2, 'clientWidth', { get: () => 800 })
    Object.defineProperty(el2, 'clientHeight', { get: () => 600 })
    expect(cachedClientSize(el2)).toEqual({ w: 800, h: 600 })
    expect(FakeResizeObserver.instances[1].observed).toEqual([el2])
    vi.unstubAllGlobals()
  })
})
