// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * playerProbe3d.test.ts — PLAYERS' ENVIRONMENT PROBE: assigning it to a material only recompiles
 * on the probe <-> no-probe toggle (the material's `version` counter, where three sets
 * `needsUpdate`), and `Lighting.probeAt` returns the closest probe to the point, null without a
 * capture or with reflections off.
 */
import { describe, expect, it } from 'vitest'

import * as THREE from 'three'

import { Lighting } from './lighting'
import type { Look3d } from './look3d'
import { assignPlayerProbe, assignPlayerProbes, clearPlayerReflectionVariant, markProbeRecipient, mirrorProbeRecipient, onAtlas, playerCompileProbes, playerReflectionVariant, setPlayerCompileProbes, setPlayerReflectionVariant, withHeldWorldProbes, withPlayerCompileProbes } from './playerProbe3d'
import { BakedLight, levelReflectionOf } from './bakedLightShader'
import { packAtlas } from './bakedLight'
import { probeSlotOf } from './probeAtlas3d'
import type { ReflectionVolume } from './gameReflections3d'

function probe(name: string): THREE.Texture {
  const t = new THREE.DataTexture(new Uint8Array(4), 1, 1)
  t.userData.name = name
  return t
}

function lamp(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial()
}

describe('assignPlayerProbe', () => {
  it('does not rewrite a material that already carries the probe', () => {
    const m = lamp()
    const probe1 = probe('a')
    assignPlayerProbe(m, probe1)
    const version = m.version
    assignPlayerProbe(m, probe1)
    expect(m.envMap).toBe(probe1)
    expect(m.version).toBe(version)
  })

  it('swaps one probe for another with no recompile', () => {
    const m = lamp()
    const probe1 = probe('a')
    const probe2 = probe('b')
    assignPlayerProbe(m, probe1)
    const version = m.version
    assignPlayerProbe(m, probe2)
    expect(m.envMap).toBe(probe2)
    expect(m.version).toBe(version)
  })

  it('recompiles on the probe and no-probe toggle', () => {
    const m = lamp()
    const probe1 = probe('a')
    const rest = m.version
    assignPlayerProbe(m, probe1)
    expect(m.version).toBe(rest + 1)
    expect(m.envMapIntensity).toBe(1)
    const withProbe = m.version
    assignPlayerProbe(m, null)
    expect(m.envMap).toBeNull()
    expect(m.version).toBe(withProbe + 1)
  })

  it('leaves a non-standard material alone', () => {
    const m = new THREE.MeshLambertMaterial()
    const probe1 = probe('a')
    expect(() => assignPlayerProbe(m, probe1)).not.toThrow()
  })

  it('a level probe takes its intensity and the level-reflection flag; a captured one clears it', () => {
    const m = lamp()
    const level = probe('level')
    assignPlayerProbe(m, { probe: level, intensity: 1.5, level: true })
    expect(m.envMap).toBe(level)
    expect(m.envMapIntensity).toBe(1.5)
    expect(levelReflectionOf(m)).toBe(1)
    const version = m.version
    const captured = probe('captured')
    assignPlayerProbe(m, captured)
    expect(m.envMapIntensity).toBe(1)
    expect(levelReflectionOf(m)).toBe(0)
    expect(m.version).toBe(version)
  })

  it('puts a grafted material on the probe atlas at the probe\'s slot, and leaves any other on the probe', () => {
    const light = new BakedLight([], packAtlas([]), 1)
    const grafted = lamp()
    light.apply(grafted)
    const plain = lamp()
    const level = probe('level')
    const atlas = probe('atlas')
    assignPlayerProbes([grafted, plain], { probe: level, intensity: 1.5, level: true, atlas: { texture: atlas, slot: 3 } })
    expect(grafted.envMap).toBe(atlas)
    expect(probeSlotOf(grafted).value).toBe(3)
    expect(plain.envMap).toBe(level)
    // Moving to another slot is a uniform write, no recompile.
    const version = grafted.version
    assignPlayerProbe(grafted, { probe: probe('other'), intensity: 1, level: true, atlas: { texture: atlas, slot: 5 } })
    expect(grafted.envMap).toBe(atlas)
    expect(probeSlotOf(grafted).value).toBe(5)
    expect(grafted.version).toBe(version)
    light.dispose()
  })

  it('onAtlas picks the atlas only for grafted materials', () => {
    const light = new BakedLight([], packAtlas([]), 1)
    const grafted = lamp()
    light.apply(grafted)
    const atlas = probe('atlas')
    const pick = onAtlas(atlas)
    expect(pick(grafted)).toBe(atlas)
    expect(pick(lamp())).toBeNull()
    light.dispose()
  })

  it('assignPlayerProbes: every material carries the probe', () => {
    const a = lamp()
    const b = lamp()
    const probe1 = probe('a')
    assignPlayerProbes([a, b], probe1)
    expect(a.envMap).toBe(probe1)
    expect(b.envMap).toBe(probe1)
  })
})

describe('player compile probes', () => {
  it('follows only assigned copies and mirrors, keeping slot, intensity and material version even on failure', () => {
    const light = new BakedLight([], packAtlas([]), 1)
    const [armor, merged, plain, paint, gun, gadget, source] = Array.from({ length: 7 }, lamp)
    const all = [armor, merged, plain, paint, gun, gadget, source]
    const root = new THREE.Mesh(new THREE.BoxGeometry(), [...all, armor])
    const level = probe('level'), atlas = probe('atlas'), own = probe('own')
    const read = () => level
    setPlayerReflectionVariant(read, () => atlas)
    try {
      setPlayerCompileProbes(read, { level, atlas })
      for (const m of [armor, merged, paint, gun, gadget]) light.apply(m)
      assignPlayerProbe(armor, { probe: level, level: true, atlas: { texture: own, slot: 7 }, intensity: 0.35 })
      const version = armor.version
      gadget.envMap = own
      markProbeRecipient(armor, 'world')
      mirrorProbeRecipient(armor, merged)
      markProbeRecipient(plain, 'world')
      markProbeRecipient(paint, 'first')
      markProbeRecipient(gun, 'held')
      const maps = () => all.map((m) => m.envMap)
      const before = maps()
      const chosen = [atlas, atlas, level, level, null, own, null]
      expect(() => withPlayerCompileProbes([root, root], () => {
        expect(maps()).toEqual(chosen)
        withHeldWorldProbes(root, { level, atlas }, () => expect(gun.envMap).toBe(atlas))
        expect(maps()).toEqual(chosen)
        throw new Error('link')
      })).toThrow('link')
      expect(maps()).toEqual(before)
      expect([armor.version, armor.envMapIntensity, levelReflectionOf(armor), probeSlotOf(armor).value]).toEqual([version, 0.35, 1, 7])
      const linking = Promise.resolve()
      expect(withPlayerCompileProbes([root], () => linking)).toBe(linking)
      expect(maps()).toEqual(before)
    } finally { clearPlayerReflectionVariant(read); light.dispose() }
  })

  it('keeps the original pass with the switch off, with no live atlas or on scene replacement', () => {
    const level = probe('level'), atlas = probe('atlas')
    let live: THREE.Texture | null = atlas
    const read = () => level, next = () => level
    setPlayerReflectionVariant(read, () => live)
    try {
      expect(playerReflectionVariant()).toBe(level)
      setPlayerCompileProbes(read, { level, atlas })
      expect(playerReflectionVariant()).toBeNull()
      live = null
      expect(playerReflectionVariant()).toBe(level)
      setPlayerReflectionVariant(next, () => atlas)
      setPlayerCompileProbes(read, { level, atlas })
      clearPlayerReflectionVariant(read)
      expect(playerCompileProbes()).toBeNull()
      expect(playerReflectionVariant()).toBe(level)
    } finally { clearPlayerReflectionVariant(read); clearPlayerReflectionVariant(next) }
  })
})

describe('Lighting.probeAt', () => {
  function scene(fakeRenderer: object): Lighting {
    return new Lighting(fakeRenderer as unknown as THREE.WebGLRenderer, new THREE.Scene())
  }

  function probes(lighting: Lighting, points: readonly THREE.Vector3[]): THREE.Texture[] {
    const textures = points.map((_, i) => probe(`${i}`))
    const inner = lighting as unknown as { probes: THREE.Texture[]; spots: THREE.Vector3[] }
    inner.probes = textures
    inner.spots = points.map((p) => p.clone())
    return textures
  }

  it('returns the closest probe to the point', () => {
    const lighting = scene({ shadowMap: {} })
    const [near, far] = probes(lighting, [new THREE.Vector3(0, 0, 0), new THREE.Vector3(100, 0, 0)])
    expect(lighting.probeAt(new THREE.Vector3(1, 0, 0))).toBe(near)
    expect(lighting.probeAt(new THREE.Vector3(99, 0, 0))).toBe(far)
  })

  it('null without a capture', () => {
    const lighting = scene({ shadowMap: {} })
    expect(lighting.probeAt(new THREE.Vector3(1, 0, 0))).toBeNull()
  })

  it('null when reflections are off', () => {
    const lighting = scene({ shadowMap: {} })
    probes(lighting, [new THREE.Vector3(0, 0, 0)])
    const look: Look3d = { shadows: true, reflections: false, ambientOcclusion: true, gameLight: true, bloom: true, glowAnimation: true }
    lighting.setLook(look)
    expect(lighting.probeAt(new THREE.Vector3(1, 0, 0))).toBeNull()
  })
})

describe('Lighting.reflectionAt', () => {
  function box(center: [number, number, number], extents: [number, number, number], intensityScale = 1): ReflectionVolume {
    return { shape: 'box', center, extents, blendDistance: 0.1, priority: 0, intensityScale, active: true }
  }

  function cube(name: string, height = 256): THREE.Texture {
    const t = probe(name)
    t.image = { width: 336, height, data: new Uint8Array(4) }
    return t
  }

  function withLevel(lighting: Lighting, textures: (THREE.Texture | null)[], volumes: (ReflectionVolume | null)[]): void {
    const inner = lighting as unknown as { gameProbes: (THREE.Texture | null)[]; gameProbeVolumes: (ReflectionVolume | null)[]; gameProbePlaces: (THREE.Vector3 | null)[] }
    inner.gameProbes = textures
    inner.gameProbeVolumes = volumes
    // Places in the three frame: Halo (x, y, z) -> (x, z, -y).
    inner.gameProbePlaces = volumes.map((v) => (v ? new THREE.Vector3(v.center[0], v.center[2], -v.center[1]) : null))
  }

  const lighting = () => new Lighting({ shadowMap: {} } as unknown as THREE.WebGLRenderer, new THREE.Scene())

  it("takes the level probe whose volume holds the point, at its Intensity Scale (Recharge's probe 6 is 1.5)", () => {
    const l = lighting()
    const [a, b] = [cube('a'), cube('b')]
    // Halo boxes: a around (0, 0, 2), b around (10, 0, 2); the point is Halo (1, 0.5, 2) = three (1, 2, -0.5).
    withLevel(l, [a, b], [box([0, 0, 2], [3, 3, 2], 1.5), box([10, 0, 2], [3, 3, 2])])
    expect(l.reflectionAt(new THREE.Vector3(1, 2, -0.5))).toEqual({ probe: a, intensity: 1.5, level: true })
    expect(l.reflectionAt(new THREE.Vector3(9, 2, 0))).toEqual({ probe: b, intensity: 1, level: true })
  })

  it('outside every volume, the nearest loaded level probe of the same size stands in for the global cube', () => {
    const l = lighting()
    const [a, odd, c] = [cube('a'), cube('odd', 64), cube('c')]
    withLevel(l, [a, odd, null, c], [box([0, 0, 2], [1, 1, 1]), box([20, 0, 2], [1, 1, 1]), box([21, 0, 2], [1, 1, 1]), box([40, 0, 2], [1, 1, 1])])
    // Halo (15, 0, 2): odd (another prefiltered size, 5 away) and the unloaded probe are skipped.
    expect(l.reflectionAt(new THREE.Vector3(15, 2, 0))?.probe).toBe(a)
    expect(l.reflectionAt(new THREE.Vector3(35, 2, 0))?.probe).toBe(c)
  })

  it('without level probes, the captured probe at intensity 1', () => {
    const l = lighting()
    const inner = l as unknown as { probes: THREE.Texture[]; spots: THREE.Vector3[] }
    const captured = probe('captured')
    inner.probes = [captured]
    inner.spots = [new THREE.Vector3()]
    expect(l.reflectionAt(new THREE.Vector3(1, 0, 0))).toEqual({ probe: captured, intensity: 1, level: false })
  })

  it('names the level probe for the warm-up only when its prefiltered size differs from the captured ones', () => {
    const l = lighting()
    const inner = l as unknown as { probes: THREE.Texture[] }
    const level = cube('level', 256)
    withLevel(l, [null, level], [null, box([0, 0, 2], [1, 1, 1])])
    inner.probes = [cube('captured', 1024)]
    expect(l.playerReflectionVariant()).toBe(level)
    inner.probes = [cube('captured', 256)]
    expect(l.playerReflectionVariant()).toBeNull()
    withLevel(l, [], [])
    expect(l.playerReflectionVariant()).toBeNull()
  })

  it("scales by the level's cfxs Intensity; the first-person rig takes the world's (Intensity First Person unused, its bit INFERRED)", () => {
    const l = lighting()
    const a = cube('a')
    withLevel(l, [a], [box([0, 0, 2], [3, 3, 2], 1.5)])
    const at = new THREE.Vector3(1, 2, -0.5)
    // Without the block the rig keeps the world's reflection.
    expect(l.firstPersonReflectionAt(at)).toEqual({ probe: a, intensity: 1.5, level: true })
    ;(l as unknown as { deferredReflections: unknown }).deferredReflections = { intensity: 2, intensityFirstPerson: 0, fadeToCubemap: 0.5, ssrFarFadeDistance: 0, ssrRoughnessThreshold: 0.5, source: 'default' }
    expect(l.reflectionAt(at)).toEqual({ probe: a, intensity: 3, level: true })
    // A first-person factor of 0 does not dim the rig (Live Fire tour at 7 s reflects on the rig).
    expect(l.firstPersonReflectionAt(at)).toEqual({ probe: a, intensity: 3, level: true })
  })
})
