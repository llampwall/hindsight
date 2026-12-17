// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { FloatAttributes, floatGeometry } from './webgpuLab'

describe('floatGeometry', () => {
  it('converts a shared vertex buffer once and keeps each surface its own index and range', () => {
    const position = new THREE.BufferAttribute(new Int16Array([0, 0, 0, 32767, 0, 0, 0, 32767, 0]), 3, true)
    const a = new THREE.BufferGeometry().setAttribute('position', position).setIndex([0, 1, 2])
    const b = new THREE.BufferGeometry().setAttribute('position', position).setIndex([2, 1, 0])
    b.setDrawRange(0, 3)
    const floats = new FloatAttributes()
    const fa = floatGeometry(a, floats)
    const fb = floatGeometry(b, floats)
    expect(fa.getAttribute('position')).toBe(fb.getAttribute('position'))
    expect(floats.bytes).toBe(9 * 4)
    expect(fa.getAttribute('position').getX(1)).toBeCloseTo(1)
    expect(fb.index).toBe(b.index)
    expect(fb.drawRange.count).toBe(3)
  })

  it('uses a plain float32 attribute as it is', () => {
    const position = new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)
    const floats = new FloatAttributes()
    const out = floatGeometry(new THREE.BufferGeometry().setAttribute('position', position), floats)
    expect(out.getAttribute('position')).toBe(position)
    expect(floats.bytes).toBe(0)
  })
})
