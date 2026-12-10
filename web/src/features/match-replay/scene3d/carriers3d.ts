// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * carriers3d.ts — A MARKER OVER THE PLAYERS WHO CARRY WHAT DECIDES A FIGHT (the host's `carriers`).
 *
 * Two kinds, both read from what the scene already knows, nothing new from the document:
 *  - a POWER WEAPON in hand: the weapon held at the frame (`heldWeaponAt`, as the body draws it)
 *    whose pedestal family is `power` (`padFamilyOf`: the title's explicit list of power weapons);
 *  - a POWER-UP active: camouflage or overshield, from the document's equipment episodes
 *    (`equipFxAt`, as the body's shell draws them).
 * A flag, the skull, the bomb and the crown have their own markers (the drawer's objective
 * toggles); they are not repeated here.
 *
 * One diamond over the name tag per kind, the player's own color; a player the host hides gets
 * none (`playerVisibility3d`), nor does the player the camera is in (first person: it would sit in
 * his own view). Off unless the host asks (`Action3dInputs.carriers`).
 */
import * as THREE from 'three'

import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'

import { EQUIP_FAMILY_CAMO, EQUIP_FAMILY_OVERSHIELD } from '../model/equipmentFx'
import { padFamilyOf } from '../model/weaponPadFamilies'
import { InstancePool } from './actionKit'
import type { ActionContext, ActionLayer3d } from './actionScene3d'
import { TAG_HEIGHT } from './body3d'
import type { HeldWeapons3d } from './heldWeapon3d'
import { xuidShownIn } from './playerVisibility3d'

/** Height of the first diamond over the name tag's anchor (u), and the gap to a second one. */
const MARKER_LIFT = 0.3
const MARKER_GAP = 0.22
const MARKER_SIZE = 0.09
const MARKER_CAP = 64

/** What a player carries at a frame that the host's marker shows. */
export interface Carrying {
  weapon: boolean
  powerUp: boolean
}

/** Is a power-up's episode active for `slot` at `frame`? Same reading as the body's shell (`equipFxAt`: the episode is the effect). */
function powerUpActive(doc: Pick<ReplayDocumentReady, 'equipmentEpisodes'>, slot: number, frame: number): boolean {
  for (const e of doc.equipmentEpisodes) {
    if (e.slot !== slot || frame < e.t0 || frame > e.t1) continue
    if (e.fam === EQUIP_FAMILY_CAMO || e.fam === EQUIP_FAMILY_OVERSHIELD) return true
  }
  return false
}

/** carryingAt: what the biped at `slot` carries at `frame`: a power weapon in hand (`held`, the scene's per-frame cache of held weapons), a power-up running. */
export function carryingAt(doc: ReplayDocumentReady, held: Pick<HeldWeapons3d, 'at'>, slot: number, frame: number): Carrying {
  const weaponInHand = held.at(slot, Math.floor(frame))
  const key = weaponInHand ? doc.weaponLabels?.[weaponInHand.id]?.key : undefined
  return { weapon: !!weaponInHand && padFamilyOf(weaponInHand.id, key) === 'power', powerUp: powerUpActive(doc, slot, frame) }
}

export class Carriers3dLayer implements ActionLayer3d {
  private readonly diamonds: InstancePool
  private readonly at = new THREE.Vector3()
  private readonly ctx: ActionContext
  private readonly held: Pick<HeldWeapons3d, 'at'>

  constructor(ctx: ActionContext, held: Pick<HeldWeapons3d, 'at'>) {
    this.ctx = ctx
    this.held = held
    this.diamonds = new InstancePool(ctx.root, new THREE.OctahedronGeometry(1), new THREE.MeshBasicMaterial({ toneMapped: false }), MARKER_CAP)
  }

  update(frame: number): void {
    this.diamonds.begin()
    const inputs = this.ctx.inputs()
    if (inputs.carriers) this.draw(frame, inputs)
    this.diamonds.end()
  }

  private draw(frame: number, inputs: ReturnType<ActionContext['inputs']>): void {
    const viewer = this.ctx.firstPersonSlot(frame)
    for (const p of this.ctx.tracks.players) {
      if (!xuidShownIn(this.ctx, p.xuid)) continue
      const s = this.ctx.tracks.sample(p.xuid, frame)
      const feet = s ? this.ctx.playerFeet(p.xuid, frame) : null
      if (!s || !feet || s.slot === viewer) continue
      const carrying = carryingAt(this.ctx.doc, this.held, s.slot, frame)
      const color = this.ctx.ink.of(inputs.colorOfXuid(p.xuid) ?? inputs.inks.shot)
      let height = TAG_HEIGHT + MARKER_LIFT
      for (const on of [carrying.weapon, carrying.powerUp]) {
        if (!on) continue
        this.diamonds.add(this.at.copy(feet).setY(feet.y + height), null, MARKER_SIZE, color)
        height += MARKER_GAP
      }
    }
  }

  dispose(): void {
    this.diamonds.dispose()
  }
}
