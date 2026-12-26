// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, describe, expect, it, onTestFinished } from 'vitest'
import { warmDrawn } from './compileReady3d'
import type { EffectFiles } from './particleDraw3d'
import { GeneratorPools, type GeneratorEntry, type GeneratorParticles } from './particleGenerators3d'
import { GEN_GPU_ROWS, GEN_GPU_VERTEX, uploadTableRows } from './genGpuPool3d'
import { genGpuStats } from './genGpuStep3d'

const files = { texture: () => new THREE.Texture() } as unknown as EffectFiles

function gen(collide = 0): GeneratorEntry {
  const particles = {
    ints: { max_count: 64, initialParticleCount: 8, enablePhysicsCollision: collide },
    floats: { lifetime: [1], initialVelocity: [0, 0, 1], globalVelocityScale: [1], emitterScaleFactor: [1, 1, 1] },
    properties: { emissionRate: { constant: 20 }, emissionVelocityScaleProperty: { constant: 1 } },
    functions: [], colors: [], textures: { baseMap: { name: 'baseMap', file: 'fx-1.png', layers: 1, srgb: true, signed: false } },
  } as unknown as GeneratorParticles
  return { kind: 'particles', name: 'g', particles, duration: [0, 0.5], delay: [0], maxLifetime: 1 } as unknown as GeneratorEntry
}

const gpuMeshes = (root: THREE.Object3D) => root.children.filter((c) => c.name.includes(':gpu:')) as THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>[]

afterEach(() => { delete (window as { __it3dGenGpuOff?: boolean }).__it3dGenGpuOff })

describe('GenGpuPool in GeneratorPools', () => {
  it('is made at load beside the CPU pool, warm-drawn, with no instance attributes', () => {
    const root = new THREE.Group()
    const pools = new GeneratorPools(root, 'test')
    const before = genGpuStats.gpu
    pools.prepare(gen(), files)
    const [m] = gpuMeshes(root)
    expect(m).toBeDefined()
    expect(genGpuStats.gpu - before).toBe(1)
    expect(warmDrawn.has(m)).toBe(true)
    expect(Object.keys(m.geometry.attributes)).toEqual(['position'])
    expect(m.material.vertexShader).toBe(GEN_GPU_VERTEX)
    expect(m.material.vertexShader).toContain('gl_InstanceID')
  })

  it('a frame of plays writes no CPU particle and schedules one pass; the draw covers the live rows', () => {
    const root = new THREE.Group()
    const pools = new GeneratorPools(root, 'test')
    const g = gen()
    pools.prepare(g, files)
    const passes = genGpuStats.passes
    for (let f = 0; f < 10; f++) {
      pools.begin()
      for (let p = 0; p < 3; p++) expect(pools.play(`p${p}`, g, files, new THREE.Matrix4().makeTranslation(p, 0, 0), 0.1 + f / 60 + p * 0.05, 7 + p, false)).toBe(true)
      pools.end()
      expect(pools.count).toBe(0) // nothing went through the CPU pool's writer
    }
    expect(genGpuStats.passes - passes).toBe(10)
    const [m] = gpuMeshes(root)
    expect(m.geometry.instanceCount).toBe(64 * 3)
    expect(m.visible).toBe(true)
  })

  it('colliding generators run on the GPU pool with the pass collision on', () => {
    const root = new THREE.Group()
    const pools = new GeneratorPools(root, 'test')
    const before = genGpuStats.gpu
    pools.prepare(gen(1), files)
    expect(genGpuStats.gpu - before).toBe(1)
    expect(gpuMeshes(root)).toHaveLength(1)
  })

  it('the collision off switch and the off switch keep the CPU pool', () => {
    const root = new THREE.Group()
    const pools = new GeneratorPools(root, 'test')
    const cpu = genGpuStats.cpu
    const collision = genGpuStats.reasons.collision ?? 0, off = genGpuStats.reasons.off ?? 0
    onTestFinished(() => {
      expect((genGpuStats.reasons.collision ?? 0) - collision).toBe(1)
      expect((genGpuStats.reasons.off ?? 0) - off).toBe(1)
    })
    ;(window as { __it3dGenGpuCollideOff?: boolean }).__it3dGenGpuCollideOff = true
    onTestFinished(() => { delete (window as { __it3dGenGpuCollideOff?: boolean }).__it3dGenGpuCollideOff })
    pools.prepare(gen(1), files)
    ;(window as { __it3dGenGpuOff?: boolean }).__it3dGenGpuOff = true
    pools.prepare(gen(), files)
    expect(gpuMeshes(root)).toHaveLength(0)
    expect(genGpuStats.cpu - cpu).toBe(2)
  })

  it('a GPU generator\'s looping plays stay on the CPU and are counted once as loopPlay', () => {
    const pools = new GeneratorPools(new THREE.Group(), 'test')
    const g = gen()
    pools.prepare(g, files)
    const before = genGpuStats.reasons.loopPlay ?? 0
    for (let f = 0; f < 3; f++) {
      pools.begin()
      pools.play('idle', g, files, new THREE.Matrix4(), f / 60, 5, true)
      pools.end()
    }
    expect((genGpuStats.reasons.loopPlay ?? 0) - before).toBe(1)
  })

  it('a looping layer makes a loop pool at load; its looping plays go to it, no CPU particle, no loopPlay', () => {
    const root = new THREE.Group()
    const pools = new GeneratorPools(root, 'test', null, true)
    const g = gen()
    const loops = genGpuStats.gpuLoop
    pools.prepare(g, files)
    const loopMesh = root.children.find((c) => c.name.includes(':gpu-loop:')) as THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>
    expect(loopMesh).toBeDefined()
    expect(warmDrawn.has(loopMesh)).toBe(true)
    expect(genGpuStats.gpuLoop - loops).toBe(1)
    const before = genGpuStats.reasons.loopPlay ?? 0
    for (let f = 0; f < 3; f++) {
      pools.begin()
      // A placed effect seen 400 s into its loop: still on the GPU, its row live (a loop never ends).
      expect(pools.play('placed', g, files, new THREE.Matrix4(), 400 + f / 60, 5, true)).toBe(true)
      pools.end()
      expect(pools.count).toBe(0)
    }
    expect((genGpuStats.reasons.loopPlay ?? 0) - before).toBe(0)
    expect(loopMesh.geometry.instanceCount).toBe(64)
    expect(loopMesh.visible).toBe(true)
  })

  it('a long emission window keeps the one-shot plays on the CPU but still makes the loop pool', () => {
    const root = new THREE.Group()
    const pools = new GeneratorPools(root, 'test', null, true)
    const g = gen()
    g.duration = [0, 90]
    const long = genGpuStats.reasons.emissionWindowLong ?? 0
    pools.prepare(g, files)
    expect((genGpuStats.reasons.emissionWindowLong ?? 0) - long).toBe(1)
    expect(gpuMeshes(root)).toHaveLength(0)
    const loopMesh = root.children.find((c) => c.name.includes(':gpu-loop:')) as THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>
    expect(loopMesh).toBeDefined()
    pools.begin()
    expect(pools.play('placed', g, files, new THREE.Matrix4(), 120, 5, true)).toBe(true)
    pools.end()
    expect(pools.count).toBe(0)
    // A one-shot play of the same generator goes through the CPU pool's writer.
    pools.begin()
    pools.play('shot', g, files, new THREE.Matrix4(), 0.2, 5, false)
    pools.end()
    expect(pools.count).toBeGreaterThan(0)
  })

  it('the clip pattern (play, seek back 30 s, forward 2 s, 0.5x for 7 s): no eviction, one re-simulation a seek', () => {
    const root = new THREE.Group()
    const pools = new GeneratorPools(root, 'test')
    const g = gen()
    pools.prepare(g, files)
    const [m] = gpuMeshes(root)
    const pool = (pools as unknown as { gpu: Map<GeneratorEntry, { schedule: { rows: number; playSeconds: number } }> }).gpu.get(g)!
    // A renderer stand-in: the pass's decisions run (resims, carries), the GPU work is a no-op.
    const gl = { MAX_DRAW_BUFFERS: 1, MAX_TEXTURE_SIZE: 2, getParameter: (p: number) => (p === 1 ? 8 : 16384) }
    const renderer = { getContext: () => gl, properties: { get: () => ({}) }, extensions: { has: () => true }, initTexture() {}, copyTextureToTexture() {},
      getRenderTarget: () => null, setRenderTarget() {}, render() {}, xr: { enabled: false } } as unknown as THREE.WebGLRenderer
    // A film's events: one play every 1/40 s from 0 to 60 s; a caller plays every event live at t.
    const frame = (t: number) => {
      pools.begin()
      const end = pool.schedule.playSeconds
      for (let n = Math.max(0, Math.ceil((t - end) * 40)); n / 40 <= t && n < 2400; n++) pools.play(`shot${n}`, g, files, new THREE.Matrix4(), t - n / 40, 3 + n, false)
      pools.end()
      m.onBeforeRender(renderer, new THREE.Scene(), new THREE.Camera(), m.geometry, m.material, null as unknown as THREE.Group)
    }
    for (let f = 0; f < 600; f++) frame(30 + f / 60) // 10 s of 1x play
    // The seek frame's CPU work: the schedule's loops are O(rows + plays), never x age or particles.
    const sch = (pool as unknown as { schedule: { loopIters: number; rows: number } }).schedule
    const iters0 = sch.loopIters
    const t0 = performance.now()
    frame(10)
    const seekMs = performance.now() - t0
    const plays = Math.ceil(pool.schedule.playSeconds * 40) + 1
    console.info(`seek frame: ${sch.loopIters - iters0} schedule iterations, ${plays} plays, ${sch.rows} rows, ${seekMs.toFixed(2)} ms in Node`)
    expect(sch.loopIters - iters0).toBeLessThanOrEqual(plays * sch.rows + 2 * sch.rows)
    frame(40) // back where it was
    const evicted = genGpuStats.evicted, resims = genGpuStats.resims, passes = genGpuStats.passes, grown = genGpuStats.grown, fresh0 = genGpuStats.freshRows
    frame(10) // seek back 30 s
    frame(12) // forward 2 s
    for (let f = 1; f <= 420; f++) frame(12 + f / 120) // 7 s of wall time at 0.5x (60 frames a second): 3.5 s of film
    expect(genGpuStats.evicted - evicted).toBe(0)
    // A seek re-simulates each live play once: as one reset pass when its plays are known, or as
    // fresh rows when the seek lands on other events (here: none overlap). Never more.
    expect(genGpuStats.resims - resims).toBeLessThanOrEqual(2)
    const live = Math.ceil(pool.schedule.playSeconds * 40) + 1
    expect(genGpuStats.freshRows - fresh0).toBeLessThanOrEqual(live * 2 + 3.5 * 40 + 2)
    expect(genGpuStats.passes - passes).toBe(422) // one pass a frame
    expect(genGpuStats.grown - grown).toBe(0) // the rows the play needed already fit the seeks
    expect(pool.schedule.rows).toBeLessThanOrEqual(128)
  })

  it('a pass that did not link keeps its plays on the GPU pool: counted, recorded, logged, nothing drawn', () => {
    const root = new THREE.Group()
    const pools = new GeneratorPools(root, 'test')
    const g = gen()
    pools.prepare(g, files)
    const [m] = gpuMeshes(root)
    const pool = (pools as unknown as { gpu: Map<GeneratorEntry, { linkFailed: boolean; failed: boolean; describe(): { rows: number } }> }).gpu.get(g)!
    // A renderer whose pass program failed to link (the draw linked) and whose links are finished.
    const passMaterial = (pool as unknown as { pass: THREE.Material }).pass
    const bad = {}, good = {}
    const gl = { MAX_DRAW_BUFFERS: 1, MAX_TEXTURE_SIZE: 2, LINK_STATUS: 0x8b82, getParameter: (p: number) => (p === 1 ? 8 : 16384),
      getProgramParameter: (p: object) => p === good, getProgramInfoLog: () => "ERROR: 0:12: 'input' : Illegal use of reserved word\nERROR: 0:12: '' : syntax error" }
    const props = { get: (mat: THREE.Material) => ({ currentProgram: { program: mat === passMaterial ? bad : good, isReady: () => true } }) }
    const renderer = { getContext: () => gl, properties: props, extensions: { has: () => true }, initTexture() {}, copyTextureToTexture() {},
      getRenderTarget: () => null, setRenderTarget() {}, render() {}, xr: { enabled: false } } as unknown as THREE.WebGLRenderer
    const passFailed = genGpuStats.passLinkFailed, drawFailed = genGpuStats.drawLinkFailed, records = genGpuStats.linkFailures.length
    const errors: unknown[] = []
    const error = console.error
    console.error = (...a: unknown[]) => { errors.push(a.join(' ')) }
    onTestFinished(() => { console.error = error })
    for (let f = 0; f < 3; f++) {
      pools.begin()
      pools.play('shot', g, files, new THREE.Matrix4(), 0.1 + f / 60, 7, false)
      pools.end()
      m.onBeforeRender(renderer, new THREE.Scene(), new THREE.Camera(), m.geometry, m.material, null as unknown as THREE.Group)
    }
    expect(pool.linkFailed).toBe(true)
    expect(pool.failed).toBe(false) // not the unsupported-renderer hand-off
    expect(pools.count).toBe(0) // nothing went through the CPU pool's writer
    expect(pool.describe().rows).toBe(1) // the play is on the GPU pool's books
    expect(m.visible).toBe(false)
    expect(genGpuStats.passLinkFailed - passFailed).toBe(1) // read once, not once a frame
    expect(genGpuStats.drawLinkFailed - drawFailed).toBe(0)
    expect(genGpuStats.linkFailures.length - records).toBe(1)
    const rec = genGpuStats.linkFailures[genGpuStats.linkFailures.length - 1]
    expect(rec.program).toBe('pass')
    expect(rec.pool).toBe(m.name)
    expect(rec.log).toContain('reserved word')
    expect(errors).toHaveLength(1)
    expect(String(errors[0])).toContain('reserved word')
  })

  it('frames with nothing playing leave a pool as the whole of `end` leaves it, whatever plays before and after', () => {
    interface Inside { byKey: Map<string, number>; clock: number; pending: unknown; info: unknown[]; schedule: { table: Float32Array; dirty: Set<number>; loopIters: number } }
    const g = gen()
    const side = (whole: boolean) => {
      const root = new THREE.Group()
      const pools = new GeneratorPools(root, 'test')
      pools.prepare(g, files)
      const [m] = gpuMeshes(root)
      const pool = (pools as unknown as { gpu: Map<GeneratorEntry, Inside> }).gpu.get(g)!
      // A map that never says it is empty: this side goes the whole way every frame.
      if (whole) Object.defineProperty(pool.byKey, 'size', { get: () => 1 })
      return { pools, m, pool }
    }
    const idle = side(false), whole = side(true)
    const gl = { MAX_DRAW_BUFFERS: 1, MAX_TEXTURE_SIZE: 2, getParameter: (p: number) => (p === 1 ? 8 : 16384) }
    const renderer = { getContext: () => gl, properties: { get: () => ({}) }, extensions: { has: () => true }, initTexture() {}, copyTextureToTexture() {},
      getRenderTarget: () => null, setRenderTarget() {}, render() {}, xr: { enabled: false } } as unknown as THREE.WebGLRenderer
    let shown = 0, hidden = 0
    const frame = (n: number, plays: [key: string, age: number][]) => {
      const states = [idle, whole].map(({ pools, m, pool }) => {
        // What the warm-up does to an empty pool in between: one instance, shown.
        if (n % 50 === 7) { m.geometry.instanceCount = 1; m.visible = true }
        pools.begin()
        for (const [key, age] of plays) pools.play(key, g, files, new THREE.Matrix4().makeTranslation(1, 2, 3), age, 5, false)
        pools.end()
        const before = { count: m.geometry.instanceCount, visible: m.visible, pending: pool.pending === null }
        if (m.visible) m.onBeforeRender(renderer, new THREE.Scene(), new THREE.Camera(), m.geometry, m.material, null as unknown as THREE.Group)
        const u = m.material.uniforms
        return { ...before, clock: pool.clock, i: u.uSToI.value, f: u.uSToF.value, keys: [...pool.byKey], rows: pool.info.filter(Boolean).length, dirty: [...pool.schedule.dirty], table: Array.from(pool.schedule.table) }
      })
      expect(states[0], `frame ${n}`).toEqual(states[1])
      if (states[0].visible) shown++; else hidden++
    }
    let n = 0
    for (let k = 0; k < 20; k++) frame(n++, []) // nothing has ever played
    for (let k = 0; k < 40; k++) frame(n++, [['a', k / 60], ...(k > 10 ? [['b', (k - 10) / 60] as [string, number]] : [])])
    for (let k = 0; k < 90; k++) frame(n++, []) // over
    for (let k = 0; k < 40; k++) frame(n++, [['c', k / 60]])
    for (let k = 0; k < 5; k++) frame(n++, [['c', 30]]) // past its end: a call, no row
    for (let k = 0; k < 30; k++) frame(n++, k % 3 ? [] : [['d', 0.2]])
    expect(shown).toBeGreaterThan(80)
    expect(hidden).toBeGreaterThan(100)
  })

  it('a growth carries the state into the taller target: no re-simulation', () => {
    const root = new THREE.Group()
    const pools = new GeneratorPools(root, 'test')
    const g = gen()
    pools.prepare(g, files)
    const [m] = gpuMeshes(root)
    const gl = { MAX_DRAW_BUFFERS: 1, MAX_TEXTURE_SIZE: 2, getParameter: (p: number) => (p === 1 ? 8 : 16384) }
    const renderer = { getContext: () => gl, properties: { get: () => ({}) }, extensions: { has: () => true }, initTexture() {}, copyTextureToTexture() {},
      getRenderTarget: () => null, setRenderTarget() {}, render() {}, xr: { enabled: false } } as unknown as THREE.WebGLRenderer
    const resims = genGpuStats.resims, grown = genGpuStats.grown
    for (let f = 0; f < 120; f++) {
      pools.begin()
      for (let n = 0; n <= f; n++) if (f / 60 - n / 60 < 1.5) pools.play(`k${n}`, g, files, new THREE.Matrix4(), f / 60 - n / 60, n + 1, false)
      pools.end()
      m.onBeforeRender(renderer, new THREE.Scene(), new THREE.Camera(), m.geometry, m.material, null as unknown as THREE.Group)
    }
    expect(genGpuStats.grown - grown).toBeGreaterThan(0)
    expect(genGpuStats.resims - resims).toBe(1) // the first pass only (no earlier pass to step from)
  })

  it('a busy film (40 plays a second for 10 s) evicts nothing: plays end with their particles, rows grow and stay bounded', () => {
    const root = new THREE.Group()
    const pools = new GeneratorPools(root, 'test')
    const g = gen()
    pools.prepare(g, files)
    const [m] = gpuMeshes(root)
    const pool = (pools as unknown as { gpu: Map<GeneratorEntry, { schedule: { rows: number; playSeconds: number } }> }).gpu.get(g)!
    const evicted = genGpuStats.evicted
    const grown = genGpuStats.grown
    const live = new Map<string, number>() // key -> start (film seconds)
    let next = 0, most = 0
    for (let f = 0; f < 600; f++) {
      const t = 30 + f / 60
      while (next / 40 <= f / 60) live.set(`shot${next}`, 30 + next++ / 40)
      pools.begin()
      // A caller drops a play once play() says it is done (as the layers do).
      for (const [key, start] of live) if (!pools.play(key, g, files, new THREE.Matrix4(), t - start, 3 + next, false)) live.delete(key)
      pools.end()
      most = Math.max(most, live.size)
      expect(m.geometry.instanceCount).toBeLessThanOrEqual(64 * pool.schedule.rows)
    }
    expect(genGpuStats.evicted - evicted).toBe(0)
    expect(genGpuStats.grown - grown).toBeGreaterThan(0)
    // Plays end at their window + lifetime (0.5 + 1 s here), not at a fixed 15 s: about 61 at once.
    expect(pool.schedule.playSeconds).toBeLessThan(1.6)
    expect(most).toBeLessThan(70)
    expect(pool.schedule.rows).toBeGreaterThanOrEqual(most)
    expect(pool.schedule.rows).toBeLessThanOrEqual(128)
    expect(GEN_GPU_ROWS).toBe(16)
  })
})

describe('uploadTableRows', () => {
  const stub = (version: number | undefined) => {
    const calls: unknown[][] = []
    const rec = (name: string) => (...a: unknown[]) => { calls.push([name, ...a]) }
    const gl = {
      TEXTURE0: 0x84c0, TEXTURE_2D: 0x0de1, RGBA: 0x1908, FLOAT: 0x1406,
      UNPACK_FLIP_Y_WEBGL: 0x9240, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241, UNPACK_ALIGNMENT: 0x0cf5,
      UNPACK_ROW_LENGTH: 0x0cf2, UNPACK_SKIP_PIXELS: 0x0cf4, UNPACK_SKIP_ROWS: 0x0cf3,
      pixelStorei: rec('pixelStorei'), texSubImage2D: rec('texSubImage2D'),
      getParameter: () => { throw new Error('getParameter is a GPU round trip') },
      getError: () => { throw new Error('getError is a GPU round trip') },
    }
    const handle = {}
    const renderer = {
      getContext: () => gl,
      properties: { get: () => (version === undefined ? {} : { __webglTexture: handle, __version: version }) },
      state: { activeTexture: rec('activeTexture'), bindTexture: rec('bindTexture'), unbindTexture: rec('unbindTexture') },
      initTexture: rec('initTexture'), copyTextureToTexture: rec('copyTextureToTexture'),
    } as unknown as THREE.WebGLRenderer
    return { gl, handle, renderer, calls }
  }
  const table = () => {
    const t = new THREE.DataTexture(new Float32Array(8 * 4 * 4), 8, 4, THREE.RGBAFormat, THREE.FloatType)
    t.needsUpdate = true
    return t
  }
  const box = () => new THREE.Box2(new THREE.Vector2(), new THREE.Vector2())

  it('uploads the dirty rows with one texSubImage2D and reads nothing back', () => {
    const t = table()
    const { gl, handle, renderer, calls } = stub(t.version)
    uploadTableRows(renderer, t, 1, 3, box(), new THREE.Vector2())
    expect(calls.map((c) => c[0])).toEqual([
      'activeTexture', 'bindTexture', 'pixelStorei', 'pixelStorei', 'pixelStorei', 'pixelStorei', 'pixelStorei', 'pixelStorei',
      'texSubImage2D', 'unbindTexture',
    ])
    expect(calls[0]).toEqual(['activeTexture', gl.TEXTURE0])
    expect(calls[1]).toEqual(['bindTexture', gl.TEXTURE_2D, handle])
    expect(calls).toContainEqual(['pixelStorei', gl.UNPACK_ROW_LENGTH, 0])
    expect(calls).toContainEqual(['pixelStorei', gl.UNPACK_SKIP_ROWS, 0])
    expect(calls).toContainEqual(['pixelStorei', gl.UNPACK_SKIP_PIXELS, 0])
    expect(calls).toContainEqual(['pixelStorei', gl.UNPACK_FLIP_Y_WEBGL, false])
    expect(calls[8]).toEqual(['texSubImage2D', gl.TEXTURE_2D, 0, 0, 1, 8, 2, gl.RGBA, gl.FLOAT, t.image.data, 1 * 8 * 4])
  })

  it('a table three has not uploaded at its version goes up whole through initTexture', () => {
    const t = table()
    for (const version of [undefined, t.version - 1]) {
      const { renderer, calls } = stub(version)
      uploadTableRows(renderer, t, 1, 3, box(), new THREE.Vector2())
      expect(calls.map((c) => c[0])).toEqual(['initTexture'])
    }
  })
})
