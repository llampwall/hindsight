// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, expect, it } from 'vitest'

import { makeMark } from '../scene3d/teamMarks3d'
import { LABEL_KIND, markLabelKind, noteWarmed, paintKindOf, resetWarmedForTests, unwarmedKinds } from './hudPaintKinds'

afterEach(() => resetWarmedForTests())

it('each world label kind has its own name, never the host\'s div<div.absolute', () => {
  const host = document.createElement('div')
  host.className = 'absolute inset-0'
  const layer = document.createElement('div')
  host.append(layer)
  const names = (Object.keys(LABEL_KIND) as (keyof typeof LABEL_KIND)[]).map((k) => {
    const root = markLabelKind(document.createElement('div'), k)
    layer.append(root)
    return paintKindOf(root)
  })
  expect(names).toEqual(['hud-navpoint', 'hud-ping', 'hud-team-mark', 'hud-pad-navpoint'])
  expect(names).not.toContain('div<div.absolute')
})

it('a team mark\'s root is named by its kind, and a sample of the same kind warms it', () => {
  const mark = makeMark(new THREE.Scene(), '#fff')
  const root = mark.obj.element
  expect(paintKindOf(root)).toBe('hud-team-mark')
  expect(paintKindOf(mark.shape)).toBe('div<hud-team-mark')
  expect(unwarmedKinds(['hud-team-mark'])).toEqual(['hud-team-mark'])
  noteWarmed([markLabelKind(document.createElement('div'), 'teamMark')])
  expect(unwarmedKinds(['hud-team-mark'])).toEqual([])
})
