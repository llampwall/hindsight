// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { expect, test } from 'vitest'

import { withoutMaterials } from './hiddenMaterials3d'

test('the materials are off during the draw only, each given its own value back', () => {
  const shown = new THREE.MeshBasicMaterial()
  const off = new THREE.MeshBasicMaterial({ visible: false })
  const other = new THREE.MeshBasicMaterial()
  let during: boolean[] = []
  withoutMaterials([shown, off, shown], () => { during = [shown.visible, off.visible, other.visible] })
  expect(during).toEqual([false, false, true])
  expect([shown.visible, off.visible]).toEqual([true, false])
})

test('a draw that throws leaves nothing hidden', () => {
  const m = new THREE.MeshBasicMaterial()
  expect(() => withoutMaterials([m], () => { throw new Error('draw') })).toThrow('draw')
  expect(m.visible).toBe(true)
})
