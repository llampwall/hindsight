// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { expect, it, vi } from 'vitest'

import { clearLateCompiler, compileByClipping, compileReady, linkThenShow, neverDrawn, setLateCompiler, waitWhileLinking } from './compileReady3d'

type Program = { isReady: () => boolean | null; getUniforms?: () => unknown; name?: string; cacheKey?: string }

function fakeRenderer(programs: Map<THREE.Material, Program | undefined>): THREE.WebGLRenderer {
  return {
    compile: () => new Set(programs.keys()),
    properties: { get: (m: THREE.Material) => ({ currentProgram: programs.get(m) }) },
  } as unknown as THREE.WebGLRenderer
}

const settled = (p: Promise<void>): Promise<boolean> =>
  Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 60))])

it('waits until every program is linked', async () => {
  let ready = false
  const a = new THREE.MeshBasicMaterial()
  const wait = compileReady(fakeRenderer(new Map([[a, { isReady: () => ready }]])), new THREE.Scene(), new THREE.PerspectiveCamera())
  expect(await settled(wait)).toBe(false)
  ready = true
  expect(await settled(wait)).toBe(true)
})

it('does each linked program first use in the wait, so ANGLE loads its D3D executables before the first draw', async () => {
  let ready = false
  let uses = 0
  const a = new THREE.MeshBasicMaterial()
  const wait = compileReady(
    fakeRenderer(new Map([[a, { isReady: () => ready, getUniforms: () => { uses++; return {} } }]])),
    new THREE.Scene(),
    new THREE.PerspectiveCamera(),
  )
  expect(await settled(wait)).toBe(false)
  expect(uses).toBe(0) // not while the link is still running: that would block on it
  ready = true
  expect(await settled(wait)).toBe(true)
  expect(uses).toBe(1)
})

it('at the end, does the first use of every linked program the renderer holds, not only those it waited on', async () => {
  const used: string[] = []
  const program = (name: string, ready: boolean | null) => ({ isReady: () => ready, getUniforms: () => { used.push(name); return {} } })
  const a = new THREE.MeshBasicMaterial()
  const renderer = fakeRenderer(new Map([[a, program('waited', true)]]))
  // The other state's program of a material (its currentProgram moved on), one still linking, one deleted.
  ;(renderer as unknown as { info: { programs: unknown[] } }).info = { programs: [program('other state', true), program('linking', false), program('deleted', null)] }
  expect(await settled(compileReady(renderer, new THREE.Scene(), new THREE.PerspectiveCamera()))).toBe(true)
  expect(used).toEqual(['waited', 'other state'])
})

it('asks once a look about a program, however many waits and materials are on it', async () => {
  let ready = false
  let asks = 0
  const shared = { isReady: () => { asks++; return ready } }
  const wait = () => compileReady(fakeRenderer(new Map([[new THREE.MeshBasicMaterial(), shared], [new THREE.MeshBasicMaterial(), shared]])), new THREE.Scene(), new THREE.PerspectiveCamera())
  const both = Promise.all([wait(), wait()])
  expect(asks).toBe(1)
  ready = true
  await both
  expect(asks).toBe(2)
})

it('asks in turn, and rests ten times as long as the answers took (a round trip to the graphics process each)', async () => {
  const asks = Array.from({ length: 10 }, () => 0)
  const start = performance.now()
  const programs = asks.map((_, i) => ({
    isReady: () => {
      asks[i]++
      for (const t = performance.now(); performance.now() - t < 1;) { /* the round trip */ }
      return performance.now() - start > 200
    },
  }))
  const total = () => asks.reduce((a, b) => a + b, 0)
  const wait = compileReady(fakeRenderer(new Map(programs.map((p) => [new THREE.MeshBasicMaterial(), p]))), new THREE.Scene(), new THREE.PerspectiveCamera())
  expect(total()).toBeLessThanOrEqual(3)
  await wait
  expect(Math.min(...asks)).toBeGreaterThanOrEqual(1)
  expect(total()).toBeLessThan(50) // asked every 10 ms, all of them, it was 200
})

it('settles when a pending material is disposed mid-compile (three left the promise hanging)', async () => {
  const a = new THREE.MeshBasicMaterial()
  const programs = new Map<THREE.Material, Program | undefined>([[a, { isReady: () => false }]])
  const wait = compileReady(fakeRenderer(programs), new THREE.Scene(), new THREE.PerspectiveCamera())
  expect(await settled(wait)).toBe(false)
  programs.set(a, undefined) // disposed: its properties hold no program any more
  expect(await settled(wait)).toBe(true)
})

it('counts a deleted program (isReady null) as done, and gives up after maxMs', async () => {
  const deleted = compileReady(fakeRenderer(new Map([[new THREE.MeshBasicMaterial(), { isReady: () => null }]])), new THREE.Scene(), new THREE.PerspectiveCamera())
  expect(await settled(deleted)).toBe(true)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const slow = Object.assign(new THREE.MeshStandardMaterial(), { name: 'mat_slow' })
  const stuck = compileReady(fakeRenderer(new Map([[slow, { isReady: () => false, name: 'MeshStandardMaterial', cacheKey: 'layers-arrays-v16-9' }]])), new THREE.Scene(), new THREE.PerspectiveCamera(), null, 20)
  expect(await settled(stuck)).toBe(true)
  // The programs that outlasted the wait are named, for the load's report.
  const timeouts = (globalThis as { __it3dCompileTimeouts?: { total: number; pending: { material: string; program: string }[] }[] }).__it3dCompileTimeouts
  expect(timeouts?.at(-1)).toMatchObject({ total: 1, pending: [{ material: 'MeshStandardMaterial:mat_slow', program: 'MeshStandardMaterial layers-arrays-v16-9' }] })
  expect(warn).toHaveBeenCalledTimes(1)
  warn.mockRestore()
})

it('keeps waiting past maxMs while programs finish, here or in another wait, and gives up once none does', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const start = performance.now(), after = (ms: number) => ({ isReady: () => performance.now() - start > ms })
  const wait = (...programs: Program[]) => compileReady(fakeRenderer(new Map(programs.map((p) => [new THREE.MeshBasicMaterial(), p]))), new THREE.Scene(), new THREE.PerspectiveCamera(), null, 80)
  const ended: Record<string, number> = {}
  const other = wait(after(50), after(100), after(150), after(200))
  const last = wait(after(240)).then(() => { ended.last = performance.now() - start })
  const never = wait({ isReady: () => false }).then(() => { ended.never = performance.now() - start })
  const outer = waitWhileLinking(new Promise(() => {}), 80).then(() => { ended.outer = performance.now() - start })
  await Promise.all([other, last, never, outer])
  expect(ended.last).toBeGreaterThan(200)
  expect(ended.never).toBeGreaterThan(300)
  expect(ended.outer).toBeGreaterThan(300)
  // Only the wait with a program that never links gave up.
  expect(warn).toHaveBeenCalledTimes(1)
  warn.mockRestore()
})

it('compileByClipping compiles each clip-plane group primed to its own plane count, and puts every material back', () => {
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
  const cut = new THREE.MeshStandardMaterial({ clippingPlanes: [plane] })
  const free = new THREE.MeshStandardMaterial()
  const scene = new THREE.Scene()
  const map = new THREE.Mesh(new THREE.BufferGeometry(), cut)
  const player = new THREE.Mesh(new THREE.BufferGeometry(), free)
  player.visible = false // three's compile walks hidden objects too
  scene.add(map, player)
  let primed = -1
  const passes: { primed: number; materials: THREE.Material[] }[] = []
  const renderer = {
    localClippingEnabled: true,
    autoClear: true,
    shadowMap: { autoUpdate: true },
    getRenderTarget: () => null,
    setRenderTarget: () => undefined,
    // The primer's draw leaves three's clip state at its material's plane count.
    render: (s: THREE.Scene) => { primed = ((s.children[0] as THREE.Mesh).material as THREE.Material).clippingPlanes?.length ?? 0 },
    compile: (root: THREE.Object3D) => {
      const materials: THREE.Material[] = []
      root.traverse((o) => { const m = (o as THREE.Mesh).material; if (m) materials.push(m as THREE.Material) })
      passes.push({ primed, materials })
      return new Set(materials)
    },
  } as unknown as THREE.WebGLRenderer
  const pending = compileByClipping(renderer, scene, new THREE.PerspectiveCamera(), null)
  expect(passes).toEqual([{ primed: 1, materials: [cut] }, { primed: 0, materials: [free] }])
  expect([...pending]).toEqual([cut, free])
  expect([map.material, player.material]).toEqual([cut, free])
})

it('builds no program for a mesh hidden for good, and leaves it its material', () => {
  const old = window.__it3dPerfToggles
  const root = new THREE.Scene()
  const [drawn, later, never] = [0, 1, 2].map(() => new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()))
  later.visible = never.visible = false
  neverDrawn.add(never)
  root.add(drawn, later, never)
  const materials = [drawn, later, never].map((m) => m.material)
  const renderer = {
    localClippingEnabled: false,
    compile: (s: THREE.Object3D) => {
      const out = new Set<THREE.Material>()
      s.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.Material | null; if (m) out.add(m) })
      return out
    },
  } as unknown as THREE.WebGLRenderer
  const compiled = () => [...compileByClipping(renderer, root, new THREE.PerspectiveCamera(), null)]
  try {
    window.__it3dPerfToggles = {}
    expect(compiled()).toEqual(materials)
    window.__it3dPerfToggles = { compileDrawnOnly: true }
    // One only hidden now is still compiled: it may be shown later.
    expect(compiled()).toEqual(materials.slice(0, 2))
    expect([drawn, later, never].map((m) => m.material)).toEqual(materials)
  } finally { window.__it3dPerfToggles = old }
})

it('linkThenShow hides a late object until its programs link, and draws at once with no scene', async () => {
  const mesh = new THREE.Mesh()
  let shown = 0
  expect(linkThenShow(mesh, () => shown++)).toBe(true)
  expect(shown).toBe(0)
  let finish = (): void => {}
  const calls: [THREE.Object3D, boolean | undefined][] = []
  const compiler = (o: THREE.Object3D, alone?: boolean): Promise<void> => { calls.push([o, alone]); return new Promise((r) => { finish = r }) }
  setLateCompiler(compiler)
  try {
    expect(linkThenShow(mesh, () => shown++, true)).toBe(false)
    expect(calls).toEqual([[mesh, true]])
    await Promise.resolve()
    expect(shown).toBe(0)
    finish()
    await new Promise((r) => setTimeout(r, 0))
    expect(shown).toBe(1)
  } finally {
    clearLateCompiler(compiler)
  }
})

it('waits on the program it built even when a later compile moves the material to another (camouflage)', async () => {
  let ready = false
  const a = new THREE.MeshBasicMaterial()
  const programs = new Map<THREE.Material, Program | undefined>([[a, { isReady: () => ready }]])
  const wait = compileReady(fakeRenderer(programs), new THREE.Scene(), new THREE.PerspectiveCamera())
  programs.set(a, { isReady: () => true }) // the camouflaged variant, compiled next and linked first
  expect(await settled(wait)).toBe(false)
  ready = true
  expect(await settled(wait)).toBe(true)
})
