// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * rigPaint3d.ts — PAINTING THE FOLLOWED PLAYER'S FIRST-PERSON RIG ARMS.
 *
 * The loaded rig is neutral; `RigPaint3d` applies the player's paint (coating and visor,
 * `SpartanArmory.paintArms`) by material COPY, onto the rig's arm materials and those of
 * pieces placed by `RigDressing3d`: the original stays the loader's. The (rig file, outfit)
 * pair avoids repainting every frame; each rig keeps its copies, and a generation counter
 * abandons a late-arriving paint when the player changes. A background-prepared coating
 * (`RigPreparation3d`) applies with no wait when it's ready; otherwise painting is computed in
 * the background. `invalidate` forces a repaint: pieces that just arrived carry materials the
 * applied paint doesn't cover. The rig's weapon paints from its own coating: `weaponKeyFor` names
 * its model key to `paintArms`. The applied coating stays on the rig WHILE the next one is
 * computed: the held weapon is never shown unpainted (the rig is often hidden — scope — when
 * repainting starts, and shows again before the new one arrives). Only the absence of an outfit
 * (or a player change) clears the previous one. Every rig part the paint does not cover (a textured
 * part, every part without an outfit) gets a baked copy (`bakedRigCopy`) through the same apply, so
 * the whole rig takes the map's baked light, CVW and k, linked before it goes on.
 */
import * as THREE from 'three'
import { compileIfCached, compileLate, drawLate } from './compileReady3d'
import { attachSkinned } from './armPieces3d'
import { ownMaterialsUnder } from './fpDepth3d'
import { measureSince, now } from './perf3d'
import type { LoadGate } from './loadGate3d'

import { armorMaterial } from './armorMaterial3d'
import type { Dress, SpartanArmory } from './armory3d'
import { isPaintedMaterial, samePaint } from './firstPersonArms3d'
import { bakedLightOf, CVW_FIRST_PERSON, setCvwFlags, type BakedLight } from './bakedLightShader'
import { copyPerProbe } from './lighting'
import type { Coat } from './armorCoat3d'
import { energyCopy, energyTintOf, isEnergized } from './energyField3d'
import type { RigPreparation3d } from './rigPreparation3d'
import { compileCloaked } from './warmup3d'
import { playerReflectionVariant, standardMaterials, withReflection } from './playerProbe3d'

/** What painting reads from `FirstPersonArms3d`. */
export interface SourcePaint {
  armory(): SpartanArmory | null
  xuid(): string | null
  /** The weapon model key of the rig with file `file`, null with no model loaded for it. */
  weaponKeyFor(file: string): string | null
  /** The background preparation: the ready coating, by rig file. */
  preparation: RigPreparation3d
  gate?: LoadGate
  /** The map's baked light, grafted onto painted copies (it composes with the painted material's patch). */
  baked?: BakedLight | null
  /**
   * Does the match have active camo? Then the painted copies are linked translucent too, the way
   * the followed player's camo draws them (`CamouflageRig3d`).
   */
  cloakable?: () => boolean
  /**
   * A rig material's own blend state while the followed player's camo holds it see-through
   * (`CamouflageRig3d.ownState`), undefined when it is not cloaked. A copy painted from a cloaked
   * material takes this state, never the cloaked one it was cloned in.
   */
  ownState?: (m: THREE.Material) => Readonly<{ transparent: boolean; depthWrite: boolean; opacity: number }> | undefined
  /**
   * A rig's paint (or its baked-only copies) is on: arm pieces waiting hidden for it
   * (`AWAITING_PAINT`) may show (`RigDressing3d.reveal`). Also called when there is nothing to put on.
   */
  landed?(root: THREE.Object3D): void
}

/**
 * RigPaint3d: applies the followed player's paint onto the first-person rigs; `changePlayer`
 * abandons an in-progress paint and restores the original materials. `invalidate` marks the rig
 * to redo WITHOUT clearing the applied coating: the next one replaces it on arrival.
 */
/** A rig as the paint holds it: its file (absent on a scratch rig), root, copies and paint state. */
interface PaintedRig {
  file?: string
  root: THREE.Object3D
  copies: Map<THREE.Material, THREE.Material>
  applying?: object | null
  coat?: Coat
}

export class RigPaint3d {
  private readonly rigs = new Map<string, PaintedRig & { file: string; outfit: Dress | null; busy: boolean; stale: boolean }>()
  private generation = 0
  private readonly copies = new Map<THREE.Material, THREE.Material>()
  private readonly source: SourcePaint
  /**
   * Rig roots whose translucent (cloaked) program has already linked once, kept across
   * `changePlayer`: a rig FILE stays the same object across a player switch (`FirstPersonArms3d`
   * caches it by file, not by player), so a program it already linked is still good. Without this,
   * `changePlayer` + the next `refresh` re-ran `compileCloaked` from scratch on every player switch
   * (same as a fresh rig), and a switch onto a player already in active camo showed the rig's own
   * arms and weapon in their stale, still-opaque program for as long as the relink took (the held
   * gadget never had this problem: its own cloak compile, heldEquipment3d.ts `HeldGadget.replace`,
   * runs once per model and is never reset by a player switch).
   */
  private readonly cloakCompiled = new WeakSet<THREE.Object3D>()
  /**
   * One baked-only copy per rig original (`bakedRigCopy`: the same for every player), made and
   * linked when the rig loads (`prepareBaked`), kept for the session. A player switch puts these on
   * while the new paint computes: before 2026-12-08 it restored the RAW loaded materials, whose
   * programs no load ever built, and each linked inside a draw (5 late links switching players on
   * Live Fire, rc.9; program keys ending `onBeforeCompile(){}`).
   */
  private readonly bakedShared = new Map<THREE.Material, THREE.Material>()
  /**
   * The previous player's painted copies, off the rigs but not yet disposed: the next player's
   * copies take the same program keys, and disposing these first released those programs, so the
   * next paint relinked them (about 20 on one switch). By rig file, each list disposed once that
   * rig's next paint is on (`disposeRetired`).
   */
  private readonly retired = new Map<string, THREE.Material[]>()
  /** One painted copy set per rig file, kept off the rigs so their programs stay linked (`holdPrograms`). */
  private readonly held = new Map<string, THREE.Material[]>()
  /** By rig file, the distinct part programs its hold covers (`heldSignatures`). */
  private readonly heldSigns = new Map<string, number>()

  constructor(source: SourcePaint) {
    this.source = source
  }

  /** Is the paint currently being computed (a switch must wait)? */
  busy(file?: string): boolean {
    // Painting covers the paint's compute and its programs' link (`apply`).
    const busy = (rig: { busy: boolean; applying?: object | null } | undefined) => !!rig && (rig.busy || !!rig.applying)
    return file ? busy(this.rigs.get(file)) : [...this.rigs.values()].some(busy)
  }

  /**
   * ownBlend gives `copy` the blend state `original` has of its own: a copy cloned while the camo
   * held `original` see-through would otherwise keep the camo after it ends, for every life (the
   * copy lands seconds later, often after the camo, and the camo never saw it).
   */
  private ownBlend(copy: THREE.Material, original: THREE.Material): void {
    const own = this.source.ownState?.(original)
    if (!own) return
    copy.transparent = own.transparent
    copy.depthWrite = own.depthWrite
    copy.opacity = own.opacity
  }

  /** A painted material's source material (its copy), itself if it isn't a copy. */
  sourceMaterial(material: THREE.Material): THREE.Material { return this.copies.get(material) ?? material }

  /**
   * The applied copies, painted and baked-only (`bakedRigCopy`; nothing without paint or baked
   * light): the environment probe attaches to them.
   */
  paintedMaterials(): THREE.Material[] { return [...this.copies.keys()] }

  /**
   * Arm pieces just arrived: the applied paint no longer covers them, it is redone on the next
   * `refresh`. The applied coating stays in place until the next one arrives: the rig's
   * weapon (often hidden by the scope here) is never shown with the neutral material.
   */
  invalidate(file: string): void {
    const rig = this.rigs.get(file)
    if (rig) rig.stale = true
  }

  /**
   * The player changes (or the view is released): abandons an in-progress paint and puts each rig
   * part's baked-only copy on (`bakedShared`, linked at load; the original where it has none). The
   * painted copies retire, each rig's disposed once its next paint is on (`retired`).
   */
  changePlayer(): void {
    this.generation++
    for (const rig of this.rigs.values()) this.retire(rig)
    this.rigs.clear()
  }

  /**
   * prepareBaked makes `root`'s baked-only copies (one per original, shared by every player) and
   * links them off the main thread, the rig's own materials back on after; resolves once linked,
   * null when there is nothing to link (no baked light, or every copy already made). Called by the
   * rig's load before the rig can show.
   */
  prepareBaked(root: THREE.Object3D): Promise<void> | null {
    const baked = this.source.baked
    if (!baked) return null
    const before: [THREE.Mesh, THREE.Material | THREE.Material[]][] = []
    let made = false
    const shared = (m: THREE.Material) => {
      const original = this.sourceMaterial(m)
      if (!needsBakedCopy(original)) return m
      let copy = this.bakedShared.get(original)
      if (!copy) {
        copy = bakedRigCopy(original, baked)
        this.bakedShared.set(original, copy)
        this.copies.set(copy, original)
        made = true
      }
      return copy
    }
    root.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || ownMaterialsUnder(object)) return
      before.push([object, object.material])
      object.material = Array.isArray(object.material) ? object.material.map(shared) : shared(object.material)
    })
    const linking = made ? compileLate(root) : null
    for (const [object, material] of before) object.material = material
    return linking
  }

  /** retire takes a rig's painted copies off (its baked-only copies on) and keeps them until that rig's next paint is on. */
  private retire(rig: PaintedRig & { file: string }): void {
    rig.applying = null // a paint still linking never lands
    const onSwitch = (m: THREE.Material) => {
      const original = rig.copies.get(m) ?? this.sourceMaterial(m)
      return this.bakedShared.get(original) ?? original
    }
    rig.root.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || ownMaterialsUnder(object)) return
      object.material = Array.isArray(object.material) ? object.material.map(onSwitch) : onSwitch(object.material)
    })
    if (rig.copies.size > 0) {
      const list = this.retired.get(rig.file)
      if (list) list.push(...rig.copies.keys())
      else this.retired.set(rig.file, [...rig.copies.keys()])
    }
    rig.copies.clear()
  }

  /**
   * Disposes rig `file`'s retired copies once its own new paint is on (its new copies then hold its
   * programs). Per rig: disposing every rig's at the first rig's landing (as before 2026-12-20)
   * released the programs only the other rigs' old copies held, while those rigs were still
   * unpainted, so each of them built its programs again on the main thread at the switch.
   */
  private disposeRetired(file: string | undefined): void {
    if (file === undefined) return
    const list = this.retired.get(file)
    if (!list) return
    this.retired.delete(file)
    for (const copy of list) { this.copies.delete(copy); copy.dispose() }
  }

  /**
   * refresh applies the followed player's paint onto rig `file`: nothing if the (file,
   * outfit) pair is already applied and the rig isn't invalid, or with no outfit. A prepared
   * coating applies with no wait; otherwise paint is computed in the background, abandoned if
   * the player changes before it lands. The previously applied coating stays on the rig during
   * this computation: it is replaced when the next one arrives, never cleared beforehand (the
   * held weapon is never shown unpainted).
   */
  refresh(file: string, root: THREE.Object3D): void {
    const xuid = this.source.xuid()
    const outfit = xuid ? this.source.armory()?.dress(xuid) ?? null : null
    const previous = this.rigs.get(file)
    if (previous && !previous.stale && samePaint(file, file, outfit, previous.outfit)) return
    const armory = this.source.armory()
    const repaint = !!outfit && !!armory && !!xuid
    if (previous) {
      // With no new coating to apply, the rig returns to neutral; otherwise the applied coating
      // waits for its replacement (inherited copies are disposed when it arrives).
      if (!repaint) this.remove(previous)
      this.rigs.delete(file)
    }
    const rig = { file, root, outfit, busy: false, stale: false, copies: new Map<THREE.Material, THREE.Material>(previous && repaint ? previous.copies : []) }
    this.rigs.set(file, rig)
    // Nothing to paint (no outfit, or no paintable part): the rig still takes the map's baked light
    // (`apply` with no coat: every part gets its baked copy, linked before it goes on).
    if (!repaint) { this.bakeOnly(rig); return }
    const materials = paintableMaterials(root, (m) => this.sourceMaterial(m))
    if (!materials.length) { this.bakeOnly(rig); return }
    // From here to the coat being ON is the load report's `fp-paint` step (`apply`'s land): a
    // step starting after ready is a rig shown plain while its paint ran.
    const started = now()
    const preparedCoat = this.source.preparation.coat(file)
    // A prepared coating is only used if it covers EXACTLY the materials to paint: pieces
    // placed after it was prepared carry their own materials (the coating doesn't know them),
    // or a rig already painted made them invisible (the coating still carries them). Either
    // way it's stale: the paint is recomputed.
    // A coat may carry MORE than the rig shows now: the player's arm pieces are in it before they
    // are placed (`RigPreparation3d`), so a superset still applies with no wait.
    if (preparedCoat && materials.length > 0 && materials.every((m) => preparedCoat.has(m))) {
      this.apply(rig, preparedCoat, started)
      return
    }
    if (preparedCoat) this.source.preparation.abandon(file)
    const generation = this.generation
    rig.busy = true
    const loading = armory
      .paintArms(xuid, outfit, materials, this.source.weaponKeyFor(file))
      .then((coat) => {
        // A computed coat lands only if it still covers EVERY paintable material of the rig: the
        // piece that arrived while it was in flight replaced the materials it was computed on,
        // and landing the stale coat would paint the old materials and leave the new ones
        // neutral. The guard keeps the last known-good coat on the rig meanwhile.
        if (!coat || generation !== this.generation || this.rigs.get(file) !== rig) return
        const materials = paintableMaterials(root, (m) => this.sourceMaterial(m))
        if (!materials.every((m) => coat.has(m))) return
        rig.stale = false
        this.apply(rig, coat, started)
      })
      .catch((error: unknown) => console.warn('3D replay: arm paint unavailable', error))
      .finally(() => {
        if (generation === this.generation && this.rigs.get(file) === rig) rig.busy = false
      })
    void (this.source.gate?.track(loading) ?? loading)
  }

  /**
   * graftExtraMaterial: the same light a rig part gets, for a material `original` that is not one of
   * the rig's own meshes (a weapon charm's own GLB material, `firstPersonCharmCopy`): the outfit's
   * already-computed coat (`rig.coat`, set by the last `apply`) when `original` carries a coating
   * style (`userData.style`, UNVERIFIED whether any charm's material does), else the baked-light-only
   * graft every unpainted rig part gets (`bakedRigCopy`), else a plain clone (no baked light
   * configured, or a non-standard material three's own lights never lit). Always returns a fresh
   * material (never `original` itself), so each charm copy keeps its own, independently disposable
   * instance — not registered into this rig's own `copies`/dispose tracking; the caller owns its
   * lifecycle (`FirstPersonArms3d`'s charm bookkeeping).
   */
  graftExtraMaterial(file: string, original: THREE.Material): THREE.Material {
    const rig = this.rigs.get(file)
    if (original instanceof THREE.MeshStandardMaterial && original.userData.style && rig?.coat) {
      const paintFor = rig.coat.get(original)
      if (paintFor) {
        const copy = armorMaterial(original, paintFor)
        this.ownBlend(copy, original)
        this.source.baked?.apply(copy)
        setCvwFlags(copy, CVW_FIRST_PERSON)
        return copy
      }
    }
    if (original instanceof THREE.MeshStandardMaterial && this.source.baked && needsBakedCopy(original)) {
      const copy = bakedRigCopy(original, this.source.baked)
      this.ownBlend(copy, original)
      return copy
    }
    return original.clone()
  }

  /** bakeOnly gives every part of a rig with no paint its baked copy (`apply` with an empty coat); nothing without baked light. */
  private bakeOnly(rig: { root: THREE.Object3D; copies: Map<THREE.Material, THREE.Material>; applying?: object | null }): void {
    if (this.source.baked) this.apply(rig, NO_COAT)
    else this.source.landed?.(rig.root)
  }

  /**
   * compileCloakedOnce links `root`'s translucent (cloaked) variant through `compileCloaked`, but
   * only the first time EVER for this root (`cloakCompiled`, never cleared by `changePlayer`): a
   * program already linked for a rig file stays good across a player switch, so repeating the link
   * only risks catching an already-cloaked viewer mid-relink (the known race, see `cloakCompiled`'s
   * own comment). False `cloakable` never marks the root compiled, so camo coming into the match
   * later still gets its first, real compile.
   */
  private compileCloakedOnce(root: THREE.Object3D, cloakable: boolean): Promise<void> | null {
    if (!cloakable || this.cloakCompiled.has(root)) return null
    this.cloakCompiled.add(root)
    return compileCloaked(root)
  }

  /** remove restores a rig's original materials and disposes of its painted copies. */
  private remove(rig: { root: THREE.Object3D; copies: Map<THREE.Material, THREE.Material>; applying?: object | null }): void {
    rig.applying = null // a paint still linking never lands
    const original = (m: THREE.Material) => rig.copies.get(m) ?? m
    rig.root.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || ownMaterialsUnder(object)) return
      object.material = Array.isArray(object.material) ? object.material.map(original) : original(object.material)
    })
    for (const copy of rig.copies.keys()) { this.copies.delete(copy); copy.dispose() }
    rig.copies.clear()
  }

  /**
   * apply applies the painted copies onto meshes whose material is in `coat`. Copies applied
   * before (inherited, the coating that was waiting for its replacement) stop being referenced:
   * they are disposed.
   */
  private apply(rig: PaintedRig, coat: Coat, started = now()): void {
    rig.coat = coat
    const previousCopies = [...rig.copies.keys()]
    const { before, after } = this.build(rig, coat)
    this.applyCopies(rig, before, after, previousCopies, started)
  }

  /**
   * build puts `coat`'s copies on `rig`'s meshes (registered in `copies` and `rig.copies`) and
   * answers each mesh's material before and after; the caller restores `before` or keeps `after`.
   */
  private build(rig: PaintedRig, coat: Coat): { before: [THREE.Mesh, THREE.Material | THREE.Material[]][]; after: [THREE.Mesh, THREE.Material | THREE.Material[]][] } {
    // The weapon's energy fields (the sword's blade) glow in the emissive swatch of the weapon's
    // own paint, never the armor's (`energyField3d`).
    const tint = energyTintOf(coat, (m) => !!m.userData.rigWeapon)
    const before: [THREE.Mesh, THREE.Material | THREE.Material[]][] = []
    const after: [THREE.Mesh, THREE.Material | THREE.Material[]][] = []
    // One baked copy per unpainted original (`needsBakedCopy`), shared by its meshes.
    const bakedCopies = new Map<THREE.Material, THREE.Material>()
    const baked = this.source.baked ?? null
    rig.root.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || ownMaterialsUnder(object)) return
      before.push([object, object.material])
      const paint = (m: THREE.Material) => {
        // The rig may carry the previous coating: the coating is read against the original
        // material (the coat's keys are the originals).
        const original = this.sourceMaterial(m)
        const paintFor = coat.get(original)
        if (!paintFor && tint && isEnergized(original)) {
          const field = energyCopy(original, tint)
          this.ownBlend(field, original)
          this.copies.set(field, original)
          rig.copies.set(field, original)
          return field
        }
        if (!paintFor && baked && needsBakedCopy(original)) {
          // A part the paint does not cover (a textured part, every part without an outfit): the
          // same baked light and CVW bits as a painted part, on a copy that keeps the original's
          // look and grafts (`copyPerProbe`). The original never had the baked graft, so three's
          // hemisphere light and the scene probe's IBL diffuse lit it; the graft replaces both
          // (FRAGMENT_APPLY), so it is not lit twice.
          let copy = bakedCopies.get(original)
          if (!copy) {
            copy = bakedRigCopy(original, baked)
            this.ownBlend(copy, original)
            bakedCopies.set(original, copy)
            this.copies.set(copy, original)
            rig.copies.set(copy, original)
          }
          return copy
        }
        if (!paintFor || !(original instanceof THREE.MeshStandardMaterial)) return m
        const copy = armorMaterial(original, paintFor)
        this.ownBlend(copy, original)
        this.source.baked?.apply(copy)
        // A first-person part: the game's CVW raises its probe and sky light (bakedLightShader
        // bakedCvw; Library indirect-scale.md Round 3).
        setCvwFlags(copy, CVW_FIRST_PERSON)
        this.copies.set(copy, original)
        rig.copies.set(copy, original)
        return copy
      }
      object.material = Array.isArray(object.material) ? object.material.map(paint) : paint(object.material)
      after.push([object, object.material])
    })
    return { before, after }
  }

  /**
   * holdPrograms: THE PROGRAMS A FOLLOW NEEDS, MADE AT LOAD. Painted copies of rig `file` linked for
   * the load's warm-up (its `stateCompiles`) in the states `apply` links: opaque, cloaked when the
   * match has camo, and under the level probe variant; then drawn once (`drawLate`), so a follow's
   * first draw does not build the draw's D3D executable either. The copies stay off the rig and are
   * kept for the session, so three never releases their programs and a follow's `compileIfCached`
   * finds them all: before, nothing painted a rig until someone was followed in first person, and
   * every first entry built its programs on the main thread, then waited on their link (`fp-paint`,
   * 6.8 to 10 s on Live Fire, 2026-12-20).
   *
   * `coat` covers every prepared player (the paint is uniforms only, `armorMaterial`'s one key), but
   * the program is not the coat's: it is each part's mesh and original material (`programSignature`).
   * The rig's own parts are the same for every player; each player's arm pieces (`pieces`, every
   * prepared player's piece scenes) are his own meshes, and a hold from ONE player's coat left every
   * other player's piece programs to his first entry (a second player's entry built them on the main
   * thread, `fp-paint` 1793 ms, Live Fire 2026-12-20). So one piece mesh per signature the rig does
   * not already cover is bound to the rig for the hold (`attachSkinned`) and taken off after.
   * Null when the rig is already held or nothing links.
   */
  holdPrograms(file: string, root: THREE.Object3D, coat: Coat, pieces: readonly THREE.Object3D[] = []): Promise<void> | null {
    if (this.held.has(file) || coat.size === 0) return null
    const covered = new Set<string>()
    const keysOf = (mesh: THREE.Mesh) => (Array.isArray(mesh.material) ? mesh.material : [mesh.material])
      .map((m) => { const original = this.sourceMaterial(m); return `${coat.has(original) ? 'paint' : 'own'}#${programSignature(mesh, original)}` })
    root.traverse((object) => {
      if (object instanceof THREE.Mesh && !ownMaterialsUnder(object)) for (const key of keysOf(object)) covered.add(key)
    })
    const bound: THREE.SkinnedMesh[] = []
    for (const scene of pieces) {
      scene.traverse((object) => {
        if (!(object instanceof THREE.SkinnedMesh)) return
        const keys = keysOf(object)
        if (keys.every((k) => covered.has(k))) return
        const mesh = attachSkinned(object, root)
        if (!mesh) return
        for (const k of keys) covered.add(k)
        bound.push(mesh)
      })
    }
    for (const mesh of bound) root.add(mesh)
    const rig: PaintedRig = { file, root, copies: new Map() }
    const { before, after } = this.build(rig, coat)
    const copies = [...rig.copies.keys()]
    // Off the shown rig's bookkeeping: these never go on a rig (`paintedMaterials`, `sourceMaterial`).
    for (const copy of copies) this.copies.delete(copy)
    this.held.set(file, copies)
    this.heldSigns.set(file, covered.size)
    const cloakable = this.source.cloakable?.() ?? false
    const all: (Promise<void> | null)[] = [compileLate(root), this.compileCloakedOnce(root, cloakable)]
    const variant = playerReflectionVariant()
    if (variant) {
      const painted = standardMaterials([root]).filter((m) => rig.copies.has(m))
      withReflection(painted, variant, () => {
        all.push(compileLate(root))
        if (cloakable) all.push(compileCloaked(root))
      })
    }
    for (const [object, material] of before) object.material = material
    // The compiles took their programs at the call: the bound pieces leave the rig now, and come
    // back for the draw only.
    for (const mesh of bound) mesh.removeFromParent()
    const linking = all.filter((p): p is Promise<void> => p !== null)
    const release = () => { for (const mesh of bound) mesh.skeleton.dispose() }
    if (linking.length === 0) { release(); return null }
    return Promise.all(linking).then(() => {
      try { if (this.held.get(file) === copies) this.drawHeld(root, after, bound) } finally { release() }
    })
  }

  /**
   * drawHeld draws a held copy set once on its rig (`drawLate`: the scene's lights, one pixel, every
   * other object hidden): the parts shown, the copies on and the bound pieces back for that draw,
   * all put back as they were after.
   */
  private drawHeld(root: THREE.Object3D, after: readonly [THREE.Mesh, THREE.Material | THREE.Material[]][], bound: readonly THREE.SkinnedMesh[]): void {
    for (const mesh of bound) root.add(mesh)
    const restore = after.map(([mesh]) => [mesh, mesh.material, mesh.visible] as const)
    try {
      for (const [mesh, material] of after) { mesh.material = material; mesh.visible = true }
      drawLate(after.map(([mesh]) => mesh))
    } finally {
      for (const [mesh, material, visible] of restore) { mesh.material = material; mesh.visible = visible }
      for (const mesh of bound) mesh.removeFromParent()
    }
  }

  /** heldCopies: the copies `holdPrograms` keeps for rig `file` (none: an empty list). */
  heldCopies(file: string): readonly THREE.Material[] { return this.held.get(file) ?? [] }

  /** heldSignatures: how many distinct part programs (`programSignature`) the hold of rig `file` covers. */
  heldSignatures(file: string): number { return this.heldSigns.get(file) ?? 0 }

  /** dispose frees the held copies (`holdPrograms`); the view is gone. */
  dispose(): void {
    for (const copies of this.held.values()) for (const copy of copies) copy.dispose()
    this.held.clear()
    this.heldSigns.clear()
  }

  /** applyCopies links `build`'s copies (or finds them cached) and puts them on (`apply`'s second half). */
  private applyCopies(rig: PaintedRig, before: [THREE.Mesh, THREE.Material | THREE.Material[]][], after: [THREE.Mesh, THREE.Material | THREE.Material[]][], previousCopies: THREE.Material[], started: number): void {
    const land = () => {
      for (const [object, material] of after) object.material = material
      measureSince('fp-paint', started)
      // Replaced copies are no longer on the rig: they are disposed. Those remaining on an
      // invisible mesh (default arms hidden by a piece, outside the coating) are kept: their
      // source material is painted, they're disposed when the rig is removed.
      for (const old of previousCopies) {
        let inUse = false
        rig.root.traverse((object) => {
          if (inUse || !(object instanceof THREE.Mesh)) return
          for (const m of Array.isArray(object.material) ? object.material : [object.material]) if (m === old) { inUse = true; return }
        })
        if (!inUse) { this.copies.delete(old); rig.copies.delete(old); old.dispose() }
      }
      this.disposeRetired(rig.file)
      // Pieces placed hidden for this paint show now, with it on (`AWAITING_PAINT`).
      this.source.landed?.(rig.root)
    }
    // Every program already in three's cache (a prepared player's paint, `RigPreparation3d`, its
    // copies' programs held by the retired copies), in the scene's state AND under the level probe
    // variant when there is one (below): on this frame, no baked frame between the two players.
    // rc.5 skipped this whenever a variant existed, which is every map with level probes: one grey
    // frame stayed on every switch (Live Fire, one player to another, 2026-12-08).
    const cloakableNow = this.source.cloakable?.() ?? false
    const variantNow = playerReflectionVariant()
    let cachedNow = compileIfCached(rig.root)
    if (cachedNow && variantNow) {
      const painted = standardMaterials([rig.root]).filter((m) => rig.copies.has(m))
      withReflection(painted, variantNow, () => { cachedNow = compileIfCached(rig.root) })
    }
    if (cachedNow) {
      land()
      const pending: Promise<void>[] = []
      const cloakedNow = this.compileCloakedOnce(rig.root, cloakableNow)
      if (cloakedNow) pending.push(cloakedNow)
      if (variantNow && cloakableNow) {
        const painted = standardMaterials([rig.root]).filter((m) => rig.copies.has(m))
        withReflection(painted, variantNow, () => { const c = compileCloaked(rig.root); if (c) pending.push(c) })
      }
      if (pending.length > 0) {
        const all = Promise.all(pending).then(() => undefined)
        void (this.source.gate?.track(all) ?? all)
      }
      return
    }
    // The painted materials are linked off the main thread (the warm-up ran before the paint)
    // BEFORE they go on: the rig keeps the materials it shows until then. Put on at once, the
    // shown rig's next draw waited on the link (1.4 and 3 s after ready, Breaker 2026-11-30).
    const compiled = compileLate(rig.root)
    if (!compiled) { land(); return }
    // With camo in the match, the translucent variant too: left to the camo's first frame, the
    // rig's translucent programs linked inside a draw (`mat_28f4f7ce`, 3.6 s while shown, Breaker
    // 2026-11-30). The paint goes on after the OPAQUE link alone: waiting on the translucent one
    // too left the rig in its plain materials for seconds at every repaint (a player switch, a
    // return to first person: Jordan, Breaker 2026-11-30, the Bandit and hands flat tan), since
    // each new program costs seconds in WebView2's GPU process. The load still waits for both.
    const cloakable = this.source.cloakable?.() ?? false
    const cloaked = this.compileCloakedOnce(rig.root, cloakable)
    // The level probe the rig draws under inside a level volume (`firstPersonReflectionAt`: one
    // probe texture, never the atlas), when its prefiltered size is not the captured probes'. The
    // painted copies link here with no probe (the scene's, 1024 high); the rig's first frame in a
    // volume gave them the level's 256 and linked inside the draw (`mat_185562f4`, 5.1 s after
    // ready in the exposure meter's draw, Streets d2d08aa2 2026-12-01). The paint goes on after
    // both opaque links: in a volume, its next frame draws the level state.
    const variant = playerReflectionVariant()
    const opaques: (Promise<void> | null)[] = [compiled]
    const rest: (Promise<void> | null)[] = [cloaked]
    if (variant) {
      const painted = standardMaterials([rig.root]).filter((m) => rig.copies.has(m))
      withReflection(painted, variant, () => {
        opaques.push(compileLate(rig.root))
        // Unconditional, never memoized: the probe just changed the materials' envMap, a state
        // `compileCloakedOnce`'s "already linked" never saw — this IS a new program, every time.
        if (cloakable) rest.push(compileCloaked(rig.root))
      })
    }
    for (const [object, material] of before) object.material = material
    const token = {}
    rig.applying = token
    const linking = opaques.filter((p): p is Promise<void> => p !== null)
    const opaque = linking.length > 1 ? Promise.all(linking).then(() => undefined) : compiled
    const landed = opaque.then(() => { if (rig.applying === token) { rig.applying = null; land() } })
    const others = rest.filter((p): p is Promise<void> => p !== null)
    const settled = others.length > 0 ? Promise.all([landed, ...others]).then(() => undefined) : landed
    // The load waits for the paint to be ON, not only computed: tracked from inside the paint's
    // own tracked promise, the gate never sees a gap between the two. Untracked, the match showed
    // the first-person weapon in its plain materials while the copies linked (Jordan, Breaker
    // 2026-11-30: "my gun was still untextured").
    void (this.source.gate?.track(settled) ?? settled)
  }
}

/** The coat of a rig with no paint: `apply` then only bakes (`bakeOnly`). */
const NO_COAT: Coat = new Map()

/**
 * `userData` flag of an arm piece placed hidden (`RigDressing3d`) until the rig's paint covering it
 * has landed: painted though not visible, so it never shows in its raw material.
 */
export const AWAITING_PAINT = 'it3dAwaitingPaint'

/**
 * needsBakedCopy: a rig material the paint does not cover that still needs the map's baked light:
 * a lit standard material (MeshStandardMaterial or MeshPhysicalMaterial) without a baked graft of
 * its own. Left alone: energy fields (self-lit additive glow, `energyField3d`), anything already
 * grafted (`bakedLightOf`), and every non-standard material (a sight's lens, a basic glow or
 * counter), which three's lights never lit.
 */
export function needsBakedCopy(material: THREE.Material): material is THREE.MeshStandardMaterial {
  return material instanceof THREE.MeshStandardMaterial && !isEnergized(material) && !bakedLightOf(material)
}

/**
 * bakedRigCopy: `original`'s first-person baked copy: the same look and compile hooks
 * (`copyPerProbe`), the map's baked light and the first-person CVW bits, as a painted part takes them.
 */
export function bakedRigCopy(original: THREE.MeshStandardMaterial, baked: BakedLight): THREE.MeshStandardMaterial {
  const copy = copyPerProbe(original)
  baked.apply(copy)
  setCvwFlags(copy, CVW_FIRST_PERSON)
  return copy
}

/** The texture slots whose presence and uv channel enter three's program key (r170 `getParameters`). */
const SIGNATURE_MAPS = [
  'map', 'alphaMap', 'lightMap', 'aoMap', 'bumpMap', 'normalMap', 'displacementMap', 'emissiveMap', 'metalnessMap',
  'roughnessMap', 'envMap', 'clearcoatMap', 'clearcoatNormalMap', 'clearcoatRoughnessMap', 'iridescenceMap',
  'iridescenceThicknessMap', 'sheenColorMap', 'sheenRoughnessMap', 'specularIntensityMap', 'specularColorMap',
  'transmissionMap', 'thicknessMap', 'anisotropyMap',
] as const
/** The physical lobes three switches on by a value above zero. */
const SIGNATURE_LOBES = ['clearcoat', 'iridescence', 'sheen', 'transmission', 'anisotropy', 'dispersion'] as const

/**
 * programSignature: what of a rig part (`mesh` drawing `material`, the ORIGINAL: its painted or baked
 * copy is made from it the same way for every player) decides the program three builds for its copy
 * and the draw's vertex layout, from three r170's program key (`WebGLPrograms.getParameters` /
 * `getProgramCacheKey`): the material's type, own key and defines, which texture slots it fills and
 * on which uv channel, its normal map type, side, blending, alpha test/hash, vertex colors, flat
 * shading, fog, tone mapping, dithering and physical lobes; the mesh's skinning, instancing and
 * morph targets; and the geometry's attributes (tangents, uv1-3, color size). The paint itself is
 * uniforms (`armorMaterial`) and the scene's lights, probe and output are the same for every part,
 * so two parts with one signature share their programs. Never a texture's or a paint's identity.
 */
export function programSignature(mesh: THREE.Mesh, material: THREE.Material): string {
  const m = material as unknown as Record<string, unknown>
  const geometry = mesh.geometry
  const parts: unknown[] = [material.type, material.customProgramCacheKey(), JSON.stringify(material.defines ?? {})]
  for (const slot of SIGNATURE_MAPS) {
    const texture = m[slot] as THREE.Texture | null | undefined
    parts.push(texture ? `${slot}@${texture.channel}` : '')
  }
  for (const lobe of SIGNATURE_LOBES) parts.push((Number(m[lobe]) || 0) > 0)
  parts.push(
    m.normalMapType, material.side, material.transparent, material.blending, material.alphaTest > 0, material.alphaHash,
    material.alphaToCoverage, material.vertexColors, m.flatShading, material.premultipliedAlpha, material.dithering,
    m.fog, material.toneMapped, m.wireframe,
    (mesh as THREE.SkinnedMesh).isSkinnedMesh === true, (mesh as THREE.InstancedMesh).isInstancedMesh === true,
    (mesh as { isBatchedMesh?: boolean }).isBatchedMesh === true, mesh.receiveShadow,
    Object.keys(geometry.morphAttributes).sort().map((k) => `${k}${geometry.morphAttributes[k].length}`).join('+'),
    geometry.morphTargetsRelative,
    Object.keys(geometry.attributes).sort().map((k) => `${k}${geometry.getAttribute(k).itemSize}`).join('+'),
  )
  return parts.join('|')
}

/**
 * paintableMaterials: the root's visible arm materials (raw masks, style), each once: the
 * rig's and those of placed pieces. `source` maps an applied copy back to its original material
 * (the coating is computed on originals, even if the rig still carries the previous coating).
 */
function paintableMaterials(root: THREE.Object3D, source: (m: THREE.Material) => THREE.Material = (m) => m): THREE.Material[] {
  const result: THREE.Material[] = []
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || !(object.visible || object.userData[AWAITING_PAINT] === true) || ownMaterialsUnder(object)) return
    for (const m of Array.isArray(object.material) ? object.material : [object.material]) {
      const original = source(m)
      if (isPaintedMaterial(original) && original.userData.style && !result.includes(original)) result.push(original)
    }
  })
  return result
}
