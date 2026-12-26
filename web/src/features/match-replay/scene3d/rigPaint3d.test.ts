// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'

import type { Dress, SpartanArmory } from './armory3d'
import type { Coat } from './armorCoat3d'
import type { RigPreparation3d } from './rigPreparation3d'
import { AWAITING_PAINT, bakedRigCopy, needsBakedCopy, RigPaint3d } from './rigPaint3d'
import { attachPiece } from './armPieces3d'
import { packAtlas } from './bakedLight'
import { BakedLight, bakedLightOf, CVW_FIRST_PERSON, cvwFlagsOf } from './bakedLightShader'
import { CamouflageRig3d } from './camouflageRig3d'
import { clearCachedCompiler, clearLateCompiler, setCachedCompiler, setLateCompiler } from './compileReady3d'
import { clearPlayerReflectionVariant, setPlayerCompileProbes, setPlayerReflectionVariant, standardMaterials, withPlayerCompileProbes } from './playerProbe3d'

const tick = () => new Promise<void>((r) => setTimeout(r, 0))

/** A paintable arm material (raw masks and style) on a mesh of the rig's root. */
function armRig(): { root: THREE.Group; material: THREE.MeshStandardMaterial } {
  const material = new THREE.MeshStandardMaterial()
  material.userData.surfaceBrute = {}
  material.userData.style = {}
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material)
  const root = new THREE.Group()
  root.add(mesh)
  return { root, material }
}

/** A material's coating, with no texture (null masks). */
function coatFor(material: THREE.Material): Coat {
  const paint = {
    maps: { asg: null, mask0: null, mask1: null },
    paint: { data: new Float32Array(4), globals: [0, 0, 0, 0] as [number, number, number, number], offset: [0, 0] as [number, number] },
    gradients: { value: null } as unknown as THREE.IUniform<THREE.Texture>,
  }
  return new Map([[material, paint]])
}

/**
 * The player's armory: the outfit and the paint computation (one promise per call). `defaultArmor`:
 * the player has no manifest (a bot, a private profile, no sign-in), so no outfit ever comes; by
 * default his manifest is served and a null outfit is one still dressing.
 */
function armoryFor(outfit: Dress | null, defaultArmor = false) {
  let resolveInner: (coat: Coat | null) => void = () => {}
  const paintArms = vi.fn((..._args: unknown[]) => new Promise<Coat | null>((r) => { resolveInner = r }))
  const armory = { dress: () => outfit, defaultArmor: () => defaultArmor, paintArms } as unknown as SpartanArmory
  return {
    armory,
    paintArms,
    resolve: (coat: Coat | null) => resolveInner(coat),
  }
}

function preparationFor(coat: Coat | null): RigPreparation3d {
  return { coat: () => coat } as unknown as RigPreparation3d
}

function paintFor(_root: THREE.Object3D, armory: SpartanArmory, preparation: RigPreparation3d, weaponKeyFor: (file: string) => string | null = () => null): RigPaint3d {
  return new RigPaint3d({
    xuid: () => '1',
    armory: () => armory,
    preparation,
    weaponKeyFor,
  })
}

/** A map's baked light with no regions (enough to graft). */
function bakedLight(): BakedLight {
  return new BakedLight([], packAtlas([]), Math.PI)
}

describe('the rig parts the paint does not cover take the baked light', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('needsBakedCopy: a lit standard material without its own baked graft; never a glow, a basic material or a baked one', () => {
    expect(needsBakedCopy(new THREE.MeshStandardMaterial())).toBe(true)
    expect(needsBakedCopy(new THREE.MeshPhysicalMaterial())).toBe(true)
    const textured = new THREE.MeshStandardMaterial({ map: new THREE.Texture() })
    expect(needsBakedCopy(textured)).toBe(true)
    const energy = new THREE.MeshStandardMaterial()
    energy.userData.energy = {}
    expect(needsBakedCopy(energy)).toBe(false)
    expect(needsBakedCopy(new THREE.MeshBasicMaterial())).toBe(false)
    const grafted = new THREE.MeshStandardMaterial()
    const light = bakedLight()
    light.apply(grafted)
    expect(needsBakedCopy(grafted)).toBe(false)
    light.dispose()
  })

  it('bakedRigCopy keeps the original\'s look and hooks, adds the baked graft and the first-person CVW bits', () => {
    const original = new THREE.MeshStandardMaterial({ map: new THREE.Texture(), roughness: 0.37 })
    original.customProgramCacheKey = () => 'own-key'
    const light = bakedLight()
    const copy = bakedRigCopy(original, light)
    expect(copy).not.toBe(original)
    expect(copy.map).toBe(original.map)
    expect(copy.roughness).toBe(0.37)
    expect(bakedLightOf(copy)).toBe(light)
    expect(bakedLightOf(original)).toBeNull()
    expect(cvwFlagsOf(copy)).toBe(CVW_FIRST_PERSON)
    expect(copy.customProgramCacheKey()).toMatch(/^own-key\|baked-/)
    light.dispose()
  })

  it('with no outfit, every part gets its baked copy, linked before it goes on (the shown material kept meanwhile)', async () => {
    const { root, material } = armRig()
    const textured = new THREE.MeshStandardMaterial({ map: new THREE.Texture() })
    const texturedMesh = new THREE.Mesh(new THREE.BoxGeometry(), textured)
    root.add(texturedMesh)
    const light = bakedLight()
    const links: Array<() => void> = []
    const compiled: THREE.Material[][] = []
    const compiler = (object: THREE.Object3D) => {
      const seen: THREE.Material[] = []
      object.traverse((o) => { if (o instanceof THREE.Mesh) seen.push(o.material as THREE.Material) })
      compiled.push(seen)
      return new Promise<void>((r) => links.push(r))
    }
    let loadDone = false
    const gate = { track: (p: Promise<unknown>) => { void p.then(() => { loadDone = true }); return p } }
    setLateCompiler(compiler)
    try {
      const paint = new RigPaint3d({ xuid: () => '1', armory: () => armoryFor(null).armory, preparation: preparationFor(null), weaponKeyFor: () => null, baked: light, gate } as unknown as ConstructorParameters<typeof RigPaint3d>[0])
      paint.refresh('rig1', root)
      const mesh = root.children[0] as THREE.Mesh
      // Compiled with the baked copies, then the shown materials put back while they link.
      expect(compiled).toHaveLength(1)
      const [armCopy, texturedCopy] = compiled[0]
      for (const copy of [armCopy, texturedCopy]) {
        expect(bakedLightOf(copy)).toBe(light)
        expect(cvwFlagsOf(copy)).toBe(CVW_FIRST_PERSON)
      }
      expect(paint.sourceMaterial(armCopy)).toBe(material)
      expect(paint.sourceMaterial(texturedCopy)).toBe(textured)
      expect(mesh.material).toBe(material)
      expect(texturedMesh.material).toBe(textured)
      expect(paint.busy('rig1')).toBe(true)
      links[0]()
      await tick()
      expect(mesh.material).toBe(armCopy)
      expect(texturedMesh.material).toBe(texturedCopy)
      expect(loadDone).toBe(true)
      expect(paint.paintedMaterials()).toEqual(expect.arrayContaining([armCopy, texturedCopy]))
      // The same (file, no outfit) pair is not redone; a player change keeps the shared baked
      // copies on (the same for every player), never the raw originals.
      paint.refresh('rig1', root)
      expect(compiled).toHaveLength(1)
      paint.changePlayer()
      expect(mesh.material).toBe(armCopy)
      expect(texturedMesh.material).toBe(texturedCopy)
    } finally {
      clearLateCompiler(compiler)
      light.dispose()
    }
  })

  it('with paint, the textured part beside the painted arm gets its baked copy in the same link', async () => {
    const { root, material } = armRig()
    const textured = new THREE.MeshStandardMaterial({ map: new THREE.Texture() })
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), textured))
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), textured))
    const light = bakedLight()
    const links: Array<() => void> = []
    const compiled: THREE.Material[][] = []
    const compiler = (object: THREE.Object3D) => {
      const seen: THREE.Material[] = []
      object.traverse((o) => { if (o instanceof THREE.Mesh) seen.push(o.material as THREE.Material) })
      compiled.push(seen)
      return new Promise<void>((r) => links.push(r))
    }
    setLateCompiler(compiler)
    try {
      const paint = new RigPaint3d({ xuid: () => '1', armory: () => armoryFor({} as Dress).armory, preparation: preparationFor(coatFor(material)), weaponKeyFor: () => null, baked: light } as unknown as ConstructorParameters<typeof RigPaint3d>[0])
      paint.refresh('rig1', root)
      expect(compiled).toHaveLength(1)
      const [painted, bakedA, bakedB] = compiled[0]
      expect(paint.sourceMaterial(painted)).toBe(material)
      expect(paint.sourceMaterial(bakedA)).toBe(textured)
      // One copy per original, shared by its meshes.
      expect(bakedB).toBe(bakedA)
      expect(bakedLightOf(bakedA)).toBe(light)
      expect((root.children[1] as THREE.Mesh).material).toBe(textured)
      links[0]()
      await tick()
      expect((root.children[1] as THREE.Mesh).material).toBe(bakedA)
      expect((root.children[2] as THREE.Mesh).material).toBe(bakedA)
    } finally {
      clearLateCompiler(compiler)
      light.dispose()
    }
  })

  it('without baked light, a rig with no outfit keeps its originals', () => {
    const { root, material } = armRig()
    const paint = paintFor(root, armoryFor(null).armory, preparationFor(null))
    paint.refresh('rig1', root)
    expect((root.children[0] as THREE.Mesh).material).toBe(material)
  })
})

describe('RigPaint3d', () => {
  it('warms only the first-person copies on the level texture, including kept arm and weapon paint', async () => {
    const arm = armRig(), gun = armRig()
    gun.material.userData.rigWeapon = true
    arm.root.add(gun.root)
    const light = bakedLight()
    const paint = new RigPaint3d({ xuid: () => '1', armory: () => null, preparation: preparationFor(null), weaponKeyFor: () => null, baked: light })
    const level = new THREE.Texture(), atlas = new THREE.Texture()
    const read = () => level
    const seen: (THREE.Texture | null)[][] = []
    const compiler = (root: THREE.Object3D) => withPlayerCompileProbes([root], () => {
      seen.push(standardMaterials([root]).map((m) => m.envMap))
      return Promise.resolve()
    })
    setPlayerReflectionVariant(read, () => atlas)
    setPlayerCompileProbes(read, { level, atlas })
    setLateCompiler(compiler)
    try {
      await paint.prepareBaked(arm.root)
      const coat = new Map([...coatFor(arm.material), ...coatFor(gun.material)])
      await paint.holdPrograms('rig', arm.root, [{ coat, pieces: [] }])
      expect(seen).toHaveLength(2)
      expect(seen[0]).toEqual([level, level])
      expect(seen[1].filter((v) => v === level)).toHaveLength(2)
      expect(seen[1].filter((v) => v === null)).toHaveLength(2)
      expect(standardMaterials([arm.root]).every((m) => m.envMap === null)).toBe(true)
    } finally {
      clearLateCompiler(compiler)
      clearPlayerReflectionVariant(read)
      paint.dispose()
      light.dispose()
    }
  })

  afterEach(() => { vi.restoreAllMocks() })

  it("keeps each prepared player's copy for the session: an invalidated rig and a player change reuse it, never dispose it", () => {
    const a = armRig(), b = armRig()
    const armory = armoryFor({} as Dress)
    const coats = new Map([['a', coatFor(a.material)], ['b', coatFor(b.material)]])
    const paint = paintFor(a.root, armory.armory, { coat: (f: string) => coats.get(f) } as unknown as RigPreparation3d)
    paint.refresh('a', a.root)
    const copyA = (a.root.children[0] as THREE.Mesh).material as THREE.Material
    const disposeA = vi.spyOn(copyA, 'dispose')
    paint.refresh('b', b.root)
    const copyB = (b.root.children[0] as THREE.Mesh).material as THREE.Material
    const disposeB = vi.spyOn(copyB, 'dispose')
    expect(paint.sourceMaterial(copyA)).toBe(a.material)
    expect(paint.sourceMaterial(copyB)).toBe(b.material)
    expect(disposeA).not.toHaveBeenCalled()
    paint.refresh('a', a.root)
    expect(paint.busy('a')).toBe(false)
    expect(armory.paintArms).not.toHaveBeenCalled()
    paint.invalidate('a')
    paint.refresh('a', a.root)
    // The same prepared coat: the same copy back on.
    expect((a.root.children[0] as THREE.Mesh).material).toBe(copyA)
    expect((b.root.children[0] as THREE.Mesh).material).toBe(copyB)
    paint.changePlayer()
    // Off the rigs (no baked light here, so the originals), kept for the next follow.
    expect((a.root.children[0] as THREE.Mesh).material).toBe(a.material)
    expect((b.root.children[0] as THREE.Mesh).material).toBe(b.material)
    paint.refresh('b', b.root)
    expect((b.root.children[0] as THREE.Mesh).material).toBe(copyB)
    expect(disposeA).not.toHaveBeenCalled()
    expect(disposeB).not.toHaveBeenCalled()
    paint.dispose()
    expect(disposeA).toHaveBeenCalledOnce()
  })

  it('paints a piece waiting hidden for it, then says the paint landed', () => {
    const arm = armRig(), piece = armRig()
    const pieceMesh = piece.root.children[0] as THREE.Mesh
    pieceMesh.visible = false
    pieceMesh.userData[AWAITING_PAINT] = true
    arm.root.add(pieceMesh)
    const armory = armoryFor({} as Dress)
    const landed = vi.fn()
    const paint = new RigPaint3d({ armory: () => armory.armory, xuid: () => 'x1', weaponKeyFor: () => null, preparation: { coat: () => new Map([...coatFor(arm.material), ...coatFor(piece.material)]) } as unknown as RigPreparation3d, landed })
    paint.refresh('rig', arm.root)
    expect(pieceMesh.material).not.toBe(piece.material)
    expect(paint.sourceMaterial(pieceMesh.material as THREE.Material)).toBe(piece.material)
    expect(landed).toHaveBeenCalledWith(arm.root)
  })

  it('a player change shows the baked-only copies linked at load, never the raw materials', () => {
    const a = armRig()
    const armory = armoryFor({} as Dress)
    const baked = { apply: () => {} } as unknown as NonNullable<ConstructorParameters<typeof RigPaint3d>[0]['baked']>
    const paint = new RigPaint3d({ armory: () => armory.armory, xuid: () => 'x1', weaponKeyFor: () => null, preparation: { coat: () => coatFor(a.material) } as unknown as RigPreparation3d, baked })
    paint.prepareBaked(a.root)
    expect((a.root.children[0] as THREE.Mesh).material).toBe(a.material) // the rig's own back on
    paint.refresh('a', a.root)
    const painted = (a.root.children[0] as THREE.Mesh).material as THREE.Material
    paint.changePlayer()
    const shown = (a.root.children[0] as THREE.Mesh).material as THREE.Material
    expect(shown).not.toBe(a.material)
    expect(shown).not.toBe(painted)
    expect(paint.sourceMaterial(shown)).toBe(a.material)
    paint.changePlayer() // again: the same shared copy, nothing new to link
    expect((a.root.children[0] as THREE.Mesh).material).toBe(shown)
  })

  it('applies a prepared coat to a styled rig weapon and the arms', () => {
    const arm = armRig(), weapon = armRig()
    weapon.material.userData.rigWeapon = true
    weapon.material.userData.style = { stylelist: 'e868f305', region: '095e93ad', layers: 7 }
    arm.root.add(weapon.root.children[0])
    const armory = armoryFor({} as Dress)
    const coat = new Map([...coatFor(arm.material), ...coatFor(weapon.material)])
    const paint = paintFor(arm.root, armory.armory, preparationFor(coat), () => 'f408190f')
    paint.refresh('rifle', arm.root)
    const painted = (arm.root.children[1] as THREE.Mesh).material as THREE.Material
    expect(paint.sourceMaterial(painted)).toBe(weapon.material)
    expect(painted).not.toBe(weapon.material)
    expect(armory.paintArms).not.toHaveBeenCalled()
  })
  it('rejects a prepared coating that does not cover the rig\'s pieces', async () => {
    const a = armRig(), piece = armRig(), b = armRig()
    a.root.add(piece.root.children[0])
    const armory = armoryFor({} as Dress)
    const coats = new Map([['a', coatFor(a.material)], ['b', coatFor(b.material)]])
    const preparation = { coat: (f: string) => coats.get(f), abandon: vi.fn() } as unknown as RigPreparation3d
    const paint = paintFor(a.root, armory.armory, preparation, () => 'key-a')
    paint.refresh('a', a.root)
    paint.refresh('b', b.root)
    expect(paint.busy('a')).toBe(true)
    expect(paint.busy('b')).toBe(false)
    expect(armory.paintArms).toHaveBeenCalledWith('1', expect.anything(), [a.material, piece.material], 'key-a')
    armory.resolve(new Map([...coatFor(a.material), ...coatFor(piece.material)]))
    await tick()
    expect(paint.sourceMaterial((a.root.children[1] as THREE.Mesh).material as THREE.Material)).toBe(piece.material)
  })

  it('abandons an invalidated paint without interrupting another rig', async () => {
    const a = armRig(), b = armRig(), piece = armRig()
    const pending: Array<(coat: Coat | null) => void> = []
    const armory = { dress: () => outfit, paintArms: () => new Promise<Coat | null>((r) => pending.push(r)) } as unknown as SpartanArmory
    const outfit = {} as Dress
    const paint = paintFor(a.root, armory, preparationFor(null))
    paint.refresh('a', a.root)
    paint.refresh('b', b.root)
    a.root.add(piece.root.children[0]) // the piece lands while the coat is in flight
    paint.invalidate('a')
    pending[0](coatFor(a.material)) // computed on the undressed rig: it no longer covers
    pending[1](coatFor(b.material))
    await tick()
    expect((a.root.children[0] as THREE.Mesh).material).toBe(a.material)
    expect((b.root.children[0] as THREE.Mesh).material).not.toBe(b.material)
    expect(paint.busy('a')).toBe(false)
    expect(paint.busy('b')).toBe(false)
  })

  it('scope then reload of a coated weapon: the weapon is never shown uncoated', async () => {
    // The painted weapon is scoped out, and while the rig is hidden a late arm piece lands:
    // invalidation starts a repaint. The scope is left (the rig shown again) while the repaint
    // is in flight: no frame shows the weapon with its neutral material. The fresh coat lands
    // on the dressed rig and replaces the kept copies.
    const { root, material } = armRig()
    const weapon = new THREE.MeshStandardMaterial()
    weapon.userData.surfaceBrute = {}
    weapon.userData.style = {}
    weapon.userData.rigWeapon = true
    const weaponMesh = new THREE.Mesh(new THREE.BoxGeometry(), weapon)
    root.add(weaponMesh)
    const armory = armoryFor({} as Dress)
    const paint = paintFor(root, armory.armory, preparationFor(null))
    paint.refresh('rig1', root)
    armory.resolve(new Map([...coatFor(material), ...coatFor(weapon)]))
    await tick()
    expect(paint.busy('rig1')).toBe(false)
    const weaponCopy = weaponMesh.material as THREE.Material
    expect(weaponCopy).not.toBe(weapon)
    const disposeWeaponCopy = vi.spyOn(weaponCopy, 'dispose')
    // Scope: the rig is hidden. While hidden, the late piece lands: invalidation + repaint.
    root.visible = false
    const piece = armRig()
    root.add(piece.root.children[0])
    paint.invalidate('rig1')
    paint.refresh('rig1', root) // `done`, on the piece landing
    expect(paint.busy('rig1')).toBe(true)
    // Scope left, the rig is shown again, the repaint is still in flight: the weapon keeps its
    // painted copy (before the fix it was the neutral material here).
    root.visible = true
    expect(weaponMesh.material).toBe(weaponCopy)
    expect(disposeWeaponCopy).not.toHaveBeenCalled()
    // The fresh coat, computed on the dressed rig, lands and replaces the kept copies.
    armory.resolve(new Map([...coatFor(material), ...coatFor(weapon), ...coatFor(piece.material)]))
    await tick()
    expect(paint.busy('rig1')).toBe(false)
    expect(weaponMesh.material).not.toBe(weapon)
    expect(weaponMesh.material).not.toBe(weaponCopy)
    expect((root.children[2] as THREE.Mesh).material).not.toBe(piece.material)
    expect(disposeWeaponCopy).toHaveBeenCalledOnce()
    paint.changePlayer()
  })

  describe('programs kept across follow switches', () => {
    /**
     * three's program cache as the paint meets it: one program per material name, built when a
     * compile meets a name nobody uses, released when its last user is disposed.
     */
    function programCache() {
      const users = new Map<string, Set<THREE.Material>>()
      let built = 0
      let lateCalls = 0
      const use = (m: THREE.Material) => {
        let set = users.get(m.name)
        if (!set) { users.set(m.name, (set = new Set())); built++ }
        if (set.has(m)) return
        const own = set
        own.add(m)
        m.addEventListener('dispose', () => { own.delete(m); if (own.size === 0 && users.get(m.name) === own) users.delete(m.name) })
      }
      const materialsOf = (object: THREE.Object3D) => {
        const out: THREE.Material[] = []
        object.traverse((o) => { if (o instanceof THREE.Mesh) out.push(...(Array.isArray(o.material) ? o.material : [o.material])) })
        return out
      }
      const cached = (object: THREE.Object3D) => {
        let all = true
        for (const m of materialsOf(object)) { if (!users.has(m.name)) all = false; use(m) }
        return all
      }
      const late = (object: THREE.Object3D) => { lateCalls++; for (const m of materialsOf(object)) use(m); return Promise.resolve() }
      return { cached, late, built: () => built, lateCalls: () => lateCalls, alive: (name: string) => users.has(name) }
    }

    function twoRigs() {
      const a = armRig(), b = armRig()
      a.material.name = 'A'
      b.material.name = 'B'
      const coats = new Map([['a', coatFor(a.material)], ['b', coatFor(b.material)]])
      const paint = paintFor(a.root, armoryFor({} as Dress).armory, { coat: (f: string) => coats.get(f) } as unknown as RigPreparation3d)
      return { a, b, coats, paint }
    }

    const shownOf = (root: THREE.Object3D) => (root.children[0] as THREE.Mesh).material as THREE.Material

    it("two follow switches in a row put rig B's same kept copy back on, so nothing is built again", async () => {
      const cache = programCache()
      setCachedCompiler(cache.cached)
      setLateCompiler(cache.late)
      try {
        const { a, b, paint } = twoRigs()
        paint.refresh('a', a.root)
        paint.refresh('b', b.root)
        await tick()
        expect(cache.built()).toBe(2)
        for (let i = 0; i < 2; i++) {
          const oldB = shownOf(b.root)
          const disposeB = vi.spyOn(oldB, 'dispose')
          paint.changePlayer()
          paint.refresh('a', a.root)
          // Rig A's paint is on; rig B is still unpainted: its old copy (and its program) stays.
          expect(disposeB).not.toHaveBeenCalled()
          expect(cache.alive('B')).toBe(true)
          paint.refresh('b', b.root)
          expect(shownOf(b.root)).toBe(oldB)
          expect(disposeB).not.toHaveBeenCalled()
          expect(paint.busy()).toBe(false)
        }
        expect(cache.built()).toBe(2)
      } finally {
        clearCachedCompiler(cache.cached)
        clearLateCompiler(cache.late)
      }
    })

    it('with the programs held at load, a first follow puts the paint on that frame with no compile wait', () => {
      const cache = programCache()
      setCachedCompiler(cache.cached)
      setLateCompiler(cache.late)
      try {
        const { a, b, coats, paint } = twoRigs()
        expect(paint.holdPrograms('a', a.root, [{ coat: coats.get('a')!, pieces: [] }])).not.toBeNull()
        expect(paint.holdPrograms('b', b.root, [{ coat: coats.get('b')!, pieces: [] }])).not.toBeNull()
        // Held off the rigs: the rigs keep their own materials, the copies are kept.
        expect(shownOf(a.root)).toBe(a.material)
        expect(paint.heldCopies('a')).toHaveLength(1)
        expect(paint.holdPrograms('a', a.root, [{ coat: coats.get('a')!, pieces: [] }])).toBeNull()
        paint.releaseStandIns()
        const lateAtLoad = cache.lateCalls()
        expect(cache.built()).toBe(2)
        // The first follow: both rigs painted on the spot, nothing linked or built.
        paint.refresh('a', a.root)
        paint.refresh('b', b.root)
        expect(paint.sourceMaterial(shownOf(a.root))).toBe(a.material)
        expect(shownOf(a.root)).not.toBe(a.material)
        expect(shownOf(b.root)).not.toBe(b.material)
        expect(paint.busy()).toBe(false)
        expect(cache.lateCalls()).toBe(lateAtLoad)
        expect(cache.built()).toBe(2)
        paint.dispose()
        expect(paint.heldCopies('a')).toHaveLength(0)
      } finally {
        clearCachedCompiler(cache.cached)
        clearLateCompiler(cache.late)
      }
    })

    /** An arm piece's scene: one skinned mesh on bone `b0`, with its own paintable material. */
    function pieceScene(name: string): { scene: THREE.Group; material: THREE.MeshStandardMaterial } {
      const material = new THREE.MeshStandardMaterial({ name })
      material.userData.surfaceBrute = {}
      material.userData.style = {}
      const bone = new THREE.Bone()
      bone.name = 'b0'
      const mesh = new THREE.SkinnedMesh(new THREE.BoxGeometry(), material)
      mesh.add(bone)
      mesh.bind(new THREE.Skeleton([bone]))
      const scene = new THREE.Group()
      scene.add(mesh)
      return { scene, material }
    }

    it("every player's copies are made, linked and on stand-ins at load: entering any player makes no material and links nothing", () => {
      const cache = programCache()
      setCachedCompiler(cache.cached)
      setLateCompiler(cache.late)
      try {
        const rig = armRig()
        rig.material.name = 'R'
        const bone = new THREE.Bone()
        bone.name = 'b0'
        rig.root.add(bone)
        const first = pieceScene('P1')
        const second = pieceScene('P2')
        const coatOf = (piece: THREE.Material): Coat => new Map([...coatFor(rig.material), ...coatFor(piece)])
        const players = [first, second].map((p) => ({ ...p, coat: coatOf(p.material) }))
        let current: Coat | null = null
        const paint = paintFor(rig.root, armoryFor({} as Dress).armory, { coat: () => current, abandon: () => {} } as unknown as RigPreparation3d)
        const children = rig.root.children.length
        expect(paint.holdPrograms('rig', rig.root, players.map((p) => ({ coat: p.coat, pieces: [p.scene] })))).not.toBeNull()
        // Each player's rig part copy and piece copy: four copies, every one on a hidden stand-in.
        const held = paint.heldCopies('rig')
        expect(held).toHaveLength(4)
        const drawn = new Set<THREE.Material>()
        rig.root.traverse((o) => { if (o instanceof THREE.Mesh && o.material !== rig.material) { expect(o.visible).toBe(false); drawn.add(o.material as THREE.Material) } })
        expect([...drawn].sort((a, b) => a.uuid.localeCompare(b.uuid))).toEqual([...held].sort((a, b) => a.uuid.localeCompare(b.uuid)))
        expect(shownOf(rig.root)).toBe(rig.material)
        paint.releaseStandIns()
        expect(rig.root.children).toHaveLength(children)
        const made = paint.madeCopies()
        const lateAtLoad = cache.lateCalls()
        const built = cache.built()
        for (const player of [second, first, second].map((p) => players.find((q) => q.scene === p.scene)!)) {
          paint.changePlayer()
          const placed = attachPiece(player.scene, rig.root)
          for (const mesh of placed) rig.root.add(mesh)
          current = player.coat
          paint.refresh('rig', rig.root)
          // His own held copies are on: no material made, nothing linked or built.
          expect(held).toContain(placed[0].material)
          expect(held).toContain(shownOf(rig.root))
          expect(paint.sourceMaterial(placed[0].material as THREE.Material)).toBe(player.material)
          expect(paint.busy()).toBe(false)
          expect(paint.madeCopies()).toBe(made)
          expect(cache.lateCalls()).toBe(lateAtLoad)
          expect(cache.built()).toBe(built)
          for (const mesh of placed) mesh.removeFromParent()
        }
        // A switch never disposes a kept copy.
        for (const copy of held) expect(cache.alive(copy.name)).toBe(true)
      } finally {
        clearCachedCompiler(cache.cached)
        clearLateCompiler(cache.late)
      }
    })
  })

  it('puts the painted copies on only once their programs are linked, the shown materials kept meanwhile', async () => {
    const { root, material } = armRig()
    let linked!: () => void
    const compiled: THREE.Material[][] = []
    const compiler = (object: THREE.Object3D) => {
      const seen: THREE.Material[] = []
      object.traverse((o) => { if (o instanceof THREE.Mesh) seen.push(o.material as THREE.Material) })
      compiled.push(seen)
      return new Promise<void>((r) => { linked = r })
    }
    setLateCompiler(compiler)
    try {
      const paint = paintFor(root, armoryFor({} as Dress).armory, preparationFor(coatFor(material)))
      paint.refresh('rig1', root)
      const mesh = root.children[0] as THREE.Mesh
      // Compiled with the copy, then the shown material put back while it links.
      expect(compiled).toHaveLength(1)
      const copy = compiled[0][0]
      expect(copy).not.toBe(material)
      expect(mesh.material).toBe(material)
      expect(paint.busy('rig1')).toBe(true)
      linked()
      await tick()
      expect(mesh.material).toBe(copy)
      expect(paint.busy('rig1')).toBe(false)
    } finally { clearLateCompiler(compiler) }
  })

  it('with camo in the match, also links the copies translucent; puts them on after the opaque link, the load waits for both', async () => {
    const { root, material } = armRig()
    const links: Array<() => void> = []
    const seen: { transparent: boolean; depthWrite: boolean }[] = []
    const compiler = (object: THREE.Object3D) => {
      object.traverse((o) => { if (o instanceof THREE.Mesh) seen.push({ transparent: (o.material as THREE.Material).transparent, depthWrite: (o.material as THREE.Material).depthWrite }) })
      return new Promise<void>((r) => links.push(r))
    }
    let loadDone = false
    const gate = { track: (p: Promise<unknown>) => { void p.then(() => { loadDone = true }); return p } }
    setLateCompiler(compiler)
    try {
      const paint = new RigPaint3d({ xuid: () => '1', armory: () => armoryFor({} as Dress).armory, preparation: preparationFor(coatFor(material)), weaponKeyFor: () => null, cloakable: () => true, gate } as unknown as ConstructorParameters<typeof RigPaint3d>[0])
      paint.refresh('rig1', root)
      const mesh = root.children[0] as THREE.Mesh
      // Linked twice, opaque then as camo draws it; the copy is back in its own state at once.
      expect(seen).toEqual([{ transparent: false, depthWrite: true }, { transparent: true, depthWrite: false }])
      expect(mesh.material).toBe(material)
      links[0]()
      await tick()
      // On after the opaque link, while the translucent one still runs: never plain for its length.
      const copy = mesh.material as THREE.Material
      expect(copy).not.toBe(material)
      expect(copy.transparent).toBe(false)
      expect(copy.depthWrite).toBe(true)
      expect(copy.opacity).toBe(1)
      expect(loadDone).toBe(false)
      links[1]()
      await tick()
      expect(loadDone).toBe(true)
    } finally { clearLateCompiler(compiler) }
  })

  it('a player switch does not re-link an already-cloaked rig\'s translucent program', async () => {
    // Held-device round 2 (fix/held-device): a followed-player switch cleared the rig's cloak
    // compile state (`changePlayer`), so the next `refresh` re-ran `compileCloaked` from scratch —
    // the same race already named for Breaker 2026-11-30 ("a player switch... the Bandit and hands
    // flat tan"). The held gadget (heldEquipment3d.ts) never has this problem: its cloak compile
    // runs once per model and a player switch never resets it.
    const { root, material } = armRig()
    const seen: { transparent: boolean }[] = []
    const links: Array<() => void> = []
    const compiler = (object: THREE.Object3D) => {
      object.traverse((o) => { if (o instanceof THREE.Mesh) seen.push({ transparent: (o.material as THREE.Material).transparent }) })
      return new Promise<void>((r) => links.push(r))
    }
    setLateCompiler(compiler)
    try {
      const paint = new RigPaint3d({ xuid: () => '1', armory: () => armoryFor({} as Dress).armory, preparation: preparationFor(coatFor(material)), weaponKeyFor: () => null, cloakable: () => true } as unknown as ConstructorParameters<typeof RigPaint3d>[0])
      paint.refresh('rig1', root)
      // First refresh: the normal opaque link, then the translucent one (camo already in the match).
      expect(seen.filter((s) => s.transparent).length).toBe(1)
      for (const r of links.splice(0)) r()
      await tick()

      // A followed-player switch: the rig FILE (and its root) is the same object either way
      // (`FirstPersonArms3d` caches rigs by file, not by player) — only the paint state resets.
      paint.changePlayer()
      paint.refresh('rig1', root)
      // The opaque program is repainted fresh (a new player's outfit), but the translucent one was
      // already linked for this root and must not be queued again.
      expect(seen.filter((s) => s.transparent).length).toBe(1)
      for (const r of links.splice(0)) r()
      await tick()
    } finally { clearLateCompiler(compiler) }
  })

  it('paints a part the camo holds see-through in its own blend state, so the copy drops the camo with it', async () => {
    // Jordan, Solitude de4e1bc4 2026-12-04: a player's BR stayed see-through after his camo, every life.
    const { root, material } = armRig()
    const camo = new CamouflageRig3d()
    camo.apply(root, 1)
    expect(material.transparent).toBe(true)
    const links: Array<() => void> = []
    const compiler = () => new Promise<void>((r) => links.push(r))
    setLateCompiler(compiler)
    try {
      const paint = new RigPaint3d({ xuid: () => '1', armory: () => armoryFor({} as Dress).armory, preparation: preparationFor(coatFor(material)), weaponKeyFor: () => null, cloakable: () => true, ownState: (m: THREE.Material) => camo.ownState(m) } as unknown as ConstructorParameters<typeof RigPaint3d>[0])
      paint.refresh('rig1', root)
      // The camo ends before the copy lands: the camo never sees the copy.
      camo.apply(root, 0)
      for (const r of links) r()
      await tick()
      const copy = (root.children[0] as THREE.Mesh).material as THREE.Material
      expect(copy).not.toBe(material)
      expect(copy.transparent).toBe(false)
      expect(copy.depthWrite).toBe(true)
      expect(copy.opacity).toBe(1)
    } finally { clearLateCompiler(compiler) }
  })

  it('links the copies under the level probe the rig carries in a volume too, and puts them on after both opaque links', async () => {
    const { root, material } = armRig()
    const level = new THREE.Texture()
    const links: Array<() => void> = []
    const seen: string[] = []
    const compiler = (object: THREE.Object3D) => {
      object.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return
        const m = o.material as THREE.MeshStandardMaterial
        seen.push(`${m.envMap === level ? 'level' : 'own'}${m.transparent ? '+camo' : ''}`)
      })
      return new Promise<void>((r) => links.push(r))
    }
    let loadDone = false
    const gate = { track: (p: Promise<unknown>) => { void p.then(() => { loadDone = true }); return p } }
    const variant = () => level
    setLateCompiler(compiler)
    setPlayerReflectionVariant(variant)
    try {
      const paint = new RigPaint3d({ xuid: () => '1', armory: () => armoryFor({} as Dress).armory, preparation: preparationFor(coatFor(material)), weaponKeyFor: () => null, cloakable: () => true, gate } as unknown as ConstructorParameters<typeof RigPaint3d>[0])
      paint.refresh('rig1', root)
      const mesh = root.children[0] as THREE.Mesh
      expect(seen).toEqual(['own', 'own+camo', 'level', 'level+camo'])
      expect(mesh.material).toBe(material)
      links[0]()
      await tick()
      // The own state alone is not enough: in a volume the next frame draws the level's.
      expect(mesh.material).toBe(material)
      links[2]()
      await tick()
      const copy = mesh.material as THREE.MeshStandardMaterial
      expect(copy).not.toBe(material)
      expect(copy.envMap).toBeNull()
      expect(loadDone).toBe(false)
      links[1]()
      links[3]()
      await tick()
      expect(loadDone).toBe(true)
    } finally {
      clearLateCompiler(compiler)
      clearPlayerReflectionVariant(variant)
    }
  })

  it('applies the prepared coating with no wait, and keeps the (file, outfit) pair', () => {
    const { root, material } = armRig()
    const armory = armoryFor({} as Dress)
    const paint = paintFor(root, armory.armory, preparationFor(coatFor(material)))
    paint.refresh('rig1', root)
    const copy = (root.children[0] as THREE.Mesh).material as THREE.MeshStandardMaterial
    expect(copy).not.toBe(material)
    expect(paint.sourceMaterial(copy)).toBe(material)
    expect(paint.busy()).toBe(false)
    paint.refresh('rig1', root)
    expect((root.children[0] as THREE.Mesh).material).toBe(copy)
    paint.changePlayer()
    expect((root.children[0] as THREE.Mesh).material).toBe(material)
  })

  it('paints nothing with no outfit, and stays waiting on the background paint', () => {
    const { root, material } = armRig()
    const without = paintFor(root, armoryFor(null).armory, preparationFor(null))
    without.refresh('rig1', root)
    expect((root.children[0] as THREE.Mesh).material).toBe(material)
    expect(without.busy()).toBe(false)

    const armory = armoryFor({} as Dress)
    const paint = paintFor(root, armory.armory, preparationFor(null))
    paint.refresh('rig1', root)
    expect(paint.busy()).toBe(true)
    expect((root.children[0] as THREE.Mesh).material).toBe(material)
    expect(armory.paintArms).toHaveBeenCalledTimes(1)
  })

  it('paints the rig of a player in the default armor (no outfit ever comes), never leaving it raw', async () => {
    // A followed bot, a private profile or a signed-out install: no manifest, so no dress. The rig
    // stayed in its raw materials (flat pale, no textures) while third person painted the same gun.
    const { root, material } = armRig()
    const armory = armoryFor(null, true)
    const paint = paintFor(root, armory.armory, preparationFor(null), () => '3e070217')
    paint.refresh('rig1', root)
    expect(paint.busy()).toBe(true)
    expect(armory.paintArms).toHaveBeenCalledTimes(1)
    expect(armory.paintArms.mock.calls[0]).toEqual(['1', null, [material], '3e070217'])
    armory.resolve(coatFor(material))
    await tick()
    expect(paint.busy()).toBe(false)
    expect((root.children[0] as THREE.Mesh).material).not.toBe(material)
    // The same (file, no outfit) pair is not computed again.
    paint.refresh('rig1', root)
    expect(armory.paintArms).toHaveBeenCalledTimes(1)
  })

  it('applies the background paint on arrival, abandoned if the player changes first', async () => {
    const { root, material } = armRig()
    const armory = armoryFor({} as Dress)
    const paint = paintFor(root, armory.armory, preparationFor(null))
    paint.refresh('rig1', root)
    armory.resolve(coatFor(material))
    await tick()
    expect(paint.busy()).toBe(false)
    expect((root.children[0] as THREE.Mesh).material).not.toBe(material)

    const delayed = armRig()
    const armory2 = armoryFor({} as Dress)
    const paint2 = paintFor(delayed.root, armory2.armory, preparationFor(null))
    paint2.refresh('rig1', delayed.root)
    paint2.changePlayer()
    armory2.resolve(coatFor(delayed.material))
    await tick()
    expect(paint2.busy()).toBe(false)
    expect((delayed.root.children[0] as THREE.Mesh).material).toBe(delayed.material)
  })

  it('does not reject a coating computed on an already-dressed rig when a piece lands late', async () => {
    // The arm piece lands while the coat is still computing: `invalidate` drops the in-flight coat,
    // `refresh` recomputes it once on the dressed rig. Before the fix the fresh coat was
    // discarded because the rig was already registered as computed (busy false), so the arms
    // kept their neutral material until the next repaint — the first-person arms vanishing on
    // coat-ready, and again on every weapon switch while a coat was still loading.
    const { root, material } = armRig()
    const piece = armRig()
    root.add(piece.root.children[0]) // the piece lands while the coat is in flight
    const armory = armoryFor({} as Dress)
    const paint = paintFor(root, armory.armory, preparationFor(null))
    paint.refresh('rig1', root)
    expect(paint.busy('rig1')).toBe(true)
    // The coat was computed on the UNDRESSED rig and then invalidated: it must not land.
    armory.resolve(coatFor(material))
    await tick()
    expect((root.children[0] as THREE.Mesh).material).toBe(material)
    expect(paint.busy('rig1')).toBe(false)
    // The repaint, computed on the dressed rig, lands and is kept.
    const armory2 = armoryFor({} as Dress)
    const paint2 = paintFor(root, armory2.armory, preparationFor(null))
    paint2.refresh('rig1', root)
    expect(paint2.busy('rig1')).toBe(true)
    armory2.resolve(new Map([...coatFor(material), ...coatFor(piece.material)]))
    await tick()
    expect(paint2.busy('rig1')).toBe(false)
    expect((root.children[0] as THREE.Mesh).material).not.toBe(material)
    expect((root.children[1] as THREE.Mesh).material).not.toBe(piece.material)
  })

  it('keeps the applied coating on a rig while the new outfit\'s paint is computed', async () => {
    // A weapon switch to an unpainted rig computes its coat in the background: the LAST coat is
    // never replaced by a pending compute (the scene shows the rig painted, never gun-only), and
    // the new coat lands when it arrives.
    const a = armRig(), b = armRig()
    const armory = armoryFor({} as Dress)
    const paint = paintFor(a.root, armory.armory, preparationFor(null))
    paint.refresh('a', a.root)
    armory.resolve(coatFor(a.material))
    await tick()
    const copyA = (a.root.children[0] as THREE.Mesh).material as THREE.Material
    paint.refresh('b', b.root) // the switch: b's coat is computed in the background
    expect((b.root.children[0] as THREE.Mesh).material).toBe(b.material)
    expect((a.root.children[0] as THREE.Mesh).material).toBe(copyA)
    expect(paint.busy('a')).toBe(false)
    expect(paint.busy('b')).toBe(true)
    armory.resolve(coatFor(b.material))
    await tick()
    expect((a.root.children[0] as THREE.Mesh).material).toBe(copyA)
    expect((b.root.children[0] as THREE.Mesh).material).not.toBe(b.material)
    paint.changePlayer()
  })

  it('abandons a prepared coating that became stale, on the next refresh', async () => {
    // The prepared coat was computed on the undressed rig, so it does NOT include the piece's
    // material (which arrived since). The coat is therefore a subset of the rig's paintable
    // materials: `refresh` must drop it and recalculate on the dressed rig.
    const { root, material } = armRig()
    const piece = armRig()
    root.add(piece.root.children[0])
    // The stale coat: only the original material (computed before the piece landed).
    const stale = coatFor(material)
    const coats = new Map([['rig1', stale]])
    const preparation = { coat: (f: string) => coats.get(f) ?? null } as unknown as RigPreparation3d
    const abandon = vi.fn(() => { coats.delete('rig1') })
    ;(preparation as { abandon: unknown }).abandon = abandon
    const armory = armoryFor({} as Dress)
    const paint = paintFor(root, armory.armory, preparation)
    paint.refresh('rig1', root)
    expect(abandon).toHaveBeenCalledWith('rig1')
    expect(paint.busy('rig1')).toBe(true)
    // The fresh coat, computed on the dressed rig, lands and is kept.
    armory.resolve(new Map([...coatFor(material), ...coatFor(piece.material)]))
    await tick()
    expect(paint.busy('rig1')).toBe(false)
    expect((root.children[0] as THREE.Mesh).material).not.toBe(material)
    expect((root.children[1] as THREE.Mesh).material).not.toBe(piece.material)
  })

  it('invalidate forces a repaint on the next refresh', async () => {
    const { root, material } = armRig()
    const armory = armoryFor({} as Dress)
    const paint = paintFor(root, armory.armory, preparationFor(null))
    paint.refresh('rig1', root)
    expect(armory.paintArms).toHaveBeenCalledTimes(1)
    armory.resolve(coatFor(material))
    await tick()
    const copy = (root.children[0] as THREE.Mesh).material
    paint.invalidate('rig1')
    paint.refresh('rig1', root)
    expect(armory.paintArms).toHaveBeenCalledTimes(2)
    armory.resolve(coatFor(material))
    await tick()
    expect((root.children[0] as THREE.Mesh).material).not.toBe(copy)
  })
})
