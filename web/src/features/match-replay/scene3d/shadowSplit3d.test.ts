// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { AFTER_AO_LAYER } from './afterAoLayer3d'
import { OCCLUDED_AFTER_AO_LAYER, OCCLUDED_LAYER } from './playerHide3d'
import { SHADOW_PROXY_LAYER } from './shadowProxy3d'
import { freeDepth, ShadowSplit } from './shadowSplit3d'

type Pass = { children: THREE.Object3D[]; scene: THREE.Object3D }

/** A stand-in renderer whose stock shadow pass records what it walks and makes a map like three. */
function fakeRenderer(sun: THREE.DirectionalLight) {
  const passes: Pass[] = []
  const merges: { kept: unknown; into: unknown; autoClear: boolean; scene: THREE.Object3D }[] = []
  const cameraMasks: number[] = []
  // Passes and merges in the order they ran.
  const order: string[] = []
  let target: THREE.WebGLRenderTarget | null = null
  let made = 0
  const shadowMap = {
    enabled: true,
    autoUpdate: false,
    needsUpdate: false,
    render(_lights: THREE.Light[], scene: THREE.Object3D, camera?: THREE.Camera) {
      if (!this.autoUpdate && !this.needsUpdate) return
      passes.push({ children: [...scene.children], scene })
      order.push('pass')
      if (camera) cameraMasks.push(camera.layers.mask)
      if (!sun.shadow.map) sun.shadow.map = Object.assign(new THREE.WebGLRenderTarget(1, 1), { name: `map${made++}` })
      this.needsUpdate = false
    },
  }
  const renderer = {
    shadowMap,
    autoClear: true,
    getRenderTarget: () => target,
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    setRenderTarget: (t: THREE.WebGLRenderTarget | null) => { target = t },
    // Only a scene render uploads a geometry's buffers: the merge must come through here, its quad in the scene.
    render(scene: THREE.Object3D) {
      const quad = scene.children.find((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | undefined
      if (quad) merges.push({ kept: quad.material.uniforms.tStatic.value, into: target, autoClear: this.autoClear, scene })
      order.push('merge')
    },
    renderBufferDirect: () => { throw new Error('renderBufferDirect draws without uploading the geometry') },
  }
  return { renderer: renderer as unknown as THREE.WebGLRenderer, shadowMap, passes, merges, cameraMasks, order }
}

function setup() {
  const scene = new THREE.Scene()
  const sun = new THREE.DirectionalLight()
  const map = new THREE.Group()
  const layer = new THREE.Group()
  const player = new THREE.Group()
  scene.add(sun, map, layer, player)
  const f = fakeRenderer(sun)
  const split = new ShadowSplit(f.renderer, scene, sun)
  const update = (s: THREE.Object3D = scene, lights: THREE.Light[] = [sun]) => {
    f.shadowMap.needsUpdate = true
    ;(f.renderer.shadowMap as unknown as { render: (l: THREE.Light[], s: THREE.Object3D, c: THREE.Camera) => void }).render(lights, s, new THREE.PerspectiveCamera())
  }
  return { scene, sun, map, layer, player, split, update, ...f }
}

describe('ShadowSplit', () => {
  it('draws the static casters once, then only what moves, merging the kept map in', () => {
    const t = setup()
    t.split.setStatic([t.map, t.layer])
    t.update()
    expect(t.passes.map((p) => p.children)).toEqual([[t.map, t.layer], [t.sun, t.player]])
    const kept = t.sun.shadow.map === null ? null : t.merges[0].kept
    expect(t.merges).toHaveLength(1)
    expect(t.merges[0].into).toBe(t.sun.shadow.map)
    expect(t.merges[0].kept).not.toBe(t.sun.shadow.map)
    t.update()
    t.update()
    expect(t.passes.slice(2).map((p) => p.children)).toEqual([[t.sun, t.player], [t.sun, t.player]])
    expect(t.merges.map((m) => m.kept)).toEqual([kept, kept, kept])
    expect(t.renderer.getRenderTarget()).toBeNull()
  })

  it('merges through a scene render without clearing the moving casters, then gives autoClear back', () => {
    const t = setup()
    t.split.setStatic([t.map])
    t.update()
    expect(t.merges).toHaveLength(1)
    expect(t.merges[0].scene).not.toBe(t.scene)
    expect(t.merges[0].autoClear).toBe(false)
    expect(t.renderer.autoClear).toBe(true)
    expect(t.renderer.getRenderTarget()).toBeNull()
  })

  it('redraws the static part once after invalidate or new static roots', () => {
    const t = setup()
    t.split.setStatic([t.map])
    t.update()
    t.split.invalidate()
    t.update()
    expect(t.passes.map((p) => p.children.length)).toEqual([1, 3, 1, 3])
    t.split.setStatic([t.map, t.layer])
    t.update()
    expect(t.passes.slice(4).map((p) => p.children)).toEqual([[t.map, t.layer], [t.sun, t.player]])
  })

  it('leaves other scenes, other lights, no static roots and split off to the stock pass', () => {
    const t = setup()
    t.update() // no static roots yet
    t.split.setStatic([t.map])
    const other = new THREE.Group()
    t.update(other)
    t.update(t.scene, [t.sun, new THREE.DirectionalLight()])
    t.split.split = false
    t.update()
    expect(t.passes.map((p) => p.scene)).toEqual([t.scene, other, t.scene, t.scene])
    expect(t.merges).toHaveLength(0)
  })

  it("lets every shadow pass see the map's shadow meshes' layer, and gives the view camera its layers back", () => {
    const t = setup()
    const camera = new THREE.PerspectiveCamera()
    const render = (s: THREE.Object3D) => {
      t.shadowMap.needsUpdate = true
      ;(t.renderer.shadowMap as unknown as { render: (l: THREE.Light[], s: THREE.Object3D, c: THREE.Camera) => void }).render([t.sun], s, camera)
    }
    const proxyOnly = new THREE.Layers()
    proxyOnly.set(SHADOW_PROXY_LAYER)
    render(t.scene) // stock pass (no static roots)
    t.split.setStatic([t.map])
    render(t.scene) // split: static, then moving
    expect(t.cameraMasks).toHaveLength(3)
    for (const mask of t.cameraMasks) expect((mask & proxyOnly.mask) !== 0).toBe(true)
    expect(camera.layers.test(proxyOnly)).toBe(false)
  })

  it('lets every shadow pass see the occluded layers of the layers the view camera sees (playerHide3d), then gives them back', () => {
    const t = setup()
    const camera = new THREE.PerspectiveCamera()
    const render = () => {
      t.shadowMap.needsUpdate = true
      ;(t.renderer.shadowMap as unknown as { render: (l: THREE.Light[], s: THREE.Object3D, c: THREE.Camera) => void }).render([t.sun], t.scene, camera)
    }
    t.split.setStatic([t.map])
    render()
    camera.layers.enable(AFTER_AO_LAYER)
    render()
    const occluded = 1 << OCCLUDED_LAYER
    const occludedAfterAo = 1 << OCCLUDED_AFTER_AO_LAYER
    // The first update draws the static part, then the moving one; the second the moving one alone.
    expect(t.cameraMasks).toHaveLength(3)
    for (const mask of t.cameraMasks.slice(0, 2)) expect([(mask & occluded) !== 0, (mask & occludedAfterAo) !== 0]).toEqual([true, false])
    for (const mask of t.cameraMasks.slice(2)) expect([(mask & occluded) !== 0, (mask & occludedAfterAo) !== 0]).toEqual([true, true])
    expect(camera.layers.mask).toBe(1 | (1 << AFTER_AO_LAYER))
  })

  /** The scene of `setup` with a props group (a scene child) holding a rack and a pickup. */
  function withProps() {
    const t = setup()
    const props = new THREE.Group()
    const rack = new THREE.Group()
    const pickup = new THREE.Group()
    props.add(rack, pickup)
    t.scene.add(props)
    return { ...t, props, rack, pickup }
  }

  it('draws the resting props once into a kept tier over the static map, not in the per-frame pass', () => {
    const t = withProps()
    t.split.setStatic([t.map, t.layer])
    t.split.setResting(t.props, [t.rack])
    t.update()
    // The static map, then the resting rack alone, then what moves (the pickup, not its group).
    expect(t.passes.map((p) => p.children)).toEqual([[t.map, t.layer], [t.rack], [t.sun, t.player, t.pickup]])
    // The static map is merged under the rack once; each frame merges that combined map.
    expect(t.merges).toHaveLength(2)
    const combined = t.merges[0].into
    expect(t.merges[0].kept).not.toBe(combined)
    expect(t.merges[1].kept).toBe((combined as THREE.WebGLRenderTarget).texture)
    expect(t.merges[1].into).toBe(t.sun.shadow.map)
    expect(t.sun.shadow.map).not.toBe(combined)
    t.update()
    t.update()
    expect(t.passes.slice(3).map((p) => p.children)).toEqual([[t.sun, t.player, t.pickup], [t.sun, t.player, t.pickup]])
    expect(t.merges.slice(2).map((m) => m.kept)).toEqual([t.merges[1].kept, t.merges[1].kept])
    expect(t.split.restStats).toEqual({ resting: 1, redraws: 1 })
  })

  it("merges only after every caster is drawn (a merge ends three's shadow pass: casters after it took clip planes)", () => {
    const t = withProps()
    t.split.setStatic([t.map, t.layer])
    t.split.setResting(t.props, [t.rack])
    t.update()
    expect(t.order).toEqual(['pass', 'pass', 'pass', 'merge', 'merge'])
  })

  it('redraws only the resting tier when the resting set changes, reusing its target', () => {
    const t = withProps()
    t.split.setStatic([t.map])
    t.split.setResting(t.props, [t.rack])
    t.update()
    const combined = t.merges[0].into
    const statics = t.merges[0].kept
    // The rack moves (a pickup): out of the kept tier, back in the per-frame pass; the map is not redrawn.
    t.split.setResting(t.props, [t.pickup])
    t.update()
    expect(t.passes.slice(3).map((p) => p.children)).toEqual([[t.pickup], [t.sun, t.layer, t.player, t.rack]])
    expect(t.merges[2].into).toBe(combined) // the same target, drawn again
    expect(t.merges[2].kept).toBe(statics) // the static map merged under it again
    // Nothing rests: the tier is let go, the whole group is drawn per frame over the static map alone.
    t.split.setResting(t.props, [])
    t.update()
    expect(t.passes.slice(5).map((p) => p.children)).toEqual([[t.sun, t.layer, t.player, t.props]])
    expect(t.merges[t.merges.length - 1].kept).toBe(statics)
  })

  it('redraws the resting tier after the static map is invalidated (the sun moved)', () => {
    const t = withProps()
    t.split.setStatic([t.map])
    t.split.setResting(t.props, [t.rack])
    t.update()
    t.split.invalidate()
    t.update()
    expect(t.passes.slice(3).map((p) => p.children)).toEqual([[t.map], [t.rack], [t.sun, t.layer, t.player, t.pickup]])
    // The resting tier holds the new static map, not the old one.
    expect(t.merges[2].kept).not.toBe(t.merges[0].kept)
  })

  it('draws nothing of a hidden or detached resting group', () => {
    const t = withProps()
    t.split.setStatic([t.map])
    t.split.setResting(t.props, [t.rack])
    t.update()
    t.props.visible = false
    t.update()
    expect(t.passes.slice(3).map((p) => p.children)).toEqual([[t.sun, t.layer, t.player]])
    expect(t.split.restStats.resting).toBe(0)
    t.props.visible = true
    t.update()
    expect(t.passes.slice(4).map((p) => p.children)).toEqual([[t.rack], [t.sun, t.layer, t.player, t.pickup]])
    t.props.removeFromParent()
    t.update()
    expect(t.passes.slice(6).map((p) => p.children)).toEqual([[t.sun, t.layer, t.player]])
  })

  it('does nothing when the shadow map does not ask for an update', () => {
    const t = setup()
    t.split.setStatic([t.map])
    ;(t.renderer.shadowMap as unknown as { render: (l: THREE.Light[], s: THREE.Object3D, c: THREE.Camera) => void }).render([t.sun], t.scene, new THREE.PerspectiveCamera())
    expect(t.passes).toHaveLength(0)
  })
})

describe('freeDepth', () => {
  it('detaches the depth buffer before deleting it, once, and gives the render target back', () => {
    const calls: string[] = []
    const depth = {}
    const own: { __webglDepthbuffer?: object } = { __webglDepthbuffer: depth }
    const view = new THREE.WebGLRenderTarget(1, 1)
    const kept = new THREE.WebGLRenderTarget(1, 1)
    let bound: THREE.WebGLRenderTarget | null = view
    const gl = {
      framebufferRenderbuffer: (_f: number, _a: number, _r: number, b: object | null) => { calls.push(`detach ${b} ${bound === kept}`) },
      deleteRenderbuffer: (b: object) => { calls.push(`delete ${b === depth}`) },
    }
    const renderer = {
      properties: { get: () => own }, getContext: () => gl, getRenderTarget: () => bound, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
      setRenderTarget: (t: THREE.WebGLRenderTarget | null) => { bound = t },
    } as unknown as THREE.WebGLRenderer
    freeDepth(renderer, kept)
    freeDepth(renderer, kept)
    expect(calls).toEqual(['detach null true', 'delete true'])
    expect([own.__webglDepthbuffer, kept.depthBuffer, bound === view]).toEqual([undefined, false, true])
  })
})
