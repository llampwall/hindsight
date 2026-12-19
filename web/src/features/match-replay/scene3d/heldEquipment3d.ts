// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * heldEquipment3d.ts — THE EQUIPMENT A PLAYER CARRIES, DRAWN ON THEIR BODY: the game hangs an
 * equipment's gadget (the pickup's own model, `weaponModels3d.model(family)`) on a marker of the
 * Spartan while it is carried (`equipment` on the belt, `backpack`), and on another one while it
 * is used (`left_grip` in the left hand, `knockback_attach` on the left forearm). Decoded in
 * `docs/EQUIPMENT-HELD.md`.
 *
 * THE DATA is the weapon library index's (`internal/weapons/held_equipment.go`): `body_markers`
 * (per marker name, each instance's bone and its frame in that bone's local space, GLB axes, with
 * the left forearm armor permutation it belongs to) and `held_equipment` (per family, the carried
 * and use marker names). The grapple's comes from its pickup's own `sofa` (its attached object
 * rides `l_lower_arm`, carried and used alike, `readSofaHeld`). The thruster is in neither:
 * `INFERRED_HELD` places it (INFERRED from references, to confirm against the game).
 *
 * THE GADGET's origin sits on the marker's frame, the way the game attaches an object to a
 * marker. It is a static copy: the gadget's own animation (its `jmad`) is not played.
 */
import * as THREE from 'three'

import type { Coat } from './armorCoat3d'
import { applyWeaponCoating, cloakOpacity } from './avatar3d'
import type { ClipMix } from './clipSample3d'
import { FP_OWN_MATERIALS_MARK, FP_SQUISH_DEFINE, isFirstPersonView, squishMaterial } from './fpDepth3d'
import { IndexField, type FetchJson } from './indexField3d'
import { parsePadOffsets, type PadOffset } from './padOffsets3d'
import { drawOnce } from './singlePass3d'
import { compileCloaked } from './warmup3d'

/** One instance of a body marker: its bone and its frame in that bone's local space (GLB axes). */
export interface BodyMarker {
  readonly bone: string
  readonly p: THREE.Vector3
  readonly q: THREE.Quaternion
  /** The region and permutation (StringIDs, 8 hex digits) the instance belongs to; '' for every armor. */
  readonly region: string
  readonly permutation: string
}

/** Where a family's gadget hangs: the body marker while carried, and while used ('' for none). */
export interface HeldPlacement {
  readonly carried: string
  readonly use: string
}

export interface HeldTables {
  readonly markers: ReadonlyMap<string, readonly BodyMarker[]>
  readonly held: ReadonlyMap<string, HeldPlacement>
  /** Per equipment model key, the gadget's own attach marker in model space (held_attach); empty from an older library. */
  readonly attach: ReadonlyMap<string, PadOffset>
}

/** How a gadget copy looks: its attach marker, its paint, and a hook for each of its materials. */
export interface GadgetLook {
  /** The gadget model's library key (its effects, gadget_effects, are keyed by it). */
  readonly key?: string | null
  /** The equipment family (its gadget's effects are those of the family's variant, held_equipment). */
  readonly family?: string | null
  readonly attach: PadOffset | null
  readonly coat: Coat | null
  readonly prepare?: (m: THREE.Material) => void
}

const NO_LOOK: GadgetLook = { attach: null, coat: null }

/** A marker at the bone's own frame: where a load-time warm copy hangs (its pose draws nothing on screen). */
export const ORIGIN_MARKER: BodyMarker = { bone: '', p: new THREE.Vector3(), q: new THREE.Quaternion(), region: '', permutation: '' }

/**
 * carriedFamilies: the equipment families the match's players carry (each `abilities` entry's rank
 * through `abilityLabels`), deduplicated in first-seen order. Their gadgets hang on the body while
 * carried (`showCarried`), so the load warms each one's carried look before the match shows.
 */
export function carriedFamilies(doc: { readonly abilities?: readonly { readonly r: number }[]; readonly abilityLabels?: Readonly<Record<string, { readonly family?: string } | undefined>> }): string[] {
  const out = new Set<string>()
  for (const a of doc.abilities ?? []) {
    const family = doc.abilityLabels?.[String(a.r)]?.family
    if (family) out.add(family)
  }
  return [...out]
}

/**
 * gadgetPose: the gadget's frame in its bone, written in p and q: its attach marker (ttach,
 * model space) lined up with the body marker's frame (marker), the way the game attaches an
 * object by its own marker; without one, its origin sits on the body marker.
 */
export function gadgetPose(marker: BodyMarker, attach: PadOffset | null, p: THREE.Vector3, q: THREE.Quaternion): void {
  if (!attach) {
    p.copy(marker.p)
    q.copy(marker.q)
    return
  }
  // body * inverse(attach): turned by body.q * attach.q^-1, its attach point on the body marker.
  q.copy(attach.q).invert().premultiply(marker.q)
  p.copy(attach.p).negate().applyQuaternion(q).add(marker.p)
}

/**
 * INFERRED placements of the families the index does not cover: the thruster on the lower back
 * (the Spartan's `fx_back_lower` marker, where its burst would leave; references show the module
 * on the lower back). The grapple is not here: its sofa names `l_lower_arm` (index schema 62); the
 * repulsor's `knockback_attach` it borrowed before turned it about 140 degrees and off the arm.
 */
export const INFERRED_HELD: Readonly<Record<string, HeldPlacement>> = {
  thruster: { carried: 'fx_back_lower', use: '' },
}

/**
 * stays: does family placement `p` keep its gadget on one marker from pickup to use (the sofa's
 * attached object has no secondary parent marker: the grapple on `l_lower_arm`)? Such a gadget
 * is on the arm the first-person rig draws while carried, not only during its use clip.
 */
export function staysOnUseMarker(p: HeldPlacement | null): boolean {
  return !!p && !!p.use && p.carried === p.use
}

/**
 * activationPlaying: does the frame's mix play third-person activation `action` (an over layer of
 * weight above 0 whose clip is `<mode>:<class>:<action>` or `any:any:<action>`, `clipSelect3d.activationClip`)?
 * While it plays, the sofa moves the gadget to its secondary parent marker (`HeldPlacement.use`:
 * Camo `2bfccb4a` and Overshield `06e8fb6c` from the belt to `left_grip`, docs/EQUIPMENT-HELD.md),
 * as the first-person rig does for its use clip (`FirstPersonArms3d.showGadget`).
 */
export function activationPlaying(mix: Pick<ClipMix, 'over' | 'overCount'> | null | undefined, action: string | null | undefined): boolean {
  if (!mix || !action) return false
  const tail = `:${action}`
  for (let i = 0; i < mix.overCount; i++) {
    const l = mix.over[i]
    if (l.weight > 0 && l.clip && l.clip.name.endsWith(tail)) return true
  }
  return false
}

const HEX = /^[0-9a-f]{8}$/
const finite = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x))
const nameOr = (v: unknown): string => (typeof v === 'string' ? v : '')

/**
 * parseBodyMarkerMap reads a map of marker key -> instances (Go `[]BodyMarker`: bone, position,
 * rotation, region, permutation) as `body_markers` and an activate effect's `armsMarkers` carry it;
 * malformed instances and empty keys are left out.
 */
export function parseBodyMarkerMap(raw: unknown): Map<string, BodyMarker[]> {
  const markers = new Map<string, BodyMarker[]>()
  if (!raw || typeof raw !== 'object') return markers
  for (const [name, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue
    const out: BodyMarker[] = []
    for (const item of list) {
      const e = item as { bone?: unknown; position?: unknown; rotation?: unknown; region?: unknown; permutation?: unknown }
      if (typeof e?.bone !== 'string' || !e.bone || !finite(e.position, 3) || !finite(e.rotation, 4)) continue
      const q = new THREE.Quaternion(e.rotation[0], e.rotation[1], e.rotation[2], e.rotation[3])
      if (q.lengthSq() < 1e-6) continue
      const region = nameOr(e.region)
      const permutation = nameOr(e.permutation)
      out.push({
        bone: e.bone,
        p: new THREE.Vector3(e.position[0], e.position[1], e.position[2]),
        q: q.normalize(),
        region: HEX.test(region) ? region : '',
        permutation: HEX.test(permutation) ? permutation : '',
      })
    }
    if (out.length) markers.set(name, out)
  }
  return markers
}

/** parseHeldTables reads `body_markers` and `held_equipment` out of an index document; null when either is absent (an older library). */
export function parseHeldTables(doc: unknown): HeldTables | null {
  const d = doc as { body_markers?: unknown; held_equipment?: unknown; held_attach?: unknown } | null
  if (!d?.body_markers || typeof d.body_markers !== 'object' || !d.held_equipment || typeof d.held_equipment !== 'object') return null
  const markers = parseBodyMarkerMap(d.body_markers)
  const held = new Map<string, HeldPlacement>()
  for (const [family, raw] of Object.entries(d.held_equipment as Record<string, unknown>)) {
    const e = raw as { carried?: unknown; use?: unknown } | null
    const carried = nameOr(e?.carried)
    const use = nameOr(e?.use)
    if (carried || use) held.set(family, { carried, use })
  }
  return { markers, held, attach: parsePadOffsets({ pad_offsets: d.held_attach ?? {} }) ?? new Map() }
}

/** placementOf: where family `family`'s gadget hangs (the index's, else the inferred one), null when nowhere. */
export function placementOf(tables: HeldTables | null, family: string): HeldPlacement | null {
  return tables?.held.get(family) ?? INFERRED_HELD[family] ?? null
}

/** The armor choice a marker instance can depend on: region key -> permutation key (`armory3d.regions`). */
export type ArmorChoice = ReadonlyMap<string, string>

/**
 * markerFor: the instance of marker `name` for a player wearing `armor`: the one bound to the
 * permutation they wear in its region, else the first one bound to no region, else the first one;
 * null when the Spartan has no such marker.
 */
export function markerFor(tables: HeldTables | null, name: string, armor: ArmorChoice | null): BodyMarker | null {
  const list = name ? tables?.markers.get(name) : undefined
  if (!list?.length) return null
  if (armor) {
    for (const m of list) if (m.region && armor.get(m.region) === m.permutation) return m
  }
  return list.find((m) => !m.region) ?? list[0]
}

/** The instances of a body marker a player wears (`wornInstances`). */
export interface WornInstances {
  readonly list: readonly BodyMarker[]
  /** True when the marker has armor-bound instances and none is the worn piece's: the first bound one stands in. */
  readonly fallback: boolean
}

/**
 * wornInstances: the instances of a body marker that are on a player wearing `armor`: every
 * instance bound to no region, and of the instances bound to a region (one per armor piece, the
 * thruster's d1b1ddf0 has 60, one per chest permutation) the ones whose permutation the player
 * wears in that region. When the marker has bound instances and none is worn (no armor choice
 * yet, or a piece the list lacks), the first bound one stands in (`fallback`). `list` itself when
 * no instance is bound (no allocation).
 */
export function wornInstances(list: readonly BodyMarker[], armor: ArmorChoice | null): WornInstances {
  let bound = false
  for (const m of list) if (m.region) { bound = true; break }
  if (!bound) return { list, fallback: false }
  const out: BodyMarker[] = []
  let first: BodyMarker | null = null
  let worn = false
  for (const m of list) {
    if (!m.region) { out.push(m); continue }
    first ??= m
    if (armor && armor.get(m.region) === m.permutation) { out.push(m); worn = true }
  }
  if (!worn && first) out.push(first)
  return { list: out, fallback: !worn }
}

/** HeldEquipmentTables — the tables of the library served at `indexUrl`, read on first use. */
export class HeldEquipmentTables {
  private readonly field: IndexField<HeldTables>

  constructor(indexUrl: string, fetchJson?: FetchJson) {
    this.field = new IndexField(indexUrl, parseHeldTables, fetchJson)
  }

  /** get: the tables, null while they are not read (or absent from an older library). */
  get(): HeldTables | null {
    return this.field.get()
  }

  /** read: the tables once read (null when absent from an older library or unreadable). */
  read(): Promise<HeldTables | null> {
    return this.field.read()
  }

  dispose(): void {
    this.field.dispose()
  }
}

/**
 * HeldGadget — one drawn gadget: a copy of a gadget model, child of the bone it hangs on, at its
 * marker's frame. The copy owns its materials (camo fades them without touching the shared model,
 * which the pads draw too). `show` re-copies only when the model changes.
 */
export class HeldGadget {
  private source: THREE.Object3D | null = null
  private copy: THREE.Object3D | null = null
  private materials: THREE.Material[] = []
  /** The paint the copy wears (eplace), null bare. */
  private coat: Coat | null = null
  /** Each material's own state (index-aligned with `materials`), restored at camo 0. */
  private own: { transparent: boolean; depthWrite: boolean; opacity: number }[] = []
  /** The camo strength the materials are at. */
  private camo = 0
  /** Was the copy made for the first-person view (its materials squished, `fpDepth3d`)? */
  private firstPerson = false
  /** Does the match have active camo? Then each copy is also linked translucent when made (`compileCloaked`). */
  private readonly cloakable: () => boolean

  constructor(cloakable: () => boolean = () => false) {
    this.cloakable = cloakable
  }

  /** The drawn copy, null when none is shown. */
  get object(): THREE.Object3D | null {
    return this.copy?.parent ? this.copy : null
  }

  /** The model key of the drawn copy (GadgetLook.key), null when unknown. */
  private key: string | null = null
  /** The equipment family of the drawn copy (GadgetLook.family), null when unknown. */
  private family: string | null = null

  /**
   * drawn: the copy this frame draws, its model key (its effects hang on it) and its family, null
   * when none is shown, it has no key, or a hidden parent hides it (a player not drawn, the body in
   * first person).
   */
  drawn(): { key: string; object: THREE.Object3D; family?: string | null } | null {
    const copy = this.object
    if (!copy || !this.key) return null
    for (let o: THREE.Object3D | null = copy; o; o = o.parent) if (!o.visible) return null
    return { key: this.key, object: copy, family: this.family }
  }

  /**
   * show hangs a copy of `model` on `bone` at `marker`'s frame (any null: nothing is drawn), faded
   * at camo strength `camo` (0 visible, 1 full). `look`: the gadget's own attach marker (`attach`,
   * lined up with the body marker; null: the model's origin is), its default-style paint (`coat`,
   * the pads' `armory.objectCoat`; null: bare until it is ready) and a hook for each of the copy's
   * materials (the map's baked light).
   */
  show(model: THREE.Object3D | null, bone: THREE.Object3D | null, marker: BodyMarker | null, camo = 0, look: GadgetLook = NO_LOOK): void {
    if (!model || !bone || !marker) {
      this.copy?.removeFromParent()
      return
    }
    // A copy hung in the first-person view (the rig's grip) draws with the rig's depth squish
    // (`fpDepth3d`), given before its programs are built. Checked on the bone: `replace` runs
    // before the copy is attached, so the compile doors' own walk (`squishFirstPersonIn`) never saw
    // it under the rig and the gadget drew unsquished, behind the squished hand (15fb77e59).
    const firstPerson = isFirstPersonView(bone)
    if (model !== this.source || look.coat !== this.coat || firstPerson !== this.firstPerson) this.replace(model, look, firstPerson)
    const copy = this.copy!
    if (copy.parent !== bone) bone.add(copy)
    gadgetPose(marker, look.attach, copy.position, copy.quaternion)
    this.key = look.key ?? null
    this.family = look.family ?? null
    this.fade(camo)
  }

  /** fade: the copy's materials at camo strength `camo`, each back to its own state at 0. */
  private fade(camo: number): void {
    if (camo === this.camo) return
    this.camo = camo
    const opacity = cloakOpacity(camo)
    for (let i = 0; i < this.materials.length; i++) {
      const m = this.materials[i]
      const own = this.own[i]
      const see = camo > 0 || own.transparent
      if (m.transparent !== see) {
        m.transparent = see
        drawOnce(m) // translucent and double-sided: one pass at once, as camouflageRig3d
        m.depthWrite = camo > 0 ? false : own.depthWrite
        m.needsUpdate = true
      }
      m.opacity = own.opacity * opacity
    }
  }

  hide(): void {
    this.copy?.removeFromParent()
  }

  /**
   * setVisible shows or hides the copy where it hangs, keeping it attached: a copy prepared at load
   * on a first-person rig (`FirstPersonArms3d.prepareGadgets`) stays on its bone, hidden, so the
   * warm-up's compile of the rig links its exact programs.
   */
  setVisible(visible: boolean): void {
    if (this.copy) this.copy.visible = visible
  }

  /**
   * debug: plain values for `window.__it3dHeldGadgetDebug` (read-only, no scene traversal): whether
   * a copy exists and is attached, its parent's name, the visible flag up its parent chain (closest
   * first), its world position when attached, its first material's transparent/opacity, the camo
   * strength it is faded at, and the model key / family it was last shown with.
   */
  debug(): {
    hasCopy: boolean
    attached: boolean
    parentName: string | null
    visibleChain: boolean[]
    worldPosition: readonly [number, number, number] | null
    materialTransparent: boolean | null
    materialOpacity: number | null
    camo: number
    key: string | null
    family: string | null
    firstPersonView: boolean
    squished: boolean
    worldScale: readonly [number, number, number] | null
    meshes: number
    layersMasks: number[]
    frustumCulled: boolean[]
    meshVisible: boolean[]
    boundingRadius: number | null
    meshWorldAuto: boolean[]
    /** Each drawn mesh material: its uuid, does it carry the squish define, its version, is it one this gadget made. */
    drawnMaterials: { uuid: string; squished: boolean; version: number; own: boolean }[]
  } {
    const copy = this.copy
    const attached = !!copy?.parent
    const visibleChain: boolean[] = []
    for (let o: THREE.Object3D | null = copy; o; o = o.parent) visibleChain.push(o.visible)
    let worldPosition: readonly [number, number, number] | null = null
    let worldScale: readonly [number, number, number] | null = null
    if (attached && copy) {
      copy.updateWorldMatrix(true, false)
      const p = new THREE.Vector3()
      copy.getWorldPosition(p)
      worldPosition = [p.x, p.y, p.z]
      const s = new THREE.Vector3()
      copy.getWorldScale(s)
      worldScale = [s.x, s.y, s.z]
    }
    // The copy's own meshes (a few: no scene traversal): what a draw needs from each.
    const layersMasks: number[] = []
    const frustumCulled: boolean[] = []
    const meshVisible: boolean[] = []
    const meshWorldAuto: boolean[] = []
    let boundingRadius: number | null = null
    const drawnMaterials: { uuid: string; squished: boolean; version: number; own: boolean }[] = []
    copy?.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return
      for (const dm of Array.isArray(o.material) ? o.material : [o.material]) {
        const defines = (dm as THREE.Material & { defines?: Record<string, unknown> }).defines ?? {}
        drawnMaterials.push({ uuid: dm.uuid, squished: FP_SQUISH_DEFINE in defines, version: dm.version, own: this.materials.includes(dm) })
      }
      layersMasks.push(o.layers.mask)
      meshVisible.push(o.visible)
      frustumCulled.push(o.frustumCulled)
      meshWorldAuto.push(o.matrixWorldAutoUpdate)
      const g = o.geometry as THREE.BufferGeometry
      if (!g.boundingSphere) g.computeBoundingSphere()
      boundingRadius = Math.max(boundingRadius ?? 0, g.boundingSphere?.radius ?? 0)
    })
    const m = this.materials[0] ?? null
    return {
      hasCopy: !!copy,
      attached,
      parentName: copy?.parent?.name ?? null,
      visibleChain,
      worldPosition,
      materialTransparent: m ? m.transparent : null,
      materialOpacity: m ? m.opacity : null,
      camo: this.camo,
      key: this.key,
      family: this.family,
      firstPersonView: !!copy?.parent && isFirstPersonView(copy),
      squished: !!m && FP_SQUISH_DEFINE in ((m as THREE.Material & { defines?: Record<string, unknown> }).defines ?? {}),
      worldScale,
      meshes: layersMasks.length,
      layersMasks,
      frustumCulled,
      meshVisible,
      boundingRadius,
      meshWorldAuto,
      drawnMaterials,
    }
  }

  dispose(): void {
    this.copy?.removeFromParent()
    for (const m of this.materials) m.dispose()
    this.materials = []
    this.own = []
    this.copy = null
    this.source = null
    this.coat = null
  }

  private replace(model: THREE.Object3D, look: GadgetLook, firstPerson = false): void {
    this.dispose()
    this.source = model
    this.coat = look.coat
    this.firstPerson = firstPerson
    const copy = model.clone()
    // The painted zones get the coat's own copies (`applyWeaponCoating`), the rest a plain copy:
    // every material of the copy is this gadget's.
    const painted = new Set<THREE.Material>(look.coat ? applyWeaponCoating(copy, look.coat).values() : [])
    const own = new Map<THREE.Material, THREE.Material>()
    copy.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return
      const mine = (m: THREE.Material): THREE.Material => {
        if (painted.has(m)) return m
        let c = own.get(m)
        if (!c) own.set(m, (c = m.clone()))
        return c
      }
      o.material = Array.isArray(o.material) ? o.material.map(mine) : mine(o.material)
    })
    this.materials = [...painted, ...own.values()]
    for (const m of this.materials) look.prepare?.(m)
    if (firstPerson) for (const m of this.materials) squishMaterial(m)
    this.own = this.materials.map((m) => ({ transparent: m.transparent, depthWrite: m.depthWrite, opacity: m.opacity }))
    this.camo = 0
    // On a first-person rig the copy keeps its own materials: the rig's paint passes it by (`rigPaint3d`).
    if (firstPerson) copy.userData[FP_OWN_MATERIALS_MARK] = true
    // Drawn like the rig's own meshes (`firstPersonArms3d` loadRig: frustumCulled off): the hand is
    // nearer than the camera's near plane before the squish, where the CPU cull drops it.
    if (firstPerson) copy.traverse((o) => { if (o instanceof THREE.Mesh) o.frustumCulled = false })
    this.copy = copy
    // Its programs are NOT the pads': its coat and the map's baked light (`look.prepare`) change
    // them. The load warms each carried family's copy (replayScene3d `prepareGadgets`; Live Fire
    // 2026-12-01: translocator_beacon's mat_81668864 linked in a draw for 12.4 s). The camo's
    // translucent variant is linked here.
    if (this.cloakable()) void compileCloaked(copy)
  }
}

/** boneNamed: the bone named `name` under `root` (memoized per root in `cache`), null when it has none. */
export function boneNamed(root: THREE.Object3D, name: string, cache: WeakMap<THREE.Object3D, Map<string, THREE.Object3D | null>>): THREE.Object3D | null {
  let bones = cache.get(root)
  if (!bones) cache.set(root, (bones = new Map()))
  let bone = bones.get(name)
  if (bone === undefined) bones.set(name, (bone = root.getObjectByName(name) ?? null))
  return bone
}
