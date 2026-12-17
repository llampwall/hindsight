// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { FloatAttributes, floatGeometry, webgpuDrawable, withTimeout } from './webgpuLab'

describe('webgpuDrawable', () => {
  it('drops BC7 (r170 WebGPU has no format for it) and keeps DXT and plain textures', () => {
    const bc7 = new THREE.CompressedTexture([], 4, 4, THREE.RGBA_BPTC_Format)
    const dxt = new THREE.CompressedTexture([], 4, 4, THREE.RGBA_S3TC_DXT5_Format)
    expect(webgpuDrawable(bc7)).toBe(false)
    expect(webgpuDrawable(dxt)).toBe(true)
    expect(webgpuDrawable(new THREE.Texture())).toBe(true)
  })
})

describe('withTimeout', () => {
  it('rejects with the label when the wait runs out', async () => {
    await expect(withTimeout(new Promise(() => {}), 5, 'compileAsync')).rejects.toThrow('compileAsync')
  })
})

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

  it('widens a uint8 index to uint16 once', () => {
    const position = new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)
    const index = new THREE.BufferAttribute(new Uint8Array([0, 1, 2]), 1)
    const floats = new FloatAttributes()
    const a = floatGeometry(new THREE.BufferGeometry().setAttribute('position', position).setIndex(index), floats)
    const b = floatGeometry(new THREE.BufferGeometry().setAttribute('position', position).setIndex(index), floats)
    expect(a.index?.array).toBeInstanceOf(Uint16Array)
    expect(a.index).toBe(b.index)
  })

  it('uses a plain float32 attribute as it is', () => {
    const position = new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)
    const floats = new FloatAttributes()
    const out = floatGeometry(new THREE.BufferGeometry().setAttribute('position', position), floats)
    expect(out.getAttribute('position')).toBe(position)
    expect(floats.bytes).toBe(0)
  })
})
