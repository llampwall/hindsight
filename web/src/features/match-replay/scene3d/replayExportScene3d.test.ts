// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'

import type { ExportHudScene } from '../export/replay3dExportStore'
import { LOOK3D_DEFAULT } from './look3d'
import { NO_PLAYER_FILTER, playerFilterOf } from './playerVisibility3d'
import { buildPostFx } from './postFx3d'
import { HudLightPass } from './hudLight3d'
import { placeTag } from './nameTags3d'
import { ReplayExportScene3d, exportStepSeconds } from './replayExportScene3d'
import { ReplayScene3d } from './replayScene3d'
import { listenerOfCamera } from './soundListener3d'

/** A scene double that records the calls of an exported frame. */
function sceneDouble() {
  const calls: string[] = []
  const steps: number[] = []
  const sky: (number | null)[] = []
  const glow: number[] = []
  const canvas = document.createElement('canvas')
  // The drawing buffer: one byte value per render, read back by `readPixels`.
  let drawn = 0
  const gl = {
    drawingBufferWidth: 4, drawingBufferHeight: 2, RGBA: 0x1908, UNSIGNED_BYTE: 0x1401,
    isContextLost: () => false,
    readPixels: (_x: number, _y: number, _w: number, _h: number, _f: number, _t: number, out: Uint8Array) => { calls.push('read'); out.fill(drawn) },
  }
  const scene = {
    hasTracks: true,
    renderer: {
      domElement: canvas, getSize: (v: THREE.Vector2) => v.set(100, 50), getPixelRatio: () => 1, setPixelRatio: () => {}, setSize: () => {},
      getContext: () => gl,
      setRenderTarget: (target: unknown) => calls.push(target === null ? 'screen' : 'target'),
    },
    camera: { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), updateProjectionMatrix: () => {}, aspect: 1 },
    orbit: { target: new THREE.Vector3(), enabled: false },
    labels: { setSize: () => {} },
    mode: 'tp',
    view: 'perspective',
    povXuid: null,
    lastFrame: 0,
    applyPov: () => {},
    applyMode: () => {},
    placeAvatars: () => calls.push('avatars'),
    placeCamera: (_f: number, dt: number) => { calls.push('camera'); steps.push(dt) },
    placeFirstPerson: () => calls.push('arms'),
    retagTags: () => calls.push('retag'),
    setSkyClock: (s: number | null) => sky.push(s),
    setGlowClock: (s: number) => glow.push(s),
    action: { settle: () => calls.push('settle'), update: () => calls.push('effects') },
    lighting: { updateShadows: () => calls.push('shadows') },
    post: { composer: { render: () => { drawn++; calls.push('render') }, setPixelRatio: () => {}, setSize: () => {} }, hudLight: { without: <T>(draw: () => T) => draw() } },
  }
  return { exported: new ReplayExportScene3d(scene as never), calls, steps, sky, glow, canvas, scene }
}

/** jsdom has no ImageData nor 2D context: doubles that keep the first byte put into the canvas. */
class FakeImageData {
  readonly data: Uint8ClampedArray
  constructor(width: number, height: number) { this.data = new Uint8ClampedArray(width * height * 4) }
}
const put: number[] = []

describe('ReplayExportScene3d', () => {
  beforeEach(() => {
    put.length = 0
    vi.stubGlobal('ImageData', FakeImageData)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      return { canvas: this, putImageData: (image: FakeImageData) => put.push(image.data[0]) } as never
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('settles the bodies, places the camera and first-person rig, retags, then updates effects', () => {
    const { exported, calls } = sceneDouble()
    exported.exportFrame(42)
    expect(calls).toEqual(['settle', 'avatars', 'camera', 'arms', 'retag', 'effects', 'shadows', 'render', 'screen', 'read'])
  })

  it("records each frame's exposure (clipped share of the image read back, highlight ceiling) on ONE clock time per file frame", () => {
    vi.stubGlobal('ImageData', class {
      readonly data: Uint8ClampedArray
      readonly width: number
      readonly height: number
      constructor(width: number, height: number) {
        this.width = width
        this.height = height
        this.data = new Uint8ClampedArray(width * height * 4)
      }
    })
    const { exported, calls, scene } = sceneDouble()
    const gl = scene.renderer.getContext() as { readPixels: (...a: unknown[]) => void }
    gl.readPixels = (...a: unknown[]) => { calls.push('read'); (a[6] as Uint8Array).fill(255) }
    const hooks = scene as unknown as Record<string, unknown>
    hooks.exposureClock = (frame: number) => calls.push(`clock ${frame}`)
    hooks.resetExposure = () => calls.push('reset')
    hooks.readCeilingStops = () => -0.5
    expect(exported.exportExposure()).toBeNull()
    exported.beginExport({ width: 4, height: 2, camera: 'tp', pov: null, frame: 40, frameMs: 100 / 3 })
    expect(calls).toEqual(['reset'])
    calls.length = 0
    exported.exportFrame(42)
    expect(calls[0]).toBe('clock 42') // before anything is posed
    expect(calls.filter((c) => c.startsWith('clock'))).toEqual(['clock 42'])
    expect(exported.exportExposure()).toEqual({ clippedPct: 100, ceilingStops: -0.5 })
    exported.endExport()
    expect(calls[calls.length - 1]).toBe('reset')
    expect(exported.exportExposure()).toBeNull()
  })

  it("sets the script's film look after the camera (its script time seeds the grain) and before the render", () => {
    const { exported, calls, scene } = sceneDouble()
    ;(scene as { applyFilmLook?: () => void }).applyFilmLook = () => calls.push('look')
    exported.exportFrame(42)
    expect(calls).toEqual(['settle', 'avatars', 'camera', 'arms', 'retag', 'effects', 'shadows', 'look', 'render', 'screen', 'read'])
  })

  it('exports the tags the SCREEN shows at the frame\'s camera: full at 8 u, faded at 12 u, gone at 15 u, the followed player always', () => {
    // Four players directly in front of a camera that the frame moves to the origin. The export
    // poses the avatars FIRST (tags measured from the previous, far camera) and places the camera
    // SECOND: without the retag the exported set would be the stale one.
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(0, 0, -1000)
    const at = (name: string, xuid: string, z: number) => ({
      name, xuid,
      tag: new CSS2DObject(document.createElement('div')),
      tagOpacity: 0,
      color: '#fff',
      feet: new THREE.Vector3(0, 0, z),
      // A hidden marker (`makeMark`'s birth state): this test is about the name tags, not the marks.
      mark: { obj: { visible: false }, kind: 'none' },
    })
    const players = [at('P8', '8', -8), at('P12', '12', -12), at('P15', '15', -15), at('PF', 'f', -15)]
    const avatars = new Map(players.map((p) => [p.xuid, p]))
    const pose = {
      placeAvatars: () => { for (const p of players) p.tagOpacity = placeTag(p.tag, p.feet, camera.position, false) },
      placeCamera: () => { camera.position.set(0, 0, 0); camera.updateProjectionMatrix(); camera.updateMatrixWorld() },
      retagTags: () => { for (const p of players) p.tagOpacity = placeTag(p.tag, p.feet, camera.position, p.xuid === 'f') },
    }
    const exported = new ReplayExportScene3d({
      hasTracks: true,
      renderer: { getSize: (v: THREE.Vector2) => v.set(100, 50) },
      camera,
      avatars,
      povXuid: 'f',
      ...pose,
    } as never)
    // The export's own order: avatars posed (tags measured from the previous camera), then the
    // camera, then the retag, then the tags are read.
    pose.placeAvatars()
    pose.placeCamera()
    pose.retagTags()
    const tags = exported.exportTags()
    expect(tags.map((t) => t.name)).toEqual(['P8', 'P12', 'PF']) // the 15 u player is absent
    expect(tags[0].opacity).toBe(1) // 8 u: full
    expect(tags[1].opacity).toBeGreaterThan(0.4)
    expect(tags[1].opacity).toBeLessThan(0.6) // 12 u: mid-fade
    expect(tags[2].opacity).toBe(1) // followed at 15 u: always
  })

  it('hands out the drawing buffer read right after its render, never the WebGL canvas (frozen export, 2026-11-15)', () => {
    // In a hidden tab the WebGL canvas kept serving its first image to drawImage while the scene
    // moved on: the 11-minute export showed its first frame for the whole clip.
    const { exported, canvas } = sceneDouble()
    exported.beginExport({ width: 1920, height: 1080, camera: 'fp', pov: null, frame: 10, frameMs: 100 / 3 })
    const first = exported.exportFrame(10)
    const second = exported.exportFrame(11)
    expect(first).not.toBe(canvas)
    expect(second).not.toBe(canvas)
    expect(put).toEqual([1, 2]) // each frame carries its own render
    exported.endExport()
  })

  it('steps the camera ease and the clouds on MATCH time, never the wall clock', () => {
    const { exported, steps, sky } = sceneDouble()
    // A 33.3 ms film exported at 60 fps: half a frame per step, 1/60 s of match.
    exported.beginExport({ width: 1920, height: 1080, camera: 'tp', pov: null, frame: 100, frameMs: 100 / 3 })
    exported.exportFrame(100)
    exported.exportFrame(100.5)
    exported.exportFrame(101)
    exported.exportFrame(101) // the held last frame
    expect(steps[0]).toBe(0)
    expect(steps[1]).toBeCloseTo(1 / 60, 9)
    expect(steps[2]).toBeCloseTo(1 / 60, 9)
    expect(steps[3]).toBe(0)
    expect(sky[1]).toBeCloseTo((100.5 * 100) / 3 / 1000, 9)
    exported.endExport()
    expect(sky[sky.length - 1]).toBeNull()
  })

  it('poses the animated self-lit surfaces at the frame\'s match time, as the screen does', () => {
    const { exported, glow, sky } = sceneDouble()
    exported.beginExport({ width: 1920, height: 1080, camera: 'tp', pov: null, frame: 100, frameMs: 100 / 3 })
    exported.exportFrame(100)
    exported.exportFrame(100.5)
    exported.exportFrame(100.5)
    const at = (frame: number) => (frame * (100 / 3)) / 1000 // the exporter's own formula, bit for bit
    expect(glow).toEqual([at(100), at(100.5), at(100.5)])
    exported.endExport()
    expect(sky[sky.length - 1]).toBeNull()
  })

  it("draws the 3D view's own corner minimap into each frame exactly when the dialog asks for it", () => {
    for (const minimap of [true, false, undefined]) {
      const { exported, scene } = sceneDouble()
      let drawn = 0
      Object.assign(scene, { drawMinimap: () => drawn++ })
      exported.beginExport({ width: 1920, height: 1080, camera: 'fp', pov: null, frame: 10, frameMs: 100 / 3 })
      if (minimap !== undefined) exported.exportPicture({ minimap })
      exported.exportFrame(10)
      exported.exportFrame(11)
      expect(drawn).toBe(minimap ? 2 : 0)
      exported.endExport()
    }
  })

  it('a second take of the scene (the sound listener track) cannot set or clear the picture options', () => {
    const { exported, scene } = sceneDouble()
    let drawn = 0
    Object.assign(scene, { drawMinimap: () => drawn++ })
    const setup = { width: 1920, height: 1080, camera: 'fp' as const, pov: null, frame: 10, frameMs: 100 / 3 }
    exported.beginExport(setup)
    exported.exportPicture({ minimap: true })
    exported.beginExport(setup)
    exported.exportFrame(10)
    expect(drawn).toBe(1)
    exported.endExport()
  })

  it('exports the perspective view even from the top-down view, and gives the screen its view back', () => {
    const { exported, scene } = sceneDouble()
    scene.view = 'top'
    let hidden = 0
    Object.assign(scene, { hideTopDown: () => hidden++ })
    exported.beginExport({ width: 1920, height: 1080, camera: 'fp', pov: null, frame: 10, frameMs: 100 / 3 })
    expect(scene.view).toBe('3d')
    expect(hidden).toBe(1) // the top-down markers leave the frame
    exported.endExport()
    expect(scene.view).toBe('top')
  })

  it("renders the video through the viewer's own composer: bloom in the file exactly when the viewer has it", () => {
    // The real compositor on a renderer double; every pass but the bloom is switched off so the
    // composer's own render loop runs without a GL context, and the bloom's draw is recorded.
    const drawnBloom = vi.spyOn(UnrealBloomPass.prototype, 'render').mockImplementation(() => {})
    // The HUD light pass draws in the composer's first render (the warm-up links its program).
    const drawnHudLight = vi.spyOn(HudLightPass.prototype, 'render').mockImplementation(() => {})
    const renderer = { getPixelRatio: () => 1, getRenderTarget: () => null, setRenderTarget: () => {}, info: { render: { calls: 0, triangles: 0 } } }
    const fx = buildPostFx(renderer as never, new THREE.Scene(), new THREE.PerspectiveCamera())
    try {
      for (const pass of fx.composer.passes) pass.enabled = false
      fx.bloom!.enabled = true
      const { exported, scene } = sceneDouble()
      Object.assign(scene, { post: fx })
      // The viewer's own `setLook` (ambient occlusion off: its pass needs a GL context).
      const look = (bloom: boolean) => ReplayScene3d.prototype.setLook.call({ lighting: { setLook: () => {}, setLevelHaze: () => {} }, post: fx, applyLevelGrade: () => fx.setLevelGrade(false), applyLevelSkyLight: () => {}, applyVolumetric: () => {}, applyLevelEffects: () => {} } as never, { ...LOOK3D_DEFAULT, ambientOcclusion: false, bloom })
      exported.exportFrame(10)
      expect(drawnBloom).toHaveBeenCalledTimes(1)
      look(false) // the drawer turns bloom off: the viewer's composer loses the pass, the file too
      expect(fx.bloom).toBeNull()
      exported.exportFrame(11)
      expect(drawnBloom).toHaveBeenCalledTimes(1)
      look(true)
      exported.exportFrame(12)
      expect(drawnBloom).toHaveBeenCalledTimes(2)
    } finally {
      drawnHudLight.mockRestore()
      fx.dispose()
    }
  })

  describe('motion blur and supersampling', () => {
    /** An accumulator double: records begin/add/resolve in the scene's call list. */
    function accumulatorDouble(calls: string[]) {
      const begun: [number, number, number][] = []
      let disposed = 0
      const make = () => ({
        begin: (w: number, h: number, s: number) => { begun.push([w, h, s]); calls.push('begin') },
        add: () => calls.push('add'),
        resolve: () => { calls.push('resolve'); return { width: 100, height: 50 } },
        dispose: () => { disposed++ },
      })
      return { make, begun, disposed: () => disposed }
    }

    /** The double with a real camera the poses move, and a camera reader for the track. */
    function blurredDouble() {
      const d = sceneDouble()
      const acc = accumulatorDouble(d.calls)
      const camera = new THREE.PerspectiveCamera()
      const posed: number[] = []
      Object.assign(d.scene, {
        camera,
        avatars: new Map(),
        action: { settle: () => d.calls.push('settle'), update: () => d.calls.push('effects'), labelPools: () => [] },
        placeCamera: (f: number, dt: number) => { d.calls.push('camera'); d.steps.push(dt); posed.push(f); camera.position.set(f, 0, 0) },
        readCamera: () => ({ pos: [camera.position.x, 0, 0], dir: [1, 0, 0], fov: 50, target: null }),
      })
      const exported = new ReplayExportScene3d(d.scene as never, acc.make as never)
      return { ...d, exported, acc, camera, posed }
    }

    it('without subframes at scale 1 the frame never touches the accumulator (today\'s path)', () => {
      const { exported, calls, acc } = blurredDouble()
      exported.beginExport({ width: 1920, height: 1080, camera: 'tp', pov: null, frame: 10, frameMs: 100 / 3 })
      exported.exportFrame(10)
      expect(calls).not.toContain('begin')
      expect(acc.begun).toEqual([])
      expect(calls.slice(-3)).toEqual(['render', 'screen', 'read'])
    })

    it('draws each subframe, adds it, then reads the average back once', () => {
      const { exported, calls } = blurredDouble()
      exported.beginExport({ width: 1920, height: 1080, camera: 'tp', pov: null, frame: 10, frameMs: 100 / 3 })
      calls.length = 0
      exported.exportFrame(10, [
        { frame: 9.75, render: true, center: false },
        { frame: 10, render: false, center: true },
        { frame: 10.25, render: true, center: false },
      ])
      const pose = ['settle', 'avatars', 'camera', 'arms', 'retag', 'effects']
      const drawn = ['shadows', 'render', 'screen', 'add']
      expect(calls).toEqual(['begin', ...pose, ...drawn, ...pose, ...pose, ...drawn, 'resolve', 'read', 'screen'])
    })

    it('steps the spring arm by the subframe spacing, forward only, and on into the next frame', () => {
      const { exported, steps } = blurredDouble()
      exported.beginExport({ width: 1920, height: 1080, camera: 'tp', pov: null, frame: 9.75, frameMs: 100 / 3 })
      const sub = (f: number) => [
        { frame: f - 0.25, render: true, center: false },
        { frame: f, render: false, center: true },
        { frame: f + 0.25, render: true, center: false },
      ]
      exported.exportFrame(10, sub(10))
      exported.exportFrame(11, sub(11))
      const quarter = 0.25 * (100 / 3) / 1000
      expect(steps[0]).toBe(0)
      for (const s of [steps[1], steps[2]]) expect(s).toBeCloseTo(quarter, 12)
      expect(steps[3]).toBeCloseTo(2 * quarter, 12) // 10.25 -> 10.75: the gap between frames
      for (const s of [steps[4], steps[5]]) expect(s).toBeCloseTo(quarter, 12)
      // The total equals what the two plain frames would have stepped from 9.75 to 11.25.
      expect(steps.reduce((a, b) => a + b, 0)).toBeCloseTo(1.5 * (100 / 3) / 1000, 12)
    })

    it('the tags, the camera track and the camera itself are the CENTER subframe\'s', () => {
      const { exported, camera, posed } = blurredDouble()
      exported.beginExport({ width: 1920, height: 1080, camera: 'tp', pov: null, frame: 10, frameMs: 100 / 3 })
      exported.exportFrame(10, [
        { frame: 9.5, render: true, center: false },
        { frame: 10, render: true, center: true },
        { frame: 10.5, render: true, center: false },
      ])
      expect(posed).toEqual([9.5, 10, 10.5])
      expect(exported.exportCamera()?.pos[0]).toBe(10)
      expect(camera.position.x).toBe(10) // put back at the center after the last subframe
      // A plain frame after it reads the live pose again.
      exported.exportFrame(11)
      expect(exported.exportCamera()?.pos[0]).toBe(11)
    })

    it('calls each subframe\'s `before` right before posing it (the script time)', () => {
      const { exported, calls } = blurredDouble()
      exported.beginExport({ width: 1920, height: 1080, camera: 'tp', pov: null, frame: 10, frameMs: 100 / 3 })
      calls.length = 0
      exported.exportFrame(10, [
        { frame: 9.75, render: true, center: false, before: () => calls.push('t1') },
        { frame: 10.25, render: true, center: true, before: () => calls.push('t2') },
      ])
      expect(calls.indexOf('t1')).toBe(1)
      expect(calls[calls.indexOf('t2') + 1]).toBe('settle')
    })

    it('supersampling renders at 2x through the pixel ratio and filters down through the accumulator; the end releases it', () => {
      const { exported, scene, acc, calls } = blurredDouble()
      const ratios: number[] = []
      Object.assign(scene.renderer, { setPixelRatio: (r: number) => { ratios.push(r) } })
      exported.beginExport({ width: 1920, height: 1080, camera: 'tp', pov: null, frame: 10, frameMs: 100 / 3, supersample: 2 })
      expect(ratios).toEqual([2])
      calls.length = 0
      exported.exportFrame(10)
      expect(acc.begun).toEqual([[100, 50, 2]]) // the file's size (the renderer's CSS size), at 2x
      expect(calls.filter((c) => c === 'add')).toHaveLength(1)
      exported.endExport()
      expect(acc.disposed()).toBe(1)
      expect(ratios[ratios.length - 1]).toBe(1) // the screen's own ratio is back
    })
  })

  describe('the game\'s auto exposure, metered per file frame on match time', () => {
    /** The double with the auto hooks recording into the main call list too. */
    function autoDouble() {
      const d = sceneDouble()
      const steps: [number, number][] = []
      const record = (name: string) => () => d.calls.push(name)
      Object.assign(d.scene, {
        autoExposureReset: record('autoReset'),
        autoExposureMeter: record('autoMeter'),
        autoExposureLand: record('autoLand'),
        autoExposureStep: (f: number, dt: number) => { d.calls.push('autoStep'); steps.push([f, dt]) },
      })
      return { ...d, steps }
    }

    it('beginExport resets it, so the first file frame takes its own metered target (no easing from the screen)', () => {
      const { exported, calls } = autoDouble()
      exported.beginExport({ width: 1920, height: 1080, camera: 'tp', pov: null, frame: 10, frameMs: 100 / 3 })
      expect(calls).toEqual(['autoReset'])
      exported.endExport()
      expect(calls).toEqual(['autoReset']) // endExport leaves it to the screen's own meter
    })

    it('meters, lands, and steps each file frame after its pose, before its draw: dt is the frame\'s MATCH duration', () => {
      const { exported, calls, steps } = autoDouble()
      exported.beginExport({ width: 1920, height: 1080, camera: 'tp', pov: null, frame: 10, frameMs: 100 / 3 })
      calls.length = 0
      exported.exportFrame(10)
      expect(calls).toEqual(['settle', 'avatars', 'camera', 'arms', 'retag', 'effects', 'autoMeter', 'autoLand', 'autoStep', 'shadows', 'render', 'screen', 'read'])
      expect(steps).toEqual([[10, 0]]) // first frame: the snap, no easing
      calls.length = 0
      exported.exportFrame(11)
      expect(calls).toEqual(['settle', 'avatars', 'camera', 'arms', 'retag', 'effects', 'autoMeter', 'autoLand', 'autoStep', 'shadows', 'render', 'screen', 'read']) // every file frame lands its own meter
      expect(steps[1]).toEqual([11, 2]) // one file frame of 33.3 ms of match is two of the law's 60 Hz frames
      exported.endExport()
    })

    it('a frame drawn again after a load wait re-meters at its pose and steps by zero (the same exposure)', () => {
      const { exported, calls, steps } = autoDouble()
      exported.beginExport({ width: 1920, height: 1080, camera: 'tp', pov: null, frame: 10, frameMs: 100 / 3 })
      calls.length = 0
      exported.exportFrame(10)
      calls.length = 0
      exported.exportFrame(10)
      expect(calls[0]).not.toBe('autoLand')
      expect(calls.filter((c) => c === 'autoMeter')).toHaveLength(1)
      expect(steps[1]).toEqual([10, 0])
      exported.endExport()
    })

    it('meters and steps a blurred file frame once, at the first render subframe\'s pose, before it draws', () => {
      const d = sceneDouble()
      const camera = new THREE.PerspectiveCamera()
      const acc = {
        begin: () => d.calls.push('begin'),
        add: () => d.calls.push('add'),
        resolve: () => { d.calls.push('resolve'); return { width: 100, height: 50 } },
        dispose: () => {},
      }
      const steps: [number, number][] = []
      Object.assign(d.scene, {
        camera,
        avatars: new Map(),
        action: { settle: () => d.calls.push('settle'), update: () => d.calls.push('effects'), labelPools: () => [] },
        placeCamera: (f: number, _dt: number) => { d.calls.push('camera'); camera.position.set(f, 0, 0) },
        readCamera: () => ({ pos: [camera.position.x, 0, 0], dir: [1, 0, 0], fov: 50, target: null }),
        autoExposureMeter: () => d.calls.push('autoMeter'),
        autoExposureStep: (f: number, dt: number) => { d.calls.push('autoStep'); steps.push([f, dt]) },
      })
      const exported = new ReplayExportScene3d(d.scene as never, () => acc)
      exported.beginExport({ width: 1920, height: 1080, camera: 'tp', pov: null, frame: 10, frameMs: 100 / 3 })
      d.calls.length = 0
      exported.exportFrame(10, [
        { frame: 9.75, render: true, center: false },
        { frame: 10, render: false, center: true },
        { frame: 10.25, render: true, center: false },
      ])
      const pose = ['settle', 'avatars', 'camera', 'arms', 'retag', 'effects']
      const drawn = ['shadows', 'render', 'screen', 'add']
      expect(d.calls).toEqual(['begin', ...pose, 'autoMeter', 'autoStep', ...drawn, ...pose, ...pose, ...drawn, 'resolve', 'read', 'screen'])
      expect(steps).toEqual([[10, 0]]) // one meter and step for the FILE frame, before its first render
      exported.endExport()
    })
  })

  describe('the scene\'s own overlays (Export3dSetup.overlays)', () => {
    const SETUP = { width: 4, height: 2, camera: 'fp' as const, pov: 'A', frame: 40, frameMs: 100 / 3 }
    const KILLS = [{ xuid: 'A', victimXuid: 'B' }, { xuid: 'B', victimXuid: 'C' }, { xuid: 'C', victimXuid: 'D' }]

    /** The double with a minimap, a HUD source and a HUD factory that records what it was built with and what it paints. */
    function overlayDouble(source: Partial<ExportHudScene> = {}, build?: () => Promise<unknown>) {
      const d = sceneDouble()
      const built: unknown[][] = []
      const painted: { ctx: unknown; view: { width: number; height: number }; frame: number }[] = []
      const makeHud = vi.fn(async (...args: unknown[]) => {
        built.push(args)
        await build?.()
        return (ctx: unknown, view: { width: number; height: number }, frame: number) => { d.calls.push('hud'); painted.push({ ctx, view, frame }) }
      })
      Object.assign(d.scene, {
        drawMinimap: () => d.calls.push('minimap'),
        hudSource: () => ({ doc: { matchId: 'm' }, kills: KILLS, players: NO_PLAYER_FILTER, locale: 'fr', playWindow: null, timeLimitMs: 600_000, callouts: null, killFeed: true, viewHeight: 500, ...source }),
        redReticle: () => false,
      })
      // A subframe average that only counts its adds, and a scene without players to tag.
      const accumulator = { begin: () => {}, add: () => d.calls.push('add'), resolve: () => ({ width: 4, height: 2 }), dispose: () => {} }
      Object.assign(d.scene, { avatars: new Map(), camera: new THREE.PerspectiveCamera() })
      Object.assign(d.scene.action, { labelPools: () => [] })
      const exported = new ReplayExportScene3d(d.scene as never, (() => accumulator) as never, makeHud as never)
      return { ...d, exported, makeHud, built, painted }
    }

    it('draws nothing of its own without the option: no minimap, no HUD, no HUD build', () => {
      const { exported, calls, makeHud } = overlayDouble()
      exported.beginExport(SETUP)
      expect(exported.exportHudPending(1000)).toBeNull()
      exported.exportFrame(42)
      expect(calls).not.toContain('minimap')
      expect(calls).not.toContain('hud')
      expect(makeHud).not.toHaveBeenCalled()
      exported.endExport()
    })

    it('draws the scene\'s radar over the render, before the frame is read back', () => {
      const { exported, calls } = overlayDouble()
      exported.beginExport({ ...SETUP, overlays: { minimap: true } })
      calls.length = 0
      exported.exportFrame(42)
      expect(calls.slice(-4)).toEqual(['render', 'minimap', 'screen', 'read'])
      exported.endExport()
      calls.length = 0
      exported.exportFrame(42) // after the export: the option is gone with it
      expect(calls).not.toContain('minimap')
    })

    it('draws the radar once per drawn subframe, so each one carries it into the average', () => {
      const { exported, calls } = overlayDouble()
      exported.beginExport({ ...SETUP, overlays: { minimap: true } })
      calls.length = 0
      exported.exportFrame(42, [{ frame: 41.9, render: true, center: false }, { frame: 42.1, render: true, center: true }])
      expect(calls.filter((c) => c === 'minimap')).toHaveLength(2)
      expect(calls.filter((c) => c === 'add')).toHaveLength(2)
      expect(calls.indexOf('minimap')).toBeLessThan(calls.indexOf('add'))
    })

    it('paints the HUD over the frame read back, at the file\'s size, on the frame\'s own canvas', async () => {
      const { exported, calls, painted, built, makeHud } = overlayDouble()
      exported.beginExport({ ...SETUP, overlays: { hud: true } })
      const pending = exported.exportHudPending(1000)
      expect(pending).not.toBeNull()
      expect(await pending).toBe(false) // built, not timed out
      expect(exported.exportHudPending(1000)).toBeNull()
      calls.length = 0
      const image = exported.exportFrame(42.5)
      expect(calls.slice(-2)).toEqual(['read', 'hud'])
      expect(painted).toHaveLength(1)
      expect(painted[0].view).toEqual({ width: 4, height: 2 })
      expect(painted[0].frame).toBe(42.5)
      expect((painted[0].ctx as { canvas: unknown }).canvas).toBe(image)
      // Built from what the scene holds: the document, the followed player, every kill, its locale and window.
      expect(makeHud).toHaveBeenCalledTimes(1)
      const [doc, pov, kills, playWindow, timeLimitMs, locale, options] = built[0] as [unknown, string, unknown[], unknown, unknown, string, Record<string, unknown>]
      expect(doc).toEqual({ matchId: 'm' })
      expect([pov, kills, playWindow, timeLimitMs, locale]).toEqual(['A', KILLS, null, 600_000, 'fr'])
      expect(options).toMatchObject({ aim: true, own: true, killFeed: true, callouts: null, liveViewHeight: 500 })
      expect(typeof options.redReticle).toBe('function')
      exported.endExport()
      expect(exported.exportHudPending(1000)).toBeNull()
    })

    it('draws a frame without the HUD while it loads, reports the load, and paints the next frame once it is built', async () => {
      let release = () => {}
      const { exported, painted } = overlayDouble({}, () => new Promise<void>((resolve) => { release = resolve }))
      exported.beginExport({ ...SETUP, overlays: { hud: true } })
      exported.exportFrame(42)
      expect(painted).toHaveLength(0)
      const pending = exported.exportHudPending(1000)
      expect(pending).not.toBeNull()
      release()
      expect(await pending).toBe(false)
      exported.exportFrame(42) // the host renders the frame again
      expect(painted).toHaveLength(1)
    })

    it('gives up waiting after the wait it is given, and says so', async () => {
      vi.useFakeTimers()
      try {
        const { exported } = overlayDouble({}, () => new Promise<void>(() => {}))
        exported.beginExport({ ...SETUP, overlays: { hud: true } })
        const pending = exported.exportHudPending(500)
        vi.advanceTimersByTime(500)
        expect(await pending).toBe(true)
      } finally {
        vi.useRealTimers()
      }
    })

    it('shows the HUD as the screen does: the followed player\'s own HUD only in first and third person, and not when he is hidden', async () => {
      const own = async (camera: 'fp' | 'tp' | 'free', players = NO_PLAYER_FILTER) => {
        const { exported, built } = overlayDouble({ players })
        exported.beginExport({ ...SETUP, camera, overlays: { hud: true } })
        await exported.exportHudPending(1000)
        exported.endExport()
        return built[0][6] as { aim: boolean; own: boolean }
      }
      expect(await own('fp')).toMatchObject({ aim: true, own: true })
      expect(await own('tp')).toMatchObject({ aim: false, own: true })
      expect(await own('free')).toMatchObject({ aim: false, own: false }) // score, clock and feed only
      expect(await own('fp', playerFilterOf({ hidden: ['A'] }))).toMatchObject({ own: false })
      expect(await own('fp', playerFilterOf({ solo: ['B'] }))).toMatchObject({ own: false })
      expect(await own('fp', playerFilterOf({ hidden: ['B'] }))).toMatchObject({ own: true })
    })

    it('keeps the kill feed to the lines whose players the host shows, and passes its kill-feed setting', async () => {
      const { exported, built } = overlayDouble({ players: playerFilterOf({ solo: ['B'] }), killFeed: false })
      exported.beginExport({ ...SETUP, overlays: { hud: true } })
      await exported.exportHudPending(1000)
      expect(built[0][2]).toEqual([KILLS[0], KILLS[1]]) // B is killer or victim; the C-D line leaves
      expect(built[0][6]).toMatchObject({ killFeed: false })
    })

    it('takes what the host gives in place of what the scene holds, and the host\'s lists still apply to its kills', async () => {
      const { exported, built } = overlayDouble({ players: playerFilterOf({ hidden: ['X'] }) })
      const kills = [{ xuid: 'X', victimXuid: 'X' }, { xuid: 'A', victimXuid: 'X' }]
      exported.beginExport({ ...SETUP, overlays: { hud: { kills: kills as never, locale: 'en-GB', timeLimitMs: null, playWindow: { startFrame: 5, endFrame: 9 } as never } } })
      await exported.exportHudPending(1000)
      expect(built[0].slice(2, 6)).toEqual([[kills[1]], { startFrame: 5, endFrame: 9 }, null, 'en'])
    })

    it('has no HUD without a followed player, as on screen', () => {
      const { exported, makeHud } = overlayDouble()
      exported.beginExport({ ...SETUP, pov: null, overlays: { hud: true } })
      expect(exported.exportHudPending(1000)).toBeNull()
      expect(makeHud).not.toHaveBeenCalled()
    })

    it('refuses a HUD it cannot build, before it takes the scene, instead of exporting without it', () => {
      const { exported, scene } = overlayDouble()
      Object.assign(scene, { hudSource: () => null })
      expect(() => exported.beginExport({ ...SETUP, overlays: { hud: true } })).toThrow(/HUD/)
      expect(exported.held).toBeNull()
    })

    it('throws the build\'s failure at the next frame, never a clip without its HUD', async () => {
      const { exported } = overlayDouble({}, () => Promise.reject(new Error('font failed')))
      exported.beginExport({ ...SETUP, overlays: { hud: true } })
      expect(await exported.exportHudPending(1000)).toBe(false)
      expect(() => exported.exportFrame(42)).toThrow('font failed')
    })
  })

  it('exportStepSeconds never runs backward', () => {
    expect(exportStepSeconds(10, 9, 33)).toBe(0)
    expect(exportStepSeconds(10, 11, 33)).toBeCloseTo(0.033, 9)
  })
})

describe('ReplayExportScene3d.listenerTrack', () => {
  // The drawn frames read back through the same jsdom doubles as above.
  beforeEach(() => {
    vi.stubGlobal('ImageData', FakeImageData)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      return { canvas: this, putImageData: () => {} } as never
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  /**
   * A double whose camera placement carries motion like the spring arm: third person eases its arm
   * toward full length by `dt`; first person sits at the eye and turns with the frame.
   */
  function cameraDouble(mode: 'fp' | 'tp') {
    const d = sceneDouble()
    const camera = new THREE.PerspectiveCamera()
    let arm = 0
    Object.assign(d.scene, {
      mode,
      camera,
      avatars: new Map(),
      action: { settle: () => {}, update: () => {}, labelPools: () => [] },
      placeCamera: (f: number, dt: number) => {
        const eye = new THREE.Vector3(f, 0.62 + f / 100, -f / 2)
        const dir = new THREE.Vector3(Math.cos(f / 10), 0, -Math.sin(f / 10))
        if (mode === 'tp') {
          arm += (2 - arm) * Math.min(1, dt * 5)
          eye.addScaledVector(dir, -arm)
        }
        camera.position.copy(eye)
        camera.lookAt(eye.clone().add(dir))
        camera.updateMatrixWorld()
      },
      saveCameraMotion: () => {
        const saved = { arm, position: camera.position.clone(), quaternion: camera.quaternion.clone() }
        return () => {
          arm = saved.arm
          camera.position.copy(saved.position)
          camera.quaternion.copy(saved.quaternion)
          camera.updateMatrixWorld()
        }
      },
    })
    return { exported: new ReplayExportScene3d(d.scene as never), camera }
  }

  for (const mode of ['fp', 'tp'] as const) {
    it(`gives the listener of the very camera each drawn frame uses (${mode})`, () => {
      const { exported, camera } = cameraDouble(mode)
      exported.beginExport({ width: 1920, height: 1080, camera: mode, pov: 'A', frame: 10, frameMs: 100 / 3 })
      const frames = [10, 11, 12, 13.5, 15]
      const track = exported.listenerTrack(frames.map((frame) => ({ frame })))
      // Then the frames are drawn: each one's camera, read as the page reads its own.
      const drawn = frames.map((f) => {
        exported.exportFrame(f)
        return listenerOfCamera(camera)
      })
      expect(track).toHaveLength(frames.length)
      track.forEach((l, i) => {
        expect(l.x).toBeCloseTo(drawn[i].x, 9)
        expect(l.y).toBeCloseTo(drawn[i].y, 9)
        expect(l.z).toBeCloseTo(drawn[i].z as number, 9)
        expect(l.heading).toBeCloseTo(drawn[i].heading, 9)
      })
    })
  }

  it('runs each step\'s `before` first (a script\'s time)', () => {
    const { exported } = cameraDouble('fp')
    exported.beginExport({ width: 1920, height: 1080, camera: 'fp', pov: 'A', frame: 0, frameMs: 100 / 3 })
    const seen: number[] = []
    exported.listenerTrack([{ frame: 1, before: () => seen.push(1) }, { frame: 2, before: () => seen.push(2) }])
    expect(seen).toEqual([1, 2])
  })
})
