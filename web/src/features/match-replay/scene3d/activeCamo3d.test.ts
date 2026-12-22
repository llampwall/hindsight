// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { buildCamo, buildHeldCamo, CAMO_BODY_ORDER, releaseHeldCamo, showCamo, showHeldCamo } from './activeCamo3d'

function spartanWithGun(): { root: THREE.Group; own: THREE.Material; gun: THREE.Group; part: THREE.Mesh; shadow: THREE.Mesh } {
  const own = new THREE.MeshStandardMaterial()
  const root = new THREE.Group()
  root.add(new THREE.Mesh(new THREE.BoxGeometry(), own))
  const gun = new THREE.Group()
  const part = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
  part.renderOrder = 3
  const shadow = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
  shadow.userData.noOutline = true
  gun.add(part, shadow)
  return { root, own, gun, part, shadow }
}

describe('body camo', () => {
  it('shows its overlays and trigger only while the camo runs', () => {
    const { root, own } = spartanWithGun()
    const camo = buildCamo(root, [own])
    const shown = () => [...camo.overlays, camo.trigger].map((o) => o.visible)
    expect(camo.overlays).toHaveLength(1)
    expect(shown()).toEqual([false, false])
    showCamo(camo, 0.4, 1)
    expect(shown()).toEqual([true, true])
    showCamo(camo, 0, 2)
    expect(shown()).toEqual([false, false])
  })
})

describe('held camo', () => {
  it('doubles the held weapon with the carrier material, not its shadow', () => {
    const { root, own, gun, part, shadow } = spartanWithGun()
    const camo = buildCamo(root, [own])
    const held = buildHeldCamo(gun, camo)
    expect(held.overlays).toHaveLength(1)
    expect(held.overlays[0]!.material).toBe(camo.material)
    expect(held.overlays[0]!.parent).toBe(part)
    expect(shadow.children).toHaveLength(0)
    // Hidden until its carrier is under camo: the passes' walks do not enter it.
    expect(held.overlays[0]!.visible).toBe(false)
  })

  it('draws the held parts after the scene copy only when held under camo', () => {
    const { root, own, gun, part } = spartanWithGun()
    const held = buildHeldCamo(gun, buildCamo(root, [own]))
    showHeldCamo(held, true, false)
    expect(part.renderOrder).toBe(3)
    showHeldCamo(held, true, true)
    expect(part.renderOrder).toBe(CAMO_BODY_ORDER)
    expect(held.overlays[0]!.visible).toBe(true)
    // First person: the view's weapon fades with the rig, the overlay does not draw.
    showHeldCamo(held, false, true)
    expect(part.renderOrder).toBe(3)
    expect(held.overlays[0]!.visible).toBe(false)
    releaseHeldCamo(held)
    expect(part.children).toHaveLength(0)
  })
})
