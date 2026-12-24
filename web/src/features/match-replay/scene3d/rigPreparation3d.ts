// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * rigPreparation3d.ts — THE BACKGROUND PREPARATION OF THE FIRST-PERSON RIGS' PAINT, EVERY PLAYER.
 *
 * A coat is specific to a (player, rig file) pair: the player's arm coating and the weapon's own
 * coating over the rig's materials AND that player's arm pieces' materials (placed pieces share the
 * cached piece's materials, `attachPiece`), so it applies with no wait at a switch. Coats are kept
 * per player across switches, valid while the player's dress stays the same object.
 *
 * Who is prepared (2026-12-08, Jordan: "an extra 30 seconds loading is 100%
 * worth not having the armor pop in"): the tracked player first, always eagerly; then every other
 * armored player. A match of `ALL_AT_LOAD_MAX` armored players or fewer prepares them eagerly,
 * tracked by the load gate (painted before ready). A bigger one (Big Team Battle: 19 to 26 distinct
 * arm coats, about 110 s of paint) prepares them after the film shows, one rig per idle slot, the
 * tracked player's team first; a switch to a player not yet prepared takes `RigPaint3d`'s fallback.
 */
import type * as THREE from 'three'

import type { Coat } from './armorCoat3d'
import type { Dress, SpartanArmory } from './armory3d'
import { armPlan, type ArmIndex } from './armPieces3d'
import type { LoadGate } from './loadGate3d'

/** Armored players up to which every player's paint is prepared at load (tracked by the gate). */
export const ALL_AT_LOAD_MAX = 12

/** The accesses the preparation asks of `FirstPersonArms3d`. */
export interface SourcePreparation {
  /** The loaded rigs' files. */
  loadedFiles(): string[]
  /** A loaded rig's arm materials. */
  materialsFor(file: string): THREE.Material[]
  armIndex(): Promise<ArmIndex | null>
  /** An arm piece's scene, through `ArmPieces3d`'s cache. */
  piece(file: string): Promise<THREE.Object3D | null>
  armory(): SpartanArmory | null
  /** The tracked player. */
  xuid(): string | null
  /** The weapon model key for file `file`'s rig, null with no loaded model for it. */
  weaponKeyFor(file: string): string | null
  /** Does player `xuid` draw rig file `file`? A weapon model's rig only its owners (absent: every rig, every player). */
  draws?(xuid: string, file: string): boolean
  /** The match's players with their team (none: only the tracked player is prepared). */
  players?(): readonly { xuid: string; team: number }[]
  /** The load gate: every eager preparation is tracked by it. */
  gate?: LoadGate | null
  /** Is the film shown (after ready)? The idle preparation of a big match waits for it. */
  shown?(): boolean
  /** A piece scene's paintable materials (`isPaintedMaterial` with a style). */
  pieceMaterials?(scene: THREE.Object3D): THREE.Material[]
}

interface Item { xuid: string; file: string }

/** A player's prepared paint of one rig: the coat and his arm pieces' scenes (`RigPreparation3d.prepared`). */
export interface PreparedPaint { coat: Coat; pieces: readonly THREE.Object3D[] }

/**
 * The live scene's preparation, read over CDP (`theater.mjs eval "JSON.stringify(window.__it3dRigPrep)"`):
 * the players known, the armored ones planned, the (player, rig) coats prepared and still queued,
 * and how many ran eagerly (inside the load) or idle (after ready).
 */
export const rigPrepStats = { playersKnown: 0, playersPlanned: 0, prepared: 0, queued: 0, eager: 0, idle: 0 }
if (typeof window !== 'undefined') (window as unknown as { __it3dRigPrep?: typeof rigPrepStats }).__it3dRigPrep = rigPrepStats

const idle = (run: () => void): void => {
  const w = typeof window !== 'undefined' ? (window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }) : null
  if (w?.requestIdleCallback) w.requestIdleCallback(run, { timeout: 2000 })
  else setTimeout(run, 50)
}

/**
 * RigPreparation3d: prepares the (player, rig) coats. The tracked player's go first and eagerly;
 * the others follow the rule in the header.
 */
export class RigPreparation3d {
  private readonly source: SourcePreparation
  /** By player, then rig file: the coat and the dress it was computed for. */
  private readonly coats = new Map<string, Map<string, { coat: Coat; dress: Dress | null; pieces: THREE.Object3D[] }>>()
  private queue: Item[] = []
  private running = false
  private current: Item | null = null
  private generation = 0
  private disposed = false

  constructor(source: SourcePreparation) {
    this.source = source
    Object.assign(rigPrepStats, { playersKnown: 0, playersPlanned: 0, prepared: 0, queued: 0, eager: 0, idle: 0 })
  }

  /** The view is gone: nothing more is prepared (the idle wait stops). */
  dispose(): void { this.disposed = true; this.queue = []; this.generation++ }

  /** The tracked player's coat prepared for a rig file, null otherwise (the coat computes at the switch). */
  coat(file: string): Coat | null {
    const xuid = this.source.xuid()
    const e = xuid ? this.coats.get(xuid)?.get(file) : undefined
    if (!e) return null
    return this.source.armory()?.dress(xuid!) === e.dress ? e.coat : null
  }

  /**
   * prepared: every player's prepared paint of rig file `file` (still his current dress): his coat
   * and the scenes of the arm pieces it covers. The paint is uniforms only, but each player's pieces
   * are their own meshes and materials, and those decide the programs (`programSignature`):
   * `RigPaint3d.holdPrograms` holds one copy per distinct one at load.
   */
  prepared(file: string): PreparedPaint[] {
    const armory = this.source.armory()
    const out: PreparedPaint[] = []
    for (const [xuid, byFile] of this.coats) {
      const e = byFile.get(file)
      if (e && armory?.dress(xuid) === e.dress) out.push({ coat: e.coat, pieces: e.pieces })
    }
    return out
  }

  /**
   * abandon: the tracked player's prepared coat no longer covers the rig's materials — it no longer
   * applies, the coat recomputes at the switch.
   */
  abandon(file: string): void {
    const xuid = this.source.xuid()
    if (xuid) this.coats.get(xuid)?.delete(file)
  }

  /** The tracked player changes: a paint in flight is dropped, and the queue starts again from them. */
  changePlayer(): void {
    this.generation++
    this.queue = this.plan(this.source.loadedFiles())
    this.advance()
  }

  /** A rig just loaded: its (player, rig) pairs enter the queue. */
  rigLoaded(file: string): void { this.enqueue(this.plan([file])) }

  /** The match's players or the armory arrived: every loaded rig's missing pairs enter the queue; nothing in flight is dropped. */
  replan(): void { this.enqueue(this.plan(this.source.loadedFiles())) }

  private enqueue(items: Item[]): void {
    const same = (a: Item, b: Item) => a.xuid === b.xuid && a.file === b.file
    for (const item of items) {
      if (this.current && same(this.current, item)) continue
      if (!this.queue.some((q) => same(q, item))) this.queue.push(item)
    }
    this.queue = this.ordered(this.queue)
    rigPrepStats.playersKnown = this.source.players?.().length ?? 0
    rigPrepStats.playersPlanned = this.players().length
    this.advance()
  }

  /** Every armored player of the match (the tracked one included), in preparation order. */
  private players(): string[] {
    const armory = this.source.armory()
    const tracked = this.source.xuid()
    const all = (this.source.players?.() ?? []).filter((p) => armory?.regions(p.xuid))
    const team = all.find((p) => p.xuid === tracked)?.team
    const rank = (p: { xuid: string; team: number }) => (p.xuid === tracked ? 0 : p.team === team ? 1 : 2)
    const list = [...all].sort((a, b) => rank(a) - rank(b)).map((p) => p.xuid)
    if (tracked && !list.includes(tracked)) list.unshift(tracked)
    return list
  }

  private allAtLoad(): boolean { return this.players().length <= ALL_AT_LOAD_MAX }

  /** The pairs still to prepare for `files`, tracked player first. */
  private plan(files: string[]): Item[] {
    const out: Item[] = []
    for (const xuid of this.players()) {
      for (const file of files) {
        if (this.coats.get(xuid)?.has(file)) continue
        if (this.source.draws && !this.source.draws(xuid, file)) continue
        out.push({ xuid, file })
      }
    }
    return out
  }

  private ordered(items: Item[]): Item[] {
    const order = this.players()
    return [...items].sort((a, b) => order.indexOf(a.xuid) - order.indexOf(b.xuid))
  }

  /** One pair at a time. The tracked player's, and every pair of a small match, run at once; a big match's others in idle slots once shown. */
  private advance(): void {
    if (this.disposed || this.running || !this.queue.length) return
    const next = this.queue[0]
    const shown = this.source.shown?.() ?? false
    // Another player's paint runs eagerly only inside the load: planned after the film shows (a
    // late player list), it takes the idle slots like a big match's.
    const eager = next.xuid === this.source.xuid() || (this.allAtLoad() && !shown)
    if (!eager && !shown) {
      // Waits for the film to show; checked again shortly.
      setTimeout(() => this.advance(), 1000)
      return
    }
    this.running = true
    this.current = next
    this.queue.shift()
    rigPrepStats.queued = this.queue.length
    if (eager) rigPrepStats.eager++
    else rigPrepStats.idle++
    const generation = this.generation
    const run = () => {
      const work = this.prepare(next, generation)
      if (eager) void (this.source.gate?.track(work) ?? work)
      const finish = () => { this.running = false; this.current = null; this.advance() }
      void work.then(finish, finish)
    }
    if (eager) run()
    else idle(run)
  }

  private async prepare({ xuid, file }: Item, generation: number): Promise<void> {
    const armory = this.source.armory()
    if (!armory) return
    let dress = armory.dress(xuid)
    if (!dress) {
      await armory.dressed(xuid)
      dress = armory.dress(xuid)
    }
    // A player in the default armor has no dress to wait for: his rig paints without one (`paintArms`).
    if (!dress && !armory.defaultArmor(xuid)) return
    const materials = [...this.source.materialsFor(file)]
    const pieces: THREE.Object3D[] = []
    const index = await this.source.armIndex()
    if (index) {
      const scenes = await Promise.all(armPlan(index, armory.regions(xuid)).map((p) => this.source.piece(p.file)))
      for (const scene of scenes) {
        if (!scene) continue
        pieces.push(scene)
        for (const m of this.source.pieceMaterials?.(scene) ?? []) if (!materials.includes(m)) materials.push(m)
      }
    }
    const coat = await armory.paintArms(xuid, dress, materials, this.source.weaponKeyFor(file))
    if (!coat || generation !== this.generation) return
    let byFile = this.coats.get(xuid)
    if (!byFile) { byFile = new Map(); this.coats.set(xuid, byFile) }
    byFile.set(file, { coat, dress, pieces })
    rigPrepStats.prepared++
  }
}
