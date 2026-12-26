// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * firstPersonViewAim3d.test.ts — the first-person camera looks along the film's full-rate aim,
 * sample for sample (`Tracks3d.viewAim`, `ReplayCamera3d.placeCamera`).
 *
 * The bump stands for the per-shot view kick the game writes into the recorded aim (the Library,
 * 33 rocket shots: the film's pitch rises a median 2.29 degrees 0.20 s after the shot): 2.3
 * degrees at 0.2 s after a shot, back to rest by 0.4 s, sampled at 60 Hz. The positions come at
 * 30 Hz, half an aim tick off the aim's instants, so no aim sample sits on a position instant.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'

import type { ReplayFullRateReady } from '@/lib/replay/replayFullRate'
import { testReplayDoc } from '../test/testDoc'
import { ReplayCamera3d } from './replayCamera3d'
import { buildTracks3d } from './tracks3d'

const FRAME_MS = 100 // the document's frame: 10 frames a second
const AIM_STEP = 1000 / 60 / FRAME_MS // a 60 Hz aim sample, in frames
const SHOT_FRAME = 2 // the shot, 0.2 s into the life
const BUMP_DEG = 2.3
const BUMP_S = 0.2 // the bump's peak, seconds after the shot

/** bump: the pitch (degrees) `a` seconds after the shot: up to BUMP_DEG at BUMP_S, back at 2 BUMP_S. */
function bump(a: number): number {
  return a < 0 || a > 2 * BUMP_S ? 0 : BUMP_DEG * Math.sin((Math.PI * a) / (2 * BUMP_S))
}

function filmLife(): { fr: ReplayFullRateReady; aimT: number[]; p: number[] } {
  const aimT: number[] = []
  const p: number[] = []
  for (let k = 0; k <= 60; k++) {
    aimT.push(k * AIM_STEP)
    p.push(bump((k * AIM_STEP - SHOT_FRAME) / (1000 / FRAME_MS)))
  }
  const t: number[] = []
  const x: number[] = []
  for (let j = 0; j < 30; j++) {
    t.push(AIM_STEP / 2 + j * 2 * AIM_STEP)
    x.push(j * 0.1) // walking: no position silence, so the old path drew no aim-only point
  }
  const fr: ReplayFullRateReady = { t, x, y: t.map(() => 0), z: t.map(() => 0), gaps: [], aimT, h: aimT.map(() => 90), p }
  return { fr, aimT, p }
}

function tracksOf(fr: ReplayFullRateReady) {
  const doc = testReplayDoc({
    frameIntervalMs: FRAME_MS,
    // The life ends after the last aim sample: 60 * AIM_STEP is 10.000000000000002 in floating point, past frame 10.
    tracks: [{ slot: 1, team: 0, xuid: 'A', startFrame: 0, endFrame: 11, points: [{ t: 0, x: 0, y: 0, z: 0 }, { t: 11, x: 3.3, y: 0, z: 0 }] }],
  })
  ;(doc.tracks[0] as { fullRate?: ReplayFullRateReady }).fullRate = fr
  return buildTracks3d(doc)
}

describe('first-person view aim', () => {
  const { fr, aimT, p } = filmLife()
  const tracks = tracksOf(fr)

  it('reads the full-rate aim back at every aim sample, the bump untouched', () => {
    for (let k = 0; k < aimT.length; k++) {
      const a = tracks.viewAim?.('A', aimT[k])
      expect(a?.p).toBeCloseTo(p[k], 9)
      expect(a?.h).toBeCloseTo(90, 9)
    }
    // The peak sample (0.2 s after the shot) is the full 2.3 degrees.
    const peak = Math.round((SHOT_FRAME + BUMP_S * (1000 / FRAME_MS)) / AIM_STEP)
    expect(tracks.viewAim?.('A', aimT[peak])?.p).toBeCloseTo(BUMP_DEG, 9)
  })

  it('is linear between two neighbouring aim samples', () => {
    const mid = (aimT[20] + aimT[21]) / 2
    expect(tracks.viewAim?.('A', mid)?.p).toBeCloseTo((p[20] + p[21]) / 2, 9)
  })

  it('is null outside a life', () => {
    expect(tracks.viewAim?.('A', 20)).toBeNull()
    expect(tracks.viewAim?.('B', 2)).toBeNull()
  })

  it('the first-person camera pitches by the recorded aim at the sample times', () => {
    const camera = new THREE.PerspectiveCamera()
    const placement = new ReplayCamera3d({ tracks, povXuid: 'A', mode: 'fp', action: null, originAboveFloor: 0, camera, subjects: { feetAt: () => null }, gameFov: 100, pickables: () => [], raycaster: new THREE.Raycaster() })
    const dir = new THREE.Vector3()
    for (let k = 0; k < aimT.length; k++) {
      expect(placement.placeCamera(aimT[k])).toBe('alive')
      camera.updateMatrixWorld()
      camera.getWorldDirection(dir)
      // three.js Y is up (`toThree`): the view's pitch is asin(dir.y).
      expect((Math.asin(dir.y) * 180) / Math.PI).toBeCloseTo(p[k], 6)
    }
  })
})
