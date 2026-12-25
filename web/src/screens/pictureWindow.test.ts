// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { dressPictureWindow, PICTURE_AT_KEY, pictureFeatures, pinnedPictureStyle, usePictureWindow } from './pictureWindow'

describe('pinnedPictureStyle', () => {
  const size = (css: string) => /width:([\d.]+)px;height:([\d.]+)px/.exec(css)!.slice(1).map(Number)
  it('keeps the layout box at 1920x1080 device px whatever the window, and only scales it', () => {
    expect(pinnedPictureStyle(1920, 1080, 1)).toContain('translate(0px,0px) scale(1)')
    // Full screen over a 5120x2160 monitor: same layout box, scaled 2x and pillarboxed.
    const full = pinnedPictureStyle(5120, 2160, 1)
    expect(size(full)).toEqual([1920, 1080])
    expect(full).toContain('translate(640px,0px) scale(2)')
    // At 150% the box is 1280x720 CSS px: still 1920x1080 device px.
    expect(size(pinnedPictureStyle(1280, 720, 1.5))).toEqual([1280, 720])
    expect(pinnedPictureStyle(1280, 720, 1.5)).toContain('scale(1)')
  })
  it('scales 1 with no client area yet', () => {
    expect(pinnedPictureStyle(0, 0, 1)).toContain('scale(1)')
  })
})

describe('pictureFeatures', () => {
  it('opens at the last place, else beside the opener, always 1920x1080', () => {
    expect(pictureFeatures('300,-40', 0, 0)).toBe('popup,left=300,top=-40,width=1920,height=1080')
    expect(pictureFeatures(null, 100.4, 50)).toBe('popup,left=148,top=98,width=1920,height=1080')
    expect(pictureFeatures('junk', 0, 0)).toBe('popup,left=48,top=48,width=1920,height=1080')
  })
})

describe('dressPictureWindow', () => {
  it("copies the app's styles and root tokens into the popup document and keeps the tokens in sync", async () => {
    const from = document.implementation.createHTMLDocument('app')
    from.head.innerHTML = '<link rel="stylesheet" href="http://127.0.0.1:8177/assets/index.css"><style>.x{color:red}</style>'
    from.documentElement.setAttribute('style', '--ink: #fff')
    const doc = document.implementation.createHTMLDocument('popup')
    const stop = dressPictureWindow(doc, from)
    expect(doc.head.querySelector('link')?.getAttribute('href')).toBe('http://127.0.0.1:8177/assets/index.css')
    expect(doc.head.querySelector('style')?.textContent).toBe('.x{color:red}')
    expect(doc.documentElement.getAttribute('style')).toBe('--ink: #fff')
    from.documentElement.setAttribute('style', '--ink: #000')
    await Promise.resolve()
    expect(doc.documentElement.getAttribute('style')).toBe('--ink: #000')
    stop()
  })
})

describe('usePictureWindow', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); document.body.innerHTML = '' })

  function open() {
    vi.useFakeTimers()
    const heard = new EventTarget()
    const popup = {
      document: document.implementation.createHTMLDocument('popup'), closed: false, innerWidth: 1920, innerHeight: 1080,
      devicePixelRatio: 1, screenX: 40, screenY: 60, addEventListener: heard.addEventListener.bind(heard), removeEventListener: heard.removeEventListener.bind(heard),
      requestAnimationFrame: () => 1, cancelAnimationFrame: () => {}, close() { this.closed = true },
    }
    vi.stubGlobal('open', vi.fn(() => popup))
    const slot = document.body.appendChild(document.createElement('div'))
    const host = slot.appendChild(document.createElement('div'))
    host.style.cssText = 'position: absolute; inset: 0px;'
    const style = host.style.cssText
    const hook = renderHook(() => usePictureWindow(host, () => slot))
    act(() => hook.result.current.toggle())
    return { popup, heard, slot, host, style, hook }
  }

  it('moves the picture into its window, and back with its own style on the second press', () => {
    const { popup, slot, host, style, hook } = open()
    expect(hook.result.current.open).toBe(true)
    expect(host.parentElement).toBe(popup.document.body)
    expect(host.style.width).toBe('1920px')
    act(() => hook.result.current.toggle())
    expect(hook.result.current.open).toBe(false)
    expect(popup.closed).toBe(true)
    expect(host.parentElement).toBe(slot)
    expect(host.style.cssText).toBe(style)
    expect(localStorage.getItem(PICTURE_AT_KEY)).toBe('40,60')
  })
  it('brings the picture back when the window itself is closed', () => {
    const { popup, slot, host, hook } = open()
    popup.closed = true
    act(() => { vi.advanceTimersByTime(250) })
    expect(hook.result.current.open).toBe(false)
    expect(host.parentElement).toBe(slot)
  })
  it('closes the window when the match is left', () => {
    const { popup, hook } = open()
    hook.unmount()
    expect(popup.closed).toBe(true)
  })
  it("gives the picture window's keys to the page while it is open, and not after", () => {
    const { heard, hook } = open()
    const keys: string[] = []
    const hear = (e: Event) => { keys.push(`${e.type} ${(e as KeyboardEvent).code ?? ''}`); if ((e as KeyboardEvent).code === 'Space') e.preventDefault() }
    const types = ['keydown', 'keyup', 'blur']
    types.forEach((t) => window.addEventListener(t, hear))
    const press = (type: string, code: string, key: string) => { const e = new KeyboardEvent(type, { code, key, cancelable: true }); heard.dispatchEvent(e); return e.defaultPrevented }
    expect(press('keydown', 'Space', ' ')).toBe(true) // the page took it
    expect(press('keydown', 'KeyW', 'w')).toBe(false)
    press('keyup', 'KeyW', 'w')
    heard.dispatchEvent(new Event('blur'))
    expect(keys).toEqual(['keydown Space', 'keydown KeyW', 'keyup KeyW', 'blur '])
    act(() => hook.result.current.toggle())
    keys.length = 0
    press('keydown', 'Space', ' ')
    expect(keys).toEqual([])
    types.forEach((t) => window.removeEventListener(t, hear))
  })
  it('F and Escape are its own full screen', async () => {
    const { heard } = open()
    const full = vi.fn((on: boolean) => Promise.resolve(on))
    vi.stubGlobal('it3dOutputFullscreen', full)
    const page = vi.fn()
    window.addEventListener('keydown', page)
    const press = async (key: string) => { heard.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true })); await Promise.resolve(); await Promise.resolve() }
    await press('f')
    await press('Escape')
    expect(full.mock.calls).toEqual([[true], [false]])
    expect(page).not.toHaveBeenCalled()
    await press('Escape') // not full screen: the page's own Escape
    expect(page).toHaveBeenCalledTimes(1)
    window.removeEventListener('keydown', page)
  })
  it('stays put when no window opens', () => {
    vi.stubGlobal('open', vi.fn(() => null))
    const slot = document.createElement('div')
    const host = slot.appendChild(document.createElement('div'))
    const hook = renderHook(() => usePictureWindow(host, () => slot))
    act(() => hook.result.current.toggle())
    expect(hook.result.current.open).toBe(false)
    expect(host.parentElement).toBe(slot)
  })
})
