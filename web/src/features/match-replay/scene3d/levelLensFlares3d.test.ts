// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { LevelLensFlares3d, parseLevelLensFlares, particleCastOccluded } from './levelLensFlares3d'

const curve = (v: number, color?: [number, number, number]) => ({ min: v, max: v, ...(color ? { color } : {}) })

// One lens flare entry as the sidecar serves it (internal/weapons/level_effects.go LevelLensFlare),
// trimmed to one reflection; shaped exactly like a pad glow flare (parsePadFlare reads both).
const servedFlare = {
  falloff: [1.134464, 1.3962634],
  farFade: [10, 20],
  nearFade: [0, 0],
  reflections: [
    { texture: 'fx-426b31d5.png', srgb: true, rotationOffset: 0, radius: curve(0.7), scaleX: curve(0.3), scaleY: curve(0.3), intensity: curve(10), color: curve(0, [0.1, 0.2, 0.3]) },
  ],
}

const served = {
  lensFlares: { '11223344': servedFlare, aabbccdd: { ...servedFlare, reflections: [] } },
  lensPlacements: [
    { lens: '11223344', position: [1, 2, 3], orientation: [0, 0, 0] },
    { lens: 'aabbccdd', position: [4, 5, 6], orientation: [0, 0, 0] }, // its flare has no drawable reflection
    { lens: 'deadbeef', position: [7, 8, 9], orientation: [0, 0, 0] }, // no matching lensFlares entry
  ],
}

describe('parseLevelLensFlares', () => {
  it('keeps only placements whose lens decoded to a drawable flare', () => {
    const data = parseLevelLensFlares(served)!
    expect([...data.flares.keys()]).toEqual(['11223344'])
    expect(data.placements).toEqual([{ lens: '11223344', position: [1, 2, 3], forward: [1, 0, -0] }])
  })
  it('is null without the fields or any drawable placement', () => {
    expect(parseLevelLensFlares({})).toBeNull()
    expect(parseLevelLensFlares({ lensFlares: {}, lensPlacements: [] })).toBeNull()
    expect(parseLevelLensFlares({ lensFlares: { aabbccdd: { ...servedFlare, reflections: [] } }, lensPlacements: [{ lens: 'aabbccdd', position: [0, 0, 0] }] })).toBeNull()
  })
})

describe('particleCastOccluded', () => {
  it('casts up to the target less float slack only (no margin), and is blocked when it hits', () => {
    const eye = new THREE.Vector3(0, 0, 0)
    const target = new THREE.Vector3(10, 0, 0)
    const clear = particleCastOccluded(() => null, eye)
    expect(clear(target)).toBe(false)
    let asked = 0
    const blocked = particleCastOccluded((_, __, length) => ((asked = length), { point: new THREE.Vector3() }), eye)
    expect(blocked(target)).toBe(true)
    expect(asked).toBeGreaterThan(9.99)
  })
  it('never occludes a target at the eye', () => {
    const eye = new THREE.Vector3(0, 0, 0)
    const occluded = particleCastOccluded(() => ({ point: new THREE.Vector3() }), eye)
    expect(occluded(new THREE.Vector3(1e-4, 0, 0))).toBe(false)
  })
})

describe('LevelLensFlares3d', () => {
  // The placement's position [1, 2, 3] (Halo axes) is toThree'd to the scene's (1, 3, -2), and its
  // orientation [0, 0, 0] points its marker forward along Halo +X (the scene's +X). The camera
  // stands 5 units out along that axis, looking back at it (the marker axis against the direction
  // to the viewer: 0 rad; distance 5, well inside the served flare's farFade [10, 20] and falloff
  // [1.134, 1.396] rad).
  const source = new THREE.Vector3(1, 3, -2)
  const cameraPosition = source.clone().add(new THREE.Vector3(5, 0, 0))
  const cameraForward = new THREE.Vector3(-1, 0, 0)
  const markerForward = new THREE.Vector3(1, 0, 0)

  it('places a built flare at its placement, converted to the scene axes, and weighs it visible when clear', () => {
    const data = parseLevelLensFlares(served)!
    const flares = new LevelLensFlares3d(new THREE.Group(), 'base')
    flares.build(data)
    const identity = new THREE.Matrix4()
    flares.update(identity, identity, cameraPosition, cameraForward, () => false)
    const sprites = (flares as unknown as { drawn: { sprite: THREE.Sprite }[] }).drawn
    expect(sprites).toHaveLength(1)
    expect(sprites[0].sprite.visible).toBe(true)
  })
  it('fades by the marker axis against the direction to the viewer, not by the view axis', () => {
    const data = parseLevelLensFlares(served)!
    const flares = new LevelLensFlares3d(new THREE.Group(), 'base')
    flares.build(data)
    const identity = new THREE.Matrix4()
    const sprites = (flares as unknown as { drawn: { sprite: THREE.Sprite }[] }).drawn
    // Looking straight at the source from 90 degrees off its marker axis: past the 80-degree cutoff.
    flares.update(identity, identity, source.clone().add(new THREE.Vector3(0, 0, 5)), new THREE.Vector3(0, 0, -1), () => false)
    expect(sprites[0].sprite.visible).toBe(false)
    // On the marker axis but with the source 60 degrees off the view axis: still drawn.
    const forward = new THREE.Vector3(-Math.cos(Math.PI / 3), Math.sin(Math.PI / 3), 0)
    flares.update(identity, identity, cameraPosition, forward, () => false)
    expect(sprites[0].sprite.visible).toBe(true)
  })
  it('drops the whole flare when its occlusion reflection has no intensity, and draws nothing behind the eye', () => {
    const occlusion = { reflection: 0, reflectionRadius: 0.7, innerRadius: 0.1, pixels: [4, 100000], offset: 0, direction: 0, reflectionScale: [0.3, 0.3] }
    const doc = (intensity: number) => ({ ...served, lensFlares: { '11223344': { ...servedFlare, occlusion: { ...occlusion, reflectionIntensity: intensity } } } })
    const identity = new THREE.Matrix4()
    const lit = new LevelLensFlares3d(new THREE.Group(), 'base')
    lit.build(parseLevelLensFlares(doc(10))!)
    lit.update(identity, identity, cameraPosition, cameraForward, () => false)
    expect((lit as unknown as { drawn: { sprite: THREE.Sprite }[] }).drawn[0].sprite.visible).toBe(true)
    lit.update(identity, identity, cameraPosition, new THREE.Vector3(1, 0, 0), () => false)
    expect((lit as unknown as { drawn: { sprite: THREE.Sprite }[] }).drawn[0].sprite.visible).toBe(false)
    const dark = new LevelLensFlares3d(new THREE.Group(), 'base')
    dark.build(parseLevelLensFlares(doc(0))!)
    dark.update(identity, identity, cameraPosition, cameraForward, () => false)
    expect((dark as unknown as { drawn: { sprite: THREE.Sprite }[] }).drawn[0].sprite.visible).toBe(false)
  })
  it('hides the flare once occluded', () => {
    const data = parseLevelLensFlares(served)!
    const flares = new LevelLensFlares3d(new THREE.Group(), 'base')
    flares.build(data)
    const identity = new THREE.Matrix4()
    flares.update(identity, identity, cameraPosition, cameraForward, () => true)
    const sprites = (flares as unknown as { drawn: { sprite: THREE.Sprite }[] }).drawn
    expect(sprites[0].sprite.visible).toBe(false)
  })
  it('a moving source draws only in frames it is placed, where it is placed, and retests occlusion when it moves', () => {
    const flares = new LevelLensFlares3d(new THREE.Group(), 'base', '', false)
    const flare = parseLevelLensFlares(served)!.flares.get('11223344')!
    flares.buildMoving('p1:gadget:0:0', flare)
    flares.buildMoving('p1:gadget:0:0', flare) // built once
    expect(flares.movingCount).toBe(1)
    const identity = new THREE.Matrix4()
    const sprites = (flares as unknown as { drawn: { sprite: THREE.Sprite }[] }).drawn
    expect(sprites).toHaveLength(1)
    // Not placed: hidden.
    flares.update(identity, identity, cameraPosition, cameraForward, () => false)
    expect(sprites[0].sprite.visible).toBe(false)
    // Placed: drawn at its source (toward the camera by its radius), clear.
    let tests = 0
    expect(flares.place('p1:gadget:0:0', source, identity, markerForward)).toBe(true)
    flares.update(identity, identity, cameraPosition, cameraForward, () => (tests++, false))
    expect(sprites[0].sprite.visible).toBe(true)
    expect(sprites[0].sprite.position.y).toBeCloseTo(3)
    expect(sprites[0].sprite.position.z).toBeCloseTo(-2)
    const tested = tests
    // The next frame without a place: hidden again.
    flares.update(identity, identity, cameraPosition, cameraForward, () => false)
    expect(sprites[0].sprite.visible).toBe(false)
    // Moved far behind a wall with a still eye: the occlusion is tested again, not the last answer,
    // and the three-frame average lets the flare go over the next frames (2/3, 1/3, then 0).
    const moved = source.clone().add(new THREE.Vector3(0, 2, 0))
    flares.place('p1:gadget:0:0', moved, identity, markerForward)
    flares.update(identity, identity, cameraPosition, cameraForward, () => (tests++, true))
    expect(tests).toBeGreaterThan(tested)
    expect(sprites[0].sprite.visible).toBe(true)
    for (let i = 0; i < 2; i++) {
      flares.place('p1:gadget:0:0', moved, identity, markerForward)
      flares.update(identity, identity, cameraPosition, cameraForward, () => true)
    }
    expect(sprites[0].sprite.visible).toBe(false)
    // Turned away (its marker forward opposite the viewer): hidden by the angle fade.
    flares.place('p1:gadget:0:0', source, identity, markerForward.clone().negate())
    flares.update(identity, identity, cameraPosition, cameraForward, () => false)
    expect(sprites[0].sprite.visible).toBe(false)
    expect(flares.place('unknown', source, identity)).toBe(false)
  })
})
