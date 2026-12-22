// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import type * as THREE from 'three'

/**
 * withoutMaterials runs `draw` with every object wearing one of `materials` left out of it: three lists no
 * draw for a material that is not `visible`. For things drawn by many objects and few shared materials, it
 * costs a write per material where hiding the objects would need the scene walked. Each material gets its own
 * value back after, if `draw` throws too.
 */
export function withoutMaterials(materials: readonly THREE.Material[], draw: () => void): void {
  const was = materials.map((m) => m.visible)
  for (const m of materials) m.visible = false
  try {
    draw()
  } finally {
    // Backwards: a material listed twice ends on the value it had first.
    for (let i = materials.length - 1; i >= 0; i--) materials[i].visible = was[i]
  }
}
