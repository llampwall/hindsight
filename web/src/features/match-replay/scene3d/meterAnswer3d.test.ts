// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AutoExposure3d, DEFAULT_ADAPTATION, METER_H, METER_W } from './autoExposure3d'
import { CullAnswerReader } from './cullAnswer3d'
import { MeterAnswer, unpackMeter } from './meterAnswer3d'

/** pack: the bytes the shader draws for `red` (row 0 at the top), bottom row first; null = nothing drawn. */
function pack(red: (number | null)[], w: number, h: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(w * h * 8)
  const f = new Float32Array(1), b = new Uint8Array(f.buffer)
  red.forEach((v, i) => {
    const x = i % w, y = Math.floor(i / w)
    f[0] = v ?? 0
    const flag = v === null ? 0 : 255
    out.set([b[0], b[1], flag, 255, b[2], b[3], flag, 255], ((h - 1 - y) * w + x) * 8)
  })
  return out
}

describe('unpackMeter', () => {
  it('gives back every float bit for bit, row 0 at the top, and skips what was not drawn', () => {
    const red = [0.1, 65504, 1e-20, null, -0.25, 3.3333333, 0, Number.POSITIVE_INFINITY]
    const got = new Float32Array(8)
    unpackMeter(pack(red, 4, 2), 4, 2, got)
    expect([...got]).toEqual(red.map((v) => (v === null ? Number.NaN : Math.fround(v))))
  })
  it('counts a drawn pixel that is no number as 0, as the buffer read does', () => {
    const got = new Float32Array(1)
    unpackMeter(pack([Number.NaN], 1, 1), 1, 1, got)
    expect(got[0]).toBe(0)
  })
})

describe('the screen meter read on another thread', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); delete (window as { __it3dPerfToggles?: unknown }).__it3dPerfToggles })
  const setup = () => {
    const reads: string[] = []
    let answer: ((bytes: Uint8Array<ArrayBuffer> | null) => void) | null = null
    vi.spyOn(MeterAnswer.prototype, 'usable').mockReturnValue(true)
    vi.spyOn(MeterAnswer.prototype, 'show').mockImplementation(() => {})
    vi.spyOn(CullAnswerReader.prototype, 'read').mockImplementation((_c, _w, _h, done) => { reads.push('thread'); answer = done })
    const gl = {
      createBuffer: () => ({}), bindBuffer: () => {}, bufferData: () => {}, readPixels: () => { reads.push('buffer') }, fenceSync: () => ({}), flush: () => {}, deleteSync: () => {}, deleteBuffer: () => {},
      getSyncParameter: () => 0, SIGNALED: 1, getBufferSubData: (_t: number, _o: number, out: Float32Array) => { out.fill(0.5) },
    }
    const renderer = { domElement: {}, getRenderTarget: () => null, getClearAlpha: () => 1, setClearAlpha: () => {}, setRenderTarget: () => {}, clear: () => {}, render: () => {}, getContext: () => gl } as unknown as THREE.WebGLRenderer
    const auto = new AutoExposure3d(DEFAULT_ADAPTATION)
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const meter = (at: number) => auto.meter(renderer, scene, camera, () => {}, false, at)
    return { auto, renderer, scene, camera, reads, meter, land: (bytes: Uint8Array<ArrayBuffer> | null) => answer!(bytes) }
  }
  const lit = () => pack(new Array<number>(METER_W * METER_H).fill(0.5), METER_W, METER_H)

  it('never reads the buffer, starts one reading at a time, and meters what comes back', () => {
    const s = setup()
    s.meter(0)
    expect(s.auto.exposure(0, 0)).toBeNull()
    s.meter(1000)
    expect(s.auto.due(false, 1000)).toBe(false)
    expect(s.reads).toEqual(['thread'])
    s.land(lit())
    expect(s.auto.exposure(1001, 0)).toBeGreaterThan(0)
    s.meter(2000)
    expect(s.reads).toEqual(['thread', 'thread'])
  })
  it('meters the same exposure as the buffer read of the same image', () => {
    const s = setup()
    s.meter(0); s.land(lit())
    const away = s.auto.exposure(1, 0)
    ;(window as { __it3dPerfToggles?: unknown }).__it3dPerfToggles = { meterLand: 'buffer' }
    const b = setup()
    b.meter(0)
    expect(b.reads).toEqual(['buffer'])
    b.auto.landRead()
    // The fake buffer's alpha is 0.5: drawn.
    expect(b.auto.exposure(1, 0)).toBe(away)
  })
  it('warms its corner of the canvas at the load only: nothing covers it when a late object is drawn', () => {
    const s = setup()
    s.auto.warmDraw(s.renderer, s.scene, s.camera, () => {}, null, false)
    expect(MeterAnswer.prototype.show).not.toHaveBeenCalled()
    s.auto.warmDraw(s.renderer, s.scene, s.camera, () => {}, null, true)
    expect(MeterAnswer.prototype.show).toHaveBeenCalledTimes(1)
  })
  it('a reading that broke leaves the exposure as it was and the next metering goes on', () => {
    const s = setup()
    s.meter(0); s.land(null)
    expect(s.auto.exposure(1, 0)).toBeNull()
    expect(s.auto.due(false, 1000)).toBe(true)
  })
  it('the export drops the screen\'s reading and reads its own frame from the buffer', () => {
    const s = setup()
    s.meter(0)
    s.auto.meterFrame(s.renderer, s.scene, s.camera, () => {})
    expect(s.reads).toEqual(['thread', 'buffer'])
    s.land(new Uint8Array(METER_W * METER_H * 8))
    s.auto.landRead()
    expect(s.auto.stepFrame(0, 1)).toBeGreaterThan(0)
  })
})
