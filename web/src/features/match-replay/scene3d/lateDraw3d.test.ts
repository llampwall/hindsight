// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { clearLateCompiler, clearLateDrawer, linkThenShow, setLateCompiler, setLateDrawer } from './compileReady3d'
import { makeLateDrawer } from './lateDraw3d'

/** A renderer that records, for each render, its target and which meshes would draw. */
function fakeRenderer() {
  let target: THREE.WebGLRenderTarget | null = null
  const draws: { target: THREE.WebGLRenderTarget | null; drawn: string[] }[] = []
  const renderer = {
    shadowMap: { autoUpdate: true, needsUpdate: false },
    getRenderTarget: () => target,
    setRenderTarget: (t: THREE.WebGLRenderTarget | null) => { target = t },
    render: (scene: THREE.Scene) => {
      const drawn: string[] = []
      scene.traverseVisible((o) => { if ((o as THREE.Mesh).isMesh) drawn.push(o.name) })
      draws.push({ target, drawn })
    },
  } as unknown as THREE.WebGLRenderer
  return { renderer, draws }
}

describe('makeLateDrawer', () => {
  it('draws a late-shown object into the scene buffer and the meter target before show runs, and nothing else', async () => {
    const { renderer, draws } = fakeRenderer()
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const other = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
    other.name = 'map'
    scene.add(other)
    const holder = new THREE.Group()
    holder.visible = false // a player not spawned yet
    scene.add(holder)
    const corpse = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
    corpse.name = 'corpse'
    corpse.visible = false // kept hidden until show
    holder.add(corpse)

    const buffer = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType })
    const meterTarget = new THREE.WebGLRenderTarget(192, 108, { type: THREE.FloatType })
    const drawer = makeLateDrawer({
      renderer, scene, camera,
      buffer: () => buffer,
      meter: () => { renderer.setRenderTarget(meterTarget); renderer.render(scene, camera) },
    })
    setLateDrawer(drawer)
    const compiler = () => Promise.resolve()
    setLateCompiler(compiler)
    let drawsAtShow = -1
    try {
      corpse.visible = linkThenShow(corpse, () => { drawsAtShow = draws.length; corpse.visible = true })
      await new Promise((r) => setTimeout(r, 0))
    } finally {
      clearLateDrawer(drawer)
      clearLateCompiler(compiler)
    }

    expect(draws.map((d) => d.target)).toEqual([buffer, meterTarget])
    for (const d of draws) expect(d.drawn).toEqual(['corpse'])
    expect(drawsAtShow).toBe(2)
    // Left as found: the holder hidden, the map shown, the buffer unscissored, the target back.
    expect(holder.visible).toBe(false)
    expect(corpse.visible).toBe(true)
    expect(other.visible).toBe(true)
    expect(buffer.scissorTest).toBe(false)
    expect(renderer.getRenderTarget()).toBe(null)
  })
})
