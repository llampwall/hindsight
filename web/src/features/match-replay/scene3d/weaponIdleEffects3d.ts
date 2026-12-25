// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * weaponIdleEffects3d.ts — THE PARTICLE EFFECTS HELD WEAPONS CARRY, drawn from the weapon library
 * (`idle_effects`, `weaponIdleEffects3dModel` for the data and the simulation): the Shock Rifle's
 * electricity around its barrel housing, and any other weapon whose tags give one.
 *
 * WHERE: third person on the weapon each holder is drawn holding (`drawnWeapon`), at the effect's
 * markers of the weapon model; first person on the first-person rig's weapon, at the same markers on
 * the rig's weapon bone (`firstPersonEffectAnchor`; the followed player's own avatar is not drawn
 * then). A system draws only in the view its camera mode names, and not while scoped when it is
 * turned off in aimed-down-sight.
 *
 * The mode's objects drawn on the ground by the objectives layer (the Oddball, a flag out of hand:
 * `Objectives3dLayer.placedObjects`) carry their effects the same way, third person, at the effect's
 * markers of the placed copy, on as a ready weapon's (ready, not reloading).
 *
 * WHEN: the effect's A scale is its weapon functions' (`effectScales`): on while the weapon is ready
 * (held, its ready animation over: the rig's `ready` clip length after a weapon change) and not
 * reloading (a reload of the film, from its start to the rig's reload clip length, cut by a shot).
 * The "Shots" switch hides them with the other shot effects.
 *
 * HOW: the game's particle shaders and the library's effect files (`particleDraw3d`, shared with the
 * shots' game effects).
 *
 * INFERRED, not read: the `ready` function following the first-person ready animation's length.
 */
import * as THREE from 'three'

import { frameToMs } from '@/lib/replay/replayLogic'

import { assetsOf } from '../model/assetsOf'
import { chargeHeldAt, heldCharges, type HeldCharge } from '../model/batteryGauge'
import { weaponInHand } from '../model/weaponInHand'
import { reloadEpisodesBySlot } from './filmActions3d'
import { costEnd, costRow, costStart, type CostRow } from './effectCost3d'
import { billHalfOf, effectDebugArmed, effectDebugTarget, registerEffectDebug, systemRow, type EffectDebugSystem } from './effectDebug3d'
import { idleSkipped, idleSystemDebug } from './idleEffectDebug3d'
import type { ActionContext, ActionLayer3d } from './actionScene3d'
import { heldWeaponAt, HeldWeapons3d, type HeldWeapon3d } from './heldWeapon3d'
import { flagBannerInk } from './flagBanner3d'
import { clothAnimation, clothLayerAt, type ClothAnimation } from './flagBanner3dModel'
import { IndexField, type FetchJson } from './indexField3d'
import { bannerDrawsSystem, flagVariantOf, objectiveVariants } from './objectiveEffects3dModel'
import type { PlacedObjective } from './objectives3d'
import { expectedDuration, naturalEnd, type ReloadEpisode } from './firstPersonReload3d'
import { emitterFrame, emitterTurn, haloEulerQuaternion, type EmitterTurn } from './levelEffects3d'
import { CamoAmounts } from './bodyFx3d'
import { equipFxAt, type EquipFx } from './equip3d'
import { equipmentUseEffectsOn } from './equipmentFx3d'
import { EffectFiles, meshAxisRule, ParticlePools, type Pool } from './particleDraw3d'
import { GeneratorPools, genSeed, type GeneratorEntry } from './particleGenerators3d'
import { LevelLensFlares3d, particleCastOccluded } from './levelLensFlares3d'
import { parsePadFlare, type FlareOccluded, type PadFlare } from './padGlow3d'
import { lightAge, lightAt, lightSeed } from './shotLights3d'
import { carriedPath, Trails } from './trailGenerators3d'
import type { CarrierTrack } from './gameShotEffects3d'
import { toThree } from './tracks3d'
import {
  effectScales,
  idleEffectShown,
  magazineFraction,
  needsMagazine,
  parseIdleEffects,
  reloadingAt,
  simulateSystem,
  systemShown,
  cameraModeShown,
  type EffectInputs,
  type IdleEffect,
  type IdleEffectTable,
  type IdleSystem,
  type IdleFlareEntry,
  type LiveParticle,
  type MagazineEvent,
  type ReloadSpan,
  type WeaponFxState,
} from './weaponIdleEffects3dModel'
import { weaponModelKey } from './weaponModels3d'
import { carriedFamilies } from './heldEquipment3d'

const CAMO_SCRATCH: EquipFx = { camo: 0, overshield: 0, overshieldAge: -1 }

export { particleMesh, smoothNormals } from './particleDraw3d'

/**
 * Systems not drawn, as weapon key:effect:system, until their model particle's stretch is decoded
 * (docs/KNOWN-ISSUES.md, the model particles' scale x and scale y). The Heatwave's ready glow (its
 * scale x is 5) drawn at its size alone shows as a round disc beside the gun in first person.
 */
const UNDECODED_SYSTEMS: ReadonlySet<string> = new Set(['2ac9c2ff:67537d26:0', '5ac6cfb2:67537d26:0'])

/**
 * Gadget effects whose particle systems and lens flares are not drawn on a carried gadget, by
 * effect id (docs/TODO.md). The Repulsor's idle effect 7dddc2bb: its white sprite (shader e478aa64,
 * intensity 1000 to 2500, exposure override 0.5) drew as a white rectangle, and its lens flare
 * ea3d28d5 (drawn since 9569a241) as a glare from every angle. The sprite's intensity unit and the
 * flare's falloff axis are unread; the export keeps both.
 */
const HELD_UNDRAWN_EFFECTS: ReadonlySet<string> = new Set(['7dddc2bb'])

/** The weapon library's idle effects and their files, read on first use. */
export class IdleEffectAssets extends EffectFiles {
  private readonly table: IndexField<IdleEffectTable>
  readonly clothMasks = new WeakMap<IdleSystem, ClothAnimation>()
  /** The equipment gadgets' effects (gadget_effects, same shape), by gadget model key. */
  private readonly gadgets: IndexField<IdleEffectTable>
  /** Each equipment family's gadget model key (held_equipment's `model`), the key `gadgetEffects` takes. */
  private readonly heldModels: IndexField<Record<string, string>>
  /**
   * Each equipment family's gadget variant (held_equipment's `variant`, its sofa's): only the gadget
   * effects of that variant draw (camo 734ac9f4 and over_charge 8f36d97b share bloc d2939254).
   */
  private readonly heldVariants: IndexField<Record<string, string>>

  constructor(base: string, fetchJson?: FetchJson) {
    super(base)
    this.table = new IndexField(base, (doc) => {
      const table = parseIdleEffects(doc)
      if (!table) return null
      // The flag's additive passes mask their light with the very same waving cloth.
      // Match the actual sheet, not a list of glow particle IDs or the team's emblem.
      for (const key of Object.keys(table)) {
        const sheet = clothAnimation(table, key)
        if (!sheet) continue
        for (const effect of table[key]) for (const system of effect.systems) {
          const mask = system.render?.textures?.find((t) => t.name === 'alphaMap')
          if (mask?.file === sheet.file && mask.layers === sheet.layers) this.clothMasks.set(system, sheet)
        }
      }
      return table
    }, fetchJson)
    this.gadgets = new IndexField(base, (doc) => parseIdleEffects({ idle_effects: (doc as { gadget_effects?: unknown } | null)?.gadget_effects }), fetchJson)
    this.heldModels = new IndexField(base, (doc) => {
      const held = (doc as { held_equipment?: Record<string, { model?: unknown } | null> } | null)?.held_equipment
      if (!held) return null
      const out: Record<string, string> = {}
      for (const [family, v] of Object.entries(held)) if (typeof v?.model === 'string') out[family] = v.model
      return out
    }, fetchJson)
    this.heldVariants = new IndexField(base, (doc) => {
      const held = (doc as { held_equipment?: Record<string, { variant?: unknown } | null> } | null)?.held_equipment
      if (!held) return null
      const out: Record<string, string> = {}
      for (const [family, v] of Object.entries(held)) if (typeof v?.variant === 'string' && v.variant) out[family] = v.variant
      return out
    }, fetchJson)
  }

  /** The gadget effects table, each equipment family's gadget model key and its variant (`held_equipment`), once read. */
  readGadgets(): Promise<[IdleEffectTable | null, Record<string, string> | null, Record<string, string> | null]> {
    return Promise.all([this.gadgets.read(), this.heldModels.read(), this.heldVariants.read()])
  }

  /** gadgetVariant: the variant family `family`'s gadget is drawn in (undefined: each effect's drawn default). */
  gadgetVariant(family: string | null | undefined): string | undefined {
    return family ? this.heldVariants.get()?.[family] : undefined
  }

  effects(key: string): readonly IdleEffect[] | null {
    return this.table.get()?.[key] ?? null
  }

  /** readTable: the idle effects table once its read settles (starts it); null when absent or unreadable. */
  readTable(): Promise<IdleEffectTable | null> {
    return this.table.read()
  }

  /** gadgetEffects: the effects the equipment gadget of model key attaches (gadget_effects), null without any. */
  gadgetEffects(key: string): readonly IdleEffect[] | null {
    return this.gadgets.get()?.[key] ?? null
  }

  override dispose(): void {
    this.table.dispose()
    this.gadgets.dispose()
    this.heldModels.dispose()
    this.heldVariants.dispose()
    super.dispose()
  }
}
/** A holder's weapon timeline: its reloads, shots and the frames its weapon changed. */
interface SlotTimeline {
  reloads: ReloadSpan[]
  shots: number[]
  changes: number[]
  /** The film's magazine readings and the holder's shots, by weapon slot, sorted by ms. */
  magazines: Map<number, MagazineEvent[]>
  /** The reload episodes, with the weapon slot in hand at their start. */
  episodes: { ep: ReloadEpisode; w: number | null }[]
}

const ANCHOR = new THREE.Matrix4()
const ROOT_INV = new THREE.Matrix4()
/** A gadget lens flare's marker forward (world space: ANCHOR's local +X, Halo forward). */
const FLARE_FORWARD = new THREE.Vector3()
/**
 * SIM_INPUTS: the scales one system simulates at, reused per marker instance. `simulateSystem`
 * reads its inputs within the call (the particles are the numbers it computes then), so one object
 * serves every play: the per-marker spread it replaces allocated one a play a frame.
 */
const SIM_INPUTS: EffectInputs = { scaleA: 0, scaleB: 0, cameraDistance: 0 }
const MARKER = new THREE.Matrix4()
const MARKER_Q = new THREE.Quaternion()
const AT = new THREE.Vector3()
const CAM_AT = new THREE.Vector3()
const PART = new THREE.Matrix4()
const EMITTER = new THREE.Matrix4()

/** Per part orientation triple, its rotation (`partFrame`), made once. */
const PART_TURNS = new WeakMap<readonly number[], THREE.Matrix4>()

/**
 * partFrame moves and turns `anchor` (a generator's location frame) by its part's relative offset
 * and orientation (`GeneratorEntry.partOffset`, `partOrientation`): location x T(offset) x
 * R(orientation), the orientation in Halo's object convention (`haloEulerQuaternion`). The compose
 * order is INFERRED as for an emitter's relative direction (`emitterFrame`); the part-to-location
 * compose in the effect creation 0x1404e0128 is not decoded. Returns `anchor`.
 */
export function partFrame(gen: GeneratorEntry, anchor: THREE.Matrix4): THREE.Matrix4 {
  const off = gen.partOffset
  const rot = gen.partOrientation
  if (!off && !rot) return anchor
  if (rot) {
    let turn = PART_TURNS.get(rot)
    if (!turn) PART_TURNS.set(rot, (turn = new THREE.Matrix4().makeRotationFromQuaternion(haloEulerQuaternion(rot[0], rot[1], rot[2]))))
    PART.copy(turn)
  } else {
    PART.identity()
  }
  if (off) PART.setPosition(off[0], off[1], off[2])
  return anchor.multiply(PART)
}
const LIGHT_POS = new THREE.Vector3()
const LIGHT_COLOR = new THREE.Color()
/** Per system, its emitter's turn against its marker (`emitterTurn`), read once. */
const TURNS = new WeakMap<object, EmitterTurn | null>()
/** Per idle effect, its CPU cost row (`effectCost3d`), made at its first measured play. */
const IDLE_COSTS = new WeakMap<IdleEffect, CostRow>()
/** The gadgets' lens flares' CPU cost (placing, weighing and the staggered occlusion tests). */
const GADGET_FLARE_COST = costRow('WeaponIdleEffects', 'gadgetLensFlares', 'gadget lens flares')
const CAM = new THREE.Vector3()
const CAM_FORWARD = new THREE.Vector3()

/** Per served flare entry, its parsed flare (`parsePadFlare`; null: nothing drawable), read once. */
const PARSED_FLARES = new WeakMap<object, PadFlare | null>()
function parsedFlare(raw: IdleFlareEntry): PadFlare | null {
  let f = PARSED_FLARES.get(raw)
  if (f === undefined) PARSED_FLARES.set(raw, (f = parsePadFlare(raw)))
  return f
}

/** gadgetFlareKey: the moving flare source of flare `fi` of effect `ei` of gadget `key` held by player `xuid`. */
function gadgetFlareKey(xuid: string, key: string, ei: number, fi: number): string {
  return `${xuid}:${key}:${ei}:${fi}`
}

/**
 * One drawn system instance, as the debug hook `window.__it3dIdleEffects` lists it: the weapon, effect,
 * system and marker instance, the view, how many particles it drew, and its marker's world position.
 * `window.__it3dIdleEffectsHide` (a list of `weapon:effect:system` keys) leaves those systems out, so a
 * shape on screen can be traced to the system that draws it.
 */
export interface IdleEffectDebugRow {
  key: string
  /** The holder: its film slot and player. */
  slot: number
  xuid: string
  location: string
  instance: number
  firstPerson: boolean
  particles: number
  marker: [number, number, number]
  /** A first-person system whose rig anchor failed (particles -1): why. */
  miss?: string
}

declare global {
  interface Window {
    __it3dIdleEffects?: readonly IdleEffectDebugRow[]
    __it3dIdleEffectsHide?: readonly string[]
  }
}

const DEBUG_HOOK = '__it3dIdleEffects'

/** What the layer asks of the held weapons: the reading of slot `slot` at frame `frame`. */
export interface HeldReader {
  at(slot: number, frame: number): HeldWeapon3d | null
}

/** What the layer asks of the objectives layer: the objects' game models it placed this frame. */
export interface PlacedObjectivesReader {
  placedObjects(): readonly PlacedObjective[]
}

/**
 * markerFrame writes in `out` the world frame of a marker instance of `model` (`at`, its position,
 * `q`, its rotation, both in the model's own space): the model's world matrix times the marker's.
 */
function markerFrame(model: THREE.Object3D, at: readonly number[], q: readonly number[] | undefined, out: THREE.Matrix4): true {
  MARKER.makeRotationFromQuaternion(q ? MARKER_Q.set(q[0], q[1], q[2], q[3]) : MARKER_Q.identity()).setPosition(at[0], at[1], at[2])
  out.copy(model.matrixWorld).multiply(MARKER)
  return true
}

/** WeaponIdleEffects3dLayer — the idle effects of every held weapon that has one (header). */
export class WeaponIdleEffects3dLayer implements ActionLayer3d {
  private readonly ctx: ActionContext
  private assets: IdleEffectAssets | null = null
  private readonly pools: ParticlePools
  private readonly generators: GeneratorPools
  private readonly trails: Trails
  private readonly particles: LiveParticle[] = []
  private timelines: Map<number, SlotTimeline> | null = null
  /** The film's held charges (`chargesOf`), null until read or after a later document. */
  private charges: HeldCharge[] | null = null
  private slotSeed: Map<number, number> | null = null
  private readonly fetchJson?: FetchJson
  private readonly debugRows: IdleEffectDebugRow[] = []
  /**
   * observed: the debug hook (`window.__it3dIdleEffects`) has been read at least once. The rows
   * are this frame's only (cleared at each `update`), so a reader sees them from the frame after
   * their first read; until anyone reads, the per-play row objects are never made (a CDP tool,
   * not normal play, reads the hook).
   */
  private observed = false
  /** The effect instrument's rows of this frame (`__it3dEffectDebug`, recorded only once it is armed), with each system's billboard half sides and anchor scale. */
  private readonly fadeRows: EffectDebugSystem[] = []
  private readonly unregisterFadeRows: () => void
  /** The held weapons, read through the scene's per-frame cache (`HeldWeapons3d`, shared with the avatars). */
  private readonly held: HeldReader
  /** The objectives layer, updated before this one: the ball and flags it placed on the ground; absent: none drawn. */
  private readonly objectives: PlacedObjectivesReader | null
  /**
   * The gadgets' lens flares (the translocator's five on the forearm, the repulsor's, the thruster's),
   * as the map's placed flares are drawn (`LevelLensFlares3d`, the same sprite program) in its moving
   * mode: their sprites made at load for every player and family the film shows carried
   * (`prepareEffects`), each placed every frame at its gadget's marker; null while none is made.
   */
  private flares: LevelLensFlares3d | null = null
  private occluded: FlareOccluded | null = null

  constructor(ctx: ActionContext, fetchJson?: FetchJson, held?: HeldReader, objectives?: PlacedObjectivesReader) {
    this.ctx = ctx
    this.fetchJson = fetchJson
    this.held = held ?? new HeldWeapons3d(ctx.doc, () => ctx.inputs().locale)
    this.objectives = objectives ?? null
    this.unregisterFadeRows = registerEffectDebug(() => this.fadeRows)
    // Its plays loop (every held weapon's idle effect emits for as long as it is shown): loop pools on the GPU too.
    this.generators = new GeneratorPools(ctx.root, 'weapon-idle-generator', null, true)
    this.trails = new Trails(ctx.root, null)
    this.pools = new ParticlePools(ctx.root, 'weapon-idle-effect', {
      sun: () => ctx.sunLight?.() ?? null,
      envAt: (p) => ctx.probeAt?.(p) ?? null,
    }, false, meshAxisRule('idle'), true)
    if (typeof window !== 'undefined') {
      Object.defineProperty(window, DEBUG_HOOK, { configurable: true, enumerable: false, get: () => { this.observed = true; return this.debugRows.slice() } })
    }
  }

  /**
   * prepareEffects makes, at load, the pools of every idle effect of the weapons this match shows
   * (`assetsOf`), so the warm-up compiles and draws them. Made at each weapon's first drawn frame
   * instead (after the table's read), 25 were made at ready on Breaker, and their first use froze
   * the view 11 s between +33 and +44 s (a87aa1a4, 2026-11-30). The mode's objects (the Oddball, the
   * flag), held or on the ground, are among them: their identifier is the object slot's pickup
   * (`handObject`), a weapon change `assetsOf` reads.
   */
  async prepareEffects(): Promise<void> {
    const base = this.ctx.weaponLibrary?.() ?? null
    if (!base) return
    if (!this.assets) this.assets = new IdleEffectAssets(base, this.fetchJson)
    const assets = this.assets
    const table = await assets.readTable()
    if (!table) return
    const made: Promise<unknown>[] = []
    // The flag's effects of the teams this film's flags belong to (`objectiveVariants`); every other
    // key's of its default variant.
    const variants = objectiveVariants(this.ctx.doc)
    for (const key of assetsOf(this.ctx.doc).weapons) {
      const shown = variants.get(key)
      table[key]?.forEach((e, ei) => {
        if (shown ? !shown.some((v) => idleEffectShown(e, v)) : !idleEffectShown(e)) return
        for (const gen of e.generators ?? []) this.generators.prepare(gen, assets)
        e.systems.forEach((s, si) => {
          if (UNDECODED_SYSTEMS.has(`${key}:${e.effect}:${si}`) || bannerDrawsSystem(key, s.particle)) return
          made.push(Promise.resolve(s.render.model ? assets.meshRead(s.render.model) : null).then(() => this.pools.poolOf(`${key}:${ei}:${si}`, s, assets)))
        })
      })
    }
    // The effects of the gadgets the players carry (`drawGadgets`: the repulsor's, the camo's glow),
    // under the same pool keys. Left to the first carried frame, two pools of the repulsor's were
    // made at ready (Live Fire 2acca050, nit55 2026-12-02).
    // Behind the equipment effects gate (`equipmentFx3d`): off, nothing is read or made.
    const families = equipmentUseEffectsOn() ? carriedFamilies(this.ctx.doc) : []
    if (families.length > 0) {
      const [gadgets, held, variants] = await assets.readGadgets()
      for (const family of families) {
        const key = held?.[family]
        gadgets?.[key ?? '']?.forEach((e, ei) => {
          if (!key || !idleEffectShown(e, variants?.[family])) return
          for (const gen of e.generators ?? []) this.generators.prepare(gen, assets)
          e.systems.forEach((s, si) => {
            if (HELD_UNDRAWN_EFFECTS.has(e.effect) || UNDECODED_SYSTEMS.has(`${key}:${e.effect}:${si}`) || bannerDrawsSystem(key, s.particle)) return
            made.push(Promise.resolve(s.render.model ? assets.meshRead(s.render.model) : null).then(() => this.pools.poolOf(`${key}:${ei}:${si}`, s, assets)))
          })
        })
      }
      this.prepareGadgetFlares(base, gadgets, held, variants)
    }
    await Promise.all(made)
  }

  /**
   * prepareGadgetFlares makes, at load and hidden, the lens flare sprites of every gadget effect each
   * player is seen carrying (the film's `abilities`, by slot, through `abilityLabels`), one moving
   * source per player, family and flare (`gadgetFlareKey`); `drawFlares` places them each frame.
   */
  private prepareGadgetFlares(base: string, gadgets: IdleEffectTable | null, held: Record<string, string> | null, variants: Record<string, string> | null): void {
    if (!gadgets || !held) return
    const doc = this.ctx.doc
    const xuidOf = new Map(doc.tracks.flatMap((tr) => (tr.xuid ? [[tr.slot, tr.xuid] as const] : [])))
    const seen = new Set<string>()
    for (const a of doc.abilities ?? []) {
      const family = doc.abilityLabels?.[String(a.r)]?.family
      const xuid = xuidOf.get(a.slot)
      const key = family ? held[family] : undefined
      if (!family || !xuid || !key || seen.has(`${xuid}:${family}`)) continue
      seen.add(`${xuid}:${family}`)
      gadgets[key]?.forEach((e, ei) => {
        if (!idleEffectShown(e, variants?.[family]) || HELD_UNDRAWN_EFFECTS.has(e.effect)) return
        e.flares?.forEach((raw, fi) => {
          const flare = parsedFlare(raw)
          if (!flare) return
          this.flares ??= new LevelLensFlares3d(this.ctx.root, base, '', false)
          this.flares.buildMoving(gadgetFlareKey(xuid, key, ei, fi), flare)
        })
      })
    }
  }

  /**
   * drawFlares places effect `e`'s lens flares (`flares`, gadget effects) of holder `o` at the first
   * instance of each one's marker for this frame's `update` (`gadgetFlareKey`), in its part's view.
   * Only the marker's world position is written; the weighing and occlusion are the map flares'.
   */
  private drawFlares(e: IdleEffect, ei: number, o: { key: string; firstPerson: boolean; xuid: string; anchor: (location: string, m: number, at: readonly number[], q: readonly number[] | undefined, out: THREE.Matrix4) => boolean }): void {
    const flares = this.flares
    if (!flares || !e.flares?.length || !o.xuid || HELD_UNDRAWN_EFFECTS.has(e.effect)) return
    e.flares.forEach((f, fi) => {
      if (!cameraModeShown(f.cameraMode, o.firstPerson)) return
      const location = f.location && e.markers[f.location]?.length ? f.location : e.marker
      const at = location ? e.markers[location]?.[0] : undefined
      if (!location || !at || !o.anchor(location, 0, at, e.markerRotations?.[location]?.[0], ANCHOR)) return
      flares.place(gadgetFlareKey(o.xuid, o.key, ei, fi), AT.setFromMatrixPosition(ANCHOR), ROOT_INV, FLARE_FORWARD.setFromMatrixColumn(ANCHOR, 0).normalize())
    })
  }

  /** updateFlares weighs and draws the gadget flares placed this frame (`drawFlares`); the rest are hidden. */
  private updateFlares(): void {
    const flares = this.flares
    if (!flares) return
    const camera = this.ctx.cameraPosition?.(CAM) ?? null
    const forward = this.ctx.cameraForward?.(CAM_FORWARD) ?? null
    if (!camera || !forward) {
      flares.hide()
      return
    }
    const cast = this.ctx.particleCast
    // `CAM` is the eye every frame, so the occlusion test is made once (as the map flares').
    this.occluded ??= cast ? particleCastOccluded(cast, CAM, this.ctx.sightBlocked) : () => false
    const fov = (this.ctx.levelEffectsCamera?.() as THREE.PerspectiveCamera | null | undefined)?.fov
    const cost = costStart()
    this.ctx.root.updateWorldMatrix(true, false)
    ROOT_INV.copy(this.ctx.root.matrixWorld).invert()
    flares.update(this.ctx.root.matrixWorld, ROOT_INV, camera, forward, this.occluded, fov)
    if (cost) costEnd(GADGET_FLARE_COST, cost)
  }

  update(frame: number): void {
    this.pools.begin()
    this.generators.begin()
    this.trails.begin()
    this.debugRows.length = 0
    this.fadeRows.length = 0
    const inputs = this.ctx.inputs()
    if (inputs.show.shots) this.draw(frame, inputs.framesPerSecond)
    this.pools.end()
    this.generators.end()
    this.trails.end()
    this.updateFlares()
  }

  private draw(frame: number, framesPerSecond: number): void {
    const base = this.ctx.weaponLibrary?.() ?? null
    if (!base) return
    if (!this.assets) this.assets = new IdleEffectAssets(base, this.fetchJson)
    const fps = Math.max(1, framesPerSecond)
    const t = frame / fps
    const f = Math.floor(frame)
    const tracks = this.ctx.doc.tracks
    if (!this.slotSeed) this.slotSeed = new Map(tracks.map((tr, i) => [tr.slot, i]))
    const timelines = this.timelinesOf()
    const fpSlot = this.ctx.firstPersonSlot(frame)
    const scoped = this.ctx.scopeMounted?.() ?? false
    this.ctx.root.updateWorldMatrix(true, false)
    ROOT_INV.copy(this.ctx.root.matrixWorld).invert()
    for (const track of tracks) {
      if (!track.xuid) continue
      const held = this.held.at(track.slot, f)
      const key = held ? weaponModelKey(held.id) : null
      const effects = key ? this.assets.effects(key) : null
      if (!key || !effects) continue
      const firstPerson = fpSlot === track.slot
      const drawn = firstPerson ? null : this.ctx.drawnWeapon(track.xuid)
      if (!firstPerson && !drawn) continue
      const line = timelines.get(track.slot)
      const readyS = this.ctx.weaponClipSeconds?.(key, 'ready') ?? 0
      const lastChange = line ? lastAtOrBefore(line.changes, f) : -Infinity
      const ready = f - lastChange >= readyS * fps
      const clipS = (action: string) => this.ctx.weaponClipSeconds?.(key, action) ?? null
      const reloading = !!line && reloadingAt(line.reloads, f, fps, clipS('reload_full'), line.shots)
      const seed = this.slotSeed.get(track.slot) ?? 0
      // The magazine of the weapon in hand: full at spawn, then the film's readings, shots and reloads.
      // Read lazily, and only when an effect of this weapon reads it (`needsMagazine`):
      // `magazineFraction` returns 1 without its events when the effect has no magazine size, so for
      // a weapon whose effects carry none, replaying them was an allocation, a filter and a sort a
      // frame per holder for nothing.
      const hand = weaponInHand(this.ctx.doc, track.slot, f)
      const atMs = frameToMs(f, this.ctx.doc)
      let magazine: MagazineEvent[] | null = null
      const magazineOf = (): readonly MagazineEvent[] => {
        magazine ??= (needsMagazine(effects) && hand && line) ? this.magazineEvents(line, hand.weaponSlot, clipS, atMs, fps) : []
        return magazine
      }
      if (drawn) drawn.model.updateWorldMatrix(true, false)
      // The holder's camo (ctive_camouflage, per instance): his weapon's camo-gated glows go dark.
      const camo = this.camoAt(track.slot, f, fps)
      // A held charge of the weapon in hand (the Plasma Pistol's): its charging effects are on, from
      // the drain's start to the release frame (`chargeHeldAt`; the charge-up before it is not in the film).
      const charging = !!hand && chargeHeldAt(this.chargesOf(), track.slot, hand.weaponSlot, atMs)
      // The weapon state the effect's functions import, the magazine filled per effect (`effectScales`
      // reads it within the call, so one object serves every effect of the holder).
      const fxState: WeaponFxState = { ready, reloading, camo, charging, ammo: 1 }
      // A held flag shows its team's effects, tinted by its cloth's ink (as on the ground, `drawObjectives`).
      const flag = held!.flagTeam
      this.drawEffects({
        key, effects, firstPerson, scoped, t, seed, slot: track.slot, xuid: track.xuid,
        variant: flag === undefined ? undefined : flagVariantOf(flag),
        tint: flag === undefined ? null : flagBannerInk(this.ctx.inputs(), flag, this.ctx.ink),
        scales: (e) => { fxState.ammo = magazineFraction(magazineOf(), atMs, e.magazine); return effectScales(e, fxState) },
        anchor: (location, m, at, q, out) => {
          if (firstPerson) return this.ctx.firstPersonEffectAnchor?.(key, location, out, m) ?? false
          return markerFrame(drawn!.model, at, q, out)
        },
        // The holder's own track, only where this model is in his hand (a trail starts at its pickup).
        track: (a, out) => {
          const h = this.held.at(track.slot, Math.floor(a * fps))
          if (!h || weaponModelKey(h.id) !== key) return false
          const s = this.ctx.slotState(track.slot, a * fps)
          if (!s) return false
          out.set(...toThree(s.x, s.y, s.z))
          return true
        },
      })
    }
    if (equipmentUseEffectsOn()) this.drawGadgets(t, f, fps, fpSlot, scoped)
    this.drawObjectives(t, scoped)
  }

  /**
   * drawObjectives: the effects of each objective object the objectives layer placed on the ground
   * this frame (`placedObjects`: the Oddball, a flag out of hand), third person at the effect's
   * markers of the placed copy, on as a ready weapon's. Each object takes its own play keys and seed
   * (after the players'), so two flags never share a particle stream.
   */
  private drawObjectives(t: number, scoped: boolean): void {
    const placed = this.objectives?.placedObjects() ?? []
    const first = this.ctx.doc.tracks.length
    placed.forEach((p, i) => {
      const effects = this.assets!.effects(p.key)
      if (!effects) return
      const object = p.object
      object.updateWorldMatrix(true, false)
      this.drawEffects({
        key: p.key, effects, firstPerson: false, scoped, t, seed: first + i, slot: -1 - i, xuid: '',
        variant: p.variant ?? undefined,
        tint: p.ink,
        scales: (e) => effectScales(e, { ready: true, reloading: false }),
        anchor: (_location, _m, at, q, out) => markerFrame(object, at, q, out),
      })
    })
  }

  /** The camo amounts, as the body reads them (`CamoAmounts`). */
  private readonly camoAmounts = new CamoAmounts()

  /**
   * camoAt: slot `slot`'s camo amount at frame `f`, as the body draws it (`BodyFx3d.at`): the
   * library's camo rule over the slot's episodes and shots (`CamoAmounts`), the episode's goal
   * (`equipFxAt`) before the rule is read.
   */
  private camoAt(slot: number, f: number, fps: number): number {
    const doc = this.ctx.doc
    return this.camoAmounts.at(doc, slot, f, fps) ?? equipFxAt(doc.equipmentEpisodes, slot, f, fps, CAMO_SCRATCH).camo
  }

  /**
   * drawGadgets: the effects each drawn equipment gadget attaches (`gadget_effects`: the camo
   * device's blue glow), at the effect's markers of the gadget copy, in both views (the first-person
   * rig holds its own copy). A gadget's effects are on while it is drawn: ready, never reloading,
   * its carrier's fx_camo fed (the camo module's glows go dark once he is fully cloaked).
   */
  private drawGadgets(t: number, f: number, fps: number, fpSlot: number | null, scoped: boolean): void {
    for (const track of this.ctx.doc.tracks) {
      if (!track.xuid) continue
      const firstPerson = fpSlot === track.slot
      const gadget = this.ctx.drawnGadget?.(track.xuid, firstPerson) ?? null
      const effects = gadget ? this.assets!.gadgetEffects(gadget.key) : null
      if (!gadget || !effects) continue
      gadget.object.updateWorldMatrix(true, false)
      // The wearer's camo amount, as his held weapon's (equipFxAt): the module's glows turn off with
      // his fx_camo, 1 - the amount (`WeaponFxState.carrierFxCamo`).
      const fxCamo = 1 - this.camoAt(track.slot, f, fps)
      this.drawEffects({
        key: gadget.key, effects, firstPerson, scoped, t, seed: this.slotSeed?.get(track.slot) ?? 0, slot: track.slot, xuid: track.xuid,
        // The family's own variant: the camo module's blue glow, not the overshield's amber one.
        variant: this.assets!.gadgetVariant(gadget.family),
        scales: (e) => effectScales(e, { ready: true, reloading: false, carrierFxCamo: fxCamo }),
        anchor: (_location, _m, at, q, out) => markerFrame(gadget.object, at, q, out),
      })
    }
  }

  /**
   * drawEffects draws the idle effects `effects` of model `key` for one holder: each system and
   * generator at every instance of its marker, placed by `anchor` (the marker's world frame written
   * in `out`; false: not drawable there), at the scales `scales` gives. Only the effects of model
   * variant `variant` (absent: each effect's drawn default) draw (`idleEffectShown`). The systems
   * the flag's banner dressing already draws are left out (`bannerDrawsSystem`). `tint` (absent or
   * null: none) multiplies every system particle's color: a flag's side ink, INFERRED as its cloth's
   * (`flagBanner3d`): the data's particle tints are white constants and the attachments' `change
   * color` is 0, the team color is set by the game at run time and is not in the tags.
   */
  /**
   * pastLodCutoff: the camera is at or past effect `e`'s `lodCutoff` from its attachment marker, so
   * the effect's level there is non-rendering and it draws nothing (the game picks the highest level
   * whose lod distance the nearest view's distance reaches, `0x1404f6ba0`; infinite-library
   * oddball-effect-chain.md 12.3). False without a camera.
   */
  private pastLodCutoff(e: IdleEffect, marker: string, at: readonly number[], anchor: (location: string, m: number, at: readonly number[], q: readonly number[] | undefined, out: THREE.Matrix4) => boolean): boolean {
    const camera = this.ctx.cameraPosition?.(CAM) ?? null
    if (!camera || !anchor(marker, 0, at, e.markerRotations?.[marker]?.[0], ANCHOR)) return false
    return AT.setFromMatrixPosition(ANCHOR).distanceTo(camera) >= (e.lodCutoff ?? Infinity)
  }

  /** skippedRow: an effect instrument row for a system that wrote nothing this frame (its `idle` block says why). */
  private skippedRow(effect: string, system: number, firstPerson: boolean): EffectDebugSystem {
    return { effect, system, role: firstPerson ? 'idle-fp' : 'idle-3p', particles: 0, ready: false, distance: NaN, cameraInput: 0, nearFade: null, farFade: null, alpha: null, uNearFar: [0, 0, 0, 0], cameraOffset: 0, softDepth: 1 }
  }

  private drawEffects(o: {
    key: string
    effects: readonly IdleEffect[]
    variant?: string
    tint?: THREE.Color | null
    firstPerson: boolean
    scoped: boolean
    t: number
    seed: number
    slot: number
    xuid: string
    scales: (e: IdleEffect) => ReturnType<typeof effectScales>
    anchor: (location: string, m: number, at: readonly number[], q: readonly number[] | undefined, out: THREE.Matrix4) => boolean
    /** The holder's point at an earlier age (root space), where he held this model: its trails re-lay along it on a seek. */
    track?: CarrierTrack | null
  }): void {
    const { key, firstPerson, scoped, t, seed } = o
    const drawOne = (e: IdleEffect, ei: number): void => {
      if (!idleEffectShown(e, o.variant)) return
      const scales = o.scales(e)
      if (scales.scaleA <= 0) return
      const markerAt = (loc: string, m: number) => e.markers[loc]?.[m] ?? [0, 0, 0]
      if (!firstPerson && e.lodCutoff && e.marker && this.pastLodCutoff(e, e.marker, markerAt(e.marker, 0), o.anchor)) return
      this.trails.setFiles(this.assets!)
      e.generators?.forEach((gen, gi) => {
        if (!cameraModeShown(gen.camera, firstPerson)) return
        // INFERRED (Library): an unavailable part marker falls back to the effect attachment.
        let location = gen.location && e.markers[gen.location]?.length ? gen.location : e.marker
        if (firstPerson && location && location !== e.marker && !o.anchor(location, 0, markerAt(location, 0), e.markerRotations?.[location]?.[0], ANCHOR)) location = e.marker
        if (!location) return
        const marker = e.markers[location] ?? []
        marker.forEach((at, m) => {
          const q = e.markerRotations?.[location]?.[m]
          if (!o.anchor(location, m, at, q, ANCHOR)) return
          // The part's own offset and orientation turn the generator's frame (the Oddball sparks
          // 6182862e rise because their part is pitched pi/2; infinite-library
          // oddball-effect-chain.md 3.2, 14 item F). This replaces the world-up stand-in the
          // location 54b94882 took before (Library 06f5784, INFERRED there).
          partFrame(gen, ANCHOR)
          const playKey = `${o.slot}:${key}:${ei}:${gi}:${m}:${firstPerson}`
          const seedValue = genSeed(seed, gi, m)
          if (gen.kind === 'particles') this.generators.play(playKey, gen, this.assets!, ANCHOR, t, seedValue, true, scales.scaleA, scales.scaleB)
          else if (gen.kind === 'trail') this.trails.play(playKey, gen, ANCHOR, t, scales, seedValue, o.track ? carriedPath(ANCHOR, this.ctx.root.matrixWorld, t, o.track) : null)
        })
      })
      // The effect instrument's named id (`__it3dEffectDebug`): this effect's or one of its systems' particle.
      const target = effectDebugTarget()
      e.systems.forEach((s, si) => {
        const named = target !== null && (target === e.effect || target === s.particle)
        const skip = (why: string, pool: Pool | null = null): void => {
          if (named) this.fadeRows.push({ ...this.skippedRow(e.effect, si, firstPerson), particle: s.particle, idle: idleSkipped(s, firstPerson, why, pool, ANCHOR.getMaxScaleOnAxis(), scales) })
        }
        if (!systemShown(s, firstPerson, scoped)) return skip(`not shown: camera mode ${s.cameraMode} in ${firstPerson ? 'fp' : '3p'}${scoped ? ', scoped' : ''}`)
        const debugKey = `${key}:${e.effect}:${si}`
        if (HELD_UNDRAWN_EFFECTS.has(e.effect) || UNDECODED_SYSTEMS.has(debugKey) || bannerDrawsSystem(key, s.particle)) return skip('undrawn, undecoded or banner system')
        if (typeof window !== 'undefined' && window.__it3dIdleEffectsHide?.includes(debugKey)) return skip('hidden by __it3dIdleEffectsHide')
        const pool = this.pools.poolOf(`${key}:${ei}:${si}`, s, this.assets)
        if (!pool) return skip('no pool (refused or mesh loading)')
        const sheet = this.assets?.clothMasks.get(s)
        if (sheet) {
          // These passes have no separate alphaMapAnimationRate or SYNC_TEXTURE_ANIM.
          // Left at zero, they project a stationary copy over the moving cloth. Address the
          // center of the selected frame to survive the float32 uniform's rounding.
          const uniforms = (pool.mesh.material as THREE.ShaderMaterial).uniforms
          uniforms.uAlphaAnim.value.x = (clothLayerAt(sheet, t) + 0.5) / sheet.layers
        }
        // Every instance of the marker (the Heatwave's vent marker is on both fins), in both views.
        const anchors = e.markers[s.location]?.length ?? 0
        for (let m = 0; m < anchors; m++) {
          // The marker's frame on the model: its position, then its rotation (the Heatwave's fins turn
          // their marker a quarter about up, so the vent points out of them).
          if (!o.anchor(s.location, m, e.markers[s.location][m], e.markerRotations?.[s.location]?.[m], ANCHOR)) {
            // Listed, with no particles: the rig shown is not this weapon's, or lacks the marker or its bone.
            // Not gated on `observed`: a miss is rare (a rig without the weapon's marker), and the
            // hook's listing of one is how a missing marker is found.
            if (firstPerson) this.debugRows.push({ key: debugKey, slot: o.slot, xuid: o.xuid, location: s.location, instance: m, firstPerson, particles: -1, marker: [0, 0, 0], miss: this.ctx.firstPersonAnchorMiss?.() ?? 'unknown' })
            skip(`marker ${s.location} instance ${m} not anchored${firstPerson ? `: ${this.ctx.firstPersonAnchorMiss?.() ?? 'unknown'}` : ''}`, pool)
            return
          }
          SIM_INPUTS.scaleA = scales.scaleA
          SIM_INPUTS.scaleB = scales.scaleB
          SIM_INPUTS.cameraDistance = 0
          simulateSystem(s, t, seed * 64 + m, ei * 32 + si, SIM_INPUTS, this.particles)
          const tint = o.tint
          if (tint) for (const p of this.particles) { p.r *= tint.r; p.g *= tint.g; p.b *= tint.b }
          // The emitter's own frame (`emitterTurn`, as a placed effect's): the Shock Rifle's three arc
          // systems are one emitter rolled 90, -45 and -135 degrees about the barrel (relative angles A).
          let turn = TURNS.get(s)
          if (turn === undefined) TURNS.set(s, (turn = emitterTurn(s)))
          const frame = turn ? emitterFrame(ANCHOR, turn, EMITTER) : ANCHOR
          const from = pool.n
          for (const p of this.particles) this.pools.write(pool, p, frame, ROOT_INV)
          if (effectDebugArmed()) {
            const cam = this.ctx.levelEffectsCamera?.() ?? null
            const camAt = cam ? CAM_AT.setFromMatrixPosition(cam.matrixWorld) : null
            const dist = camAt ? camAt.distanceTo(AT.setFromMatrixPosition(ANCHOR)) : NaN
            const row = systemRow(e.effect, si, firstPerson ? 'idle-fp' : 'idle-3p', this.particles, frame, camAt, dist, 0, pool.ready, pool.mesh.material as THREE.ShaderMaterial)
            row.billHalf = billHalfOf(pool.bill, from, pool.n)
            row.anchorScale = ANCHOR.getMaxScaleOnAxis()
            row.particle = s.particle
            if (named) row.idle = idleSystemDebug(s, firstPerson, pool, from, this.particles, frame, ANCHOR, this.ctx.root.matrixWorld, camAt, scales)
            this.fadeRows.push(row)
          }
          AT.setFromMatrixPosition(ANCHOR)
          if (this.observed) this.debugRows.push({ key: debugKey, slot: o.slot, xuid: o.xuid, location: s.location, instance: m, firstPerson, particles: this.particles.length, marker: [AT.x, AT.y, AT.z] })
        }
      })
      this.drawLights(e, ei, o, scales)
      this.drawFlares(e, ei, o)
    }
    // Each effect's CPU cost (`effectCost3d`), by model and effect id.
    o.effects.forEach((e, ei) => {
      const cost = costStart()
      if (!cost) return drawOne(e, ei)
      const before = this.generators.count
      drawOne(e, ei)
      let row = IDLE_COSTS.get(e)
      if (!row) IDLE_COSTS.set(e, (row = costRow('WeaponIdleEffects', `${key}:${e.effect}`, key)))
      costEnd(row, cost, this.generators.count - before)
    })
  }

  /**
   * drawLights: effect `e`'s cheap lights (`lights`, the Shock Rifle's blue housing glow), each at the
   * first instance of its marker, through the shots' light pool (`flashes`), as a shot effect's
   * (gameShotEffects3d `lights`): intensity π k² I, radius r k, k the marker frame's scale (the rig's).
   * The idle effect loops, so a light runs its event over and over (`lightAge`).
   *
   * NOT DRAWN: a light whose color the game overrides at run time (`override`, a team color): that
   * color is not in the data (the flag's 334f909d and 177d9563).
   */
  private drawLights(e: IdleEffect, ei: number, o: { key: string; firstPerson: boolean; t: number; seed: number; slot: number; xuid: string; anchor: (location: string, m: number, at: readonly number[], q: readonly number[] | undefined, out: THREE.Matrix4) => boolean }, scales: { scaleA: number; scaleB: number }): void {
    e.lights?.forEach((l, i) => {
      if (!cameraModeShown(l.camera, o.firstPerson) || l.override > 0) return
      const location = l.location && e.markers[l.location]?.length ? l.location : e.marker
      const at = location ? e.markers[location]?.[0] : undefined
      if (!location || !at || !o.anchor(location, 0, at, e.markerRotations?.[location]?.[0], ANCHOR)) return
      const x = lightAge(l, o.t, true)
      if (x === null) return
      const v = lightAt(l, x, scales.scaleA, scales.scaleB, {}, lightSeed(o.seed, ei, i))
      if (v.radius <= 0 || v.intensity <= 0) return
      const k = ANCHOR.getMaxScaleOnAxis()
      LIGHT_POS.set(l.offset[0], l.offset[2], -l.offset[1]).applyMatrix4(ANCHOR)
      LIGHT_COLOR.setRGB(...v.color, THREE.LinearSRGBColorSpace)
      this.ctx.flashes.add(LIGHT_POS, LIGHT_COLOR, Math.PI * k * k * v.intensity, v.radius * k)
      if (this.observed) this.debugRows.push({ key: `${o.key}:${e.effect}:light:${l.light}`, slot: o.slot, xuid: o.xuid, location, instance: 0, firstPerson: o.firstPerson, particles: 1, marker: [LIGHT_POS.x, LIGHT_POS.y, LIGHT_POS.z] })
    })
  }

  /**
   * magazineEvents: what changed weapon slot `w`'s magazine up to `atMs`: the film's readings and the
   * holder's shots, and its reloads as the first-person rig plays them (`clipS`: the clip lengths of the
   * weapon in hand). A staged reload (`reload_enter` and a round clip, no `reload_full`: the Heatwave,
   * Cindershot) puts one round in each time a round clip completes: at the next stage, the last one only
   * when the episode's closing message ends it naturally (`naturalEnd`, the rig's own test), or at the
   * round's expected end when no message follows; a shot or a swap stops it. A one-clip reload fills the
   * magazine at the end of its clip (the empty one when the magazine was empty), if nothing stopped it.
   */
  private magazineEvents(line: SlotTimeline, w: number, clipS: (action: string) => number | null, atMs: number, fps: number): MagazineEvent[] {
    const doc = this.ctx.doc
    const out = (line.magazines.get(w) ?? []).filter((e) => e.ms <= atMs)
    for (const { ep, w: held } of line.episodes) {
      const stages = ep.stages
      const start = stages[0].t
      if (held !== w || frameToMs(start, doc) > atMs) continue
      const stops = Math.min(firstAfter(line.shots, start), firstAfter(line.changes, start))
      const roundS = ep.empty
        ? clipS('reload_continue_empty') ?? clipS('reload_continue_full')
        : clipS('reload_continue_full') ?? clipS('reload_continue_empty')
      if (clipS('reload_full') === null && clipS('reload_enter') !== null && roundS !== null && roundS > 0) {
        const round = { durationSeconds: roundS }
        const last = stages.length - 1
        const closes = stages[last].cut
        const rounds = closes ? last - 1 : last
        for (let i = 1; i <= rounds; i++) {
          const done = i < last
            ? i + 1 === last && closes && !naturalEnd(stages, round, fps) ? null : stages[i + 1].t
            : stages[i].t + expectedDuration(stages, i, round, fps) * fps
          if (done !== null && done < stops) out.push({ ms: frameToMs(done, doc), kind: 'round' })
        }
        continue
      }
      const s = ep.empty ? clipS('reload_empty') ?? clipS('reload_full') : clipS('reload_full') ?? clipS('reload_empty')
      if (s !== null && s > 0 && start + s * fps < stops) out.push({ ms: frameToMs(start, doc) + s * 1000, kind: 'full' })
    }
    return out.sort((a, b) => a.ms - b.ms)
  }
  /** The film's held charges (`heldCharges`), read once per document. */
  private chargesOf(): HeldCharge[] {
    return (this.charges ??= heldCharges(this.ctx.doc))
  }

  private timelinesOf(): Map<number, SlotTimeline> {
    if (this.timelines) return this.timelines
    const doc = this.ctx.doc
    const out = new Map<number, SlotTimeline>()
    const line = (slot: number) => {
      let l = out.get(slot)
      if (!l) out.set(slot, (l = { reloads: [], shots: [], changes: [], magazines: new Map(), episodes: [] }))
      return l
    }
    for (const [slot, eps] of reloadEpisodesBySlot(doc)) {
      line(slot).reloads = eps.map((e) => ({ start: e.stages[0].t, lastStage: e.stages[e.stages.length - 1].t }))
      line(slot).episodes = eps.map((ep) => ({ ep, w: weaponInHand(doc, slot, ep.stages[0].t)?.weaponSlot ?? null }))
    }
    const magazine = (slot: number, w: number) => {
      const m = line(slot).magazines
      if (!m.has(w)) m.set(w, [])
      return m.get(w)!
    }
    for (const s of doc.shots) {
      line(s.slot).shots.push(s.t)
      const w = weaponInHand(doc, s.slot, s.t)?.weaponSlot
      if (w != null) magazine(s.slot, w).push({ ms: frameToMs(s.t, doc) + (s.o ?? 0), kind: 'shot' })
    }
    for (const r of doc.ammoReads) if (r.mag != null) magazine(r.slot, r.w).push({ ms: r.ms, kind: 'read', rounds: r.mag })
    const locale = this.ctx.inputs().locale
    for (const list of [doc.loadouts, doc.inventory, doc.weaponChanges]) {
      for (const r of list) {
        const before = heldWeaponAt(doc, r.slot, r.t - 1, locale)
        const after = heldWeaponAt(doc, r.slot, r.t, locale)
        if (before && after && before.id !== after.id) line(r.slot).changes.push(r.t)
      }
    }
    for (const l of out.values()) {
      l.shots.sort((a, b) => a - b)
      l.changes.sort((a, b) => a - b)
      for (const events of l.magazines.values()) events.sort((a, b) => a.ms - b.ms)
    }
    this.timelines = out
    return out
  }

  dispose(): void {
    this.unregisterFadeRows()
    this.pools.dispose()
    this.generators.dispose()
    this.trails.dispose()
    this.flares?.dispose()
    this.flares = null
    this.assets?.dispose()
    if (typeof window !== 'undefined') delete (window as unknown as Record<string, unknown>)[DEBUG_HOOK]
  }
}

function lastAtOrBefore(sorted: readonly number[], v: number): number {
  let out = -Infinity
  for (const x of sorted) {
    if (x > v) break
    out = x
  }
  return out
}

/** firstAfter: the first frame of a sorted list strictly after `frame`, or Infinity. */
function firstAfter(sorted: readonly number[], frame: number): number {
  for (const t of sorted) if (t > frame) return t
  return Infinity
}
