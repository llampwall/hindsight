// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { expect, test } from 'vitest'

import { strongestVolume, volumeFade, type ReflectionVolume } from './gameReflections3d'

// The combination written out share by share, as the game's shader does it: what the one-pass version must equal.
function fadeInFull(v: ReflectionVolume, p: readonly [number, number, number]): number {
  if (!v.active) return 0
  const q = [0, 1, 2].map((i) => (p[i] - v.center[i]) / v.extents[i])
  let f: number
  if (v.shape === 'sphere') {
    const len = Math.hypot(q[0], q[1], q[2])
    if (len >= 1) return 0
    const r = v.blendDistance / v.extents[2]
    f = r === 0 ? 1 : Math.min((1 - len) / r, 1)
  } else {
    if (q.some((x) => Math.abs(x) >= 1)) return 0
    const r = v.extents.map((e) => v.blendDistance / e)
    f = 1
    if (r.every((x) => x !== 0)) for (let i = 0; i < 3; i++) f *= Math.min((1 - Math.abs(q[i])) / r[i], 1)
  }
  return f * f * (3 - 2 * f)
}

function strongestInFull(volumes: readonly (ReflectionVolume | null)[], p: readonly [number, number, number], usable: (i: number) => boolean = () => true): { index: number; share: number } | null {
  // `usable(i)` leaves out a probe that did not load (weight 0, as if absent).
  const weights = volumes.map((v, i) => (v && usable(i) ? fadeInFull(v, p) : 0))
  const layered = (i: number) => (volumes[i]?.priority ?? 0) !== 0
  // Priority-0 weights sum (C = sum w c, W = sum w).
  const shares = weights.map((w, i) => (layered(i) ? 0 : w))
  let total = shares.reduce((s, w) => s + w, 0)
  // The last nonzero-priority volume with a weight wo is laid over: wo > 1 replaces everything,
  // otherwise C = C + wo (co - C), W = W + wo (1 - W).
  let over = -1
  weights.forEach((w, i) => { if (w > 0 && layered(i)) over = i })
  if (over >= 0) {
    const wo = weights[over]
    if (wo > 1) {
      shares.fill(0)
      shares[over] = 1
      total = 1
    } else {
      for (let i = 0; i < shares.length; i++) shares[i] *= 1 - wo
      shares[over] = wo
      total += wo * (1 - total)
    }
  }
  // W > 1 normalizes.
  if (total > 1) for (let i = 0; i < shares.length; i++) shares[i] /= total
  let best: { index: number; share: number } | null = null
  shares.forEach((share, index) => { if (share > 0 && (!best || share > best.share)) best = { index, share } })
  return best
}

/** A repeatable random number, 0 to 1. */
function random(seed: number): () => number {
  let a = seed
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

test('one pass over the volumes picks the probe and share the full combination does', () => {
  const r = random(7)
  let held = 0
  let layered = 0
  for (let map = 0; map < 60; map++) {
    const volumes = Array.from({ length: 1 + Math.floor(r() * 14) }, () => r() < 0.1 ? null : ({
      active: r() > 0.1, shape: r() < 0.4 ? 'sphere' : 'box', priority: r() < 0.3 ? 1 + Math.floor(r() * 3) : 0, blendDistance: r() < 0.2 ? 0 : r() * 4,
      center: [r() * 10, r() * 10, r() * 10], extents: [1 + r() * 8, 1 + r() * 8, 1 + r() * 8],
    } as unknown as ReflectionVolume))
    const usable = (i: number) => i % 5 !== 3
    for (let k = 0; k < 100; k++) {
      const p: [number, number, number] = [r() * 12 - 1, r() * 12 - 1, r() * 12 - 1]
      for (const v of volumes) if (v) expect(volumeFade(v, p)).toBeCloseTo(fadeInFull(v, p), 12)
      const want = strongestInFull(volumes, p, usable)
      const got = strongestVolume(volumes, p, usable)
      expect(got?.index).toBe(want?.index)
      if (want && got) { held++; if (volumes[want.index]!.priority !== 0) layered++; expect(got.share).toBeCloseTo(want.share, 12) }
    }
  }
  // Both kinds of answer were met.
  expect(held).toBeGreaterThan(1000)
  expect(layered).toBeGreaterThan(100)
})
