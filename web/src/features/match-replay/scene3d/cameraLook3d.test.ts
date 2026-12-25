// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import {
  chooseLook, fitReasons, flightSamples, headingOf, LOOK_DIST_STEPS, LOOK_FLIGHT_RULE, LOOK_MIN_DIST, LOOK_MIN_EXTENT, lookCandidates, lookDistance, lookObjectsOf,
  probeReasons, runLook, screenVerdict, sightPasses, subjectFrame, surfaceClear,
  LOOK_DETONATION_EXTENT, LOOK_MAX_FRACTION, LOOK_SHELL_DIRS, lookFraction, poseFit, projectPose, shellInside,
  LOOK_HEADINGLESS_AXIS_DEG, lookAsked, lookAtAsked, lookOverride,
  type LookProbe, type LookVec3,
} from './cameraLook3d'

const clear: LookProbe = { blocked: [null], floorDrop: 1, inside: false, nearCover: 0 }

describe('cameraLook3d', () => {
  it('frames a lone point at the minimum extent and a set by its farthest point', () => {
    expect(subjectFrame([[1, 2, 3]])).toEqual({ center: [1, 2, 3], extent: LOOK_MIN_EXTENT })
    const f = subjectFrame([[0, 0, 0], [10, 0, 0]])
    expect(f.center).toEqual([5, 0, 0])
    expect(f.extent).toBeCloseTo(5)
  })

  it('puts the camera where the extent fills half the smaller side', () => {
    // vfov 90: tan 45 = 1, so extent 1 fills half at distance 2.
    expect(lookDistance(1, 90, 16 / 9)).toBeCloseTo(2)
    // Portrait: the width is the smaller side.
    expect(lookDistance(1, 90, 0.5)).toBeCloseTo(4)
  })

  it('tries an explicit from point first, then the side of the heading', () => {
    const c = lookCandidates([0, 0, 0], 2, [5, 5, 5], 0, null)
    expect(c[0]).toEqual([5, 5, 5])
    const side = lookCandidates([0, 0, 0], 2, 'side', 0, null)[0]
    // Heading 0 (+x): the first side is +90 (+y), elevated 25 degrees, at the full distance.
    expect(side[0]).toBeCloseTo(0)
    expect(side[1]).toBeGreaterThan(0)
    expect(Math.hypot(...side)).toBeCloseTo(2)
    const behind = lookCandidates([0, 0, 0], 2, 'behind', 0, null)[0]
    expect(behind[0]).toBeLessThan(0)
    const above = lookCandidates([0, 0, 0], 2, 'above', 0, null)[0]
    expect(above[2]).toBeGreaterThan(1.9)
  })

  it('keeps the side the camera is on when the subject has no heading', () => {
    const first = lookCandidates([0, 0, 0], 2, undefined, null, [0, -10, 3])[0]
    expect(first[1]).toBeLessThan(0)
    expect(Math.abs(first[0])).toBeLessThan(1e-9)
  })

  it('rejects blocked, floorless, inside and covered poses, and keeps the first clear one', () => {
    expect(probeReasons(clear)).toEqual([])
    expect(probeReasons({ blocked: [3, null], floorDrop: null, inside: true, nearCover: 0.5 })).toHaveLength(4)
    const cams: LookVec3[] = [[0, 0, 0], [1, 0, 0], [2, 0, 0]]
    const asked: number[] = []
    const r = chooseLook(cams, (c) => { asked.push(c[0]); return c[0] === 1 ? clear : { ...clear, blocked: [2] } })
    expect(r?.camera).toEqual([1, 0, 0])
    expect(r?.reasons).toEqual([])
    expect(asked).toEqual([0, 1])
    const none = chooseLook(cams, () => ({ ...clear, inside: true }))
    expect(none?.reasons.length).toBe(1)
    expect(none?.tried).toBe(3)
  })

  it('judges the screen: off screen and the size per axis', () => {
    // A 300 x 200 box in a 1000 x 500 view: 30% of the width, 40% of the height, so 40%.
    const v = screenVerdict([{ x: 100, y: 100, inFrustum: true }, { x: 400, y: 300, inFrustum: true }], 1000, 500)
    expect(v.fraction).toBeCloseTo(0.4)
    expect(v.reasons).toEqual([])
    expect(screenVerdict([{ x: 0, y: 0, inFrustum: false }], 1000, 500).reasons[0]).toMatch(/off screen/)
  })

  it('measures a subject per axis: a wide pair at 16:9 fills the wide axis, a tall body its height', () => {
    const w = 1600
    const h = 900
    // Two players side by side: 70% of the width, 30% of the height. The larger side over the
    // smaller one read 1120 / 900 = 124% (too big); per axis it is 70%, inside the band.
    const pair = [{ x: 240, y: 315, inFrustum: true }, { x: 1360, y: 585, inFrustum: true }]
    expect(lookFraction(pair, w, h, 0, 1, 60, w / h)).toBeCloseTo(0.7)
    expect(screenVerdict(pair, w, h).fraction).toBeCloseTo(0.7)
    expect(fitReasons(lookFraction(pair, w, h, 0, 1, 60, w / h), 0, 2)).toEqual([])
    // A tall single body: 10% of the width, 60% of the height, the same 60% as before.
    const body = [{ x: 720, y: 180, inFrustum: true }, { x: 880, y: 720, inFrustum: true }]
    expect(lookFraction(body, w, h, 0, 1, 60, w / h)).toBeCloseTo(0.6)
    // A subject 90% of the width is over LOOK_MAX_FRACTION.
    const wide = [{ x: 80, y: 400, inFrustum: true }, { x: 1520, y: 500, inFrustum: true }]
    const f = lookFraction(wide, w, h, 0, 1, 60, w / h)
    expect(f).toBeCloseTo(0.9)
    expect(fitReasons(f, 0, 2).join()).toMatch(/> 85%/)
  })

  it('reads a heading in game degrees', () => {
    expect(headingOf([0, 0, 0], [0, 1, 0])).toBeCloseTo(90)
    expect(headingOf([0, 0, 0], [0, 0, 5])).toBeNull()
  })

  it('lists weapon pads with a z', () => {
    expect(lookObjectsOf({ weaponPads: [{ x: 1, y: 2, z: 3 }, { x: 0, y: 0 }] }).weaponPad).toHaveLength(1)
  })

  it('runs a look: seek paused, the first clear pose, a verdict on what is drawn', async () => {
    const seeks: number[] = []
    let posed: LookVec3 | null = null
    const v = await runLook({
      probe: (cam) => (cam[2] > 0.5 ? clear : { ...clear, floorDrop: null }),
      project: (points) => ({ points: points.map((_p, i) => ({ x: 400 + i * 300, y: 300, inFrustum: true })), width: 1000, height: 600, vfov: 60, aspect: 1000 / 600 }),
      currentCamera: () => null,
      seekPaused: (s) => seeks.push(s),
      pose: (p) => { posed = p },
      resolve: () => ({ points: [[0, 0, 0], [0, 0, 0.69]], heading: 0 }),
      settle: async () => {},
    }, 12.5, {})
    expect(seeks).toEqual([12.5])
    expect('error' in v).toBe(false)
    if ('error' in v) return
    expect(v.ok).toBe(true)
    expect(posed).toEqual(v.camera.position)
    expect(v.camera.target).toEqual([0, 0, 0.345])
  })

  it('takes a hit at the point\'s own surface as clear', () => {
    const cam: LookVec3 = [0, 0, 0]
    // 10 u away: the slack is max(0.15, 0.2) = 0.2. A hit at 9.85 is the wall the point is on; 9.5 is a wall before it.
    expect(surfaceClear(cam, [[10, 0, 0], [10, 0, 0], [10, 0, 0]], [9.85, 9.5, null])).toEqual([null, 9.5, null])
    // 2 u away: the slack is the 0.15 floor.
    expect(surfaceClear(cam, [[2, 0, 0], [2, 0, 0]], [1.9, 1.8])).toEqual([null, 1.8])
  })

  it('sights a flight at five samples and passes on the muzzle and 60% of them', () => {
    const s = flightSamples([0, 0, 0], [10, 0, 0])
    expect(s).toHaveLength(5)
    expect(s[0][0]).toBeCloseTo(0.5)
    expect(s[4][0]).toBeCloseTo(9.5)
    expect(sightPasses([null, null, null, 3, 4], LOOK_FLIGHT_RULE)).toBe(true)
    expect(sightPasses([null, null, 2, 3, 4], LOOK_FLIGHT_RULE)).toBe(false)
    expect(sightPasses([1, null, null, null, null], LOOK_FLIGHT_RULE)).toBe(false)
    expect(probeReasons({ ...clear, blocked: [1, null, null, null, null] }, LOOK_FLIGHT_RULE)[0]).toMatch(/muzzle/)
    expect(sightPasses([null, 1])).toBe(false)
  })

  it('walks the distance ladder both ways, never under the minimum distance', () => {
    const per = lookCandidates([0, 0, 0], 4, undefined, 0, null).length / LOOK_DIST_STEPS.length
    const dists = lookCandidates([0, 0, 0], 4, undefined, 0, null).filter((_c, i) => i % per === 0).map((c) => Math.hypot(...c))
    expect(dists.map((d) => +d.toFixed(3))).toEqual([4, 3, 5.4, 2, 7, 1.4, 10])
    // A short framing clamps at LOOK_MIN_DIST and drops the rungs that would repeat it.
    const near = lookCandidates([0, 0, 0], 1, undefined, 0, null).map((c) => +Math.hypot(...c).toFixed(3))
    expect([...new Set(near)]).toEqual([1, 0.75, 1.35, LOOK_MIN_DIST, 1.75, 2.5])
  })

  const view = { width: 1000, height: 1000, vfov: 60, aspect: 1 }

  it('projects a pose without a render and sizes coincident points by their floor extent', () => {
    const [p] = projectPose([0, -5, 0], [0, 0, 0], [[0, 0, 0]], 60, 1, 1000, 1000)
    expect(p.x).toBeCloseTo(500)
    expect(p.y).toBeCloseTo(500)
    expect(p.inFrustum).toBe(true)
    expect(projectPose([0, -5, 0], [0, 0, 0], [[0, -10, 0]], 60, 1, 1000, 1000)[0].inFrustum).toBe(false)
    // +x is to the right seen from -y; +z is up.
    const [r, u] = projectPose([0, -5, 0], [0, 0, 0], [[1, 0, 0], [0, 0, 1]], 60, 1, 1000, 1000)
    expect(r.x).toBeGreaterThan(500)
    expect(u.y).toBeLessThan(500)
    // Two coincident points: a 1.5 u blast at 0.9 u fills the view (> 85%), never 0%.
    const blast = poseFit([0, -0.9, 0], [0, 0, 0], [[0, 0, 0], [0, 0, 0]], LOOK_DETONATION_EXTENT, view)
    expect(blast.fraction).toBeGreaterThan(LOOK_MAX_FRACTION)
    expect(blast.reasons.join()).toMatch(/> 85%/)
    const far = lookFraction(projectPose([0, -100, 0], [0, 0, 0], [[0, 0, 0]], 60, 1, 1000, 1000), 1000, 1000, LOOK_DETONATION_EXTENT, 100, 60, 1)
    expect(far).toBeGreaterThan(0)
    expect(poseFit([0, -100, 0], [0, 0, 0], [[0, 0, 0]], LOOK_DETONATION_EXTENT, view).reasons.join()).toMatch(/< 15%/)
  })

  it('rejects an end-on pose of a line and takes the side one', () => {
    const line: LookVec3[] = [[-2, 0, 0], [2, 0, 0]]
    expect(poseFit([-6, 0, 0], [0, 0, 0], line, LOOK_MIN_EXTENT, view).reasons.join()).toMatch(/< 15%/)
    expect(poseFit([0, -6, 0], [0, 0, 0], line, LOOK_MIN_EXTENT, view).reasons).toEqual([])
    const cams: LookVec3[] = [[-6, 0, 0], [0, -6, 0]]
    const asked: LookVec3[] = []
    const r = chooseLook(cams, (c) => { asked.push(c); return clear }, undefined, (c) => poseFit(c, [0, 0, 0], line, LOOK_MIN_EXTENT, view))
    expect(r?.camera).toEqual([0, -6, 0])
    expect(asked).toEqual([[0, -6, 0]]) // the misfit is never probed
    // Side views come first in each rung for a line subject.
    const first = lookCandidates([0, 0, 0], 6, undefined, 0, null, [1, 0, 0])[0]
    expect(Math.abs(first[0]) / Math.hypot(...first)).toBeLessThan(0.05)
  })

  it('prefers the fitting pose nearest half the view, and drops one too close', () => {
    const pts: LookVec3[] = [[0, 0, -1], [0, 0, 1]]
    const fit = (c: LookVec3) => poseFit(c, [0, 0, 0], pts, LOOK_MIN_EXTENT, view)
    // 1.2 u: the 2 u body overflows; 10 u: about 17%; 3.5 u: about 50%.
    const r = chooseLook([[0, -1.2, 0], [0, -10, 0], [0, -3.5, 0]], () => clear, undefined, fit)
    expect(r?.camera).toEqual([0, -3.5, 0])
    expect(fit([0, -1.2, 0]).reasons.length).toBeGreaterThan(0)
  })

  it('rejects a camera inside a box whose sight reads clear, and one against a surface', () => {
    // Inside a closed box every first hit is a back face; the sight casts skip them.
    const inBox: LookProbe = { ...clear, shell: Array.from({ length: 8 }, () => ({ dist: 0.5, back: true })) }
    expect(shellInside(inBox.shell)).toBe(true)
    expect(probeReasons(inBox)).toEqual(['camera inside or against geometry'])
    // Out in a room: front faces only.
    expect(shellInside(Array.from({ length: 8 }, (_v, i) => (i < 4 ? { dist: 2, back: false } : null)))).toBe(false)
    // One stray back face (a thin decal's far side) is not enough.
    expect(shellInside([{ dist: 1, back: true }, null, null, null, null, null, null, null])).toBe(false)
    // Against a wall: a front face within LOOK_INSIDE_REACH.
    expect(shellInside([{ dist: 0.05, back: false }, null, null, null, null, null, null, null])).toBe(true)
    expect(LOOK_SHELL_DIRS).toHaveLength(8)
  })

  it('starts a placed object from its placement front', () => {
    const o = lookObjectsOf({ weaponPads: [{ x: 0, y: 0 }, { x: 1, y: 2, z: 3 }], mapWeaponPads: { pads: [{ pad: 1, forward: [0, -1, 0] }] } }).weaponPad
    expect(o).toHaveLength(1)
    expect(o[0].heading).toBeCloseTo(-90)
    const first = lookCandidates([1, 2, 3], 2, 'front', o[0].heading, null)[0]
    expect(first[1]).toBeLessThan(2) // on the -y side, the rack's front
  })

  describe('a subject with no facing: --from and --dist', () => {
    const az = (c: LookVec3, o: LookVec3 = [0, 0, 0]) => (Math.atan2(c[1] - o[1], c[0] - o[0]) * 180) / Math.PI
    const deps = (resolve: () => { points: LookVec3[]; heading: number | null; aim?: LookVec3 }, probe: (cam: LookVec3) => LookProbe = () => clear) => ({
      probe, resolve,
      project: (points: readonly LookVec3[]) => ({ points: points.map(() => ({ x: 500, y: 500, inFrustum: true })), width: 1000, height: 1000, vfov: 60, aspect: 1 }),
      currentCamera: () => [0, -10, 3] as LookVec3, seekPaused: () => {}, pose: () => {}, settle: async () => {},
    })
    const dist = (c: LookVec3, o: LookVec3 = [0, 0, 0]) => Math.hypot(c[0] - o[0], c[1] - o[1], c[2] - o[2])

    it('gives four poses 90 degrees apart on the world axes, whatever side the camera is on', () => {
      const words = ['front', 'side', 'behind', 'above'] as const
      const firsts = words.map((w) => lookCandidates([0, 0, 0], 2, w, null, [0, -10, 3])[0])
      expect(firsts.map((c) => Math.round(az(c)))).toEqual([LOOK_HEADINGLESS_AXIS_DEG.front, LOOK_HEADINGLESS_AXIS_DEG.side, LOOK_HEADINGLESS_AXIS_DEG.behind, LOOK_HEADINGLESS_AXIS_DEG.above])
      expect(firsts.map((c) => Math.round(az(c)))).toEqual([0, 90, 180, -90])
      // The camera's own side no longer decides: another current camera, the same four.
      expect(words.map((w) => lookCandidates([0, 0, 0], 2, w, null, [7, 7, 1])[0])).toEqual(firsts)
      expect(firsts[3][2]).toBeGreaterThan(firsts[0][2]) // above is high
    })

    it('a look from each word lands on its own side', async () => {
      const got: number[] = []
      for (const from of ['front', 'side', 'behind', 'above'] as const) {
        const v = await runLook(deps(() => ({ points: [[0, 0, 0]], heading: null })), 1, { from, stable: true })
        if ('error' in v) throw new Error(v.error)
        got.push(Math.round(az(v.camera.position)))
        expect(v.overridden).toBeUndefined()
      }
      expect(got).toEqual([0, 90, 180, -90])
    })

    it('honors an asked distance even where the subject is small, and says nothing', async () => {
      const v = await runLook(deps(() => ({ points: [[0, 0, 0]], heading: null })), 1, { dist: 6, from: 'front', stable: true })
      if ('error' in v) throw new Error(v.error)
      expect(dist(v.camera.position)).toBeCloseTo(6)
      expect(Math.round(az(v.camera.position))).toBe(0)
      expect(v.unsized).toBe(true)
      expect(v.ok).toBe(true) // 0.35 u at 6 u is under 15% of the view: the band is not judged for an asked distance
      expect(v.overridden).toBeUndefined()
    })

    it('overrides an asked distance with no clear sight, or one inside the subject, in one line', async () => {
      const blockedFar = (cam: LookVec3) => (dist(cam) > 5 ? { ...clear, blocked: [3] } : clear)
      const v = await runLook(deps(() => ({ points: [[0, 0, 0]], heading: null }), blockedFar), 1, { dist: 6, stable: true })
      if ('error' in v) throw new Error(v.error)
      expect(dist(v.camera.position)).toBeLessThan(5)
      expect(v.unsized).toBeUndefined()
      expect(v.overridden).toMatch(/^--dist 6 u had no pose that passed \(sight to 1 of 1 subject point\(s\) blocked\): used \d+\.\d\d u$/)
      const inside = await runLook(deps(() => ({ points: [[0, 0, 0]], heading: null })), 1, { dist: 0.2, stable: true })
      if ('error' in inside) throw new Error(inside.error)
      expect(inside.overridden).toMatch(/^--dist 0\.2 u would put the camera inside the subject \(its extent is 0\.35 u\): used /)
    })

    it('names the override condition: only what was asked and not kept', () => {
      const asked = lookAsked(null, LOOK_MIN_EXTENT, { dist: 3, from: 'side' })
      expect(asked).toEqual({ dist: 3, insideWhy: null, axis: 90 })
      const kept: LookVec3 = [0, 3, 0]
      expect(lookAtAsked(asked, kept, [0, 0, 0])).toEqual({ dist: true, side: true })
      expect(lookOverride({ dist: 3, from: 'side' }, asked, kept, [0, 0, 0], null, null)).toBeNull()
      expect(lookOverride({ dist: 3, from: 'side' }, asked, [0, 2, 0], [0, 0, 0], 'x', null)).toMatch(/^--dist 3 u had no pose that passed \(x\): used 2\.00 u$/)
      expect(lookOverride({ dist: 3, from: 'side' }, asked, [3, 0, 0], [0, 0, 0], null, 'y')).toMatch(/^--from side .* \(y\): used 0 deg$/)
      expect(lookOverride({}, lookAsked(null, LOOK_MIN_EXTENT, {}), [3, 0, 0], [0, 0, 0], null, null)).toBeNull()
      expect(lookAsked(null, 1, { dist: 0.5 }).insideWhy).toMatch(/inside the subject/)
      expect(lookAsked(null, LOOK_MIN_EXTENT, { dist: 0.5 }).insideWhy).toMatch(/nearest a look stands/)
    })

    it('treats a caller retry distance (distRetry) as not asked: the size band judged, no override line', async () => {
      // The tool's steep-view retry sends its own distance; the page cannot keep it as a typed --dist.
      expect(lookAsked(null, LOOK_MIN_EXTENT, { dist: 3, distRetry: true, from: 'side' })).toEqual({ dist: null, insideWhy: null, axis: 90 })
      expect(lookAsked(null, LOOK_MIN_EXTENT, { dist: 0.2, distRetry: true })).toEqual({ dist: null, insideWhy: null, axis: null })
      const v = await runLook(deps(() => ({ points: [[0, 0, 0]], heading: null })), 1, { dist: 6, distRetry: true, from: 'front', stable: true })
      if ('error' in v) throw new Error(v.error)
      // 0.35 u at 6 u fills under 15%: as a ladder middle, a nearer rung that fills the view wins.
      expect(dist(v.camera.position)).toBeLessThan(5)
      expect(v.unsized).toBeUndefined()
      expect(v.overridden).toBeUndefined()
      expect(v.ok).toBe(true)
      // The typed --from is still kept.
      expect(Math.round(az(v.camera.position))).toBe(0)
      // The same distance typed by the user is kept, the band not judged (the case above).
      const typed = await runLook(deps(() => ({ points: [[0, 0, 0]], heading: null })), 1, { dist: 6, from: 'front', stable: true })
      if ('error' in typed) throw new Error(typed.error)
      expect(dist(typed.camera.position)).toBeCloseTo(6)
      expect(typed.unsized).toBe(true)
    })

    it('leaves a subject with a facing (a player) as it was: --dist the ladder middle, the fill order', async () => {
      expect(lookAsked(0, LOOK_MIN_EXTENT, { dist: 6, from: 'front' })).toEqual({ dist: null, insideWhy: null, axis: null })
      const body = () => ({ points: [[0, 0, 0], [0, 0, 0.69]] as LookVec3[], heading: 0 })
      const v = await runLook(deps(body), 1, { dist: 6, stable: true })
      if ('error' in v) throw new Error(v.error)
      // The ladder around 6 u (6, 4.5, 8.1, 3, 10.5, 2.1, 15): the rung nearest half the view wins, 2.1 u.
      expect(dist(v.camera.position, [0, 0, 0.345])).toBeCloseTo(2.1)
      expect(v.unsized).toBeUndefined()
      expect(v.overridden).toBeUndefined()
      // The side of the heading, as before (heading 0: +90 first).
      expect(Math.round(az(v.camera.position))).toBe(90)
    })
  })

  it('frames a detonation for its blast extent', async () => {
    const v = await runLook({
      probe: () => clear,
      project: (points) => ({ points: points.map(() => ({ x: 500, y: 500, inFrustum: true })), width: 1000, height: 1000, vfov: 60, aspect: 1 }),
      currentCamera: () => null, seekPaused: () => {}, pose: () => {},
      resolve: () => ({ points: [[0, 0, 0], [0, 0, 0]], heading: null, extent: LOOK_DETONATION_EXTENT }),
      settle: async () => {},
    }, 1, {})
    if ('error' in v) throw new Error(v.error)
    expect(v.subject.extent).toBe(LOOK_DETONATION_EXTENT)
    expect(v.screen.fraction).toBeGreaterThan(0.3)
    expect(v.ok).toBe(true)
  })

  it('frames a shot\'s muzzle half when no pose sees its whole flight', async () => {
    const from: LookVec3 = [0, 0, 0]
    const to: LookVec3 = [10, 0, 0]
    // Every sample past 4 u is behind a wall at 5 u along x; the cameras stand off to the side, so
    // block by the sample's x: the whole flight never reaches 60%, the muzzle half always does.
    const v = await runLook({
      probe: (_cam, _t, points) => ({ ...clear, blocked: points.map((p) => (p[0] > 4 ? 0.5 : null)) }),
      project: (points) => ({ points: points.map((_p, i) => ({ x: 300 + i * 300, y: 300, inFrustum: true })), width: 1000, height: 600, vfov: 60, aspect: 1000 / 600 }),
      currentCamera: () => null,
      seekPaused: () => {},
      pose: () => {},
      resolve: () => ({ points: [from, to], heading: 0, flight: { from, to } }),
      settle: async () => {},
    }, 1, {})
    if ('error' in v) throw new Error(v.error)
    expect(v.part).toBe('muzzle half')
    expect(v.ok).toBe(true)
    expect(v.subject.points[1]).toEqual([5, 0, 0])
    expect(v.tried).toBeGreaterThan(1) // the whole flight's fitting poses, then the half's
  })
})
