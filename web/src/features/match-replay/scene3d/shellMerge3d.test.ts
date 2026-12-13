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
import type { BodyFxState } from './bodyShell3d'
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

function bodyFx(over: Partial<BodyFxState> = {}): BodyFxState {
  return {
    shield: { hit: 0, broke: 0, breakAge: -1, recharge: 0, rechargeAge: -1, value: 1 },
    equip: { camo: 0, overshield: 0, overshieldAge: -1 },
    phase: 0, ally: true, teamColor: new THREE.Color(0, 1, 0.3), outlineColor: new THREE.Color(0, 1, 0.3),
    overshieldColor: new THREE.Color(0.6, 1, 0.6), camoColor: new THREE.Color(1, 1, 1),
    shieldHit: null, impacts: [], shieldEvent: null,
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
    expect(t.doubles.map((d) => d.length)).toEqual([1, 1, 1, 1])
    const merged = mergedMeshes(copy.rig.root)[0]
    for (const set of t.doubles) {
      for (const d of set) {
        expect([d.visible, d.geometry, d.skeleton, d.parent, d.userData.noOutline]).toEqual([false, merged.geometry, copy.skeletons[0], copy.rig.root, true])
      }
    }
    // Each set's doubles carry that set's own per-player material.
    expect(t.doubles.map((d) => d[0].material)).toEqual([shell.material, shell.event.material, shell.health.material, shell.transloc.material])

    frame(a, LIT)
    expect(copy.merge?.merged).toBe(true)
    // The energy set is lit: its merged double draws, the painted pieces' per-piece doubles stand
    // aside (the merge draws those surfaces), the see-through piece's keeps drawing.
    expect(shell.meshes.map((m) => m.visible)).toEqual([false, false, true])
    expect(t.doubles.map((d) => d[0].visible)).toEqual([true, false, false, false])
    // The events', health and translocator sets are unlit this frame: their doubles stay hidden.
    expect(shell.event.meshes.every((m) => !m.visible)).toBe(true)
    expect(shell.health.meshes.every((m) => !m.visible)).toBe(true)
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
    expect(t.doubles.map((d) => d[0].visible)).toEqual([true, false, false, false])
    // The per-piece set is untouched by the rebuild.
    expect(shell.meshes).toHaveLength(3)
    expect(shell.meshes.map((m) => m.visible)).toEqual([false, false, true])
  })
})