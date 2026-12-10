// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * reloadManifest.test.ts — the manifest's shape, the weapon tag of a film id, and the library the
 * track plays from it.
 */
import { describe, expect, it, vi } from 'vitest'

import {
  reloadManifestUrl,
  loadReloadManifest,
  parseReloadManifest,
  reloadLibrary,
  takeFilesOf,
  ventLibrary,
  weaponTagOf,
  type ReloadManifest,
} from './reloadManifest'

/** The Stalker's vent: an enter whoosh, a silent loop, an exit whoosh (the installed game's shape). */
const STALKER_VENT = {
  enter: {
    animation: 'combat:pistol:stalker:vent_enter',
    durationMs: 700,
    sounds: [{ atMs: 0, takes: [{ file: 'reload_00000010.ogg', durationMs: 400, gainDb: -2, busDb: -5 }, { file: 'reload_00000011.ogg', durationMs: 410, gainDb: -2, busDb: -5 }] }],
  },
  loop: { animation: 'combat:pistol:stalker:vent_loop', durationMs: 500, sounds: [] },
  exit: {
    animation: 'combat:pistol:stalker:vent_exit',
    durationMs: 400,
    sounds: [{ atMs: 50, takes: [{ file: 'reload_00000012.ogg', durationMs: 300 }] }],
  },
} as const

const MANIFEST: ReloadManifest = {
  version: 2,
  weapons: {
    '2b1824d5': {
      combat: {
        animation: 'combat:rifle:br:reload_1',
        durationMs: 1933,
        sounds: [
          { atMs: 0, takes: [{ file: 'reload_00000001.ogg', durationMs: 300, gainDb: -4, busDb: -5 }, { file: 'reload_00000002.ogg', durationMs: 310, gainDb: -4, busDb: -5 }] },
          { atMs: 333, takes: [{ file: 'reload_00000003.ogg', durationMs: 200, gainDb: -7, busDb: -6 }] },
        ],
      },
      crouch: {
        animation: 'crouch:rifle:br:reload_1',
        durationMs: 1967,
        sounds: [{ atMs: 0, takes: [{ file: 'reload_00000001.ogg', durationMs: 300 }] }],
      },
    },
    '0a1992bc': { combat: { animation: 'combat:rifle:sr:reload_1', durationMs: 2167, sounds: [{ atMs: 0, takes: [{ file: 'reload_00000009.ogg', durationMs: 300 }] }] } },
  },
  vents: {
    daf193c7: { combat: STALKER_VENT },
  },
}

describe('weaponTagOf', () => {
  it('reads the tag of a film weapon id, 64-bit or tag alone, nothing else', () => {
    expect(weaponTagOf('0x2B1824D542C9679F')).toBe('2b1824d5')
    expect(weaponTagOf('0x2B1824D5')).toBe('2b1824d5')
    expect(weaponTagOf('0x2B1824D542')).toBeNull()
    expect(weaponTagOf('hinf_br75')).toBeNull()
  })
})

describe('parseReloadManifest', () => {
  it('accepts the manifest the build writes, refuses anything else', () => {
    expect(parseReloadManifest(MANIFEST)).toEqual(MANIFEST)
    expect(parseReloadManifest({ ...MANIFEST, version: 1 })).toBeNull()
    expect(parseReloadManifest({ version: 2 })).toBeNull()
    expect(parseReloadManifest({ version: 2, weapons: { x: { combat: { sounds: [] } } } })).toBeNull()
    expect(parseReloadManifest('nope')).toBeNull()
  })

  it('reads a silent clip written with null sounds as the empty list, the rest of the manifest kept', () => {
    // The v2 manifests the server wrote (2026-11-16) carry the silent vent loops as "sounds": null;
    // refusing them refused the whole manifest and silenced every reload, the Heatwave's among them.
    const written = JSON.parse(JSON.stringify(MANIFEST).replace('"sounds":[]', '"sounds":null')) as unknown
    expect(JSON.stringify(written)).toContain('"sounds":null')
    const m = parseReloadManifest(written)
    expect(m).toEqual(MANIFEST)
    expect(m?.vents?.daf193c7.combat?.loop.sounds).toEqual([])
    expect(reloadLibrary(m!, ['2b1824d5']).get('2b1824d5')?.combat?.sounds).toHaveLength(2)
  })

  it('refuses a vent that is not three clips', () => {
    const bad = { ...MANIFEST, vents: { daf193c7: { combat: { ...STALKER_VENT, loop: { durationMs: 500 } } } } }
    expect(parseReloadManifest(bad)).toBeNull()
    // A vent entry with no stances is valid: the weapon simply plays nothing.
    expect(parseReloadManifest({ ...MANIFEST, vents: { daf193c7: {} } })).not.toBeNull()
  })

  it('a 404 or a failed fetch reads as nothing extracted', async () => {
    const notFound = vi.fn(async () => new Response('', { status: 404 }))
    expect(await loadReloadManifest(notFound as unknown as typeof fetch)).toBeNull()
    expect(notFound).toHaveBeenCalledWith(reloadManifestUrl())
    const ok = vi.fn(async () => new Response(JSON.stringify(MANIFEST)))
    expect(await loadReloadManifest(ok as unknown as typeof fetch)).toEqual(MANIFEST)
    expect(await loadReloadManifest(async () => { throw new Error('offline') })).toBeNull()
  })
})

describe('reloadLibrary', () => {
  it('keeps the match weapons only, each sound with its stems at the game level', () => {
    expect(takeFilesOf(MANIFEST, ['2b1824d5'])).toEqual(['reload_00000001.ogg', 'reload_00000002.ogg', 'reload_00000003.ogg'])
    const lib = reloadLibrary(MANIFEST, ['2b1824d5', 'ffffffff'])
    expect([...lib.keys()]).toEqual(['2b1824d5'])
    const combat = lib.get('2b1824d5')?.combat
    expect(combat?.durationMs).toBe(1933)
    // The authored volume, plus the bus path's difference from the chain the master threshold assumes (-5).
    expect(combat?.sounds).toEqual([
      { atMs: 0, stems: ['reload_00000001', 'reload_00000002'], gainDb: -4 },
      { atMs: 333, stems: ['reload_00000003'], gainDb: -8 },
    ])
    expect(lib.get('2b1824d5')?.crouch?.sounds).toHaveLength(1)
  })

  it('a sound whose chain uses the game aux sends keeps its reverbDb (version 9); one without is dry', () => {
    const m: ReloadManifest = {
      ...MANIFEST,
      weapons: { '2b1824d5': { combat: { animation: 'combat:rifle:br:reload_1', durationMs: 1933, sounds: [
        { atMs: 0, takes: [{ file: 'reload_00000001.ogg', durationMs: 300, gainDb: -4, busDb: -5, reverbDb: 21 }] },
        { atMs: 333, takes: [{ file: 'reload_00000003.ogg', durationMs: 200, gainDb: -7, busDb: -6 }] },
      ] } } },
    }
    const sounds = reloadLibrary(m, ['2b1824d5']).get('2b1824d5')?.combat?.sounds
    expect(sounds?.[0].reverbDb).toBe(21)
    expect(sounds && 'reverbDb' in sounds[1]).toBe(false)
  })

  it('a take from a manifest without levels plays at the file level', () => {
    const lib = reloadLibrary(MANIFEST, ['0a1992bc'])
    expect(lib.get('0a1992bc')?.combat).toMatchObject({ sounds: [{ atMs: 0, stems: ['reload_00000009'], gainDb: 0 }] })
  })
})

describe('ventLibrary', () => {
  it('keeps the match heat weapons only, each phase with its stems at the game level', () => {
    expect(takeFilesOf(MANIFEST, ['daf193c7'])).toEqual(['reload_00000010.ogg', 'reload_00000011.ogg', 'reload_00000012.ogg'])
    const lib = ventLibrary(MANIFEST, ['daf193c7', '2b1824d5'])
    expect([...lib.keys()]).toEqual(['daf193c7'])
    const combat = lib.get('daf193c7')?.combat
    expect(combat?.enter.durationMs).toBe(700)
    expect(combat?.enter.sounds).toEqual([{ atMs: 0, stems: ['reload_00000010', 'reload_00000011'], gainDb: -2 }])
    expect(combat?.loop.durationMs).toBe(500)
    expect(combat?.loop.sounds).toEqual([])
    expect(combat?.exit.sounds).toEqual([{ atMs: 50, stems: ['reload_00000012'], gainDb: 0 }])
  })
})
