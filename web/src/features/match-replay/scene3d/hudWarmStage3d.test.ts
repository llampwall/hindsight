// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { expect, it } from 'vitest'

import { mountHudWarmStage } from './hudWarmStage3d'

it('mountHudWarmStage lays the samples out on a view-sized stage under the pre-game page, and takes it down', () => {
  const samples = [document.createElement('div'), document.createElement('div'), document.createElement('div')]
  const release = mountHudWarmStage(samples)
  const stage = document.querySelector<HTMLElement>('[data-it3d-hud-warm]')
  expect(stage).not.toBeNull()
  expect(stage!.style.position).toBe('fixed')
  expect(stage!.style.zIndex).toBe('49') // just under .bc-over (50), over the viewer
  expect(stage!.style.pointerEvents).toBe('none')
  expect(samples.every((s) => stage!.contains(s))).toBe(true)
  expect(new Set(samples.map((s) => (s.parentElement as HTMLElement).style.left + (s.parentElement as HTMLElement).style.top)).size).toBe(3)
  release()
  expect(document.querySelector('[data-it3d-hud-warm]')).toBeNull()
})

it('mountHudWarmStage with nothing to show mounts nothing', () => {
  mountHudWarmStage([])()
  expect(document.querySelector('[data-it3d-hud-warm]')).toBeNull()
})
