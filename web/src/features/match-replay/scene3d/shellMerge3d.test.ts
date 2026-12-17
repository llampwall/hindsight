// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, describe, expect, it } from 'vitest'

import { fixtureClips } from '../test/spartanClips'
import { spartanSkeleton } from '../test/spartanSkeleton'
import type { CoatPaint } from './armorCoat3d'
import { neutralPaint } from './armorCoating3d'
import { armorMaterial, packPaint, prepareArmorUVs, type ArmorMaps } from './armorMaterial3d'
import type { Dress } from './armory3d'
import { makeAvatar, placeBody, showBodyFx, showWeapon, wearSpartan } from './avatar3d'
import type { BodyFxState, BodyShell } from './bodyShell3d'
import { registerSpartanClips } from './clips3d'
import { SPARTAN_MERGED_NAME, type SpartanMerge } from './spartanMerge3d'

const RED = new THREE.Color(1, 0, 0)
const GRADIENTS = { value: new THREE.DataArrayTexture() } as THREE.IUniform<THREE.Texture>

function map(w: number, h: number): THREE.DataTexture {
  return new THREE.DataTexture(new Uint8Array(w * h * 4), w, h)
}

function maps(w: number, h: number): ArmorMaps {
  return { asg: map(w, h), mask0: map(w, h), mask1: map(w, h) }
}

/** A painted piece's material (`armorMaterial3d`). */
function painted(m: ArmorMaps, setup: (base: THREE.MeshStandardMaterial) => void = () => {}): THREE.MeshStandardMaterial {
  const base = new THREE.MeshStandardMaterial()
  setup(base)
  const paint = packPaint(neutralPaint(), () => undefined, () => {})
  return armorMaterial(base, { maps: m, paint, gradients: GRADIENTS })
}

/** A box with skin and the paint's uv, skinned to bones `a` and `b` (half each on its top vertices). */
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
  return geometry
}

function bonesOf(root: THREE.Object3D): THREE.Bone[] {
  const out: THREE.Bone[] = []
  root.traverse((o) => {
    if (o instanceof THREE.Bone) out.push(o)
  })
  return out
}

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

/** An outfit: two painted skinned pieces (the merge draws them) and a see-through one (it keeps its own draw). */
function dressFor(s: THREE.Object3D): Dress {
  const bones = bonesOf(s).map((b) => b.name)
  const rank = (name: string) => bones.indexOf(name)
  const coat = new Map<THREE.Material, CoatPaint>()
  const material = (setup?: (base: THREE.MeshStandardMaterial) => void) => {
    const m = painted(maps(8, 8), setup)
    coat.set(m, { maps: maps(8, 8), paint: packPaint(neutralPaint(), () => undefined, () => {}), gradients: GRADIENTS })
    return m
  }
  const chest = new THREE.SkinnedMesh(pieceGeometry(rank('b_spine2'), rank('b_spine3')), material())
  const leg = new THREE.SkinnedMesh(pieceGeometry(rank('b_r_thigh'), rank('b_r_calf')), material())
  const glass = new THREE.SkinnedMesh(pieceGeometry(rank('b_head'), rank('b_head')), material((m) => { m.transparent = true; m.depthWrite = false }))
  return { outfit: { bones, skinned: [chest, leg, glass], rigid: [], issues: [] }, coat }
}

/** A rigid accessory's geometry: a box with the paint's uv, no skin (it hangs under its bone). */
function rigidGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BoxGeometry(0.08, 0.05, 0.12)
  prepareArmorUVs(geometry)
  return geometry
}

/**
 * An outfit with rigid accessories: two painted skinned pieces and two accessories hung under
 * their bones as `dressSpartan` does — a plain belt (the merge draws it) and a cutout kneepad (the
 * merge keeps it on its own draw). The meshes are named: `dressSpartan` carries the names over.
 */
function rigidDressFor(s: THREE.Object3D): Dress {
  const bones = bonesOf(s).map((b) => b.name)
  const rank = (name: string) => bones.indexOf(name)
  const coat = new Map<THREE.Material, CoatPaint>()
  const material = (setup?: (base: THREE.MeshStandardMaterial) => void) => {
    const m = painted(maps(8, 8), setup)
    coat.set(m, { maps: maps(8, 8), paint: packPaint(neutralPaint(), () => undefined, () => {}), gradients: GRADIENTS })
    return m
  }
  const chest = new THREE.SkinnedMesh(pieceGeometry(rank('b_spine2'), rank('b_spine3')), material())
  chest.name = 'piece-chest'
  const leg = new THREE.SkinnedMesh(pieceGeometry(rank('b_r_thigh'), rank('b_r_calf')), material())
  leg.name = 'piece-leg'
  const belt = new THREE.Mesh(rigidGeometry(), material())
  belt.name = 'piece-belt'
  const kneepad = new THREE.Mesh(rigidGeometry(), material((m) => { m.alphaTest = 0.5 }))
  kneepad.name = 'piece-kneepad'
  const rest = { translation: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] }
  const rigid: Dress['outfit']['rigid'] = [
    { key: 'belt', bone: 'b_spine2', instance: rest, offset: rest, meshes: [{ mesh: belt, matrix: new THREE.Matrix4().makeTranslation(0, 0, 0.06) }] },
    { key: 'kneepad', bone: 'b_r_calf', instance: rest, offset: rest, meshes: [{ mesh: kneepad, matrix: new THREE.Matrix4() }] },
  ]
  return { outfit: { bones, skinned: [chest, leg], rigid, issues: [] }, coat }
}

function bodyFx(over: Partial<BodyFxState> = {}): BodyFxState {
  return {
    shield: { hit: 0, broke: 0, breakAge: -1, recharge: 0, rechargeAge: -1, value: 1 },
    equip: { camo: 0, overshield: 0, overshieldAge: -1 },
    phase: 0, ally: true, teamColor: new THREE.Color(0, 1, 0.3), outlineColor: new THREE.Color(0, 1, 0.3),
    overshieldColor: new THREE.Color(0.6, 1, 0.6), camoColor: new THREE.Color(1, 1, 1),
    shieldHit: null, impacts: [], shieldEvents: [],
    ...over,
  }
}

const LIT = bodyFx({ equip: { camo: 0, overshield: 1, overshieldAge: -1 } })

function on(value: boolean): void {
  window.__it3dSpartanMerge = value
}

afterEach(() => {
  delete window.__it3dSpartanMerge
})

function mergedMeshes(root: THREE.Object3D): THREE.SkinnedMesh[] {
  return root.children.filter((o): o is THREE.SkinnedMesh => o.name === SPARTAN_MERGED_NAME)
}

/** One frame as the scene drives a third-person player: pose, hand, body fx. */
function frame(a: ReturnType<typeof makeAvatar>, fx: BodyFxState): void {
  placeBody(a, new THREE.Vector3(), { h: 0, p: 0, crouch: false, eyeDrop: 0 }, false, new THREE.Texture())
  showWeapon(a, null, null, null)
  showBodyFx(a, fx)
}

describe('the shells over the merged body', () => {
  it('a merged body shows the merged shell set and hides the per-piece doubles the merge draws', () => {
    on(true)
    const a = makeAvatar(new THREE.Scene(), 'p', RED)
    const s = source()
    wearSpartan(a, s, dressFor(s))
    const copy = a.spartan as NonNullable<typeof a.spartan>
    const shell = a.shell as NonNullable<typeof a.shell>
    expect(copy.merge).toBeDefined()
    // The two painted pieces merge into one mesh; the see-through piece keeps its own draw.
    expect(mergedMeshes(copy.rig.root)).toHaveLength(1)
    expect(copy.merge?.parts).toHaveLength(2)
    // The shell doubles the three skinned pieces; the tracker's doubles sit beside them, one per
    // merged mesh per set, hidden where built, on the merged geometry and the copy's skeleton.
    expect(shell.meshes).toHaveLength(3)
    const t = a.shellMerge!
    expect(t.sources).toHaveLength(3)
    expect(t.doubles.map((d) => d.length)).toEqual([1, 1, 1, 1, 1, 1, 1, 1])
    const merged = mergedMeshes(copy.rig.root)[0]
    for (const set of t.doubles) {
      for (const d of set) {
        expect([d.visible, d.geometry, (d as THREE.SkinnedMesh).skeleton, d.parent, d.userData.noOutline]).toEqual([false, merged.geometry, copy.skeletons[0], copy.rig.root, true])
      }
    }
    // Each set's doubles carry that set's own per-player material.
    expect(t.doubles.map((d) => d[0].material)).toEqual([shell.material, ...shell.event.passes.map((p) => p.material), shell.health.material, shell.fill.material, shell.transloc.material])

    frame(a, LIT)
    expect(copy.merge?.merged).toBe(true)
    // The energy set is lit: its merged double draws, the painted pieces' per-piece doubles stand
    // aside (the merge draws those surfaces), the see-through piece's keeps drawing.
    expect(shell.meshes.map((m) => m.visible)).toEqual([false, false, true])
    expect(t.doubles.map((d) => d[0].visible)).toEqual([true, false, false, false, false, false, false, false])
    // The events', health and translocator sets are unlit this frame: their doubles stay hidden.
    expect(shell.event.passes.every((p) => p.meshes.every((m) => !m.visible))).toBe(true)
    expect(shell.health.meshes.every((m) => !m.visible)).toBe(true)
    expect(shell.fill.meshes.every((m) => !m.visible)).toBe(true)
    expect(shell.transloc.meshes.every((m) => !m.visible)).toBe(true)
    // The per-piece set keeps its meshes: the samples' indices stay valid across the switch.
    expect(a.shell?.meshes.some((m) => m.geometry === merged.geometry)).toBe(false)
  })

  it('a fallen-back body shows the per-piece set and hides the merged set', () => {
    on(true)
    const a = makeAvatar(new THREE.Scene(), 'p', RED)
    const s = source()
    wearSpartan(a, s, dressFor(s))
    const copy = a.spartan as NonNullable<typeof a.spartan>
    const shell = a.shell as NonNullable<typeof a.shell>
    const t = a.shellMerge!
    // Camo: the pieces turn transparent, the merge falls back to them.
    frame(a, bodyFx({ equip: { camo: 1, overshield: 0, overshieldAge: -1 } }))
    expect(copy.merge?.merged).toBe(false)
    // The camo lights the energy shell: every per-piece double draws, the merged doubles hide.
    expect(shell.meshes.every((m) => m.visible)).toBe(true)
    expect(t.doubles.every((set) => set.every((d) => !d.visible))).toBe(true)
    // Back out of camo with the merge engaged again: the merged set takes over the painted pieces.
    frame(a, LIT)
    expect(copy.merge?.merged).toBe(true)
    expect(shell.meshes.map((m) => m.visible)).toEqual([false, false, true])
    expect(t.doubles[0][0].visible).toBe(true)
  })

  it('a merge rebuild moves the shell set to the new merged meshes', () => {
    on(true)
    const a = makeAvatar(new THREE.Scene(), 'p', RED)
    const s = source()
    wearSpartan(a, s, dressFor(s))
    const copy = a.spartan as NonNullable<typeof a.spartan>
    const shell = a.shell as NonNullable<typeof a.shell>
    const t = a.shellMerge!
    frame(a, LIT)
    expect(copy.merge?.merged).toBe(true)
    const old = copy.merge as SpartanMerge
    const oldDoubles = t.doubles.map((d) => d[0])
    // As `syncSpartanCvw` does on a team-override change: the merge is released (its geometry
    // disposed), the next frame builds a new one. The tracker follows in that frame, before any render.
    old.release()
    copy.merge = undefined
    frame(a, LIT)
    const rebuilt = copy.merge as SpartanMerge | undefined
    expect(rebuilt).toBeDefined()
    expect(rebuilt).not.toBe(old)
    expect(t.merge).toBe(rebuilt)
    expect(rebuilt?.merged).toBe(true)
    // The old doubles are off the scene; the new ones draw on the new merged meshes.
    const merged = mergedMeshes(copy.rig.root)
    expect(merged).toHaveLength(1)
    for (const d of oldDoubles) expect(d.parent).toBeNull()
    for (const set of t.doubles) for (const d of set) expect(d.geometry).toBe(merged[0].geometry)
    expect(t.doubles.map((d) => d[0].visible)).toEqual([true, false, false, false, false, false, false, false])
    // The per-piece set is untouched by the rebuild.
    expect(shell.meshes).toHaveLength(3)
    expect(shell.meshes.map((m) => m.visible)).toEqual([false, false, true])
  })
})

describe('the rigid accessories in the shell sets', () => {
  const PIECES = ['piece-chest', 'piece-leg', 'piece-belt', 'piece-kneepad']

  /** Every set's doubles and their per-player materials, in draw order. */
  function setsOf(shell: BodyShell): { meshes: THREE.Mesh[]; material: THREE.Material }[] {
    return [
      { meshes: shell.meshes, material: shell.material },
      ...shell.event.passes.map((p) => ({ meshes: p.meshes, material: p.material })),
      { meshes: shell.health.meshes, material: shell.health.material },
      { meshes: shell.fill.meshes, material: shell.fill.material },
      { meshes: shell.transloc.meshes, material: shell.transloc.material },
    ]
  }

  it('a dressed Spartan with a rigid piece and a skinned piece gets a shell double for both', () => {
    on(false)
    const a = makeAvatar(new THREE.Scene(), 'p', RED)
    const s = source()
    wearSpartan(a, s, rigidDressFor(s))
    const copy = a.spartan as NonNullable<typeof a.spartan>
    const shell = a.shell as NonNullable<typeof a.shell>
    // Each of the four pieces, skinned and rigid alike, carries a hidden double of every set.
    for (const name of PIECES) {
      const piece = copy.rig.root.getObjectByName(name) as THREE.Mesh
      expect(piece).toBeDefined()
      for (const set of setsOf(shell)) {
        const double = set.meshes.find((m) => m.geometry === piece.geometry)
        expect(double).toBeDefined()
        expect(double!.material).toBe(set.material)
        expect(double!.visible).toBe(false)
        expect(double!.castShadow).toBe(false)
        expect(double!.userData.noOutline).toBe(true)
      }
    }
    // A skinned piece's double is skinned, bound to the copy's skeleton; a rigid piece's is a plain
    // mesh under its own offset group: it follows its bone like the piece does.
    const chest = copy.rig.root.getObjectByName('piece-chest') as THREE.SkinnedMesh
    const belt = copy.rig.root.getObjectByName('piece-belt') as THREE.Mesh
    const chestDouble = shell.meshes.find((m) => m.geometry === chest.geometry) as THREE.SkinnedMesh
    const beltDouble = shell.meshes.find((m) => m.geometry === belt.geometry)!
    expect(chestDouble instanceof THREE.SkinnedMesh).toBe(true)
    expect(chestDouble.skeleton).toBe(copy.skeletons[0])
    expect(beltDouble instanceof THREE.SkinnedMesh).toBe(false)
    expect(beltDouble.parent).toBe(belt.parent)
    expect(beltDouble.position.toArray()).toEqual(belt.position.toArray())
    expect(beltDouble.quaternion.toArray()).toEqual(belt.quaternion.toArray())
    expect(beltDouble.scale.toArray()).toEqual(belt.scale.toArray())
  })

  it('the merge draws the rigid pieces too: their per-piece doubles stand aside while engaged, and back with a fallback', () => {
    on(true)
    const a = makeAvatar(new THREE.Scene(), 'p', RED)
    const s = source()
    wearSpartan(a, s, rigidDressFor(s))
    const copy = a.spartan as NonNullable<typeof a.spartan>
    const shell = a.shell as NonNullable<typeof a.shell>
    const t = a.shellMerge!
    // The belt merges with the skinned pieces; the cutout kneepad keeps its own draw. The tracker's
    // sources stay index-aligned with the sets (rigid pieces included).
    expect(copy.merge?.parts).toHaveLength(3)
    expect(t.sources).toHaveLength(4)
    expect(t.mappable.every(Boolean)).toBe(true)
    frame(a, LIT)
    expect(copy.merge?.merged).toBe(true)
    expect(t.doubles[0][0].visible).toBe(true)
    const vis = (name: string) => {
      const piece = copy.rig.root.getObjectByName(name) as THREE.Mesh
      return shell.meshes.find((m) => m.geometry === piece.geometry)!.visible
    }
    // Engaged: the merged double draws the belt's surface; the belt's per-piece double stands aside
    // with the skinned pieces'; the cutout kneepad's keeps drawing.
    expect(vis('piece-chest')).toBe(false)
    expect(vis('piece-leg')).toBe(false)
    expect(vis('piece-belt')).toBe(false)
    expect(vis('piece-kneepad')).toBe(true)
    // Camo: the merge falls back; every per-piece double, the rigid one included, draws.
    frame(a, bodyFx({ equip: { camo: 1, overshield: 0, overshieldAge: -1 } }))
    expect(copy.merge?.merged).toBe(false)
    expect(shell.meshes.every((m) => m.visible)).toBe(true)
    expect(t.doubles.every((set) => set.every((d) => !d.visible))).toBe(true)
  })

  it('a re-dress after the shell was made leaves no piece unshelled', () => {
    on(false)
    const a = makeAvatar(new THREE.Scene(), 'p', RED)
    const s = source()
    wearSpartan(a, s, rigidDressFor(s))
    const first = a.shell as NonNullable<typeof a.shell>
    const old = setsOf(first).flatMap((set) => set.meshes)
    // A second outfit arriving after the first's shell: the copy and the shell are remade with it.
    wearSpartan(a, s, rigidDressFor(s))
    for (const m of old) expect(m.parent).toBeNull()
    const copy = a.spartan as NonNullable<typeof a.spartan>
    const shell = a.shell as NonNullable<typeof a.shell>
    expect(shell).not.toBe(first)
    for (const name of PIECES) {
      const piece = copy.rig.root.getObjectByName(name) as THREE.Mesh
      expect(piece).toBeDefined()
      for (const set of setsOf(shell)) {
        const double = set.meshes.find((m) => m.geometry === piece.geometry)
        expect(double).toBeDefined()
        expect(double!.visible).toBe(false)
      }
    }
  })
})