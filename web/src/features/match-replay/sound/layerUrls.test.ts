// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** layerURLsFor and preloadURLsFor: only the files of the stems a match plays are preloaded, and a
 * layered stem's bare file (never extracted) is never asked for. */
import { expect, it } from 'vitest'

import type { SoundLayer } from './layeredSound'
import { bareURLOf, layerURLsFor, preloadURLsFor, windowStems } from './useReplaySound'

it('the decode window holds the stems (every variant) of the events between its ends only', () => {
  const tl = [
    { ms: 0, stem: 'a' },
    { ms: 1000, stem: 'b', variants: ['b', 'b2'] },
    { ms: 5000, stem: 'c' },
    { ms: 25000, stem: 'd' },
  ]
  expect([...windowStems(tl, 500, 5000)].sort()).toEqual(['b', 'b2', 'c'])
  expect([...windowStems(tl, 6000, 20000)]).toEqual([])
  expect([...windowStems(tl, -5000, 100)]).toEqual(['a'])
})

const layer = (...urls: string[]): SoundLayer => ({ urls, offsetMs: 0, gainDb: 0 })

it('preloads the layers of the stems played, never the rest of the manifest', () => {
  const layers = new Map<string, SoundLayer[]>([
    ['frag_blast', [layer('a1.ogg', 'a2.ogg'), layer('b.ogg')]],
    ['plasma_blast', [layer('p.ogg')]],
    ['rocket_blast', [layer('r.ogg')]],
  ])
  expect(layerURLsFor(layers, ['frag_blast', 'shot_br', 'rocket_blast'])).toEqual(['a1.ogg', 'a2.ogg', 'b.ogg', 'r.ogg'])
  expect(layerURLsFor(layers, [])).toEqual([])
})

// The bare URL map as `soundURLsFor` builds it: every stem of the timeline, layered or not.
const bare = new Map([
  ['frag_blast', '/s/frag_blast.ogg'],
  ['shot_br', '/s/shot_br.ogg'],
  ['flag_steal', '/s/flag_steal.ogg'],
  ['empty_layers', '/s/empty_layers.ogg'],
])
const manifest = new Map<string, SoundLayer[]>([
  ['frag_blast', [layer('f1.ogg', 'f2.ogg'), layer('f3.ogg')]],
  ['flag_steal', [layer('s.ogg')]],
  ['empty_layers', []],
])

it('a layered stem preloads its take files only, never its bare file (which is not extracted)', () => {
  expect(preloadURLsFor(['frag_blast'], bare, manifest)).toEqual(['f1.ogg', 'f2.ogg', 'f3.ogg'])
  expect(bareURLOf('frag_blast', bare, manifest)).toBeUndefined()
})

it('an unlayered stem preloads its bare file, as before', () => {
  expect(preloadURLsFor(['shot_br'], bare, manifest)).toEqual(['/s/shot_br.ogg'])
  expect(preloadURLsFor(['shot_br'], bare, new Map())).toEqual(['/s/shot_br.ogg'])
  expect(bareURLOf('shot_br', bare, manifest)).toBe('/s/shot_br.ogg')
  // An entry with no layers at all counts as unlayered.
  expect(preloadURLsFor(['empty_layers'], bare, manifest)).toEqual(['/s/empty_layers.ogg'])
})

it('a mix of stems yields each kind its own files', () => {
  expect(preloadURLsFor(['shot_br', 'frag_blast', 'flag_steal', 'not_in_track'], bare, manifest)).toEqual([
    '/s/shot_br.ogg',
    'f1.ogg',
    'f2.ogg',
    'f3.ogg',
    's.ogg',
  ])
})

it('nothing is asked for before the layers manifest is known', () => {
  expect(preloadURLsFor(['shot_br', 'frag_blast'], bare, null)).toEqual([])
  expect(bareURLOf('shot_br', bare, null)).toBeUndefined()
})
