// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, describe, expect, it } from 'vitest'

import { fixtureClips } from '../test/spartanClips'
import { spartanSkeleton } from '../test/spartanSkeleton'
import { AFTER_AO_LAYER, moveAfterAoObjects } from './afterAoLayer3d'
import type { CoatPaint } from './armorCoat3d'
import { neutralPaint } from './armorCoating3d'
import { MERGED_PROGRAM_KEY, ROW_ATTRIBUTE } from './armorMerged3d'
import { ARMOR_PROGRAM_KEY, armorMaterial, packPaint, prepareArmorUVs, type ArmorMaps } from './armorMaterial3d'
import type { Dress } from './armory3d'
import { cloak, makeAvatar, placeBody, showBodyFx, showWeapon, wearSpartan } from './avatar3d'
import { packAtlas } from './bakedLight'
import { BakedLight, cvwFlagsOf } from './bakedLightShader'
import type { BodyFxState } from './bodyShell3d'
import { BODY_SHADOW_NAME, buildBodyShadow, maskMergeOf } from './bodyShadow3d'
import { registerSpartanClips } from './clips3d'
import { assignPlayerProbes } from './playerProbe3d'
import { MERGED_PIECE_LAYER, OCCLUDED_LAYER, PlayerHide, seeOccluded } from './playerHide3d'
import { RECHECK_FRAMES } from './pieceMerge3d'
import { copySpartan, releaseSpartan, syncSpartanMerge } from './spartan3d'
import { SPARTAN_MERGED_NAME, SpartanMerge, plainPiece, spartanMergeStats, surveyPieces } from './spartanMerge3d'
import { TextureArrayStore } from './textureArrayStore3d'

const MERGED_BIT = 1 << MERGED_PIECE_LAYER
const GRADIENTS = { value: new THREE.DataArrayTexture() } as THREE.IUniform<THREE.Texture>

function map(w: number, h: number): THREE.DataTexture {
  return new THREE.DataTexture(new Uint8Array(w * h * 4), w, h)
}

function maps(w: number, h: number): ArmorMaps {
  return { asg: map(w, h), mask0: map(w, h), mask1: map(w, h) }
}

/** A painted piece's material (`armorMaterial3d`), its paint marked by `mark` in its first float. */
function painted(m: ArmorMaps, mark = 0, setup: (base: THREE.MeshStandardMaterial) => void = () => {}): THREE.MeshStandardMaterial {
  const base = new THREE.MeshStandardMaterial()
  setup(base)
  const paint = packPaint(neutralPaint(), () => undefined, () => {})
  paint.data[1] = mark
  return armorMaterial(base, { maps: m, paint, gradients: GRADIENTS })
}

/** A box with uv (also as the paint's), tangents, skinned to bones `a` and `b` (half each on its top vertices). */
function pieceGeometry(a: number, b: number): THREE.BufferGeometry {
  const geometry = new THREE.BoxGeometry(0.1, 0.2, 0.1)
  const n = geometry.getAttribute('position').count
  const index = new Uint16Array(n * 4)
  const weight = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) {
    const top = geometry.getAttribute('position').getY(i) > 0
    index[i * 4] = a
    index[i * 4 + 1] = b
    weight[i * 4] = top ? 0.5 : 1
    weight[i * 4 + 1] = top ? 0.5 : 0
  }
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(index, 4))
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(weight, 4))
  prepareArmorUVs(geometry)
  geometry.computeTangents()
  return geometry
}

function skinnedPiece(skeleton: THREE.Skeleton, a: number, b: number, bind: THREE.Matrix4, material: THREE.Material | THREE.Material[]): THREE.SkinnedMesh {
  const mesh = new THREE.SkinnedMesh(pieceGeometry(a, b), material as THREE.Material)
  mesh.bind(skeleton, bind)
  return mesh
}

function bonesOf(root: THREE.Object3D): THREE.Bone[] {
  const out: THREE.Bone[] = []
  root.traverse((o) => {
    if (o instanceof THREE.Bone) out.push(o)
  })
  return out
}

/**
 * A dressed copy: three skinned pieces on 8x8 maps (three bind matrices), two on 4x4 maps, a rigid
 * accessory on 8x8 maps under the head (through an anchor, scaled unevenly); and what is never
 * merged: a cutout, a see-through piece, a multi-material piece, a weapon part (not the copy's own
 * material) under the grip.
 */
function body() {
  const root = spartanSkeleton()
  const bones = bonesOf(root)
  const skeleton = new THREE.Skeleton(bones)
  const rank = (name: string) => bones.findIndex((b) => b.name === name)
  const head = rank('b_head')
  const chest = skinnedPiece(skeleton, rank('b_spine2'), rank('b_spine3'), new THREE.Matrix4(), painted(maps(8, 8), 1))
  const leg = skinnedPiece(skeleton, rank('b_r_thigh'), rank('b_r_calf'), new THREE.Matrix4().makeTranslation(0.05, -0.1, 0.02), painted(maps(8, 8), 2))
  const helmet = skinnedPiece(skeleton, head, head, new THREE.Matrix4().makeRotationY(0.3), painted(maps(8, 8), 3))
  const armL = skinnedPiece(skeleton, rank('b_l_upperarm'), rank('b_l_forearm'), new THREE.Matrix4(), painted(maps(4, 4), 4))
  const armR = skinnedPiece(skeleton, rank('b_r_upperarm'), rank('b_r_forearm'), new THREE.Matrix4().makeRotationX(-0.4), painted(maps(4, 4), 5))
  const cutout = skinnedPiece(skeleton, head, head, new THREE.Matrix4(), painted(maps(8, 8), 6, (m) => { m.alphaTest = 0.5 }))
  const glass = skinnedPiece(skeleton, head, head, new THREE.Matrix4(), painted(maps(8, 8), 7, (m) => { m.transparent = true; m.depthWrite = false }))
  const multi = skinnedPiece(skeleton, head, head, new THREE.Matrix4(), [painted(maps(8, 8)), painted(maps(8, 8))])
  for (const m of [chest, leg, helmet, armL, armR, cutout, glass, multi]) m.castShadow = true
  root.add(chest, leg, helmet, armL, armR, cutout, glass, multi)
  // The accessory, as `dressSpartan` hangs it: its bone, an anchor (the marker instance), its mesh's pose.
  const anchor = new THREE.Group()
  anchor.position.set(0.02, 0.03, 0)
  anchor.quaternion.setFromEuler(new THREE.Euler(0.1, 0.2, 0.3))
  bones[head].add(anchor)
  // Its faces turned off the axes: the uneven scale then bends its normals (the normal matrix's work).
  const antenna = new THREE.Mesh(pieceGeometry(0, 0).rotateX(0.5).rotateZ(0.3), painted(maps(8, 8), 8))
  antenna.position.set(0, 0.05, 0)
  antenna.rotation.set(0.2, -0.4, 0.1)
  antenna.scale.set(0.5, 1, 2)
  antenna.castShadow = true
  anchor.add(antenna)
  const weapon = new THREE.Mesh(pieceGeometry(0, 0), painted(maps(8, 8), 9))
  bones[rank('b_r_grip')].add(weapon)
  root.updateMatrixWorld(true)
  const own = [chest, leg, helmet, armL, armR, cutout, glass, multi, antenna].flatMap((m) => (Array.isArray(m.material) ? m.material : [m.material]))
  return {
    root, bones, skeleton, own, chest, leg, helmet, armL, armR, cutout, glass, multi, anchor, antenna, weapon,
    merged: [chest, leg, helmet, antenna, armL, armR], kept: [cutout, glass, multi, weapon],
  }
}

function mergedMeshes(root: THREE.Object3D): THREE.SkinnedMesh[] {
  return root.children.filter((o): o is THREE.SkinnedMesh => o.name === SPARTAN_MERGED_NAME)
}

/** Three's skinning matrix of vertex `i` of skinned mesh `mesh` (r170 `skinnormal_vertex`, before the view). */
function skinMatrix(mesh: THREE.SkinnedMesh, i: number): THREE.Matrix4 {
  const si = mesh.geometry.getAttribute('skinIndex')
  const sw = mesh.geometry.getAttribute('skinWeight')
  const sum = new Array<number>(16).fill(0)
  const m = new THREE.Matrix4()
  for (let k = 0; k < 4; k++) {
    const w = sw.getComponent(i, k)
    if (w === 0) continue
    const j = si.getComponent(i, k)
    m.multiplyMatrices(mesh.skeleton.bones[j].matrixWorld, mesh.skeleton.boneInverses[j])
    for (let e = 0; e < 16; e++) sum[e] += w * m.elements[e]
  }
  return new THREE.Matrix4().multiplyMatrices(mesh.bindMatrixInverse, new THREE.Matrix4().fromArray(sum)).multiply(mesh.bindMatrix)
}

/** World position of vertex `i` as three draws it. */
function worldVertex(mesh: THREE.Mesh, i: number): THREE.Vector3 {
  const v = new THREE.Vector3()
  mesh.getVertexPosition(i, v)
  return v.applyMatrix4(mesh.matrixWorld)
}

/** World normal direction of vertex `i` as three's vertex shader makes it (skinning, then the normal matrix). */
function worldNormal(mesh: THREE.Mesh, i: number): THREE.Vector3 {
  const n = new THREE.Vector3().fromBufferAttribute(mesh.geometry.getAttribute('normal') as THREE.BufferAttribute, i)
  if (mesh instanceof THREE.SkinnedMesh) n.applyMatrix3(new THREE.Matrix3().setFromMatrix4(skinMatrix(mesh, i)))
  return n.applyMatrix3(new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld)).normalize()
}

/** World tangent direction (xyz) and sign of vertex `i` (skinning, then the model's linear part). */
function worldTangent(mesh: THREE.Mesh, i: number): [THREE.Vector3, number] {
  const a = mesh.geometry.getAttribute('tangent') as THREE.BufferAttribute
  const t = new THREE.Vector3(a.getX(i), a.getY(i), a.getZ(i))
  if (mesh instanceof THREE.SkinnedMesh) t.applyMatrix3(new THREE.Matrix3().setFromMatrix4(skinMatrix(mesh, i)))
  return [t.applyMatrix3(new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld)).normalize(), a.getW(i)]
}

function on(value: boolean): void {
  window.__it3dSpartanMerge = value
}

afterEach(() => {
  delete window.__it3dSpartanMerge
})

describe('the survey and the groups', () => {
  it('only the copy\'s plain painted pieces are merged: cutouts, see-through, multi-material and foreign pieces stay out', () => {
    const b = body()
    const own = new Set(b.own)
    for (const p of b.merged) expect(plainPiece(p, b.skeleton, own)).toBe(true)
    for (const p of b.kept) expect(plainPiece(p, b.skeleton, own)).toBe(false)
    const other = skinnedPiece(new THREE.Skeleton(b.bones), 0, 0, new THREE.Matrix4(), b.chest.material)
    expect(plainPiece(other, b.skeleton, own)).toBe(false)
  })

  it('groups by the arrays the maps landed in, rigid accessory with the skinned pieces; one row per piece', () => {
    const b = body()
    const store = new TextureArrayStore()
    const { parts } = surveyPieces(b.root, b.skeleton, b.own, store)
    // In traversal order: the accessory hangs under the skeleton, which the root holds before the pieces.
    expect(parts.map((p) => p.mesh)).toEqual([b.antenna, b.chest, b.leg, b.helmet, b.armL, b.armR])
    expect(parts.map((p) => p.row)).toEqual([0, 1, 2, 3, 4, 5])
    expect(parts.find((p) => p.mesh === b.antenna)?.bone).toBe(b.bones.findIndex((x) => x.name === 'b_head'))
    expect(parts.filter((p) => p.mesh !== b.antenna).every((p) => p.bone === -1)).toBe(true)
    // An accessory under a bone chain scaled unevenly at the merge stays on its own draw.
    ;(b.bones.find((x) => x.name === 'b_neck1') as THREE.Bone).scale.set(1, 1.1, 1)
    expect(surveyPieces(b.root, b.skeleton, b.own, store).parts.map((p) => p.mesh)).not.toContain(b.antenna)
    store.dispose()
  })
})

describe('SpartanMerge', () => {
  it('skins every merged vertex where three draws its piece, posed: positions, normals and tangents, rigid accessory included', () => {
    const b = body()
    on(true)
    const merge = SpartanMerge.build(b.root, b.skeleton, b.own)
    const meshes = mergedMeshes(b.root)
    expect(meshes).toHaveLength(2)
    expect(merge.drawsSaved).toBe(4)
    for (const m of meshes) {
      expect(m).toBeInstanceOf(THREE.SkinnedMesh)
      expect(m.skeleton).toBe(b.skeleton)
      expect(m.bindMatrix.equals(new THREE.Matrix4())).toBe(true)
    }
    // A pose: the root moves, the legs, the arms and the head turn.
    b.root.position.set(3, 1, -2)
    b.root.rotation.y = 0.7
    for (const [name, axis, angle] of [['b_r_thigh', 'x', 0.8], ['b_head', 'z', 0.5], ['b_l_upperarm', 'y', -0.6], ['b_spine2', 'x', 0.3]] as const) {
      ;(b.bones.find((x) => x.name === name) as THREE.Bone).rotation[axis] += angle
    }
    b.root.updateMatrixWorld(true)
    for (let g = 0; g < meshes.length; g++) {
      const merged = meshes[g]
      const row = merged.geometry.getAttribute(ROW_ATTRIBUTE)
      let at = 0
      for (const p of merge.groupList()[g].parts) {
        const piece = p.mesh
        const n = piece.geometry.getAttribute('position').count
        for (let i = 0; i < n; i++) {
          expect(worldVertex(merged, at + i).distanceTo(worldVertex(piece, i))).toBeLessThan(1e-6)
          expect(worldNormal(merged, at + i).distanceTo(worldNormal(piece, i))).toBeLessThan(1e-5)
          const [mt, mw] = worldTangent(merged, at + i)
          const [pt, pw] = worldTangent(piece, i)
          expect(mt.distanceTo(pt)).toBeLessThan(1e-5)
          expect(mw).toBe(pw)
          expect(row.getX(at + i)).toBe(p.row)
        }
        at += n
      }
      expect(merged.geometry.getAttribute('position').count).toBe(at)
    }
    expect(merge.groupList()[0].parts.map((p) => p.mesh)).toEqual([b.antenna, b.chest, b.leg, b.helmet])
    // The table: each merged piece's paint at its row.
    const data = (merge.tableTexture as THREE.DataTexture).image.data as unknown as Float32Array
    for (const p of merge.parts) expect(data[p.row * 52 * 4 + 1]).toBe(p.material.userData.armorUniforms.uPaint.value[1])
    merge.release()
  })

  it('the merged mesh: layer 0, no cast, the pieces\' receive, no outline, no ray', () => {
    const b = body()
    for (const p of b.merged) p.receiveShadow = true
    const merge = SpartanMerge.build(b.root, b.skeleton, b.own)
    const m = mergedMeshes(b.root)[0]
    expect([m.layers.mask, m.castShadow, m.receiveShadow, m.userData.noOutline]).toEqual([1, false, true, true])
    const hits: THREE.Intersection[] = []
    m.raycast(new THREE.Raycaster(new THREE.Vector3(0, 0.5, 1), new THREE.Vector3(0, 0, -1)), hits)
    expect(hits).toHaveLength(0)
    merge.release()
  })

  it('switch on: the merged pieces leave the main view, the others stay; off: back, exactly', () => {
    const b = body()
    on(true)
    const merge = SpartanMerge.build(b.root, b.skeleton, b.own)
    const before = spartanMergeStats().drawsSaved
    merge.update()
    expect(merge.merged).toBe(true)
    for (const p of b.merged) expect(p.layers.mask).toBe(MERGED_BIT)
    for (const p of b.kept) expect(p.layers.mask).toBe(1)
    for (const m of mergedMeshes(b.root)) expect(m.visible).toBe(true)
    expect(spartanMergeStats().drawsSaved).toBe(before + 4)
    expect(window.__it3dSpartanMergeStats?.merged).toBeGreaterThanOrEqual(1)
    on(false)
    merge.update()
    for (const p of [...b.merged, ...b.kept]) expect(p.layers.mask).toBe(1)
    for (const m of mergedMeshes(b.root)) expect(m.visible).toBe(false)
    // A layer written by another pass while merged stands; the rest is restored.
    on(true)
    merge.update()
    b.leg.layers.mask = 1 << 3
    merge.update()
    expect(merge.merged).toBe(false)
    expect(b.leg.layers.mask).toBe(1 << 3)
    for (const p of [b.chest, b.helmet, b.antenna, b.armL, b.armR]) expect(p.layers.mask).toBe(1)
    merge.release()
  })

  it('camo: the pieces draw on their own while it holds (the walk puts them after the occlusion), merged again once it ends', () => {
    const b = body()
    on(true)
    const merge = SpartanMerge.build(b.root, b.skeleton, b.own)
    merge.update()
    const fallbacks = spartanMergeStats().fallbacks
    const transparent = spartanMergeStats().fallbackReasons.transparent ?? 0
    cloak(b.own, 1)
    merge.update()
    expect(merge.merged).toBe(false)
    expect(spartanMergeStats().fallbacks).toBe(fallbacks + 1)
    // The fall says why: the pieces' materials are transparent.
    expect(spartanMergeStats().fallbackReasons.transparent ?? 0).toBe(transparent + 1)
    for (const p of b.merged) expect(p.layers.mask).toBe(1)
    // The after-occlusion walk takes the see-through pieces off layer 0; camo lasts past a recheck.
    moveAfterAoObjects(b.root)
    for (const p of b.merged) expect(p.layers.mask).toBe(1 << 2)
    for (let i = 0; i <= RECHECK_FRAMES; i++) {
      cloak(b.own, 0.5)
      merge.update()
    }
    expect(merge.merged).toBe(false)
    cloak(b.own, 0)
    merge.update()
    expect(merge.merged).toBe(false)
    moveAfterAoObjects(b.root)
    merge.update()
    expect(merge.merged).toBe(true)
    expect(merge.fallenBackForGood).toBe(false)
    expect(spartanMergeStats().fallbacks).toBe(fallbacks)
    expect(spartanMergeStats().fallbackReasons.transparent ?? 0).toBe(transparent)
    for (const p of b.merged) expect(p.layers.mask).toBe(MERGED_BIT)
    merge.release()
  })

  it('the probe and the opacity reach the merged materials, the toggle recompiling them, for as long as it runs', () => {
    const b = body()
    on(true)
    const merge = SpartanMerge.build(b.root, b.skeleton, b.own)
    merge.update()
    const materials = mergedMeshes(b.root).map((m) => m.material as THREE.MeshStandardMaterial)
    const versions = materials.map((m) => m.version)
    const probe = new THREE.Texture()
    assignPlayerProbes(b.own, probe)
    merge.update()
    expect(merge.merged).toBe(true)
    for (const [k, m] of materials.entries()) {
      expect(m.envMap).toBe(probe)
      expect(m.envMapIntensity).toBe(1)
      expect(m.version).toBeGreaterThan(versions[k])
    }
    // Another probe (no recompile), then none (a recompile), across rechecks.
    const next = new THREE.Texture()
    const now = materials.map((m) => m.version)
    assignPlayerProbes(b.own, next)
    for (let i = 0; i <= RECHECK_FRAMES; i++) merge.update()
    expect(merge.merged).toBe(true)
    for (const [k, m] of materials.entries()) {
      expect(m.envMap).toBe(next)
      expect(m.version).toBe(now[k])
    }
    assignPlayerProbes(b.own, null)
    merge.update()
    expect(merge.merged).toBe(true)
    for (const m of materials) expect(m.envMap).toBeNull()
    // Pieces of one group with different probes: the pieces draw, and the fall says why.
    const mismatched = spartanMergeStats().fallbackReasons['probe-mismatch'] ?? 0
    ;(b.leg.material as THREE.MeshStandardMaterial).envMap = probe
    merge.update()
    expect(merge.merged).toBe(false)
    expect(spartanMergeStats().fallbackReasons['probe-mismatch'] ?? 0).toBe(mismatched + 1)
    ;(b.leg.material as THREE.MeshStandardMaterial).envMap = null
    merge.update()
    expect(merge.merged).toBe(true)
    expect(spartanMergeStats().fallbackReasons['probe-mismatch'] ?? 0).toBe(mismatched)
    merge.release()
  })

  it('a level probe written every frame (the player inside a reflection volume) keeps the merge merged across rechecks', () => {
    const b = body()
    on(true)
    const merge = SpartanMerge.build(b.root, b.skeleton, b.own)
    merge.update()
    expect(merge.merged).toBe(true)
    const broken = spartanMergeStats().fallbackReasons.broken ?? 0
    // `Lighting.reflectionAt` inside a level probe's volume carries `level: true`, and
    // `assignPlayerProbe` writes it on the pieces' materials every frame: `uLevelReflection` flips
    // off the 0 the merge surveyed. `mirror` carries the flag onto the merged materials, so the
    // recheck must not give up on it (it broke every merge of a player in a volume).
    assignPlayerProbes(b.own, { probe: new THREE.Texture(), intensity: 1, level: true })
    for (let i = 0; i <= RECHECK_FRAMES; i++) merge.update()
    expect(merge.fallenBackForGood).toBe(false)
    expect(merge.merged).toBe(true)
    expect(spartanMergeStats().fallbackReasons.broken ?? 0).toBe(broken)
    // Crossing into a captured-probe region (`level: false`): still merged, still followed.
    assignPlayerProbes(b.own, { probe: new THREE.Texture(), intensity: 1, level: false })
    for (let i = 0; i <= RECHECK_FRAMES; i++) merge.update()
    expect(merge.fallenBackForGood).toBe(false)
    expect(merge.merged).toBe(true)
    expect(spartanMergeStats().fallbackReasons.broken ?? 0).toBe(broken)
    merge.release()
  })

  it('falls back when a piece hides, an accessory moves under its bone, or its bone scales unevenly; merges again once it clears', () => {
    const b = body()
    on(true)
    const merge = SpartanMerge.build(b.root, b.skeleton, b.own)
    merge.update()
    // Each fall names its condition, and clearing it takes the name back.
    const r = spartanMergeStats().fallbackReasons
    const hidden0 = r.hidden ?? 0
    const pose0 = r['pose-changed'] ?? 0
    const scale0 = r['non-uniform-scale'] ?? 0
    const bind0 = r['bind-changed'] ?? 0
    b.helmet.visible = false
    merge.update()
    expect(merge.merged).toBe(false)
    expect(r.hidden ?? 0).toBe(hidden0 + 1)
    b.helmet.visible = true
    merge.update()
    expect(merge.merged).toBe(true)
    expect(r.hidden ?? 0).toBe(hidden0)
    const x = b.anchor.position.x
    b.anchor.position.x += 0.01
    merge.update()
    expect(merge.merged).toBe(false)
    expect(r['pose-changed'] ?? 0).toBe(pose0 + 1)
    b.anchor.position.x = x
    merge.update()
    expect(merge.merged).toBe(true)
    expect(r['pose-changed'] ?? 0).toBe(pose0)
    const head = b.bones.find((o) => o.name === 'b_head') as THREE.Bone
    head.scale.set(1, 1.2, 1)
    merge.update()
    expect(merge.merged).toBe(false)
    expect(r['non-uniform-scale'] ?? 0).toBe(scale0 + 1)
    head.scale.setScalar(1.2)
    merge.update()
    expect(merge.merged).toBe(true)
    expect(r['non-uniform-scale'] ?? 0).toBe(scale0)
    // A clip's float noise on a scale of 1 (Recharge 512155b9 640 s, a clavicle) still reads as one factor.
    head.scale.set(1.0000004700236353, 1.0000159105527953, 1.0000157720300533)
    merge.update()
    expect(merge.merged).toBe(true)
    expect(r['non-uniform-scale'] ?? 0).toBe(scale0)
    head.scale.setScalar(1.2)
    // A piece bound again.
    b.chest.bind(b.skeleton, new THREE.Matrix4().makeTranslation(0, 0.1, 0))
    merge.update()
    expect(merge.merged).toBe(false)
    expect(r['bind-changed'] ?? 0).toBe(bind0 + 1)
    merge.release()
    // Released while fallen back: the reason comes back with the count.
    expect(r['bind-changed'] ?? 0).toBe(bind0)
  })

  it('a group whose pieces carry a graft the merge cannot give keeps its own draws, reported as keyMismatch', () => {
    const b = body()
    for (const p of [b.armL, b.armR]) {
      const m = p.material as THREE.Material
      const key = m.customProgramCacheKey.bind(m)
      m.customProgramCacheKey = () => `${key()}|mystery-v1`
    }
    const before = spartanMergeStats().keyMismatch
    on(true)
    const merge = SpartanMerge.build(b.root, b.skeleton, b.own)
    expect(mergedMeshes(b.root)).toHaveLength(1)
    expect(merge.parts.map((p) => p.mesh)).toEqual([b.antenna, b.chest, b.leg, b.helmet])
    expect(spartanMergeStats().keyMismatch).toBe(before + 1)
    expect(window.__it3dSpartanMergeStats?.lastMismatch).toEqual({ part: `${ARMOR_PROGRAM_KEY}|mystery-v1`, merged: MERGED_PROGRAM_KEY })
    merge.update()
    expect(merge.merged).toBe(true)
    for (const p of [b.armL, b.armR]) expect(p.layers.mask).toBe(1)
    merge.release()
  })

  it('what the pieces keep: their merged shadow and outline mask still see them; a hidden player\'s merged mesh hides with it', () => {
    const b = body()
    buildBodyShadow(b.root)
    on(true)
    const merge = SpartanMerge.build(b.root, b.skeleton, b.own)
    merge.update()
    const shadow = b.root.children.find((o) => o.name === BODY_SHADOW_NAME) as THREE.Mesh
    const seen = new THREE.PerspectiveCamera()
    seeOccluded(seen.layers)
    ;(shadow.onBeforeShadow as (...args: unknown[]) => void)(null, shadow, seen, seen, shadow.geometry, shadow.material, null)
    expect(shadow.geometry.drawRange.count).toBe(Infinity)
    const mask = maskMergeOf(b.chest)
    expect(mask?.beginMask(new THREE.MeshBasicMaterial(), seen)).toBe(true)
    expect(mask?.drawsPiece(b.chest)).toBe(true)
    mask?.endMask()
    const hide = new PlayerHide()
    hide.hide([b.root])
    for (const m of mergedMeshes(b.root)) expect(m.layers.mask).toBe(1 << OCCLUDED_LAYER)
    for (const p of b.merged) expect(p.layers.mask).toBe(MERGED_BIT)
    hide.restore()
    for (const m of mergedMeshes(b.root)) expect(m.layers.mask).toBe(1)
    merge.release()
    expect(mergedMeshes(b.root)).toHaveLength(0)
    for (const p of b.merged) expect(p.layers.mask).toBe(1)
  })
})

describe('the copy\'s paths', () => {
  const RED = new THREE.Color(1, 0, 0)

  /** The test Spartan (game bones and clips) in a skinned default armor bound to all its bones. */
  function source(): THREE.Group {
    const s = spartanSkeleton()
    registerSpartanClips(s, fixtureClips(s))
    const bones = bonesOf(s)
    const mesh = new THREE.SkinnedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
    s.add(mesh)
    mesh.bind(new THREE.Skeleton(bones))
    return s
  }

  /** An outfit of three painted skinned pieces and a painted accessory under the head, with its coat. */
  function dressFor(s: THREE.Object3D): Dress {
    const bones = bonesOf(s).map((b) => b.name)
    const rank = (name: string) => bones.indexOf(name)
    const coat = new Map<THREE.Material, CoatPaint>()
    const material = () => {
      const m = new THREE.MeshStandardMaterial()
      coat.set(m, { maps: maps(8, 8), paint: packPaint(neutralPaint(), () => undefined, () => {}), gradients: GRADIENTS })
      return m
    }
    const skinned = [['b_spine2', 'b_spine3'], ['b_r_thigh', 'b_r_calf'], ['b_head', 'b_head']].map(([a, b]) => {
      const piece = new THREE.SkinnedMesh(pieceGeometry(rank(a), rank(b)), material())
      piece.bindMatrix.makeTranslation(0, 0.01, 0)
      piece.castShadow = true
      return piece
    })
    const antenna = new THREE.Mesh(pieceGeometry(0, 0), material())
    const rigid = [{
      key: 'antenna', bone: 'b_head', instance: { translation: [0.02, 0.03, 0], rotation: [0, 0, 0, 1] }, offset: { translation: [0, 0.01, 0], rotation: [0, 0.1, 0, 0.995] },
      meshes: [{ mesh: antenna, matrix: new THREE.Matrix4().makeRotationZ(0.2) }],
    }] as Dress['outfit']['rigid']
    return { outfit: { bones, skinned, rigid, issues: [] }, coat }
  }

  function bodyFx(camo = 0): BodyFxState {
    return {
      shield: { hit: 0, broke: 0, breakAge: -1, recharge: 0, rechargeAge: -1, value: 1 },
      equip: { camo, overshield: 0, overshieldAge: -1 },
      phase: 0, ally: true, teamColor: new THREE.Color(0, 1, 0.3), outlineColor: new THREE.Color(0, 1, 0.3), overshieldColor: new THREE.Color(0.6, 1, 0.6),
      camoColor: new THREE.Color(1, 1, 1), shieldHit: null, impacts: [], shieldEvents: [],
    }
  }

  it('switch off: nothing is built and nothing moves', () => {
    on(false)
    const s = source()
    const copy = copySpartan(s, RED, dressFor(s)) as NonNullable<ReturnType<typeof copySpartan>>
    syncSpartanMerge(copy)
    expect(copy.merge).toBeUndefined()
    expect(mergedMeshes(copy.rig.root)).toHaveLength(0)
    copy.rig.root.traverse((o) => {
      if (o instanceof THREE.Mesh) expect(o.layers.mask & MERGED_BIT).toBe(0)
    })
    releaseSpartan(copy)
  })

  it('built in copySpartan on the grafted materials (same grafts, verified), culled like the pieces, released with the copy', () => {
    const s = source()
    const light = new BakedLight([], packAtlas([]), 1, [])
    on(true)
    const copies = spartanMergeStats().copies
    const copy = copySpartan(s, RED, dressFor(s), light) as NonNullable<ReturnType<typeof copySpartan>>
    expect(copy.merge).toBeDefined()
    const meshes = mergedMeshes(copy.rig.root)
    expect(meshes).toHaveLength(1)
    expect(copy.merge?.parts).toHaveLength(4)
    expect(spartanMergeStats().copies).toBe(copies + 1)
    const suffix = '|level-fog4|baked-v8|lamps-false|probe-atlas2|hero-v2'
    expect((copy.merge?.parts[0].material as THREE.Material).customProgramCacheKey()).toBe(`${ARMOR_PROGRAM_KEY}${suffix}`)
    expect((meshes[0].material as THREE.Material).customProgramCacheKey()).toBe(`${MERGED_PROGRAM_KEY}${suffix}`)
    expect(meshes[0].skeleton).toBe(copy.skeletons[0])
    // A third-person player carries the CVW bit 0 (no team override on this light), merged draw included.
    expect(copy.materials.every((m) => cvwFlagsOf(m) === 1)).toBe(true)
    expect(cvwFlagsOf(meshes[0].material as THREE.Material)).toBe(1)
    // Registered with the body's culling: culled, against the sphere fitted around the pelvis.
    expect(meshes[0].frustumCulled).toBe(true)
    expect(meshes[0].boundingSphere).not.toBeNull()
    syncSpartanMerge(copy)
    expect(copy.merge?.merged).toBe(true)
    releaseSpartan(copy)
    expect(spartanMergeStats().copies).toBe(copies)
    expect(mergedMeshes(copy.rig.root)).toHaveLength(0)
  })

  it('a copy made with the switch off merges on its first frame with it on; the avatar\'s frame carries probe and camo', () => {
    on(false)
    const s = source()
    const dress = dressFor(s)
    const a = makeAvatar(new THREE.Scene(), 'p', RED)
    wearSpartan(a, s, dress)
    const copy = a.spartan as NonNullable<typeof a.spartan>
    const frame = (camo: number, probe: THREE.Texture | null) => {
      placeBody(a, new THREE.Vector3(), { h: 0, p: 0, crouch: false, eyeDrop: 0 }, false, probe)
      showWeapon(a, null, null, null)
      showBodyFx(a, bodyFx(camo))
    }
    frame(0, null)
    expect(copy.merge).toBeUndefined()
    on(true)
    const probe = new THREE.Texture()
    frame(0, probe)
    expect(copy.merge?.merged).toBe(true)
    const merged = mergedMeshes(copy.rig.root)
    expect(merged).toHaveLength(1)
    expect((merged[0].material as THREE.MeshStandardMaterial).envMap).toBe(probe)
    frame(1, probe)
    expect(copy.merge?.merged).toBe(false)
    frame(0, probe)
    moveAfterAoObjects(copy.rig.root)
    frame(0, probe)
    expect(copy.merge?.merged).toBe(true)
    // First person: the root hides, the merged mesh with it.
    placeBody(a, new THREE.Vector3(), { h: 0, p: 0, crouch: false, eyeDrop: 0 }, true, probe)
    showWeapon(a, null, null, { x: 0, y: 0, z: 0, roll: 0 })
    showBodyFx(a, bodyFx(0))
    expect(copy.rig.root.visible).toBe(false)
    expect(merged[0].parent).toBe(copy.rig.root)
    // A new outfit with the switch on: merged in copySpartan, before the energy shell, which
    // doubles the pieces (the rigid accessory included, `shellSources3d`) and never the merged
    // mesh (`noOutline`).
    wearSpartan(a, s, dressFor(s))
    expect(merged[0].parent).toBeNull()
    const next = mergedMeshes((a.spartan as NonNullable<typeof a.spartan>).rig.root)
    expect(next).toHaveLength(1)
    expect(a.shell?.meshes.length).toBe(4)
    expect(a.shell?.meshes.some((m) => m.geometry === next[0].geometry)).toBe(false)
    wearSpartan(a, null)
    expect(next[0].parent).toBeNull()
  })

  it('a hidden copy (first person) is left out of the merge; its stranded pieces heal when it shows', () => {
    on(true)
    const s = source()
    const copy = copySpartan(s, RED, dressFor(s)) as NonNullable<ReturnType<typeof copySpartan>>
    syncSpartanMerge(copy)
    const merge = copy.merge as SpartanMerge
    expect(merge.merged).toBe(true)
    const fallbacks = spartanMergeStats().fallbacks
    const layerChanged = spartanMergeStats().fallbackReasons['layer-changed'] ?? 0
    // Camo strands the pieces on the after-occlusion layer (the walk moves them, marked moved),
    // then ends. The walk's undo is the only writer that gives a piece its layer back, and it runs
    // on a frame the copy is visible: a hidden copy's merge must not be asked meanwhile (it fell
    // back on the stranded layer for as long as the first-person player's body was hidden).
    cloak(copy.materials, 1)
    syncSpartanMerge(copy)
    moveAfterAoObjects(copy.rig.root)
    for (const p of merge.parts) expect(p.mesh.layers.mask).toBe(1 << AFTER_AO_LAYER)
    cloak(copy.materials, 0)
    copy.rig.root.visible = false // first person (`showWeapon`)
    moveAfterAoObjects(copy.rig.root) // the walk skips the hidden subtree: the pieces stay stranded
    for (const p of merge.parts) expect(p.mesh.layers.mask).toBe(1 << AFTER_AO_LAYER)
    syncSpartanMerge(copy)
    expect(merge.merged).toBe(false)
    expect(spartanMergeStats().fallbacks).toBe(fallbacks) // hidden: off and uncounted, like under camo
    expect(spartanMergeStats().fallbackReasons['layer-changed'] ?? 0).toBe(layerChanged)
    copy.rig.root.visible = true
    moveAfterAoObjects(copy.rig.root) // the undo runs now: the pieces are back on layer 0
    syncSpartanMerge(copy)
    expect(merge.merged).toBe(true)
    for (const p of merge.parts) expect(p.mesh.layers.mask).toBe(MERGED_BIT)
    expect(spartanMergeStats().fallbacks).toBe(fallbacks)
    expect(spartanMergeStats().fallbackReasons['layer-changed'] ?? 0).toBe(layerChanged)
    releaseSpartan(copy)
  })
})
