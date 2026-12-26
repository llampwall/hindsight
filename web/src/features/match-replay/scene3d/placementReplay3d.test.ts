// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { recordPlacement } from './placementReplay3d'

/** Use a real matrix and typed attributes, reusing the same inputs on each call. */
function fixture() {
  const attr = () => new THREE.InstancedBufferAttribute(new Float32Array(8), 4)
  const pool = {
    n: 0, ready: true, at: new THREE.Vector3(), mesh: { instanceMatrix: new THREE.InstancedBufferAttribute(new Float32Array(32), 16) },
    color: attr(), params: attr(), bill: attr(), rand: attr(), alphaBW: attr(),
  }
  const rows: number[][] = []
  const light: number[] = []
  const paths: number[] = []
  const calls: number[] = []
  const m = new THREE.Matrix4()
  const v = new THREE.Vector3()
  let age = 1
  let updates = 0
  const flashes = { add(p: THREE.Vector3) { light.push(p.x) } }
  const pools = {
    pools: new Map([['sparks', pool]]),
    begin() { pool.n = 0 },
    end() {
      rows.push(pool.n ? [pool.n, pool.at.x, pool.color.array[0], pool.mesh.instanceMatrix.array[12]] : [0])
    },
  }
  const generators = {
    begin() {}, end() {},
    play(_key: string, _entry: object, _files: object, at: THREE.Matrix4) { calls.push(at.elements[12]) },
  }
  const trails = {
    begin() {}, end() {}, setFiles() {},
    play(_key: string, _entry: object, _at: THREE.Matrix4, _t: number, _scales: object, _seed: number, path: (a: number, out: THREE.Matrix4) => boolean) {
      const out = new THREE.Matrix4()
      if (path(age, out)) paths.push(out.elements[12])
    },
  }
  const idle = {
    ctx: { flashes, root: new THREE.Group() }, debugRows: [], fadeRows: [], pools, generators, trails,
    updateFlares() {},
    update(frame: number) {
      updates++
      pools.begin()
      if (frame > 0) {
        pool.n = 1
        pool.at.set(frame / 3, 0, 0)
        pool.color.setXYZW(0, frame, 0, 0, 1)
        pool.mesh.instanceMatrix.array[12] = -frame
      }
      for (const x of [frame, frame + 1]) {
        flashes.add(v.set(x, 0, 0))
        generators.play('shot', {}, {}, m.makeTranslation(-x, 0, 0))
      }
      trails.play('streak', {}, m, frame, {}, 0, (_a, out) => { out.makeTranslation(v.x * 2, 0, 0); return true })
      pools.end()
    },
  }
  return { idle, pool, rows, calls, paths, light, changePath: () => { age++ }, updates: () => updates }
}

describe('the warm placement experiment', () => {
  it('reapplies independent mutable inputs, the lit prefix, empty resets and strip history', () => {
    const { idle, pool, rows, calls, light, paths, updates } = fixture()
    const play = () => { idle.update(2); idle.update(0) }
    const tape = recordPlacement({ idle }, () => 'scope', play)
    expect(tape.counts.idle).toBe(2)
    expect(tape.particleBytes).toBe(36 * 4 + 24)
    pool.at.setScalar(50)
    pool.color.array.fill(42)
    pool.mesh.instanceMatrix.array.fill(42)
    for (let i = 0; i < 2; i++) tape.replay(play)
    expect(updates()).toBe(2)
    expect(rows).toEqual(Array(3).fill([[1, 2 / 3, 2, -2], [0]]).flat())
    expect(calls).toEqual(Array(3).fill([-2, -3, -0, -1]).flat())
    expect(light).toEqual(Array(3).fill([2, 3, 0, 1]).flat())
    expect(paths).toEqual([6, 2, 6, 2, 6, 2])
    idle.update(5)
    expect(rows.at(-1)).toEqual([1, 5 / 3, 5, -5])
  })

  it('rejects drift and restores the original methods on all exits', () => {
    const { idle, pool, changePath } = fixture()
    const { update, generators, ctx } = idle
    const play = () => idle.update(10)
    let view = 'fp'
    const tape = recordPlacement({ idle }, () => view, play)
    expect(() => tape.replay(() => {})).toThrow(/consumed/)
    expect(() => tape.replay(() => idle.update(10.001))).toThrow(/mismatch/)
    view = 'free'
    expect(() => tape.replay(play)).toThrow(/mismatch/)
    view = 'fp'
    pool.ready = false
    expect(() => tape.replay(play)).toThrow(/pool changed/)
    pool.ready = true
    changePath()
    expect(() => tape.replay(play)).toThrow(/strip ages/)
    const original = generators.play
    expect(() => recordPlacement({ idle }, () => view, () => { play(); throw new Error('stop') })).toThrow('stop')
    expect(idle.update).toBe(update)
    expect(generators.play).toBe(original)
    expect(Object.hasOwn(ctx.root, 'updateWorldMatrix')).toBe(false)
  })
})
