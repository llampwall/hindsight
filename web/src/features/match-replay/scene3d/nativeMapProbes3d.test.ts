// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { packAtlas } from './bakedLight'
import { BakedLight } from './bakedLightShader'
import type { ReflectionVolume } from './gameReflections3d'
import { Lighting } from './lighting'
import { liveProbeAtlas, ProbeAtlas, probeSlotOf, probeTables } from './probeAtlas3d'
import { sessionPmrem } from './sessionPmrem3d'
import { compileByClipping } from './compileReady3d'
import { shadowSibling } from './plantBatch3d'
import { depthTwin, shadowVariants } from './shadowDepth3d'

function target(name: string, width: number, height: number) {
  const t = new THREE.WebGLRenderTarget(width, height)
  t.texture.mapping = THREE.CubeUVReflectionMapping
  t.texture.name = name
  return t
}

// Replace just the GPU operations. Use the real spot picker, volume grid, material
// grafts and copies, table publication, capture state and final probe assignment.
function fixture(refuse = false, maxFragmentUniforms = 1024) {
  const renderer = { shadowMap: {}, capabilities: { maxFragmentUniforms }, compile() {} } as unknown as THREE.WebGLRenderer
  const scene = new THREE.Scene()
  const lighting = new Lighting(renderer, scene)
  const inner = lighting as unknown as {
    capture(): THREE.Texture
    withCaptureState<T>(run: () => T): T
  }
  const level = target('level', 336, 256)
  const blank = target('blank', 768, 1024)
  const atlas = target('atlas', 4096, 1283)
  const released: string[] = []
  for (const t of [level, blank, atlas]) t.addEventListener('dispose', () => released.push(t.texture.name))
  sessionPmrem(renderer, 'reflections').fromCubemap = () => level
  sessionPmrem(renderer, 'blank').fromScene = () => blank
  const baked = new BakedLight([], packAtlas([]), 1)
  const shared = new THREE.MeshStandardMaterial()
  baked.apply(shared)
  const surface = (m: THREE.MeshStandardMaterial) => new THREE.Mesh(new THREE.BoxGeometry(), m)
  const named = surface(shared)
  named.userData.reflectionProbe = 0
  const nearest = surface(shared)
  const plain = surface(new THREE.MeshStandardMaterial())
  const surfaces = [named, nearest, plain]
  scene.add(...surfaces)
  const volume: ReflectionVolume = { active: true, shape: 'box', center: [0, 0, 0], extents: [1, 1, 1], blendDistance: 0.25, priority: 1, intensityScale: 0.75 }
  const model = {
    surfaces, reflections: [new THREE.CubeTexture(), null], reflectionVolumes: [volume, null],
    reflectionPlaces: [new THREE.Vector3(1, 2, 3), null], forgeProbeBake: false, forgeReflectionVolumes: [],
  }
  const eyes = [new THREE.Vector3(), new THREE.Vector3(100, 0, 0)]
  const tables = probeTables()
  const builds: string[][] = []
  let tiles: THREE.Texture[] = []
  const build = ProbeAtlas.build
  ProbeAtlas.build = (_renderer, probes) => {
    builds.push(probes.map((p) => p.name))
    if (refuse) return null
    tiles = [...probes]
    return {
      width: atlas.width, height: atlas.height, target: atlas, dataRow: 1280, failed: false,
      tiles: probes.map((_, i) => ({ x: i * 768, y: 0 })),
      write(_r: THREE.WebGLRenderer, i: number, t: THREE.Texture) { tiles[i] = t },
      writeData() { return true },
      dispose() { atlas.dispose() },
    } as unknown as ProbeAtlas
  }
  const now = () => ({
    env: shared.envMap?.name, plain: plain.material.envMap?.name, intensity: shared.envMapIntensity,
    scene: scene.environment?.name, volumes: tables.volGrid.value[2].z, fresnel: tables.deferred.value.w,
    slot: probeSlotOf(shared).value, first: tables.params.value.slice(0, 4).map((v) => v.y),
  })
  const program = () => {
    const env = shared.envMap ?? scene.environment
    const shader = { ...THREE.ShaderLib.standard, uniforms: {}, envMapCubeUVHeight: (env?.image as { height?: number } | undefined)?.height }
    shared.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, renderer)
    return [shared.customProgramCacheKey(), shader.envMapCubeUVHeight, shader.vertexShader, shader.fragmentShader] as const
  }
  const captures: ReturnType<typeof now>[] = []
  inner.capture = () => {
    captures.push(now())
    return target('spot' + captures.length, 768, 1024).texture
  }
  const result = () => ({
    tiles: tiles.map((t) => t.name), scene: scene.environment?.name,
    materials: surfaces.map(({ material: m }) => [m.envMap?.name, m.envMapIntensity, lighting.probeOf(m)?.name, lighting.probeSlotOf(m), probeSlotOf(m).value]),
    tables: [tables.tiles, tables.params, tables.places, tables.spots, tables.volGrid].map((u) => u.value.map((v) => v.toArray())),
    rows: tables.rows.value, deferred: tables.deferred.value.toArray(),
  })
  return {
    builds, captures, released, model, eyes, lighting, now, result, program,
    captureProgram() { return inner.withCaptureState(program) },
    prepare() { lighting.prepareMapProbes(eyes, model) },
    compile() { return inner.withCaptureState(now) },
    fail() { inner.withCaptureState(() => { throw new Error('compile interrupted') }) },
    capture() { lighting.captureProbes(eyes, surfaces, model.reflections, model.reflectionPlaces, model.reflectionVolumes) },
    close() { ProbeAtlas.build = build; lighting.dispose() },
  }
}

describe('color compiles of batched shadow casters', () => {
  it('drops only the shadow-only color variant after the real batch takes its own probe copy', () => {
    const f = fixture()
    const old = window.__it3dPerfToggles
    const camera = new THREE.PerspectiveCamera()
    const { parent, material } = f.model.surfaces[0]
    const scene = parent as THREE.Scene
    const batch = new THREE.BatchedMesh(1, 32, 36, material)
    const custom = new THREE.MeshDepthMaterial()
    try {
      material.userData.layersMerged = true
      material.alphaTest = 0.5
      batch.castShadow = true
      batch.customDepthMaterial = custom
      scene.add(batch)
      const surfaces: THREE.Mesh[] = f.model.surfaces
      surfaces.push(batch as unknown as THREE.Mesh)
      const shadow = shadowSibling(batch as unknown as THREE.Mesh)!
      f.prepare()
      f.capture()
      expect(batch.material).not.toBe(material)
      expect(shadow.material).toBe(material)
      // Three's compile walks all meshes, including those outside the camera layers.
      const renderer = {
        compile(root: THREE.Object3D) {
          const out = new Set<THREE.Material>()
          root.traverse((o) => {
            if (o !== batch && o !== shadow) return
            const m = (o as THREE.Mesh).material
            if (m && !Array.isArray(m)) out.add(m)
          })
          return out
        },
      } as unknown as THREE.WebGLRenderer
      const heights = () => [...compileByClipping(renderer, scene, camera, null)].map((m) => {
        const env = (m as THREE.MeshStandardMaterial).envMap ?? scene.environment
        return (env!.image as { height: number }).height
      })
      window.__it3dPerfToggles = {}
      expect(heights()).toEqual([1283, 1024])
      window.__it3dPerfToggles.skipShadowColorCompile = true
      expect(heights()).toEqual([1283])
      expect(shadowVariants(scene).visible).toContain(shadow)
      expect(shadow.material).toBe(material)
      expect(shadow.customDepthMaterial).toBe(custom)
      const depth = depthTwin(shadow, material, THREE.PCFShadowMap)
      expect(depth.alphaTest).toBe(0.5)
      depth.dispose()
      camera.layers.enableAll()
      expect(heights()).toEqual([1283, 1024])
    } finally {
      window.__it3dPerfToggles = old
      f.close()
      custom.dispose()
      batch.dispose()
    }
  })

  it('restores shared shadow and clipped materials even when a compiler throws', () => {
    const old = window.__it3dPerfToggles
    const scene = new THREE.Scene()
    const shared = new THREE.MeshStandardMaterial()
    const batch = new THREE.BatchedMesh(1, 32, 36, shared)
    batch.castShadow = true
    scene.add(batch)
    const shadow = shadowSibling(batch as unknown as THREE.Mesh)!
    const other = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ clippingPlanes: [new THREE.Plane()] }))
    scene.add(other)
    let calls = 0
    const renderer = {
      compile() {
        expect(shadow.material).toBeNull()
        if (++calls === 1) {
          expect(batch.material).toBe(shared)
          return new Set()
        }
        expect(batch.material).toBeNull()
        throw new Error('compile failed')
      },
    } as unknown as THREE.WebGLRenderer
    try {
      window.__it3dPerfToggles = { skipShadowColorCompile: true }
      expect(() => compileByClipping(renderer, scene, new THREE.PerspectiveCamera(), null)).toThrow('compile failed')
      expect(shadow.material).toBe(shared)
      expect(batch.material).toBe(shared)
      expect(other.material.clippingPlanes).toHaveLength(1)
    } finally {
      window.__it3dPerfToggles = old
      batch.dispose()
      shared.dispose()
      other.material.dispose()
      other.geometry.dispose()
    }
  })
})

describe('a native map prepared before the first capture compile', () => {
  it('specializes players only with full level coverage and a live tile for every usable probe', () => {
    for (const prepared of [false, true]) {
      const f = fixture()
      try {
        if (prepared) f.prepare()
        expect(f.lighting.playerCompileProbes()).toBeNull()
        f.capture()
        const p = f.lighting.playerCompileProbes()!
        const far = new THREE.Vector3(-900, 800, 700)
        expect(p.level).toBe(f.lighting.firstPersonReflectionAt(far)?.probe)
        expect(p.atlas).toBe(f.lighting.reflectionAt(far)?.atlas?.texture)
        const inner = f.lighting as unknown as { probeTileOf: Map<THREE.Texture, number>; gameProbes: THREE.Texture[] }
        const extra = target('extra', 336, 256)
        inner.gameProbes[1] = extra.texture
        expect(f.lighting.playerCompileProbes()).toBeNull()
        inner.probeTileOf.set(extra.texture, 1)
        expect(f.lighting.playerCompileProbes()?.level).toBe(p.level)
        f.model.reflectionPlaces[0] = null
        expect(f.lighting.firstPersonReflectionAt(far)?.level).toBe(false)
        expect(f.lighting.playerCompileProbes()).toBeNull()
        f.model.reflectionPlaces[0] = new THREE.Vector3(Number.NaN, 0, 0)
        expect(f.lighting.playerCompileProbes()).toBeNull()
        extra.dispose()
      } finally { f.close() }
    }
  })

  it('uses the final atlas program with zero reflections and ends with the ordinary state', () => {
    const original = fixture()
    let expected
    try {
      original.capture()
      expected = original.result()
      expect(expected.tiles).toEqual(['level', 'level', 'spot1', 'spot2'])
      expect(expected.deferred[3]).toBe(1)
    } finally { original.close() }

    const f = fixture()
    try {
      f.prepare()
      expect(f.builds).toEqual([['level', 'level', 'blank', 'blank']])
      const program = f.captureProgram()
      expect(program[3]).toContain('probeSlotInit();')
      const during = f.compile()
      expect(during).toEqual({
        env: 'atlas', plain: undefined, intensity: 0, scene: 'blank',
        volumes: 0, fresnel: 0, slot: 2, first: [0, 0, 0, 0],
      })
      expect(f.now().env).toBeUndefined()
      expect(f.now().volumes).toBe(1)
      f.capture()
      expect(f.captures).toEqual([during, during])
      expect(f.builds).toHaveLength(1)
      expect(f.result()).toEqual(expected)
      expect(f.program()).toEqual(program)
      f.lighting.recaptureProbes()
      expect(f.captures[2].volumes).toBe(1)
    } finally { f.close() }
    expect(f.released.sort()).toEqual(['atlas', 'level'])
  })

  it('restores borrowed state on a throw and releases only owned targets on cancellation', () => {
    const f = fixture()
    try {
      f.lighting.setProbeVolumes(false)
      f.prepare()
      const previous = f.now()
      expect(() => f.fail()).toThrow('compile interrupted')
      expect(f.now()).toEqual(previous)
      expect(previous.volumes).toBe(0)
      f.lighting.cancelPreparedMap()
      expect(liveProbeAtlas()).toBeNull()
      expect(f.released.sort()).toEqual(['atlas', 'level'])
    } finally { f.close() }
    expect(f.released).toHaveLength(2)
  })

  it('uses the original capture when the atlas is unavailable', () => {
    const f = fixture(true)
    try {
      f.prepare()
      expect(f.compile().env).toBeUndefined()
      f.capture()
      expect(f.result().scene).toBe('spot1')
      expect(f.result().materials[0][0]).toBe('level')
    } finally { f.close() }
  })

  it('leaves Forge and an empty track list to the existing load path', () => {
    const f = fixture()
    try {
      f.lighting.prepareMapProbes([], f.model)
      f.lighting.prepareMapProbes(f.eyes, { ...f.model, forgeProbeBake: true })
      expect(f.builds).toHaveLength(0)
    } finally { f.close() }
  })

  it('pads only the tables and bounds the face search to level rows through capture and recapture', () => {
    const previous = window.__it3dPerfToggles
    window.__it3dPerfToggles = { padProbeTable: true }
    try {
      const small = fixture(false, 224)
      try {
        small.prepare()
        expect(small.captureProgram()[3]).toContain('i < PROBE_SLOTS')
      } finally { small.close() }

      const f = fixture()
      let boundedKey: string
      try {
        f.prepare()
        const program = f.captureProgram()
        boundedKey = program[0]
        expect(program[3]).toContain('#define PROBE_SLOTS 112')
        expect(program[3]).toContain('i < int( uProbeVolGrid[ 2 ].w )')
        expect(program[3]).not.toContain('i < PROBE_SLOTS')
        expect(f.builds[0]).toHaveLength(4)
        expect(probeTables().volGrid.value[2].w).toBe(2)
        f.capture()
        expect(f.program()).toEqual(program)
        expect(f.result().tiles).toEqual(['level', 'level', 'spot1', 'spot2'])
        f.lighting.recaptureProbes()
        expect(probeTables().volGrid.value[2].w).toBe(2)
        expect(probeTables().places.value.slice(2).every(p => p.w === 0)).toBe(true)
      } finally { f.close() }

      // Capacity is retained across maps. The original loop needs a separate key.
      window.__it3dPerfToggles = { padProbeTable: false }
      const next = fixture()
      try {
        next.prepare()
        const [key, , , fragment] = next.captureProgram()
        expect(fragment).toContain('#define PROBE_SLOTS 112')
        expect(fragment).toContain('i < PROBE_SLOTS')
        expect(key).not.toBe(boundedKey)
      } finally { next.close() }
    } finally { window.__it3dPerfToggles = previous }
  })
})
