// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// The look verdict's optional inputs (`cameraLook3d`): the safe rectangle, body clearance and the
// same pose every run. Absent, every answer is as before.
import { describe, expect, it } from 'vitest'

import {
  bodyBlocks, LOOK_BODY_RADIUS, LOOK_SAFE_DEFAULT, lookBodyPoints, outsideSafe, pointReasons, poseFit, poseVerdict, poseVerdictDetail, probeReasons,
  projectPose, runLook, searchPose, segmentDistance, lookDistance, subjectFrame, LOOK_MIN_SUBJECT_FRACTION, type LookDeps, type LookPose, type LookProbe, type LookVec3,
} from './cameraLook3d'

const view = { width: 1600, height: 900, vfov: 60, aspect: 16 / 9 }
const clear = (_c: LookVec3, _t: LookVec3, points: readonly LookVec3[]): LookProbe => ({ blocked: points.map(() => null), floorDrop: 1, inside: false, nearCover: 0 })

describe('the safe rectangle', () => {
  it('fails a point in the frustum but inside the HUD margin, and only when asked', () => {
    // Aimed 10 u out along +x; a point far to the left edge of the view.
    const cam: LookVec3 = [0, 0, 0]
    const aim: LookVec3 = [10, 0, 0]
    const edge: LookVec3 = [10, 9.6, 0]
    const shown = projectPose(cam, aim, [edge], view.vfov, view.aspect, view.width, view.height)
    expect(shown[0].inFrustum).toBe(true)
    expect(shown[0].x / view.width).toBeLessThan(LOOK_SAFE_DEFAULT.x0)
    expect(outsideSafe(shown, view.width, view.height, LOOK_SAFE_DEFAULT)).toBe(1)
    expect(outsideSafe(shown, view.width, view.height)).toBe(0)
    const points: LookVec3[] = [[10, 0, 0], edge]
    expect(poseFit(cam, aim, points, 0.35, view).reasons.some((r) => /safe frame/.test(r))).toBe(false)
    expect(poseFit(cam, aim, points, 0.35, view, LOOK_SAFE_DEFAULT).reasons.some((r) => /1 of 2 subject point\(s\) outside the safe frame/.test(r))).toBe(true)
    expect(poseVerdict(cam, aim, [points], view, undefined, { safe: LOOK_SAFE_DEFAULT }).some((r) => /safe frame/.test(r))).toBe(true)
  })
})

describe('body clearance', () => {
  it('measures segment distances', () => {
    expect(segmentDistance([0, 0, 0], [10, 0, 0], [5, 1, -1], [5, 1, 1]).dist).toBeCloseTo(1)
    expect(segmentDistance([0, 0, 0], [10, 0, 0], [5, 1, -1], [5, 1, 1]).s).toBeCloseTo(0.5)
    expect(segmentDistance([0, 0, 0], [0, 0, 0], [3, 4, 0], [3, 4, 0]).dist).toBeCloseTo(5)
  })

  it('blocks a sight through another body, not past it, and never on the point\'s own body', () => {
    const cam: LookVec3 = [0, 0, 0.5]
    const subject: LookVec3 = [10, 0, 0.5]
    const between = lookBodyPoints([5, 0, 0])
    const aside = lookBodyPoints([5, LOOK_BODY_RADIUS * 3, 0])
    expect(bodyBlocks(cam, [subject], [between])).toBe(1)
    expect(bodyBlocks(cam, [subject], [aside])).toBe(0)
    // A point on a body (his chest) is not blocked by that body.
    expect(bodyBlocks(cam, [[5, 0, 0.5]], [between])).toBe(0)
  })

  it('names a body block in the probe reasons and the verdict, with its point', () => {
    expect(probeReasons({ blocked: [null], floorDrop: 1, inside: false, nearCover: 0, bodies: 1 })).toEqual([`sight to 1 of 1 subject point(s) passes through another player's body`])
    expect(probeReasons({ blocked: [null], floorDrop: 1, inside: false, nearCover: 0 })).toEqual([])
    // 3 u out (the body fills about 20%: the fit passes, so the probe is asked); a teammate stands between.
    const cam: LookVec3 = [7, 0, 0.5]
    const pts = lookBodyPoints([10, 0, 0])
    const blocker = lookBodyPoints([8.5, 0, 0])
    const d = poseVerdictDetail(cam, [10, 0, 0.35], [pts], view, clear, { clearOf: [blocker] })
    expect(d.reasons).toEqual([`sight to 2 of 2 subject point(s) passes through another player's body`])
    expect(d.bodies).toEqual([true, true])
    expect(pointReasons(pts, d.blocked, d.bodies)[0]).toBe(`point 1 [10.00, 0.00, 0.00]: sight passes through another player's body`)
    // Standing aside, he blocks nothing.
    expect(poseVerdictDetail(cam, [10, 0, 0.35], [pts], view, clear, { clearOf: [lookBodyPoints([8.5, 1, 0])] }).bodies).toEqual([false, false])
    // Without clearOf, the same pose and the same answers as before.
    const plain = poseVerdictDetail(cam, [10, 0, 0.35], [pts], view, clear)
    expect(plain.blocked).toEqual([null, null])
    expect(plain.reasons).toEqual([])
    expect(plain.bodies).toBeUndefined()
    expect(poseVerdict(cam, [10, 0, 0.35], [pts], view, clear)).toEqual(plain.reasons)
  })
})

describe('the same pose every run', () => {
  // A scene that frames what it is posed at, with a clear sight and a floor everywhere.
  const scene = (startCamera: LookVec3) => {
    let cam = startCamera
    let target: LookVec3 = [0, 0, 0]
    const deps: LookDeps = {
      probe: clear,
      project: (points) => ({ points: projectPose(cam, target, points, view.vfov, view.aspect, view.width, view.height), ...view }),
      currentCamera: () => cam,
      seekPaused: () => {},
      pose: (p, t) => { cam = p; target = t },
      resolve: () => ({ points: [[0, 0, 1]], heading: null }),
      settle: async () => {},
    }
    return deps
  }

  it('picks one pose for one input whatever the camera did before, with stable', async () => {
    const a = await runLook(scene([0, 20, 2]), 10, { stable: true })
    const b = await runLook(scene([-20, 0, 2]), 10, { stable: true })
    const again = await runLook(scene([0, 20, 2]), 10, { stable: true })
    if ('error' in a || 'error' in b || 'error' in again) throw new Error('no pose')
    expect(b.camera).toEqual(a.camera)
    expect(again.camera).toEqual(a.camera)
  })

  it('kept the current camera\'s side without it (the drift seen between runs)', async () => {
    const a = await runLook(scene([0, 20, 2]), 10, {})
    const b = await runLook(scene([-20, 0, 2]), 10, {})
    if ('error' in a || 'error' in b) throw new Error('no pose')
    expect(b.camera.position).not.toEqual(a.camera.position)
  })

  it('passes a centered subject through runLook with the safe rectangle on', async () => {
    const deps = scene([0, 20, 2])
    const v = await runLook(deps, 10, { stable: true, safe: LOOK_SAFE_DEFAULT })
    if ('error' in v) throw new Error(v.error)
    expect(v.ok).toBe(true)
  })
})

describe('a two-shot sized on the pair', () => {
  it('two players 10 u apart give a passing two-shot (each body alone would be under 15%)', () => {
    const a = lookBodyPoints([0, 0, 0])
    const b = lookBodyPoints([10, 0, 0])
    const all = [...a, ...b]
    const center: LookVec3 = [5, 0, 0.35]
    const dist = lookDistance(subjectFrame(all).extent, view.vfov, view.aspect)
    const found = searchPose({ around: [{ center, heading: 0, from: 'side' }], subjects: [a, b], dist, view, safe: LOOK_SAFE_DEFAULT, probe: ({ cam, aim, subjects }) => clear(cam, aim, subjects.flat()) })
    expect(found.pose).not.toBeNull()
    const p = found.pose!.pose
    expect(poseVerdict(p.cam, p.aim, [a, b], view, undefined, { safe: LOOK_SAFE_DEFAULT })).toEqual([])
    // Each body alone is too small for a single look: the size band is the union's.
    expect(poseFit(p.cam, p.aim, a, 0.35, view).reasons.some((r) => /< 15%/.test(r))).toBe(true)
  })
  it('gives the same answer with no lens ladder (absent or empty) as before, and names no lens', () => {
    const a = lookBodyPoints([0, 0, 0])
    const b = lookBodyPoints([10, 0, 0])
    const center: LookVec3 = [5, 0, 0.35]
    const dist = lookDistance(subjectFrame([...a, ...b]).extent, view.vfov, view.aspect)
    const input = { around: [{ center, heading: 0, from: 'side' as const }], subjects: [a, b], dist, view, safe: LOOK_SAFE_DEFAULT, probe: ({ cam, aim, subjects }: LookPose) => clear(cam, aim, subjects.flat()) }
    const plain = searchPose(input)
    expect(searchPose({ ...input, lenses: [] })).toEqual(plain)
    expect(plain.pose).not.toBeNull()
    expect('vfov' in plain.pose!).toBe(false)
    expect(plain.refused.every((x) => !('vfov' in x) && x.pose.vfov === undefined)).toBe(true)
    // A one-lens ladder at the view's own lens: the same place, now naming its lens.
    const one = searchPose({ ...input, lenses: [view.vfov] })
    expect(one.pose!.pose.cam).toEqual(plain.pose!.pose.cam)
    expect(one.pose!.vfov).toBe(view.vfov)
  })
  it('names a subject under the per-subject minimum', () => {
    const a = lookBodyPoints([0, 0, 0])
    const far = lookBodyPoints([400, 0, 0])
    const r = poseVerdict([200, 300, 0.35], [200, 0, 0.35], [a, far], view)
    expect(r.some((x) => x.startsWith('subject 1:') && x.includes(`${LOOK_MIN_SUBJECT_FRACTION * 100}%`))).toBe(true)
  })
})

describe('a lens per candidate (searchPose lenses)', () => {
  // One place 10 u from a pair standing 8 u apart: a 20 degree vertical lens (about 35 horizontal
  // at 16:9) cannot hold them, a 60 degree one can.
  const a = lookBodyPoints([10, -4, 0])
  const b = lookBodyPoints([10, 4, 0])
  const pose: LookPose = { cam: [0, 0, 0.35], aim: [10, 0, 0.35], subjects: [a, b] }
  const probed: (number | undefined)[] = []
  const probe = (p: LookPose) => { probed.push(p.vfov); return clear(p.cam, p.aim, p.subjects.flat()) }

  it('picks the first lens that fits, the narrower one refused with its reasons and its lens', () => {
    probed.length = 0
    const found = searchPose({ poses: [pose], dist: 10, view, lenses: [20, 60], order: 'given', probe })
    expect(found.pose).not.toBeNull()
    expect(found.pose!.vfov).toBe(60)
    expect(found.pose!.pose.vfov).toBe(60)
    expect(found.refused).toHaveLength(1)
    expect(found.refused[0].vfov).toBe(20)
    expect(found.refused[0].reasons.some((r) => /off screen/.test(r))).toBe(true)
    // The refused lens failed its fit and was never probed; the probe got the chosen pose with its lens.
    expect(probed).toEqual([60])
    // The same pose fits in the wide lens alone, in the search's own verdict.
    expect(poseVerdict(pose.cam, pose.aim, [a, b], { ...view, vfov: 60 })).toEqual([])
  })

  it('tries every lens of one place before the next place (candidate-major)', () => {
    const near = { ...pose, cam: [2, 0, 0.35] as LookVec3 }
    // 25 degrees (about 43 horizontal at 16:9) holds 7.9 u across at 10 u: the 8 u pair is off
    // screen in both lenses at both places. (At 30 degrees the far place holds them in 84% of the
    // width, inside the band now that the size is measured per axis.)
    const found = searchPose({ poses: [near, pose], dist: 10, view, lenses: [20, 25], order: 'given', probe })
    // Both lenses refuse both places: the refused list is in the order tried.
    expect(found.pose).toBeNull()
    expect(found.refused.map((x) => [x.index, x.vfov])).toEqual([[0, 20], [1, 25], [2, 20], [3, 25]])
    expect(found.refused.map((x) => x.pose.cam[0])).toEqual([2, 2, 0, 0])
  })

  it('keeps a pose\'s own lens over the ladder', () => {
    const found = searchPose({ poses: [{ ...pose, vfov: 20 }], dist: 10, view, lenses: [60], order: 'given', probe })
    expect(found.pose).toBeNull()
    expect(found.refused.map((x) => x.vfov)).toEqual([20])
  })

  it('runLook draws the chosen lens and names it', async () => {
    let cam: LookVec3 = [0, 20, 2]
    let target: LookVec3 = [0, 0, 0]
    let vfov = 20
    const set: number[] = []
    const deps: LookDeps = {
      probe: clear,
      project: (points) => ({ points: projectPose(cam, target, points, vfov, view.aspect, view.width, view.height), width: view.width, height: view.height, vfov, aspect: view.aspect }),
      currentCamera: () => cam,
      seekPaused: () => {},
      pose: (p, t) => { cam = p; target = t },
      resolve: () => ({ points: [[0, 0, 1]], heading: null }),
      settle: async () => {},
      lens: (deg) => { set.push(deg); vfov = deg; return deg },
    }
    const v = await runLook(deps, 10, { stable: true, lenses: [20, 30] })
    if ('error' in v) throw new Error(v.error)
    expect(v.lens).toBeDefined()
    expect(set).toEqual([v.lens])
    expect(v.ok).toBe(true)
    // A ladder with no way to set the lens is refused, never drawn in the wrong lens.
    const { lens: _drop, ...noLens } = deps
    expect(await runLook(noLens, 10, { lenses: [20] })).toEqual({ error: 'this build cannot set a lens for a lens ladder' })
  })
})