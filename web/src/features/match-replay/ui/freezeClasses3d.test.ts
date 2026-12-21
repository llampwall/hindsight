// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, beforeEach, expect, it } from 'vitest'

import { CLASS_LEAD_MS, callerFrame, classCauses, freezeClassCounts, freezeClassesIn, freezeClassesInstalled, installFreezeClasses } from './freezeClasses3d'
import { FreezeWatch3d } from './freezeWatch3d'

type W = { __it3dState?: unknown; __it3dFreezeClasses?: Window['__it3dFreezeClasses']; BaseAudioContext?: unknown; ConvolverNode?: unknown; createImageBitmap?: unknown }
const w = window as unknown as W

const realGetContext = HTMLCanvasElement.prototype.getContext
let shown = false
const ends: (() => void)[] = []

beforeEach(() => {
  shown = false
  // jsdom has no 2D canvas: a fake context that paints nothing.
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    const self = this as HTMLCanvasElement & { __ctx?: object }
    self.__ctx ??= { canvas: this, fillRect() {}, drawImage() {}, putImageData() {}, fill() {} }
    return self.__ctx
  } as typeof realGetContext
})

afterEach(() => {
  while (ends.length) ends.pop()!()
  HTMLCanvasElement.prototype.getContext = realGetContext
  delete w.__it3dState
})

const install = () => { const end = installFreezeClasses({ shown: () => ({ shown, matchId: 'm1' }) }); ends.push(end); return end }

it('patches nothing with diagnostics off (no watch, or a watch not observing), and puts every patch back', () => {
  const before = HTMLCanvasElement.prototype.getContext
  const watch = new FreezeWatch3d({ post: () => {}, observe: false })
  expect(freezeClassesInstalled()).toBe(false)
  expect(HTMLCanvasElement.prototype.getContext).toBe(before)
  expect(w.__it3dFreezeClasses).toBeUndefined()
  watch.dispose()
  const end = installFreezeClasses()
  expect(HTMLCanvasElement.prototype.getContext).not.toBe(before)
  expect(w.__it3dFreezeClasses).toBeDefined()
  end()
  expect(freezeClassesInstalled()).toBe(false)
  expect(HTMLCanvasElement.prototype.getContext).toBe(before)
  expect(w.__it3dFreezeClasses).toBeUndefined()
})

function drawReticle(canvas: HTMLCanvasElement) {
  ;(canvas.getContext('2d') as CanvasRenderingContext2D).fillRect(0, 0, 1, 1)
}

it('records a canvas first paint per size only once the match shows, owned by its kind and caller', () => {
  install()
  const canvas = document.createElement('canvas')
  canvas.setAttribute('data-hud-reticle', '')
  canvas.width = 64; canvas.height = 64
  drawReticle(canvas) // during the load: a warm paint
  shown = true
  drawReticle(canvas) // same size: already painted
  expect(freezeClassCounts().canvases).toBe(0)
  canvas.width = 128
  drawReticle(canvas)
  drawReticle(canvas)
  const counts = freezeClassCounts()
  expect(counts.canvases).toBe(1)
  const [owner] = Object.keys(counts.canvasOwners)
  expect(owner).toMatch(/^hud-reticle @ drawReticle \(freezeClasses3d\.test\.ts:\d+\)$/)
  expect(w.__it3dFreezeClasses!.counts().canvases).toBe(1)
})

it('records images made into bitmaps and decoded, and audio decoded and convolver buffers set', async () => {
  w.createImageBitmap = () => Promise.resolve({} as ImageBitmap)
  const decode = HTMLImageElement.prototype.decode
  HTMLImageElement.prototype.decode = () => Promise.resolve()
  class FakeContext { decodeAudioData() { return Promise.resolve({ duration: 2.5 }) } }
  class FakeConvolver { private b: unknown = null; get buffer() { return this.b } set buffer(v) { this.b = v } }
  w.BaseAudioContext = FakeContext
  w.ConvolverNode = FakeConvolver
  try {
    install()
    shown = true
    await (window.createImageBitmap as (b: Blob) => Promise<ImageBitmap>)(new Blob([], { type: 'image/png' }))
    const img = document.createElement('img')
    img.src = 'http://x/icons/grenade_frag.png?v=2'
    await img.decode()
    await (new FakeContext() as unknown as BaseAudioContext).decodeAudioData(new ArrayBuffer(8))
    ;(new FakeConvolver() as unknown as ConvolverNode).buffer = { duration: 1.2 } as AudioBuffer
    const c = freezeClassCounts()
    expect(c).toMatchObject({ images: 2, audio: 1, audioSeconds: 2.5, convolvers: 1 })
    expect(c.imageNames).toEqual({ 'blob image/png': 1, 'grenade_frag.png': 1 })
  } finally {
    delete w.createImageBitmap
    delete w.BaseAudioContext
    delete w.ConvolverNode
    HTMLImageElement.prototype.decode = decode
  }
})

it('takes the entries inside a freeze window, with the lead before it, audio by overlap', () => {
  const from = {
    canvases: [{ at: 700, w: 1, h: 1, owner: 'early' }, { at: 1000 - CLASS_LEAD_MS, w: 1, h: 1, owner: 'lead' }, { at: 1500, w: 1, h: 1, owner: 'in' }, { at: 2100, w: 1, h: 1, owner: 'after' }],
    images: [{ at: 1999, name: 'in.png', via: 'img', bytes: 10, w: null, h: null }, { at: 2001, name: 'after.png', via: 'img', bytes: 10, w: null, h: null }],
    audio: [{ at: 0, end: 700, seconds: 1, ms: 700, convolver: false }, { at: 300, end: 1200, seconds: 2, ms: 900, convolver: false }],
  }
  const got = freezeClassesIn(1000, 2000, from)
  expect(got.canvases.map((c) => c.owner)).toEqual(['lead', 'in'])
  expect(got.images.map((i) => i.name)).toEqual(['in.png'])
  expect(got.audio.map((a) => a.seconds)).toEqual([2])
})

it('labels each class in the watch style', () => {
  expect(classCauses({
    canvases: [{ at: 0, w: 128, h: 64, owner: 'hud-reticle @ draw (index.js:1)' }, { at: 1, w: 8, h: 8, owner: 'x' }, { at: 2, w: 8, h: 8, owner: 'y' }],
    images: [{ at: 0, name: 'frag.png', via: 'img', bytes: 1, w: null, h: null }],
    audio: [{ at: 0, end: 1, seconds: 1.25, ms: 1, convolver: false }, { at: 0, end: 1, seconds: 2, ms: 1, convolver: false }, { at: 0, end: 1, seconds: 3, ms: 1, convolver: true }],
  })).toEqual([
    'first canvas paint: hud-reticle @ draw (index.js:1) 128x64 (+2 more)',
    'image decoded: frag.png',
    'audio decoded: 2 buffers, 3.3 s (+convolver)',
  ])
  expect(classCauses({ canvases: [], images: [], audio: [{ at: 0, end: 1, seconds: 4, ms: 1, convolver: true }] })).toEqual(['audio decoded: convolver buffer, 4 s'])
  expect(classCauses({ canvases: [], images: [], audio: [] })).toEqual([])
})

it('reads a V8 frame as function and file', () => {
  const stack = 'Error\n    at thunk (http://h/assets/index-abc.js:1:2)\n    at Ab (http://h/assets/index-abc.js:4050:59871)\n    at http://h/assets/hud.js:7:9'
  expect(callerFrame(stack, 1)).toBe('Ab (index-abc.js:4050)')
  expect(callerFrame(stack, 2)).toBe('(anonymous) (hud.js:7)')
  expect(callerFrame(stack, 5)).toBe('?')
})

it("a freeze names the canvas painted in it and carries it in the record's added fields", () => {
  w.__it3dState = { matchId: 'm', match: { stage: 'ready' } }
  const posts: { path: string; body: unknown }[] = []
  const watch = new FreezeWatch3d({ post: (path, body) => { posts.push({ path, body }) }, origin: 0, observe: false, classes: true })
  expect(freezeClassesInstalled()).toBe(true)
  const t0 = performance.now()
  const canvas = document.createElement('canvas')
  canvas.className = 'hud-damage'
  drawReticle(canvas)
  watch.frame(t0 - 100, 10, 20)
  watch.frame(t0 + 400, 30, 20)
  watch.dispose()
  expect(freezeClassesInstalled()).toBe(false)
  const freeze = posts.filter((p) => p.path === '/api/freezes').flatMap((p) => (p.body as { freezes: Record<string, unknown>[] }).freezes)[0]
  expect((freeze.causes as string[]).some((c) => /^first canvas paint: canvas\.hud-damage @ drawReticle \(.+\) 300x150$/.test(c))).toBe(true)
  expect((freeze.added as { canvases: { w: number; h: number }[] }).canvases).toMatchObject([{ w: 300, h: 150 }])
  expect(freeze).toMatchObject({ matchId: 'm', stage: 'ready' })
})
