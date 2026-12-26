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
import { compileIfCached, compileLate } from './compileReady3d'
import { attachSkinned } from './armPieces3d'
import { FP_OWN_MATERIALS_MARK, ownMaterialsUnder } from './fpDepth3d'
import { measureSince, now } from './perf3d'
import type { LoadGate } from './loadGate3d'

import { armorMaterial } from './armorMaterial3d'
import type { Dress, SpartanArmory } from './armory3d'
import { isPaintedMaterial, samePaint } from './firstPersonArms3d'
import { bakedLightOf, CVW_FIRST_PERSON, setCvwFlags, type BakedLight } from './bakedLightShader'
import { copyPerProbe } from './lighting'
import type { Coat } from './armorCoat3d'
import { energyCopy, energyTintOf, isEnergized } from './energyField3d'
import type { PreparedPaint, RigPreparation3d } from './rigPreparation3d'
import { compileCloaked } from './warmup3d'
import { markProbeRecipient, playerReflectionVariant, standardMaterials, withReflection } from './playerProbe3d'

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
  /**
   * EVERY PLAYER'S COPIES, KEPT FOR THE SESSION: by coat (one per player and rig file, the same
   * object while his dress is), each original's painted or energy-field copy. three keeps a
   * material's programs on the material itself (`materialProperties.programs`), so a NEW copy runs
   * getProgram and onBeforeCompile and sets up its uniforms at its first draw even when the GL
   * program exists (a second player's entry, 0.65 to 1.1 s of `fp-paint`, Live Fire 2026-12-20).
   * Made, linked and drawn at load (`holdPrograms`), a follow puts these same objects back on.
   */
  private readonly coatCopies = new Map<Coat, Map<THREE.Material, THREE.Material>>()
  /** Copies kept for the session (`coatCopies`, `bakedShared`): never disposed by a switch. */
  private readonly kept = new WeakSet<THREE.Material>()
  /** Copies made this session (`madeCopies`). */
  private made = 0
  /** By rig file, the hidden meshes carrying the held copies until the warm-up has drawn them (`holdPrograms`). */
  private readonly standIns = new Map<string, StandIns>()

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
  paintedMaterials(): THREE.Material[] {
    // The copies on the rigs now and the baked ones a switch puts on: every player's kept copy set
    // (`coatCopies`) is not walked each frame.
    const out = new Set<THREE.Material>(this.bakedShared.values())
    for (const rig of this.rigs.values()) for (const copy of rig.copies.keys()) out.add(copy)
    return [...out]
  }

  /**
   * eachPainted calls `f` on every material of `paintedMaterials`, building no list (it runs every picture).
   * A baked copy also on a rig comes twice: `f` must stand it.
   */
  eachPainted(f: (material: THREE.Material) => void): void {
    for (const copy of this.bakedShared.values()) f(copy)
    for (const rig of this.rigs.values()) for (const copy of rig.copies.keys()) f(copy)
  }

  /**
   * paintStamp moves when the copies `eachPainted` visits may have: what is written to all of them every
   * picture need not be written again while it stands. Cheap, so not exact (two sets of one size swapped
   * within a player's own repaint): a caller also writes again every few pictures.
   */
  paintStamp(): number {
    let n = this.made * 1e6 + this.generation * 1e4 + this.bakedShared.size
    for (const rig of this.rigs.values()) n += rig.copies.size * 100
    return n
  }

  /** madeCopies: how many material copies the paint has made this session (a follow onto a player held at load makes none). */
  madeCopies(): number { return this.made }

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
      const known = this.bakedShared.has(original)
      const copy = this.sharedBaked(original, baked)
      if (!known) made = true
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

  /** sharedBaked: `original`'s one baked-only copy (`bakedShared`), made on first ask and kept. */
  private sharedBaked(original: THREE.MeshStandardMaterial, baked: BakedLight): THREE.Material {
    let copy = this.bakedShared.get(original)
    if (!copy) {
      copy = bakedRigCopy(original, baked)
      markProbeRecipient(copy, 'first')
      this.bakedShared.set(original, copy)
      this.copies.set(copy, original)
      this.kept.add(copy)
      this.made++
    }
    return copy
  }

  /** copiesOf: the kept copies of `coat`, by original (`coatCopies`). */
  private copiesOf(coat: Coat): Map<THREE.Material, THREE.Material> {
    let cache = this.coatCopies.get(coat)
    if (!cache) this.coatCopies.set(coat, (cache = new Map()))
    return cache
  }

  /** release disposes a copy a rig let go of, unless it is kept for the session (`kept`). */
  private release(copy: THREE.Material): void {
    if (this.kept.has(copy)) return
    this.copies.delete(copy)
    copy.dispose()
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
    for (const copy of list) this.release(copy)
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
    // A player in the default armor never gets a dress: his rig paints without one (each list's
    // default style, `paintArms`). Waiting for an outfit left it raw: flat, pale, no textures.
    const repaint = !!armory && !!xuid && (!!outfit || armory.defaultArmor(xuid))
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
      this.apply(rig, preparedCoat, started, true)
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
    for (const copy of rig.copies.keys()) this.release(copy)
    rig.copies.clear()
  }

  /**
   * apply applies the painted copies onto meshes whose material is in `coat`. Copies applied
   * before (inherited, the coating that was waiting for its replacement) stop being referenced:
   * they are disposed, unless kept (`kept`: a prepared player's, `coatCopies`).
   */
  private apply(rig: PaintedRig, coat: Coat, started = now(), keepCopies = false): void {
    rig.coat = coat
    const previousCopies = [...rig.copies.keys()]
    const { before, after } = this.build(rig, coat, keepCopies)
    this.applyCopies(rig, before, after, previousCopies, started)
  }

  /**
   * build puts `coat`'s copies on `rig`'s meshes (registered in `copies` and `rig.copies`) and
   * answers each mesh's material before and after; the caller restores `before` or keeps `after`.
   * `keepCopies` (a prepared player's coat, the same object at every follow): his kept copies
   * (`coatCopies`), made once for the session; otherwise (a coat computed at the follow) fresh
   * copies, disposed once replaced. One copy per original either way, shared by its meshes.
   */
  private build(rig: PaintedRig, coat: Coat, keepCopies: boolean): { before: [THREE.Mesh, THREE.Material | THREE.Material[]][]; after: [THREE.Mesh, THREE.Material | THREE.Material[]][] } {
    // The weapon's energy fields (the sword's blade) glow in the emissive swatch of the weapon's
    // own paint, never the armor's (`energyField3d`).
    const tint = energyTintOf(coat, (m) => !!m.userData.rigWeapon)
    const before: [THREE.Mesh, THREE.Material | THREE.Material[]][] = []
    const after: [THREE.Mesh, THREE.Material | THREE.Material[]][] = []
    const baked = this.source.baked ?? null
    const kept = keepCopies ? this.copiesOf(coat) : new Map<THREE.Material, THREE.Material>()
    const keep = (copy: THREE.Material, original: THREE.Material) => {
      markProbeRecipient(copy, 'first')
      kept.set(original, copy)
      this.copies.set(copy, original)
      if (keepCopies) this.kept.add(copy)
      this.made++
      return copy
    }
    rig.root.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || ownMaterialsUnder(object)) return
      before.push([object, object.material])
      const paint = (m: THREE.Material) => {
        // The rig may carry the previous coating: the coating is read against the original
        // material (the coat's keys are the originals).
        const original = this.sourceMaterial(m)
        const paintFor = coat.get(original)
        if (!paintFor && tint && isEnergized(original)) {
          let field = kept.get(original)
          if (!field) {
            field = energyCopy(original, tint)
            this.ownBlend(field, original)
            keep(field, original)
          }
          rig.copies.set(field, original)
          return field
        }
        if (!paintFor && baked && needsBakedCopy(original)) {
          // A part the paint does not cover (a textured part, every part without an outfit): the
          // same baked light and CVW bits as a painted part, on a copy that keeps the original's
          // look and grafts (`copyPerProbe`). The original never had the baked graft, so three's
          // hemisphere light and the scene probe's IBL diffuse lit it; the graft replaces both
          // (FRAGMENT_APPLY), so it is not lit twice. The same for every player: the shared one.
          const copy = this.sharedBaked(original, baked)
          rig.copies.set(copy, original)
          return copy
        }
        if (!paintFor || !(original instanceof THREE.MeshStandardMaterial)) return m
        let copy = kept.get(original)
        if (!copy) {
          copy = armorMaterial(original, paintFor)
          this.ownBlend(copy, original)
          this.source.baked?.apply(copy)
          // A first-person part: the game's CVW raises its probe and sky light (bakedLightShader
          // bakedCvw; Library indirect-scale.md Round 3).
          setCvwFlags(copy, CVW_FIRST_PERSON)
          keep(copy, original)
        }
        rig.copies.set(copy, original)
        return copy
      }
      object.material = Array.isArray(object.material) ? object.material.map(paint) : paint(object.material)
      after.push([object, object.material])
    })
    return { before, after }
  }

  /**
   * holdPrograms: EVERY PLAYER'S PAINT OF RIG `file`, MADE AT LOAD. For each prepared player
   * (`prepared`: his coat and his arm pieces' scenes), his own copies (`coatCopies`: the same
   * objects his follow puts on) are made, linked for the load's warm-up (its `stateCompiles`) in the
   * states `apply` links (opaque, cloaked when the match has camo, and under the level probe
   * variant), and left on hidden stand-ins under the rig (`standIns`) until the warm-up has drawn
   * them (`releaseStandIns`): the warm-up's render shows every object under the loaded rigs, in the
   * scene pass and the after-occlusion pass alike, so each copy's first draw is paid at load.
   *
   * Before: nothing painted a rig until someone was followed in first person (`fp-paint` 6.8 to
   * 10 s on Live Fire, 2026-12-20); then one copy set per rig held the GL programs, but each entry
   * still made its player's copies NEW, and three keeps a material's programs on the material
   * (`materialProperties.programs`): getProgram, onBeforeCompile and the first draw's uniform set-up
   * ran again for every part (0.65 to 1.1 s of `fp-paint` per entry, Live Fire 2026-12-20).
   *
   * Memory: material objects only, one per painted original (the rig's own arm and weapon parts
   * and that player's pieces) per player per rig file, no texture (the masks and gradients are the
   * library's, `armorMaterial`); the baked-only copies are shared (`bakedShared`). The stand-ins
   * are meshes over the rig's own geometry and skeleton (pieces bound to the rig's bones,
   * `attachSkinned`), removed after the warm-up. Null when the rig is already held or nothing links.
   */
  holdPrograms(file: string, root: THREE.Object3D, prepared: readonly PreparedPaint[]): Promise<void> | null {
    if (this.held.has(file) || !prepared.some((p) => p.coat.size > 0)) return null
    const copies = new Set<THREE.Material>()
    const stand: StandIns = { proxies: [], bound: [] }
    for (const { coat, pieces } of prepared) {
      if (coat.size === 0) continue
      const mine: THREE.SkinnedMesh[] = []
      for (const scene of pieces) {
        scene.traverse((o) => {
          if (!(o instanceof THREE.SkinnedMesh)) return
          const mesh = attachSkinned(o, root)
          if (mesh) mine.push(mesh)
        })
      }
      for (const mesh of mine) root.add(mesh)
      const rig: PaintedRig = { file, root, copies: new Map() }
      const { before, after } = this.build(rig, coat, true)
      for (const copy of rig.copies.keys()) copies.add(copy)
      const bound = new Set<THREE.Object3D>(mine)
      for (const [mesh, material] of after) {
        if (bound.has(mesh)) continue // a bound piece carries its copies itself
        const proxy = standIn(mesh, material)
        if (proxy) stand.proxies.push(proxy)
      }
      for (const [object, material] of before) if (!bound.has(object)) object.material = material
      for (const mesh of mine) {
        mesh.visible = false
        mesh.userData[FP_OWN_MATERIALS_MARK] = true
        stand.bound.push(mesh)
      }
    }
    this.held.set(file, [...copies])
    this.standIns.set(file, stand)
    const cloakable = this.source.cloakable?.() ?? false
    const all: (Promise<void> | null)[] = [compileLate(root), this.compileCloakedOnce(root, cloakable)]
    const variant = playerReflectionVariant()
    if (variant) {
      const painted = standardMaterials([root]).filter((m) => copies.has(m))
      withReflection(painted, variant, () => {
        all.push(compileLate(root))
        if (cloakable) all.push(compileCloaked(root))
      })
    }
    const linking = all.filter((p): p is Promise<void> => p !== null)
    return linking.length > 0 ? Promise.all(linking).then(() => undefined) : null
  }

  /**
   * releaseStandIns: the load's warm-up has drawn every held copy (`holdPrograms`): the stand-ins
   * leave the rigs (the copies stay, kept for the session).
   */
  releaseStandIns(): void {
    for (const { proxies, bound } of this.standIns.values()) {
      for (const mesh of proxies) mesh.removeFromParent()
      for (const mesh of bound) { mesh.removeFromParent(); mesh.skeleton.dispose() }
    }
    this.standIns.clear()
  }

  /** heldCopies: the copies `holdPrograms` made and keeps for rig `file`, every player's (none: an empty list). */
  heldCopies(file: string): readonly THREE.Material[] { return this.held.get(file) ?? [] }

  /** dispose frees every kept copy (`coatCopies`, `bakedShared`) and the stand-ins; the view is gone. */
  dispose(): void {
    this.releaseStandIns()
    for (const cache of this.coatCopies.values()) for (const copy of cache.values()) copy.dispose()
    for (const copy of this.bakedShared.values()) copy.dispose()
    this.coatCopies.clear()
    this.bakedShared.clear()
    this.held.clear()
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
        if (!inUse) { rig.copies.delete(old); this.release(old) }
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
      // Kept copies were linked cloaked under the level probe at load (`holdPrograms`): relinking
      // them here only bumped their versions (`withCamouflage`) for nothing.
      const allKept = [...rig.copies.keys()].every((m) => this.kept.has(m))
      if (variantNow && cloakableNow && !allKept) {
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

/** A rig's held stand-ins (`holdPrograms`): meshes over its own parts, and its players' bound pieces. */
interface StandIns { proxies: THREE.Mesh[]; bound: THREE.SkinnedMesh[] }

/**
 * standIn: a hidden mesh beside rig part `mesh` (same parent, transform, geometry, skeleton, layers
 * and shadow flags) drawing `material`, so one player's copies are linked and drawn at load while
 * the part keeps its own; marked as keeping its materials (`FP_OWN_MATERIALS_MARK`), so the paint,
 * the dressing and a follow's walk of the rig leave it alone. Null for a part with no parent.
 */
function standIn(mesh: THREE.Mesh, material: THREE.Material | THREE.Material[]): THREE.Mesh | null {
  if (!mesh.parent) return null
  const skinned = mesh instanceof THREE.SkinnedMesh
  const proxy = skinned ? new THREE.SkinnedMesh(mesh.geometry, material) : new THREE.Mesh(mesh.geometry, material)
  if (skinned) {
    const source = mesh as THREE.SkinnedMesh
    const target = proxy as THREE.SkinnedMesh
    target.bindMode = source.bindMode
    target.bind(source.skeleton, source.bindMatrix)
  }
  proxy.position.copy(mesh.position)
  proxy.quaternion.copy(mesh.quaternion)
  proxy.scale.copy(mesh.scale)
  proxy.matrixAutoUpdate = mesh.matrixAutoUpdate
  proxy.matrix.copy(mesh.matrix)
  proxy.layers.mask = mesh.layers.mask
  proxy.castShadow = mesh.castShadow
  proxy.receiveShadow = mesh.receiveShadow
  proxy.renderOrder = mesh.renderOrder
  proxy.frustumCulled = false
  proxy.visible = false
  proxy.userData[FP_OWN_MATERIALS_MARK] = true
  mesh.parent.add(proxy)
  return proxy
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
