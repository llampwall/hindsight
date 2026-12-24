// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { GLIDE_TUNING } from './scrubMotion'
import { useScrubMotion, type ScrubMotionDeps } from './useScrubMotion'

const FPS = 30
/** The page's frame requests, run by hand: one entry per pending frame. */
const frames = vi.hoisted(() => ({ pending: new Map<number, (now: number) => void>(), next: 1, now: 0 }))
vi.mock('../lib/frameClock', () => ({
  requestFrame: (cb: (now: number) => void) => { frames.pending.set(frames.next, cb); return frames.next++ },
  cancelFrame: (id: number) => { frames.pending.delete(id) },
}))

beforeEach(() => {
  frames.pending.clear()
  frames.now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => frames.now)
})
afterEach(() => vi.restoreAllMocks())

/** Runs one display frame, 1/60 s later. */
function tick() {
  frames.now += 1000 / 60
  const due = [...frames.pending.values()]
  frames.pending.clear()
  for (const cb of due) cb(frames.now)
}

/** Runs frames until the motion ends; the pictures it showed. */
function runOut(shown: number[], max = 5000): number[] {
  for (let i = 0; i < max && frames.pending.size > 0; i++) act(tick)
  expect(frames.pending.size).toBe(0)
  return shown
}

function setup(over: Partial<ScrubMotionDeps> = {}) {
  const shown: number[] = []
  const frameRef = { current: 0 }
  const setPlaying = vi.fn()
  const soundSeek = vi.fn()
  const deps: ScrubMotionDeps = {
    frameCount: 18_001, fps: FPS, frameRef, setFrame: (f) => { shown.push(f) }, playing: false, setPlaying, soundSeek, ...over,
  }
  const hook = renderHook((p: ScrubMotionDeps) => useScrubMotion(p), { initialProps: deps })
  return { hook, deps, frameRef: deps.frameRef, shown, setPlaying, soundSeek }
}

it('a glide plays through the frames between and lands exactly on the target', () => {
  const { hook, frameRef, shown, soundSeek } = setup()
  act(() => hook.result.current.glideTo(120))
  expect(hook.result.current.active).toBe(true)
  expect(hook.result.current.target.get()).toBe(120)
  expect(frameRef.current).toBe(0) // it never jumps
  runOut(shown)
  expect(shown.length).toBeGreaterThan(10)
  expect([...shown].sort((a, b) => a - b)).toEqual(shown)
  expect(frameRef.current).toBe(120)
  expect(soundSeek).toHaveBeenLastCalledWith(4000)
  expect(hook.result.current.active).toBe(false)
  expect(hook.result.current.target.get()).toBe(-1)
  expect(hook.result.current.rate.get()).toBe(0)
})

it('a drag keeps one frame pending and heads for the latest spot', () => {
  const { hook, frameRef, shown } = setup()
  act(() => { hook.result.current.glideTo(300); hook.result.current.glideTo(600) })
  expect(frames.pending.size).toBe(1)
  act(tick)
  act(() => hook.result.current.glideTo(90))
  expect(frames.pending.size).toBe(1)
  expect(hook.result.current.heading()).toBe(90)
  runOut(shown)
  expect(frameRef.current).toBe(90)
})

it('a new glide in the same moment as a landing still runs', () => {
  const { hook, frameRef, shown } = setup()
  act(() => hook.result.current.glideTo(0.5))
  // React has not rendered the landing yet when the next drag move arrives.
  act(() => { tick(); hook.result.current.glideTo(60) })
  expect(hook.result.current.active).toBe(true)
  runOut(shown)
  expect(frameRef.current).toBe(60)
  expect(hook.result.current.active).toBe(false)
})

it('a cut goes straight there and ends a running glide', () => {
  const { hook, frameRef, shown } = setup()
  act(() => hook.result.current.glideTo(9000))
  act(() => hook.result.current.cut(200))
  expect(shown).toEqual([200])
  expect(frameRef.current).toBe(200)
  expect(frames.pending.size).toBe(0)
  expect(hook.result.current.active).toBe(false)
})

it('a click just inside the limit glides, one just past it cuts, and a drag past it still glides', () => {
  const limit = GLIDE_TUNING.capX * GLIDE_TUNING.settleS * FPS
  const near = setup()
  act(() => near.hook.result.current.seekTo(limit))
  expect(near.frameRef.current).toBe(0)
  expect(near.hook.result.current.active).toBe(true)
  runOut(near.shown)
  expect(near.frameRef.current).toBe(limit)
  const far = setup()
  act(() => far.hook.result.current.seekTo(limit + 1))
  expect(far.shown).toEqual([limit + 1])
  expect(far.hook.result.current.active).toBe(false)
  act(() => far.hook.result.current.glideTo(9000))
  expect(far.frameRef.current).toBe(limit + 1)
  expect(far.hook.result.current.active).toBe(true)
  // Measured from where the picture is now: the same spot, now far from the glide, cuts and ends it.
  act(() => far.hook.result.current.seekTo(9000))
  expect(far.frameRef.current).toBe(9000)
  expect(far.hook.result.current.active).toBe(false)
})

it('the limit is to the edge of the range, not to a spot past it', () => {
  const { hook, frameRef } = setup({ range: { f0: 300, f1: 600 }, frameRef: { current: 450 } })
  act(() => hook.result.current.seekTo(9000))
  expect(frameRef.current).toBe(450)
  expect(hook.result.current.target.get()).toBe(600)
})

it('a shuttle runs backward and stops at the start of the film', () => {
  const { hook, frameRef, shown, setPlaying } = setup({ frameRef: { current: 30 } })
  act(() => hook.result.current.shuttle(-1))
  expect(setPlaying).toHaveBeenLastCalledWith(false)
  act(tick)
  expect(hook.result.current.rate.get()).toBe(-1)
  act(() => hook.result.current.shuttle(-1))
  act(tick)
  expect(hook.result.current.rate.get()).toBe(-2)
  runOut(shown)
  expect(frameRef.current).toBe(0)
  expect(hook.result.current.active).toBe(false)
})

it('a leaving page leaves no frame pending', () => {
  const { hook } = setup()
  act(() => hook.result.current.glideTo(9000))
  hook.unmount()
  expect(frames.pending.size).toBe(0)
})

// The page's range (a saved clip, a review): nothing leaves it.
it('a glide and a cut past the range land on its edges', () => {
  const { hook, frameRef, shown } = setup({ range: { f0: 300, f1: 600 }, frameRef: { current: 450 } })
  act(() => hook.result.current.glideTo(9000))
  expect(hook.result.current.target.get()).toBe(600)
  runOut(shown)
  expect(frameRef.current).toBe(600)
  act(() => hook.result.current.glideTo(0))
  runOut(shown)
  expect(frameRef.current).toBe(300)
  act(() => hook.result.current.cut(9000))
  expect(frameRef.current).toBe(600)
  act(() => hook.result.current.cut(0))
  expect(frameRef.current).toBe(300)
  expect(Math.min(...shown)).toBeGreaterThanOrEqual(300)
  expect(Math.max(...shown)).toBeLessThanOrEqual(600)
})

it('a glide inside the range lands on the frame asked for', () => {
  const { hook, frameRef, shown } = setup({ range: { f0: 300, f1: 600 }, frameRef: { current: 300 } })
  act(() => hook.result.current.glideTo(480))
  runOut(shown)
  expect(frameRef.current).toBe(480)
})

it('a range that shrinks under a running glide still holds it', () => {
  const { hook, deps, frameRef, shown } = setup({ range: { f0: 0, f1: 6000 } })
  act(() => hook.result.current.glideTo(6000))
  act(tick)
  hook.rerender({ ...deps, range: { f0: 0, f1: 400 } })
  runOut(shown)
  expect(frameRef.current).toBe(400)
})

it('a shuttle stops at the range\'s edges, not the film\'s', () => {
  const { hook, frameRef, shown } = setup({ range: { f0: 300, f1: 600 }, frameRef: { current: 330 } })
  act(() => hook.result.current.shuttle(-1))
  runOut(shown)
  expect(frameRef.current).toBe(300)
  expect(hook.result.current.active).toBe(false)
})

it('a frame past the film is held to its last frame', () => {
  const { hook, frameRef } = setup({ frameCount: 100 })
  act(() => hook.result.current.cut(500))
  expect(frameRef.current).toBe(99)
})

it('a glide on a paused film never starts playback', () => {
  const { hook, frameRef, shown, setPlaying } = setup({ playing: false })
  act(() => hook.result.current.glideTo(240))
  runOut(shown)
  expect(frameRef.current).toBe(240)
  expect(setPlaying).not.toHaveBeenCalled()
})

it('while the film must stand still a running glide ends, a click cuts and the shuttle does nothing', () => {
  const { hook, deps, frameRef, shown, setPlaying } = setup()
  act(() => hook.result.current.glideTo(9000))
  act(tick)
  hook.rerender({ ...deps, still: true })
  expect(frames.pending.size).toBe(0)
  expect(hook.result.current.active).toBe(false)
  shown.length = 0
  act(() => hook.result.current.glideTo(240))
  expect(shown).toEqual([240])
  expect(frameRef.current).toBe(240)
  act(() => hook.result.current.shuttle(1))
  expect(setPlaying).not.toHaveBeenCalled()
  expect(frames.pending.size).toBe(0)
})