// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import type { LoadGate } from './loadGate3d'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'

import { api, API_BASE_URL } from '@/lib/api/client'
import { viewmodelScale } from '../model/fovLogic'
import { darkMetalFallback } from './fallbackMetal3d'
import { drawHolograms, type HologramTextureLoader } from './energyField3d'
import { driveModelGlow, GlowAnimator } from './glowAnimation3d'
import { applyDecalDraw, weaponModelKey } from './weaponModels3d'
import { compileLate, linkThenShow } from './compileReady3d'
import type { SightPart } from './reticleRanges3d'
import { CHARM_MARKER, CHARM_NAME, type WeaponCharm } from './weaponCharm3d'
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js'
import { swingCharm } from './charmSwing3d'
import { filterAnisotropically } from './specularAA3d'
import { FP_SQUISH_MARK } from './fpDepth3d'

/**
 * firstPersonCharmCopy: a copy of charm model `source` with its own materials (the rig's camo fades
 * them in place), named `CHARM_NAME`. `grafted` gives each original mesh material its replacement:
 * the same light the first-person rig's own parts get (`RigPaint3d.graftExtraMaterial`), so the charm
 * is lit like the gun instead of three.js's plain defaults.
 */
export function firstPersonCharmCopy(source: THREE.Object3D, grafted: (original: THREE.Material) => THREE.Material): THREE.Object3D {
  // A skinned charm (root, link, charm bones) needs its own skeleton: SkeletonUtils, not clone().
  const copy = cloneSkinned(source)
  copy.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return
    o.material = Array.isArray(o.material) ? o.material.map(grafted) : grafted(o.material)
    // The map's sampler (MAP_ANISOTROPY). The textures are the world charm's: if it uploaded them
    // first, three keeps their old sampler until a re-upload.
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      markProbeRecipient(m, 'first')
      filterAnisotropically(m)
    }
  })
  copy.name = CHARM_NAME
  return copy
}
import { findCounterQuads, MAGAZINE_GAUGE_WEAPONS, showRounds, type CounterQuad } from './ammoCounter3d'
import { buildScopeLens, releaseScopeLens } from './scopeLens3d'
import { fetchMesh } from './meshFetch'
import { hideBareBones } from './bareBones3d'
import { rawMaps } from './armorLibrary3d'
import { ARMURE_NEUTRE, RUGOSITE_ARMURE_NEUTRE } from './armorMaterial3d'
import { newFirstPersonPose, firstPersonPose, thrownShown, throwPhase, type FirstPersonFrameEvents } from './firstPersonActions3d'
import { WeaponHeatSimulation, type WeaponHeatRules } from './weaponHeat3d'
import { clipOfRig, ROTATION_RIG_CAMERA, clipTime, rigUrl, type FirstPersonClip, type FirstPersonIndex, type RigEffectMarker, type FirstPersonRig } from './firstPersonRig3d'
import { rigGripOf, type ViewGrip } from './viewGrip3d'
import { ArmPieces3d, type ArmIndex } from './armPieces3d'
import { muzzleWorldPose, muzzlePose, muzzlePoseCamera, muzzleLocalPose, type MuzzleLocal } from './muzzleRig3d'
import type { Dress, SpartanArmory } from './armory3d'
import { RigPreparation3d } from './rigPreparation3d'
import type { BakedLight } from './bakedLightShader'
import { assignPlayerProbe, assignPlayerProbes, markProbeRecipient, playerReflectionVariant, standardMaterials, withReflection, type CarriedReflection } from './playerProbe3d'
import { compileCloaked } from './warmup3d'
import { RigDressing3d } from './rigDressing3d'
import { RigPaint3d } from './rigPaint3d'
import type { Recoil } from './recoil3d'
import { recoilPivot, applyRigRecoil } from './firstPersonRecoil3d'
import { fpCableStart } from './grapple3d_logic'
import { CamouflageRig3d } from './camouflageRig3d'
import { makeTranslocatorShell, showTranslocatorShell, type TranslocatorShell, type TranslocatorShellPlay } from './translocatorShell3d'
import { makeHealthShell, releaseHealthShell, showHealthShell, type HealthPlay, type HealthShell } from './shieldEventShell3d'
import { withKtx2 } from './ktx2Textures3d'
import { useAt } from './equipmentUse3d_logic'
import { boneNamed, HeldGadget, type BodyMarker, type GadgetLook } from './heldEquipment3d'

/**
 * One frame's `showGadget` resolution (read-only; `window.__it3dHeldGadgetDebug` via
 * `heldGadgetDebug`): which of model / marker / bone were found, before `HeldGadget.show` runs.
 */
export interface HeldGadgetDebugFrame {
  /** The use clip at this frame (`useAt`), null without one. */
  usageFamily: string | null
  usageAction: string | null
  /** Does the rig's index have a clip for `usageAction`? */
  clipFound: boolean
  /** Is the use clip still inside its own duration at this frame? */
  playing: boolean
  /** The carried family (`events.carried`), used only when nothing is playing. */
  carriedFamily: string | null
  /** Did the carried family's placement stay on its use marker (`GadgetInUse.stays`)? */
  carriedStays: boolean
  /** Which source resolved the shown gadget: the playing use, the carried fallback, or none. */
  source: 'use' | 'carried' | 'none'
  /** The drawing camera's layer mask this frame (against the copy's meshes' `layersMasks`). */
  cameraLayers?: number
  /** The families the load handed to the rigs (`prepareGadgets`). */
  gadgetFamilies?: string[]
  /** The families with a prepared copy on the shown rig (`hangPreparedGadgets`). */
  preparedFamilies?: string[]
  /** Is the shown copy the prepared one (false: the late fallback, or none)? */
  preparedShown?: boolean
  /** `gadgets(family)` returned non-null (a marker was found, `heldEquipment3d.markerFor`). */
  resolved: boolean
  /** `GadgetInUse.model` was non-null (`weaponModels.model(family)`, loaded and resolved). */
  modelLoaded: boolean
  /** `GadgetInUse.marker` was non-null. */
  markerFound: boolean
  /** The marker's bone name, when a marker was found. */
  markerBone: string | null
  /** The named bone was found on the visible rig root (`boneNamed`). */
  boneFound: boolean
}

/** An equipment's gadget in use: its model (to copy) and the body marker it sits at. */
export interface GadgetInUse {
  model: THREE.Object3D | null
  marker: BodyMarker | null
  /** Its attach marker, paint and material hook (heldEquipment3d.GadgetLook). */
  look?: GadgetLook
  /**
   * Does it stay on its use marker while carried (`heldEquipment3d.staysOnUseMarker`: the grapple
   * on the left lower arm)? Then the rig wears it whenever the life carries it, not only in its use clip.
   */
  stays?: boolean
}

// The barrel's muzzle: in the holder's frame (`muzzle`, `axis`, for `muzzleView`) and, to follow the
// animated rig, in the LOCAL frame of the object carrying it (`localHolder` / `point` / `localAxis`).
type StMuzzle = {
  muzzle: THREE.Vector3
  axis: THREE.Vector3
  localHolder?: THREE.Object3D
  point?: THREE.Vector3
  localAxis?: THREE.Vector3
}
type Entry = { materials: THREE.Material[]; root: THREE.Object3D; mixer: THREE.AnimationMixer; rig: FirstPersonRig; actions: Map<string, THREE.AnimationAction>; actionList: THREE.AnimationAction[]; clip: FirstPersonClip; muzzle?: StMuzzle; pivot: THREE.Vector3 | null; leftHand: THREE.Object3D | null; counters: CounterQuad[]; parts: Map<string, THREE.Object3D[]>; held: THREE.Object3D[]; heldHidden?: boolean } | null

// The vertical field (degrees) the grips and the rig's muzzle were tuned at: the game's own
// first-person render camera. CONFIRMED (exe): Camera Globals (glca) +0xcc (64 deg) times 0.6908.
// The FOV setting and the scope zoom both cancel out of this second camera, so it does not move
// with either. INFERRED: that this second camera is the one the weapon and arms are drawn with
// (every input is first-person data; the render pass that reads it is not traced). The holder
// counter-scales to this field (viewmodelScale) to keep its projection.
const VIEWMODEL_FOV_BASE_DEG = 64
const VIEWMODEL_FOV_FRACTION = 0.6908
/** 44.2 deg, fixed: exported only so tests can check against the exact built value. */
export const VIEWMODEL_FOV = VIEWMODEL_FOV_BASE_DEG * VIEWMODEL_FOV_FRACTION
/** The index is re-read at most this often when the held weapon has no rig entry in it (the full build may have written one since). */
const INDEX_REFRESH_MIN_MS = 30_000
const FORWARD_AXIS = new THREE.Vector3(0, 0, -1)
// Shared scratch values: `place` runs every rendered frame, no per-frame allocation.
const SCRATCH_OFFSET = new THREE.Vector3()
const SCRATCH_ROLL = new THREE.Quaternion()
// Scratch values for `muzzleView` and `measureMuzzle`: no shot or frame allocates.
const SCRATCH_MUZZLE_VIEW = new THREE.Vector3()
const SCRATCH_ORIGIN = new THREE.Vector3()
const SCRATCH_IDENTITY = new THREE.Quaternion()
const SCRATCH_RIG_AXIS = new THREE.Vector3()
const SCRATCH_MARKER = new THREE.Matrix4()
const MARKER_QUAT = new THREE.Quaternion()

/**
 * applyRigGrip: applies the rig's tuned grip (viewGrip3d) to the rig support's position and
 * orientation (camera frame, before the rig's rotation): x to the right (+X), y up (+Y), z away
 * from the eye (-Z); the offset is rotated by the camera's quaternion (given here, before roll)
 * to stay glued to the aim regardless of orientation; `roll` rotates around the aim axis (a
 * right multiplication of the support's rotation). A null grip changes nothing.
 */
export function applyRigGrip(position: THREE.Vector3, quaternion: THREE.Quaternion, grip: ViewGrip): void {
  if (grip.x || grip.y || grip.z) {
    position.add(SCRATCH_OFFSET.set(grip.x, grip.y, -grip.z).applyQuaternion(quaternion))
  }
  if (grip.roll) {
    quaternion.multiply(SCRATCH_ROLL.setFromAxisAngle(FORWARD_AXIS, grip.roll))
  }
}

/**
 * isPaintedMaterial : a raw (unbaked) rig material the view paints, arm or weapon. The library
 * writes the weapon's styled hard surfaces raw too, marked `rigWeapon`, so the held gun takes
 * its player's weapon coating.
 */
export function isPaintedMaterial(material: THREE.Material): material is THREE.MeshStandardMaterial {
  return material instanceof THREE.MeshStandardMaterial && !!material.userData.surfaceBrute && !material.map
}

/** isArmMaterial : a raw rig material of the arms (not the weapon's, `rigWeapon`). */
export function isArmMaterial(material: THREE.Material): material is THREE.MeshStandardMaterial {
  return isPaintedMaterial(material) && !material.userData.rigWeapon
}

export function paintArmMaterial(material: THREE.Material, outfit: Dress | null): boolean {
  return !!outfit && isArmMaterial(material) && !!material.userData.style && !!material.userData.armorMaps
}

export function samePaint(file: string, previousFile: string | null, outfit: Dress | null, previousOutfit: Dress | null): boolean {
  return file === previousFile && outfit === previousOutfit
}

/**
 * linkLateRig: the off-thread compile (`compileLate`) of a rig root that arrived after the load's
 * warm-up began (`warmed`), or null for one in the scene before it (the warm-up's compile walks it,
 * hidden or not, and draws it among `loadedRoots`). A rig of the deferred preload (`armPreload`),
 * or a gated one that lands late, was added hidden and never compiled: its first `show` linked
 * every unpainted program (decals, dark-metal parts) inside the draw, the meter's 192x108 pass or
 * the scene's, a transparent double-sided one as its back and front programs since no compile had
 * set its single pass (Live Fire 19628ee2, 2026-12-05: `mat_0b162dfe` 659 ms and `mat_05589c85`
 * 149 ms at `structure_N < structure < Group < Group < Group < Scene`, the rig under the holder
 * and its support). The painted materials keep their own compile-then-swap (`rigPaint3d`).
 */
export function linkLateRig(root: THREE.Object3D, warmed: boolean): Promise<void> | null {
  return warmed ? compileLate(root) : null
}

/**
 * FirstPersonArms3d: the first-person weapon rigs — loading, pose, and placement of the
 * visible rig, measuring the weapon muzzle. The followed player's arm dressing (`RigDressing3d`)
 * and their painting (`RigPaint3d`) are separate modules, coordinated here: a rig only shows
 * once the dressing and painting are applied; once pieces arrive, painting is redone on them.
 */
/** The team color slot when there is none (the health pass is then hidden: showHealth). */
const HEALTH_NO_TEAM = new THREE.Color(1, 1, 1)

/** The rig's reflection is written to every painted copy again at least this often (`place`). */
const PROBE_REWRITE_FRAMES = 8
/** What `place` last wrote: the reflection's parts (its object is made anew each picture) and the paint it went on. */
interface ProbeWritten { stamp: number; probe: unknown; texture?: THREE.Texture; intensity?: number; level?: boolean; atlas?: THREE.Texture; slot?: number; skipped: number }

export class FirstPersonArms3d {
  private probeWritten: ProbeWritten = { stamp: NaN, probe: undefined, skipped: 0 }
  /** The holder carries the camera (position, orientation, and counter-scale to the field). */
  private readonly holder = new THREE.Group()
  /** The shown rig's root (the holder), for the TAA's object velocity (`taaMovers3d`). */
  get root(): THREE.Object3D {
    return this.holder
  }
  /** The rig support: carries the tuned grip and the rig's rotation, on top of the counter-scale. */
  private readonly support = new THREE.Group()
  private readonly folder: string
  private readonly gate?: LoadGate
  private readonly entries = new Map<string, Entry>()
  /** In-flight rig loads (null in `entries`), each with its gate flag. */
  private readonly loads = new Map<string, { p: Promise<void>; gate: boolean }>()
  private readonly abort = new AbortController()
  private readonly weapons = new Map<string, FirstPersonRig>()
  /** The weapon model rigs made so far (`rigFor`), by file (`<key>@model-<hex>.glb`). */
  private readonly weaponModelRigs = new Map<string, FirstPersonRig>()
  /** The weapon model rigs the server has none for, or that failed to load: the default rig is drawn. */
  private readonly weaponModelRigFailed = new Set<string>()
  /** The weapon model key, by rig file (the weapon paints from its coating, `weaponKeyForRig`). */
  private readonly weaponFiles = new Map<string, string>()
  /** The idle-effect markers of each weapon's rig (the index's `effectMarkers`), by weapon key. */
  private readonly effectMarkers = new Map<string, readonly RigEffectMarker[]>()
  /** Each weapon's magazine size (the index's `magazine`), by weapon key: its ammo gauges read the rounds over it. */
  private readonly magazines = new Map<string, number>()
  private readonly heatRules = new Map<string, WeaponHeatRules>()
  private heatCache: { key: string; shots: ArrayLike<number>; reloads: FirstPersonFrameEvents['reloads']; switches: FirstPersonFrameEvents['weaponSwitches']; fps: number; simulation: WeaponHeatSimulation } | null = null
  /** The bones the markers hang on, found once per loaded rig root. */
  private readonly effectBones = new WeakMap<THREE.Object3D, Map<string, THREE.Object3D | null>>()
  private visible: THREE.Object3D | null = null
  private readonly handWorld = new THREE.Vector3()
  private visibleKey: string | null = null
  /** Why the last `effectAnchor` failed (review: the idle effects console hook), null when it succeeded. */
  anchorMiss: string | null = null
  private armory: SpartanArmory | null = null
  private xuid: string | null = null
  /**
   * The model keys the load asked for (`preloadGated`): when the followed player is set or
   * changes (`follow`), his weapon model rig of each is loaded too (`loadCarriedRigs`).
   */
  private readonly carriedKeys = new Set<string>()
  /** The `window.__it3dFirstPersonRig` last published (`publishShownRig`), as one string. */
  private shownRigNote = ''
  private readonly preparation: RigPreparation3d
  /** The match's players and teams, for every player's paint (`setPlayers`). */
  private players: readonly { xuid: string; team: number }[] = []
  private readonly paint: RigPaint3d
  /** The map's baked light, grafted onto the armor's painted copies. */
  private readonly baked?: BakedLight | null
  /** The closest environment probe to a point (null: reflections off). */
  private readonly probeAt?: (position: THREE.Vector3) => THREE.Texture | CarriedReflection | null
  private readonly dressing: RigDressing3d
  private readonly preloadedKeys = new Set<string>()
  /** Rigs to load held by the gate as soon as the index is read (`preloadGated`). */
  private readonly gatedKeys = new Set<string>()
  /** The deferred preload is armed: set once the load gate is idle (the loading screen is gone). */
  private preloadArmed = false
  /** The load's warm-up has begun (`warmUpStarted`): a rig loaded from now on is compiled before its entry is set (`linkLateRig`). */
  private warmed = false
  private readonly pieceIndex: Promise<ArmIndex | null>
  private readonly pieceLoader: ArmPieces3d
  private indexReady = false
  /** The pending dress `prepareRig` waits on, so it waits once (null: none). */
  private dressWait: { xuid: string; armory: SpartanArmory } | null = null
  /** The last time a re-read of the index ran (epoch ms; 0 until the first): the re-read for a rig-less weapon is throttled to `INDEX_REFRESH_MIN_MS`. */
  private lastIndexReadAt = 0
  /** A re-read of the index is in flight: at most one at a time. */
  private refreshingIndex = false
  private readonly pose = newFirstPersonPose()
  /** A weapon key's `throw_weapon` clip, from the rig index (`FirstPersonFrameEvents.throwClipOf`). */
  private readonly throwClipOf = (key: string): FirstPersonClip | null => {
    const rig = this.rigFor(key)
    return rig ? clipOfRig(rig, 'throw_weapon') : null
  }
  /** The followed player's active camo on the visible rig (`camouflageRig3d`). */
  private readonly camouflage = new CamouflageRig3d()
  /** The equipment gadget in the left hand or on the forearm during its use clip (`showGadget`). */
  private readonly gadget = new HeldGadget(() => this.camoInMatch?.() ?? false)
  private gadgets: ((family: string) => GadgetInUse | null) | null = null
  /** The families whose gadget the hand can show (`prepareGadgets`): each loaded rig carries a hidden copy of each. */
  private gadgetFamilies: readonly string[] = []
  /** The gadget copies made at load on each rig root, by family (`prepareGadgets`): compiled by the warm-up, shown by `showGadget`. */
  private readonly preparedGadgets = new WeakMap<THREE.Object3D, Map<string, HeldGadget>>()
  /** The gadget `showGadget` drew last: a prepared one, or the late fallback (`gadget`). */
  private shownGadget: HeldGadget | null = null
  /** The fallback's copy last sent to `linkThenShow`: a new copy links before it shows. */
  private fallbackCopy: THREE.Object3D | null = null
  /** The last `showGadget` resolution, plain values for `window.__it3dHeldGadgetDebug` (`heldGadgetDebug`). */
  private gadgetDebug: HeldGadgetDebugFrame | null = null
  /** The followed player's charm on a weapon (`useCharms`, `weaponCharm3d`), null: none. */
  private charmOf: ((xuid: string, weaponKey: string) => WeaponCharm | null) | null = null
  /** The charm hung on each loaded rig root: its source, the weapon it is hung for, and the copy. */
  private readonly charms = new WeakMap<THREE.Object3D, { source: THREE.Object3D; weaponKey: string; copy: THREE.Object3D }>()
  /** The match's charm models (`prepareCharms`): each loaded rig carries a hidden copy of each from the load on. */
  private charmSources: readonly THREE.Object3D[] = []
  /** The copies made at load on each rig root (`prepareCharms`), by charm source: compiled by the warm-up, reused by `showCharm`. */
  private readonly preparedCharms = new WeakMap<THREE.Object3D, Map<THREE.Object3D, THREE.Object3D>>()
  /** What each weapon's sight puts on it (`useSightParts`), null: nothing. */
  private sightPartsOf: ((key: string) => Promise<{ object: THREE.Object3D; part: SightPart }[]>) | null = null
  /** The translocator's carrier shell on each rig's arms (`showTranslocator`), by rig root. */
  private readonly translocShells = new Map<THREE.Object3D, TranslocatorShell>()
  /** The biped's health pass on each rig's arms (showHealth), by rig root. */
  private readonly healthShells = new Map<THREE.Object3D, HealthShell>()
  /** Does the match have a Quantum Translocator (`useTranslocator`)? */
  private translocInMatch: (() => boolean) | null = null
  /** Does the match have active camo (`useCamo`)? */
  private camoInMatch: (() => boolean) | null = null
  private readonly gadgetBones = new WeakMap<THREE.Object3D, Map<string, THREE.Object3D | null>>()
  /** The renderer's KTX2 loader (ktx2Textures3d); null = load PNG only (older cache). */
  private readonly ktx2: KTX2Loader | null
  /** The loaded rigs' self-lit materials whose light the game animates (`glowAnimation3d.driveModelGlow`), ticked by the scene on match time. */
  readonly glowAnimation = new GlowAnimator()

  constructor(scene: THREE.Scene, folder: string, gate?: LoadGate, baked?: BakedLight | null, probeAt?: (position: THREE.Vector3) => THREE.Texture | CarriedReflection | null, ktx2: KTX2Loader | null = null) {
    this.folder = folder
    this.gate = gate
    this.baked = baked
    this.probeAt = probeAt
    this.ktx2 = ktx2
    // Everything under the holder is the first-person view: drawn with the game's depth squish (`fpDepth3d`).
    this.holder.userData[FP_SQUISH_MARK] = true
    scene.add(this.holder)
    this.holder.add(this.support)
    this.pieceIndex = (async () => {
      try {
        const r = await api.getResponse(`${folder}/bras.json`, { signal: this.abort.signal })
        return (await r.json()) as ArmIndex
      } catch (error: unknown) {
        if (!this.abort.signal.aborted) console.warn('3D replay: arm catalog unavailable', error)
        return null
      }
    })()
    this.gate?.track(this.pieceIndex)
    this.pieceLoader = new ArmPieces3d(folder, this.abort.signal, this.ktx2)
    this.preparation = new RigPreparation3d({
      loadedFiles: () => [...this.entries.entries()].filter(([, entry]) => entry).map(([file]) => file),
      materialsFor: (file) => this.entries.get(file)?.materials ?? [],
      armIndex: () => this.pieceIndex,
      piece: (file) => this.pieceLoader.piece(file),
      armory: () => this.armory,
      xuid: () => this.xuid,
      weaponKeyFor: (file) => this.weaponFiles.get(file) ?? null,
      // A weapon model rig is painted only for the players whose film names that model.
      draws: (xuid, file) => {
        if (!this.weaponModelRigs.has(file)) return true
        const key = this.weaponFiles.get(file)
        return !!key && this.rigOf(xuid, key)?.file === file
      },
      // Every player's paint, not only the tracked one's (`RigPreparation3d`'s header).
      players: () => this.players,
      gate: this.gate ?? null,
      shown: () => {
        const stage = typeof window !== 'undefined' ? (window as { __it3dState?: { match?: { stage?: string } } }).__it3dState?.match?.stage : undefined
        return stage === 'countdown' || stage === 'ready'
      },
      pieceMaterials: (scene) => {
        const out: THREE.Material[] = []
        scene.traverse((object) => {
          if (!(object instanceof THREE.Mesh)) return
          for (const m of Array.isArray(object.material) ? object.material : [object.material]) {
            if (isPaintedMaterial(m) && m.userData.style && !out.includes(m)) out.push(m)
          }
        })
        return out
      },
    })
    this.paint = new RigPaint3d({
      xuid: () => this.xuid,
      armory: () => this.armory,
      preparation: this.preparation,
      weaponKeyFor: (file) => this.weaponFiles.get(file) ?? null,
      gate: this.gate,
      baked: this.baked ?? null,
      cloakable: () => this.camoInMatch?.() ?? false,
      ownState: (m) => this.camouflage.ownState(m),
      // The paint is on: the arm pieces placed hidden for it show (never in their raw materials).
      landed: (root) => this.dressing.reveal(root),
    })
    this.dressing = new RigDressing3d({
      pieceIndex: this.pieceIndex,
      loader: this.pieceLoader,
      signal: this.abort.signal,
      xuid: () => this.xuid,
      armory: () => this.armory,
      sourceMaterial: (m) => this.paint.sourceMaterial(m),
      invalidatePaint: (file) => this.paint.invalidate(file),
      done: (file, root) => this.paint.refresh(file, root),
      gate: this.gate,
    })
  }

  async load(): Promise<void> {
    try {
      const response = await api.getResponse(`${this.folder}/index.json`, { signal: this.abort.signal })
      this.ingestIndex((await response.json()) as FirstPersonIndex)
    } catch (error) {
      if (!this.abort.signal.aborted) console.warn('3D replay: first-person index unavailable', error)
    }
    this.indexReady = true
    this.startPreload()
  }

  /** ingestIndex: records the index's rigs and per-weapon data in the maps the view reads from. */
  private ingestIndex(index: FirstPersonIndex): void {
    const rigs = new Map(index.rigs.map((rig) => [rig.file, rig]))
    for (const weapon of index.weapons) {
      const rig = rigs.get(weapon.file)
      if (rig) {
        this.weapons.set(weapon.weapon.toLowerCase(), rig)
        this.weaponFiles.set(rig.file, weapon.weapon.toLowerCase())
        if (weapon.effectMarkers?.length) this.effectMarkers.set(weapon.weapon.toLowerCase(), weapon.effectMarkers)
        if (weapon.magazine && weapon.magazine > 0 && MAGAZINE_GAUGE_WEAPONS.has(weapon.weapon.toLowerCase())) this.magazines.set(weapon.weapon.toLowerCase(), weapon.magazine)
        if (weapon.heat && weapon.weapon.toLowerCase() === '2cf2bfd1') this.heatRules.set(weapon.weapon.toLowerCase(), weapon.heat)
      }
    }
  }

  /**
   * maybeRefreshIndex: the held weapon has no rig entry in the index (the ranked-only setup
   * build has not written it yet, or the library predates it) — re-read the index at most
   * once every `INDEX_REFRESH_MIN_MS`, so a rig the full build writes is picked up without a
   * page reload.
   */
  private maybeRefreshIndex(): void {
    if (!this.indexReady || this.refreshingIndex) return
    if (Date.now() - this.lastIndexReadAt < INDEX_REFRESH_MIN_MS) return
    this.lastIndexReadAt = Date.now()
    this.refreshingIndex = true
    void (async () => {
      try {
        const response = await api.getResponse(`${this.folder}/index.json`, { signal: this.abort.signal })
        this.ingestIndex((await response.json()) as FirstPersonIndex)
      } catch (error) {
        if (!this.abort.signal.aborted) console.warn('3D replay: first-person index unavailable', error)
      } finally {
        this.refreshingIndex = false
      }
    })()
  }

  /**
   * preload: record the model keys `keys` whose rigs should be preloaded. Recording does not
   * start a download; the downloads begin only once the preload is armed (`armPreload`),
   * so the eager preload does not compete with the gated loads for the loading screen.
   */
  preload(keys: readonly string[]): void {
    for (const key of keys) this.preloadedKeys.add(key)
    this.startPreload()
  }

  /** warmUpStarted: the load's warm-up begins; rigs loaded from now on link before they can show (`linkLateRig`). */
  warmUpStarted(): void {
    this.warmed = true
  }

  /** armPreload: arm the deferred preload; start it now if the index is already ready. Called when the load gate goes idle. */
  armPreload(): void {
    this.preloadArmed = true
    this.startPreload()
  }

  /**
   * preloadGated: load the rigs of model keys `keys` now, held by the load gate (the followed
   * player's carried weapons, `preparePlayerRigs`), so they are loaded, dressed and painted before
   * the warm-up compiles and draws them. Loaded after the loading screen instead (the deferred
   * preload), each one's programs were first used while the match showed: 4.7 s of GPU stall at
   * +5.8 s on Breaker (a87aa1a4, 2026-11-30). Before the index is read, they wait for it.
   */
  preloadGated(keys: readonly string[]): void {
    for (const key of keys) {
      this.gatedKeys.add(key)
      this.carriedKeys.add(key)
    }
    this.startPreload()
  }

  /**
   * loadCarriedRigs: EVERY player's weapon model rig of each carried key (`rigOf`: the model his
   * film names for it), held by the load gate until the warm-up, so a follow of any player after
   * ready finds his rig loaded and painted. Loading only the followed player's left another
   * player's to his first follow: the server builds such a rig on its first request (about 60 s),
   * and the view had no rig, no arms, until it landed (Live Fire 84057a7d, 2026-12-20). After the
   * warm-up a rig loaded here links before it can show (`linkLateRig`).
   */
  private loadCarriedRigs(): void {
    if (!this.indexReady || !this.armory?.weaponModels) return
    for (const { xuid, modelKey } of this.armory.weaponModels()) {
      if (!this.carriedKeys.has(modelKey)) continue
      const rig = this.rigOf(xuid, modelKey)
      if (rig) this.loadRig(rig, !this.warmed)
    }
  }

  /** startPreload: start the gated rig loads once the index is ready, and the recorded ones once armed, once. */
  private startPreload(): void {
    if (!this.indexReady) return
    for (const key of this.gatedKeys) {
      const rig = this.rigFor(key)
      if (rig) this.loadRig(rig, true)
    }
    this.gatedKeys.clear()
    // The index arrived after the player was set: his weapon model rigs too.
    this.loadCarriedRigs()
    if (!this.preloadArmed) return
    for (const key of this.preloadedKeys) this.loadRigFor(key)
    this.preloadedKeys.clear()
  }

  /**
   * rigFor: the rig weapon `key` is drawn with for the followed player: his film's weapon model for
   * it (`armory.weaponModelOf`, served as `<key>@model-<hex>.glb`, the same clips and graph as the
   * default rig), else the default rig; also the default when the server has no such rig (404) or
   * it failed to load (`weaponModelRigFailed`, logged once by `loadRig`).
   */
  private rigFor(key: string): FirstPersonRig | undefined {
    return this.rigOf(this.xuid, key)
  }

  /** rigOf: the rig player `xuid` draws weapon `key` with (`rigFor`'s rule, for any player). */
  private rigOf(xuid: string | null, key: string): FirstPersonRig | undefined {
    const base = this.weapons.get(key)
    const model = base && xuid ? this.armory?.weaponModelOf?.(xuid, key) ?? null : null
    if (!base || !model) return base
    const file = `${key}@model-${model}.glb`
    if (this.weaponModelRigFailed.has(file)) return base
    let rig = this.weaponModelRigs.get(file)
    if (!rig) {
      rig = { ...base, file }
      this.weaponModelRigs.set(file, rig)
      this.weaponFiles.set(file, key)
    }
    return rig
  }

  /**
   * publishShownRig sets `window.__it3dFirstPersonRig` to the rig `show` draws now (`{ xuid,
   * weapon, file }`, plain values; null when none shows), only when it changes.
   */
  private publishShownRig(weapon: string | null, file: string | null): void {
    const note = file ? `${this.xuid}|${weapon}|${file}` : ''
    if (note === this.shownRigNote || typeof window === 'undefined') return
    this.shownRigNote = note
    ;(window as { __it3dFirstPersonRig?: { xuid: string | null; weapon: string | null; file: string } | null }).__it3dFirstPersonRig =
      file ? Object.freeze({ xuid: this.xuid, weapon, file }) : null
  }

  private loadRigFor(key: string): void {
    const rig = this.rigFor(key)
    if (!rig || this.entries.has(rig.file)) return
    this.loadRig(rig)
  }

  /**
   * setPlayers: the match's players and teams. With the armory (`follow`, or `prepareArmory`), every
   * armored player's rig paint is prepared, at load in a small match (`RigPreparation3d`).
   */
  setPlayers(players: readonly { xuid: string; team: number }[]): void {
    this.players = players
    this.preparation.replan()
  }

  /**
   * prepareArmory hands the armory over before anyone is followed, so a free-camera load prepares
   * every player too. Either order of players and armory re-plans: rc.3 stored them and never
   * planned again, so only the followed player was prepared (Live Fire, 2026-12-08).
   */
  prepareArmory(armory: SpartanArmory | null): void {
    if (!armory) return
    if (!this.armory) this.armory = armory
    // Every player's weapon model rigs, with the armory that names them (`loadCarriedRigs`).
    this.loadCarriedRigs()
    this.preparation.replan()
  }

  follow(armory: SpartanArmory | null, xuid: string | null): void {
    const change = this.armory !== armory || this.xuid !== xuid
    if (change) {
      this.paint.changePlayer()
      this.dressing.changePlayer()
    }
    this.armory = armory
    this.xuid = xuid
    if (change) this.preparation.changePlayer()
    if (change) this.loadCarriedRigs()
    if (xuid && armory && !armory.pending(xuid)) this.prepareRig()
  }

  /**
   * show poses the rig for weapon `weaponKey` at the frame (`events`) under the camera, then
   * this frame's recoil `recoil` (`firstPersonRecoil3d`) around the grip, or the measured
   * muzzle when the index gives no weapon pose. False without a loaded rig — and only without a
   * loaded rig: dressing of the pieces and ongoing painting apply to the rig AS IT ARRIVES (a
   * delayed coating never erases the previous one), so the rig shows exactly as it is at this
   * instant — never falling back to the static model while the file is loading. `camo`: the
   * strength of the player's active camouflage (0 visible, 1 full), which also hides their arms
   * and weapon. `rounds`: the magazine the HUD shows, which the weapon's ammo counter shows too
   * (`ammoCounter3d`); null leaves the counter as it was.
   */
  show(camera: THREE.PerspectiveCamera, weaponKey: string | null, events: FirstPersonFrameEvents, recoil: Recoil | null, camo = 0, rounds: number | null = null): boolean {
    this.hide()
    // After a throw the throwing rig stays shown through its follow-through (`thrownShown`), and the
    // incoming rig's draw starts at its end (`throwClipOf`, `drawFrame`).
    events.throwClipOf = this.throwClipOf
    const throwing = thrownShown(events.weaponSwitches, events.frame, events.fps, this.throwClipOf)
    if (throwing) weaponKey = throwing.key
    const rig = weaponKey && this.rigFor(weaponKey)
    if (!rig) {
      if (weaponKey) this.maybeRefreshIndex()
      this.publishShownRig(null, null)
      return false
    }
    // The visible rig holds the loading screen (the first frame shows one): gated.
    this.loadRig(rig, true)
    const entry = this.entries.get(rig.file)
    if (!entry) {
      this.publishShownRig(null, null)
      return false
    }
    this.publishShownRig(weaponKey, rig.file)
    this.dressing.refresh(rig.file, entry.root)
    this.paint.refresh(rig.file, entry.root)
    entry.root.visible = true
    for (const [key, copies] of entry.parts) for (const copy of copies) copy.visible = key === weaponKey
    // Before the rig's camo: the charm's own materials fade with the rig's.
    this.showCharm(entry, weaponKey!)
    this.visible = entry.root
    this.visibleKey = weaponKey
    this.camouflage.apply(entry.root, camo)
    let heat: number | null = null
    const rules = this.heatRules.get(weaponKey!)
    if (rules && events.fps > 0) {
      let cache = this.heatCache
      if (!cache || cache.key !== weaponKey || cache.shots !== events.shots || cache.reloads !== events.reloads || cache.switches !== events.weaponSwitches || cache.fps !== events.fps) {
        const duration = (action: string) => clipOfRig(rig, action)?.durationSeconds ?? 0
        cache = { key: weaponKey!, shots: events.shots, reloads: events.reloads, switches: events.weaponSwitches, fps: events.fps,
          simulation: new WeaponHeatSimulation(rules, events.shots, events.reloads, events.weaponSwitches, weaponKey!, events.fps,
            { enter: duration('vent_enter'), loop: duration('vent_loop'), exit: duration('vent_exit') }) }
        this.heatCache = cache
      }
      heat = cache.simulation.at(events.frame / events.fps)
    }
    showRounds(entry.counters, rounds, this.magazines.get(weaponKey!) ?? null, heat)
    // After the rig's camo (which would take the gadget's materials as the rig's): the gadget fades itself.
    this.showGadget(entry, events, camo)
    if (this.gadgetDebug) this.gadgetDebug.cameraLayers = camera.layers.mask
    const pose = firstPersonPose(entry.rig, events, this.pose)
    // The thrown object has left the hand from its release on (wind-up before it, regrab draw after).
    const thrown = throwPhase(clipOfRig(entry.rig, 'throw_weapon'), events.weaponSwitches, events.frame, events.fps)
    const released = !!thrown?.released
    if (released || entry.heldHidden) {
      for (const o of entry.held) o.visible = !released
      entry.heldHidden = released
    }
    for (let i = 0; i < entry.actionList.length; i++) entry.actionList[i].weight = 0
    const idle = entry.actions.get(entry.clip.name)!
    const base = pose.base && entry.actions.get(pose.base.name)
    const fire = pose.fire && entry.actions.get(pose.fire.name)
    const fireWeight = fire ? pose.fireWeight : 0
    const fireReplaces = !!fire && !pose.fire?.overlay && pose.fire?.type !== 'overlay' && pose.fire?.type !== 'replacement'
    const baseWeight = base ? pose.baseWeight * (fireReplaces ? 1 - fireWeight : 1) : 0
    // A clip just cut (a draw giving way, `FirstPersonPose.outgoing`) fades out under everything else.
    const outgoing = pose.outgoing && pose.outgoing !== pose.base && pose.outgoing !== pose.fire ? entry.actions.get(pose.outgoing.name) : null
    const outgoingWeight = outgoing ? pose.outgoingWeight * (fireReplaces ? 1 - fireWeight : 1) : 0
    const rest = outgoing ? 1 - pose.outgoingWeight : 1
    idle.time = clipTime(entry.clip, events.frame, events.fps)
    idle.weight = (pose.base?.type === 'replacement' || pose.base?.type === 'overlay' || pose.base?.overlay ? 1 : 1 - baseWeight) * (fireReplaces ? 1 - fireWeight : 1) * rest
    if (base) { base.time = pose.baseTime; base.weight = baseWeight * rest }
    if (outgoing) { outgoing.time = pose.outgoingTime; outgoing.weight = outgoingWeight }
    if (fire) { fire.time = pose.fireTime; fire.weight = fireWeight }
    // The walk/run sway, additive (an overlay clip), on top of whatever the rig plays. The
    // front/back variant and the strafe variant on the move's side both play concurrently, each
    // at its own smooth weight (`firstPersonActions3d.movingBlend`): a diagonal move blends both,
    // a turn through the angle crossfades between them instead of popping. Both actions already
    // exist on the mixer from rig load (every rig clip gets an action, `loadRig`'s `actions` map
    // below) — nothing is created here on a strafe's first frame.
    const move = pose.move && pose.move !== pose.base && pose.move !== pose.fire ? entry.actions.get(pose.move.name) : null
    if (move) { move.time = pose.moveTime; move.weight = pose.moveWeight }
    const moveSide = pose.moveSide && pose.moveSide !== pose.base && pose.moveSide !== pose.fire && pose.moveSide !== pose.move
      ? entry.actions.get(pose.moveSide.name) : null
    if (moveSide) { moveSide.time = pose.moveSideTime; moveSide.weight = pose.moveSideWeight }
    entry.mixer.update(0)
    applyRigRecoil(entry.root, recoil, entry.pivot ?? entry.muzzle?.muzzle ?? SCRATCH_ORIGIN)
    this.place(camera)
    return true
  }

  /**
   * place poses the rig under the camera: the holder copies the camera and counter-scales to it
   * (`viewmodelScale`) in the camera's plane, the support carries the tuned grip on top of that.
   * The weapon thus keeps its projected size tuned at `VIEWMODEL_FOV` for any camera field; depth
   * (the holder's z) is not scaled: the distance to the eye follows the field, which is intended.
   * Grip offsets, applied in the scaled frame, keep their projection. `weaponFov` is the sight's
   * factor on the weapon's field while aiming (`ScopeView3d.weaponFov`, the west's `weapon fov scale`):
   * the weapon is drawn as at `VIEWMODEL_FOV x weaponFov`, so a narrower field draws it larger.
   */
  place(camera: THREE.PerspectiveCamera, weaponFov = 1): void {
    camera.updateWorldMatrix(true, false)
    camera.getWorldPosition(this.holder.position)
    camera.getWorldQuaternion(this.holder.quaternion)
    const scale = viewmodelScale(camera.fov, VIEWMODEL_FOV * weaponFov)
    this.holder.scale.set(scale, scale, 1)
    this.support.position.set(0, 0, 0)
    this.support.quaternion.identity()
    applyRigGrip(this.support.position, this.support.quaternion, rigGripOf(this.visibleKey))
    this.support.quaternion.multiply(ROTATION_RIG_CAMERA)
    // The arm armor picks up the map's environment where the player stands (null probe: reflections off).
    if (this.probeAt) {
      const probe = this.probeAt(this.holder.position)
      const now = probe instanceof THREE.Texture || probe === null ? null : probe
      const was = this.probeWritten
      const stamp = this.paint.paintStamp()
      if (stamp !== was.stamp || (now === null && probe !== was.probe) || now?.probe !== was.texture || now?.intensity !== was.intensity || now?.level !== was.level
        || now?.atlas?.texture !== was.atlas || now?.atlas?.slot !== was.slot || ++was.skipped >= PROBE_REWRITE_FRAMES) {
        this.probeWritten = { stamp, probe, texture: now?.probe, intensity: now?.intensity, level: now?.level, atlas: now?.atlas?.texture, slot: now?.atlas?.slot, skipped: 0 }
        this.paint.eachPainted((m) => assignPlayerProbe(m, probe))
      }
      // The visible rig's hung charm (showCharm): its own grafted materials, same probe, same frame.
      const charm = this.visible ? this.charms.get(this.visible) : null
      if (charm) assignPlayerProbes(standardMaterials([charm.copy]), probe)
    }
  }

  /**
   * viewReach: the view depth (distance along the camera's axis) of the shown rig's farthest point,
   * from each visible mesh's geometry box under its world matrix as last drawn; 0 when no rig shows.
   * The ambient occlusion keeps everything nearer out of its input (`postFx3d.graftRigExclusion`).
   * The boxes are the bind pose's (a skinned mesh's box does not follow its bones); on Live Fire
   * 19628ee2 at 28 s they reach 0.207 u, the bones 0.187 u.
   */
  viewReach(camera: THREE.Camera): number {
    if (!this.visible || !this.holder.visible) return 0
    const v = camera.matrixWorldInverse.elements
    let reach = 0
    this.holder.traverseVisible((o) => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh || !mesh.geometry) return
      const geometry = mesh.geometry
      if (!geometry.boundingBox) geometry.computeBoundingBox()
      const b = geometry.boundingBox!
      const e = mesh.matrixWorld.elements
      for (let i = 0; i < 8; i++) {
        const x = i & 1 ? b.max.x : b.min.x
        const y = i & 2 ? b.max.y : b.min.y
        const z = i & 4 ? b.max.z : b.min.z
        const wx = e[0] * x + e[4] * y + e[8] * z + e[12]
        const wy = e[1] * x + e[5] * y + e[9] * z + e[13]
        const wz = e[2] * x + e[6] * y + e[10] * z + e[14]
        reach = Math.max(reach, -(v[2] * wx + v[6] * wy + v[10] * wz + v[14]))
      }
    })
    return reach
  }

  /**
   * rigLoaded: is weapon `weaponKey`'s rig known to the index (so it will load)? False without a
   * loaded index or for a weapon with no rig: the shot then follows the static model, not the rig.
   */
  rigLoaded(weaponKey: string | null): boolean {
    return !!(weaponKey && this.rigFor(weaponKey))
  }

  /**
   * weaponKeyForRig: the weapon model key of the rig with file `file`, null without a loaded index
   * (preloading requests these keys for the followed player, `preparePlayer`).
   */
  weaponKeyForRig(file: string): string | null {
    return this.weaponFiles.get(file) ?? null
  }

  /**
   * preparePlayer: player `xuid` is followed in first person — starts dressing the pieces and
   * painting EVERY loaded rig (the one held and the others, so weapon switches find their
   * coating ready instead of falling back to the static model). Prewarming does the same work
   * on the loading screen for every player.
   */
  preparePlayer(xuid: string, armory: SpartanArmory | null = this.armory): void {
    // The scene's armory, not only the one a first-person frame last handed over: a load whose
    // first frame was not in first person (or did not draw this player) had none, and the
    // paint never started inside the load.
    this.follow(armory ?? this.armory, xuid)
    this.prepareRig()
  }

  /**
   * muzzleView: the held rig's muzzle, in CAMERA frame (x right, y up, -z forward), composed the
   * way `place` poses the holder for a camera fixed at the origin. False without a loaded rig
   * for `weaponKey` (the weapon has no rig, or it isn't loaded yet: the shot uses the static
   * model). `out` is filled in, allocating nothing.
   */
  muzzleView(weaponKey: string | null, out: THREE.Vector3): boolean {
    const rig = weaponKey ? this.rigFor(weaponKey) : null
    const entry = rig ? this.entries.get(rig.file) : null
    const st = entry?.muzzle
    if (!rig || !entry || !st) return false
    out.copy(muzzlePoseCamera(st, rigGripOf(weaponKey), SCRATCH_MUZZLE_VIEW))
    // The holder is counter-scaled in the camera's plane (`place`): the drawn muzzle follows.
    out.x *= this.holder.scale.x
    out.y *= this.holder.scale.y
    return true
  }

  /**
   * muzzleWorld: the visible rig's muzzle in WORLD space, read at the rendered frame (the local
   * holder's world matrix is refreshed), for a rig posed by `show`. `pos`: the muzzle, `axis`:
   * the unit muzzle direction, in world space. False without a visible rig or a measured muzzle.
   * No shot or frame allocates.
   */
  muzzleWorld(pos: THREE.Vector3, axis: THREE.Vector3): boolean {
    const rig = this.visibleKey ? this.rigFor(this.visibleKey) : null
    const st = rig ? this.entries.get(rig.file)?.muzzle : null
    if (!this.visible || !st?.localHolder || !st.point || !st.localAxis) return false
    muzzleWorldPose(st.localHolder, st.point, st.localAxis, pos, axis)
    return true
  }

  /**
   * leftHandWorld: where a first-person grapple cable leaves, in WORLD space at the rendered
   * frame (`grapple3d_logic.fpCableStart`): the left hand bone of the visible rig, otherwise the
   * estimated left hand carried by the camera the holder copies (`place`). Allocates nothing.
   */
  leftHandWorld(out: THREE.Vector3): THREE.Vector3 {
    const rig = this.visible && this.visibleKey ? this.rigFor(this.visibleKey) : null
    const hand = rig ? this.entries.get(rig.file)?.leftHand ?? null : null
    if (hand) {
      hand.updateWorldMatrix(true, false)
      hand.getWorldPosition(this.handWorld)
    }
    return fpCableStart(this.holder.position, this.holder.quaternion, hand ? this.handWorld : null, out)
  }

  /**
   * boneWorld: the world matrix of bone `name` of the visible rig at the rendered frame, written in
   * `out`; false without a visible rig or when it has no bone of that name (the arms rig carries the
   * arms and hands, not the body).
   */
  boneWorld(name: string, out: THREE.Matrix4): boolean {
    if (!this.visible) return false
    const bone = this.visible.getObjectByName(name)
    if (!bone) return false
    bone.updateWorldMatrix(true, false)
    out.copy(bone.matrixWorld)
    return true
  }

  /** shownWeapon: the weapon key of the rig shown this frame, null when none is. */
  shownWeapon(): string | null {
    return this.visible ? this.visibleKey : null
  }

  /**
   * effectAnchor: the WORLD frame of the idle-effect marker `marker` of weapon `key` on the visible
   * rig, at the rendered frame: its bone's world matrix, then the marker's offset and rotation in that
   * bone's frame. `instance`: which instance of the marker, in the index's order (the Heatwave's vent marker
   * sits on both fins). False when that weapon's rig is not the one shown, or lacks the marker or its bone.
   */
  effectAnchor(key: string, marker: string, out: THREE.Matrix4, instance = 0): boolean {
    this.anchorMiss = null
    if (!this.visible || this.visibleKey !== key) {
      this.anchorMiss = `rig shown: ${this.visible ? this.visibleKey : 'none'}`
      return false
    }
    const m = this.effectMarkers.get(key)?.filter((x) => x.marker === marker)[instance]
    if (!m) {
      this.anchorMiss = `no marker ${marker} #${instance} on rig ${key} (${this.effectMarkers.get(key)?.length ?? 0} markers)`
      return false
    }
    let bones = this.effectBones.get(this.visible)
    if (!bones) this.effectBones.set(this.visible, (bones = new Map()))
    if (!bones.has(m.bone)) bones.set(m.bone, this.visible.getObjectByName(m.bone) ?? null)
    const bone = bones.get(m.bone)
    if (!bone) {
      this.anchorMiss = `no bone ${m.bone} on rig ${key}`
      return false
    }
    bone.updateWorldMatrix(true, false)
    const q = m.rotation
    SCRATCH_MARKER.makeRotationFromQuaternion(q ? MARKER_QUAT.set(q[0], q[1], q[2], q[3]) : MARKER_QUAT.identity())
    out.copy(bone.matrixWorld).multiply(SCRATCH_MARKER.setPosition(m.position[0], m.position[1], m.position[2]))
    return true
  }

  /** clipDuration: the length (s) of the clip the rig of weapon `key` plays for `action`, null without one. */
  clipDuration(key: string, action: string): number | null {
    const rig = this.rigFor(key)
    return rig ? clipOfRig(rig, action)?.durationSeconds ?? null : null
  }

  /**
   * useGadgets sets how the rig finds an equipment family's gadget in use: its model and the body
   * marker it sits at (`heldEquipment3d`), null when it has none (yet).
   */
  useGadgets(resolve: ((family: string) => GadgetInUse | null) | null): void {
    this.gadgets = resolve
  }

  /**
   * useCamo sets how the rig learns whether the match has active camo: then each rig's paint is
   * linked translucent too (`rigPaint3d.compileCloaked`), before the camo's first frame needs it.
   */
  useCamo(inMatch: (() => boolean) | null): void {
    this.camoInMatch = inMatch
  }

  /**
   * showGadget: while an equipment's use clip plays (the latest use, within its clip's length), its
   * gadget hangs on the rig bone of its use marker (`left_grip` in the left hand, `knockback_attach`
   * on the forearm), at the Spartan body marker's frame in that bone (INFERRED: the arms model's own
   * markers are not exported; the bones share their names and roles). Outside a use clip, the
   * carried family's gadget when it stays on that marker while carried (`GadgetInUse.stays`).
   */
  private showGadget(entry: NonNullable<Entry>, events: FirstPersonFrameEvents, camo: number): void {
    const usage = useAt(events.usages, events.frame)
    const clip = usage?.family ? clipOfRig(entry.rig, usage.action) : null
    const playing = !!usage && !!clip && (events.frame - usage.frame) / events.fps < clip.durationSeconds
    let gadget = playing && this.gadgets ? this.gadgets(usage.family!) : null
    let source: HeldGadgetDebugFrame['source'] = gadget ? 'use' : 'none'
    let carriedStays = false
    if (!gadget && events.carried && this.gadgets) {
      const carried = this.gadgets(events.carried)
      carriedStays = !!carried?.stays
      if (carried?.stays) { gadget = carried; source = 'carried' }
    }
    const bone = gadget?.marker ? boneNamed(entry.root, gadget.marker.bone, this.gadgetBones) : null
    this.gadgetDebug = {
      usageFamily: usage?.family ?? null,
      usageAction: usage?.action ?? null,
      clipFound: !!clip,
      playing,
      carriedFamily: events.carried ?? null,
      carriedStays,
      source,
      resolved: !!gadget,
      modelLoaded: !!gadget?.model,
      markerFound: !!gadget?.marker,
      markerBone: gadget?.marker?.bone ?? null,
      boneFound: !!bone,
    }
    // Made at load (CLAUDE.md, "Anything new that draws"): the copy shown is the one `prepareGadgets`
    // hung hidden on this rig before the warm-up, its own materials compiled with the rig. A copy made
    // here at its first show linked inside the draw (e67b8f52, 2026-12-18: the camo module's
    // mat_28f4f7ce under b_l_grip, 0.6 to 3.4 s), even with a squished copy warmed on a holder of its
    // own. A family the load did not prepare links off the main thread, hidden until then.
    const family = gadget ? (source === 'use' ? usage!.family! : events.carried!) : null
    const prepared = this.preparedGadgets.get(entry.root)
    const shown = family && gadget?.model && bone && gadget.marker ? prepared?.get(family) ?? null : null
    if (prepared) for (const g of prepared.values()) if (g !== shown) g.setVisible(false)
    this.gadgetDebug.gadgetFamilies = [...this.gadgetFamilies]
    this.gadgetDebug.preparedFamilies = prepared ? [...prepared.keys()] : []
    this.gadgetDebug.preparedShown = !!shown
    if (shown) {
      this.gadget.hide()
      shown.show(gadget!.model, bone, gadget!.marker, camo, gadget!.look)
      shown.setVisible(true)
      this.shownGadget = shown
      return
    }
    this.gadget.show(gadget?.model ?? null, bone, gadget?.marker ?? null, camo, gadget?.look)
    this.shownGadget = this.gadget
    const copy = this.gadget.object
    if (copy && copy !== this.fallbackCopy) {
      this.fallbackCopy = copy
      copy.visible = false
      copy.visible = linkThenShow(copy, () => { if (this.fallbackCopy === copy) copy.visible = true }, false, 'first-person-gadget')
    }
  }

  /** gadgetDrawn: the gadget the visible rig holds this frame and its model key, null when none (HeldGadget.drawn). */
  gadgetDrawn(): { key: string; object: THREE.Object3D; family?: string | null } | null {
    return this.visible ? this.shownGadget?.drawn() ?? null : null
  }

  /**
   * prepareGadgets: the equipment families whose gadget the first-person hand can show (each one's
   * model, marker and look from `useGadgets`' resolver), called before the load's warm-up. Each
   * loaded rig gets a hidden copy of each on its use marker's bone (`hangPreparedGadgets`), squished
   * as the rig is, so the warm-up's compile of `loadedRoots` links the exact programs `showGadget`
   * shows; a rig loaded later gets them before its own compile (`linkLateRig`). The charms' scheme
   * (`prepareCharms`).
   */
  prepareGadgets(families: readonly string[]): void {
    this.gadgetFamilies = [...families]
    for (const entry of this.entries.values()) if (entry) this.hangPreparedGadgets(entry.root)
  }

  /**
   * hangPreparedGadgets hangs, hidden, a copy of each prepared family's gadget not yet on rig `root`,
   * on its use marker's bone; a family whose model or marker is not there yet is skipped (the next
   * `prepareGadgets` call, when they arrive, hangs it). Answers the copies it hung.
   */
  private hangPreparedGadgets(root: THREE.Object3D): THREE.Object3D[] {
    const hung: THREE.Object3D[] = []
    if (this.gadgetFamilies.length === 0 || !this.gadgets) return hung
    let copies = this.preparedGadgets.get(root)
    if (!copies) this.preparedGadgets.set(root, (copies = new Map()))
    for (const family of this.gadgetFamilies) {
      if (copies.has(family)) continue
      const use = this.gadgets(family)
      const bone = use?.model && use.marker ? boneNamed(root, use.marker.bone, this.gadgetBones) : null
      if (!use?.model || !bone) continue
      const g = new HeldGadget(() => this.camoInMatch?.() ?? false)
      g.show(use.model, bone, use.marker, 0, use.look)
      g.setVisible(false)
      copies.set(family, g)
      if (g.object) hung.push(g.object)
    }
    return hung
  }

  /**
   * compileGadgetStates links, for the load's warm-up (its `stateCompiles`), every prepared gadget
   * copy under active camo (`compileCloaked`, the translucent program `HeldGadget.fade` and the rig's
   * camo switch it to) and that again under the level probe when it is another size, as
   * `compileCharmStates` does for the charms. The opaque state is the warm-up's compile of
   * `loadedRoots`. Null when the match has no camo or no copy hangs.
   */
  compileGadgetStates(): Promise<void> | null {
    if (!(this.camoInMatch?.() ?? false)) return null
    const copies: THREE.Object3D[] = []
    for (const entry of this.entries.values()) {
      if (!entry) continue
      for (const g of this.preparedGadgets.get(entry.root)?.values() ?? []) if (g.object) copies.push(g.object)
    }
    if (copies.length === 0) return null
    const all: (Promise<void> | null)[] = copies.map((copy) => compileCloaked(copy))
    const variant = playerReflectionVariant()
    if (variant) withReflection(standardMaterials(copies), variant, () => { for (const copy of copies) all.push(compileCloaked(copy)) })
    const linking = all.filter((p): p is Promise<void> => p !== null)
    return linking.length > 0 ? Promise.all(linking).then(() => undefined) : null
  }

  /** detachGadgets takes every prepared gadget copy off rig `root` and frees their own materials. */
  private detachGadgets(root: THREE.Object3D): void {
    for (const g of this.preparedGadgets.get(root)?.values() ?? []) {
      if (this.shownGadget === g) this.shownGadget = null
      g.dispose()
    }
    this.preparedGadgets.delete(root)
  }

  /**
   * heldGadgetDebug: plain values for `window.__it3dHeldGadgetDebug` — the last `showGadget`
   * resolution (which of model / marker / bone were found) plus the drawn copy's own state
   * (`HeldGadget.debug`): parent, visibility up its chain, world position, material. Null without
   * a visible rig (no followed first-person player shown this frame).
   */
  heldGadgetDebug(): (HeldGadgetDebugFrame & ReturnType<HeldGadget['debug']>) | null {
    if (!this.visible || !this.gadgetDebug) return null
    return { ...this.gadgetDebug, ...(this.shownGadget ?? this.gadget).debug() }
  }

  hide(): void {
    this.gadget.hide()
    if (this.visible) this.visible.visible = false
    this.visible = null
    this.visibleKey = null
  }

  /**
   * showTranslocator draws the Quantum Translocator's carrier shell (`translocatorShell3d`) on the
   * visible rig's arms, the unit's own mesh in first person (the weapon is not the unit's), or
   * hides it (null). Each rig's pass is made hidden as the rig loads (`loadRig`) when the match has a
   * translocator, so the warm-up links it with the rig (CLAUDE.md, "Anything new that draws").
   */
  showTranslocator(play: TranslocatorShellPlay | null): void {
    const root = this.visible
    for (const [r, s] of this.translocShells) showTranslocatorShell(s, r === root ? play : null)
  }

  /**
   * showHealth draws the biped's health pass (`shieldEventShell3d`, `HealthPlay`) on the visible
   * rig's arms, or hides it (null). The game draws the attachment's shield generator on the
   * first-person arms (Jordan's captures, references\jordan\players\fp-shield-hit-arm-hex.png): a hex
   * net over forearm and glove while the shield is partly down, the gun bare. Each rig's pass is made
   * hidden as the rig loads (`loadRig`), so the warm-up links it with the rig.
   */
  showHealth(play: HealthPlay | null, team: THREE.Color | null, gameTime: number): void {
    const root = this.visible
    for (const [r, s] of this.healthShells) showHealthShell(s, r === root && team ? play : null, team ?? HEALTH_NO_TEAM, gameTime)
  }

  /**
   * useSightParts sets how the rigs find what each weapon's sight puts on it (`WeaponModels.sightParts`:
   * the Bandit Evo's Holopoint, the BR75's scope), each posed on the rig at its own marker of that name.
   * Set before the rigs load: a rig loaded without it carries none.
   */
  useSightParts(resolve: ((key: string) => Promise<{ object: THREE.Object3D; part: SightPart }[]>) | null): void {
    this.sightPartsOf = resolve
  }

  /** useCharms sets how the rig finds the followed player's charm on a weapon (`WeaponCharms.charmFor`); null: none. */
  useCharms(resolve: ((xuid: string, weaponKey: string) => WeaponCharm | null) | null): void {
    this.charmOf = resolve
  }

  /**
   * showCharm hangs the followed player's charm on the rig shown for `weaponKey`: on the bone of the
   * rig's own "charm" marker (`CHARM_MARKER`, the index's effect markers), at the marker's frame in
   * that bone, scale 1 (INFERRED, as in third person). Its materials are its own copies (the rig's
   * camo fades them in place).
   *
   * Made at load (CLAUDE.md, "Anything new that draws"): the copy shown is the one `prepareCharms`
   * hung hidden on this rig before the warm-up, so its own materials were compiled with the rig. A
   * copy made here at its first show was a new material linked inside the draw (2b58d3c0 on
   * 0.1.2-test.14, 2026-12-06: `mat_8c679ca6` under b_r_hand, 857 ms, first drawn by the exposure
   * meter's 192x108 pass). A charm the load did not prepare is linked off the main thread and stays
   * hidden until then (`linkThenShow`). A rig without the marker hangs none.
   */
  private showCharm(entry: NonNullable<Entry>, weaponKey: string): void {
    // The charm is equipped per weapon model key (`weapon_coatings[].model_key`); the rigs are keyed by the weapon id.
    const modelKey = weaponModelKey(weaponKey)
    const charm = this.xuid && this.charmOf && modelKey ? this.charmOf(this.xuid, modelKey) : null
    const hung = this.charms.get(entry.root)
    if (hung && charm && hung.source === charm.model && hung.weaponKey === weaponKey) return
    if (hung) {
      this.takeCharmOff(entry.root, hung.copy)
      this.charms.delete(entry.root)
    }
    if (!charm) return
    const bone = this.charmBone(entry.root, weaponKey)
    if (!bone) return
    const m = bone.marker
    const prepared = this.preparedCharms.get(entry.root)?.get(charm.model) ?? null
    const copy = prepared ?? firstPersonCharmCopy(charm.model, (m) => this.paint.graftExtraMaterial(entry.rig.file, m))
    copy.position.set(m.position[0], m.position[1], m.position[2])
    if (m.rotation) copy.quaternion.set(m.rotation[0], m.rotation[1], m.rotation[2], m.rotation[3])
    else copy.quaternion.identity()
    bone.object.add(copy)
    // Swings from the marker as in third person (`charmSwing3d`): it only turns the compiled copy.
    swingCharm(copy, charm.collision ?? null)
    if (prepared) copy.visible = true
    else {
      copy.visible = false
      copy.visible = linkThenShow(copy, () => { if (this.charms.get(entry.root)?.copy === copy) copy.visible = true }, false, 'first-person-charm')
    }
    this.charms.set(entry.root, { source: charm.model, weaponKey, copy })
  }

  /** charmBone: the bone of `weaponKey`'s "charm" marker on rig `root`, with the marker; null without either. */
  private charmBone(root: THREE.Object3D, weaponKey: string): { object: THREE.Object3D; marker: RigEffectMarker } | null {
    const marker = this.effectMarkers.get(weaponKey)?.find((x) => x.marker === CHARM_MARKER)
    const object = marker ? root.getObjectByName(marker.bone) : null
    return marker && object ? { object, marker } : null
  }

  /** takeCharmOff: a prepared copy is hidden and kept (its programs stay linked); one made late is removed and its own materials freed. */
  private takeCharmOff(root: THREE.Object3D, copy: THREE.Object3D): void {
    if ([...(this.preparedCharms.get(root)?.values() ?? [])].includes(copy)) {
      copy.visible = false
      return
    }
    copy.removeFromParent()
    copy.traverse((o) => {
      if (o instanceof THREE.Mesh) for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.dispose()
    })
  }

  /**
   * prepareCharms: the match's charm models (`WeaponCharms.sources`), called before the load's
   * warm-up. Each loaded rig gets a hidden copy of each, with its own materials, on the bone of the
   * rig's "charm" marker (`hangPreparedCharms`), so the warm-up compiles the exact materials
   * `showCharm` shows; a rig loaded later gets them before its own compile (`linkLateRig`).
   */
  prepareCharms(sources: readonly THREE.Object3D[]): void {
    this.charmSources = [...sources]
    for (const [file, entry] of this.entries) if (entry) this.hangPreparedCharms(file, entry.root)
  }

  /**
   * compileCharmStates links, for the load's warm-up (its `stateCompiles`), every charm copy on the
   * loaded rigs in the states a later moment puts it in that the warm-up's own compile of the rigs
   * does not: under active camo (`compileCloaked`, the translucent program the rig's camo switches
   * the copy to, `camouflageRig3d`), and that again under the level probe when it is another size
   * (`playerReflectionVariant`, as `rigPaint3d.apply` does for the rig's painted parts). The rigs
   * the load paints link their camo state in `RigPaint3d.apply`, which runs before `prepareCharms`
   * hangs the copies and only once per rig root: the copies were never in it, and the camo's first
   * frame linked the charm inside the draw (Live Fire 84057a7d, test.64, film 1:04: `mat_8c679ca6`
   * under b_r_hand, 2.4 s, freeze wmxecf5ia1zgs-2). Null when the match has no camo or no copy hangs.
   * The opaque state (and its level-probe variant) is the warm-up's compile of `loadedRoots`.
   */
  compileCharmStates(): Promise<void> | null {
    if (!(this.camoInMatch?.() ?? false)) return null
    const copies = this.preparedCharmCopies()
    if (copies.length === 0) return null
    const all: (Promise<void> | null)[] = copies.map((copy) => compileCloaked(copy))
    const variant = playerReflectionVariant()
    if (variant) withReflection(standardMaterials(copies), variant, () => { for (const copy of copies) all.push(compileCloaked(copy)) })
    const linking = all.filter((p): p is Promise<void> => p !== null)
    return linking.length > 0 ? Promise.all(linking).then(() => undefined) : null
  }

  /**
   * compilePaintStates makes, for the load's warm-up (its `stateCompiles`), every prepared player's
   * painted copies of each loaded rig (`RigPaint3d.holdPrograms`: his coat over the rig's parts and
   * his arm pieces), links them in every state a follow uses and leaves them on hidden stand-ins
   * the warm-up's render draws (`releasePaintStandIns` after it). A follow in first person on ANY
   * prepared player then puts those same copies on, with nothing to build, link or set up. Null
   * when no rig has a prepared coat yet.
   */
  compilePaintStates(): Promise<void> | null {
    const linking: Promise<void>[] = []
    for (const [file, entry] of this.entries) {
      if (!entry) continue
      const p = this.paint.holdPrograms(file, entry.root, this.preparation.prepared(file))
      if (p) linking.push(p)
    }
    return linking.length > 0 ? Promise.all(linking).then(() => undefined) : null
  }

  /** releasePaintStandIns: the warm-up has drawn the held paint (`compilePaintStates`): its stand-ins leave the rigs. */
  releasePaintStandIns(): void { this.paint.releaseStandIns() }

  /** preparedCharmCopies: every charm copy `prepareCharms` hung on the loaded rigs (hidden or shown). */
  preparedCharmCopies(): THREE.Object3D[] {
    const out: THREE.Object3D[] = []
    for (const entry of this.entries.values()) if (entry) out.push(...(this.preparedCharms.get(entry.root)?.values() ?? []))
    return out
  }

  /**
   * weaponKeysOfFile: the weapons rig file `file` draws: every weapon whose default rig it is, and
   * for a weapon model rig (`<key>@model-<hex>.glb`, `rigOf`) its weapon. `weapons` holds only the
   * default rigs, so reading it alone found no weapon on a model rig: no charm was prepared on it,
   * and a player drawn with one made his charm at his first follow (`[first-person-charm]`, a 4.7 s
   * freeze on Live Fire abb84d42, 2026-12-20).
   */
  private weaponKeysOfFile(file: string): string[] {
    const keys: string[] = []
    for (const [key, r] of this.weapons) if (r.file === file) keys.push(key)
    const own = this.weaponModelRigs.has(file) ? this.weaponFiles.get(file) : undefined
    if (own && !keys.includes(own)) keys.push(own)
    return keys
  }

  /** hangPreparedCharms hangs, hidden, a copy of each prepared charm not yet on rig `root` (file `file`), at the first of its weapons' charm bones. */
  private hangPreparedCharms(file: string, root: THREE.Object3D): void {
    if (this.charmSources.length === 0) return
    let bone: { object: THREE.Object3D; marker: RigEffectMarker } | null = null
    for (const key of this.weaponKeysOfFile(file)) {
      bone = this.charmBone(root, key)
      if (bone) break
    }
    if (!bone) return
    let copies = this.preparedCharms.get(root)
    if (!copies) this.preparedCharms.set(root, (copies = new Map()))
    for (const source of this.charmSources) {
      if (copies.has(source)) continue
      const copy = firstPersonCharmCopy(source, (m) => this.paint.graftExtraMaterial(file, m))
      copy.visible = false
      copy.position.set(bone.marker.position[0], bone.marker.position[1], bone.marker.position[2])
      bone.object.add(copy)
      copies.set(source, copy)
    }
  }

  /** detachCharms takes every charm copy off rig `root` and frees their own materials (their geometry and textures are the weapon library's). */
  private detachCharms(root: THREE.Object3D): void {
    const copies = new Set(this.preparedCharms.get(root)?.values() ?? [])
    const hung = this.charms.get(root)
    if (hung) copies.add(hung.copy)
    for (const copy of copies) {
      copy.removeFromParent()
      copy.traverse((o) => {
        if (o instanceof THREE.Mesh) for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.dispose()
      })
    }
    this.preparedCharms.delete(root)
    this.charms.delete(root)
  }

  /**
   * attachSightParts: a copy of each sight part of every weapon drawn by rig `rig`, on the bone of the
   * rig's marker of the part's name, at the marker's frame in that bone (the index's effect markers,
   * the frame `effectAnchor` reads), hidden. Its materials are its own: the rig's camo fades them in place.
   */
  private async attachSightParts(rig: FirstPersonRig, entry: NonNullable<Entry>): Promise<void> {
    if (!this.sightPartsOf) return
    for (const [key, r] of this.weapons) {
      if (r.file !== rig.file) continue
      const copies: THREE.Object3D[] = []
      for (const { object, part } of await this.sightPartsOf(key)) {
        const m = this.effectMarkers.get(key)?.find((x) => x.marker === part.marker)
        const bone = m ? entry.root.getObjectByName(m.bone) : null
        if (!m || !bone) {
          console.warn('3D replay: sight part not posed on the first-person rig', key, part.model, m ? `no bone ${m.bone}` : `no marker ${part.marker}`)
          continue
        }
        const copy = object.clone()
        copy.traverse((o) => {
          if (!(o instanceof THREE.Mesh)) return
          o.material = Array.isArray(o.material) ? o.material.map((x) => x.clone()) : o.material.clone()
          o.receiveShadow = true
        })
        copy.position.set(m.position[0], m.position[1], m.position[2])
        if (m.rotation) copy.quaternion.set(m.rotation[0], m.rotation[1], m.rotation[2], m.rotation[3])
        copy.userData.sightPart = part.model
        copy.visible = false
        bone.add(copy)
        copies.push(copy)
      }
      if (copies.length > 0) entry.parts.set(key, copies)
    }
  }

  /** detachSightParts takes the rig's sight parts off it and frees their own materials (their geometry and textures are the weapon library's). */
  private detachSightParts(entry: NonNullable<Entry>): void {
    for (const copies of entry.parts.values()) {
      for (const copy of copies) {
        copy.removeFromParent()
        copy.traverse((o) => {
          if (o instanceof THREE.Mesh) for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.dispose()
        })
      }
    }
    entry.parts.clear()
  }

  /** useTranslocator sets how the rigs learn whether the match has a Quantum Translocator (`showTranslocator`). */
  useTranslocator(inMatch: (() => boolean) | null): void {
    this.translocInMatch = inMatch
  }

  /** prepareRig: prepares each loaded rig for prewarming, pieces then painting. */
  prepareRig(): void {
    // Asks for the dress if no body asked yet (it starts loading, held by the gate).
    if (this.xuid) this.armory?.dress(this.xuid)
    if (this.xuid && this.armory?.pending(this.xuid)) {
      // Prepared again once the dress lands. Nothing else asked while loading: the rigs that
      // had finished loading before it never got their pieces and paint until the first frame
      // after ready, and the match showed plain arms and weapon for seconds while the coat linked
      // (Jordan, Origin and Live Fire, 2026-12-02). Held by the gate, so the paint the retry
      // starts is tracked before the gate can go idle.
      const xuid = this.xuid
      const armory = this.armory
      if (this.dressWait?.xuid === xuid && this.dressWait.armory === armory) return
      const dressed = armory.dressed(xuid)
      if (!dressed) return
      this.dressWait = { xuid, armory }
      const retry = dressed.then(() => {
        if (this.dressWait?.xuid === xuid && this.dressWait.armory === armory) this.dressWait = null
        if (this.xuid === xuid && this.armory === armory && !this.abort.signal.aborted) this.prepareRig()
      })
      void (this.gate?.track(retry) ?? retry)
      return
    }
    for (const [file, entry] of this.entries) {
      if (!entry) continue
      this.dressing.refresh(file, entry.root)
      if (!this.dressing.busy(file)) this.paint.refresh(file, entry.root)
    }
  }

  /** loadedRoots: the roots of loaded rigs (attached to the scene), for prewarming's texture walk. */
  loadedRoots(): THREE.Object3D[] {
    return [...this.entries.values()].filter((e): e is NonNullable<Entry> => !!e).map((e) => e.root)
  }

  dispose(): void {
    this.gadget.dispose()
    this.preparation.dispose()
    this.paint.changePlayer()
    this.paint.dispose()
    this.dressing.changePlayer()
    this.abort.abort()
    this.pieceLoader.dispose()
    this.holder.removeFromParent()
    for (const entry of this.entries.values()) if (entry) { this.detachSightParts(entry); this.release(entry.root) }
    this.entries.clear()
    this.translocShells.clear()
    for (const s of this.healthShells.values()) releaseHealthShell(s)
    this.healthShells.clear()
  }

  private release(root: THREE.Object3D): void {
    // Off first: a charm's geometry and textures belong to the weapon library, not the rig.
    this.detachCharms(root)
    // The prepared gadget copies too: their geometry is the weapon library's.
    this.detachGadgets(root)
    releaseScopeLens((root.userData.scopeLensOverlays as THREE.Mesh[] | undefined) ?? [])
    root.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return
      object.geometry.dispose()
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        for (const value of [...Object.values(material), ...Object.values(material.userData.armorMaps ?? {})]) if (value instanceof THREE.Texture) value.dispose()
        material.dispose()
      }
    })
  }

  /**
   * measureMuzzle: measures the rig's muzzle and barrel axis ONCE (holder frame), at the idle
   * pose: the rig poses the holder at a fixed origin (`place` on a camera at the origin), poses
   * idle at t=0 (actions blend at their resting weight), and `muzzlePose` reads the weapon
   * meshes' vertices in the holder's space. Without an index axis, the barrel points away from
   * the eye.
   */
  private measureMuzzle(entry: NonNullable<Entry>): void {
    const support = this.support
    support.position.copy(SCRATCH_ORIGIN)
    support.quaternion.copy(SCRATCH_IDENTITY)
    const idle = entry.actions.get(entry.clip.name)
    for (let i = 0; i < entry.actionList.length; i++) entry.actionList[i].weight = 0
    if (idle) {
      idle.time = 0
      idle.weight = 1
    }
    entry.mixer.update(0)
    const idleWeapon = entry.rig.idleWeapon
    const rigAxis = idleWeapon ? SCRATCH_RIG_AXIS.set(idleWeapon.forward[0], idleWeapon.forward[1], idleWeapon.forward[2]) : null
    const st: StMuzzle = { muzzle: new THREE.Vector3(), axis: new THREE.Vector3() }
    if (!muzzlePose(entry.root, support, (m) => isArmMaterial(this.paint.sourceMaterial(m)), rigAxis, st)) return
    // The same muzzle in its holder's LOCAL frame: this one follows the animated rig, posed per frame.
    const local: MuzzleLocal = { localHolder: entry.root, point: new THREE.Vector3(), axis: new THREE.Vector3() }
    if (muzzleLocalPose(entry.root, support, (m) => isArmMaterial(this.paint.sourceMaterial(m)), rigAxis, local)) {
      st.localHolder = local.localHolder
      st.point = local.point
      st.localAxis = local.axis
    }
    entry.muzzle = st
  }

  /**
   * Load the rig `rig`, once per file. `gate`: the load holds the loading screen
   * (`gate.idle`) — true for the visible rig (the first frame shows one), false for the
   * eagerly preloaded rigs (`preload`), which load without blocking playback. If an
   * ungated load is already in flight and a gated one is requested, it is promoted to gated.
   */
  private loadRig(rig: FirstPersonRig, gate = false): void {
    if (this.entries.get(rig.file)) return
    const inProgress = this.loads.get(rig.file)
    if (inProgress) {
      if (gate && !inProgress.gate) { inProgress.gate = true; this.gate?.track(inProgress.p) }
      return
    }
    this.entries.set(rig.file, null)
    const loading = (async () => {
      try {
        const clip = clipOfRig(rig, 'idle')
        if (!clip) throw new Error('missing idle clip')
        const path = rigUrl(this.folder, rig.file)
        const buffer = await fetchMesh(path, () => {}, this.abort.signal)
        const gltf = await withKtx2(new GLTFLoader(), this.ktx2).parseAsync(buffer, `${API_BASE_URL}${this.folder}/`)
        const animation = gltf.animations.find((a) => a.name === clip.name)
        if (!animation) {
          this.release(gltf.scene)
          throw new Error('missing idle animation')
        }
        if (this.abort.signal.aborted) {
          this.release(gltf.scene)
          return
        }
        // The Energy Sword's blade (or any other Hologram-shader material) on this rig is drawn by
        // the game's real pixel program, before the fallback loop below would otherwise give it
        // the flat energize() fill (energyField3d.ts); the swap leaves a MeshBasicMaterial, which
        // darkMetalFallback's own MeshStandardMaterial checks then leave alone.
        drawHolograms(gltf.scene, ((i: number) => gltf.parser.getDependency('texture', i)) as HologramTextureLoader)
        gltf.scene.traverse((object) => {
          if (!(object instanceof THREE.Mesh)) return
          if (object instanceof THREE.SkinnedMesh) object.frustumCulled = false
          // The rig takes the sun's shadow where the player stands, as the level does (a GLB mesh
          // defaults to false: indoors the rig drew in full sun). It casts none: the body does.
          object.receiveShadow = true
          for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
            // The map's sampler (MAP_ANISOTROPY), set before the first upload: three defaults to 1.
            filterAnisotropically(material)
            if (!isPaintedMaterial(material)) {
              darkMetalFallback(material)
              // A colored sheet decal bakes to its print with coverage in alpha; it draws
              // blended over the surface beneath it, as the weapons library's models do.
              applyDecalDraw(object, material)
              continue
            }
            material.color.setRGB(ARMURE_NEUTRE, ARMURE_NEUTRE, ARMURE_NEUTRE)
            material.roughness = RUGOSITE_ARMURE_NEUTRE
          }
        })
        await rawMaps(gltf.scene, gltf.parser, (m) => isPaintedMaterial(m) && !!m.userData.style)
          .catch((error: unknown) => console.warn('3D replay: arm masks unavailable', error))
        if (this.abort.signal.aborted) {
          this.release(gltf.scene)
          return
        }
        // The weapon's own light at the game's color x force, and the light the game animates, as a map's.
        driveModelGlow(gltf.scene, this.glowAnimation)
        animation.duration = clip.durationSeconds
        const mixer = new THREE.AnimationMixer(gltf.scene)
        const actions = new Map<string, THREE.AnimationAction>()
        for (const meta of rig.clips) {
          const animationRig = gltf.animations.find((a) => a.name === meta.name)
          if (!animationRig) continue
          animationRig.duration = meta.durationSeconds
          const action = mixer.clipAction(animationRig)
          if (meta.overlay || meta.type === 'overlay') action.blendMode = THREE.AdditiveAnimationBlendMode
          action.play()
          actions.set(meta.name, action)
        }
        const actionList = [...actions.values()]
        // The object in hand's own meshes: every rig mesh with no arm material (the classing the muzzle
        // reads too), taken before shells, lenses, charms, sights and gadgets hang on it. A thrown flag
        // hides them from its release (`show`).
        const held: THREE.Object3D[] = []
        gltf.scene.traverse((o) => {
          if (!(o instanceof THREE.Mesh)) return
          const ms = Array.isArray(o.material) ? o.material : [o.material]
          if (ms.length > 0 && ms.every((m) => !isArmMaterial(this.paint.sourceMaterial(m)))) held.push(o)
        })
        gltf.scene.visible = false
        // The rig (and everything hung on it) draws with the game's first-person depth squish (`fpDepth3d`).
        gltf.scene.userData[FP_SQUISH_MARK] = true
        this.support.add(gltf.scene)
        // The translocator's shell on the arms, hidden, in the scene before the warm-up (showTranslocator).
        if (this.translocInMatch?.()) {
          this.translocShells.set(gltf.scene, makeTranslocatorShell(gltf.scene, (m) => !Array.isArray(m.material) && isArmMaterial(this.paint.sourceMaterial(m.material))))
        }
        // The biped's health pass on the arms, hidden, in the scene before the warm-up (showHealth).
        this.healthShells.set(gltf.scene, makeHealthShell(gltf.scene, (m) => !Array.isArray(m.material) && isArmMaterial(this.paint.sourceMaterial(m.material))))
        // The S7 Sniper's hip scope lens (scopeLens3d), in the rig before the warm-up; none on other weapons.
        gltf.scene.userData.scopeLensOverlays = buildScopeLens(gltf.scene)
        const entry: NonNullable<Entry> = { root: gltf.scene, mixer, clip, rig, actions, actionList, materials: [], pivot: recoilPivot(rig.idleWeapon), leftHand: gltf.scene.getObjectByName('b_l_hand') ?? null, counters: findCounterQuads(gltf.scene), parts: new Map(), held }
        // The weapon muzzle, once, at the idle pose: the rig is at rest, its resting position.
        this.measureMuzzle(entry)
        // What each weapon's sight puts on it, hidden on its bone until that weapon shows (after the
        // muzzle, which reads the weapon's own meshes). Before the entry is set: the rig never shows without them.
        await this.attachSightParts(rig, entry)
        // The match's charms, hidden on the rig's charm bone, so the compile below links them too.
        this.hangPreparedCharms(rig.file, gltf.scene)
        // The match's hand gadgets likewise, hidden on the rig's use marker bones (`prepareGadgets`).
        this.hangPreparedGadgets(gltf.scene)
        // The bones nothing hangs from leave the draws' walks (94 of the 126 objects one shown rig had there).
        hideBareBones(gltf.scene)
        // Arrived after the warm-up's compile: linked off the main thread before the entry exists
        // (`show` finds no entry until then, as while it loads), with its sight parts and shells.
        const linking = linkLateRig(gltf.scene, this.warmed)
        if (linking) await linking
        // Its baked-only copies (shared by every player), linked now: a player switch shows them
        // while the new paint computes, never the raw materials (`RigPaint3d.prepareBaked`).
        const bakedLinking = this.paint.prepareBaked(gltf.scene)
        if (bakedLinking) await bakedLinking
        // Before the warm-up, the gadgets once more, without waiting: `prepareGadgets` hangs them on
        // the rigs in `entries`, which this rig joins only below, so gadgets whose model or tables
        // arrived during the awaits above hang here; the warm-up compiles them with `loadedRoots`.
        if (!this.warmed) this.hangPreparedGadgets(gltf.scene)
        if (this.abort.signal.aborted) {
          this.detachSightParts(entry)
          this.release(gltf.scene)
          return
        }
        this.entries.set(rig.file, entry)
        const materials: THREE.Material[] = []
        gltf.scene.traverse((object) => {
          if (!(object instanceof THREE.Mesh)) return
          for (const m of Array.isArray(object.material) ? object.material : [object.material]) {
            if (isPaintedMaterial(m) && m.userData.style && !materials.includes(m)) materials.push(m)
          }
        })
        entry.materials = materials
        this.preparation.rigLoaded(rig.file)
        if (this.xuid && this.armory && !this.armory.pending(this.xuid)) this.prepareRig()
      } catch (error) {
        if (!this.abort.signal.aborted) console.warn('3D replay: first-person rig unavailable', rig.file, error)
        // A weapon model rig the server lacks: the default rig is drawn from now on (`rigFor`).
        if (this.weaponModelRigs.has(rig.file)) {
          this.weaponModelRigFailed.add(rig.file)
          this.entries.delete(rig.file)
        }
      } finally {
        this.loads.delete(rig.file)
      }
    })()
    this.loads.set(rig.file, { p: loading, gate })
    if (gate) this.gate?.track(loading)
    void loading
  }
}
