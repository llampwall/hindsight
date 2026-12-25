// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { ReplayKill } from '../model/killFeedLogic'
import { pagePaintCause } from './freezeWatch3d'
import { namedKind, noteWarmed, paintKindOf, resetWarmedForTests, unwarmedKinds } from './hudPaintKinds'
import { HUD_PAINT_KINDS, hudPaintSamples, sampleImageUrls } from './hudPaintWarm'

afterEach(() => resetWarmedForTests())

/** The kinds that draw the match's own images (or its round ends): skipped when the match has none. */
const SOURCE_KINDS = ['kill-feed-weapon-icon', 'medal-feed-art', 'medal-badge-art', 'lane-medal-art', 'round-break', 'scoreboard', 'ping-feed-row']

beforeEach(() => {
  // jsdom decodes nothing: each decode answers at once.
  HTMLImageElement.prototype.decode = vi.fn(() => Promise.resolve())
})

it('every registered kind builds a sample, named once, and its elements count as warmed', async () => {
  const names = HUD_PAINT_KINDS.map((k) => k.kind)
  expect(new Set(names).size).toBe(names.length)
  const samples = await hudPaintSamples()
  expect(samples.map((s) => s.dataset.it3dPaintKind)).toEqual(names.filter((n) => !SOURCE_KINDS.includes(n)))
  // The real components and classes are what got painted.
  const all = samples.flatMap((s) => [...s.querySelectorAll('*')])
  expect(all.some((e) => e.hasAttribute('data-hud-medal-feed'))).toBe(true)
  expect(all.some((e) => e.classList.contains('bc-scrub-mark'))).toBe(true)
  // The followed player's nameplate, as the real card lays it out, with a made-up name.
  expect(all.find((e) => e.hasAttribute('data-hud-nameplate'))?.getAttribute('data-hud-nameplate')).toBe('Player')
  expect(unwarmedKinds(['button.bc-scrub-mark', 'i.bc-tl-dead', 'div.bc-scrub-ghost', 'div.bc-scrub-rate', 'span.bc-tl-plate-kd', 'i.bc-mark-glyph', 'div.bc-count', 'hud-medal-feed', 'hud-nameplate'])).toEqual([])
})

it('the image kinds draw the film\'s first weapon icon and medal art, and wait for them to decode', async () => {
  const medal = { tMs: 0, xuid: '1', gamertag: 'A', name: 'Double Kill', label: 'Double Kill', description: '', imageUrl: '/static/medals/double.png' }
  const kills = [
    { replayMs: 10, tMs: 10, xuid: '1', victimXuid: '2', victimGamertag: 'B', weaponImageUrl: '', weaponTinted: false, weaponLabel: '', medals: [] },
    { replayMs: 20, tMs: 20, xuid: '1', victimXuid: '2', victimGamertag: 'B', weaponImageUrl: '/static/weapons/br.png', weaponTinted: false, weaponLabel: 'BR', medals: [medal] },
  ] as unknown as ReplayKill[]
  const samples = await hudPaintSamples({ kills })
  const kinds = samples.map((s) => s.dataset.it3dPaintKind)
  for (const k of ['kill-feed-weapon-icon', 'medal-feed-art', 'medal-badge-art', 'lane-medal-art']) expect(kinds).toContain(k)
  const urls = sampleImageUrls(samples)
  expect(urls).toContain('/static/medals/double.png')
  expect(urls.some((u) => u.includes('br'))).toBe(true)
  expect(HTMLImageElement.prototype.decode).toHaveBeenCalled()
  expect(unwarmedKinds(['i.bc-lane-art'])).toEqual([])
})

it('a kind whose sample throws is skipped, the rest still paint', async () => {
  const samples = await hudPaintSamples(undefined, [
    { kind: 'broken', sample: () => { throw new Error('no') } },
    { kind: 'nothing', sample: () => null },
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

it('a bare tag is named by its nearest ancestor with a kind, and counts as warmed under the same ancestor', () => {
  const row = document.createElement('div')
  row.className = 'bc-tl-row'
  const wrap = document.createElement('span')
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  wrap.append(svg)
  row.append(wrap)
  expect(paintKindOf(svg)).toBe('svg<div.bc-tl-row')
  expect(paintKindOf(wrap)).toBe('span<div.bc-tl-row')
  expect(namedKind('svg<div.bc-tl-row')).toBe(true)
  const classed = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  classed.setAttribute('class', 'bc-icon')
  expect(paintKindOf(classed)).toBe('svg.bc-icon')
  expect(unwarmedKinds(['svg<div.bc-tl-row'])).toEqual(['svg<div.bc-tl-row'])
  noteWarmed([row])
  expect(unwarmedKinds(['svg<div.bc-tl-row'])).toEqual([])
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
