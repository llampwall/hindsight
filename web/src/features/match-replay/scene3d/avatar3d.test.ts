// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { fixtureClips } from '../test/spartanClips'
import { spartanSkeleton } from '../test/spartanSkeleton'
import type { Coat } from './armorCoat3d'
import { neutralPaint } from './armorCoating3d'
import { ARMURE_NEUTRE, packPaint } from './armorMaterial3d'
import { attachBoneNamedOf, attachBoneOf, cloak, compilePlayerCopy, makeAvatar, placeBody, placePlayer, refreshPoseMatrices, releaseWeapon, showBodyFx, showWeapon, wearSpartan } from './avatar3d'
import { CAMO_BODY_ORDER, CAMO_OVERLAY_ORDER } from './activeCamo3d'
import { packAtlas } from './bakedLight'
import { BakedLight } from './bakedLightShader'
import type { BodyFxState } from './bodyShell3d'
import { registerSpartanClips } from './clips3d'
import { newClipMix } from './clipSample3d'
import { clearLateCompiler, setLateCompiler } from './compileReady3d'
import { clearPlayerReflectionVariant, setPlayerReflectionVariant } from './playerProbe3d'
import { aimDirThree } from './tracks3d'

function bone(name: string, parent: THREE.Object3D, x: number, y: number, z: number): THREE.Bone {
  const b = new THREE.Bone()
  b.name = name
  b.position.set(x, y, z)
  parent.add(b)
  return b
}

const BASE = new THREE.Color(0.5, 0.5, 0.5)

/** A test Spartan: driven bones, two skinned meshes bound to the same skin (like GLTFLoader). */
function spartanSource(skeleton?: THREE.Group): THREE.Group {
  const root = skeleton ?? new THREE.Group()
  if (!skeleton) {
    const pedestal = bone('b_pedestal', root, 0, 0, 0)
    const pelvis = bone('b_pelvis', pedestal, 0, 0.4, 0)
    const spine1 = bone('b_spine1', pelvis, 0, 0.03, 0)
    const spine2 = bone('b_spine2', spine1, 0, 0.05, 0)
    const spine3 = bone('b_spine3', spine2, 0, 0.05, 0)
    bone('b_head', spine3, 0, 0.12, 0)
    bone('b_r_grip', spine3, 0.08, -0.04, 0.08)
  }
  const bones: THREE.Bone[] = []
  root.traverse((o) => {
    if (o instanceof THREE.Bone) bones.push(o)
  })
  const geo = new THREE.BoxGeometry(0.1, 0.7, 0.1)
  const n = geo.attributes.position.count
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(n * 4).fill(0).map((_, i) => (i % 4 === 0 ? 1 : 0)), 4))
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Array(n * 4).fill(0).map((_, i) => (i % 4 === 0 ? 1 : 0)), 4))
  const material = new THREE.MeshStandardMaterial({ color: BASE })
  for (let i = 0; i < 2; i++) {
    const mesh = new THREE.SkinnedMesh(geo, material)
    root.add(mesh)
    mesh.bind(new THREE.Skeleton(bones))
  }
  root.updateMatrixWorld(true)
  return root
}

function skinned(o: THREE.Object3D): THREE.SkinnedMesh[] {
  const out: THREE.SkinnedMesh[] = []
  o.traverse((c) => {
    if (c instanceof THREE.SkinnedMesh) out.push(c)
  })
  return out
}

const TEAM = new THREE.Color(1, 0.25, 0)
const FEET = new THREE.Vector3(2, 1, 3)
const held = { color: new THREE.Color(1, 1, 1) }

/** A body fx state with no shield lit, camo at strength `camo`. */
function bodyFx(camo = 0): BodyFxState {
  return {
    shield: { hit: 0, broke: 0, breakAge: -1, recharge: 0, rechargeAge: -1, value: 1 },
    equip: { camo, overshield: 0, overshieldAge: -1 },
    phase: 0,
    ally: true,
    teamColor: new THREE.Color(0, 1, 0.3),
    outlineColor: new THREE.Color(0, 1, 0.3),
    overshieldColor: new THREE.Color(0.6, 1, 0.6),
    camoColor: new THREE.Color(1, 1, 1),
    shieldHit: null,
    impacts: [],
    shieldEvents: [],
  }
}

describe('wearSpartan', () => {
  it('dresses the player in a tinted copy that replaces the capsule', () => {
    const scene = new THREE.Scene()
    const a = makeAvatar(scene, 'player', TEAM)
    const source = spartanSource()
    wearSpartan(a, source)
    expect(a.spartan?.rig.root.parent).toBe(a.group)
    const meshes = skinned(a.group).filter((m) => m.material !== a.shell?.material && !a.shell?.event.passes.some((p) => p.material === m.material) && m.material !== a.shell?.transloc.material && m.material !== a.shell?.health.material && !m.userData.camoOverlay)
    expect(meshes).toHaveLength(2)
    const m = meshes[0].material as THREE.MeshStandardMaterial
    expect(m).not.toBe(skinned(source)[0].material)
    // Default armor: neutral gray pulled toward the team color, whatever the model's base color.
    expect(m.color.r).toBeCloseTo(ARMURE_NEUTRE + (TEAM.r - ARMURE_NEUTRE) * 0.3)
    expect(m.color.g).toBeCloseTo(ARMURE_NEUTRE + (TEAM.g - ARMURE_NEUTRE) * 0.3)
    // A single skeleton for the copy: both meshes share it.
    expect(meshes[0].skeleton).toBe(meshes[1].skeleton)
    expect(meshes[0].skeleton.bones[0]).not.toBe(skinned(source)[0].skeleton.bones[0])
    placeBody(a, FEET, { h: 0, p: 0, crouch: false, eyeDrop: 0 }, false)
    showWeapon(a, null, null, null)
    expect(a.body.visible).toBe(false)
    expect(a.spartan?.rig.root.visible).toBe(true)
  })

  it('links a new copy under the level probe it will carry, plain and camouflaged, and shows it once linked', async () => {
    const level = new THREE.Texture()
    const seen: string[] = []
    let finish: () => void = () => {}
    const done = new Promise<void>((r) => { finish = r })
    const compiler = (object: THREE.Object3D) => {
      const m = skinned(object)[0]!.material as THREE.MeshStandardMaterial
      seen.push(`${m.envMap === level ? 'level' : 'own'}${m.transparent ? '+camo' : ''}`)
      return done
    }
    setLateCompiler(compiler)
    const source = () => level
    setPlayerReflectionVariant(source)
    try {
      const a = makeAvatar(new THREE.Scene(), 'player', TEAM)
      wearSpartan(a, spartanSource())
      expect(seen).toEqual(['own', 'own+camo', 'level', 'level+camo'])
      const m = skinned(a.spartan!.rig.root)[0]!.material as THREE.MeshStandardMaterial
      expect([m.envMap, m.transparent]).toEqual([null, false])
      showWeapon(a, null, null, null)
      expect(a.spartan?.rig.root.visible).toBe(false)
      finish()
      await new Promise((r) => setTimeout(r, 0))
      showWeapon(a, null, null, null)
      expect(a.spartan?.rig.root.visible).toBe(true)
    } finally {
      clearLateCompiler(compiler)
      clearPlayerReflectionVariant(source)
    }
  })

  it('links a piece the source left transparent (a blended decal) transparent, as the first frame leaves it, then puts its state back', async () => {
    const level = new THREE.Texture()
    const piece = new THREE.MeshStandardMaterial({ transparent: true, depthWrite: false })
    const root = new THREE.Group().add(new THREE.Mesh(new THREE.BufferGeometry(), piece))
    const seen: string[] = []
    const compiler = () => { seen.push(`${piece.envMap === level ? 'level' : 'own'}${piece.transparent ? '+camo' : ''}`); return Promise.resolve() }
    setLateCompiler(compiler)
    const source = () => level
    setPlayerReflectionVariant(source)
    try {
      await compilePlayerCopy(root, [piece])
      expect(seen).toEqual(['own+camo', 'own+camo', 'level+camo', 'level+camo'])
      expect([piece.envMap, piece.transparent, piece.depthWrite]).toEqual([null, true, false])
      seen.length = 0
      // A weapon (nothing cloaked): as it stands, under each probe.
      await compilePlayerCopy(root)
      expect(seen).toEqual(['own+camo', 'level+camo'])
    } finally {
      clearLateCompiler(compiler)
      clearPlayerReflectionVariant(source)
    }
  })

  it('lights the armor from the map\'s lamps, like the street the player stands on', () => {
    const lamp = { kind: 'omni' as const, position: new THREE.Vector3(), direction: new THREE.Vector3(0, -1, 0), color: new THREE.Color(1, 1, 1), energy: 1, range: 2, cone: [0, 90] as [number, number], fogIntensity: 0 }
    const light = new BakedLight([], packAtlas([]), 1, [lamp])
    const a = makeAvatar(new THREE.Scene(), 'player', TEAM)
    wearSpartan(a, spartanSource(), null, light)
    const armor = (a.spartan?.materials ?? []).filter((m) => m instanceof THREE.MeshStandardMaterial)
    expect(armor.length).toBeGreaterThan(0)
    for (const m of armor) {
      const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '#include <common>\n#include <project_vertex>', fragmentShader: '#include <common>\n#include <lights_pars_begin>\n#include <lights_fragment_begin>\n#include <lights_fragment_maps>' }
      m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
      expect(shader.fragmentShader).toContain('lampSpecularGame(clusteredLamp.direction')
    }
    wearSpartan(a, null)
    light.dispose()
  })

  it('doubles the armor with an energy shell on the same skeleton, off with no effect, released with the copy', () => {
    const a = makeAvatar(new THREE.Scene(), 'player', TEAM)
    wearSpartan(a, spartanSource())
    const shell = a.shell
    expect(shell?.meshes).toHaveLength(2)
    const armor = skinned(a.group).filter((m) => m.material !== shell?.material)
    expect((shell?.meshes[0] as THREE.SkinnedMesh).skeleton).toBe(armor[0].skeleton)
    expect(shell?.meshes.every((m) => !m.visible)).toBe(true)
    const fx = bodyFx()
    showBodyFx(a, fx)
    expect(shell?.meshes.some((m) => m.visible)).toBe(false)
    // A hit is drawn by the game's impact generator (shieldGenerator3d.test): none without it.
    showBodyFx(a, { ...fx, shield: { ...fx.shield, hit: 0.5 } })
    expect(shell?.meshes.some((m) => m.visible)).toBe(false)
    expect(shell?.meshes.every((m) => m.userData.noOutline)).toBe(true)
    // A recharge alone draws nothing on the hit's shell: its play (`shieldEvents`) draws on the events' pass.
    showBodyFx(a, { ...fx, shield: { ...fx.shield, recharge: 1, rechargeAge: 0.2 } })
    expect(shell?.meshes.some((m) => m.visible)).toBe(false)
    showBodyFx(a, { ...fx, equip: { camo: 0, overshield: 1, overshieldAge: -1 } })
    expect(shell?.meshes.every((m) => m.visible)).toBe(true)
    expect(shell?.material.uniforms.uOvershield.value).toBe(1)
    showBodyFx(a, null)
    expect(shell?.meshes.some((m) => m.visible)).toBe(false)
    const dispose = vi.spyOn(shell?.material as THREE.ShaderMaterial, 'dispose')
    wearSpartan(a, null)
    expect(dispose).toHaveBeenCalled()
    expect(a.shell).toBeNull()
    expect(skinned(a.group)).toHaveLength(0)
  })

  it('under camo, the game\'s screen-space camo draws over an untouched armor, which draws after the scene copy', () => {
    const a = makeAvatar(new THREE.Scene(), 'player', TEAM)
    wearSpartan(a, spartanSource())
    const m = a.spartan?.materials[0] as THREE.Material
    const version = m.version
    const camo = a.camo!
    // Built with the copy (two body meshes, two overlays), drawing nothing until camo runs.
    expect(camo.overlays).toHaveLength(2)
    expect(camo.overlays.every((o) => o instanceof THREE.SkinnedMesh && o.renderOrder === CAMO_OVERLAY_ORDER && o.userData.noOutline)).toBe(true)
    expect(camo.material.visible).toBe(false)
    expect(camo.material.depthFunc).toBe(THREE.LessEqualDepth)
    expect([camo.material.polygonOffsetFactor, camo.material.polygonOffsetUnits]).toEqual([-2, -2])
    showBodyFx(a, bodyFx(0.5))
    expect(camo.material.visible).toBe(true)
    expect(camo.triggerMaterial.visible).toBe(true)
    // Before the library's curves are read, the look's .x is the amount itself (camoLook).
    expect((camo.material.uniforms.camoFactor!.value as THREE.Vector4).x).toBe(0.5)
    expect(camo.bodies.every((b) => b.mesh.renderOrder === CAMO_BODY_ORDER)).toBe(true)
    // The armor's own material is left as it is: no new program.
    expect([m.transparent, m.depthWrite, m.opacity, m.version]).toEqual([false, true, 1, version])
    showBodyFx(a, bodyFx(1))
    expect((camo.material.uniforms.camoFactor!.value as THREE.Vector4).x).toBe(1)
    expect(a.shell?.material.uniforms.uCamo.value).toBe(1)
    showBodyFx(a, null)
    expect(camo.material.visible).toBe(false)
    expect(camo.bodies.every((b) => b.mesh.renderOrder === 0)).toBe(true)
  })

  it('out of camo, a blended armor decal keeps its blending (glTF BLEND, mat_ab771bde on Streets); under camo it fades with the rest', () => {
    const decal = new THREE.MeshStandardMaterial({ transparent: true, depthWrite: false })
    const armor = new THREE.MeshStandardMaterial()
    cloak([decal, armor], 0)
    expect([decal.transparent, decal.depthWrite, decal.opacity]).toEqual([true, false, 1])
    expect([armor.transparent, armor.depthWrite]).toEqual([false, true])
    cloak([decal, armor], 1)
    expect(decal.opacity).toBeCloseTo(0.08)
    expect([armor.transparent, armor.depthWrite]).toEqual([true, false])
    cloak([decal, armor], 0)
    expect([decal.transparent, decal.depthWrite, decal.opacity]).toEqual([true, false, 1])
    expect([armor.transparent, armor.depthWrite, armor.opacity]).toEqual([false, true, 1])
  })

  it('puts the model\'s feet on the player\'s, standing and crouched alike', () => {
    const a = makeAvatar(new THREE.Scene(), 'player', TEAM)
    wearSpartan(a, spartanSource())
    for (const crouch of [false, true]) {
      placeBody(a, FEET, { h: 30, p: 0, crouch, eyeDrop: 0 }, false)
      const root = a.spartan?.rig.root as THREE.Object3D
      expect(root.getWorldPosition(new THREE.Vector3()).distanceTo(FEET)).toBeLessThan(1e-9)
    }
  })

  it('set to null, releases the copy and brings back the capsule', () => {
    const a = makeAvatar(new THREE.Scene(), 'player', TEAM)
    wearSpartan(a, spartanSource())
    const copy = a.spartan
    const dispose = vi.spyOn(copy?.materials[0] as THREE.Material, 'dispose')
    wearSpartan(a, null)
    expect(dispose).toHaveBeenCalled()
    expect(copy?.rig.root.parent).toBeNull()
    showWeapon(a, null, null, null)
    expect(a.body.visible).toBe(true)
  })

  it("placePlayer sets the bones' local quaternions (poseSpartan) but leaves the root's world matrix stale; refreshPoseMatrices pushes it through", () => {
    const a = makeAvatar(new THREE.Scene(), 'player', TEAM)
    const source = spartanSource()
    wearSpartan(a, source)
    // Pose at a known heading with the full placeBody (the old one-step call).
    placeBody(a, FEET, { h: 90, p: 0, crouch: false, eyeDrop: 0 }, false)
    const root = a.spartan?.rig.root as THREE.Object3D
    // Now move the group with placePlayer alone (the half rate's place step): the group moves,
    // poseSpartan sets the bones' LOCAL quaternions to the new pose (h=0), but the root's
    // WORLD matrix stays stale (updateMatrixWorld was not called).
    const FEET2 = new THREE.Vector3(5, 2, 6)
    placePlayer(a, FEET2, { h: 0, p: 0, crouch: false, eyeDrop: 0 }, false)
    // The group moved to the new feet.
    expect(a.group.position.x).toBeCloseTo(FEET2.x, 6)
    expect(a.group.position.z).toBeCloseTo(FEET2.z, 6)
    // The root's world matrix is stale: it still carries the old pose's world transform (h=90,
    // at FEET), not the new pose's (h=0, at FEET2). The position in the stale matrix is still FEET.
    const pStale = new THREE.Vector3().setFromMatrixPosition(root.matrixWorld)
    expect(pStale.distanceTo(FEET)).toBeLessThan(1e-9) // stale: still at the old feet
    // Now refreshPoseMatrices: updateMatrixWorld pushes the bones' local transforms (set by
    // poseSpartan in placePlayer) and the group's new position through to the world matrices.
    refreshPoseMatrices(a)
    const p2 = new THREE.Vector3().setFromMatrixPosition(root.matrixWorld)
    // The root's world position is now at the new feet (FEET2): the group is at FEET2.y + BODY_CENTER,
    // the root's local position is (0, crouch/2 - BODY_CENTER, 0) = (0, -BODY_CENTER, 0) (crouch=0),
    // so the root's world position is FEET2.
    expect(p2.distanceTo(FEET2)).toBeLessThan(1e-6)
  })

  it('placePlayer with posed false holds the pose (heading unchanged) but follows the new place after refreshPoseMatrices', () => {
    const a = makeAvatar(new THREE.Scene(), 'player', TEAM)
    wearSpartan(a, spartanSource())
    placeBody(a, FEET, { h: 90, p: 0, crouch: false, eyeDrop: 0 }, false)
    const root = a.spartan?.rig.root as THREE.Object3D
    const heading = root.quaternion.clone()
    const FEET2 = new THREE.Vector3(5, 2, 6)
    placePlayer(a, FEET2, { h: 0, p: 0, crouch: false, eyeDrop: 0 }, false, null, false)
    refreshPoseMatrices(a)
    // The pose is held: the root keeps last frame's heading (h=90), not the new one (h=0).
    expect(root.quaternion.angleTo(heading)).toBeLessThan(1e-9)
    // But it stands at this frame's place.
    expect(new THREE.Vector3().setFromMatrixPosition(root.matrixWorld).distanceTo(FEET2)).toBeLessThan(1e-6)
  })
})

describe('showWeapon with the Spartan', () => {
  const gun = () => {
    const g = new THREE.Group()
    g.add(new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.05, 0.02)))
    return g
  }

  it('threads the flag pole through the lower grip and restores the barrel on the next weapon', () => {
    const a = makeAvatar(new THREE.Scene(), 'carrier', TEAM)
    wearSpartan(a, spartanSource(spartanSkeleton()))
    showWeapon(a, held, gun(), null)
    const rifle = a.model!.quaternion.clone()
    showWeapon(a, { ...held, key: '2a392328' }, gun(), null)
    expect(a.model!.parent).toBe(a.spartan!.rig.rightGrip)
    // b_l_grip in right-grip space, combat:hammer:airborne_arc, halfway through.
    const lower = new THREE.Vector3(-0.0643, -0.2387, 0.0667)
    const pole = new THREE.Vector3(0, -1, 0).applyQuaternion(a.model!.quaternion)
    expect(pole.clone().multiplyScalar(lower.length()).distanceTo(lower)).toBeLessThan(0.002)
    showWeapon(a, held, gun(), null)
    expect(a.model!.quaternion.angleTo(rifle)).toBeLessThan(1e-6)
  })

  it('in third person the weapon is carried by the right hand; at the game\'s idle, barrel along the aim', () => {
    const a = makeAvatar(new THREE.Scene(), 'player', TEAM)
    const source = spartanSource(spartanSkeleton())
    const clips = fixtureClips(source)
    registerSpartanClips(source, clips)
    wearSpartan(a, source)
    const mix = newClipMix()
    mix.baseCount = 1
    Object.assign(mix.base[0], { clip: clips.get('combat:rifle:idle'), time: 0, weight: 1, loop: true })
    for (const [h, p] of [[90, 20], [200, -40]]) {
      placeBody(a, FEET, { h, p, crouch: false, eyeDrop: 0, mix }, false)
      showWeapon(a, held, gun(), null)
      const grip = a.spartan?.rig.rightGrip as THREE.Bone
      expect(a.model?.parent).toBe(grip)
      const barrel = new THREE.Vector3(1, 0, 0).applyQuaternion(a.model?.getWorldQuaternion(new THREE.Quaternion()) as THREE.Quaternion)
      const [x, y, z] = aimDirThree(h, p)
      expect(THREE.MathUtils.radToDeg(barrel.angleTo(new THREE.Vector3(x, y, z)))).toBeLessThan(0.5)
      expect(a.model?.getWorldPosition(new THREE.Vector3()).distanceTo(grip.getWorldPosition(new THREE.Vector3()))).toBeLessThan(1e-6)
    }
  })

  it('a held pose keeps its recoil and does not compound it (the arms flew to 1e18 m paused, 2026-11-30)', () => {
    const a = makeAvatar(new THREE.Scene(), 'player', TEAM)
    wearSpartan(a, spartanSource(spartanSkeleton()))
    const firing = { color: new THREE.Color(1, 1, 1), recoil: { back: 0.02, pitch: 0.1, yaw: 0.03, roll: 0.02 } }
    const pose = { h: 30, p: 10, crouch: false, eyeDrop: 0 }
    const model = gun()
    const clav = a.spartan?.rig.arms[0] as THREE.Bone
    placeBody(a, FEET, pose, false)
    showWeapon(a, firing, model, null)
    const once = clav.matrix.clone()
    // Every frame of a paused view: the pose held, the weapon shown again.
    for (let i = 0; i < 600; i++) {
      placePlayer(a, FEET, pose, false, null, false)
      refreshPoseMatrices(a)
      showWeapon(a, firing, model, null)
    }
    clav.updateMatrix()
    clav.matrix.elements.forEach((v, i) => expect(v).toBeCloseTo(once.elements[i], 9))
    // The next fresh pose starts back from rest and adds it once.
    placeBody(a, FEET, pose, false)
    showWeapon(a, firing, model, null)
    clav.updateMatrix()
    clav.matrix.elements.forEach((v, i) => expect(v).toBeCloseTo(once.elements[i], 9))
  })

  it('in first person the Spartan hides and the weapon goes back to the cone', () => {
    const a = makeAvatar(new THREE.Scene(), 'player', TEAM)
    wearSpartan(a, spartanSource())
    placeBody(a, FEET, { h: 0, p: 0, crouch: false, eyeDrop: 0 }, true)
    showWeapon(a, held, gun(), { x: 0, y: -0.09, z: 0.06, roll: 0 })
    expect(a.model?.parent).toBe(a.aim)
    expect(a.spartan?.rig.root.visible).toBe(false)
    expect(a.body.visible).toBe(false)
  })
})

describe('showWeapon with the weapon coating', () => {
  /** A weapon model: one painted mesh (raw masks). */
  function gunSource(): THREE.Group {
    const g = new THREE.Group()
    const m = new THREE.MeshStandardMaterial()
    m.userData.armorMaps = { asg: null, mask0: null, mask1: null }
    g.add(new THREE.Mesh(new THREE.BoxGeometry(), m))
    return g
  }

  /** A coating with `materials` painted, one neutral paint each. */
  function coatOf(...materials: THREE.Material[]): Coat {
    return new Map(materials.map((m) => [m, {
      maps: { asg: null, mask0: null, mask1: null },
      paint: packPaint(neutralPaint(), () => undefined, () => {}),
      gradients: { value: null } as unknown as THREE.IUniform<THREE.Texture>,
    }]))
  }

  it('paints the copy of the model in hand with the coating, one copy per source material', () => {
    const a = makeAvatar(new THREE.Scene(), 'player', TEAM)
    const source = gunSource()
    const mat = (source.children[0] as THREE.Mesh).material as THREE.Material
    showWeapon(a, held, source, null, coatOf(mat))
    const copy = (a.model!.children[0] as THREE.Mesh).material as THREE.Material
    expect(copy).not.toBe(mat)
    expect(copy.userData.armorUniforms).toBeDefined()
    expect(a.weaponCoat?.get(mat)).toBe(copy)
  })

  it('changing coating keeps the previous copies (their programs) until releaseWeapon, and a coating back reuses its copy', () => {
    const a = makeAvatar(new THREE.Scene(), 'player', TEAM)
    const source = gunSource()
    const mat = (source.children[0] as THREE.Mesh).material as THREE.Material
    const first = coatOf(mat)
    showWeapon(a, held, source, null, first)
    const copy1 = (a.model!.children[0] as THREE.Mesh).material as THREE.Material
    const dispose = vi.spyOn(copy1, 'dispose')
    showWeapon(a, held, source, null, coatOf(mat))
    expect((a.model!.children[0] as THREE.Mesh).material).not.toBe(copy1)
    expect(dispose).not.toHaveBeenCalled()
    showWeapon(a, held, source, null, first)
    expect((a.model!.children[0] as THREE.Mesh).material).toBe(copy1)
    releaseWeapon(a)
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('without a coating, the source comes back; leaving the weapon releases the copies', () => {
    const a = makeAvatar(new THREE.Scene(), 'player', TEAM)
    const source = gunSource()
    const mat = (source.children[0] as THREE.Mesh).material as THREE.Material
    showWeapon(a, held, source, null, coatOf(mat))
    const copy = (a.model!.children[0] as THREE.Mesh).material as THREE.Material
    const dispose = vi.spyOn(copy, 'dispose')
    showWeapon(a, held, source, null, null)
    expect((a.model!.children[0] as THREE.Mesh).material).toBe(mat)
    showWeapon(a, null, null, null)
    expect(a.model).toBeNull()
    expect(a.weaponCoat).toBeNull()
    releaseWeapon(a)
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('releaseWeapon releases the applied coating', () => {
    const a = makeAvatar(new THREE.Scene(), 'player', TEAM)
    const source = gunSource()
    const mat = (source.children[0] as THREE.Mesh).material as THREE.Material
    showWeapon(a, held, source, null, coatOf(mat))
    const dispose = vi.spyOn((a.model!.children[0] as THREE.Mesh).material as THREE.Material, 'dispose')
    releaseWeapon(a)
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(a.weaponCoat).toBeNull()
    expect((a.model!.children[0] as THREE.Mesh).material).toBe(mat)
  })
})

describe('attachBoneOf — the bone a stuck projectile rides (schema 128)', () => {
  const POSE = { h: 0, p: 0, crouch: false, eyeDrop: 0 }
  // The test Spartan's skin joints: 0 b_pedestal, 1 b_pelvis, 2-4 b_spine1-3, 5 b_head, 6 b_r_grip.
  const HEAD = 5

  function placed() {
    const a = makeAvatar(new THREE.Scene(), 'p', TEAM)
    wearSpartan(a, spartanSource())
    placeBody(a, FEET, POSE, false)
    return a
  }

  it('third person: the world matrix of the skin joint of that rank, on the posed body', () => {
    const a = placed()
    const m = new THREE.Matrix4()
    expect(attachBoneOf(a, HEAD, false, null, m)).toBe('drawn')
    const at = new THREE.Vector3().setFromMatrixPosition(m)
    expect([at.x, at.y, at.z].map((v) => +v.toFixed(6))).toEqual([2, 1.65, 3])
  })

  it('first person: the arms rig bone of the same name, else hidden', () => {
    const a = placed()
    const m = new THREE.Matrix4()
    const asked: string[] = []
    const rig = (name: string, out: THREE.Matrix4) => (asked.push(name), out.makeTranslation(9, 9, 9), name === 'b_r_grip')
    expect(attachBoneOf(a, HEAD, true, rig, m)).toBe('hidden')
    expect(attachBoneOf(a, 6, true, rig, m)).toBe('drawn')
    expect(asked).toEqual(['b_head', 'b_r_grip'])
    expect(new THREE.Vector3().setFromMatrixPosition(m).x).toBe(9)
    expect(attachBoneOf(a, HEAD, true, null, m)).toBe('hidden')
  })

  it('none without a drawn Spartan or such a joint', () => {
    const m = new THREE.Matrix4()
    expect(attachBoneOf(undefined, HEAD, false, null, m)).toBe('none')
    expect(attachBoneOf(makeAvatar(new THREE.Scene(), 'q', TEAM), HEAD, false, null, m)).toBe('none')
    const a = placed()
    expect(attachBoneOf(a, 95, false, null, m)).toBe('none')
    a.group.visible = false
    expect(attachBoneOf(a, HEAD, false, null, m)).toBe('none')
  })

  it('by name: the same bone as by rank, hidden in first person without a rig bone, none for an unknown name', () => {
    const a = placed()
    const byRank = new THREE.Matrix4()
    const byName = new THREE.Matrix4()
    attachBoneOf(a, HEAD, false, null, byRank)
    expect(attachBoneNamedOf(a, 'b_head', false, null, byName)).toBe('drawn')
    expect(byName.equals(byRank)).toBe(true)
    expect(attachBoneNamedOf(a, 'b_head', true, () => false, byName)).toBe('hidden')
    expect(attachBoneNamedOf(a, 'b_nothing', false, null, byName)).toBe('none')
  })
})
