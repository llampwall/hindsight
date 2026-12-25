// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { activeEvents, equipmentPadSources, fadeIn, rowExists, fadeOut, flareWeight, OCCLUSION_EVERY, occlusionBoxRadius, occlusionVisible, PadGlow3d, parsePadFlare, parsePadGlow, parsePadGlows, parseWeaponPadGlows, padGlowsOn, type PadFlare, PAD_FLARE_FORWARD, padFlareAngleFade, PAD_FLARES, padLightAt, parsePadLights, weaponPadGlowKindOf } from './padGlow3d'
import type { FlashLights } from './flash3d'
import { sightBlockOf, type SightCast } from './cameraSight3d'
import { acceleratedRaycast, computeBoundsTree } from 'three-mesh-bvh'

const curve = (v: number, color?: [number, number, number]) => ({ min: v, max: v, ...(color ? { color } : {}) })

const GRENADE_DISPENSER_TYPE = 0xadeee6d8
const EQUIPMENT_PAD_TYPE = 0xe42158df
const BLUE_GLOW = 0x1c491e84

// The pad's first lens flare (c2f90227) as the library serves it, trimmed to one reflection.
const served = {
  pad_glow: {
    forgeType: 'e42158df',
    effect: 'cf098056',
    looping: true,
    parallel: false,
    events: [{ delay: [0.5, 0.5], duration: [0.5, 0.5], lights: [], flares: [
      {
        lens: 'c2f90227',
        falloff: [1.134464, 1.3962634],
        farFade: [10, 20],
        nearFade: [0, 0],
        reflections: [
          { texture: 'fx-426b31d5.png', srgb: true, rotationOffset: 90, radius: curve(0.7), scaleX: curve(0.3), scaleY: curve(0.3), intensity: curve(10), color: curve(0, [0.0065120906, 0.39157248, 0.5647115]) },
          { texture: 'fx-x.png', srgb: true, rotationOffset: 0, radius: curve(0.1), scaleX: curve(1), scaleY: curve(1), intensity: curve(1), color: curve(0) },
        ],
      },
    ] }, { delay: [0, 0], duration: [1, 1], lights: [], flares: [] }],
  },
}

describe('the lens occlusion box', () => {
  // c2f90227's OCCLUSION block (libtool tag): reflection 1, inner radius scale 0.1, 4 to 100000 pixels.
  const flare = parsePadFlare({ ...served.pad_glow.events[0].flares[0], occlusion: { reflection: 1, reflectionRadius: 0.1, innerRadius: 0.1, pixels: [4, 100000], offset: 0, direction: 0 } })!
  it('parses the served box, and none from an older build', () => {
    expect(flare.occlusion).toEqual({ reflectionRadius: 0.1, innerRadius: 0.1, pixels: [4, 100000], offset: 0, direction: 0 })
    // Library 147 / map build 158 add the occlusion reflection's intensity and scales and the falloff function.
    const full = parsePadFlare({ ...served.pad_glow.events[0].flares[0], occlusion: { reflectionRadius: 0.1, innerRadius: 0.1, pixels: [4, 100000], reflectionIntensity: 1.5, reflectionScale: [1, 1], falloffFunction: 0 } })!
    expect(full.occlusion).toMatchObject({ reflectionIntensity: 1.5, reflectionScale: [1, 1], falloffFunction: 0 })
    expect(parsePadFlare(served.pad_glow.events[0].flares[0])!.occlusion).toBeNull()
  })
  it('is the reflection radius times the inner radius scale, grown to the min pixels far away', () => {
    // At 1 u with a 90 degree view, 1080 px span 2 u: 0.01 u is 10.8 px across, above the 4 px floor.
    expect(occlusionBoxRadius(flare, 1, 90)).toBeCloseTo(0.01)
    // At 10 u it is 1.08 px across: grown to 4 px (0.01 x 4 / 1.08).
    expect(occlusionBoxRadius(flare, 10, 90)).toBeCloseTo(0.01 * (4 / 1.08))
  })
  it('counts the share of the box the map does not hide', () => {
    const eye = new THREE.Vector3(0, 0, 10)
    const source = new THREE.Vector3(0, 0, 0)
    expect(occlusionVisible(() => false, eye, source, 0.1)).toBe(1)
    expect(occlusionVisible(() => true, eye, source, 0.1)).toBe(0)
    // A floor at y = 0 cutting the lower rim point and nothing else: 4 of 5 points seen.
    expect(occlusionVisible((p) => p.y < -1e-6, eye, source, 0.1)).toBeCloseTo(0.8)
  })
})

describe('parsePadGlows', () => {
  it('keys each served glow by its effect id and skips an entry without one', () => {
    const glows = parsePadGlows({ pad_glows: [served.pad_glow, { ...served.pad_glow, forgeType: 'adeee6d8', effect: '1c491e84' }, { ...served.pad_glow, effect: undefined }] })!
    expect([...glows.keys()]).toEqual([0xcf098056, BLUE_GLOW])
    expect(glows.get(BLUE_GLOW)!.events).toHaveLength(2)
  })
  it('is null without the field or a readable entry', () => {
    expect(parsePadGlows({})).toBeNull()
    expect(parsePadGlows({ pad_glows: [] })).toBeNull()
    expect(parsePadGlows({ pad_glow: served.pad_glow })).toBeNull()
  })
})

describe('parsePadGlow', () => {
  it('reads the served events and flares and drops a reflection without a color', () => {
    const g = parsePadGlow(served.pad_glow)!
    expect(g).toMatchObject({ looping: true, parallel: false })
    expect(g.events).toHaveLength(2)
    expect(g.events[0].flares[0].reflections).toHaveLength(1)
    expect(g.events[0].flares[0].reflections[0]).toMatchObject({ texture: 'fx-426b31d5.png', srgb: true, rotationOffset: 90 })
  })
  it('plays the pad events in turn, looped every 2 s', () => {
    const g = parsePadGlow(served.pad_glow)!
    expect(activeEvents(g, 0.25)).toEqual([false, false]) // event 0's delay
    expect(activeEvents(g, 0.75)).toEqual([true, false])
    expect(activeEvents(g, 1.5)).toEqual([false, true])
    expect(activeEvents(g, 2.75)).toEqual([true, false])
  })
  it('is null without events', () => {
    expect(parsePadGlow({})).toBeNull()
    expect(parsePadGlow(null)).toBeNull()
  })
})

describe('fades', () => {
  it('fades out linearly between its bounds', () => {
    expect(fadeOut(5, 10, 20)).toBe(1)
    expect(fadeOut(15, 10, 20)).toBeCloseTo(0.5)
    expect(fadeOut(25, 10, 20)).toBe(0)
  })
  it('fades in linearly, and an empty range does not fade', () => {
    expect(fadeIn(0.5, 0, 1)).toBeCloseTo(0.5)
    expect(fadeIn(3, 0, 0)).toBe(1)
    expect(fadeOut(3, 0, 0)).toBe(1)
  })
  it('weighs a flare by distance and its angle fade', () => {
    const f = parsePadGlow(served.pad_glow)!.events[0].flares[0] as PadFlare
    expect(flareWeight(f, 5, 1)).toBe(1)
    expect(flareWeight(f, 15, 1)).toBeCloseTo(0.5)
    expect(flareWeight(f, 5, 0)).toBe(0)
  })
})

describe('padFlareAngleFade', () => {
  const f = parsePadGlow(served.pad_glow)!.events[0].flares[0] as PadFlare // falloff 65, cutoff 80 degrees
  const source = new THREE.Vector3(2, 1, -3)
  it('fades by the marker forward against the direction to the viewer, whatever way the camera looks', () => {
    const camera = new THREE.PerspectiveCamera()
    const forward = new THREE.Vector3(1, 0, 0)
    const facing = source.clone().addScaledVector(forward, 5) // in front of the marker
    const behind = source.clone().addScaledVector(forward, -5) // behind it
    for (const look of [source, new THREE.Vector3(100, 0, 0), new THREE.Vector3(-100, 50, 0)]) {
      camera.position.copy(facing)
      camera.lookAt(look)
      expect(padFlareAngleFade(f, forward, source, camera.position)).toBe(1)
      camera.position.copy(behind)
      camera.lookAt(look)
      expect(padFlareAngleFade(f, forward, source, camera.position)).toBe(0)
    }
  })
  it('is linear between the falloff and cutoff angles, and 1 with the eye at the source', () => {
    const forward = new THREE.Vector3(0, 1, 0)
    const mid = (1.134464 + 1.3962634) / 2
    const eye = source.clone().add(new THREE.Vector3(Math.sin(mid), Math.cos(mid), 0).multiplyScalar(4))
    expect(padFlareAngleFade(f, forward, source, eye)).toBeCloseTo(0.5)
    expect(padFlareAngleFade(f, forward, source, source.clone())).toBe(1)
  })
  it('takes the pad marker forward as world up: a pad seen from above is full, from below faded', () => {
    expect(PAD_FLARE_FORWARD.toArray()).toEqual([0, 1, 0])
    expect(padFlareAngleFade(f, PAD_FLARE_FORWARD, source, source.clone().add(new THREE.Vector3(0.5, 4, 0)))).toBe(1)
    expect(padFlareAngleFade(f, PAD_FLARE_FORWARD, source, source.clone().add(new THREE.Vector3(0.5, -4, 0)))).toBe(0)
  })
})

describe('equipmentPadSources', () => {
  it('places each resolved non-PowerUp pad at its object box top center, by the glow its row names', () => {
    const objects = [
      { type: EQUIPMENT_PAD_TYPE | 0, min: [1, 2, 3], max: [3, 6, 4] },
      { type: GRENADE_DISPENSER_TYPE | 0, min: [2.93, 5.01, 2.2], max: [3.27, 5.32, 2.25] },
      { type: 0x12345678, min: [0, 0, 0], max: [1, 1, 1] },
    ]
    const rows = [
      { forgeType: 'e42158df', x: 2, y: 4, z: 3, class: 'Equipment', glow: '1c491e84', inFilm: true },
      { forgeType: 'adeee6d8', x: 3.1, y: 5.2, z: 2.2, class: 'Grenade', glow: '1c491e84', inFilm: true },
      // Type Any: no class, still the blue glow; no object of its type: at the row's origin.
      { forgeType: 'aedf9cf0', x: 7, y: 8, z: 9, class: '', glow: '1c491e84', inFilm: true },
      // Placed in the map but no film pad there (Live Fire #96 on 19628ee2): not spawned, no glow.
      { forgeType: 'aedf9cf0', x: 14.76, y: 22.26, z: 0.4, class: '', glow: '1c491e84', inFilm: false },
      // PowerUp: drawn on its spawner while its item is up, not here.
      { forgeType: '5e86d110', x: 0, y: 0, z: 0, class: 'PowerUp', glow: '59cedc82', inFilm: true },
    ]
    const s = equipmentPadSources(rows, objects)
    expect([...s.keys()]).toEqual([BLUE_GLOW])
    const blue = s.get(BLUE_GLOW)!
    expect(blue).toHaveLength(3)
    expect(blue[0].toArray()).toEqual([2, 4, -4])
    expect(blue[2].toArray()).toEqual([7, 9, -8])
  })
  it('draws a row only when the film has a pad at it (rowExists)', () => {
    const row = { forgeType: 'aedf9cf0', x: 1, y: 2, z: 3, class: 'Equipment', glow: '1c491e84' }
    expect(rowExists({ ...row, inFilm: true })).toBe(true)
    expect(rowExists({ ...row, inFilm: false })).toBe(false)
    expect(rowExists(row)).toBe(false)
    expect(equipmentPadSources([{ ...row, inFilm: false }], [])).toEqual(new Map())
  })
  it('does not occlude by the pad own shell when the source is at the pad top', () => {
    // The pad's shell (a closed box, its bottom at the pad base) is NOT in the sight test's
    // surfaces: the skinned Forge props stay out of the ray index (`mapModel.ts` `pickables`),
    // so a source exactly at the pad top is not hidden by the pad itself. A real wall between
    // the camera and the pad still occludes.
    const box = new THREE.BoxGeometry(2.2, 1.4, 2.2).translate(0, 0.7, 0)
    const shell = new THREE.Mesh(box)
    shell.raycast = acceleratedRaycast
    box.computeBoundsTree = computeBoundsTree
    box.computeBoundsTree()
    const wall = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 0.5).translate(0, 1, 0))
    wall.raycast = acceleratedRaycast
    wall.geometry.computeBoundsTree = computeBoundsTree
    wall.geometry.computeBoundsTree()
    const cast = (surfaces: THREE.Mesh[]): SightCast => {
      const rc = new THREE.Raycaster()
      rc.firstHitOnly = true
      return (o, d, near, far) => {
        rc.near = near
        rc.far = far
        rc.set(new THREE.Vector3(o[0], o[1], o[2]), new THREE.Vector3(d[0], d[1], d[2]))
        const hits = rc.intersectObjects(surfaces, false)
        return hits.length > 0 ? hits[0].distance : null
      }
    }
    const cam: [number, number, number] = [0, 3, 12]
    const target: [number, number, number] = [0, 1.4, 0]
    const forward = new THREE.Vector3(0, 1.4, 0).sub(new THREE.Vector3(0, 3, 12)).normalize().toArray() as [number, number, number]
    // The sight test's surfaces (after the fix) do NOT include the shell: the source at the
    // pad top is not hidden by the pad itself.
    expect(sightBlockOf(cam, target, 0.02, forward, cast([]))).toBeNull()
    // A real wall between the camera and the pad still occludes.
    expect(sightBlockOf(cam, target, 0.02, forward, cast([wall]))).not.toBeNull()
  })
})

describe('the weapon pad glow', () => {
  it('draws no lens flare at the pad (the ball at its foot): its effect fd507a55 shows the cones only', async () => {
    expect(PAD_FLARES).toBe(false)
    const { forgeType: _, ...entry } = served.pad_glow
    const glow = new PadGlow3d(new THREE.Scene(), 'base', async () => ({ pad_glows: [{ ...entry, weaponPad: 'power', effect: 'fd507a55' }] }))
    // The served entry has flares and no volumes: nothing is left to draw.
    expect(await glow.prepareWeaponPads([{ source: new THREE.Vector3(1, 0, 2), power: true }])).toBeNull()
    const sprites: THREE.Sprite[] = []
    glow.root.traverse((o) => { if (o instanceof THREE.Sprite) sprites.push(o) })
    expect(sprites).toHaveLength(0)
  })

  it('draws no lens flare on a grenade dispenser either: its effect 1c491e84 shows the cones only (no starburst)', async () => {
    const entry = { ...served.pad_glow, forgeType: 'adeee6d8', effect: '1c491e84' }
    const glow = new PadGlow3d(new THREE.Scene(), 'base', async () => ({ pad_glows: [entry] }))
    glow.setEquipmentPads([{ forgeType: 'adeee6d8', x: 3.1, y: 5.2, z: 2.2, class: 'Grenade', glow: '1c491e84', inFilm: true }])
    glow.setObjects([{ type: GRENADE_DISPENSER_TYPE | 0, min: [2.93, 5.01, 2.2], max: [3.27, 5.32, 2.25] }])
    // The served entry has flares and no volumes: nothing is left to draw.
    expect(await glow.prepare()).toBeNull()
    const sprites: THREE.Sprite[] = []
    glow.root.traverse((o) => { if (o instanceof THREE.Sprite) sprites.push(o) })
    expect(sprites).toHaveLength(0)
  })
  it('reads the power-up pad glow (schema 103) beside the weapon pad two', () => {
    const { forgeType: _, ...entry } = served.pad_glow
    const glows = parseWeaponPadGlows({ pad_glows: [{ ...entry, weaponPad: 'powerup', effect: '59cedc82' }] })
    expect(glows?.powerup).not.toBeNull()
    expect(glows?.power).toBeNull()
    expect(glows?.other).toBeNull()
    // A 102 library serves none: no glow at all.
    expect(parseWeaponPadGlows({ pad_glows: [{ ...entry, forgeType: 'e42158df' }] })).toBeNull()
  })

  it('draws the power-up glow on PowerUp-class pads only, the tier glow on power weapon pads', () => {
    expect(padGlowsOn({ slot: 'powerup', family: 'powerup', equipClass: 'PowerUp' })).toBe(true)
    expect(padGlowsOn({ slot: 'equipment', family: 'powerup', equipClass: 'PowerUp' })).toBe(true)
    // A power-up spawner whose pad resolves to another class, or to none: no gold glow.
    expect(padGlowsOn({ slot: 'powerup', family: 'powerup', equipClass: 'Equipment' })).toBe(false)
    expect(padGlowsOn({ slot: 'powerup', family: 'powerup' })).toBe(false)
    expect(padGlowsOn({ slot: 'power', family: 'power' })).toBe(true)
    expect(padGlowsOn({ slot: 'power', family: 'classic' })).toBe(true)
    expect(padGlowsOn({ slot: 'power', family: 'powerup' })).toBe(false)
    expect(padGlowsOn({ slot: 'equipment', family: 'powerup' })).toBe(false)
    expect(padGlowsOn({ slot: null, family: 'power' })).toBe(false)
    const source = new THREE.Vector3()
    expect(weaponPadGlowKindOf({ source, power: true, powerup: true })).toBe('powerup')
    expect(weaponPadGlowKindOf({ source, power: true })).toBe('power')
    expect(weaponPadGlowKindOf({ source, power: false })).toBe('other')
  })
})

describe('the flare occlusion tests', () => {
  it('tests a source on its staggered frame or after a camera jump, and holds the answer between', () => {
    const glow = new PadGlow3d(new THREE.Scene(), 'base', async () => null)
    const g = glow as unknown as { sources: THREE.Vector3[]; tick: number; visibleNow: (s: THREE.Vector3, eye: THREE.Vector3, o: (t: THREE.Vector3) => boolean, radius: number) => number }
    const a = new THREE.Vector3(1, 0, 0)
    g.sources = [a]
    let casts = 0
    let blocked = true
    const occluded = () => { casts++; return blocked }
    const eye = new THREE.Vector3()
    const answers: number[] = []
    for (let f = 0; f < 2 * OCCLUSION_EVERY; f++) {
      g.tick++
      eye.x += 0.01 // a moving eye, under the jump distance
      if (f === 1) blocked = false
      answers.push(g.visibleNow(a, eye, occluded, 0))
    }
    // Ticks 1 to 6, slot 0: the first frame tests (no answer yet), then ticks 3 and 6.
    expect(OCCLUSION_EVERY).toBe(3)
    expect(casts).toBe(3)
    expect(answers[0]).toBe(0)
    expect(answers.at(-1)).toBe(1)
    // A camera jump tests at once.
    const before = casts
    g.tick++
    g.visibleNow(a, new THREE.Vector3(5, 0, 0), occluded, 0)
    expect(casts).toBe(before + 1)
  })

  it('never tests again from an eye that has not moved', () => {
    const glow = new PadGlow3d(new THREE.Scene(), 'base', async () => null)
    const g = glow as unknown as { sources: THREE.Vector3[]; tick: number; visibleNow: (s: THREE.Vector3, eye: THREE.Vector3, o: (t: THREE.Vector3) => boolean, radius: number) => number }
    const a = new THREE.Vector3(1, 0, 0)
    g.sources = [a]
    let casts = 0
    const occluded = () => { casts++; return true }
    const eye = new THREE.Vector3(2, 0, 0)
    for (let f = 0; f < 4 * OCCLUSION_EVERY; f++) {
      g.tick++
      expect(g.visibleNow(a, eye, occluded, 0)).toBe(0)
    }
    expect(casts).toBe(1)
  })
})

describe('weapon pad cheap lights', () => {
  const fn = (min: number, max: number) => ({ input: 0, function: { input: 0, rangeInput: 0, type: 0, min, max } })
  // b24d2ea2's first light (gldf 92275534) as schema 158 serves it, the intensity held at 0.45 (its
  // periodic 0.4 to 0.5), radius 1, camera fade 15 to 25, 0.25 along the effect frame's +X.
  const light = {
    light: '92275534', event: 0, start: 0, delay: [0, 0], duration: [1, 1], camera: 0, offset: [0.25, 0, 0], flags: 0, override: 0,
    color: { ...fn(0, 0), colors: [[0.2, 0.6, 0.7]] }, intensity: fn(0.45, 0.45), radius: fn(1, 1), cameraFade: [15, 25],
  }
  const entry = { weaponPad: 'other', effect: 'b24d2ea2', looping: true, parallel: false, events: [{ delay: [0, 0], duration: [1, 1], flares: [], volumes: [] }], shotLights: [light] }

  it('parses the served lights and keeps a glow that has only lights', () => {
    const g = parsePadGlow(entry)
    expect(g?.lights).toHaveLength(1)
    expect(g?.lights?.[0].cameraFade).toEqual([15, 25])
    expect(parsePadLights([{ event: 0 }])).toEqual([])
  })

  it('adds each shown pad\'s light to the pool at its offset up from the pad, faded by camera distance', async () => {
    const glow = new PadGlow3d(new THREE.Scene(), 'base', async () => ({ pad_glows: [entry] }))
    await glow.prepareWeaponPads([{ source: new THREE.Vector3(1, 0, 2), power: false }])
    const added: { at: THREE.Vector3; intensity: number; radius: number }[] = []
    const pool = { add: (at: THREE.Vector3, _c: THREE.Color, intensity: number, radius: number) => { added.push({ at: at.clone(), intensity, radius }) } } as unknown as FlashLights
    // Not spawned: no light.
    expect(glow.addLights(pool, new THREE.Vector3(1, 2, 2), 0.5)).toBe(0)
    glow.setWeaponPadsShown([true])
    expect(glow.addLights(pool, new THREE.Vector3(1, 2, 2), 0.5)).toBe(1)
    expect(added[0].at.toArray()).toEqual([1, 0.25, 2])
    expect(added[0].intensity).toBeCloseTo(Math.PI * 0.45)
    expect(added[0].radius).toBe(1)
    // Halfway through the 15 to 25 fade: half the light; past it, none.
    added.length = 0
    glow.addLights(pool, new THREE.Vector3(1, 20.25, 2), 0.5)
    expect(added[0].intensity).toBeCloseTo(Math.PI * 0.45 * 0.5)
    expect(glow.addLights(pool, new THREE.Vector3(1, 30, 2), 0.5)).toBe(0)
    // The top view hides the root: no light.
    glow.root.visible = false
    expect(glow.addLights(pool, new THREE.Vector3(1, 2, 2), 0.5)).toBe(0)
  })

  it('padLightAt is null past the camera fade', () => {
    const l = parsePadLights([light])[0]
    expect(padLightAt(l, 0, new THREE.Vector3(), new THREE.Vector3(0, 40, 0), 0, new THREE.Vector3(), new THREE.Color())).toBeNull()
  })
})