// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * killEffects3d.ts — THE WEAPON KILL EFFECTS: on each kill, the killer's kill effect for the kill's
 * weapon (the game menu's "Kill Effect", his film's weapon table record +0x18, served as
 * `weapon_coatings[].kill_effect`) played once on the victim. The effects are the library's
 * (`shot_effects.killEffects`, every kill effect of the customization globals, ocgd root +0x88),
 * drawn by the shot effects' body path (`GameShotEffects.drawKillEffect`).
 *
 * The kill names its weapon by the title's weapon_key (`ReplayKill.weaponKey`); the killer's entry
 * for that key (`weapon_coatings[].weapon_key`) names the effect. A kill with no weapon key, or a
 * killer with no kill effect on that weapon, plays nothing.
 *
 * Pools are made at load for every effect the match's kills play (`prepareEffects`); off at the
 * match's open (`ActionContext.killEffectsEnabled`, the drawer's "Kill effects"), nothing is read or
 * made. Each play is a function of its age, so a paused seek shows the state at that time.
 *
 * INFERRED (placement): every location of the effect plays at the victim's body center where he
 * died (BODY_CENTER above his last feet, fx_root's stand-in, as the shield break's sparks do): the
 * victim's live body is gone at the kill, and the effect's own markers on the dead body are not
 * read. The play starts at the end of his life when it precedes the feed's kill instant by less
 * than KILL_LAG_SECONDS, else at the kill instant.
 */
import * as THREE from 'three'

import { msToFrames } from '@/lib/replay/replayLogic'
import type { ReplayKill } from '../model/killFeedLogic'
import type { ActionContext, ActionLayer3d } from './actionScene3d'
import { BODY_CENTER } from './body3d'
import { GameShotEffects } from './gameShotEffects3d'
import { toThree } from './tracks3d'

/** How far before the feed's kill instant a victim's life end still counts as the kill (s), as the deaths layer's lag. */
const KILL_LAG_SECONDS = 1.5

/** One kill effect to play: who killed whom, with which weapon, and the effect. */
export interface KillEffectPlay {
  /** The kill's frame on the replay axis (the feed's instant). */
  frame: number
  killer: string
  victim: string
  weaponKey: string
  /** The kill effect (`effe`, 8 hex digits). */
  effect: string
}

/**
 * killEffectPlays maps the match's kills to the kill effects they play: the killer's kill effect for
 * the kill's weapon (`effectOf(killer, weaponKey)`), on the victim, at the kill's frame (`frameOf`).
 * Kills without a victim, a weapon key, or an effect are left out. Sorted by frame.
 */
export function killEffectPlays(
  kills: readonly Pick<ReplayKill, 'xuid' | 'victimXuid' | 'weaponKey' | 'replayMs'>[],
  effectOf: (killer: string, weaponKey: string) => string | null,
  frameOf: (replayMs: number) => number,
): KillEffectPlay[] {
  const out: KillEffectPlay[] = []
  for (const k of kills) {
    if (!k.xuid || !k.victimXuid || !k.weaponKey) continue
    const effect = effectOf(k.xuid, k.weaponKey)
    if (!effect) continue
    out.push({ frame: Math.round(frameOf(k.replayMs)), killer: k.xuid, victim: k.victimXuid, weaponKey: k.weaponKey, effect })
  }
  return out.sort((a, b) => a.frame - b.frame)
}

/** killEffectIds: each effect the plays use, once. */
export function killEffectIds(plays: readonly KillEffectPlay[]): string[] {
  return [...new Set(plays.map((p) => p.effect))]
}

const AT = new THREE.Matrix4()
const AT_LIST: readonly THREE.Matrix4[] = [AT]

export class KillEffects3dLayer implements ActionLayer3d {
  costName?: string
  private readonly ctx: ActionContext
  private readonly fx: GameShotEffects
  /** The plays, built from the kills the page gives (`inputs().kills`), rebuilt when they change. */
  private plays: KillEffectPlay[] = []
  /** Whether the pools of the plays' effects were made at load (`prepareEffects`): drawing waits for it. */
  private prepared = false

  constructor(ctx: ActionContext) {
    this.ctx = ctx
    this.fx = new GameShotEffects(ctx, undefined, false)
  }

  private enabled(): boolean {
    return this.ctx.killEffectsEnabled?.() ?? true
  }

  /** refresh builds the plays from the page's kills and the armory, at load (a kill effect found later would make its pools late). */
  private refresh(): void {
    const armory = this.ctx.armory?.() ?? null
    const doc = this.ctx.doc
    this.plays = armory ? killEffectPlays(this.ctx.inputs().kills, (killer, key) => armory.killEffectForWeaponKey(killer, key), (ms) => msToFrames(ms, doc)) : []
  }

  /** prepareEffects makes, at load, the pools of every kill effect the match's kills play; off at the open, nothing. */
  async prepareEffects(): Promise<void> {
    if (!this.enabled()) return
    this.refresh()
    const ids = killEffectIds(this.plays)
    if (ids.length === 0) return
    await this.fx.prepareKillEffects(ids)
    this.prepared = true
    console.info(`3D replay: kill effects: ${this.plays.length} kills play ${ids.length} effects (${ids.join(', ')})`)
  }

  update(frame: number): void {
    this.fx.begin()
    if (this.prepared && this.enabled()) this.paint(frame)
    this.fx.end()
  }

  private paint(frame: number): void {
    const ctx = this.ctx
    const fps = Math.max(1, ctx.inputs().framesPerSecond)
    const root = ctx.root
    root.updateWorldMatrix(true, false)
    for (const p of this.plays) {
      if (p.frame - KILL_LAG_SECONDS * fps > frame) break
      const span = this.fx.killEffectSeconds(p.effect) * fps
      if (span <= 0) continue
      const start = this.startFrame(p, fps)
      if (frame < start || frame > start + span) continue
      const place = ctx.tracks.sample(p.victim, start) ?? ctx.tracks.lastLifeBefore(p.victim, start)
      if (!place) continue
      const [x, y, z] = toThree(place.x, place.y, place.z - ctx.originAboveFloor + BODY_CENTER)
      AT.makeTranslation(x, y, z).premultiply(root.matrixWorld)
      const seed = (start * 2654435761) ^ (p.victim.length * 7919) ^ p.killer.length
      this.fx.drawKillEffect(p.effect, (frame - start) / fps, seed, false, () => AT_LIST)
    }
  }

  /** startFrame: the end of the victim's life when it precedes the kill by less than KILL_LAG_SECONDS, else the kill's frame. */
  private startFrame(p: KillEffectPlay, fps: number): number {
    const tracks = this.ctx.tracks
    if (tracks.sample(p.victim, p.frame)) return p.frame
    const end = tracks.lifeEndBefore(p.victim, p.frame)
    return end !== null && p.frame - end <= KILL_LAG_SECONDS * fps ? end : p.frame
  }

  dispose(): void {
    this.fx.dispose()
  }
}
