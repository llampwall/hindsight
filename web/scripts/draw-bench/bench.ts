// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** bench.ts: the arms `draw-bench.mjs` runs. Times are the script alone: the context is a stub (`glStub.ts`). */
import * as THREE from 'three'

import { dropUnfinished, flatDrawState, installFlatDraw, markStill } from '../../src/features/match-replay/scene3d/flatDraw3d'
import { makeCases } from './cases'
import { CardState } from './drawnState'
import { makeGl, type StubGl } from './glStub'
import { makeScene } from './scene'

export function makeRenderer(): { renderer: THREE.WebGLRenderer; stub: StubGl } {
  const stub = makeGl()
  const canvas = { width: 1920, height: 1080, style: {}, addEventListener() {}, removeEventListener() {}, getContext: () => stub.gl }
  const renderer = new THREE.WebGLRenderer({ canvas: canvas as unknown as HTMLCanvasElement, context: stub.gl })
  renderer.debug.checkShaderErrors = false
  installFlatDraw(renderer)
  return { renderer, stub }
}

const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1]

/** Walked before a cold frame: more than the processor's cache holds, as the app's own work between draws. */
const elsewhere = new Float64Array(12_000_000)
let walked = 0

/** The timing: skipped under `--check`. The two paths take turns of 20 frames in one process, so the PC's other load falls on both alike. */
function timing(cold: boolean, frames: number, only = ''): void {
  const { renderer, stub } = makeRenderer()
  const b = makeScene()
  const spent: Record<string, number[]> = { three: [], flat: [] }
  const calls: Record<string, number> = {}
  for (let f = 0; f < frames; f++) {
    const arm = only || (Math.floor(f / 20) % 2 === 0 ? 'three' : 'flat')
    flatDrawState.on = arm === 'flat'
    b.tick(f)
    if (cold) for (let i = 0; i < elsewhere.length; i += 8) walked += elsewhere[i]
    stub.reset()
    const t = performance.now()
    b.draw(renderer)
    const ms = performance.now() - t
    if (f > frames / 3 && f % 20 > 5) { spent[arm].push(ms); calls[arm] = stub.calls() }
  }
  for (const [arm, v] of Object.entries(spent)) if (v.length > 0) console.log(`${cold ? 'cold' : 'hot '}  ${arm.padEnd(6)} best ${Math.min(...v).toFixed(2)} ms  median ${median(v).toFixed(2)} ms  ${calls[arm]} context calls`)
}
/** `--layouts`: how many object layouts (V8 maps) the scene's live objects have after 60 frames, by class. A line of code that meets more than four looks every field up in a table (FRAME-RATE.md section 17). */
function layouts(): number {
  const same = new Function('a', 'b', 'return %HaveSameMap(a, b)') as (a: object, b: object) => boolean
  const { renderer } = makeRenderer(), b = makeScene(), kinds = new Map<string, object[]>(), seen = new Set<object>()
  flatDrawState.on = true
  for (let f = 0; f < 60; f++) { b.tick(f); b.draw(renderer) }
  const see = (family: string, o: object | null | undefined) => {
    if (!o || seen.has(o)) return
    seen.add(o)
    const name = `${family}: ${o.constructor.name}`, known = kinds.get(name) ?? []
    if (!known.some((k) => same(k, o))) kinds.set(name, [...known, o])
  }
  b.scene.traverse((o) => {
    see('object', o)
    const m = o as THREE.Mesh
    if (!m.isMesh) return
    see('geometry', m.geometry); see('material', m.material as THREE.Material)
    for (const v of Object.values(m.material)) if (v instanceof THREE.Texture) see('texture', v)
    for (const a of Object.values(m.geometry.attributes)) see('attribute', a)
  })
  let many = 0
  for (const family of ['object', 'geometry', 'material', 'texture', 'attribute']) {
    const mine = [...kinds].filter(([k]) => k.startsWith(`${family}:`))
    for (const [k, v] of mine) if (v.length > 2) { many = 1; console.log(`  ${k} has ${v.length}: a field some have and others do not is missing from FIELDS (web/threeInternals.ts)`) }
    console.log(`layouts, ${family}: ${mine.reduce((n, [, v]) => n + v.length, 0)} (${mine.map(([k, v]) => `${k.slice(family.length + 2)} ${v.length}`).join(', ')})`)
  }
  return many
}
if (process.argv.includes('--layouts')) process.exit(layouts())
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7)
if (only) { timing(true, 900, only); process.exit(0) }
if (!process.argv.includes('--check')) { timing(false, 600); timing(true, 480); if (walked !== 0) console.log(walked) }

/**
 * The picture check: the same frames through three alone and through our path, each on a context of its
 * own, comparing all the card holds at every draw. The mesh ids differ between the two, nothing else may.
 */
function picture(name: string, make: (r: THREE.WebGLRenderer) => { frames: number; step: (frame: number) => void }): number {
  const run = (flat: boolean) => {
    const { renderer: r, stub: s } = makeRenderer()
    const card = new CardState(s.samplers)
    const { step, frames } = make(r)
    const stats = (r as unknown as { __it3dFlat: { flat: number; why: Record<string, number> } }).__it3dFlat
    let taken = 0
    const out: string[][] = []
    for (let f = 0; f < frames; f++) { flatDrawState.on = flat; out.push(card.draws(s.record(() => step(f)))); taken += stats.flat }
    // Three's one shared shadow material keeps the last map it was given, which its shader multiplies into a
    // color nobody stores: whichever map is bound there changes nothing.
    const depth = (r.info.programs ?? []).filter((p) => (p as unknown as { type: string }).type === 'MeshDepthMaterial').map((p) => (p as unknown as { program: { __h: string } }).program.__h)
    const idle = (line: string) => depth.some((h) => line.startsWith(`${h}.map`))
    return { out: out.map((fr) => fr.map((d) => d.split('\n').filter((l) => !idle(l)).join('\n'))), taken, why: stats.why }
  }
  const a = run(false), c = run(true)
  let bad = 0
  a.out.forEach((frame, i) => {
    if (frame.length !== c.out[i].length) { bad++; console.log(`  frame ${i}: ${frame.length} draws, ours ${c.out[i].length}`) }
    frame.forEach((d, k) => {
      if (d === c.out[i][k] || bad++ >= 6) return
      const x = d.split('\n'), y = (c.out[i][k] ?? '').split('\n')
      console.log(`  frame ${i} draw ${k}: three`, x.filter((v) => !y.includes(v)).slice(0, 4), 'ours', y.filter((v) => !x.includes(v)).slice(0, 4))
    })
  })
  console.log(`picture check, ${name}: ${a.out.flat().length} draws, ${bad} differ; last renders ours ${c.taken}, three's by reason ${JSON.stringify(c.why)}`)
  return bad
}
const wrong = picture('the fight', (r) => { const s = makeScene(); return { frames: 6, step: (f) => { s.tick(f); s.draw(r) } } }) + picture('hard cases', (r) => { const s = makeCases(r); return { frames: s.frames, step: (f) => s.step(r, f) } })
/** A material marked still that moves all the same: put right within its turn, named, and never taken as still again. */
function brokenPromise(): number {
  const { renderer: r, stub: s } = makeRenderer()
  const card = new CardState(s.samplers)
  const m = new THREE.MeshStandardMaterial({ name: 'liar', roughness: 0.25 })
  markStill(m)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  camera.position.z = 5
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(), m))
  flatDrawState.on = true
  const rough = () => /roughness=(\S+)/.exec(card.draws(s.record(() => r.render(scene, camera)))[0])?.[1]
  for (let i = 0; i < 4; i++) rough()
  m.roughness = 0.75
  let frames = 0
  while (rough() !== '0.75' && frames < 2000) frames++
  m.roughness = 0.5
  const after = rough()
  const { moved } = (r as unknown as { __it3dFlat: { moved: Record<string, number> } }).__it3dFlat
  console.log(`broken promise: seen after ${frames} renders, named ${JSON.stringify(moved)}, the next change at once: ${after === '0.5'}`)
  return frames <= 512 && after === '0.5' && Object.keys(moved).length === 1 ? 0 : 1
}
/** Renders that throw partway: what they leave on three's stacks is dropped, and the next render leaves nothing. */
function failedPictures(): number {
  const { renderer: r } = makeRenderer()
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  camera.position.z = 5
  scene.add(mesh)
  mesh.onBeforeRender = () => { throw new Error('a draw that fails') }
  let threw = 0
  for (let i = 0; i < 3; i++) try { r.render(scene, camera) } catch { threw++ }
  const left = dropUnfinished(r)
  mesh.onBeforeRender = () => {}
  r.render(scene, camera)
  const after = dropUnfinished(r)
  console.log(`failed pictures: ${threw} threw, ${left} left unfinished and dropped, ${after} after the next one`)
  return threw === 3 && left === 3 && after === 0 ? 0 : 1
}
process.exit(wrong + brokenPromise() + failedPictures() > 0 ? 1 : 0)