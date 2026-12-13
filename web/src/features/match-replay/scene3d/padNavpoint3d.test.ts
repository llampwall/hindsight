// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { navpointCountdownText, navpointDistanceScale, navpointDrawn, navpointFlipsLeft, navpointGroupAlpha, navpointNumberText, navpointScreenRegion, navpointShown, navpointStateAt, navpointTier, NAV_ANCHOR_RAISE_U, NAV_AUTO_FADE_S, NAV_NEARING_SPAWN_S, NAV_NUMBER_FORMAT, NAV_STATE_FADE_S, NAV_TIER_INKS, NAV_TIER_TINTS, navpointTintMatrix } from './padNavpoint3d'
import { padRespawnAt, padStateAt } from '../model/weaponPadTime'
import type { ReplayWeaponPadReady } from '@/lib/replay/replayNormalize'

const pad: ReplayWeaponPadReady = { weapon: 'x', x: 0, y: 0, z: 0, spawns: [10, 60], presence: [{ t0: 10, tLow: 20, tHigh: 30 }, { t0: 60, tLow: 90, tHigh: 90 }] }
describe('pad navpoint', () => {
  it('preserves uncertain occupancy and counts to an observed spawn', () => {
    expect(navpointStateAt(pad, 5, 100)).toEqual({ state: 'empty', seconds: 0.5 })
    expect(navpointStateAt(pad, 15, 100)).toEqual({ state: 'full', seconds: null })
    expect(navpointStateAt(pad, 25, 100)).toEqual({ state: 'uncertain', seconds: null })
    expect(navpointStateAt(pad, 40, 100)).toEqual({ state: 'empty', seconds: 2 })
    expect(navpointStateAt(pad, 60, 100)).toEqual({ state: 'full', seconds: null })
    expect(navpointStateAt({ ...pad, presence: [], spawns: [60] }, 40, 100)).toEqual({ state: 'empty', seconds: 2 })
  })

  it('the no-array scan of the next return answers what the spread minimum answered', () => {
    // The per-frame marker call used to allocate three arrays per empty pad (map, concat,
    // filter); the scan answers the same minimum, Infinity with none later (Math.min() over an
    // empty list), so the countdown and the fallback to padRespawnAt are unchanged.
    const ref = (p: ReplayWeaponPadReady, frame: number, frameMs: number) => {
      const state = padStateAt(p, frame)
      const next = state === 'empty' ? Math.min(...p.presence.map((x) => x.t0).concat(p.spawns).filter((t) => t > frame)) : Infinity
      const seconds = Number.isFinite(next) && frameMs > 0 ? (next - frame) * frameMs / 1000 : padRespawnAt(p, frame, frameMs)?.seconds ?? null
      return { state, seconds }
    }
    const pads: ReplayWeaponPadReady[] = [
      pad,
      { ...pad, presence: [], spawns: [60] },
      // Taken with nothing later: presence's t0 and spawns all at or before the frame.
      { weapon: 'x', x: 0, y: 0, z: 0, spawns: [0], presence: [{ t0: 0, tLow: 5, tHigh: 5 }] },
    ]
    for (const p of pads) for (let f = 0; f <= 70; f += 7) expect(navpointStateAt(p, f, 100)).toEqual(ref(p, f, 100))
  })

  it("hides a taken weapon's waypoint until its return is known (2b58d3c0 Shock Rifle, deb8c6b1 S7)", () => {
    // The pads as the 3D chain prepares them: taken (dated, or emptied at the grapple's attach) and
    // never back before the end, no cycle.
    const rifle: ReplayWeaponPadReady = { weapon: '0x1A22FEE6', x: 16.13, y: -13.7, z: 4.49, spawns: [0], presence: [{ t0: 0, tLow: 1515, tHigh: 1515 + 1 / 64 }] }
    const s7: ReplayWeaponPadReady = { weapon: '0x0A1992BC', x: 6.78, y: 32.02, spawns: [0], presence: [{ t0: 0, tLow: 2449, tHigh: 2449 + 1 / 64 }] }
    expect(navpointShown(navpointStateAt(rifle, 1514, 33))).toBe(true)
    expect(navpointShown(navpointStateAt(rifle, 1560, 33))).toBe(false)
    expect(navpointShown(navpointStateAt(s7, 2440, 33))).toBe(true)
    expect(navpointShown(navpointStateAt(s7, 2450, 33))).toBe(false)
    // With a return in the film, the empty pad keeps its waypoint and its countdown.
    expect(navpointShown(navpointStateAt(pad, 40, 100))).toBe(true)
    expect(navpointShown(navpointStateAt(pad, 25, 100))).toBe(true)
  })

  it('hides a taken item until CONFIG.nearingSpawnTime (10 s, hsc* c2cf3cf4) remains, then shows it with its countdown', () => {
    // frameMs 1000: one frame is one second. Taken at frame 0, next spawn at frame 130.
    const camo: ReplayWeaponPadReady = { weapon: 'active_camouflage', x: 0, y: 0, z: 0, spawns: [0, 130], presence: [{ t0: 0, tLow: 5, tHigh: 10 }, { t0: 130, tLow: 140, tHigh: 140 + 1 / 64 }] }
    expect(NAV_NEARING_SPAWN_S).toBe(10)
    // Full: the item sits on the pad.
    expect(navpointShown(navpointStateAt(camo, 5, 1000))).toBe(true)
    // Taken, well over the threshold left (120 s): hidden.
    expect(navpointStateAt(camo, 10, 1000)).toEqual({ state: 'empty', seconds: 120 })
    expect(navpointShown(navpointStateAt(camo, 10, 1000))).toBe(false)
    // Taken, 11 s left: still hidden (over the threshold).
    expect(navpointStateAt(camo, 119, 1000)).toEqual({ state: 'empty', seconds: 11 })
    expect(navpointShown(navpointStateAt(camo, 119, 1000))).toBe(false)
    // Exactly at the threshold (10 s left): shown, with a countdown.
    expect(navpointStateAt(camo, 120, 1000)).toEqual({ state: 'empty', seconds: 10 })
    expect(navpointShown(navpointStateAt(camo, 120, 1000))).toBe(true)
    // Within the threshold (3 s left): shown.
    expect(navpointStateAt(camo, 127, 1000)).toEqual({ state: 'empty', seconds: 3 })
    expect(navpointShown(navpointStateAt(camo, 127, 1000))).toBe(true)
    // Just respawned: full again, shown.
    expect(navpointStateAt(camo, 130, 1000)).toEqual({ state: 'full', seconds: null })
    expect(navpointShown(navpointStateAt(camo, 130, 1000))).toBe(true)
  })

  it('writes the countdown as the game does: m:ss, rounded up, nothing without a count', () => {
    expect(navpointCountdownText(27.4)).toBe('0:28')
    expect(navpointCountdownText(30)).toBe('0:30')
    expect(navpointCountdownText(90.2)).toBe('1:31')
    expect(navpointCountdownText(0)).toBe('')
    expect(navpointCountdownText(null)).toBe('')
  })

  it('reads the screen region from circles of 100 and 350 UI units around the center (cusc 4c4a162d)', () => {
    expect(navpointScreenRegion(0, 0)).toBe('aimedat')
    expect(navpointScreenRegion(60, 79)).toBe('aimedat')
    expect(navpointScreenRegion(100, 0)).toBe('center')
    expect(navpointScreenRegion(0, -349)).toBe('center')
    expect(navpointScreenRegion(350, 0)).toBe('onscreen')
    expect(navpointScreenRegion(300, 300)).toBe('onscreen')
  })

  it('flips the side text past HorizontalFlipLeftBoundary 3440', () => {
    expect(navpointFlipsLeft(3440)).toBe(false)
    expect(navpointFlipsLeft(3441)).toBe(true)
  })

  it('scales by DistanceNear 4 x 3.048 / ScaleNear 0.9 and DistanceFar 10 x 3.048 / ScaleFar 0.5 world units, linear in d^2, clamped', () => {
    const near = 4 * 3.048
    const far = 10 * 3.048
    expect(navpointDistanceScale(0)).toBeCloseTo(0.9)
    expect(navpointDistanceScale(near)).toBeCloseTo(0.9)
    // Half the drop at d = sqrt((near^2 + far^2) / 2).
    expect(navpointDistanceScale(Math.sqrt((near * near + far * far) / 2))).toBeCloseTo(0.7, 6)
    // Round 4's check: 54 m = 17.7 u gives 0.816.
    expect(navpointDistanceScale(17.7)).toBeCloseTo(0.816, 2)
    expect(navpointDistanceScale(far)).toBeCloseTo(0.5)
    expect(navpointDistanceScale(100)).toBeCloseTo(0.5)
  })

  it('raises the anchor 0.30 (mkr_weapon) + 0.15 (navpointVerticalOffset) = 0.45 world units above the pad', () => {
    expect(NAV_ANCHOR_RAISE_U).toBeCloseTo(0.45, 9)
  })

  it('fades the marker over 0.15 s and its states over 0.25 s', () => {
    expect(NAV_AUTO_FADE_S).toBe(0.15)
    expect(NAV_STATE_FADE_S).toBe(0.25)
  })
})

describe('the pad navpoint tag values (nvpt 259f5148, Library pad-navpoint.md)', () => {
  it('inks each tier by the navpoint color table', () => {
    expect(NAV_TIER_INKS.power).toMatchObject({ fill: '#F2DF9A', outline: '#F2DF9A', glyph: '#FFFFFF', arrow: '#F2DF9A', distance: '#F2DF9A', timer: null })
    expect(NAV_TIER_INKS.general).toMatchObject({ fill: '#F1F1F1', outline: '#F1F1F1', arrow: '#F1F1F1', distance: '#F1F1F1', timer: null })
    expect(NAV_TIER_INKS.recharging).toMatchObject({ fill: '#000000', outline: null, rechargeOutline: 'rgba(255,255,255,0.247)', timer: '#FFFFFF' })
  })

  it('is recharging while the timer counts, power otherwise', () => {
    expect(navpointTier('0:28')).toBe('recharging')
    expect(navpointTier('')).toBe('power')
  })

  it('draws each element by its Draw Flags', () => {
    expect(navpointDrawn('arrow', 'offscreen')).toBe(true)
    expect(navpointDrawn('arrow', 'onscreen')).toBe(false)
    expect(navpointDrawn('text', 'center')).toBe(true)
    expect(navpointDrawn('text', 'aimedat')).toBe(true)
    expect(navpointDrawn('text', 'onscreen')).toBe(false)
    expect(navpointDrawn('text', 'offscreen')).toBe(false)
    expect(navpointDrawn('timer', 'onscreen')).toBe(true)
    expect(navpointDrawn('timer', 'offscreen')).toBe(false)
    for (const s of ['onscreen', 'offscreen', 'center', 'aimedat'] as const) expect(navpointDrawn('badge', s)).toBe(true)
  })

  it('aimed at, dims the icon to 0.25 and the name, distance and timer to 0.5', () => {
    expect(navpointGroupAlpha('aimedat')).toEqual({ icon: 0.25, text: 0.5, timer: 0.5 })
    expect(navpointGroupAlpha('center')).toEqual({ icon: 1, text: 1, timer: 1 })
  })

  it('tints the hex layers by the linear tier colors, multiplying alpha too', () => {
    expect(NAV_TIER_TINTS.power.fill).toEqual([0.886, 0.737, 0.322, 1])
    expect(NAV_TIER_TINTS.recharging.outline).toBeNull()
    expect(navpointTintMatrix([1, 1, 1, 0.247])).toBe('1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 0.247 0')
  })

  it('formats Number elements by their Format enum: 0 Timer, 1 Distance', () => {
    expect(NAV_NUMBER_FORMAT).toEqual({ timer: 0, distance: 1, integer: 2 })
    expect(navpointNumberText(0, 27.4)).toBe('0:28')
    expect(navpointNumberText(1, 17.65)).toBe('53.8m')
    expect(navpointNumberText(1, null)).toBe('')
  })
})