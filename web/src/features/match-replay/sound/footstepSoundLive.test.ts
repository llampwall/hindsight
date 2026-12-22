// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * footstepSoundLive.test.ts — `footstepSoundEventsLive` equals the whole `footstepSoundEvents` at
 * every live update, and keeps the untouched tracks' sounds.
 */
import { describe, expect, it } from 'vitest'

import type { ReplayDocumentReady } from '../../../lib/replay/replayNormalize'
import { testReplayDoc } from '../test/testDoc'
import type { FootstepManifest } from './footstepManifest'
import { footstepSoundEvents, footstepSoundEventsLive, prepareFootsteps } from './footstepSound'

const MANIFEST: FootstepManifest = {
  version: 1,
  feet: {
    default: {
      walk: { takes: [{ file: 'foot_walk.ogg', media: 1, durationMs: 180 }] },
      run: { takes: [{ file: 'foot_run.ogg', media: 2, durationMs: 170 }] },
      sprint: { takes: [{ file: 'foot_sprint.ogg', media: 3, durationMs: 160 }] },
      slide: { takes: [{ file: 'foot_slide.ogg', media: 4, durationMs: 240 }] },
    },
  },
  movement: {
    land: { takes: [{ file: 'move_land.ogg', media: 10, durationMs: 220 }] },
    landhard: { takes: [{ file: 'move_landhard.ogg', media: 11, durationMs: 260 }] },
    slide_into: { takes: [{ file: 'move_slide_into.ogg', media: 12, durationMs: 300 }] },
    slide_outof: { takes: [{ file: 'move_slide_outof.ogg', media: 14, durationMs: 300 }] },
    jumpup: { takes: [{ file: 'move_jumpup.ogg', media: 13, durationMs: 200 }] },
  },
}

type Track = ReplayDocumentReady['tracks'][number]

/** A run along x from `from` to `to` (frames), with a jump arc after `jumpAt` when given. */
function run(slot: number, xuid: string, from: number, to: number, jumpAt?: number) {
  const z = (t: number) => (jumpAt !== undefined && t > jumpAt && t < jumpAt + 20 ? 0.9 * Math.sin(((t - jumpAt) / 20) * Math.PI) : 0)
  return {
    slot,
    team: 0,
    xuid,
    startFrame: from,
    points: Array.from({ length: to - from + 1 }, (_, i) => ({ t: from + i, x: (from + i) * 0.2, y: slot, z: z(from + i), h: 0 })),
  }
}

describe('footstepSoundEventsLive', () => {
  it('each live update equals the whole build and keeps the untouched tracks', () => {
    const d0 = testReplayDoc({
      frameIntervalMs: 33,
      tracks: [{ ...run(1, 'A', 0, 60), endFrame: 60 }, run(2, 'B', 0, 60), run(3, 'C', 0, 60)],
      actions: [{ kind: 'jump', slot: 2, t: 20, ms: 20 * 33 }],
      stances: [{ slot: 3, kind: 'crouch', t0: 10, t1: 20 }],
    })
    // Update 1: B's and C's open lives grow, B jumps again, a stance appended on C; A untouched.
    const grownB = run(2, 'B', 0, 120, 80) as unknown as Track
    const grownC = run(3, 'C', 0, 120) as unknown as Track
    const d1: ReplayDocumentReady = {
      ...d0,
      frameCount: 121,
      tracks: [d0.tracks[0], grownB, grownC],
      actions: [d0.actions[0], { kind: 'jump', slot: 2, t: 80, ms: 80 * 33 } as ReplayDocumentReady['actions'][number]],
      stances: [d0.stances[0], { slot: 3, kind: 'crouch', t0: 100, t1: 110 } as ReplayDocumentReady['stances'][number]],
    }
    // Update 2: A respawns (a new life appended on slot 1), the rest unchanged.
    const d2: ReplayDocumentReady = {
      ...d1,
      frameCount: 181,
      tracks: [...d1.tracks, run(1, 'A', 130, 180) as unknown as Track],
    }
    let state = footstepSoundEventsLive(null, MANIFEST, d0, 'default', null)
    expect(state.events).toEqual(footstepSoundEvents(MANIFEST, d0, 'default', null))
    for (const doc of [d1, d2]) {
      const before = state
      state = footstepSoundEventsLive(before, MANIFEST, doc, 'default', null)
      expect(state.events).toEqual(footstepSoundEvents(MANIFEST, doc, 'default', null))
      // A's first life (slot 1) is untouched in update 1: its sounds are the same array.
      if (doc === d1) expect(state.perTrack[0]).toBe(before.perTrack[0])
    }
    expect(state.events.some((e) => e.stem === 'move_jumpup')).toBe(true)
  })

  it('a closed life of a player whose open life grows is not read again', () => {
    // A's first life ended at 60; at frame 400 (well past the air margin) A is in a later life on
    // the same slot, which grows. The old life keeps its sounds; the answer equals the whole build.
    const old = { ...run(1, 'A', 0, 60), endFrame: 60 } as unknown as Track
    const d0 = testReplayDoc({ frameIntervalMs: 33, tracks: [old, run(1, 'A', 400, 460)] })
    // A delta keeps an untouched element's identity: the closed life is d0's own object.
    const d1: ReplayDocumentReady = { ...d0, frameCount: 521, tracks: [d0.tracks[0], run(1, 'A', 400, 520) as unknown as Track] }
    const s0 = footstepSoundEventsLive(null, MANIFEST, d0, 'default', null)
    const s1 = footstepSoundEventsLive(s0, MANIFEST, d1, 'default', null)
    expect(s1.events).toEqual(footstepSoundEvents(MANIFEST, d1, 'default', null))
    expect(s1.perTrack[0]).toBe(s0.perTrack[0])
    expect(s1.perTrack[1]).not.toBe(s0.perTrack[1])
  })

  it('a follow change alone reads only the old and the new followed player again', () => {
    const d0 = testReplayDoc({ frameIntervalMs: 33, tracks: [run(1, 'A', 0, 60), run(2, 'B', 0, 60), run(3, 'C', 0, 60)] })
    const s0 = footstepSoundEventsLive(null, MANIFEST, d0, 'default', 'A')
    const s1 = footstepSoundEventsLive(s0, MANIFEST, d0, 'default', 'B')
    expect(s1.events).toEqual(footstepSoundEvents(MANIFEST, d0, 'default', 'B'))
    expect(s1.perTrack[2]).toBe(s0.perTrack[2])
    expect(s1.perTrack[0]).not.toBe(s0.perTrack[0])
    expect(s1.perTrack[1]).not.toBe(s0.perTrack[1])
    const s2 = footstepSoundEventsLive(s1, MANIFEST, d0, 'default', null)
    expect(s2.events).toEqual(footstepSoundEvents(MANIFEST, d0, 'default', null))
    // No track is read again: the timed steps are the first build's own.
    expect(s2.timedPerTrack).toBe(s0.timedPerTrack)
  })

  it('a live update after a follow change still equals the whole build', () => {
    const d0 = testReplayDoc({ frameIntervalMs: 33, tracks: [run(1, 'A', 0, 60), run(2, 'B', 0, 60)] })
    const d1: ReplayDocumentReady = { ...d0, frameCount: 121, tracks: [d0.tracks[0], run(2, 'B', 0, 120, 70) as unknown as Track] }
    const s0 = footstepSoundEventsLive(null, MANIFEST, d0, 'default', 'A')
    const s1 = footstepSoundEventsLive(s0, MANIFEST, d0, 'default', 'B')
    const s2 = footstepSoundEventsLive(s1, MANIFEST, d1, 'default', 'B')
    expect(s2.events).toEqual(footstepSoundEvents(MANIFEST, d1, 'default', 'B'))
    expect(s2.perTrack[0]).toBe(s1.perTrack[0])
  })

  it('another followed player, another match or a shrunk document rebuilds whole', () => {
    const d0 = testReplayDoc({ frameIntervalMs: 33, tracks: [run(1, 'A', 0, 60), run(2, 'B', 0, 60)] })
    const s = footstepSoundEventsLive(null, MANIFEST, d0, 'default', null)
    expect(footstepSoundEventsLive(s, MANIFEST, d0, 'default', 'A').events).toEqual(footstepSoundEvents(MANIFEST, d0, 'default', 'A'))
    const other = testReplayDoc({ matchId: 'other', frameIntervalMs: 33, tracks: [run(1, 'Z', 0, 40)] })
    expect(footstepSoundEventsLive(s, MANIFEST, other, 'default', null).events).toEqual(footstepSoundEvents(MANIFEST, other, 'default', null))
    const shrunk: ReplayDocumentReady = { ...d0, tracks: [d0.tracks[0]] }
    expect(footstepSoundEventsLive(s, MANIFEST, shrunk, 'default', null).events).toEqual(footstepSoundEvents(MANIFEST, shrunk, 'default', null))
  })
})

describe('prepareFootsteps', () => {
  const film = () => testReplayDoc({
    frameIntervalMs: 33,
    tracks: [{ ...run(1, 'A', 0, 60), endFrame: 60 }, run(2, 'B', 0, 120, 20), run(3, '', 0, 60)],
    actions: [{ kind: 'jump', slot: 2, t: 20, ms: 20 * 33 }],
    stances: [{ slot: 1, kind: 'crouch', t0: 10, t1: 20 }],
  })

  it('leaves the build the same events, for any followed player', async () => {
    for (const followed of [null, 'A', 'B']) {
      const prepared = film()
      await prepareFootsteps(prepared)
      const events = footstepSoundEvents(MANIFEST, prepared, 'default', followed)
      expect(events.length).toBeGreaterThan(0)
      expect(events).toEqual(footstepSoundEvents(MANIFEST, film(), 'default', followed))
    }
  })

  it('reads each track once: a prepared build reads no point again', async () => {
    const doc = film()
    let reads = 0
    for (const t of doc.tracks) {
      const points = t.points
      Object.defineProperty(t, 'points', { get: () => { reads++; return points } })
    }
    await prepareFootsteps(doc)
    expect(reads).toBeGreaterThan(0)
    reads = 0
    footstepSoundEvents(MANIFEST, doc, 'default', 'A')
    expect(reads).toBe(0)
  })

  it('an aborted load reads nothing, and the build still reads the whole film', async () => {
    const doc = film()
    const abort = new AbortController()
    abort.abort()
    await prepareFootsteps(doc, abort.signal)
    expect(footstepSoundEvents(MANIFEST, doc, 'default', null)).toEqual(footstepSoundEvents(MANIFEST, film(), 'default', null))
  })
})
