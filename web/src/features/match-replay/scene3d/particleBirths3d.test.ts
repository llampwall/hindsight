// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { packPrt3, prt3GpuReasons } from './prt3Gpu3d'
import { FN_CONSTANT, MAX_LIVE_PER_SYSTEM, simulateOnce, simulateSystem, type IdleSystem, type LiveParticle } from './weaponIdleEffects3dModel'

const k = (min: number, max = min) => ({ type: FN_CONSTANT, input: 1, rangeInput: 3, min, max, ...(max !== min ? { ranged: true } : {}) })
function system(start: number, rate: number, seconds: number, life: ReturnType<typeof k>): IdleSystem {
  return {
    particle: 'p', event: 0, eventFlags: 0, eventDelay: [0, 0], eventDuration: [seconds, 0], flags: 0, coordinateSystem: 0, cameraMode: 0, location: '', sizeScale: 1, appearance: 0,
    emitter: { shape: 0, emitterFlags: 0, axisScale: [1, 1, 1], direction: [1, 0, 0], startingInterpolant: [0, 0, 0], properties: { startingCount: k(start), emissionRate: k(rate), lifespan: life, size: k(1) } },
    render: { billboard: 0 },
  } as unknown as IdleSystem
}
const inputs = { scaleA: 1, scaleB: 1, cameraDistance: 0 }
const ages = (out: LiveParticle[]) => out.map((p) => p.age)
const loopAt = (s: IdleSystem, t: number) => simulateSystem(s, t, 7, 0, inputs, [], 0)

describe('an effect emits all through its loop, not its first 64 particles alone', () => {
  it('a long loop still emits near its end (48 a second over 9.3 s, 1 s lives)', () => {
    for (const t of [0.5, 2, 5, 9]) {
      const live = Math.round(48 * Math.min(t, 1))
      expect(loopAt(system(0, 48, 9.3, k(1)), t).length).toBe(live)
      expect(simulateOnce(system(0, 48, 9.3, k(1)), t, 7, 0, inputs, []).length).toBe(live)
    }
  })

  it('a burst of 100 draws 100', () => {
    expect(loopAt(system(100, 0, 0.1, k(0.3)), 0.05).length).toBe(100)
    expect(simulateOnce(system(100, 0, 0.1, k(0.3)), 0.05, 7, 0, inputs, []).length).toBe(100)
  })

  it('passing over the dead changes no particle: the same as looking at every birth', () => {
    // The debug instrument's count looks at every birth, so it is the reference.
    for (const [start, rate, seconds, life] of [[0, 48, 9.3, k(1)], [50, 100, 0.2, k(0.5)], [4, 50, 5, k(0.1, 0.2)], [1, 7, 3, k(0.4)], [3, 160, 0.8, k(0.2, 1.1)]] as const) {
      const s = system(start, rate, seconds, life)
      for (let t = 0; t < seconds + 1.2; t += 0.037) {
        const all = simulateOnce(s, t, 11, 2, inputs, [], Infinity, { spawned: 0 })
        expect(simulateOnce(s, t, 11, 2, inputs, [])).toEqual(all)
      }
    }
  })

  it('keeps the newest when more could live than a pool holds', () => {
    const out = simulateOnce(system(0, 1000, 5, k(3)), 4, 7, 0, inputs, [])
    expect(out.length).toBe(MAX_LIVE_PER_SYSTEM)
    expect(Math.min(...ages(out))).toBeLessThan(0.01)
    expect(loopAt(system(0, 1000, 5, k(3)), 4).length).toBe(MAX_LIVE_PER_SYSTEM)
  })

  it('the card draws a loop as large as the data asks, and no larger', () => {
    for (const [start, rate, seconds, per] of [[0, 48, 9.3, 447], [100, 0, 0.1, 100], [4, 10, 2, 24]] as const) {
      const s = system(start, rate, seconds, k(1))
      expect(prt3GpuReasons(s, true)).not.toContain('birthsPerLoop')
      expect(packPrt3(s, 0).per).toBe(per)
    }
    expect(prt3GpuReasons(system(0, 5000, 2, k(1)), false)).toContain('birthsPerLoop')
  })
})
