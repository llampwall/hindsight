// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * camouflageRig3d.ts — ACTIVE CAMO ON THE FIRST-PERSON ARMS AND WEAPON.
 *
 * The followed player's camo amount (`equipmentEpisodes` and his shots, `equip3d.camoAmountAt`) fades
 * his own arms and weapon as it fades his Spartan seen from outside (`avatar3d.cloak`, same
 * opacity rule): the rig's materials turn translucent while the strength is above zero, and get
 * back their own state (transparency, depth writing, opacity) when it falls to zero or another rig
 * takes the view. The rig's materials belong to the first-person view alone, so nothing else fades.
 */
import * as THREE from 'three'

import { cloakOpacity } from './avatar3d'
import { drawOnce } from './singlePass3d'

export interface MaterialState {
  transparent: boolean
  depthWrite: boolean
  opacity: number
}

export class CamouflageRig3d {
  /** The rig root whose materials are cloaked now, null when none is. */
  private root: THREE.Object3D | null = null
  private readonly saved = new Map<THREE.Material, MaterialState>()

  /**
   * ownState: `m`'s own state while this cloak holds it (undefined when it does not). A copy made
   * from a cloaked material (the rig's coating, painted during camo: `rigPaint3d`) takes this, not
   * the cloaked state it was cloned in; cloned as it was, the copy kept the camo for every life
   * after (Jordan, Solitude de4e1bc4 2026-12-04: a player's BR see-through after his camo, the arms opaque).
   */
  ownState(m: THREE.Material): Readonly<MaterialState> | undefined {
    return this.saved.get(m)
  }

  /** apply cloaks the rig `root` at strength `camo` (0 visible, 1 full); null or 0 restores what was cloaked. */
  apply(root: THREE.Object3D | null, camo: number): void {
    if (this.root && (this.root !== root || camo <= 0)) this.restore()
    if (!root || camo <= 0) return
    this.root = root
    const opacity = cloakOpacity(camo)
    root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return
      if (Array.isArray(o.material)) for (const m of o.material) this.cloak(m, opacity)
      else this.cloak(o.material, opacity)
    })
  }

  private cloak(m: THREE.Material, opacity: number): void {
    let state = this.saved.get(m)
    if (!state) {
      state = { transparent: m.transparent, depthWrite: m.depthWrite, opacity: m.opacity }
      this.saved.set(m, state)
      m.transparent = true
      // Translucent and double-sided (the rig's weapon): one pass, the program the camo warm-up
      // linked (compileCloaked). Left to the frame loop's sweep (60 frames later) three drew it
      // first in two passes, back then front, two programs linked inside the draws (Solitude,
      // every open of the pkg93 and pkg95 soaks: mat_185562f4, the first-person BR, 6 links).
      drawOnce(m)
      m.depthWrite = false
      m.needsUpdate = true
    }
    m.opacity = state.opacity * opacity
  }

  private restore(): void {
    for (const [m, state] of this.saved) {
      m.transparent = state.transparent
      m.depthWrite = state.depthWrite
      m.opacity = state.opacity
      m.needsUpdate = true
    }
    this.saved.clear()
    this.root = null
  }
}
