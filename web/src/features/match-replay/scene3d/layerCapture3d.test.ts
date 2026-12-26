// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, expect, it } from 'vitest'

import { batchedLayerSources, compileByClipping } from './compileReady3d'
import { MapCut3d } from './mapCut3d'
import type { SurfaceModel } from './mapModel'
import { PERF_TOGGLES_DEFAULT } from './perfToggles3d'
import { ReplayScene3d } from './replayScene3d'
import { drawnBy } from './surfaceProbe3d'

afterEach(() => { delete window.__it3dPerfToggles })

function fixture() {
  const scene = new THREE.Scene()
  const root = new THREE.Group()
  const geometry = new THREE.BoxGeometry()
  for (const name of ['cMacro', 'cUv', 'cCoh']) geometry.setAttribute(name, geometry.getAttribute('uv'))
  geometry.setAttribute('cRow', new THREE.Float32BufferAttribute(new Float32Array(geometry.getAttribute('position').count), 1))
  const source = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial())
  const lit = new THREE.MeshStandardMaterial({ alphaTest: 0.5 })
  lit.userData.layersMerged = true
  const lone = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ transparent: true }))
  const classic = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial())
  classic.material.userData.textures = ['layer']
  root.add(source, classic, lone)
  const events: string[] = []
  const layer = {
    root, surfaces: [source, classic, lone], animations: [],
    glowAnimation: {
      setEnabled() {},
      resetCopies() { events.push('reset') },
      adoptCopies() {
        expect(source.material).toBe(lit)
        expect(drawnBy(source)).toBeNull()
        events.push('glow')
      },
    },
  } as unknown as SurfaceModel
  const mapCut = new MapCut3d()
  const compiled: THREE.Mesh[][] = []
  // Three's compile walks hidden sources too, unlike the cube camera's draw.
  const renderer = {
    compile() {
      const meshes: THREE.Mesh[] = []
      scene.traverse(o => { if (o instanceof THREE.Mesh && o.material) meshes.push(o) })
      compiled.push(meshes)
      return new Set(meshes.map(m => m.material))
    },
  } as unknown as THREE.WebGLRenderer
  const replay = Object.create(ReplayScene3d.prototype) as ReplayScene3d
  Object.assign(replay, {
    scene, model: { root: new THREE.Group() }, mapCut, knobs: { ...PERF_TOGGLES_DEFAULT },
    setFar() {}, drawLampShadows() {}, remeasureFloorDrop() {},
    lighting: {
      split: { setResting() {} }, setStaticCasters() {}, fitHaze() {},
      lightLayer() { source.material = lit; events.push('light') },
      compileCapture() {
        compileByClipping(renderer, scene, new THREE.PerspectiveCamera(), null)
        return Promise.resolve()
      },
      recaptureProbes() { events.push(drawnBy(source) ? 'batch' : 'mesh') },
      releaseLayer() { expect(drawnBy(source)).toBeNull() },
    },
  })
  return { replay, layer, root, source, classic, lone, lit, events, compiled, mapCut }
}

it('compiles both passes with the final layer draws, keeping the cut and the probe material', async () => {
  window.__it3dPerfToggles = { oneLayerCompile: true, compileDrawnOnly: false }
  const { replay, layer, root, source, classic, lone, lit, events, compiled, mapCut } = fixture()
  try {
    expect(replay.beginLayer(layer)).toBe(true)
    const batch = drawnBy(source) as THREE.Mesh
    const instanced = drawnBy(classic)
    expect(batch).toBeInstanceOf(THREE.BatchedMesh)
    expect(instanced).toBeInstanceOf(THREE.InstancedMesh)
    expect(batch.material).toBe(lit)
    expect(lit.clippingPlanes).toBe(mapCut.planes)
    for (let i = 0; i < 2; i++) {
      await replay.compileForCapture(root)
      expect(compiled[i]).toEqual([lone, batch, instanced])
      expect(source.material).toBe(lit)
    }
    window.__it3dPerfToggles.oneLayerCompile = false
    replay.finishLayer(layer)
    expect(events).toEqual(['light', 'reset', 'glow', 'batch'])
    expect(drawnBy(source)).toBe(batch)
  } finally { replay.detachLayer() }
  expect(root.children).toEqual([source, classic, lone])
  expect(source.visible).toBe(true)
})

it('undoes an interrupted load and reopens the cached layer with the original order when off', async () => {
  const { replay, layer, root, source, classic, lone, events, compiled } = fixture()
  window.__it3dPerfToggles = { oneLayerCompile: true }
  try {
    replay.beginLayer(layer)
    expect(source.visible).toBe(false)
    replay.detachLayer()
    replay.finishLayer(layer)
    expect(events).toEqual(['light', 'reset', 'glow'])
    expect(source.visible).toBe(true)
    expect(drawnBy(classic)).toBeNull()
    expect(batchedLayerSources.has(source)).toBe(false)
    expect(batchedLayerSources.has(classic)).toBe(false)
    events.length = 0
    delete window.__it3dPerfToggles
    replay.beginLayer(layer)
    await replay.compileForCapture(root)
    expect(compiled[0]).toEqual([source, classic, lone])
    replay.finishLayer(layer)
    expect(events).toEqual(['light', 'mesh', 'reset', 'glow'])
  } finally { replay.detachLayer() }
})

it('restores just the parked sources on a compile error and still warms other hidden meshes', () => {
  window.__it3dPerfToggles = { oneLayerCompile: true, compileDrawnOnly: true }
  const { replay, layer, root, source, classic, lone, lit } = fixture()
  const original = classic.material
  lone.visible = false
  try {
    replay.beginLayer(layer)
    const renderer = {
      compile() {
        expect(source.material).toBeNull()
        expect(classic.material).toBeNull()
        expect(lone.material).toBeInstanceOf(THREE.MeshStandardMaterial)
        throw new Error('interrupted compile')
      },
    } as unknown as THREE.WebGLRenderer
    expect(() => compileByClipping(renderer, root, new THREE.PerspectiveCamera(), null)).toThrow('interrupted compile')
    expect(source.material).toBe(lit)
    expect(classic.material).toBe(original)
  } finally { replay.detachLayer() }
  expect(lone.visible).toBe(false)
})
