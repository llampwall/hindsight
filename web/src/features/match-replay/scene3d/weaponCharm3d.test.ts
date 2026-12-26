// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { shadowDepthOfKind } from './bodyShadow3d'
import { CHARM_NAME, hangCharm, parseCharmIndex, WeaponCharms } from './weaponCharm3d'

// War Hero (ocad 42cdacc0 -> bloc c19bbd36) on the BR75, as TestCharmsFromGame reads it; the
// marker frame here is a test value.
const BR = '2c4fa4d3'
const FRAME = { p: [0.1, 0.02, -0.03] as [number, number, number], q: [0, 0, 0.7071067811865476, 0.7071067811865476] as [number, number, number, number] }
const index = { charms: { models: { '42cdacc0': 'attach-c19bbd36', bad: 'attach-1' }, markers: { [BR]: FRAME, broken: { p: [1, 2] } } } }

function charmModel(): THREE.Object3D {
  const g = new THREE.Group()
  g.add(new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.01, 0.01), new THREE.MeshBasicMaterial()))
  return g
}

describe('parseCharmIndex', () => {
  it('keeps the well-formed models and marker frames', () => {
    expect(parseCharmIndex(index)).toEqual({ models: { '42cdacc0': 'attach-c19bbd36' }, markers: { [BR]: FRAME }, collision: {} })
  })
  it('keeps a well-formed collision entry and drops a malformed one', () => {
    const c = { hullNode: 0, hullRadius: 0.0072589, planes: [[0.7148, -0.6993, -0.0011, 0.012], [1, 2]], sphereNode: 2, sphereCenter: [-0.0026, -0.0086, -0.0002], sphereRadius: 0.008, pair: true }
    const got = parseCharmIndex({ charms: { ...index.charms, collision: { 'attach-c19bbd36': c, 'attach-00000001': { planes: [] }, bad: c } } })
    expect(Object.keys(got!.collision)).toEqual(['attach-c19bbd36'])
    expect(got!.collision['attach-c19bbd36']).toEqual({ ...c, planes: [[0.7148, -0.6993, -0.0011, 0.012]] })
  })
  it('answers null for an index without the field', () => {
    expect(parseCharmIndex({ schema: 99 })).toBeNull()
  })
})

describe('WeaponCharms', () => {
  const model = charmModel()
  const loaded = async (key: string) => (key === 'attach-c19bbd36' ? model : null)
  const equipped: Record<string, Record<string, string>> = { withCharm: { [BR]: '42cdacc0' }, without: {} }
  const charmKeyOf = (xuid: string, key: string) => equipped[xuid]?.[key] ?? null

  it('hangs a player\'s charm at the weapon\'s charm marker, and none on a player without one', async () => {
    const scene = new THREE.Scene()
    const charms = new WeaponCharms('/lib', loaded, charmKeyOf, async () => index)
    const copies = await charms.prepare(['42cdacc0', '42cdacc0'], scene)
    // Made at load: one hidden copy per charm, in the scene for the warm-up.
    expect(copies).toHaveLength(1)
    expect(copies[0].visible).toBe(false)
    expect(scene.children).toContain(copies[0])

    const held = new THREE.Group()
    hangCharm(held, charms.charmFor('withCharm', BR))
    const hung = held.children.filter((c) => c.name === CHARM_NAME)
    expect(hung).toHaveLength(1)
    expect(hung[0].position.toArray()).toEqual(FRAME.p)
    expect(hung[0].quaternion.toArray()).toEqual(FRAME.q)
    expect(hung[0].scale.toArray()).toEqual([1, 1, 1])
    // A clone sharing the prepared source's (compiled) materials.
    expect((hung[0].children[0] as THREE.Mesh).material).toBe((model.children[0] as THREE.Mesh).material)
    // Hanging the same charm again re-clones nothing.
    hangCharm(held, charms.charmFor('withCharm', BR))
    expect(held.children.filter((c) => c.name === CHARM_NAME)).toEqual(hung)

    const other = new THREE.Group()
    expect(charms.charmFor('without', BR)).toBeNull()
    hangCharm(other, charms.charmFor('without', BR))
    expect(other.children).toHaveLength(0)
    // A weapon without a charm marker hangs nothing.
    expect(charms.charmFor('withCharm', 'deadbeef')).toBeNull()
    // Taking the charm off.
    hangCharm(held, null)
    expect(held.children).toHaveLength(0)
    charms.dispose()
    expect(scene.children).toHaveLength(0)
  })

  it('gives a hung charm\'s skinned casters the shadow material of their kind', () => {
    const source = new THREE.Group()
    const bone = new THREE.Bone()
    const skinned = new THREE.SkinnedMesh(new THREE.BoxGeometry(0.01, 0.01, 0.01), new THREE.MeshStandardMaterial())
    skinned.add(bone)
    skinned.bind(new THREE.Skeleton([bone]))
    const plain = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.01, 0.01), new THREE.MeshStandardMaterial())
    skinned.castShadow = plain.castShadow = true
    source.add(skinned, plain)
    const held = new THREE.Group()
    hangCharm(held, { key: '42cdacc0', model: source, frame: FRAME })
    const [a, b] = held.children[0].children
    // Three keeps one depth material for every caster without one, and one program per material: a skinned
    // caster among plain ones made it look its program up again at each, 100 microseconds a draw.
    expect(a.customDepthMaterial).toBe(shadowDepthOfKind('skinned'))
    expect(b.customDepthMaterial).toBeUndefined()
  })

  it('hangs nothing for a charm whose model was not prepared', async () => {
    const charms = new WeaponCharms('/lib', loaded, charmKeyOf, async () => index)
    await charms.prepare([], new THREE.Scene())
    expect(charms.charmFor('withCharm', BR)).toBeNull()
  })
})
