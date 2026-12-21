// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, expect, it } from 'vitest'

import { pagePaintCause } from './freezeWatch3d'
import { namedKind, noteWarmed, paintKindOf, resetWarmedForTests, unwarmedKinds } from './hudPaintKinds'
import { HUD_PAINT_KINDS, hudPaintSamples } from './hudPaintWarm'

afterEach(() => resetWarmedForTests())

it('every registered kind builds a sample, named once, and its elements count as warmed', async () => {
  const names = HUD_PAINT_KINDS.map((k) => k.kind)
  expect(new Set(names).size).toBe(names.length)
  const samples = await hudPaintSamples()
  expect(samples.map((s) => s.dataset.it3dPaintKind)).toEqual(names)
  // The real components and classes are what got painted.
  const all = samples.flatMap((s) => [...s.querySelectorAll('*')])
  expect(all.some((e) => e.hasAttribute('data-hud-medal-feed'))).toBe(true)
  expect(all.some((e) => e.classList.contains('bc-scrub-mark'))).toBe(true)
  expect(unwarmedKinds(['button.bc-scrub-mark', 'i.bc-tl-dead', 'span.bc-tl-plate-kd', 'i.bc-mark-glyph', 'div.bc-count', 'hud-medal-feed'])).toEqual([])
})

it('a kind whose sample throws is skipped, the rest still paint', async () => {
  const samples = await hudPaintSamples([
    { kind: 'broken', sample: () => { throw new Error('no') } },
    { kind: 'ok', sample: () => Object.assign(document.createElement('div'), { className: 'bc-ok' }) },
  ])
  expect(samples.map((s) => s.dataset.it3dPaintKind)).toEqual(['ok'])
  expect(unwarmedKinds(['div.bc-ok'])).toEqual([])
})

it('paintKindOf prefers a data-hud attribute, then tag.firstClass, then the bare tag', () => {
  const d = document.createElement('div')
  expect(paintKindOf(d)).toBe('div')
  d.className = 'bc-tl-row extra'
  expect(paintKindOf(d)).toBe('div.bc-tl-row')
  d.setAttribute('data-hud-medal-item', 'killed')
  expect(paintKindOf(d)).toBe('hud-medal-item')
  expect(paintKindOf(document.createElementNS('http://www.w3.org/2000/svg', 'svg'))).toBe('svg')
  expect(namedKind('div')).toBe(false)
  expect(namedKind('div.bc-count')).toBe(true)
})

it('unwarmed names only the named kinds no sample painted, once each', () => {
  const warm = document.createElement('div')
  warm.innerHTML = '<i class="bc-tl-dead"></i>'
  noteWarmed([warm])
  expect(unwarmedKinds(['div', 'i.bc-tl-dead', 'div.bc-unpainted', 'div.bc-unpainted', 'span'])).toEqual(['div.bc-unpainted'])
})

it('the page paint cause names the unwarmed kinds', () => {
  expect(pagePaintCause(3, 'div', ['div.bc-unpainted'])).toBe('page paint: 3 new elements (div) · unwarmed: div.bc-unpainted')
  expect(pagePaintCause(1, 'span', [])).toBe('page paint: 1 new element (span)')
})
