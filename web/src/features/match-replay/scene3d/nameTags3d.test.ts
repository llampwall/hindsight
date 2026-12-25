// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { describe, expect, it } from 'vitest'

import { TAG_HEIGHT } from './body3d'
import { NAME_TAG_FULL_U, NAME_TAG_RANGE_U, nameTagOpacity, ownTagHidden, placeTag, TAG_HEAD_CLAMP, tagDropOf } from './nameTags3d'

describe('ownTagHidden — the followed player has no own tag in first or third person', () => {
  it('hidden in 3D first person and third person, kept in free and top view', () => {
    expect(ownTagHidden('a', 'a', 'fp', '3d')).toBe(true)
    expect(ownTagHidden('a', 'a', 'tp', '3d')).toBe(true)
    expect(ownTagHidden('a', 'a', 'free', '3d')).toBe(false)
    expect(ownTagHidden('a', 'a', 'fp', 'top')).toBe(false)
    expect(ownTagHidden('a', 'a', 'tp', 'top')).toBe(false)
  })

  it('only the followed player is hidden, never another', () => {
    expect(ownTagHidden('b', 'a', 'fp', '3d')).toBe(false)
    expect(ownTagHidden('b', 'a', 'tp', '3d')).toBe(false)
  })
})

describe('nameTagOpacity — player tags by distance', () => {
  it('full within range, zero beyond the limit', () => {
    expect(nameTagOpacity(0, false)).toBe(1)
    expect(nameTagOpacity(NAME_TAG_FULL_U, false)).toBe(1)
    expect(nameTagOpacity(NAME_TAG_RANGE_U, false)).toBe(0)
    expect(nameTagOpacity(NAME_TAG_RANGE_U * 3, false)).toBe(0)
    expect(nameTagOpacity(Number.NaN, false)).toBe(0)
  })

  it('fades out with no jump between the two bounds', () => {
    const mid = (NAME_TAG_FULL_U + NAME_TAG_RANGE_U) / 2
    expect(nameTagOpacity(mid, false)).toBeCloseTo(0.5, 6)
    let previous = 1
    for (let d = NAME_TAG_FULL_U; d <= NAME_TAG_RANGE_U; d += 0.05) {
      const o = nameTagOpacity(d, false)
      expect(o).toBeLessThanOrEqual(previous)
      expect(previous - o).toBeLessThan(0.05)
      previous = o
    }
    // At both bounds, the curve arrives flat: no jump entering the fade, nor leaving it.
    expect(1 - nameTagOpacity(NAME_TAG_FULL_U + 0.01, false)).toBeLessThan(1e-3)
    expect(nameTagOpacity(NAME_TAG_RANGE_U - 0.01, false)).toBeLessThan(1e-3)
  })

  it('the followed player and the "all names" aid are named at any distance', () => {
    expect(nameTagOpacity(NAME_TAG_RANGE_U * 10, true)).toBe(1)
  })
})

describe('tagDropOf — the game lowers a tag to the head marker + 0.125', () => {
  it('no drop while the head is high enough, the shortfall below that', () => {
    expect(tagDropOf(0.73, 0.65)).toBe(0)
    expect(tagDropOf(0.73, 0.73 - TAG_HEAD_CLAMP)).toBeCloseTo(0, 6)
    expect(tagDropOf(0.73, 0.4)).toBeCloseTo(0.205, 6)
  })

  it('no drop without a drawn marker', () => {
    expect(tagDropOf(null, 0.4)).toBe(0)
    expect(tagDropOf(0.73, null)).toBe(0)
  })
})

describe('placeTag — placement and visibility of the tag', () => {
  const tagAt = () => new CSS2DObject(document.createElement('div'))
  const feet = new THREE.Vector3(0, 0, 0)

  it('places above the feet, fully opaque and with no written opacity within range', () => {
    const tag = tagAt()
    placeTag(tag, feet, new THREE.Vector3(0, TAG_HEIGHT, 2), false)
    expect(tag.position.y).toBe(TAG_HEIGHT)
    expect(tag.visible).toBe(true)
    expect(tag.element.style.opacity).toBe('')
  })

  it('comes down by the drop of a lowered head', () => {
    const tag = tagAt()
    placeTag(tag, feet, new THREE.Vector3(0, TAG_HEIGHT, 2), false, 0.2)
    expect(tag.position.y).toBeCloseTo(TAG_HEIGHT - 0.2, 6)
  })

  it('fades in the transition, hides beyond it, returns full when getting closer', () => {
    const tag = tagAt()
    const mid = (NAME_TAG_FULL_U + NAME_TAG_RANGE_U) / 2
    placeTag(tag, feet, new THREE.Vector3(0, TAG_HEIGHT, mid), false)
    expect(tag.visible).toBe(true)
    expect(tag.element.style.opacity).toBe('0.5')
    placeTag(tag, feet, new THREE.Vector3(0, TAG_HEIGHT, NAME_TAG_RANGE_U + 1), false)
    expect(tag.visible).toBe(false)
    placeTag(tag, feet, new THREE.Vector3(0, TAG_HEIGHT, 1), false)
    expect(tag.visible).toBe(true)
    expect(tag.element.style.opacity).toBe('')
  })

  it('hidden when opacity to the hundredth drops to zero (never left transparent)', () => {
    const tag = tagAt()
    placeTag(tag, feet, new THREE.Vector3(0, TAG_HEIGHT, NAME_TAG_RANGE_U - 0.05), false)
    expect(tag.visible).toBe(false)
  })

  it('with no camera (yourself in first person), hidden even up close', () => {
    const tag = tagAt()
    placeTag(tag, feet, null, true)
    expect(tag.visible).toBe(false)
  })
})
