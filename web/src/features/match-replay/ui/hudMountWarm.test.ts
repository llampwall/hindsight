// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it, vi } from 'vitest'
import type { ReplayTrackReady } from '@/lib/replay/replayNormalize'
import { guardHudScene, hudWarmFrame } from './hudMountWarm'

function fakeScene() {
  return {
    calls: [] as unknown[][],
    hudLight(slot: string, ...rest: unknown[]) { this.calls.push(['hudLight', slot, ...rest]) },
    hudLightSurface(slot: string, ...rest: unknown[]) { this.calls.push(['hudLightSurface', slot, ...rest]) },
    redReticle: vi.fn(() => true),
  }
}

describe('guardHudScene', () => {
  it('holds the HUD light during the load and replays the latest call per slot at release', () => {
    const scene = fakeScene()
    const guard = guardHudScene({ current: scene })
    const held = guard.ref.current!
    held.hudLight('reticle', 'a')
    held.hudLight('reticle', 'b')
    held.hudLight('shield', 'c')
    held.hudLightSurface('shield', 'd')
    expect(scene.calls).toEqual([])
    expect(guard.holding()).toBe(true)
    guard.release()
    expect(guard.holding()).toBe(false)
    expect(scene.calls).toEqual([['hudLight', 'reticle', 'b'], ['hudLight', 'shield', 'c'], ['hudLightSurface', 'shield', 'd']])
    held.hudLight('corner', 'e')
    expect(scene.calls.at(-1)).toEqual(['hudLight', 'corner', 'e'])
    guard.release()
    expect(scene.calls).toHaveLength(4)
  })

  it('passes reads through and keeps one wrapper per scene', () => {
    const scene = fakeScene()
    const ref = { current: scene as ReturnType<typeof fakeScene> | null }
    const guard = guardHudScene(ref)
    expect(guard.ref.current).toBe(guard.ref.current)
    expect(guard.ref.current!.redReticle()).toBe(true)
    ref.current = null
    expect(guard.ref.current).toBeNull()
  })
})

describe('hudWarmFrame', () => {
  const life = (start: number, end: number) => ({ points: [], startFrame: start, endFrame: end } as unknown as ReplayTrackReady)
  const lives = [life(300, 400), life(100, 200)]
  it('reads the follow alive: the frame itself, else his next life, else his first', () => {
    expect(hudWarmFrame(undefined, 5)).toBe(5)
    expect(hudWarmFrame(lives, 150)).toBe(150)
    expect(hudWarmFrame(lives, 0)).toBe(100)
    expect(hudWarmFrame(lives, 250)).toBe(300)
    expect(hudWarmFrame(lives, 500)).toBe(100)
  })
})
