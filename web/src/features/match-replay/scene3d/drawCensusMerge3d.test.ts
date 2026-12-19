// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { aggregateMerge, mergeKeyOf, textureLayout, type MergeDrawRecord } from './drawCensus3d'
import { plainCandidate, plainRejection } from './plainBatch3d'

function tex(w: number, h: number): THREE.Texture {
  const t = new THREE.DataTexture(new Uint8Array(w * h * 4), w, h)
  return t
}

describe('mergeKeyOf', () => {
  it('matches two draws that differ only in values, and splits on a map layout or render state', () => {
    const g = new THREE.BoxGeometry()
    const a = new THREE.MeshStandardMaterial({ map: tex(4, 4), color: 0xff0000 })
    const b = new THREE.MeshStandardMaterial({ map: tex(4, 4), color: 0x00ff00, roughness: 0.2 })
    const c = new THREE.MeshStandardMaterial({ map: tex(8, 8) })
    const d = new THREE.MeshStandardMaterial({ map: tex(4, 4), transparent: true })
    const mesh = new THREE.Mesh(g, a)
    const key = (m: THREE.Material) => mergeKeyOf('scene', '7', mesh, m, g)
    expect(key(a)).toBe(key(b))
    expect(key(a)).not.toBe(key(c))
    expect(key(a)).not.toBe(key(d))
    expect(mergeKeyOf('afterAo', '7', mesh, a, g)).not.toBe(key(a))
  })

  it('reads a texture layout without its content', () => {
    expect(textureLayout(null)).toBe('')
    expect(textureLayout(tex(4, 2))).toContain(':4x2:')
  })
})

describe('aggregateMerge', () => {
  it('groups by key and orders the groups by their draws\' time', () => {
    const r = (key: string, ms: number, material: string, plain = 'candidate'): MergeDrawRecord => ({ pass: 'scene', key: `scene|MeshStandardMaterial|${key}`, material, object: material, name: material, triangles: 10, ms, plain })
    const rows = aggregateMerge([r('a', 0.1, 'm1', 'normal map'), r('a', 0.2, 'm2', 'normal map'), r('b', 0.5, 'm3')])
    expect(rows.map((x) => x.draws)).toEqual([1, 2])
    expect(rows[1].materials).toBe(2)
    expect(rows[1].ms).toBeCloseTo(0.3)
    expect(rows[1].plain).toEqual([{ reason: 'normal map', draws: 2 }])
    expect(rows[0].materialType).toBe('MeshStandardMaterial')
  })
})

describe('plainRejection', () => {
  it('is null exactly for a plain candidate and names the first failing test otherwise', () => {
    const g = new THREE.BoxGeometry()
    const plain = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: tex(4, 4), emissiveMap: tex(4, 4) }))
    expect(plainRejection(plain) === null).toBe(plainCandidate(plain))
    const noMap = new THREE.Mesh(g, new THREE.MeshStandardMaterial())
    expect(plainRejection(noMap)).toBe('no color map')
    expect(plainCandidate(noMap)).toBe(false)
    const see = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: tex(4, 4), emissiveMap: tex(4, 4), transparent: true }))
    expect(plainRejection(see)).toBe('transparent')
    expect(plainRejection(new THREE.Mesh(g, new THREE.MeshBasicMaterial()))).toBe('not MeshStandardMaterial')
  })
})
