// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * bodyFx3d.ts — WHAT A PLAYER'S BODY SHOWS AT ONE FRAME: the state that the energy shell
 * (`bodyShell3d`) and the armor (`avatar3d.showBodyFx`) draw, read from the document and the
 * page's inputs.
 *
 * The shield comes from the player's track (`Tracks3d.shield`), the hits on it from the film's
 * damages and shots (`shieldImpacts3d`), its events (break, recharge, overshield) from the ages
 * those give, each drawn by its own generator (`shieldEventShell3d`), the camo and overshield from the
 * equipment episodes of their life (`equip3d`), the team from the page's allegiance
 * (`pageAllegiance`), the colors from the theme's inks and settings. A single state object is
 * overwritten on every call (no allocation per player per frame): the caller consumes it right away.
 */
import * as THREE from 'three'

import type { ActionContext } from './actionScene3d'
import { NO_IMPACTS, type BodyFxState } from './bodyShell3d'
import { camoRule, camoDing } from './activeCamo3d'
import { activateCamoPartsOf, activateCamoPartsTable, camoAmountAt, camoEpisodesBySlot, camoPartByte, camoShotsBySlot, camoWithPart, equipFxAt, indexEpisodesBySlot, NO_EQUIP_FX, type CamoPart, type CamoPartUse, type CamoShots, type Episode } from './equip3d'
import { eventLive, type BodyEventName, type HealthPlay, type ShieldEventPlay } from './shieldEventShell3d'
import { ShieldEventAssets, ShieldHitAssets, type ShieldEventLook, type ShieldHealthLook, type ShieldHitLook } from './shieldGenerator3d'
import { ShieldImpacts, type FlightLine } from './shieldImpacts3d'
import { NO_SHIELD_FX } from './shields3d'
import { toThree } from './tracks3d'
import type { TranslocatorScreenPlay } from './translocatorScreen3d'
import { TranslocatorShellAssets, type TranslocatorShellPlay } from './translocatorShell3d'
import { riftStations } from '../model/riftStations'
import { anchorLives, lifeAt, type AnchorLife } from '../model/translocatorLives'
import { functionValue, propertyAt, type ParticleFunction } from './weaponIdleEffects3dModel'
import { weaponModelKey } from './weaponModels3d'

/** The overshield: the theme's ink paled toward white (a light shell, not a team tint). */
const OVERSHIELD_WHITE = 0.45
const WHITE = new THREE.Color(1, 1, 1)
/**
 * Active Camo's family in the ability labels' vocabulary (`abilityLabels[r].family`, refdata
 * replay_labels.json; the ledger's `abilityUse` type): `powerup_camo`. The equipment episodes'
 * `fam` vocabulary names it `camo` (`EQUIP_FAMILY_CAMO`), which no carried object's label carries.
 */
export const CAMO_ABILITY_FAMILY = 'powerup_camo'

/** A slot with no equipment episodes: `equipFxAt` over it answers the zero state. */
const NO_EPISODES: readonly Episode[] = []

export class BodyFx3d {
  private readonly state: BodyFxState = {
    shield: { ...NO_SHIELD_FX },
    equip: { ...NO_EQUIP_FX },
    phase: 0,
    ally: null,
    teamColor: new THREE.Color(),
    outlineColor: new THREE.Color(),
    overshieldColor: new THREE.Color(),
    camoColor: new THREE.Color(),
    shieldHit: null,
    impacts: NO_IMPACTS,
    shieldEvents: [],
    transloc: null,
    translocScreen: null,
    health: null,
  }
  private readonly ctx: ActionContext
  private readonly flightLine: FlightLine | undefined
  /** The film's hits, indexed on first use. */
  private hits: ShieldImpacts | null = null
  /** The equipment episodes by slot (`indexEpisodesBySlot`), indexed on first use: `equipFxAt`
   * scanned the whole list — every use of every player — once per player per frame. */
  private episodesBySlot: Map<number, readonly Episode[]> | null = null
  /** Each slot's camo use frames, ascending (carriedEquipment[].uses of the camo family), indexed on first use. */
  private camoUsesBySlot: Map<number, number[]> | null = null
  /** The camo amounts (`CamoAmounts`): the slots' camo episodes and shots, indexed on first use. */
  private readonly camoAmounts = new CamoAmounts()
  /** The game's shield impact generator, from the weapon library (created once it is known). */
  private hitAssets: ShieldHitAssets | null = null
  /** The shield events' generators, from the weapon library (created once it is known). */
  private eventAssets: ShieldEventAssets | null = null
  /** The translocator's carrier shell (its library entry and textures), created with the others. */
  private translocAssets: TranslocatorShellAssets | null = null
  /** The anchors' lives (`translocatorLives`), read once the library's warmup is known. */
  private lives: AnchorLife[] | null = null
  /** The frame's shell play (one per call, overwritten). */
  private readonly translocPlay: TranslocatorShellPlay = { look: null as never, gameTime: 0, emitter: new THREE.Vector3() }
  /** The frame's screen effect play (one per call, overwritten). */
  private readonly screenPlay: TranslocatorScreenPlay = { look: null as never, gameTime: 0 }
  /** The frame's event plays, one per kind (overwritten per call). */
  private readonly plays: Record<BodyEventName, ShieldEventPlay> = {
    break: { look: null as never, age: 0 },
    recharge: { look: null as never, age: 0 },
    overshield: { look: null as never, age: 0 },
    camo: { look: null as never, age: 0 },
  }
  /** The frame's live plays (overwritten per call). */
  private readonly live: ShieldEventPlay[] = []
  /** The frame's health pass play (one per call, overwritten). */
  private readonly healthPlay: HealthPlay = { look: null as never, a: 0, b: 0 }
  /** The imports the health pass's scales read (overwritten per call). */
  private readonly healthImports: Record<string, number> = {}


  /** `flightLine`: the shots layer's drawn flight of a shot (the impact ray follows the tracer). */
  constructor(ctx: ActionContext, flightLine?: FlightLine) {
    this.ctx = ctx
    this.flightLine = flightLine
  }

  /** documentChanged: a later document of the match (`ActionScene3d.extendDocument`): its per-document caches are read again on next use. */
  documentChanged(): void {
    this.hits = null
    this.lives = null
    this.episodesBySlot = null
    this.camoUsesBySlot = null
    this.camoAmounts.reset()
  }

  dispose(): void {
    this.hitAssets?.dispose()
    this.hitAssets = null
    this.eventAssets?.dispose()
    this.eventAssets = null
    this.translocAssets?.dispose()
    this.translocAssets = null
  }

  /** makeAssets: the library's shield assets, once the weapon library is known. */
  private makeAssets(): void {
    if (this.hitAssets) return
    const base = this.ctx.weaponLibrary?.() ?? null
    if (!base) return
    this.hitAssets = new ShieldHitAssets(base)
    this.eventAssets = new ShieldEventAssets(base)
    if (this.ctx.doc.translocations.length > 0 || this.ctx.doc.riftPoses.length > 0) this.translocAssets = new TranslocatorShellAssets(base)
  }

  /**
   * prepare: at load, the shield impact's look with its noise textures in (`ShieldHitAssets.ready`),
   * so the warm-up draws the shells lit with them bound; null without a weapon library or entry.
   * Never rejects.
   */
  async prepare(): Promise<ShieldHitLook | null> {
    this.makeAssets()
    try { return (await this.hitAssets?.ready()) ?? null } catch { return null }
  }

  /** at: the body state of player `xuid` at frame `frame` (overwritten on every call). */
  at(xuid: string, frame: number): BodyFxState {
    const inputs = this.ctx.inputs()
    const fps = Math.max(1, inputs.framesPerSecond)
    const s = this.state
    this.ctx.tracks.shield(xuid, frame, s.shield)
    const slot = this.ctx.tracks.sample(xuid, frame)?.slot
    if (slot === undefined) Object.assign(s.equip, NO_EQUIP_FX)
    else {
      if (!this.episodesBySlot) this.episodesBySlot = indexEpisodesBySlot(this.ctx.doc.equipmentEpisodes)
      equipFxAt(this.episodesBySlot.get(slot) ?? NO_EPISODES, slot, frame, fps, s.equip)
      // The camo amount: toward the episode's goal at the wearer's rate, dinged by his shots (`camoAmountAt`).
      const camo = this.camoAmounts.at(this.ctx.doc, slot, frame, fps)
      if (camo !== null) s.equip.camo = camo
    }
    s.phase = frame / fps
    // Team as seen by the page's player, not the tracked player: switching viewpoint or camera
    // recolors no one.
    s.ally = inputs.pageAllegiance.ofXuid(xuid)
    // Each takes its own column of the chosen disposition entry (linear): fx for the shell, outline
    // for the outline; a player whose side is not known takes the effects' core ink.
    if (s.ally === null) {
      s.teamColor.copy(this.ctx.ink.of(inputs.inks.fx.core))
      s.outlineColor.copy(s.teamColor)
    } else {
      const team = inputs.inks.teamOf(s.ally)
      s.teamColor.setRGB(team.fx[0], team.fx[1], team.fx[2])
      s.outlineColor.setRGB(team.outline[0], team.outline[1], team.outline[2])
    }
    // Read only by the body shell's continuous shimmer, which stands aside while the overshield's own
    // generator holds (`overshieldLoopAge`); the generator draws in its own white colors.
    s.overshieldColor.copy(this.ctx.ink.of(inputs.inks.body.overshield)).lerp(WHITE, OVERSHIELD_WHITE)
    s.camoColor.copy(this.ctx.ink.of(inputs.inks.fx.core))
    this.makeAssets()
    s.shieldHit = this.hitAssets?.get() ?? null
    s.shieldEvents = this.eventsAt(s, slot ?? -1, slot === undefined ? -1 : this.camoUseAge(slot, frame, fps))
    s.health = this.healthAt(s)
    s.transloc = slot === undefined ? null : this.translocAt(slot, frame, fps)
    s.translocScreen = slot === undefined ? null : this.screenAt(slot, frame, fps)

    // The hits live as long as the generator's impact time runs: its input saturates at 1.
    const gen = s.shieldHit?.gen
    if (gen && slot !== undefined && gen.inverseHitTime > 0) {
      if (!this.hits) {
        const ctx = this.ctx
        this.hits = new ShieldImpacts({ doc: ctx.doc, slotState: (sl, f) => ctx.slotState(sl, f), originAboveFloor: ctx.originAboveFloor, flightLine: this.flightLine })
      }
      s.impacts = this.hits.at(slot, frame, fps, 1 / gen.inverseHitTime, inputs.shotFx)
    } else {
      s.impacts = NO_IMPACTS
    }
    return s
  }

  /**
   * healthAt: the biped's health pass for `s`, its effect scales the biped functions its attachment
   * names, fed the shield at the frame as shield_effects_vitality, the camo as active_camouflage and
   * a living body (body_vitality 1); null with no library entry or a scale A of 0 (the attachment is
   * off: a full or an empty shield).
   */
  private healthAt(s: BodyFxState): HealthPlay | null {
    return this.attachmentAt(this.eventAssets?.health() ?? null, s, this.healthPlay)
  }

  /**
   * attachmentAt: a biped generator attachment's play for `s` (the health pass),
   * its scales resolved as `healthAt` says, written in `play`; null without a look or at a scale A
   * of 0.
   */
  private attachmentAt(look: ShieldHealthLook | null, s: BodyFxState, play: HealthPlay): HealthPlay | null {
    if (!look) return null
    const imports = this.healthImports
    imports.shield_effects_vitality = s.shield.value
    imports.active_camouflage = s.equip.camo
    imports.body_vitality = 1
    const a = functionValue(look.functions, imports, look.scaleA)
    if (!(a > 0)) return null
    play.look = look
    play.a = a
    play.b = functionValue(look.functions, imports, look.scaleB)
    return play
  }

  /**
   * eventsAt: every shield event `s` plays at once, each live one of its film ages on its own pass
   * (the trigger table: the break when the shield reached 0, the recharge when its rise began, the
   * overshield held while its episode lasts, the camo activate effect's shield generator from each
   * camo use); empty for none. In the game each is its own pass, so a break under a running camo or
   * overshield draws both. camoAge (s, -1 for none) is aged from the use frame as the effect's
   * particles are (Equipment3d.paintEquipmentActivate), so both parts of the one effect run on one
   * clock and the generator draws at its event's own delay (1.1 s, effe b6c254ee event 3).
   */
  private eventsAt(s: BodyFxState, slot: number, camoAge: number): readonly ShieldEventPlay[] {
    const live = this.live
    live.length = 0
    const assets = this.eventAssets
    if (!assets) return live
    this.consider(assets, 'break', s.shield.breakAge, slot)
    this.consider(assets, 'recharge', s.shield.rechargeAge, slot)
    this.consider(assets, 'overshield', overshieldLoopAge(assets.get('overshield'), s.equip.overshieldAge), slot)
    this.consider(assets, 'camo', camoAge, slot)
    return live
  }

  /** consider: event `name` at `age` (s, -1 for none) joins the frame's live plays when it draws. */
  private consider(assets: ShieldEventAssets, name: BodyEventName, age: number, slot: number): void {
    if (age < 0) return
    const look = assets.get(name)
    if (!look) return
    const play = this.plays[name]
    play.look = look
    play.age = age
    play.slot = slot
    if (eventLive(play)) this.live.push(play)
  }

  /** camoUseAge: seconds since slot `slot`'s latest camo use at or before `frame` (-1 for none). */
  private camoUseAge(slot: number, frame: number, fps: number): number {
    if (!this.camoUsesBySlot) this.camoUsesBySlot = camoUsesBySlot(this.ctx.doc)
    const uses = this.camoUsesBySlot.get(slot)
    if (!uses) return -1
    let latest = -1
    for (const u of uses) {
      if (u > frame) break
      latest = u
    }
    return latest < 0 ? -1 : (frame - latest) / fps
  }

  /**
   * translocAt: the translocator's carrier shell on slot `slot` at `frame`, while an anchor of his
   * lives (`anchorLives`: the active effect's span; its 2 s `idle` event loops, so the shell shows
   * throughout), null otherwise. Its emitter is the effect's location `replace`, the marker the exe
   * plays the active effect at on the unit: fx_root, on the feet turned by the heading
   * (`ownerMarkerOffset`, GLB axes; the rest pose's, not the animated one: INFERRED).
   */
  private translocAt(slot: number, frame: number, fps: number): TranslocatorShellPlay | null {
    const assets = this.translocAssets
    const look = assets?.get() ?? null
    const tl = assets?.translocator() ?? null
    if (!look || !tl || !this.liveAt(slot, frame, fps)) return null
    const st = this.ctx.slotState(slot, frame)
    if (!st) return null
    const [x, y, z] = toThree(st.x, st.y, st.z)
    const o = tl.ownerMarkerOffset ?? [0, 0, 0]
    const h = THREE.MathUtils.degToRad(st.h ?? 0)
    const c = Math.cos(h)
    const sn = Math.sin(h)
    // A turn about three's y by the Halo yaw (markerTurn's): GLB x goes to (cos, 0, -sin).
    this.translocPlay.emitter.set(x + o[0] * c + o[2] * sn, y - this.ctx.originAboveFloor + o[1], z - o[0] * sn + o[2] * c)
    this.translocPlay.look = look
    this.translocPlay.gameTime = frame / fps
    return this.translocPlay
  }

  /**
   * screenAt: the translocator's screen effect for slot `slot` at `frame` (drawn over his own view
   * in first person, `translocatorScreen3d`), while an anchor of his lives, as the shell; null
   * otherwise.
   */
  private screenAt(slot: number, frame: number, fps: number): TranslocatorScreenPlay | null {
    const look = this.translocAssets?.screen() ?? null
    if (!look || !this.liveAt(slot, frame, fps)) return null
    this.screenPlay.look = look
    this.screenPlay.gameTime = frame / fps
    return this.screenPlay
  }

  /** liveAt: does an anchor of slot `slot` live at `frame` (`anchorLives`, read once the library's warmup is known)? */
  private liveAt(slot: number, frame: number, fps: number): boolean {
    const tl = this.translocAssets?.translocator() ?? null
    if (!tl) return false
    if (!this.lives) this.lives = anchorLives(this.ctx.doc, riftStations(this.ctx.doc), (tl.warmup ?? 0) * fps)
    return lifeAt(this.lives, slot, frame) !== null
  }
}

/**
 * overshieldLoopAge: the overshield effect's age (s) at episode age `age` (`EquipFx.overshieldAge`,
 * -1 outside an episode). The game loops the overshield effect (pbfx b2024569 -> effe 83b65e01, part
 * duration 1 s) for as long as the overshield property holds, so its generator (efge 5567ff61) draws
 * through the whole episode: past its delay the age wraps on the part's duration. Its colors are the
 * generator's own white table (color modes 0), not an ink. Its scales A and B stay at the events'
 * stand-in 1 (`inputOf`; INFERRED): the document carries the overshield only as a binary episode, not
 * its amount or its decay, so the decay through scale A is not drawn.
 */
export function overshieldLoopAge(look: Pick<ShieldEventLook, 'delay' | 'duration'> | null, age: number): number {
  if (age < 0 || !look) return age
  const t = age - look.delay
  if (t < 0 || !(look.duration > 0)) return age
  return look.delay + (t % look.duration)
}

/**
 * CamoAmounts: each slot's camo amount at a frame (`camoAmountAt`) with the library's camo rule and
 * dings (`activeCamo3d.camoRule`, `camoDing`), from the slot's camo episodes and shots, indexed once
 * per document. The body (`BodyFx3d.at`) and the weapon effects' camo gate read the same answer.
 */
export class CamoAmounts {
  private doc: unknown = null
  private camoBySlot: Map<number, Episode[]> = new Map()
  private shotsBySlot: Map<number, CamoShots> | null = null

  /** reset: the next read indexes the document again. */
  reset(): void {
    this.doc = null
  }

  /**
   * at: slot `slot`'s amount at frame `f` as the camo draw reads it: his own amount (`camoAmountAt`)
   * plus the byte his equipment activations' camo parts write (`camoPartByte`, `camoWithPart`: the
   * Active Camo's cmoe fa9b5489 holds the body cloaked from the activation's 1.1 s); null before the
   * library's rule is read (the caller keeps the episode's goal).
   */
  at(doc: Pick<ActionContext['doc'], 'equipmentEpisodes' | 'shots'> & Partial<Pick<ActionContext['doc'], 'carriedEquipment' | 'abilityLabels'>>, slot: number, f: number, fps: number): number | null {
    const rule = camoRule()
    if (!rule) return null
    if (this.doc !== doc) {
      this.doc = doc
      this.camoBySlot = camoEpisodesBySlot(doc.equipmentEpisodes)
      this.shotsBySlot = null
      this.partUses = null
    }
    if (!this.partUses || this.partsTable !== activateCamoPartsTable()) {
      this.partsTable = activateCamoPartsTable()
      this.partUses = camoPartUsesBySlot(doc)
    }
    const byte = camoPartByte(this.partUses.get(slot), f, fps, camoPartValue)
    const camo = this.camoBySlot.get(slot)
    if (!camo) return camoWithPart(0, byte)
    if (!this.shotsBySlot) this.shotsBySlot = camoShotsBySlot(doc.shots, (w) => camoDing(w ? weaponModelKey(w) : null))
    return camoWithPart(camoAmountAt(camo, this.shotsBySlot.get(slot), f, fps, rule), byte)
  }

  /** Each slot's uses of equipment with activate camo parts (`camoPartUsesBySlot`), indexed on first use once the shot table is read. */
  private partUses: Map<number, CamoPartUse[]> | null = null
  /** The parts table `partUses` was indexed from (the shot table may be read after the first frame). */
  private partsTable: unknown = null
}

/** camoPartValue: a camo part's amount at x (its event's age / duration), as an effect property (`propertyAt`). */
function camoPartValue(part: CamoPart, x: number): number {
  return propertyAt(part.amount as ParticleFunction, () => x)
}

/**
 * camoPartUsesBySlot: each slot's equipment uses (`carriedEquipment[].uses`, the frames the activate
 * effect plays from) whose family's activate effect carries camo parts (`activateCamoPartsOf`), ascending.
 */
export function camoPartUsesBySlot(doc: Partial<Pick<ActionContext['doc'], 'carriedEquipment' | 'abilityLabels'>>): Map<number, CamoPartUse[]> {
  const out = new Map<number, CamoPartUse[]>()
  for (const c of doc.carriedEquipment ?? []) {
    const family = doc.abilityLabels?.[String(c.r)]?.family
    const parts = family ? activateCamoPartsOf(family) : []
    if (parts.length === 0) continue
    const list = out.get(c.slot) ?? []
    for (const frame of c.uses) list.push({ frame, parts })
    out.set(c.slot, list)
  }
  for (const list of out.values()) list.sort((a, b) => a.frame - b.frame)
  return out
}

/** shotFramesBySlot: each slot's shot frames (the document's shots, the shot effects' source), ascending. */
export function shotFramesBySlot(doc: Pick<ActionContext['doc'], 'shots'>): Map<number, number[]> {
  const out = new Map<number, number[]>()
  for (const s of doc.shots ?? []) {
    const list = out.get(s.slot)
    if (list) list.push(s.t)
    else out.set(s.slot, [s.t])
  }
  for (const list of out.values()) list.sort((a, b) => a - b)
  return out
}

/** camoUsesBySlot: each slot's camo use frames, ascending (the uses `Equipment3d` plays the activate effect from). */
export function camoUsesBySlot(doc: Pick<ActionContext['doc'], 'carriedEquipment' | 'abilityLabels'>): Map<number, number[]> {
  const out = new Map<number, number[]>()
  for (const c of doc.carriedEquipment ?? []) {
    if (doc.abilityLabels?.[String(c.r)]?.family !== CAMO_ABILITY_FAMILY) continue
    const list = out.get(c.slot) ?? []
    list.push(...c.uses)
    out.set(c.slot, list)
  }
  for (const list of out.values()) list.sort((a, b) => a - b)
  return out
}
