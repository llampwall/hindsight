// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { beginMapCullCapture, cullUnits, endMapCullCapture, mapCullWanted } from './mapCull3d'
import { applyAnswer, HIDE_AFTER, HideCounts, MapCullPyramid, MAX_LEVELS, occluded, packUnitBoxes, pickLevel, PYRAMID_MIN, pyramidSizes, RESULT_COLS, resultLayout, windowDepth, type PyramidReport } from './mapCullPyramid3d'

describe('MapCullPyramid made at load', () => {
  it('draws every program once at construction, each into a target of the kind it draws to later', () => {
    const drawn: { material: THREE.Material; target: THREE.WebGLRenderTarget | null }[] = []
    let target: THREE.WebGLRenderTarget | null = null
    const gl = { fenceSync: () => null, createBuffer: () => ({}), deleteBuffer: () => {} }
    const renderer = {
      getContext: () => gl,
      getRenderTarget: () => target,
      getActiveCubeFace: () => 0,
      getActiveMipmapLevel: () => 0,
      setRenderTarget: (t: THREE.WebGLRenderTarget | null) => { target = t },
      render: (mesh: THREE.Mesh) => { drawn.push({ material: mesh.material as THREE.Material, target }) },
    } as unknown as THREE.WebGLRenderer
    const p = new MapCullPyramid(renderer, new THREE.Scene())
    try {
      const [reduceDepth, reduce2, test] = p.programs
      expect(new Set(drawn.map((d) => d.material))).toEqual(new Set([reduceDepth, reduce2, test]))
      const into = (m: THREE.Material) => drawn.find((d) => d.material === m)!.target!.texture.type
      expect(into(reduceDepth)).toBe(THREE.FloatType)
      expect(into(reduce2)).toBe(THREE.FloatType)
      expect(into(test)).toBe(THREE.UnsignedByteType)
      expect(target).toBeNull()
    } finally {
      p.dispose()
    }
  })
})

describe('MapCullPyramid around a clip export', () => {
  it('rests while the export renders and resumes as after a cut, every unit drawn', () => {
    let target: THREE.WebGLRenderTarget | null = null
    const gl = {
      PIXEL_PACK_BUFFER: 0x88eb, STREAM_READ: 0x88e1,
      fenceSync: () => null, createBuffer: () => ({}), deleteBuffer: () => {}, bindBuffer: () => {}, bufferData: () => {},
    }
    const renderer = {
      getContext: () => gl,
      getRenderTarget: () => target,
      getActiveCubeFace: () => 0,
      getActiveMipmapLevel: () => 0,
      setRenderTarget: (t: THREE.WebGLRenderTarget | null) => { target = t },
      render: () => {},
    } as unknown as THREE.WebGLRenderer
    const p = new MapCullPyramid(renderer, new THREE.Scene())
    const report = () => (p as unknown as { report: PyramidReport }).report
    const camera = new THREE.PerspectiveCamera()
    const unit = cullUnits.unitOf('pyramid-test#0')
    try {
      p.frame(camera, true)
      p.frame(camera, true)
      expect(report().on).toBe(true)
      const cuts = report().cutsSeen
      // An answer hid the unit before the export.
      cullUnits.setVisible(unit, false)
      beginMapCullCapture()
      // The page's frame step during the export: culling off whatever the knob, no test.
      p.frame(camera, mapCullWanted(true, true))
      expect(report().on).toBe(false)
      endMapCullCapture()
      expect(cullUnits.visible[unit]).toBe(1)
      // Back on: the first frame is a cut (a fresh start, no answer from before applied).
      p.frame(camera, true)
      expect(report().on).toBe(true)
      expect(report().cutsSeen).toBe(cuts + 1)
      expect(report().framesSinceCut).toBe(0)
      // A capture the page never stepped through (the export renders without `frame`) is a cut too.
      p.frame(camera, true)
      beginMapCullCapture()
      endMapCullCapture()
      p.frame(camera, true)
      expect(report().cutsSeen).toBe(cuts + 2)
    } finally {
      endMapCullCapture()
      p.dispose()
    }
  })
})

describe('MapCullPyramid answer landing (pyramidLand)', () => {
  const setup = () => {
    const calls: string[] = []
    let target: THREE.WebGLRenderTarget | null = null
    const gl = {
      PIXEL_PACK_BUFFER: 0x88eb, STREAM_READ: 0x88e1, TIMEOUT_EXPIRED: 0x911b, WAIT_FAILED: 0x911d, ALREADY_SIGNALED: 0x911a,
      fenceSync: () => null, createBuffer: () => ({}), deleteBuffer: () => {}, bindBuffer: () => {}, bufferData: () => {},
      clientWaitSync: () => { calls.push('poll'); return 0x911a },
      deleteSync: () => { calls.push('deleteSync') },
      getBufferSubData: () => { calls.push('read') },
    }
    const renderer = {
      getContext: () => gl,
      getRenderTarget: () => target,
      getActiveCubeFace: () => 0,
      getActiveMipmapLevel: () => 0,
      setRenderTarget: (t: THREE.WebGLRenderTarget | null) => { target = t },
      render: () => {},
    } as unknown as THREE.WebGLRenderer
    const p = new MapCullPyramid(renderer, new THREE.Scene())
    const inner = p as unknown as { inFlight: unknown; epoch: number; units: number; report: PyramidReport }
    const camera = new THREE.PerspectiveCamera()
    // Two frames on (the first is a cut), then an answer in flight from this epoch.
    p.frame(camera, true)
    p.frame(camera, true)
    inner.inFlight = { sync: {}, frame: 0, epoch: inner.epoch, units: inner.units, passed: false }
    calls.length = 0
    return { p, calls, camera, inner }
  }
  const withLand = (land: string | undefined, run: () => void) => {
    const was = window.__it3dPerfToggles
    window.__it3dPerfToggles = (land ? { pyramidLand: land } : {}) as never
    try { run() } finally { window.__it3dPerfToggles = was }
  }

  it("'mid': the frame's start does nothing; the frame step polls, reads and applies", () => withLand('mid', () => {
    const { p, calls, camera, inner } = setup()
    try {
      p.land()
      expect(calls).toEqual([])
      const answers = inner.report.answers
      p.frame(camera, true)
      expect(calls).toEqual(['poll', 'deleteSync', 'read'])
      expect(inner.report.answers).toBe(answers + 1)
    } finally { p.dispose() }
  }))

  it("'start': polled and read at the frame's start, applied by the frame step with no second read", () => withLand('start', () => {
    const { p, calls, camera, inner } = setup()
    try {
      p.land()
      expect(calls).toEqual(['poll', 'deleteSync', 'read'])
      const answers = inner.report.answers
      p.frame(camera, true)
      expect(calls).toEqual(['poll', 'deleteSync', 'read'])
      expect(inner.report.answers).toBe(answers + 1)
      expect(inner.inFlight).toBeNull()
    } finally { p.dispose() }
  }))

  it("'latch': a fence first seen passed is read only at the next frame's start", () => withLand('latch', () => {
    const { p, calls, camera, inner } = setup()
    try {
      p.land()
      expect(calls).toEqual(['poll', 'deleteSync'])
      const answers = inner.report.answers
      p.frame(camera, true)
      expect(inner.report.answers).toBe(answers)
      p.land()
      expect(calls).toEqual(['poll', 'deleteSync', 'read'])
      p.frame(camera, true)
      expect(inner.report.answers).toBe(answers + 1)
    } finally { p.dispose() }
  }))

  it("'latch': an answer read at the frame's start is dropped when that frame is a cut, and every unit is drawn", () => withLand('latch', () => {
    const { p, camera, inner } = setup()
    try {
      p.land()
      p.frame(camera, true)
      p.land() // read: the answer is landed, waiting for the frame step
      const answers = inner.report.answers
      const cuts = inner.report.cutsSeen
      camera.position.set(0, 0, 50) // a cutter cut or a POV switch: far more than 2 m in a frame
      p.frame(camera, true)
      expect(inner.report.cutsSeen).toBe(cuts + 1)
      expect(inner.report.answers).toBe(answers)
      expect([...cullUnits.visible.subarray(0, cullUnits.size)].every(Boolean)).toBe(true)
    } finally { p.dispose() }
  }))
})

describe('pyramidSizes', () => {
  it('starts at a quarter (rounded up) and halves (rounded up) down to 8 px', () => {
    const s = pyramidSizes(1920, 1080)
    expect(s[0]).toEqual([480, 270])
    expect(s[1]).toEqual([240, 135])
    expect(s[2]).toEqual([120, 68])
    const last = s[s.length - 1]
    expect(Math.max(...last)).toBeLessThanOrEqual(PYRAMID_MIN)
    expect(s.length).toBeLessThanOrEqual(MAX_LEVELS)
  })
  it('stops at MAX_LEVELS on a very large screen', () => {
    expect(pyramidSizes(7680, 4320).length).toBe(MAX_LEVELS)
  })
  it('every full-size pixel lands inside every level (pixel >> (k + 2) < size)', () => {
    for (const [w, h] of [[1920, 1080], [1366, 767], [5, 3]]) {
      const s = pyramidSizes(w, h)
      s.forEach(([lw, lh], k) => {
        expect((w - 1) >> (k + 2)).toBeLessThan(lw)
        expect((h - 1) >> (k + 2)).toBeLessThan(lh)
      })
    }
  })
})

describe('pickLevel', () => {
  it('a rect inside one 4 x 4 block reads level 0', () => {
    expect(pickLevel(0, 3, 0, 3, 8)).toBe(0)
    // Across a block edge still at most 2 texels a side.
    expect(pickLevel(3, 4, 3, 4, 8)).toBe(0)
  })
  it('picks the finest level where the rect covers at most 2 x 2 texels', () => {
    // 20 px wide: level 0 spans 5 texels (0..4), level 1 (8 px) 0..2 = 3, level 2 (16 px) 0..1 = 2.
    expect(pickLevel(0, 19, 0, 3, 8)).toBe(2)
    // The larger side decides: 64 px tall is 2 texels of 32 px at level 3.
    expect(pickLevel(0, 3, 0, 63, 8)).toBe(3)
  })
  it('the coarsest when none fits', () => {
    expect(pickLevel(0, 1919, 0, 1079, 3)).toBe(2)
  })
})

describe('the compare (three standard depth: 0 near, 1 far)', () => {
  it('window depth of the near and far planes', () => {
    const cam = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000)
    cam.updateProjectionMatrix()
    const m = cam.projectionMatrix
    const clip = (z: number) => new THREE.Vector4(0, 0, -z, 1).applyMatrix4(m)
    const n = clip(0.1)
    const f = clip(1000)
    expect(windowDepth(n.z, n.w)).toBeCloseTo(0, 6)
    expect(windowDepth(f.z, f.w)).toBeCloseTo(1, 6)
    const a = clip(10)
    const b = clip(20)
    expect(windowDepth(a.z, a.w)).toBeLessThan(windowDepth(b.z, b.w))
  })
  it('hidden only when the nearest point is behind the farthest depth', () => {
    expect(occluded(0.9, 0.8)).toBe(true)
    expect(occluded(0.8, 0.9)).toBe(false)
    expect(occluded(0.8, 0.8)).toBe(false)
    // The cleared depth (1, nothing drawn) hides nothing.
    expect(occluded(0.999999, 1)).toBe(false)
  })
})

describe('packUnitBoxes', () => {
  it('two RGBA texels per unit on its result row; an empty box answers visible (w 0)', () => {
    const units = RESULT_COLS + 2
    const boxes = new Float32Array(units * 6)
    for (let u = 0; u < units; u++) boxes.set([u, 1, 2, u + 1, 3, 4], u * 6)
    // Unit 1 empty.
    boxes.set([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], 6)
    const p = packUnitBoxes(boxes, units)
    expect(p.width).toBe(RESULT_COLS * 2)
    expect(p.height).toBe(2)
    expect(resultLayout(units)).toEqual({ cols: RESULT_COLS, rows: 2 })
    expect(Array.from(p.data.subarray(0, 8))).toEqual([0, 1, 2, 1, 1, 3, 4, 0])
    expect(p.data[8 + 3]).toBe(0)
    // Unit RESULT_COLS + 1 is on row 1, column 1: texels (2, 1) and (3, 1).
    const at = (p.width + 2) * 4
    expect(Array.from(p.data.subarray(at, at + 8))).toEqual([RESULT_COLS + 1, 1, 2, 1, RESULT_COLS + 2, 3, 4, 0])
  })
})

describe('HideCounts (N = 2)', () => {
  it('drops a unit after two hidden answers in a row; one visible answer shows it at once', () => {
    expect(HIDE_AFTER).toBe(2)
    const c = new HideCounts(1)
    expect(c.answer(0, false)).toBe(true)
    expect(c.answer(0, false)).toBe(false)
    expect(c.answer(0, false)).toBe(false)
    expect(c.answer(0, true)).toBe(true)
    expect(c.answer(0, false)).toBe(true)
    c.reset()
    expect(c.answer(0, false)).toBe(true)
  })
  it('applyAnswer reads R above 127 as visible', () => {
    const c = new HideCounts(3)
    const bytes = new Uint8Array([255, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255])
    const flags: boolean[] = []
    const set = (u: number, on: boolean) => { flags[u] = on }
    applyAnswer(bytes, 3, c, set)
    expect(flags).toEqual([true, true, true])
    applyAnswer(bytes, 3, c, set)
    expect(flags).toEqual([true, false, false])
  })
})
