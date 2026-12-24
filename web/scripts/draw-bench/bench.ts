// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** bench.ts: the arms `draw-bench.mjs` runs. Times are the script alone: the context is a stub (`glStub.ts`). */
import * as THREE from 'three'

import { flatDrawState, installFlatDraw } from '../../src/features/match-replay/scene3d/flatDraw3d'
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

/** The timing: skipped under `--check`. */
function timing(): void {
  const FRAMES = 900
  const { renderer, stub } = makeRenderer()
  const b = makeScene()
  // The two paths take turns of 30 frames in one process, so the PC's other load falls on both alike.
  const spent: Record<string, number[]> = { three: [], flat: [] }
  const calls: Record<string, number> = {}
  for (let f = 0; f < FRAMES; f++) {
    const arm = Math.floor(f / 30) % 2 === 0 ? 'three' : 'flat'
    flatDrawState.on = arm === 'flat'
    b.tick(f)
    stub.reset()
    const t = performance.now()
    renderer.render(b.scene, b.camera)
    const ms = performance.now() - t
    if (f > FRAMES / 3 && f % 30 > 5) { spent[arm].push(ms); calls[arm] = stub.calls() }
  }
  for (const [arm, v] of Object.entries(spent)) console.log(`${arm.padEnd(8)} best ${Math.min(...v).toFixed(2)} ms  median ${median(v).toFixed(2)} ms  ${calls[arm]} context calls`)
  console.log('last flat frame:', JSON.stringify((renderer as unknown as { __it3dFlat: unknown }).__it3dFlat))
}
if (!process.argv.includes('--check')) timing()

/**
 * The picture check: the same frames through three alone and through our path, each on a context of its
 * own, comparing all the card holds at every draw. The mesh ids differ between the two, nothing else may.
 */
function picture(name: string, frames: number, make: (r: THREE.WebGLRenderer) => (frame: number) => void): number {
  const run = (flat: boolean) => {
    const { renderer: r, stub: s } = makeRenderer()
    const card = new CardState(s.samplers)
    const step = make(r)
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
const wrong = picture('the fight', 6, (r) => { const s = makeScene(); return (f) => { s.tick(f); r.render(s.scene, s.camera) } }) + picture('hard cases', 50, (r) => { const s = makeCases(r); return (f) => s.step(r, f) })
process.exit(wrong > 0 ? 1 : 0)