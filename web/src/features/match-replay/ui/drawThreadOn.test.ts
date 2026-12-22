// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { drawThreadOn } from './DrawThread3DView'

const proto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>

describe('drawThreadOn', () => {
  beforeEach(() => {
    window.localStorage.removeItem('it3d.drawThread')
    vi.stubGlobal('Worker', class {})
    vi.stubGlobal('OffscreenCanvas', class {})
    proto.transferControlToOffscreen = () => ({})
  })
  afterEach(() => { vi.unstubAllGlobals(); delete proto.transferControlToOffscreen; window.localStorage.removeItem('it3d.drawThread') })

  it('is on with nothing set, and off only when switched off', () => {
    expect(drawThreadOn()).toBe(true)
    window.localStorage.setItem('it3d.drawThread', '0')
    expect(drawThreadOn()).toBe(false)
    window.localStorage.setItem('it3d.drawThread', '1')
    expect(drawThreadOn()).toBe(true)
  })

  it('stays on the page where a canvas cannot go to a worker', () => {
    delete proto.transferControlToOffscreen
    expect(drawThreadOn()).toBe(false)
  })
})
