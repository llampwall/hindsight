// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import type { ReplayFlagCarryReady } from '@/lib/replay/replayNormalize'
import {
  FLAG_CAPTURED_GATE,
  FLAG_SPAWN_LABEL,
  flagAwaySince,
  flagCaptureFramesByTeam,
  flagCaptureSince,
  flagSpawnGates,
  parseForgeObjectEffects,
} from './levelEffects3d'

const carry = (team: number, x: number, spans: { t0: number; t1: number; state: string }[]) =>
  ({ team, spans: spans.map((s) => ({ ...s, x, y: 0, xuid: null })) }) as unknown as ReplayFlagCarryReady

const frame = (x: number) => ({ origin: [x, 0, 62] as [number, number, number], x: [1, 0, 0] as [number, number, number], y: [0, 1, 0] as [number, number, number], z: [0, 0, 1] as [number, number, number] })

const effect = { systems: [], cameraRange: [0, 1] }

describe('flag spawn gate', () => {
  const raw = {
    effects: { '8e0fadad': effect, '53467df6': effect, 'be3a4833': effect },
    placements: [
      { effect: '8e0fadad', frame: frame(16), gate: 'bd8059b5', labels: ['8396dcf2', FLAG_SPAWN_LABEL] },
      { effect: '8e0fadad', frame: frame(-16), gate: 'bd8059b5', labels: ['8396dcf2', FLAG_SPAWN_LABEL] },
      // The Flag Delivery Plate at the same spot: paired to the base's own flag, same as the spawn.
      { effect: '53467df6', frame: frame(16), gate: FLAG_CAPTURED_GATE, labels: ['8396dcf2', 'd57dc3fd'] },
      { effect: 'be3a4833', frame: frame(0) },
    ],
  }
  const blue = carry(0, 15.9, [{ t0: 0, t1: 100, state: 'home' }, { t0: 101, t1: 200, state: 'carried' }, { t0: 201, t1: 300, state: 'home' }])
  const red = carry(1, -15.9, [{ t0: 0, t1: 300, state: 'home' }])

  it('reads the gate and the labels', () => {
    const index = parseForgeObjectEffects(raw)!
    expect(index.placements[0].gate).toBe('bd8059b5')
    expect(index.placements[0].labels).toContain(FLAG_SPAWN_LABEL)
    expect(index.placements[2].gate).toBe(FLAG_CAPTURED_GATE)
    expect(index.placements[3].gate).toBeUndefined()
  })

  it('gives each flag spawn and delivery plate the flag whose home is nearest', () => {
    const kept = flagSpawnGates(parseForgeObjectEffects(raw)!.placements, [blue, red])
    expect(kept.map((p) => p.effect)).toEqual(['8e0fadad', '8e0fadad', '53467df6', 'be3a4833'])
    expect(kept[0].flag).toBe(blue)
    expect(kept[1].flag).toBe(red)
    // The plate sits at (16, 0, 62), same as the blue flag's home: its own (capturing) team.
    expect(kept[2].flag).toBe(blue)
    expect(kept[3].flag).toBeUndefined()
  })

  it('drops every gated placement when no flag came home', () => {
    const kept = flagSpawnGates(parseForgeObjectEffects(raw)!.placements, [])
    expect(kept.map((p) => p.effect)).toEqual(['be3a4833'])
  })

  it('is off while home, on from the frame the flag left (`flag_missing`)', () => {
    expect(flagAwaySince(blue, 50)).toBeNull()
    expect(flagAwaySince(blue, 150)).toBe(101)
    expect(flagAwaySince(blue, 250)).toBeNull()
    // No span covers 400 (the film ends at 300): off, same as before the round's first take.
    expect(flagAwaySince(blue, 400)).toBeNull()
  })
})

describe('flag_missing absence rule (flagAwaySince)', () => {
  // A round with a gap before the first take, a drop in the middle of the first away run,
  // a reset to home, then a second take.
  const green = carry(0, 15.9, [
    { t0: 10, t1: 50, state: 'carried' },
    { t0: 51, t1: 150, state: 'dropped' },
    { t0: 151, t1: 160, state: 'carried_open' },
    { t0: 161, t1: 500, state: 'home' },
    { t0: 501, t1: 600, state: 'carried' },
  ])

  it('is off before the round\'s first take', () => {
    expect(flagAwaySince(green, 0)).toBeNull()
    expect(flagAwaySince(green, 9)).toBeNull()
  })

  it('is on from the take, looping continuously through a drop (still away, not home)', () => {
    expect(flagAwaySince(green, 10)).toBe(10)
    expect(flagAwaySince(green, 100)).toBe(10) // dropped, still away since the original take
    expect(flagAwaySince(green, 155)).toBe(10) // carried again after the drop, same away run
  })

  it('is off again the instant the flag resets to home (no ramp input reachable here)', () => {
    expect(flagAwaySince(green, 161)).toBeNull()
    expect(flagAwaySince(green, 300)).toBeNull()
  })

  it('is on again at the second take, independent of the first run', () => {
    expect(flagAwaySince(green, 501)).toBe(501)
    expect(flagAwaySince(green, 550)).toBe(501)
  })

  it('is a pure function: a fresh round (a new carry) never sees another flag\'s state', () => {
    const freshRound = carry(1, -15.9, [{ t0: 0, t1: 50, state: 'home' }, { t0: 51, t1: 90, state: 'carried' }])
    expect(flagAwaySince(freshRound, 70)).toBe(51)
    // The earlier carry's away-run math is untouched by evaluating a different carry in between.
    expect(flagAwaySince(green, 100)).toBe(10)
  })
})

describe('flag_captured (Delivery Plate)', () => {
  const objectives = [
    { stat: 'flag_captures', t: 100, xuid: 'blue-1' },
    { stat: 'flag_captures', t: 400, xuid: 'red-1' },
    { stat: 'flag_grabs', t: 50, xuid: 'blue-1' },
    { stat: 'flag_captures', t: 500, xuid: 'no-roster' },
  ]
  const roster = [{ xuid: 'blue-1', team: 0 }, { xuid: 'red-1', team: 1 }]

  it('groups capture frames by the scoring player\'s own team, sorted, dropping unresolved teams', () => {
    const byTeam = flagCaptureFramesByTeam(objectives, roster)
    expect(byTeam.get(0)).toEqual([100])
    expect(byTeam.get(1)).toEqual([400])
    expect(byTeam.has(2)).toBe(false)
  })

  it('is on for the window after a capture and off once it ends, never before', () => {
    const frames = [100, 400]
    expect(flagCaptureSince(frames, 99, 50)).toBeNull()
    expect(flagCaptureSince(frames, 100, 50)).toBe(100)
    expect(flagCaptureSince(frames, 149, 50)).toBe(100)
    expect(flagCaptureSince(frames, 150, 50)).toBeNull()
    expect(flagCaptureSince(frames, 400, 50)).toBe(400)
  })
})
