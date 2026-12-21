// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, expect, it } from 'vitest'

import { LabelRenderer, warmLabels } from '../scene3d/labelRenderer3d'
import { ObjectiveNavpoints3dLayer } from '../scene3d/objectiveNavpoints3d'
import { PadNavpoints3dLayer } from '../scene3d/padNavpointMarkers3d'
import { PingMarkers3dLayer } from '../scene3d/pingMarkers3d'
import { makeMark, markSample, setMark, TEAM_MARK_KINDS } from '../scene3d/teamMarks3d'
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

it('every LABEL_KIND has a warm sample: each layer that builds one hands its looks to the warm-up', () => {
  const samplers: Record<keyof typeof LABEL_KIND, boolean> = {
    navpoint: typeof ObjectiveNavpoints3dLayer.prototype.hudWarmSamples === 'function',
    ping: typeof PingMarkers3dLayer.prototype.hudWarmSamples === 'function',
    teamMark: TEAM_MARK_KINDS.every((k) => paintKindOf(markSample(k, '#fff')) === 'hud-team-mark'),
    padNavpoint: typeof PadNavpoints3dLayer.prototype.hudWarmSamples === 'function',
  }
  expect(Object.keys(samplers).sort()).toEqual(Object.keys(LABEL_KIND).sort())
  for (const [k, ok] of Object.entries(samplers)) expect(ok, k).toBe(true)
})

it('the team mark samples are the real marks: same root, shape and drawn art', () => {
  const live = makeMark(new THREE.Scene(), '#fff')
  setMark(live, 'dead', new THREE.Vector3())
  const sample = markSample('dead', '#fff')
  expect(sample.innerHTML).toBe(live.obj.element.innerHTML)
  expect(sample.hasAttribute(LABEL_KIND.teamMark)).toBe(true)
})

it('warm samples sit in the real label layer as a shown label does: absolute, a 2D translate, a z-index', () => {
  const r = new LabelRenderer()
  r.setSize(800, 450)
  const samples = [markSample('engaged', '#f00'), markSample('dead', '#f00')]
  const release = warmLabels(r, samples)
  for (const s of samples) {
    expect(s.parentElement).toBe(r.domElement)
    expect(s.style.position).toBe('absolute')
    expect(s.style.transform).toMatch(/^translate\(-50%,\s?-50%\)\s?translate\([\d.]+px,\s?[\d.]+px\)$/)
    expect(Number(s.style.zIndex)).toBeGreaterThan(0)
  }
  release()
  expect(r.domElement.children.length).toBe(0)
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
