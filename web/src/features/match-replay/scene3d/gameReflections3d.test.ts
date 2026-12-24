// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * gameReflections3d.test.ts — THE LEVEL'S OWN REFLECTION CUBE MAPS: the GLB extras read in order
 * (a malformed entry keeps its slot), a material's probe index, the strip's six-face slicing, and
 * Lighting giving a surface that names a probe that probe whole, in place of a captured one.
 */
import { describe, expect, it } from 'vitest'

import * as THREE from 'three'

import { cameraReflectionsOf, CELL_SLOTS, forgeReflectionVolumes, cubeFacesFromStrip, hdrCube, MESH_PROBE_KEY, meshReflectionProbe, planVolumeTexels, readReflections, reflectionProbeOf, reflectionVolumes, strongestVolume, volumeFade, volumeInView, VOLUME_TEXELS, type ReflectionVolume, type VolumeTexels } from './gameReflections3d'
import { Lighting } from './lighting'

describe('reflectionVolumes', () => {
  it("reads each probe's volume in order, null where absent or malformed", () => {
    const got = reflectionVolumes({
      levelupReflections: [
        { position: [0, 0, 0], texture: 1, volume: { shape: 'box', center: [14.87, -9.68, 0.58], extents: [2.83, 4.05, 1.59], blendDistance: 0.1, priority: 0, intensityScale: 1.5, active: true, parallax: true, tintable: true } },
        { position: [0, 0, 0], texture: 2 },
        { position: [0, 0, 0], texture: 3, volume: { shape: 'box', center: [0, 0, 0], extents: [0, 1, 1] } },
        { position: [0, 0, 0], texture: 4, volume: { shape: 'sphere', center: [1, 2, 3], extents: [2, 2, 2] } },
      ],
    })
    expect(got).toEqual([
      { shape: 'box', center: [14.87, -9.68, 0.58], extents: [2.83, 4.05, 1.59], blendDistance: 0.1, priority: 0, intensityScale: 1.5, active: true, captureOffset: [0, 0, 0], parallax: true },
      null,
      null,
      { shape: 'sphere', center: [1, 2, 3], extents: [2, 2, 2], blendDistance: 0, priority: 0, intensityScale: 1, active: true, captureOffset: [0, 0, 0], parallax: false },
    ])
    expect(reflectionVolumes({})).toEqual([])
  })
})

// Library docs/research/reflection-probe-volumes.md section 6: the Live Fire grate at Halo
// (23.80, 32.02, 3.09) takes probe 66 (fade 1) and 65 (fade 0.241): shares 0.806 and 0.194; the
// priority-1 box 67 and probe 86 do not hold the point.
const box = (center: [number, number, number], extents: [number, number, number], blendDistance: number, priority = 0): ReflectionVolume =>
  ({ shape: 'box', center, extents, blendDistance, priority, intensityScale: 1, active: true })
const GRATE: [number, number, number] = [23.8, 32.02, 3.09]
const P66 = box([23.0, 31.77, 1.57], [3.79, 2.65, 2.47], 0.1)
const P65 = box([23.61, 36.43, 2.43], [4.39, 4.57, 3.61], 0.5)
const P67 = box([22.0, 26.86, 1.06], [2.77, 2.55, 1.35], 0.3, 1)
const P86 = box([15.51, 36.53, 3.0], [2.72, 2.35, 1.65], 0.1)

describe('volumeFade', () => {
  it("is the game's box fade and smoothstep (the Live Fire grate)", () => {
    expect(volumeFade(P66, GRATE)).toBeCloseTo(1, 6)
    // The doc's inputs are rounded to 0.01: 0.2417 here.
    expect(volumeFade(P65, GRATE)).toBeCloseTo(0.241, 2)
    expect(volumeFade(P67, GRATE)).toBe(0)
    expect(volumeFade(P86, GRATE)).toBe(0)
  })

  it('a sphere fades on its radius; an inactive volume weighs nothing', () => {
    const s: ReflectionVolume = { shape: 'sphere', center: [0, 0, 0], extents: [2, 2, 2], blendDistance: 1, priority: 0, intensityScale: 1, active: true }
    // |q| = 0.75: f = 0.25 / 0.5 = 0.5, smoothstep 0.5.
    expect(volumeFade(s, [1.5, 0, 0])).toBeCloseTo(0.5, 6)
    expect(volumeFade(s, [2, 0, 0])).toBe(0)
    expect(volumeFade({ ...P66, active: false }, GRATE)).toBe(0)
  })
})

describe('strongestVolume', () => {
  it('normalizes the priority-0 sum above 1 (the grate: 66 at 0.806)', () => {
    const got = strongestVolume([P86, P65, P66, P67], GRATE)
    expect(got?.index).toBe(2)
    expect(got?.share).toBeCloseTo(0.806, 2)
  })

  it('lays a priority volume over the sum with its weight as alpha', () => {
    const under = box([0, 0, 0], [10, 10, 10], 0)
    const over = box([0, 0, 0], [1, 1, 1], 0, 1)
    expect(strongestVolume([under, over], [0, 0, 0])).toEqual({ index: 1, share: 1 })
    // At |q| = 0.9 with blend 0.5 on extents 1: f = 0.1 / 0.5 = 0.2, smoothstep 0.104: the sum keeps 0.896.
    const soft = box([0, 0, 0], [1, 1, 1], 0.5, 1)
    const got = strongestVolume([under, soft], [0.9, 0, 0])
    expect(got?.index).toBe(0)
    expect(got?.share).toBeCloseTo(1 - 0.104, 3)
  })

  it('null where no volume holds the point; an unusable probe weighs nothing', () => {
    expect(strongestVolume([P86, P67], GRATE)).toBeNull()
    expect(strongestVolume([P66, P65], GRATE, (i) => i !== 0)?.index).toBe(1)
  })
})

describe('cameraReflectionsOf', () => {
  it("reads the level's cfxs reflection block (Recharge's values), null without it", () => {
    const extras = { levelupCameraFX: { reflections: { intensity: 1, intensityFirstPerson: 0, fadeToCubemap: 0.5, ssrFarFadeDistance: 0, ssrRoughnessThreshold: 0.5, source: 'default' } } }
    expect(cameraReflectionsOf(extras)).toEqual({ intensity: 1, intensityFirstPerson: 0, fadeToCubemap: 0.5, ssrFarFadeDistance: 0, ssrRoughnessThreshold: 0.5, source: 'default' })
    expect(cameraReflectionsOf({ levelupCameraFX: { reflections: null } })).toBeNull()
    expect(cameraReflectionsOf({ levelupCameraFX: { reflections: { intensity: 1 } } })).toBeNull()
    expect(cameraReflectionsOf({})).toBeNull()
  })
})

// The shader's reads of the packed volumes (probeAtlas3d ATLAS_VOLUME_FUNCTIONS), mirrored to
// check the packing's addresses: a texel's four halves, a record's center and extents as half plus
// remainder, a point's cell (x fastest).
const texel = (p: VolumeTexels, k: number) => [0, 1, 2, 3].map((c) => THREE.DataUtils.fromHalfFloat(p.texels[4 * k + c]))
const recordOf = (p: VolumeTexels, slot: number) => {
  const t = [0, 1, 2, 3, 4].map((i) => texel(p, slot * VOLUME_TEXELS + i))
  return {
    center: [0, 1, 2].map((a) => t[0][a] + t[1][a]),
    extents: [0, 1, 2].map((a) => t[2][a] + t[4][a]),
    blend: t[0][3], priority: t[1][3], flags: t[2][3], origin: t[3].slice(0, 3), intensity: t[3][3],
  }
}
const listAt = (p: VolumeTexels, point: [number, number, number]) => {
  const at = point.map((x, a) => Math.floor((x - p.origin[a]) / p.cell))
  if (at.some((x, a) => x < 0 || x >= p.dims[a])) return []
  const n = (at[2] * p.dims[1] + at[1]) * p.dims[0] + at[0]
  return [...texel(p, p.gridOffset + 2 * n), ...texel(p, p.gridOffset + 2 * n + 1)].filter((s) => s > -0.5)
}
const view = (h: [number, number, number]): [number, number, number] => [h[0], h[2], -h[1]]

describe('planVolumeTexels', () => {
  it("packs each volume in the view's frame, center and extents exact past a half float", () => {
    const p = planVolumeTexels([P86, P65, { ...P66, parallax: true, captureOffset: [0.5, -0.25, 1] }, P67], () => true)!
    expect(p.volumes).toBe(4)
    const r = recordOf(p, 2)
    const v = volumeInView(P66)
    for (let a = 0; a < 3; a++) {
      expect(r.center[a]).toBeCloseTo(v.center[a], 5)
      expect(r.extents[a]).toBeCloseTo(v.extents[a], 5)
    }
    // Halo (0.5, -0.25, 1) -> view (0.5, 1, 0.25); parallax flag 1, box.
    expect(r.origin).toEqual([0.5, 1, 0.25])
    expect(r.flags).toBe(1)
    expect(r.blend).toBeCloseTo(0.1, 3)
    expect(recordOf(p, 3).priority).toBe(1)
  })

  it("lists at the grate's cell the volumes whose boxes reach it, ascending (66 and 65 among them, 86 not)", () => {
    const p = planVolumeTexels([P86, P65, P66, P67], () => true)!
    const list = listAt(p, view(GRATE))
    expect(list).toContain(1)
    expect(list).toContain(2)
    expect(list).not.toContain(0)
    expect([...list].sort((a, b) => a - b)).toEqual(list)
    expect(list.length).toBeLessThanOrEqual(CELL_SLOTS)
    expect(p.overflow).toBe(0)
  })

  it('leaves out inactive and unusable volumes; null when none is left', () => {
    const p = planVolumeTexels([P66, { ...P65, active: false }, P86], (i) => i !== 2)!
    expect(p.volumes).toBe(1)
    expect(listAt(p, view(GRATE))).toEqual([0])
    expect(planVolumeTexels([null, { ...P66, active: false }], () => true)).toBeNull()
  })

  it('keeps the cells under the cap, dropping the smallest overlaps where more than 8 volumes meet', () => {
    const many = Array.from({ length: 10 }, (_, i) => box([0, 0, 0], [1 + i, 1 + i, 1 + i], 0))
    const p = planVolumeTexels(many, () => true, 64)!
    expect(p.dims[0] * p.dims[1] * p.dims[2]).toBeLessThanOrEqual(64)
    expect(p.overflow).toBeGreaterThan(0)
    expect(listAt(p, [0, 0, 0]).length).toBe(CELL_SLOTS)
  })
})

describe('readReflections', () => {
  it('reads the entries in order and keeps a malformed one as null', () => {
    const got = readReflections({
      levelupReflections: [
        { position: [1, 2, 3], texture: 4 },
        { position: [1, 2], texture: 5 },
        { position: [7, 8, 9], texture: 6 },
      ],
    })
    expect(got).toEqual([{ position: [1, 2, 3], texture: 4, hdr: null }, null, { position: [7, 8, 9], texture: 6, hdr: null }])
  })

  it('reads a probe linear faces (hdr) when published as rgba16f, else null', () => {
    const got = readReflections({
      levelupReflections: [
        { position: [0, 0, 0], texture: 1, hdr: { bufferView: 9, size: 64, format: 'rgba16f', max: 12.5 } },
        { position: [0, 0, 0], texture: 2, hdr: { bufferView: 9, size: 64, format: 'rgba8' } },
      ],
    })
    expect(got.map((r) => r?.hdr)).toEqual([{ bufferView: 9, size: 64 }, null])
  })

  it('[] without the extra', () => {
    expect(readReflections({})).toEqual([])
    expect(readReflections(null)).toEqual([])
  })
})

describe('hdrCube', () => {
  it('builds six half-float linear faces of the given size from the bytes', () => {
    const size = 2
    const halves = new Uint16Array(size * size * 4 * 6)
    halves[size * size * 4 * 5] = 0x4900 // face 5's first red: 10.0
    const cube = hdrCube(halves.buffer, size)!
    expect(cube.isCubeTexture).toBe(true)
    expect(cube.type).toBe(THREE.HalfFloatType)
    expect(cube.colorSpace).toBe(THREE.LinearSRGBColorSpace)
    const faces = cube.image as THREE.DataTexture[]
    expect(faces).toHaveLength(6)
    expect(faces.every((f) => f.isDataTexture && f.image.width === size && f.type === THREE.HalfFloatType)).toBe(true)
    expect((faces[5].image.data as unknown as Uint16Array)[0]).toBe(0x4900)
  })

  it('null when the bytes are short of six faces', () => {
    expect(hdrCube(new ArrayBuffer(2 * 2 * 4 * 2 * 5), 2)).toBeNull()
  })
})

describe('reflectionProbeOf', () => {
  it('reads a non-negative integer index, null otherwise', () => {
    expect(reflectionProbeOf({ reflectionProbe: 3 })).toBe(3)
    expect(reflectionProbeOf({ reflectionProbe: -1 })).toBeNull()
    expect(reflectionProbeOf({ reflectionProbe: 1.5 })).toBeNull()
    expect(reflectionProbeOf({})).toBeNull()
  })
})

describe('cubeFacesFromStrip', () => {
  it('slices a w x 6w strip into six w x w faces', () => {
    const faces = cubeFacesFromStrip({ width: 8, height: 48 } as unknown as HTMLCanvasElement)
    expect(faces).toHaveLength(6)
    for (const f of faces ?? []) expect([f.width, f.height]).toEqual([8, 8])
  })

  it('null for an image that is not a strip of six squares', () => {
    expect(cubeFacesFromStrip({ width: 8, height: 47 } as unknown as HTMLCanvasElement)).toBeNull()
  })
})

describe('Lighting with the level probes', () => {
  function tex(name: string): THREE.Texture {
    const t = new THREE.DataTexture(new Uint8Array(4), 1, 1)
    t.name = name
    return t
  }

  it('a surface naming a level probe takes it whole; a shared material is copied per probe', () => {
    const lighting = new Lighting({ shadowMap: {} } as unknown as THREE.WebGLRenderer, new THREE.Scene())
    const inner = lighting as unknown as {
      probes: THREE.Texture[]
      spots: THREE.Vector3[]
      gameProbes: (THREE.Texture | null)[]
      envOf: Map<THREE.MeshStandardMaterial, THREE.Texture>
      assignProbes(meshes: readonly THREE.Mesh[]): Set<THREE.MeshStandardMaterial>
    }
    inner.probes = [tex('captured')]
    inner.spots = [new THREE.Vector3()]
    const game = [tex('game0'), tex('game1')]
    inner.gameProbes = game
    const shared = new THREE.MeshStandardMaterial()
    const a = new THREE.Mesh(new THREE.BufferGeometry(), shared)
    const b = new THREE.Mesh(new THREE.BufferGeometry(), shared)
    a.userData[MESH_PROBE_KEY] = 0
    b.userData[MESH_PROBE_KEY] = 1
    expect(meshReflectionProbe(a)).toBe(0)
    inner.assignProbes([a, b])
    const ma = a.material as THREE.MeshStandardMaterial
    const mb = b.material as THREE.MeshStandardMaterial
    expect(ma).not.toBe(mb)
    expect(inner.envOf.get(ma)).toBe(game[0])
    expect(inner.envOf.get(mb)).toBe(game[1])
    // The level's own probe keeps its cube at 1 (preserve level reflection cube radiance, 2026-11-23); captured probes are at 1 too.
    expect(ma.envMapIntensity).toBe(1)
  })

  it('a surface whose level probe did not decode keeps a captured probe', () => {
    const lighting = new Lighting({ shadowMap: {} } as unknown as THREE.WebGLRenderer, new THREE.Scene())
    const inner = lighting as unknown as {
      probes: THREE.Texture[]
      spots: THREE.Vector3[]
      gameProbes: (THREE.Texture | null)[]
      envOf: Map<THREE.MeshStandardMaterial, THREE.Texture>
      assignProbes(meshes: readonly THREE.Mesh[]): Set<THREE.MeshStandardMaterial>
    }
    const captured = tex('captured')
    inner.probes = [captured]
    inner.spots = [new THREE.Vector3()]
    inner.gameProbes = [null]
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3))
    geometry.setIndex([0, 1, 2])
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial())
    mesh.userData[MESH_PROBE_KEY] = 0
    inner.assignProbes([mesh])
    expect(inner.envOf.get(mesh.material as THREE.MeshStandardMaterial)).toBe(captured)
  })

  it('a batch and an instanced mesh never wear the material of a plain mesh', () => {
    const lighting = new Lighting({ shadowMap: {} } as unknown as THREE.WebGLRenderer, new THREE.Scene())
    const inner = lighting as unknown as {
      gameProbes: (THREE.Texture | null)[]
      envOf: Map<THREE.MeshStandardMaterial, THREE.Texture>
      assignProbes(meshes: readonly THREE.Mesh[]): Set<THREE.MeshStandardMaterial>
    }
    const game = tex('game')
    inner.gameProbes = [game]
    const shared = new THREE.MeshStandardMaterial()
    const plain = [0, 1].map(() => new THREE.Mesh(new THREE.BufferGeometry(), shared))
    const instanced = new THREE.InstancedMesh(new THREE.BufferGeometry(), shared, 1)
    const batches = [0, 1].map(() => new THREE.BatchedMesh(1, 3, 3, shared))
    const all = [...plain, instanced, ...batches] as THREE.Mesh[]
    for (const m of all) m.userData[MESH_PROBE_KEY] = 0
    inner.assignProbes(all)
    // One material per kind of draw, still shared inside a kind, all under the same probe.
    expect(plain[0].material).toBe(shared)
    expect(plain[1].material).toBe(shared)
    expect(batches[1].material).toBe(batches[0].material)
    expect(new Set(all.map((m) => m.material)).size).toBe(3)
    for (const m of all) expect(inner.envOf.get(m.material as THREE.MeshStandardMaterial)).toBe(game)
  })
})

describe('forgeReflectionVolumes', () => {
  it("reads a Forge variant's volumes (Solitude's first) and skips inactive and malformed ones", () => {
    // himap forge_reflections.go's output for Solitude object 1073 (panel (-168.45, -288.01, 802.25), 50 x 113.59 x 50).
    const rv = { shape: 'box', center: [-16.845, -28.801, 80.225], extents: [2.5, 5.6795, 2.5], blendDistance: 0.5, orientation: 0, captureOffset: [0, 0, 0], parallax: true, priority: 0, active: true, intensityScale: 1, tintable: false, blendOnTop: false }
    const got = forgeReflectionVolumes({ levelupForgeReflections: [rv, { ...rv, active: false }, { shape: 'box' }] })
    expect(got).toHaveLength(1)
    expect(got[0]).toMatchObject({ shape: 'box', blendDistance: 0.5, parallax: true, intensityScale: 1, captureOffset: [0, 0, 0] })
    expect(volumeInView(got[0]).center).toEqual([-16.845, 80.225, 28.801])
    expect(forgeReflectionVolumes({})).toEqual([])
    expect(forgeReflectionVolumes({ levelupReflections: [] })).toEqual([])
  })
})