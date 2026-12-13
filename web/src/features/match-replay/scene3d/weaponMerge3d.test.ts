// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Coat } from './armorCoat3d'
import { neutralPaint } from './armorCoating3d'
import { MERGED_PROGRAM_KEY, ROW_ATTRIBUTE } from './armorMerged3d'
import { ARMOR_PROGRAM_KEY, armorMaterial, packPaint, prepareArmorUVs, type ArmorMaps } from './armorMaterial3d'
import { applyWeaponCoating, makeAvatar, parkedCopies, prepareHeldCopy, releaseWeapon, showWeapon } from './avatar3d'
import { packAtlas } from './bakedLight'
import { BakedLight, bakedLightOf, levelReflectionOf, setLevelReflection } from './bakedLightShader'
import { graftHeroLights } from './heroLightShader3d'
import { guardLevelFog } from './lighting'
import { probeSlotOf, setProbeSlot } from './probeAtlas3d'
import { glowMaterialOf } from './pickups3d'
import { WEAPON_SHADOW_NAME, buildRigidShadow, maskMergeOf } from './bodyShadow3d'
import { MERGED_PIECE_LAYER, OCCLUDED_LAYER, PlayerHide, seeOccluded } from './playerHide3d'
import { WeaponModelPool } from './weaponModels3d'
import { CopyMerges, RECHECK_FRAMES, WEAPON_MERGED_NAME, WeaponMerge, groupParts, mergedGeometries, plainPart, surveyParts, weaponMergeStats } from './weaponMerge3d'
import { TextureArrayStore } from './textureArrayStore3d'
import { clearLateCompiler, setLateCompiler } from './compileReady3d'

const MERGED_BIT = 1 << MERGED_PIECE_LAYER
const GRADIENTS = { value: new THREE.DataArrayTexture() } as THREE.IUniform<THREE.Texture>

function map(w: number, h: number): THREE.DataTexture {
  return new THREE.DataTexture(new Uint8Array(w * h * 4), w, h)
}

function maps(w: number, h: number): ArmorMaps {
  return { asg: map(w, h), mask0: map(w, h), mask1: map(w, h) }
}

/** A painted part's material (`armorMaterial3d`), its paint marked by `mark` in its first float. */
function painted(m: ArmorMaps, mark = 0, setup: (base: THREE.MeshStandardMaterial) => void = () => {}): THREE.MeshStandardMaterial {
  const base = new THREE.MeshStandardMaterial()
  setup(base)
  const paint = packPaint(neutralPaint(), () => undefined, () => {})
  paint.data[1] = mark
  return armorMaterial(base, { maps: m, paint, gradients: GRADIENTS })
}

function part(material: THREE.Material | THREE.Material[], x = 0): THREE.Mesh {
  const geometry = new THREE.BoxGeometry(0.1, 0.1, 0.1)
  prepareArmorUVs(geometry)
  const mesh = new THREE.Mesh(geometry, material)
  mesh.position.x = x
  mesh.castShadow = true
  return mesh
}

/**
 * A weapon: under a turned node, three parts on 8x8 maps (one with the ASG alone), two on 4x4
 * maps, one with a normal map of its own (a group of one), and what is never merged: a plain
 * material (an energy field), a transparent painted part, a multi-material mesh, a part with a
 * render hook.
 */
function weapon() {
  const root = new THREE.Group()
  const node = new THREE.Group()
  node.position.set(1, 0, 0)
  node.rotation.y = Math.PI / 2
  root.add(node)
  const a = part(painted(maps(8, 8), 1), 0.1)
  const b = part(painted(maps(8, 8), 2), 0.2)
  const d = part(painted({ asg: map(8, 8), mask0: null, mask1: null }, 3), 0.3)
  const c1 = part(painted(maps(4, 4), 4), 0.4)
  const c2 = part(painted(maps(4, 4), 5), 0.5)
  const lone = part(painted(maps(8, 8), 6, (m) => { m.normalMap = map(8, 8) }), 0.6)
  const energy = part(new THREE.MeshStandardMaterial({ emissive: 0xffffff }))
  const glass = part(painted(maps(8, 8), 7, (m) => { m.transparent = true }))
  const multi = part([painted(maps(8, 8)), painted(maps(8, 8))])
  const hooked = part(painted(maps(8, 8)))
  hooked.onBeforeRender = () => {}
  node.add(a, b, d, c1, c2, lone, energy, glass, multi, hooked)
  root.updateMatrixWorld(true)
  return { root, a, b, d, c1, c2, lone, energy, glass, multi, hooked, merged: [a, b, d, c1, c2] }
}

function mergedMeshes(root: THREE.Object3D): THREE.Mesh[] {
  return root.children.filter((o): o is THREE.Mesh => o.name === WEAPON_MERGED_NAME)
}

function on(value: boolean): void {
  window.__it3dWeaponMerge = value
}

afterEach(() => {
  delete window.__it3dWeaponMerge
})

describe('the survey and the groups', () => {
  it('only plain painted rigid parts are merged', () => {
    const w = weapon()
    for (const p of [w.a, w.b, w.d, w.c1, w.c2, w.lone]) expect(plainPart(p)).toBe(true)
    for (const p of [w.energy, w.glass, w.multi, w.hooked]) expect(plainPart(p)).toBe(false)
    const noUv = part(painted(maps(8, 8)))
    noUv.geometry.deleteAttribute('uv')
    expect(plainPart(noUv)).toBe(false)
    const alphaTested = part(painted(maps(8, 8), 0, (m) => { m.alphaTest = 0.5 }))
    expect(plainPart(alphaTested)).toBe(false)
    const ao = part(painted(maps(8, 8), 0, (m) => { m.aoMap = map(8, 8) }))
    expect(plainPart(ao)).toBe(false)
  })

  it('groups by the arrays the maps landed in; a missing map joins any group; a lone part stays on its own', () => {
    const w = weapon()
    const store = new TextureArrayStore()
    const parts = surveyParts(w.root, store)
    expect(parts.map((p) => p.mesh)).toEqual([w.a, w.b, w.d, w.c1, w.c2, w.lone])
    const groups = groupParts(parts)
    expect(groups.map((g) => g.parts.map((p) => p.mesh))).toEqual([[w.a, w.b, w.d], [w.c1, w.c2], [w.lone]])
    expect(groups[0].slots[0]).not.toBe(groups[1].slots[0])
    expect(groups[2].normal).not.toBeNull()
    // Each part's maps on their own layers of the shared arrays (its three masks in turn).
    expect(parts.map((p) => p.layers[0])).toEqual([0, 3, 6, 0, 3, 7])
    expect(parts[0].layers.slice(0, 3)).toEqual([0, 1, 2])
    expect(parts[2].layers.slice(1, 3)).toEqual([-1, -1])
    store.dispose()
  })

  it('a part whose map cannot be placed keeps its own draw', () => {
    const w = weapon()
    ;(w.b.material as THREE.MeshStandardMaterial).userData.armorUniforms.uArmorMask0.value = new THREE.Texture()
    const store = new TextureArrayStore()
    expect(surveyParts(w.root, store).map((p) => p.mesh)).not.toContain(w.b)
    store.dispose()
  })
})

describe('WeaponMerge', () => {
  it('draws each group in one mesh in the root\'s frame, each vertex carrying its part\'s row', () => {
    const w = weapon()
    on(true)
    const merge = WeaponMerge.build(w.root)
    const meshes = mergedMeshes(w.root)
    expect(meshes).toHaveLength(2)
    expect(merge.drawsSaved).toBe(3)
    const g = meshes[0].geometry
    const pos = g.getAttribute('position')
    const row = g.getAttribute(ROW_ATTRIBUTE)
    expect(g.getAttribute('armorUv')).toBe(g.getAttribute('uv'))
    let at = 0
    for (const p of merge.groupList()[0].parts) {
      const source = p.mesh.geometry.getAttribute('position')
      const nrm = p.mesh.geometry.getAttribute('normal')
      for (let i = 0; i < source.count; i++) {
        const expected = new THREE.Vector3().fromBufferAttribute(source, i).applyMatrix4(p.mesh.matrixWorld)
        expect(new THREE.Vector3().fromBufferAttribute(pos, at + i).distanceTo(expected)).toBeLessThan(1e-6)
        expect(row.getX(at + i)).toBe(p.row)
        const n = new THREE.Vector3().fromBufferAttribute(nrm, i).transformDirection(p.mesh.matrixWorld)
        expect(new THREE.Vector3().fromBufferAttribute(g.getAttribute('normal'), at + i).normalize().distanceTo(n)).toBeLessThan(1e-6)
      }
      at += source.count
    }
    const material = meshes[0].material as THREE.MeshStandardMaterial
    expect(material.customProgramCacheKey()).toBe(MERGED_PROGRAM_KEY)
    expect([meshes[0].castShadow, meshes[0].userData.noOutline, meshes[0].layers.mask]).toEqual([false, true, 1])
    // The table: each merged part's paint at its row.
    const table = merge.tableTexture as THREE.DataTexture
    const data = table.image.data as unknown as Float32Array
    for (const p of merge.parts) expect(data[p.row * 52 * 4 + 1]).toBe(p.material.userData.armorUniforms.uPaint.value[1])
    merge.release()
  })

  it('keeps the parts drawing until the merged programs are linked, without counting a fallback', async () => {
    const w = weapon()
    on(true)
    let finish = (): void => {}
    const compiled: THREE.Object3D[] = []
    const compiler = (o: THREE.Object3D): Promise<void> => { compiled.push(o); return new Promise((r) => { finish = r }) }
    setLateCompiler(compiler)
    try {
      const before = weaponMergeStats().fallbacks
      const merge = WeaponMerge.build(w.root)
      expect(compiled).toEqual([w.root])
      merge.update()
      expect(merge.merged).toBe(false)
      expect(w.a.layers.mask).toBe(1)
      expect(mergedMeshes(w.root).every((m) => !m.visible)).toBe(true)
      expect(weaponMergeStats().fallbacks).toBe(before)
      finish()
      await new Promise((r) => setTimeout(r, 0))
      merge.update()
      expect(merge.merged).toBe(true)
      expect(w.a.layers.mask).toBe(MERGED_BIT)
      merge.release()
    } finally {
      clearLateCompiler(compiler)
    }
  })

  it('the merged material carries the parts\' grafts, read from them, in their order', () => {
    const w = weapon()
    const light = new BakedLight([], packAtlas([]), 1, [])
    for (const p of w.merged) {
      const m = p.material as THREE.Material
      guardLevelFog(m)
      light.apply(m)
      graftHeroLights(m)
      setLevelReflection(m, true)
    }
    const suffix = '|level-fog4|baked-v8|lamps-false|probe-atlas2|hero-v2'
    expect((w.a.material as THREE.Material).customProgramCacheKey()).toBe(`${ARMOR_PROGRAM_KEY}${suffix}`)
    const merge = WeaponMerge.build(w.root)
    const meshes = mergedMeshes(w.root)
    expect(meshes).toHaveLength(2)
    for (const m of meshes) expect((m.material as THREE.Material).customProgramCacheKey()).toBe(`${MERGED_PROGRAM_KEY}${suffix}`)
    expect(bakedLightOf(meshes[0].material as THREE.Material)).toBe(light)
    // The baked light's per-material reflection switch, the group's value.
    expect(levelReflectionOf(meshes[0].material as THREE.Material)).toBe(1)
    merge.release()
  })
})

describe('graft parity', () => {
  /** addGraft appends a graft this module does not know to `m`'s program key. */
  function addGraft(m: THREE.Material, token: string): void {
    const key = m.customProgramCacheKey.bind(m)
    m.customProgramCacheKey = () => `${key()}|${token}`
  }

  it('a group whose parts carry a graft the merge cannot give keeps its own draws, reported as keyMismatch', () => {
    const w = weapon()
    for (const p of [w.c1, w.c2]) addGraft(p.material as THREE.Material, 'mystery-v1')
    const before = weaponMergeStats().keyMismatch
    const merge = WeaponMerge.build(w.root)
    expect(mergedMeshes(w.root)).toHaveLength(1)
    expect(merge.parts.map((p) => p.mesh)).toEqual([w.a, w.b, w.d])
    expect(weaponMergeStats().keyMismatch).toBe(before + 1)
    expect(window.__it3dWeaponMergeStats?.lastMismatch).toEqual({ part: `${ARMOR_PROGRAM_KEY}|mystery-v1`, merged: MERGED_PROGRAM_KEY })
    on(true)
    merge.update()
    expect(merge.merged).toBe(true)
    for (const p of [w.c1, w.c2]) expect(p.layers.mask).toBe(1)
    merge.release()
  })

  it('a graft added to the parts after the build (a version change) is given to the merged material', () => {
    const w = weapon()
    on(true)
    const merge = WeaponMerge.build(w.root)
    merge.update()
    for (const p of w.merged) graftHeroLights(p.material as THREE.Material)
    merge.update()
    expect(merge.merged).toBe(true)
    for (const m of mergedMeshes(w.root)) expect((m.material as THREE.Material).customProgramCacheKey()).toBe(`${MERGED_PROGRAM_KEY}|hero-v2`)
    merge.release()
  })

  it('a graft added without a version change is picked up within RECHECK_FRAMES frames', () => {
    const w = weapon()
    on(true)
    const merge = WeaponMerge.build(w.root)
    merge.update()
    for (const p of w.merged) guardLevelFog(p.material as THREE.Material)
    for (let i = 0; i < RECHECK_FRAMES; i++) merge.update()
    expect(merge.merged).toBe(true)
    for (const m of mergedMeshes(w.root)) expect((m.material as THREE.Material).customProgramCacheKey()).toBe(`${MERGED_PROGRAM_KEY}|level-fog4`)
    merge.release()
  })

  it('a graft on only some parts of a group, or one the merge cannot give: the parts draw, for good', () => {
    const w = weapon()
    on(true)
    const merge = WeaponMerge.build(w.root)
    merge.update()
    graftHeroLights(w.a.material as THREE.Material)
    merge.update()
    expect(merge.merged).toBe(false)
    expect(merge.fallenBackForGood).toBe(true)
    for (const p of w.merged) expect(p.layers.mask).toBe(1)
    merge.update()
    expect(merge.merged).toBe(false)
    merge.release()
    const v = weapon()
    const other = WeaponMerge.build(v.root)
    other.update()
    const before = weaponMergeStats().keyMismatch
    for (const p of v.merged) {
      addGraft(p.material as THREE.Material, 'mystery-v1')
      ;(p.material as THREE.Material).needsUpdate = true
    }
    other.update()
    expect(other.merged).toBe(false)
    expect(weaponMergeStats().keyMismatch).toBe(before + 1)
    other.release()
  })

  it('the mirrored state leaves the probe values out of the groups and the recheck: a flip on every part draws through, a mismatch falls back', () => {
    const w = weapon()
    setLevelReflection(w.b.material as THREE.Material, true)
    ;(w.d.material as THREE.MeshStandardMaterial).envMap = new THREE.Texture()
    const store = new TextureArrayStore()
    const groups = groupParts(surveyParts(w.root, store))
    const groupOf = (m: THREE.Mesh) => groups.findIndex((g) => g.parts.some((p) => p.mesh === m))
    // The level-reflection flag is a uniform: w.b shares w.a's group (the mirrored signature).
    expect(groupOf(w.b)).toBe(groupOf(w.a))
    store.dispose()
    // The parts' probes differ (w.d carries one, w.a and w.b none): the parity check keeps the
    // instance on its parts' draws, named 'probe-mismatch'.
    on(true)
    const mismatched = WeaponMerge.build(w.root)
    const before = weaponMergeStats().fallbackReasons['probe-mismatch'] ?? 0
    mismatched.update()
    expect(mismatched.merged).toBe(false)
    expect(weaponMergeStats().fallbackReasons['probe-mismatch']).toBe(before + 1)
    for (const p of w.merged) expect(p.layers.mask).toBe(1)
    mismatched.release()
    // The flip every material takes at once (one probe per instance, `assignPlayerProbes`): the
    // merge follows it, the merged materials carry it, no fallback.
    const v = weapon()
    const merge = WeaponMerge.build(v.root)
    merge.update()
    expect(merge.merged).toBe(true)
    for (const p of v.merged) setLevelReflection(p.material as THREE.Material, true)
    for (let i = 0; i < RECHECK_FRAMES; i++) merge.update()
    expect(merge.merged).toBe(true)
    for (const m of mergedMeshes(v.root)) expect(levelReflectionOf(m.material as THREE.Material)).toBe(1)
    // One part's flag alone diverges: the parity check takes the instance back to its parts, and
    // the reason is counted; put back in parity, it merges again.
    setLevelReflection(v.c2.material as THREE.Material, false)
    merge.update()
    expect(merge.merged).toBe(false)
    for (const p of v.merged) expect(p.layers.mask).toBe(1)
    setLevelReflection(v.c2.material as THREE.Material, true)
    merge.update()
    expect(merge.merged).toBe(true)
    merge.release()
  })

  it('mirror carries the group\'s probe, intensity, level-reflection flag, atlas slot and opacity onto the merged materials', () => {
    const w = weapon()
    const probe = new THREE.Texture()
    for (const p of w.merged) {
      const m = p.material as THREE.MeshStandardMaterial
      m.envMap = probe
      m.envMapIntensity = 1.5
      setLevelReflection(m, true)
      setProbeSlot(m, 3)
    }
    on(true)
    const merge = WeaponMerge.build(w.root)
    merge.update()
    expect(merge.merged).toBe(true)
    for (const m of mergedMeshes(w.root)) {
      const mat = m.material as THREE.MeshStandardMaterial
      expect(mat.envMap).toBe(probe)
      expect(mat.envMapIntensity).toBe(1.5)
      expect(levelReflectionOf(mat)).toBe(1)
      expect(probeSlotOf(mat).value).toBe(3)
    }
    // A later flip on the parts' materials draws through the merged ones.
    const other = new THREE.Texture()
    for (const p of w.merged) (p.material as THREE.MeshStandardMaterial).envMap = other
    merge.update()
    expect(merge.merged).toBe(true)
    for (const m of mergedMeshes(w.root)) expect((m.material as THREE.MeshStandardMaterial).envMap).toBe(other)
    merge.release()
  })

  it('the fallen-back instances name the first condition each falls on, and its clearing takes the name back', () => {
    const w = weapon()
    on(true)
    const merge = WeaponMerge.build(w.root)
    merge.update()
    const reasons = weaponMergeStats().fallbackReasons
    const before = reasons['transparent'] ?? 0
    // Camo: the part's material turns transparent.
    ;(w.a.material as THREE.MeshStandardMaterial).transparent = true
    merge.update()
    expect(merge.merged).toBe(false)
    expect(reasons['transparent']).toBe(before + 1)
    ;(w.a.material as THREE.MeshStandardMaterial).transparent = false
    merge.update()
    expect(merge.merged).toBe(true)
    expect(reasons['transparent']).toBe(before)
    merge.release()
  })

  it('pickups: a painted copy (hero lights, then the baked light) and its glow copy merge with the same grafts', () => {
    const light = new BakedLight([], packAtlas([]), 1, [])
    const painted = new THREE.Group()
    const coat = new Map()
    for (let i = 0; i < 3; i++) {
      const m = new THREE.MeshStandardMaterial()
      m.userData.armorMaps = maps(8, 8)
      coat.set(m, { maps: m.userData.armorMaps as ArmorMaps, paint: packPaint(neutralPaint(), () => undefined, () => {}), gradients: GRADIENTS })
      painted.add(part(m, i * 0.1))
    }
    // As `Pickups3dLayer.paintedObject` paints a map item, then `glowOf` copies it.
    for (const m of applyWeaponCoating(painted, coat).values()) light.apply(m)
    const glow = painted.clone()
    glow.traverse((o) => {
      if (o instanceof THREE.Mesh) o.material = glowMaterialOf(o.material as THREE.Material, new THREE.Color(1, 0, 0))
    })
    const suffix = '|hero-v2|baked-v8|lamps-false|probe-atlas2'
    for (const root of [painted, glow]) {
      expect(((root.children[0] as THREE.Mesh).material as THREE.Material).customProgramCacheKey()).toBe(`${ARMOR_PROGRAM_KEY}${suffix}`)
      const merge = WeaponMerge.build(root)
      const meshes = mergedMeshes(root)
      expect(meshes).toHaveLength(1)
      expect((meshes[0].material as THREE.Material).customProgramCacheKey()).toBe(`${MERGED_PROGRAM_KEY}${suffix}`)
      merge.release()
    }
  })

  it('switch on: the merged parts leave the main view, the others stay; off: back, exactly', () => {
    const w = weapon()
    on(true)
    const merge = WeaponMerge.build(w.root)
    merge.update()
    expect(merge.merged).toBe(true)
    for (const p of w.merged) expect(p.layers.mask).toBe(MERGED_BIT)
    for (const p of [w.lone, w.energy, w.glass, w.multi, w.hooked]) expect(p.layers.mask).toBe(1)
    for (const m of mergedMeshes(w.root)) expect(m.visible).toBe(true)
    expect(weaponMergeStats().drawsSaved).toBeGreaterThanOrEqual(3)
    expect(window.__it3dWeaponMergeStats?.merged).toBeGreaterThanOrEqual(1)
    on(false)
    merge.update()
    for (const p of w.merged) expect(p.layers.mask).toBe(1)
    for (const m of mergedMeshes(w.root)) expect(m.visible).toBe(false)
    merge.release()
  })

  it('falls back live when the merged draw could differ, and merges again once it clears', () => {
    const w = weapon()
    on(true)
    const merge = WeaponMerge.build(w.root)
    merge.update()
    const fallbacks = weaponMergeStats().fallbacks
    const material = w.a.material as THREE.MeshStandardMaterial
    // Camo: the part's material turns transparent.
    material.transparent = true
    merge.update()
    expect(merge.merged).toBe(false)
    for (const p of w.merged) expect(p.layers.mask).toBe(1)
    expect(weaponMergeStats().fallbacks).toBe(fallbacks + 1)
    material.transparent = false
    merge.update()
    expect(merge.merged).toBe(true)
    expect(weaponMergeStats().fallbacks).toBe(fallbacks)
    // A part hidden on its own.
    w.b.visible = false
    merge.update()
    expect(merge.merged).toBe(false)
    w.b.visible = true
    merge.update()
    expect(merge.merged).toBe(true)
    // A part's material swapped.
    w.c1.material = painted(maps(4, 4))
    merge.update()
    expect(merge.merged).toBe(false)
    expect(w.c1.layers.mask).toBe(1)
    merge.release()
  })

  it('a layer written by another pass while merged stands; the rest is restored', () => {
    const w = weapon()
    on(true)
    const merge = WeaponMerge.build(w.root)
    merge.update()
    w.a.layers.mask = 1 << 3
    merge.update()
    expect(merge.merged).toBe(false)
    expect(w.a.layers.mask).toBe(1 << 3)
    for (const p of [w.b, w.d, w.c1, w.c2]) expect(p.layers.mask).toBe(1)
    merge.release()
  })

  it('release gives every part its layer back and frees the merged meshes; instances share the merged geometry', () => {
    const w = weapon()
    on(true)
    const before = mergedGeometries()
    // A pool copy: the same parts, sharing geometries and materials (`clone` does not copy a
    // render hook: the hooked part would be a plain one on the copy).
    w.hooked.removeFromParent()
    const copy = w.root.clone()
    const first = WeaponMerge.build(w.root)
    const second = WeaponMerge.build(copy)
    expect(mergedGeometries()).toBe(before + 2)
    expect(mergedMeshes(copy)[0].geometry).toBe(mergedMeshes(w.root)[0].geometry)
    expect(mergedMeshes(copy)[0].material).not.toBe(mergedMeshes(w.root)[0].material)
    first.update()
    const dispose = vi.spyOn(mergedMeshes(w.root)[0].material as THREE.Material, 'dispose')
    first.release()
    expect(dispose).toHaveBeenCalled()
    expect(mergedMeshes(w.root)).toHaveLength(0)
    for (const p of w.merged) expect(p.layers.mask).toBe(1)
    expect(mergedGeometries()).toBe(before + 2)
    second.release()
    expect(mergedGeometries()).toBe(before)
    first.update()
    expect(w.a.layers.mask).toBe(1)
  })
})

describe('what the parts keep while merged', () => {
  it('their merged shadow still casts every part, through the camera seeOccluded widens', () => {
    const w = weapon()
    buildRigidShadow(w.root)
    on(true)
    const merge = WeaponMerge.build(w.root)
    merge.update()
    const shadow = w.root.children.find((o) => o.name === WEAPON_SHADOW_NAME) as THREE.Mesh
    const cast = (camera: THREE.Camera) => {
      shadow.onBeforeShadow({} as THREE.WebGLRenderer, w.root as unknown as THREE.Scene, camera, camera, shadow.geometry, shadow.material as THREE.Material, null as unknown as THREE.Group)
      return shadow.geometry.drawRange.count
    }
    const seen = new THREE.PerspectiveCamera()
    seeOccluded(seen.layers)
    expect(cast(seen)).toBe(Infinity)
    // A camera that does not see the merged parts' layer would have lost their shadow.
    expect(cast(new THREE.PerspectiveCamera())).not.toBe(Infinity)
    // The outline mask's draw of the parts too.
    const mask = maskMergeOf(w.a)
    expect(mask?.beginMask(new THREE.MeshBasicMaterial(), seen)).toBe(true)
    expect(mask?.drawsPiece(w.a)).toBe(true)
    mask?.endMask()
    merge.release()
  })

  it('a hidden player\'s merged mesh is hidden with it; the parts are left where they are', () => {
    const w = weapon()
    on(true)
    const merge = WeaponMerge.build(w.root)
    merge.update()
    const hide = new PlayerHide()
    hide.hide([w.root])
    for (const m of mergedMeshes(w.root)) expect(m.layers.mask).toBe(1 << OCCLUDED_LAYER)
    for (const p of w.merged) expect(p.layers.mask).toBe(MERGED_BIT)
    hide.restore()
    for (const m of mergedMeshes(w.root)) expect(m.layers.mask).toBe(1)
    merge.release()
  })
})

describe('the weapon paths', () => {
  const held = { color: new THREE.Color(1, 1, 1) }

  function source(): THREE.Group {
    const g = new THREE.Group()
    for (let i = 0; i < 3; i++) {
      const m = new THREE.MeshStandardMaterial()
      m.userData.armorMaps = maps(8, 8)
      g.add(part(m, i * 0.1))
    }
    return g
  }

  function coatOf(model: THREE.Object3D): Coat {
    const out = new Map()
    model.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return
      const m = o.material as THREE.Material
      out.set(m, { maps: m.userData.armorMaps as ArmorMaps, paint: packPaint(neutralPaint(), () => undefined, () => {}), gradients: GRADIENTS })
    })
    return out
  }

  const parts = (a: { model: THREE.Object3D | null }) => (a.model as THREE.Object3D).children.filter((o): o is THREE.Mesh => o instanceof THREE.Mesh && o.name !== WEAPON_MERGED_NAME && o.name !== WEAPON_SHADOW_NAME)

  it('held: nothing is built with the switch off', () => {
    const a = makeAvatar(new THREE.Scene(), 'p', new THREE.Color())
    const s = source()
    on(false)
    showWeapon(a, held, s, null, coatOf(s))
    expect(a.weaponMerge ?? null).toBeNull()
    expect(mergedMeshes(a.model as THREE.Object3D)).toHaveLength(0)
    for (const p of parts(a)) expect(p.layers.mask).toBe(1)
  })

  it('held: built after the coat with the switch on, followed live, rebuilt with a new coat, released with the weapon', () => {
    const a = makeAvatar(new THREE.Scene(), 'p', new THREE.Color())
    const s = source()
    on(true)
    showWeapon(a, held, s, null, coatOf(s))
    expect(a.weaponMerge?.merged).toBe(true)
    expect(mergedMeshes(a.model as THREE.Object3D)).toHaveLength(1)
    for (const p of parts(a)) expect(p.layers.mask).toBe(MERGED_BIT)
    // Its material takes the hero lights the parts' copies carry (`applyWeaponCoating`).
    expect((parts(a)[0].material as THREE.Material).customProgramCacheKey()).toBe(`${ARMOR_PROGRAM_KEY}|hero-v2`)
    expect((mergedMeshes(a.model as THREE.Object3D)[0].material as THREE.Material).customProgramCacheKey()).toBe(`${MERGED_PROGRAM_KEY}|hero-v2`)
    const first = a.weaponMerge
    showWeapon(a, held, s, null, coatOf(s))
    expect(a.weaponMerge).not.toBe(first)
    expect(mergedMeshes(a.model as THREE.Object3D)).toHaveLength(1)
    on(false)
    showWeapon(a, held, s, null, a.weaponCoatFor)
    for (const p of parts(a)) expect(p.layers.mask).toBe(1)
    on(true)
    showWeapon(a, held, s, null, a.weaponCoatFor)
    expect(a.weaponMerge?.merged).toBe(true)
    releaseWeapon(a)
    expect(a.weaponMerge).toBeNull()
    expect(mergedMeshes(a.model as THREE.Object3D)).toHaveLength(0)
    for (const p of parts(a)) expect(p.layers.mask).toBe(1)
  })

  it('held: kept in first person, the third-person copy and its merge survive and are reused at the switch back', () => {
    const a = makeAvatar(new THREE.Scene(), 'p', new THREE.Color())
    const s = source()
    on(true)
    const coat = coatOf(s)
    // Followed in first person with the rig shown: the copy is made, coated and merged, kept.
    showWeapon(a, held, s, null, coat, true)
    const copy = a.model
    const merge = a.weaponMerge
    expect(copy).not.toBeNull()
    expect(merge?.merged).toBe(true)
    // Another player is followed: the same copy, the same merge, no new object at the switch.
    showWeapon(a, held, s, null, coat)
    expect(a.model).toBe(copy)
    expect(a.weaponMerge).toBe(merge)
    expect(copy!.visible).toBe(true)
    releaseWeapon(a)
  })

  it('held: a switch away and back (or a hand emptied for a moment) takes the kept copy and its merge back, nothing built', () => {
    const a = makeAvatar(new THREE.Scene(), 'p', new THREE.Color())
    const rifle = source()
    const pistol = source()
    on(true)
    showWeapon(a, held, rifle, null, coatOf(rifle))
    const copy = a.model
    const merge = a.weaponMerge
    const build = vi.spyOn(WeaponMerge, 'build')
    // An equipment use (camo) empties the hand for a moment: the copy is parked, hidden.
    showWeapon(a, null, null, null)
    expect(a.model).toBeNull()
    expect(copy!.visible).toBe(false)
    showWeapon(a, held, rifle, null, a.parked ? [...a.parked.values()][0]!.weaponCoatFor : null)
    expect(a.model).toBe(copy)
    expect(a.weaponMerge).toBe(merge)
    expect(build).not.toHaveBeenCalled()
    build.mockRestore()
    // A switch to another weapon and back: the rifle's copy is kept meanwhile.
    showWeapon(a, held, pistol, null, coatOf(pistol))
    expect(parkedCopies(a)).toEqual([rifle])
    const again = vi.spyOn(WeaponMerge, 'build')
    showWeapon(a, held, rifle, null, a.parked!.get(rifle)!.weaponCoatFor)
    expect(a.model).toBe(copy)
    expect(a.weaponMerge).toBe(merge)
    expect(again).not.toHaveBeenCalled()
    again.mockRestore()
    releaseWeapon(a)
    expect(parkedCopies(a)).toEqual([])
  })

  it('held: prepareHeldCopy makes and merges every carried weapon at load; holding one later builds nothing', () => {
    const a = makeAvatar(new THREE.Scene(), 'p', new THREE.Color())
    const rifle = source()
    const pistol = source()
    const coats = new Map([[rifle, coatOf(rifle)], [pistol, coatOf(pistol)]])
    on(true)
    showWeapon(a, held, rifle, null, coats.get(rifle))
    const inHand = a.model
    expect(prepareHeldCopy(a, rifle, coats.get(rifle)!)).toBe(false) // the weapon in hand
    expect(prepareHeldCopy(a, pistol, coats.get(pistol)!)).toBe(true)
    expect(prepareHeldCopy(a, pistol, coats.get(pistol)!)).toBe(false) // already kept
    expect(a.model).toBe(inHand)
    expect(a.modelSource).toBe(rifle)
    const kept = a.parked!.get(pistol)!
    expect(kept.model.visible).toBe(false)
    expect(kept.weaponMerge).not.toBeNull()
    expect(mergedMeshes(kept.model)).toHaveLength(1)
    const build = vi.spyOn(WeaponMerge, 'build')
    showWeapon(a, held, pistol, null, coats.get(pistol))
    expect(a.model).toBe(kept.model)
    expect(a.weaponMerge?.merged).toBe(true)
    expect(build).not.toHaveBeenCalled()
    build.mockRestore()
    releaseWeapon(a)
  })

  it('pickups: a pool copy of a painted model merges on its first placed frame, released with the pool', () => {
    const scene = new THREE.Group()
    const painted = source()
    const coat = coatOf(painted)
    painted.traverse((o) => {
      if (o instanceof THREE.Mesh) o.material = armorMaterial(o.material as THREE.MeshStandardMaterial, coat.get(o.material as THREE.Material)!)
    })
    const merges = new CopyMerges()
    const pool = new WeaponModelPool(scene, merges)
    on(false)
    pool.begin()
    pool.add(painted, new THREE.Vector3(), new THREE.Quaternion())
    expect(scene.children).toHaveLength(1)
    const copy = scene.children[0]
    expect(merges.of(copy)).toBeUndefined()
    on(true)
    pool.begin()
    pool.add(painted, new THREE.Vector3(), new THREE.Quaternion())
    expect(merges.of(copy)?.merged).toBe(true)
    expect(mergedMeshes(copy)).toHaveLength(1)
    pool.dispose()
    expect(merges.of(copy)).toBeUndefined()
    expect(mergedMeshes(copy)).toHaveLength(0)
  })
})
