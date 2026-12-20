// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { carriedPath, staticPath, trailEmit, trailStart, trailUpdate, Trails } from './trailGenerators3d'

const inputs = { scaleA: 1, scaleB: 1 }
const material = () => ({ ints: { max_count: 32 }, floats: { lifetime: [1], maxSegmentLength: [1], maxTrailLength: [100], initialSegmentWidth: [1] }, properties: {}, functions: [], colors: [], uv: 'distance', textures: { baseMap: { file: 'test', layers: 1 } } })

describe('trail replay', () => {
  it('lays segments along the emitter path and kills them by age', () => {
    const m = material(), st: any = { seed: 1, age: 0 }
    trailStart(m, st, new THREE.Vector3(), inputs)
    trailUpdate(m, st, 0, inputs)
    trailEmit(m, st, new THREE.Vector3(3, 0, 0), inputs)
    expect(st.segs.map((s: any) => s.pos.x)).toEqual([3, 2, 1, 0])
    trailUpdate(m, st, 1.1, inputs)
    trailUpdate(m, st, 0, inputs)
    expect(st.segs.every((s: any) => s.age > 1)).toBe(true)
  })

  // efge d0470cae generator b37bf530 (the Frag/Spike blast carriers' smoke trail, shader 8e501074), as
  // the weapons export writes it (schema 138): width(u) = initialSegmentWidth x segmentWidthProperty(u)
  // in world units (infinite-library lit-generators.md section 5), u the arc distance over the trail's
  // length (input 7); the intensity constant 2 and segmentBaseColor carried into each segment.
  it('gives the blast smoke trail its tag width, intensity and color', () => {
    const fn = (type: number, domainMax: number, rangeMin: number, rangeMax: number, flags: number, coefs: number[]) =>
      ({ type, domainMax, rangeMin, rangeMax, flags, exclusionMin: flags ? 0.001 : 0, exclusionMax: flags ? 0.002 : 0, coefs: [...coefs, 0, 0, 0, 0] })
    const m: any = {
      ints: { max_count: 6, trailPrimitiveShape: 0, clampScreenWidth: 0, useAlphaBlackWhitePoint: 1 },
      floats: { lifetime: [0.5], maxSegmentLength: [2], maxTrailLength: [0], initialSegmentWidth: [0.15], segmentBaseColor: [0.8307701, 0.69387203, 0.658375] },
      properties: {
        segmentWidthProperty: { input: 7, function: 0 }, segmentAlphaProperty: { input: 4, function: 2 },
        segmentAlphaProperty2: { input: 7, function: 4 }, segmentIntensityProperty: { constant: 2 },
        alphaBlackPoint: { constant: 0.05 }, alphaWhitePoint: { constant: 1 },
      },
      colorProperties: { segmentColorProperty: { constant: 0, from: 0, to: 0 } },
      colors: [[1, 1, 1]],
      functions: [
        fn(7, 0.305, 0.5, 3, 52, [-28.566881, 13.012825, 0, 0]), fn(7, 3.4028235e38, 0, 0, 0, [-3.645984, 7.1618204, -3.3856907, 0.86985344]),
        fn(7, 0.7033333, 0, 1, 52, [5.7483926, -6.064554, 0, 1]), fn(7, 3.4028235e38, 0, 0, 0, [0, 0, 0, 0]),
        fn(4, 0.50166667, 0, 1, 52, [0, 1, 0, 0]), fn(7, 3.4028235e38, 0, 0, 0, [2.1247966, -8.283477, 6.706849, -0.548169]),
      ],
      uv: 'length', textures: {},
    }
    const st: any = { seed: 1, age: 0 }
    trailStart(m, st, new THREE.Vector3(), inputs)
    trailUpdate(m, st, 0, inputs)
    trailEmit(m, st, new THREE.Vector3(1.5, 0, 0), inputs) // under maxSegmentLength: the root follows, no new segment
    trailUpdate(m, st, 1 / 60, inputs)
    const [head, tail] = st.segs
    expect(st.segs).toHaveLength(2)
    expect(head.width).toBeCloseTo(0.075, 5) // u 0: 0.15 x 0.5
    expect(tail.width).toBeCloseTo(0.45, 3) // u 1: 0.15 x 3
    expect(tail.alpha).toBeCloseTo(0, 2) // segmentAlphaProperty2 at u 1
    expect(head.intensity).toBe(2)
    expect(head.color[0]).toBeCloseTo(0.8307701, 3)
    expect(head.color[2]).toBeCloseTo(0.658375, 3)
  })

  it('restarts at the emitter on a backward seek or a large jump', () => {
    const tex = new THREE.Texture(); tex.image = { width: 1, height: 1 }
    const trails = new Trails(new THREE.Group(), { texture: () => tex })
    const gen = { trail: material(), blend: 0 }
    const play = (x: number, t: number) => trails.play('one', gen, new THREE.Matrix4().makeTranslation(x, 0, 0), t, inputs, 1)
    play(0, 1); play(3, 1.1)
    expect((trails as any).plays.get('one').st.segs.length).toBeGreaterThan(2)
    play(10, 0.5)
    expect((trails as any).plays.get('one').st.segs).toHaveLength(2)
    play(20, 1)
    expect((trails as any).plays.get('one').st.segs).toHaveLength(2)
    trails.dispose()
  })

  it('re-simulates along the emitter path on a seek to what playing through shows', () => {
    const tex = new THREE.Texture(); tex.image = { width: 1, height: 1 }
    const gen = { trail: { ...material(), floats: { ...material().floats, maxSegmentLength: [0.5] } }, blend: 0 }
    const at = (t: number) => new THREE.Matrix4().makeTranslation(10 * t, 2 * t * t, 0)
    const path = (a: number, out: THREE.Matrix4) => { out.copy(at(a)); return true }
    const played = new Trails(new THREE.Group(), { texture: () => tex })
    const end = 90
    for (let f = 0; f <= end; f++) played.play('one', gen, at(f / 60), f / 60, inputs, 7, path)
    const seeked = new Trails(new THREE.Group(), { texture: () => tex })
    seeked.play('one', gen, at(0.2), 0.2, inputs, 7, path) // somewhere else first, then a jump
    seeked.play('one', gen, at(end / 60), end / 60, inputs, 7, path)
    const a = (played as any).plays.get('one').st, b = (seeked as any).plays.get('one').st
    expect(b.segs.length).toBeGreaterThan(2)
    expect(b.segs.length).toBe(a.segs.length)
    a.segs.forEach((s: any, i: number) => {
      const t = b.segs[i]
      expect(t.pos.distanceTo(s.pos)).toBeLessThan(1e-6)
      expect(t.age).toBeCloseTo(s.age, 9)
      expect(t.rand).toBe(s.rand)
    })
    expect(b.total).toBeCloseTo(a.total, 6)
    played.dispose(); seeked.dispose()
  })

  it('moves a carried emitter by its carrier\'s track, and skips where the track has no point', () => {
    const world = new THREE.Matrix4().makeTranslation(100, 0, 0)
    const anchor = new THREE.Matrix4().makeTranslation(105, 1, 0) // the marker at age 2, 1 u above the carrier
    const path = carriedPath(anchor, world, 2, (a, out) => { if (a < 1) return false; out.set(a, 0, 0); return true })
    const out = new THREE.Matrix4()
    expect(path(0.5, out)).toBe(false)
    expect(path(1.5, out)).toBe(true)
    expect(new THREE.Vector3().setFromMatrixPosition(out).toArray()).toEqual([104.5, 1, 0])
    expect(staticPath(anchor)(7, out) && new THREE.Vector3().setFromMatrixPosition(out).toArray()).toEqual([105, 1, 0])
  })

  it('keeps a strip with the plays\' program key, outside the scene, after every play has ended', () => {
    const tex = new THREE.Texture(); tex.image = { width: 1, height: 1 }
    const root = new THREE.Group()
    const trails = new Trails(root, { texture: () => tex })
    trails.begin()
    trails.play('one', { trail: material(), blend: 0 }, new THREE.Matrix4(), 1, inputs, 1)
    const drawn = (trails as any).plays.get('one').mesh.material as THREE.ShaderMaterial
    const k = trails.keeper.material
    // What three's program key reads off these materials: the same for both.
    const key = (m: THREE.ShaderMaterial) => [m.vertexShader, m.fragmentShader, JSON.stringify(m.defines), m.transparent, m.side, m.forceSinglePass, m.blending]
    expect(key(k)).toEqual(key(drawn))
    expect(trails.keeper.parent).toBeNull()
    let disposed = false
    k.addEventListener('dispose', () => { disposed = true })
    trails.begin(); trails.end() // the play is not seen: it ends, its material is disposed
    expect((trails as any).plays.size).toBe(0)
    expect(disposed).toBe(false)
    trails.dispose()
    expect(disposed).toBe(true)
  })
})
