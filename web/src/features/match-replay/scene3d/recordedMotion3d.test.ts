// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { decodeFullRate, type ReplayFullRateReady } from '@/lib/replay/replayFullRate'
import { fineLifePoints } from './fineTracks3d'
import { recordedMotion, TICK_MS } from './recordedMotion3d'

const FRAME = 33
const CELL = 0.0155
/** A run at `speed` along x as the film writes it: cells of the grid, whole milliseconds of a jittery clock. */
function run(speed: number, n: number, vel: (i: number) => number = () => speed): ReplayFullRateReady {
  const at = Array.from({ length: n }, (_, i) => i)
  const zero = at.map(() => 0)
  return {
    t: at.map((i) => Math.floor(i * TICK_MS + (i % 3) * 0.3) / FRAME),
    x: at.map((i) => Math.round(Math.round((i * speed) / 60 / CELL) * CELL * 100) / 100),
    y: zero, z: zero, gaps: [], aimT: [], h: [], p: [], vel: { frameMs: FRAME, x: at.map(vel), y: zero, z: zero },
  }
}
const speeds = (m: { t: number[]; x: number[] }) => m.x.slice(1).map((x, i) => ((x - m.x[i]) / ((m.t[i + 1] - m.t[i]) * FRAME)) * 1000)
const spread = (v: number[]) => Math.max(...v) - Math.min(...v)

describe('recordedMotion', () => {
  it('moves a runner at his recorded velocity, within a cell of every recorded position', () => {
    const fr = run(2.5, 120), made = recordedMotion(fr)
    expect(spread(speeds(fr))).toBeGreaterThan(0.9)
    expect(spread(speeds(made))).toBeLessThan(0.1)
    made.x.forEach((x, i) => expect(Math.abs(x - fr.x[i])).toBeLessThan(CELL))
    made.t.forEach((t, i) => expect(Math.abs(t - fr.t[i]) * FRAME).toBeLessThan(1))
  })
  it('keeps a velocity the film does not send again', () => {
    const made = recordedMotion(run(2.5, 120, (i) => i % 4 ? NaN : 2.5))
    expect(spread(speeds(made))).toBeLessThan(0.1)
  })
  it('stops where he stops', () => {
    const fr = run(3, 60)
    for (let i = 30; i < 60; i++) { fr.x[i] = fr.x[30]; fr.vel!.x[i] = 0 }
    const made = recordedMotion(fr)
    expect(Math.abs(made.x[59] - made.x[35])).toBeLessThan(0.002)
    expect(Math.abs(made.x[59] - fr.x[30])).toBeLessThan(CELL)
  })
  it('leaves a teleport where the film puts it', () => {
    const fr = run(2.5, 60)
    for (let i = 30; i < 60; i++) fr.x[i] += 8
    const made = recordedMotion(fr)
    expect(Math.abs(made.x[29] - fr.x[29])).toBeLessThan(CELL)
    expect(Math.abs(made.x[30] - fr.x[30])).toBeLessThan(CELL)
  })
  it('is the records themselves in a document without velocity', () => {
    const { vel: _, ...old } = run(2.5, 10)
    expect(recordedMotion(old)).toBe(old)
    expect(fineLifePoints(old).map((p) => p.x)).toEqual(old.x)
  })
})

describe('the velocity columns', () => {
  it('are read onto the positions they came with', () => {
    const fr = decodeFullRate({ t: [0, 17, 16], x: [0, 4, 4], y: [0, 0, 0], z: [0, 0, 0], velT: [0, 33], vx: [2500, -500], vy: [0, 0], vz: [0, 10] }, FRAME)
    expect(fr.vel).toEqual({ frameMs: FRAME, x: [2.5, NaN, 2], y: [0, NaN, 0], z: [0, NaN, 0.01] })
  })
})
