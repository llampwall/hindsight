// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * depthPrepass3d.test.ts — the map's depth prepass: a depth-only sibling per opaque front-facing
 * uncut mesh, sharing its geometry and transform, drawn before every opaque draw on the scene
 * pass's own layer, with no shadow, ray, label or outline, and released with its shared material.
 */
import * as THREE from 'three'
import { afterEach, describe, expect, it } from 'vitest'

import { DEPTH_PREPASS_LAYER, DEPTH_PREPASS_NAME, buildDepthPrepass } from './depthPrepass3d'
import { PERF_TOGGLES_DEFAULT, readPerfToggles } from './perfToggles3d'
import { surfaceFamily } from './surfaceProbe3d'

/** A horizontal square at y = 0. */
const POSITIONS = new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1])

function surface(material: THREE.Material): THREE.Mesh {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(POSITIONS, 3))
  geometry.setIndex([0, 2, 1, 0, 3, 2])
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = 'merged-map'
  return mesh
}

const disposals: (() => void)[] = []
afterEach(() => { for (const d of disposals.splice(0)) d() })

describe('buildDepthPrepass', () => {
  it('an opaque front-facing surface gets a depth-only sibling: same geometry and transform, drawn first, on the scene pass layer alone', () => {
    const root = new THREE.Group()
    const node = new THREE.Group()
    node.position.set(3, 2, -1)
    root.add(node)
    const slab = surface(new THREE.MeshStandardMaterial())
    slab.position.set(1, 0, 0)
    slab.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.5)
    slab.scale.set(2, 1, 2)
    slab.frustumCulled = false
    node.add(slab)
    const prepass = buildDepthPrepass([slab])
    disposals.push(() => prepass.dispose())

    expect(prepass.meshes).toHaveLength(1)
    const p = prepass.meshes[0]
    expect(p.name).toBe(DEPTH_PREPASS_NAME)
    expect(p.parent).toBe(node)
    expect(p.geometry).toBe(slab.geometry)
    const m = p.material as THREE.MeshBasicMaterial
    expect(m).toBeInstanceOf(THREE.MeshBasicMaterial)
    expect(m.colorWrite).toBe(false)
    expect(m.depthWrite).toBe(true)
    expect(m.depthTest).toBe(true)
    expect(m.side).toBe(THREE.FrontSide)
    expect(p.renderOrder).toBeLessThan(0)
    expect(p.frustumCulled).toBe(false)
    root.updateMatrixWorld(true)
    expect(p.matrixWorld.equals(slab.matrixWorld)).toBe(true)
    // Shadows: neither cast nor received.
    expect(p.castShadow).toBe(false)
    expect(p.receiveShadow).toBe(false)
    // Only a camera with the prepass layer sees it (the scene pass's own draw): not the default camera
    // of the minimap, top-down view, captures, or the main camera outside the scene pass.
    expect(p.layers.mask).toBe(1 << DEPTH_PREPASS_LAYER)
    expect(p.layers.test(new THREE.Camera().layers)).toBe(false)
    // What structure-back is excluded from: team outline, surface label (inspector, ragdolls), rays.
    expect(p.userData.noOutline).toBe(true)
    expect(surfaceFamily(p)).toBeNull()
    const ray = new THREE.Raycaster(new THREE.Vector3(4, 5, -1), new THREE.Vector3(0, -1, 0))
    expect(ray.intersectObject(p)).toHaveLength(0)
    expect(ray.intersectObject(slab).length).toBeGreaterThan(0)
  })

  it('transparent, alpha-tested, non-front-facing, hidden and multi-material sources get none', () => {
    const root = new THREE.Group()
    const glass = surface(new THREE.MeshStandardMaterial({ transparent: true }))
    const cutout = surface(new THREE.MeshStandardMaterial({ alphaTest: 0.5 }))
    const both = surface(new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }))
    const back = surface(new THREE.MeshStandardMaterial({ side: THREE.BackSide }))
    const hidden = surface(new THREE.MeshStandardMaterial())
    hidden.visible = false
    const multi = surface(new THREE.MeshStandardMaterial())
    multi.material = [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial()]
    const solid = surface(new THREE.MeshStandardMaterial())
    root.add(glass, cutout, both, back, hidden, multi, solid)
    const prepass = buildDepthPrepass([glass, cutout, both, back, hidden, multi, solid])
    disposals.push(() => prepass.dispose())

    expect(prepass.meshes).toHaveLength(1)
    expect(prepass.meshes[0].geometry).toBe(solid.geometry)
  })

  it('the siblings share one material; dispose removes them and frees it, never the sources geometry', () => {
    const root = new THREE.Group()
    const a = surface(new THREE.MeshStandardMaterial())
    const b = surface(new THREE.MeshStandardMaterial())
    root.add(a, b)
    const prepass = buildDepthPrepass([a, b])
    expect(prepass.meshes).toHaveLength(2)
    expect(prepass.meshes[0].material).toBe(prepass.meshes[1].material)
    const material = prepass.meshes[0].material as THREE.Material
    let materialFreed = 0
    let geometryFreed = 0
    material.addEventListener('dispose', () => materialFreed++)
    a.geometry.addEventListener('dispose', () => geometryFreed++)
    prepass.dispose()
    expect(root.children).toEqual([a, b])
    expect(materialFreed).toBe(1)
    expect(geometryFreed).toBe(0)
  })

  it('a cutout given as one gets a sibling with its holes, its sides and its instances, drawn after the solid depth', () => {
    const root = new THREE.Group()
    const cut = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
    cut.customProgramCacheKey = () => 'holes'
    const grass = new THREE.InstancedMesh(surface(new THREE.MeshStandardMaterial()).geometry, new THREE.MeshStandardMaterial({ alphaTest: 0.4, side: THREE.DoubleSide }), 5)
    grass.customDepthMaterial = cut
    const bare = new THREE.InstancedMesh(grass.geometry, grass.material, 5)
    const wall = surface(new THREE.MeshStandardMaterial())
    root.add(grass, bare, wall)
    const prepass = buildDepthPrepass([wall], [grass, bare])
    disposals.push(() => prepass.dispose())

    // The one without a cut depth material keeps drawing as it did.
    expect(prepass.meshes).toHaveLength(2)
    const [solid, p] = prepass.meshes as [THREE.Mesh, THREE.InstancedMesh]
    const m = p.material as THREE.MeshDepthMaterial
    expect([m.colorWrite, m.depthWrite, m.alphaTest, m.side]).toEqual([false, true, 0.4, THREE.DoubleSide])
    expect(m).not.toBe(cut)
    expect(m.onBeforeCompile).toBe(cut.onBeforeCompile)
    expect(m.customProgramCacheKey()).toBe('holes')
    expect(p.instanceMatrix).toBe(grass.instanceMatrix)
    expect(p.count).toBe(5)
    expect(p.renderOrder).toBeGreaterThan(solid.renderOrder)
    expect(p.renderOrder).toBeLessThan(0)
  })

  it('a depth-biased or other-depth-test source gets none', () => {
    const root = new THREE.Group()
    const biased = surface(new THREE.MeshStandardMaterial({ polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }))
    const always = surface(new THREE.MeshStandardMaterial({ depthFunc: THREE.AlwaysDepth }))
    root.add(biased, always)
    const prepass = buildDepthPrepass([biased, always])
    disposals.push(() => prepass.dispose())
    expect(prepass.meshes).toHaveLength(0)
  })

  it('an instanced source gets an instanced sibling on the same instance buffer, count and bounds', () => {
    const root = new THREE.Group()
    const geometry = surface(new THREE.MeshBasicMaterial()).geometry
    const source = new THREE.InstancedMesh(geometry, new THREE.MeshStandardMaterial(), 3)
    for (let i = 0; i < 3; i++) source.setMatrixAt(i, new THREE.Matrix4().makeTranslation(i * 4, 0, 0))
    root.add(source)
    const prepass = buildDepthPrepass([source])
    disposals.push(() => prepass.dispose())
    const p = prepass.meshes[0] as THREE.InstancedMesh
    expect(p.isInstancedMesh).toBe(true)
    expect(p.geometry).toBe(geometry)
    expect(p.instanceMatrix).toBe(source.instanceMatrix)
    expect(p.count).toBe(3)
    expect(p.boundingSphere).toBe(source.boundingSphere)
    expect(p.layers.mask).toBe(1 << DEPTH_PREPASS_LAYER)
    expect(p.renderOrder).toBeLessThan(0)
    expect(p.castShadow).toBe(false)
    expect(p.userData.noOutline).toBe(true)
    expect((p.material as THREE.MeshBasicMaterial).colorWrite).toBe(false)
  })

  it("a batch gets a batch sibling drawing the source's storage; the source skips the walk the sibling did", () => {
    const root = new THREE.Group()
    const source = new THREE.BatchedMesh(4, 8, 12, new THREE.MeshStandardMaterial())
    const id = source.addGeometry(surface(new THREE.MeshBasicMaterial()).geometry)
    for (let i = 0; i < 2; i++) source.setMatrixAt(source.addInstance(id), new THREE.Matrix4().makeTranslation(i * 4, 0, 0))
    source.perObjectFrustumCulled = false
    source.sortObjects = false
    let walks = 0
    const walk = source.onBeforeRender.bind(source)
    source.onBeforeRender = (...args) => { walks++; walk(...args) }
    const counted = source.onBeforeRender
    root.add(source)
    const prepass = buildDepthPrepass([source as unknown as THREE.Mesh])
    expect(prepass.meshes).toHaveLength(1)
    const p = prepass.meshes[0] as unknown as THREE.BatchedMesh
    type Inner = { _matricesTexture: unknown; _indirectTexture: unknown; _instanceInfo: unknown; _multiDrawStarts: unknown; _multiDrawCounts: unknown; _multiDrawCount: number }
    const inner = p as unknown as Inner
    const from = source as unknown as Inner
    expect(p.isBatchedMesh).toBe(true)
    expect(p.geometry).toBe(source.geometry)
    expect(inner._matricesTexture).toBe(from._matricesTexture)
    expect(inner._indirectTexture).toBe(from._indirectTexture)
    expect(inner._instanceInfo).toBe(from._instanceInfo)
    expect(inner._multiDrawStarts).toBe(from._multiDrawStarts)
    expect(inner._multiDrawCounts).toBe(from._multiDrawCounts)
    expect(p.boundingSphere).toBe(source.boundingSphere)
    expect(p.layers.mask).toBe(1 << DEPTH_PREPASS_LAYER)
    expect(p.renderOrder).toBeLessThan(0)
    expect(p.castShadow).toBe(false)
    expect(p.userData.noOutline).toBe(true)
    expect((p.material as THREE.MeshBasicMaterial).colorWrite).toBe(false)

    const renderer = { info: { render: { frame: 5 } }, coordinateSystem: THREE.WebGLCoordinateSystem } as unknown as THREE.WebGLRenderer
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const other = new THREE.PerspectiveCamera()
    // The sibling draws first: it walks the source's instances once, and its draw list is the source's.
    p.onBeforeRender(renderer, scene, camera, p.geometry, p.material as THREE.Material, null as unknown as THREE.Group)
    expect(walks).toBe(1)
    expect(inner._multiDrawCount).toBe(2)
    expect(inner._multiDrawCount).toBe(from._multiDrawCount)
    // The source, next in the same render from the same camera: no second walk.
    source.onBeforeRender(renderer, scene, camera, source.geometry, source.material as THREE.Material, null as unknown as THREE.Group)
    expect(walks).toBe(1)
    // Another camera (a shadow, a capture) or another render walks as before.
    source.onBeforeRender(renderer, scene, other, source.geometry, source.material as THREE.Material, null as unknown as THREE.Group)
    expect(walks).toBe(2)
    ;(renderer.info.render as { frame: number }).frame = 6
    source.onBeforeRender(renderer, scene, camera, source.geometry, source.material as THREE.Material, null as unknown as THREE.Group)
    expect(walks).toBe(3)
    // Released: the source's own hook is back, and its storage is untouched.
    let freed = 0
    source.geometry.addEventListener('dispose', () => freed++)
    prepass.dispose()
    expect(source.onBeforeRender).toBe(counted)
    expect(freed).toBe(0)
    expect(root.children).toEqual([source])
  })

  it('the depthPrepass knob is on by default', () => {
    expect(PERF_TOGGLES_DEFAULT.depthPrepass).toBe(true)
    const out = { ...PERF_TOGGLES_DEFAULT }
    expect(readPerfToggles({ depthPrepass: false }, out).depthPrepass).toBe(false)
    expect(readPerfToggles({}, out).depthPrepass).toBe(true)
  })
})
