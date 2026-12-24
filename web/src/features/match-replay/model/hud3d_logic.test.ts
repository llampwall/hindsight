// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** hud3d_logic.test.ts — HUD 3D: ammo, kill feed, score banner, and reticle logic. */
import { describe, expect, it } from 'vitest'
import { COMBO_SCORE_MS, KILL_POPUP_SECONDS, NAME_TAG_HOLD_MS, comboScoreAt, NAME_TAG_TOTAL_MS, allyOnLeft, nameTagOpacity, hudClock, roundClockMsAt, readHud, readKillFeed, readKillPopups, readScoreHud, impactMark, prepareHud, exportHudEm, hudEmPx, HUD_EM_CSS, HUD_CORNER, HUD_CORNER_UNITS_PER_EM, WEAPON_SLOT_ICON, awayWeaponLayout, weaponArtSize, ABILITY_SLOT, cornerEm, grenadeMarkersFrom, grenadeHudFrom } from './hud3d_logic'
import type { ReplayRoundClockReady } from '@/lib/replay/replayNormalize'
import { handChangeAt, weaponAway, weaponInHand } from './weaponInHand'
import { testReplayDoc } from '../test/testDoc'
import { buildExportPlan } from '../export/replayExportPlan'
import { frameToMs } from '@/lib/replay/replayLogic'

describe('HUD em (the live HUD font size, the export corner\'s unit)', () => {
  it('keeps the live HUD\'s CSS rule unchanged', () => {
    expect(HUD_EM_CSS).toBe('clamp(19px, calc(7.7px + 2.87cqh), 39px)')
  })
  it('a 1080-row frame from a 1080 CSS px view has the live em; other heights keep its share', () => {
    expect(exportHudEm(1080, 1080)).toBeCloseTo(hudEmPx(1080), 9)
    expect(hudEmPx(1080)).toBeCloseTo(7.7 + 1080 * 0.0287, 9)
    // A 2160-row frame from a 1080 view: twice the em (the frame's own clamp gave 39 px).
    expect(exportHudEm(2160, 1080)).toBeCloseTo(2 * hudEmPx(1080), 9)
    // Clamped live em at a tall view, at the same share of the frame.
    expect(exportHudEm(1080, 1440) / 1080).toBeCloseTo(39 / 1440, 9)
    // Small view: the 19 px floor.
    expect(hudEmPx(300)).toBe(19)
  })
})

describe('HUD 3D display', () => {
  it('computes impact flash from elapsed time, independent of playback direction', () => {
    expect(impactMark(-1, 150)).toBe(0)
    expect(impactMark(0, 150)).toBe(1)
    expect(impactMark(75, 150)).toBe(0.5)
    expect(impactMark(150, 150)).toBe(0)
  })

  it('the HUD clock counts down from the time limit, or shows elapsed time without one', () => {
    expect(hudClock(null, 32_000)).toBe(32_000)
    expect(hudClock(720_000, 32_000)).toBe(688_000)
    expect(hudClock(720_000, 720_000)).toBe(0)
    expect(hudClock(720_000, 800_000)).toBe(0)
    expect(hudClock(720_000, 0)).toBe(720_000)
  })

  it('shows nothing when the player is absent', () => {
    expect(readHud(prepareHud(testReplayDoc(), 'absent', []), 0, 'en')).toBeNull()
  })

  it('tracks slot impacts and inventory readings in both playback directions', () => {
    const doc = testReplayDoc({
      frameIntervalMs: 100,
      tracks: [{ slot: 512, xuid: 'A', team: -1, startFrame: 0, endFrame: 100, points: [{ t: 0, x: 0, y: 0, sh: 1 }, { t: 10, x: 0, y: 0, sh: 0.4 }, { t: 100, x: 0, y: 0 }] }],
      inventory: [{ t: 0, slot: 512, d: 0, am: [{ mag: 13, res: 42 }], g: [2] }],
      loadouts: [{ t: 0, slot: 512, w: ['arme'] }],
      damages: [{ t: 10, slot: 99, by: 512 }, { t: 11, slot: 512, by: 99 }],
    })
    const source = prepareHud(doc, 'A', [])
    expect(readHud(source, 10, 'en')).toMatchObject({ shield: 0.4, hit: 1, ammo: { mag: 13, res: 42 } })
    expect(readHud(source, 12, 'en')?.hit).toBe(0)
    expect(readHud(source, 9, 'en')?.hit).toBe(0)
    expect(readHud(source, 10, 'en')?.hit).toBe(1)
    expect(readHud(source, 101, 'en')).toBeNull()
  })

  it('follows the magazine per-shot on ammoReads and keeps the reserve from the inventory reading', () => {
    const doc = testReplayDoc({
      frameIntervalMs: 100,
      tracks: [{ slot: 512, xuid: 'A', team: -1, startFrame: 0, endFrame: 100, points: [{ t: 0, x: 0, y: 0 }, { t: 100, x: 0, y: 0 }] }],
      inventory: [{ t: 0, slot: 512, d: 0, am: [{ mag: 13, res: 42 }], g: [2] }],
      loadouts: [{ t: 0, slot: 512, w: ['arme'] }],
      ammoReads: [
        { t: 0, ms: 0, slot: 512, w: 0, mag: 13, res: 42, src: 'kf' },
        { t: 2, ms: 250, slot: 512, w: 0, mag: 12, src: 'delta' },
        { t: 2, ms: 260, slot: 512, w: 1, mag: 3, src: 'kf' },
        { t: 5, ms: 500, slot: 512, w: 0, mag: 11, src: 'delta' },
      ],
    })
    const source = prepareHud(doc, 'A', [])
    expect(readHud(source, 2, 'en')?.ammo).toMatchObject({ mag: 13, res: 42 })
    expect(readHud(source, 3, 'en')?.ammo).toMatchObject({ mag: 12, res: 42 })
    expect(readHud(source, 5, 'en')?.ammo).toMatchObject({ mag: 11, res: 42 })
    expect(readHud(source, 3, 'en')?.ammo).toMatchObject({ mag: 12, res: 42 })
  })

  it("follows the weapon whose magazine moves when the inventory keyframe predates the switch", () => {
    const doc = testReplayDoc({
      frameIntervalMs: 100,
      tracks: [{ slot: 512, xuid: 'A', team: -1, startFrame: 0, endFrame: 100, points: [{ t: 0, x: 0, y: 0 }, { t: 100, x: 0, y: 0 }] }],
      inventory: [{ t: 0, slot: 512, d: 0, am: [{ mag: 13, res: 42 }, { mag: 8, res: 20 }], g: [2] }],
      loadouts: [{ t: 0, slot: 512, w: ['arme', 'autre'] }],
      ammoReads: [
        { t: 3, ms: 300, slot: 512, w: 1, mag: 7, src: 'delta' },
        { t: 4, ms: 400, slot: 512, w: 1, mag: 6, src: 'delta' },
      ],
    })
    const source = prepareHud(doc, 'A', [])
    expect(readHud(source, 2, 'en')?.ammo).toMatchObject({ mag: 13, res: 42 })
    expect(readHud(source, 3, 'en')?.ammo).toMatchObject({ mag: 7, res: 20 })
    expect(readHud(source, 4, 'en')?.ammo).toMatchObject({ mag: 6, res: 20 })
  })

  // f5454b2a (Streets): R One Oh 7 respawns at frame 2376 with the 0x6ACDC44D and no read of his
  // ammo until his first shot at 2668 (~10 s); the HUD showed no count. Other lives of the film
  // read the same weapon by keyframe before firing: 15 | 45.
  describe('a fresh spawn before any read of its ammo', () => {
    const spawnDoc = (extra: Parameters<typeof testReplayDoc>[0] = {}) => testReplayDoc({
      frameIntervalMs: 33,
      tracks: [
        { slot: 520, xuid: 'B', team: 0, startFrame: 100, endFrame: 400, points: [{ t: 100, x: 0, y: 0 }, { t: 400, x: 0, y: 0 }] },
        { slot: 530, xuid: 'A', team: 1, startFrame: 2376, endFrame: 2732, points: [{ t: 2376, x: 0, y: 0 }, { t: 2732, x: 0, y: 0 }] },
      ],
      loadouts: [
        { t: 100, slot: 520, w: ['0x6ACDC44D'], src: 'birth', k: [0] },
        { t: 200, slot: 520, w: ['0x6ACDC44D'] },
        { t: 2376, slot: 530, w: ['0x6ACDC44D'], src: 'birth', k: [0] },
      ],
      // Life 520 is read at 200, before its first shot (300): its spawn state.
      inventory: [{ t: 200, slot: 520, d: 0, am: [{ mag: 15, res: 45 }, { res: 0 }], g: [2] }],
      shots: [{ t: 300, slot: 520, x: 0, y: 0, w: '0x6ACDC44D42C9679F' }, { t: 2668, o: 4, slot: 530, x: 0, y: 0, w: '0x6ACDC44D42C9679F' }],
      ammoReads: [
        { t: 200, ms: 6600, slot: 520, w: 0, mag: 15, res: 45, src: 'kf' },
        { t: 300, ms: 9900, slot: 520, w: 0, mag: 14, src: 'delta' },
        { t: 2668, ms: 88048, slot: 530, w: 0, mag: 14, src: 'delta' },
      ],
      ...extra,
    })

    it('shows the spawn ammo the film reads for that weapon from the spawn to the first read', () => {
      const source = prepareHud(spawnDoc(), 'A', [])
      expect(readHud(source, 2376, 'en')?.ammo).toMatchObject({ mag: 15, res: 45 })
      expect(readHud(source, 2500, 'en')?.ammo).toMatchObject({ mag: 15, res: 45 })
      expect(readHud(source, 2669, 'en')?.ammo?.mag).toBe(14)
    })

    it('stops at the first shot of the life, and never seeds a weapon picked up since the spawn', () => {
      const shotDoc = spawnDoc({ ammoReads: [{ t: 200, ms: 6600, slot: 520, w: 0, mag: 15, res: 45, src: 'kf' }] })
      expect(readHud(prepareHud(shotDoc, 'A', []), 2669, 'en')?.ammo?.mag).toBeUndefined()
      const swapDoc = spawnDoc({
        loadouts: [
          { t: 100, slot: 520, w: ['0x6ACDC44D'], src: 'birth', k: [0] },
          { t: 2376, slot: 530, w: ['0x2B1824D5'], src: 'birth', k: [0] },
        ],
      })
      expect(readHud(prepareHud(swapDoc, 'A', []), 2500, 'en')?.ammo?.mag).toBeUndefined()
    })

    it('leaves a field out when the spawn reads of the film disagree on it', () => {
      const doc = spawnDoc({
        tracks: [
          { slot: 520, xuid: 'B', team: 0, startFrame: 100, endFrame: 400, points: [{ t: 100, x: 0, y: 0 }, { t: 400, x: 0, y: 0 }] },
          { slot: 521, xuid: 'C', team: 0, startFrame: 100, endFrame: 400, points: [{ t: 100, x: 0, y: 0 }, { t: 400, x: 0, y: 0 }] },
          { slot: 530, xuid: 'A', team: 1, startFrame: 2376, endFrame: 2732, points: [{ t: 2376, x: 0, y: 0 }, { t: 2732, x: 0, y: 0 }] },
        ],
        loadouts: [
          { t: 100, slot: 520, w: ['0x6ACDC44D'], src: 'birth', k: [0] },
          { t: 100, slot: 521, w: ['0x6ACDC44D'], src: 'birth', k: [0] },
          { t: 2376, slot: 530, w: ['0x6ACDC44D'], src: 'birth', k: [0] },
        ],
        inventory: [
          { t: 200, slot: 520, d: 0, am: [{ mag: 15, res: 45 }], g: [2] },
          { t: 200, slot: 521, d: 0, am: [{ mag: 15, res: 90 }], g: [2] },
        ],
      })
      const ammo = readHud(prepareHud(doc, 'A', []), 2500, 'en')?.ammo
      expect(ammo?.mag).toBe(15)
      expect(ammo?.res).toBeUndefined()
    })
  })

  describe('the spawn ammo per emplacement, across a switch', () => {
    // Life 520 reads both spawn magazines by keyframe (15 | 45 and 12 | 36); life 530 spawns at
    // 2376 with the same two-weapon loadout and is the one read by the HUD.
    const switchDoc = (extra: Parameters<typeof testReplayDoc>[0] = {}) => testReplayDoc({
      frameIntervalMs: 33,
      tracks: [
        { slot: 520, xuid: 'B', team: 0, startFrame: 100, endFrame: 400, points: [{ t: 100, x: 0, y: 0 }, { t: 400, x: 0, y: 0 }] },
        { slot: 530, xuid: 'A', team: 1, startFrame: 2376, endFrame: 2732, points: [{ t: 2376, x: 0, y: 0 }, { t: 2732, x: 0, y: 0 }] },
      ],
      loadouts: [
        { t: 100, slot: 520, w: ['0x6ACDC44D', '0x2B1824D5'], src: 'birth', k: [0, 1] },
        { t: 2376, slot: 530, w: ['0x6ACDC44D', '0x2B1824D5'], src: 'birth', k: [0, 1] },
      ],
      inventory: [{ t: 200, slot: 520, d: 0, am: [{ mag: 15, res: 45 }, { mag: 12, res: 36 }], g: [2] }],
      ...extra,
    })

    it('shows the secondary its spawn ammo after a switch, with no shot fired', () => {
      const doc = switchDoc({ drawnWeapons: [{ t: 2450, slot: 530, d: 1 }] })
      const source = prepareHud(doc, 'A', [])
      expect(readHud(source, 2400, 'en')?.ammo).toMatchObject({ mag: 15, res: 45 })
      expect(readHud(source, 2500, 'en')?.ammo).toMatchObject({ mag: 12, res: 36 })
    })

    it('keeps the secondary at its spawn ammo after the primary fires, and the primary follows its own read', () => {
      const doc = switchDoc({
        shots: [{ t: 2420, slot: 530, x: 0, y: 0, w: '0x6ACDC44D42C9679F' }],
        ammoReads: [{ t: 2420, ms: 79860, slot: 530, w: 0, mag: 14, res: 44, src: 'delta' }],
        drawnWeapons: [{ t: 2450, slot: 530, d: 1 }],
      })
      const source = prepareHud(doc, 'A', [])
      expect(readHud(source, 2420, 'en')?.ammo?.mag).toBe(14)
      expect(readHud(source, 2500, 'en')?.ammo).toMatchObject({ mag: 12, res: 36 })
    })

    it('shows no spawn ammo for a weapon picked up since the spawn', () => {
      const doc = switchDoc({
        pickups: [{ t: 2440, slot: 530, class: 1, kind: 'weapon', w: '0xAAAA1111' }],
        weaponChanges: [{ t: 2440, slot: 530, kind: 'taken', k: 1, w: '0xAAAA1111' }],
        drawnWeapons: [{ t: 2450, slot: 530, d: 1 }],
      })
      const source = prepareHud(doc, 'A', [])
      const hud = readHud(source, 2500, 'en')
      expect(hud?.weaponId).toBe('0xAAAA1111')
      expect(hud?.ammo?.mag).toBeUndefined()
    })

    // A pickup no weapon change saw carries no emplacement; the game rule places it.
    it('ends only the refilled reserve when the player walks over a weapon he already carries', () => {
      const doc = switchDoc({
        pickups: [{ t: 2420, slot: 530, class: 0, kind: 'weapon', w: '6acdc44d' }],
        drawnWeapons: [{ t: 2450, slot: 530, d: 1 }, { t: 2550, slot: 530, d: 0 }],
      })
      const source = prepareHud(doc, 'A', [])
      expect(readHud(source, 2410, 'en')?.ammo).toMatchObject({ mag: 15, res: 45 })
      expect(readHud(source, 2500, 'en')?.ammo).toMatchObject({ mag: 12, res: 36 })
      // The refill tops up the reserve and keeps the magazine: the spawn magazine stays, the
      // reserve is unknown without the refill's read.
      const refilled = readHud(source, 2600, 'en')?.ammo
      expect(refilled?.mag).toBe(15)
      expect(refilled?.res).toBeUndefined()
    })

    it('completes a refill read, which carries the reserve only, with the spawn magazine', () => {
      const doc = switchDoc({
        pickups: [{ t: 2420, slot: 530, class: 0, kind: 'weapon', w: '6acdc44d' }],
        ammoReads: [{ t: 2420, ms: 79860, slot: 530, w: 0, res: 60, src: 'delta' }],
      })
      expect(readHud(prepareHud(doc, 'A', []), 2500, 'en')?.ammo).toMatchObject({ mag: 15, res: 60 })
    })

    it('ends the in-hand weapon a new weapon replaces, and keeps the holstered one', () => {
      const doc = switchDoc({
        pickups: [{ t: 2420, slot: 530, class: 0, kind: 'weapon', w: 'aaaa1111' }],
        drawnWeapons: [{ t: 2450, slot: 530, d: 1 }, { t: 2550, slot: 530, d: 0 }],
      })
      const source = prepareHud(doc, 'A', [])
      expect(readHud(source, 2500, 'en')?.ammo).toMatchObject({ mag: 12, res: 36 })
      expect(readHud(source, 2600, 'en')?.ammo?.mag).toBeUndefined()
    })

    it('never counts a picked-up weapon with the ammo read while its emplacement was empty', () => {
      const doc = switchDoc({
        loadouts: [
          { t: 100, slot: 520, w: ['0x6ACDC44D', '0x2B1824D5'], src: 'birth', k: [0, 1] },
          { t: 2376, slot: 530, w: ['0x6ACDC44D'], src: 'birth', k: [0] },
        ],
        inventory: [
          { t: 200, slot: 520, d: 0, am: [{ mag: 15, res: 45 }, { mag: 12, res: 36 }], g: [2] },
          { t: 2400, slot: 530, d: 0, am: [{ mag: 15, res: 45 }, { res: 0 }], g: [2] },
        ],
        ammoReads: [
          { t: 2400, ms: 79200, slot: 530, w: 0, mag: 15, res: 45, src: 'kf' },
          { t: 2400, ms: 79200, slot: 530, w: 1, res: 0, src: 'kf' },
        ],
        weaponChanges: [{ t: 2450, slot: 530, kind: 'taken', w: 'aaaa1111', k: 1 }],
        drawnWeapons: [{ t: 2450, slot: 530, d: 1 }],
      })
      const source = prepareHud(doc, 'A', [])
      expect(readHud(source, 2440, 'en')?.ammo).toMatchObject({ mag: 15, res: 45 })
      const hud = readHud(source, 2500, 'en')
      expect(hud?.weaponId).toBe('0xAAAA1111')
      expect(hud?.ammo?.mag).toBeUndefined()
      expect(hud?.ammo?.res).toBeUndefined()
    })

    it('holds the weapon a pickup no weapon change saw put in hand, without the replaced one\'s ammo', () => {
      const doc = switchDoc({
        shots: [{ t: 2400, slot: 530, x: 0, y: 0, w: '0x6ACDC44D42C9679F' }],
        ammoReads: [{ t: 2400, ms: 79200, slot: 530, w: 0, mag: 14, res: 45, src: 'delta' }],
        pickups: [{ t: 2420, slot: 530, class: 0, kind: 'weapon', w: 'aaaa1111' }],
      })
      const source = prepareHud(doc, 'A', [])
      expect(readHud(source, 2410, 'en')).toMatchObject({ weaponId: '0x6ACDC44D', ammo: { mag: 14, res: 45 } })
      const hud = readHud(source, 2500, 'en')
      expect(hud?.weaponId).toBe('0xAAAA1111')
      expect(hud?.ammo?.mag).toBeUndefined()
      expect(hud?.ammo?.res).toBeUndefined()
    })

    it('counts a weapon picked off the ground with the ammo the ground object holds', () => {
      const doc = switchDoc({
        weaponChanges: [{ t: 2440, slot: 530, kind: 'swapped', w: 'aaaa1111', from: '2b1824d5', k: 1 }],
        groundWeapons: [{ t0: 2300, t1: 2440, t1max: 2440, x: 0, y: 0, w: 'aaaa1111', origin: 'dropped', dropper: 520, end: 'pickup', picker: 530, ammo: { mag: 5, res: 27 } }],
        drawnWeapons: [{ t: 2440, slot: 530, d: 1 }],
        shots: [{ t: 2600, slot: 530, x: 0, y: 0, w: '0xAAAA111142C9679F' }],
      })
      const source = prepareHud(doc, 'A', [])
      expect(readHud(source, 2500, 'en')).toMatchObject({ weaponId: '0xAAAA1111', ammo: { mag: 5, res: 27 } })
      // The first shot moves it, and no read of the film says by how much.
      expect(readHud(source, 2601, 'en')?.ammo?.mag).toBeUndefined()
    })

    it('counts a weapon dropped without its ammo with the dropper\'s last read of it', () => {
      const doc = switchDoc({
        tracks: [
          { slot: 520, xuid: 'B', team: 0, startFrame: 100, endFrame: 2300, points: [{ t: 100, x: 0, y: 0 }, { t: 2300, x: 0, y: 0 }] },
          { slot: 530, xuid: 'A', team: 1, startFrame: 2376, endFrame: 2732, points: [{ t: 2376, x: 0, y: 0 }, { t: 2732, x: 0, y: 0 }] },
        ],
        weaponChanges: [
          { t: 1000, slot: 520, kind: 'swapped', w: 'aaaa1111', from: '2b1824d5', k: 1 },
          { t: 2440, slot: 530, kind: 'swapped', w: 'aaaa1111', from: '2b1824d5', k: 1 },
        ],
        ammoReads: [{ t: 1200, ms: 39600, slot: 520, w: 1, mag: 9, res: 18, src: 'delta' }],
        groundWeapons: [{ t0: 2300, t1: 2440, t1max: 2440, x: 0, y: 0, w: 'aaaa1111', origin: 'dropped', dropper: 520, end: 'pickup', picker: 530 }],
        drawnWeapons: [{ t: 2440, slot: 530, d: 1 }],
      })
      expect(readHud(prepareHud(doc, 'A', []), 2500, 'en')?.ammo).toMatchObject({ mag: 9, res: 18 })
    })

    it('counts a weapon fresh from a pad with what the film reads at its pad pickups', () => {
      const doc = switchDoc({
        weaponPads: [{ weapon: '0xAAAA1111', x: 0, y: 0, presence: [], spawns: [] }],
        padPickups: [
          { pad: 0, t: 150, tLow: 140, tHigh: 160, xuid: 'B' },
          { pad: 0, t: 2440, tLow: 2430, tHigh: 2450, xuid: 'A' },
        ],
        weaponChanges: [
          { t: 150, slot: 520, kind: 'swapped', w: 'aaaa1111', from: '2b1824d5', k: 1 },
          { t: 2440, slot: 530, kind: 'swapped', w: 'aaaa1111', from: '2b1824d5', k: 1 },
        ],
        ammoReads: [{ t: 150, ms: 4950, slot: 520, w: 1, mag: 20, res: 40, src: 'delta' }],
        drawnWeapons: [{ t: 2440, slot: 530, d: 1 }],
      })
      expect(readHud(prepareHud(doc, 'A', []), 2500, 'en')?.ammo).toMatchObject({ mag: 20, res: 40 })
      // A pickup the film links to neither a ground object nor a pad stays blank.
      const unlinked = switchDoc({ weaponChanges: [{ t: 2440, slot: 530, kind: 'swapped', w: 'aaaa1111', from: '2b1824d5', k: 1 }], drawnWeapons: [{ t: 2440, slot: 530, d: 1 }] })
      expect(readHud(prepareHud(unlinked, 'A', []), 2500, 'en')?.ammo?.mag).toBeUndefined()
    })

    it('keeps the carried weapon when a new weapon fills the empty emplacement', () => {
      const doc = switchDoc({
        loadouts: [
          { t: 100, slot: 520, w: ['0x6ACDC44D', '0x2B1824D5'], src: 'birth', k: [0, 1] },
          { t: 2376, slot: 530, w: ['0x6ACDC44D'], src: 'birth', k: [0] },
        ],
        pickups: [{ t: 2420, slot: 530, class: 0, kind: 'weapon', w: 'aaaa1111' }],
      })
      expect(readHud(prepareHud(doc, 'A', []), 2500, 'en')?.ammo).toMatchObject({ mag: 15, res: 45 })
    })
  })
})

describe('HUD 3D score banner: team order', () => {
  const docTwoTeams = (me: number) =>
    testReplayDoc({
      scoreTimeline: {
        teams: [
          { teamId: 0, rounds: [{ round: 0, points: [{ t: 0, v: 0 }, { t: 100, v: 43 }] }], total: [{ t: 0, v: 0 }, { t: 100, v: 43 }] },
          { teamId: 1, rounds: [{ round: 0, points: [{ t: 0, v: 0 }, { t: 100, v: 30 }] }], total: [{ t: 0, v: 0 }, { t: 100, v: 30 }] },
        ],
        players: [],
      },
      roster: [
        { filmIndex: 0, xuid: 'a1', name: 'Alpha', team: me },
        { filmIndex: 1, xuid: 'b1', name: 'Bravo', team: 1 - me },
      ],
    })

  it('puts the ally on the left when the followed player is team 0', () => {
    const reading = readScoreHud(prepareHud(docTwoTeams(0), 'a1', []), 150)
    expect(reading?.allyOnLeft).toBe(true)
    expect(reading?.ally.teamId).toBe(0)
    expect(reading?.enemy.teamId).toBe(1)
  })

  it('puts the enemy on the left when the followed player is team 1', () => {
    const reading = readScoreHud(prepareHud(docTwoTeams(1), 'a1', []), 150)
    expect(reading?.allyOnLeft).toBe(false)
    expect(reading?.ally.teamId).toBe(1)
    expect(reading?.enemy.teamId).toBe(0)
  })

  it('keeps the ally on the left when team ids are unknown or equal', () => {
    expect(allyOnLeft(null, 1)).toBe(true)
    expect(allyOnLeft(0, null)).toBe(true)
    expect(allyOnLeft(3, 3)).toBe(true)
  })
})

describe('HUD 3D kill popup', () => {
  const doc = () => testReplayDoc({ frameIntervalMs: 1000 })

  const kill = (replayMs: number, xuid = 'A', medals: { name: string }[] = []) => ({
    replayMs,
    tMs: replayMs,
    xuid,
    victimXuid: 'B',
    victimGamertag: 'Bravo',
    teamID: 0,
    weaponKey: '',
    weaponLabel: '',
    weaponImageUrl: '',
    weaponTinted: false,
    assistState: '' as const,
    assistGamertag: '',
    assistTeamID: null,
    killerDamagePct: null,
    assistDamagePct: null,
    medals: medals.map((m) => ({ tMs: replayMs, xuid, gamertag: xuid, name: m.name, label: m.name, description: '', imageUrl: '' })),
  })

  it('shows the followed player\'s kill at its frame and drops it after the window', () => {
    const source = prepareHud(doc(), 'A', [kill(1000)])
    expect(readKillPopups(source, 1).map((p) => p.kill.replayMs)).toEqual([1000])
    expect(readKillPopups(source, 0)).toEqual([])
    expect(readKillPopups(source, 1 + KILL_POPUP_SECONDS)).toEqual([])
  })

  it('holds opacity at 1 until the last second, then fades linearly', () => {
    const source = prepareHud(doc(), 'A', [kill(1000)])
    expect(readKillPopups(source, 3)[0].opacity).toBe(1)
    expect(readKillPopups(source, 4.5)[0].opacity).toBe(0.5)
  })

  it('never imports a kill from another player', () => {
    const source = prepareHud(doc(), 'A', [kill(1000, 'C')])
    expect(readKillPopups(source, 2)).toEqual([])
  })

  it('never imports a kill before its time', () => {
    const source = prepareHud(doc(), 'A', [kill(5000)])
    expect(readKillPopups(source, 4)).toEqual([])
  })

  it('shows two recent kills, newest first, and drops a third older one', () => {
    const source = prepareHud(doc(), 'A', [kill(1000), kill(2000), kill(3000)])
    expect(readKillPopups(source, 3).map((p) => p.kill.replayMs)).toEqual([3000, 2000])
  })

  it('carries the kill\'s medals in feed order', () => {
    const source = prepareHud(doc(), 'A', [kill(1000, 'A', [{ name: 'Double Kill' }, { name: 'Perfect' }])])
    expect(readKillPopups(source, 2)[0].kill.medals.map((m) => m.name)).toEqual(['Double Kill', 'Perfect'])
  })
})

describe('HUD 3D kill feed', () => {
  const doc = () => testReplayDoc({ frameIntervalMs: 1000 })

  const kill = (replayMs: number) => ({
    replayMs,
    tMs: replayMs,
    xuid: 'A',
    victimXuid: 'B',
    victimGamertag: 'B',
    teamID: 0,
    weaponKey: '',
    weaponLabel: '',
    weaponImageUrl: '',
    weaponTinted: false,
    assistState: '' as const,
    assistGamertag: '',
    assistTeamID: null,
    killerDamagePct: null,
    assistDamagePct: null,
    medals: [],
  })

  it('bounds the feed to four entries, fades the last second, and reads backwards', () => {
    const source = prepareHud(doc(), 'A', [kill(4000), kill(0), kill(1000), kill(2000), kill(3000)])
    expect(readKillFeed(source, 4).map((e) => e.kill.replayMs)).toEqual([1000, 2000, 3000, 4000])
    expect(readKillFeed(source, 6.5)[0]).toMatchObject({ opacity: 0.5, involved: true })
    expect(readKillFeed(source, 6).map((e) => e.kill.replayMs)).toEqual([1000, 2000, 3000, 4000])
    expect(readKillFeed(source, 0).map((e) => e.kill.replayMs)).toEqual([0])
  })
})

describe('HUD 3D score banner: enemy bar first when followed player is team 1', () => {
  it('places the enemy bar before the ally bar for a team-1 viewer', () => {
    const doc = testReplayDoc({
      tracks: [{ slot: 512, xuid: 'A', team: -1, startFrame: 0, endFrame: 10, points: [{ t: 0, x: 0, y: 0 }] }],
      scoreTimeline: {
        teams: [
          { teamId: 0, total: [{ t: 0, v: 0 }, { t: 50, v: 7 }] },
          { teamId: 1, total: [{ t: 0, v: 0 }, { t: 50, v: 3 }] },
        ],
        players: [],
      },
      roster: [
        { filmIndex: 0, xuid: 'A', name: 'Alpha', team: 1 },
        { filmIndex: 1, xuid: 'B', name: 'Bravo', team: 0 },
      ],
    })
    const source = prepareHud(doc, 'A', [])
    const reading = readScoreHud(source, 5)
    expect(reading?.allyOnLeft).toBe(false)
    expect(reading?.ally.teamId).toBe(1)
    expect(reading?.enemy.teamId).toBe(0)
  })
})

describe('HUD 3D at the 60 fps export steps (half film frames)', () => {
  // A ~30 Hz film, as Halo's (33.3 ms per frame): the 60 fps export samples it at half frames.
  const doc = () => testReplayDoc({ frameIntervalMs: 100 / 3, frameCount: 400 })
  const kill = (replayMs: number, xuid: string, victimXuid: string) => ({
    replayMs, tMs: replayMs, xuid, victimXuid, victimGamertag: victimXuid, teamID: 0,
    weaponKey: '', weaponLabel: '', weaponImageUrl: '', weaponTinted: false,
    assistState: '' as const, assistGamertag: '', assistTeamID: null, killerDamagePct: null, assistDamagePct: null, medals: [],
  })
  // Two kills 10 ms apart (closer than one 16.7 ms step), one on a half frame, one past the clip.
  const kills = [kill(1000, 'A', 'B'), kill(1010, 'C', 'D'), kill(2016.6, 'A', 'E'), kill(20_000, 'A', 'F')]
  const plan = buildExportPlan({ startFrame: 0, endFrame: 300 }, doc(), 60)
  const sampleMs = (i: number) => frameToMs(plan.frames[i], doc())

  it('each kill enters the feed exactly once, at the first sample at or after it, and stays contiguous', () => {
    const source = prepareHud(doc(), 'A', kills)
    const seen = new Map<number, number[]>()
    plan.frames.forEach((frame, i) => {
      const feed = readKillFeed(source, frame).map((e) => e.kill.replayMs)
      // No kill twice in one frame's feed.
      expect(new Set(feed).size).toBe(feed.length)
      for (const ms of feed) seen.set(ms, [...(seen.get(ms) ?? []), i])
    })
    for (const k of kills.slice(0, 3)) {
      const at = seen.get(k.replayMs) ?? []
      const first = plan.frames.findIndex((_, i) => sampleMs(i) >= k.replayMs - 1e-6)
      expect(at[0]).toBe(first)
      // One run of consecutive samples: never shown, hidden, then shown again.
      expect(at).toEqual(at.map((_, j) => first + j))
    }
    // The kill past the clip's end is never shown.
    expect(seen.has(20_000)).toBe(false)
  })

  it('the followed player\'s kill popups follow the same rule', () => {
    const source = prepareHud(doc(), 'A', kills)
    const runs = new Map<number, number[]>()
    plan.frames.forEach((frame, i) => {
      for (const p of readKillPopups(source, frame)) runs.set(p.kill.replayMs, [...(runs.get(p.kill.replayMs) ?? []), i])
    })
    for (const ms of [1000, 2016.6]) {
      const at = runs.get(ms) ?? []
      expect(at.length).toBeGreaterThan(0)
      expect(at).toEqual(at.map((_, j) => at[0] + j))
    }
    // Not the followed player's kill: no popup.
    expect(runs.has(1010)).toBe(false)
  })

  it('a reading depends on the frame alone: the same sample read twice, in any order, is identical', () => {
    const source = prepareHud(doc(), 'A', kills)
    const forward = plan.frames.map((f) => readKillFeed(source, f).map((e) => e.kill.replayMs))
    const backward = [...plan.frames].reverse().map((f) => readKillFeed(source, f).map((e) => e.kill.replayMs)).reverse()
    expect(backward).toEqual(forward)
  })
})

describe('HUD 3D weapon corner: away weapon, one grenade box, name tag', () => {
  // A life with a two-weapon loadout, read at its spawn (100 ms per frame).
  const cornerDoc = (extra: Parameters<typeof testReplayDoc>[0] = {}) => testReplayDoc({
    frameIntervalMs: 100,
    tracks: [{ slot: 530, xuid: 'A', team: 1, startFrame: 20, endFrame: 400, points: [{ t: 20, x: 0, y: 0 }, { t: 400, x: 0, y: 0 }] }],
    loadouts: [{ t: 20, slot: 530, w: ['0x6ACDC44D', '0x2B1824D5'], src: 'birth', k: [0, 1] }],
    inventory: [{ t: 20, slot: 530, d: 0, am: [{ mag: 13, res: 54 }, { mag: 30, res: 90 }], g: [2] }],
    weaponLabels: {
      '0x6ACDC44D': { en: 'Rifle', fr: 'Rifle', img: '/jeu/contour-01.png' },
      '0x2B1824D5': { en: 'Pistol', fr: 'Pistol', img: '/jeu/contour-02.png' },
    },
    grenadeLabels: [{ en: 'Frag', fr: 'Frag' }, { en: 'Plasma', fr: 'Plasma' }],
    ...extra,
  })

  it('reads the away weapon as the other emplacement, and a selector flip trades the two', () => {
    const doc = cornerDoc()
    expect(weaponInHand(doc, 530, 30)?.id).toBe('0x6ACDC44D')
    expect(weaponAway(doc, 530, 30)).toEqual({ id: '0x2B1824D5', weaponSlot: 1 })
    expect(readHud(prepareHud(doc, 'A', []), 30, 'en')?.away).toEqual({ id: '0x2B1824D5', label: expect.objectContaining({ en: 'Pistol' }), weaponSlot: 1 })

    const flipped = cornerDoc({ drawnWeapons: [{ t: 50, slot: 530, d: 1 }] })
    expect(weaponInHand(flipped, 530, 60)?.id).toBe('0x2B1824D5')
    expect(weaponAway(flipped, 530, 60)).toEqual({ id: '0x6ACDC44D', weaponSlot: 0 })
    expect(readHud(prepareHud(flipped, 'A', []), 60, 'en')?.away?.id).toBe('0x6ACDC44D')
  })

  it('shows one grenade box: the read selection, the deduced single type, frag when indeterminate, and rank 0 without counters', () => {
    const read = cornerDoc({ inventory: [{ t: 20, slot: 530, d: 0, am: [{ mag: 13, res: 54 }, { mag: 30, res: 90 }], g: [1, 3], gs: 1 }] })
    expect(readHud(prepareHud(read, 'A', []), 30, 'en')?.grenade).toMatchObject({ rank: 1, name: 'Plasma', count: 3 })

    const deduced = cornerDoc({ inventory: [{ t: 20, slot: 530, d: 0, am: [{ mag: 13, res: 54 }, { mag: 30, res: 90 }], g: [0, 3] }] })
    expect(readHud(prepareHud(deduced, 'A', []), 30, 'en')?.grenade).toMatchObject({ rank: 1, name: 'Plasma', count: 3 })

    const indeterminate = cornerDoc({ inventory: [{ t: 20, slot: 530, d: 0, am: [{ mag: 13, res: 54 }, { mag: 30, res: 90 }], g: [2, 3] }] })
    expect(readHud(prepareHud(indeterminate, 'A', []), 30, 'en')?.grenade).toMatchObject({ rank: 0, name: 'Frag', count: 2 })

    // Indeterminate without frags: the lowest carried rank.
    const noFrag = cornerDoc({ inventory: [{ t: 20, slot: 530, d: 0, am: [{ mag: 13, res: 54 }, { mag: 30, res: 90 }], g: [0, 3, 1] }] })
    expect(readHud(prepareHud(noFrag, 'A', []), 30, 'en')?.grenade).toMatchObject({ rank: 1, name: 'Plasma', count: 3 })

    const noCounters = cornerDoc({ inventory: [{ t: 20, slot: 530, d: 0, am: [{ mag: 13, res: 54 }, { mag: 30, res: 90 }], g: [] }] })
    expect(readHud(prepareHud(noCounters, 'A', []), 30, 'en')?.grenade).toMatchObject({ rank: 0, name: 'Frag', count: 0 })
  })

  it('holds the last read grenade selection through a delta read that carries no selector', () => {
    // Live Fire 07157ce5 slot 596: frag read selected with two types carried, then a frag throw
    // arrives as a delta with no selector. The box keeps frag; it only changes on a new read.
    const doc = cornerDoc({ grenadeReads: [
      { t: 20, slot: 530, g: [2, 1], gs: 0, src: 'kf' },
      { t: 50, slot: 530, g: [1, 1], src: 'delta' },
    ] })
    expect(readHud(prepareHud(doc, 'A', []), 60, 'en')?.grenade).toMatchObject({ rank: 0, name: 'Frag', count: 1 })

    // Never across lives: a plasma selector read before this life (frame 10, the life starts at
    // 20) does not carry over; the delta's selection stays indeterminate and shows as frag.
    const otherLife = cornerDoc({ grenadeReads: [
      { t: 10, slot: 530, g: [0, 2], gs: 1, src: 'kf' },
      { t: 50, slot: 530, g: [1, 1], src: 'delta' },
    ] })
    expect(readHud(prepareHud(otherLife, 'A', []), 60, 'en')?.grenade).toMatchObject({ rank: 0, name: 'Frag', count: 1 })
  })

  it('builds each slot\'s change list from that slot\'s events alone', () => {
    // Two lives, two-weapon loadouts; each slot has its own selector flip, at a different frame.
    const doc = cornerDoc({
      tracks: [
        { slot: 530, xuid: 'A', team: 1, startFrame: 20, endFrame: 400, points: [{ t: 20, x: 0, y: 0 }, { t: 400, x: 0, y: 0 }] },
        { slot: 540, xuid: 'B', team: 1, startFrame: 20, endFrame: 400, points: [{ t: 20, x: 0, y: 0 }, { t: 400, x: 0, y: 0 }] },
      ],
      loadouts: [
        { t: 20, slot: 530, w: ['0x6ACDC44D', '0x2B1824D5'], src: 'birth', k: [0, 1] },
        { t: 20, slot: 540, w: ['0x2B1824D5', '0x6ACDC44D'], src: 'birth', k: [0, 1] },
      ],
      drawnWeapons: [{ t: 50, slot: 530, d: 1 }, { t: 80, slot: 540, d: 1 }],
    })
    expect(handChangeAt(doc, 530, 100)).toBe(50)
    expect(handChangeAt(doc, 540, 100)).toBe(80)
    // Slot 540 knows nothing of slot 530's flip, and vice versa.
    expect(handChangeAt(doc, 540, 60)).toBeNull()
    expect(handChangeAt(doc, 530, 40)).toBeNull()
  })

  it('dates the name tag by the latest in-hand change within the life, and fades it on the frame', () => {
    const doc = cornerDoc({ drawnWeapons: [{ t: 50, slot: 530, d: 1 }] })
    // No change yet: no tag, at the spawn and before the flip.
    expect(handChangeAt(doc, 530, 30)).toBeNull()
    expect(readHud(prepareHud(doc, 'A', []), 30, 'en')?.nameTag).toBeNull()
    // At the flip: full opacity, the in-hand weapon's name, uppercase.
    expect(handChangeAt(doc, 530, 60)).toBe(50)
    expect(readHud(prepareHud(doc, 'A', []), 50, 'en')?.nameTag).toEqual({ text: 'PISTOL', opacity: 1 })
    // 1.2 s after the flip (frame 62): between 0 and 1.
    const mid = readHud(prepareHud(doc, 'A', []), 62, 'en')?.nameTag
    expect(mid?.text).toBe('PISTOL')
    expect(mid?.opacity).toBeCloseTo(1 - (1200 - NAME_TAG_HOLD_MS) / (NAME_TAG_TOTAL_MS - NAME_TAG_HOLD_MS))
    // 2 s after the flip (frame 70): gone.
    expect(readHud(prepareHud(doc, 'A', []), 70, 'en')?.nameTag).toBeNull()
  })

  it('keeps a life\'s spawn without a name tag when the hand only changes into the next life', () => {
    // The flip at frame 420 sits in a life that starts at 420: frame 420 and 419 are not the
    // same life, so the change frames stay out of the list.
    const doc = testReplayDoc({
      frameIntervalMs: 100,
      tracks: [
        { slot: 530, xuid: 'A', team: 1, startFrame: 20, endFrame: 100, points: [{ t: 20, x: 0, y: 0 }, { t: 100, x: 0, y: 0 }] },
        { slot: 540, xuid: 'A', team: 1, startFrame: 420, endFrame: 500, points: [{ t: 420, x: 0, y: 0 }, { t: 500, x: 0, y: 0 }] },
      ],
      loadouts: [
        { t: 20, slot: 530, w: ['0x6ACDC44D', '0x2B1824D5'], src: 'birth', k: [0, 1] },
        { t: 420, slot: 540, w: ['0x6ACDC44D', '0x2B1824D5'], src: 'birth', k: [0, 1] },
      ],
      inventory: [{ t: 20, slot: 530, d: 0, am: [{ mag: 13, res: 54 }], g: [2] }],
      weaponLabels: { '0x6ACDC44D': { en: 'Rifle', fr: 'Rifle', img: '/jeu/contour-01.png' }, '0x2B1824D5': { en: 'Pistol', fr: 'Pistol', img: '/jeu/contour-02.png' } },
      drawnWeapons: [{ t: 420, slot: 540, d: 1 }],
    })
    expect(handChangeAt(doc, 540, 430)).toBeNull()
    expect(readHud(prepareHud(doc, 'A', []), 430, 'en')?.nameTag).toBeNull()
  })

  it('holds the tag opacity at 1 for the first half second, then fades linearly to 0 at two seconds', () => {
    expect(nameTagOpacity(-1)).toBeNull()
    expect(nameTagOpacity(0)).toBe(1)
    expect(nameTagOpacity(NAME_TAG_HOLD_MS)).toBe(1)
    expect(nameTagOpacity(1200)).toBeCloseTo(1 - 700 / 1500)
    expect(nameTagOpacity(NAME_TAG_TOTAL_MS)).toBeNull()
  })
})

describe('comboScoreAt (the personal feed score)', () => {
  // Frames are milliseconds here (msOf = identity): a kill (+100) at 1000, an assist (+50) at 2500,
  // then a kill alone at 9000.
  const pts = [{ t: 1000, v: 100 }, { t: 2500, v: 150 }, { t: 9000, v: 250 }]
  const msOf = (f: number) => f
  it('shows nothing before the first award', () => {
    expect(comboScoreAt(pts, 999, msOf)).toBeNull()
  })
  it('sums the awards that follow each other within the window', () => {
    expect(comboScoreAt(pts, 1000, msOf)?.total).toBe(100)
    expect(comboScoreAt(pts, 2600, msOf)?.total).toBe(150)
  })
  it('goes COMBO_SCORE_MS after the last award, fading over its last second', () => {
    expect(comboScoreAt(pts, 2500 + COMBO_SCORE_MS - 500, msOf)?.opacity).toBeCloseTo(0.5)
    expect(comboScoreAt(pts, 2500 + COMBO_SCORE_MS, msOf)).toBeNull()
  })
  it('starts a new combo after a gap', () => {
    expect(comboScoreAt(pts, 9100, msOf)).toEqual({ total: 100, opacity: 1 })
  })
})

describe('roundClockMsAt (the HUD round clock read from the film\'s own roundClock layer)', () => {
  // Points at document frames 0, 300, 600 (frame interval does not matter here, t is the raw frame axis).
  const pt = (t: number, remainingS: number, limitS: number, rate: number) => ({ t, remainingS, limitS, rate })
  it('without roundClock, falls back to the computed clock (caller handles the null)', () => {
    expect(roundClockMsAt(undefined, 0)).toBeNull()
    expect(roundClockMsAt({ points: [], overtime: [] }, 0)).toBeNull()
  })
  it('running: counts down between change points, held at the last known value', () => {
    const rc: ReplayRoundClockReady = { points: [pt(0, 180, 180, 6), pt(600, 120, 180, 6)], overtime: [] }
    expect(roundClockMsAt(rc, 0)).toBe(180_000)
    expect(roundClockMsAt(rc, 300)).toBe(180_000) // held until the next point, no interpolation
    expect(roundClockMsAt(rc, 600)).toBe(120_000)
  })
  it('stopped: the value holds across a stopped span (rate 1)', () => {
    const rc: ReplayRoundClockReady = { points: [pt(0, 150, 180, 6), pt(200, 100, 180, 1), pt(400, 100, 180, 1), pt(600, 90, 180, 6)], overtime: [] }
    expect(roundClockMsAt(rc, 300)).toBe(100_000)
    expect(roundClockMsAt(rc, 599)).toBe(100_000)
  })
  it('before the first point: the first point\'s limit (as remaining)', () => {
    const rc: ReplayRoundClockReady = { points: [pt(100, 180, 180, 6)], overtime: [] }
    expect(roundClockMsAt(rc, 0)).toBe(180_000)
  })
  it('a new round: the value jumps back up to the limit', () => {
    const rc: ReplayRoundClockReady = { points: [pt(0, 5, 180, 6), pt(50, 0, 180, 6), pt(60, 180, 180, 6)], overtime: [] }
    expect(roundClockMsAt(rc, 50)).toBe(0)
    expect(roundClockMsAt(rc, 60)).toBe(180_000)
  })
  it('overtime: shown only once the main clock STOPS (rate 1), not merely while it reads 0 running', () => {
    // The main clock parks at rate 1 once it hits 0 (CONFIRMED pattern, the CTF overtime film below);
    // while it is still rate 6 at 0 (should not happen on a real film, but the rule is rate-gated,
    // not value-gated) the overtime clock does not show yet.
    const rc: ReplayRoundClockReady = { points: [pt(0, 60, 60, 6), pt(100, 0, 60, 1)], overtime: [pt(100, 60, 60, 6), pt(130, 45, 60, 6)] }
    expect(roundClockMsAt(rc, 99)).toBe(60_000) // main still counting, no overtime yet
    expect(roundClockMsAt(rc, 100)).toBe(60_000) // main stopped at 0, overtime's first point shown
    expect(roundClockMsAt(rc, 130)).toBe(45_000)
  })
  it('main at 0, stopped, with no overtime points: shows 0', () => {
    const rc: ReplayRoundClockReady = { points: [pt(0, 0, 60, 1)], overtime: [] }
    expect(roundClockMsAt(rc, 0)).toBe(0)
  })
  it('main RUNNING at a value: never shows overtime even if an overtime point exists at or before the frame (a later round after overtime)', () => {
    const rc: ReplayRoundClockReady = { points: [pt(0, 60, 60, 1), pt(10, 300, 300, 6)], overtime: [pt(0, 60, 60, 6)] }
    expect(roundClockMsAt(rc, 10)).toBe(300_000)
  })
  describe('the CTF 3-Captures overtime film (id prefix 4cfc34a9, ending regulation 2-2, CONFIRMED frames)', () => {
    const rc: ReplayRoundClockReady = {
      points: [
        pt(0, 720, 720, 6),
        pt(22504, 0, 720, 6),
        pt(22519, 0, 720, 1), // main stops, parked at 0
        pt(23725, 720, 720, 1), // main jumps back to the limit and stays parked (rate 1) for the rest of the film
      ],
      overtime: [
        pt(23725, 300, 300, 1), // overtime's first point, same frame as the main's park-at-limit jump
        pt(23819, 300, 300, 6), // overtime starts running
      ],
    }
    it('main clock, still running, before it hits 0', () => {
      expect(roundClockMsAt(rc, 22000)).toBe(720_000 - 0) // held at the last point (0, 720) until 22504
    })
    it('main clock reads 0 and is stopped, before overtime opens', () => {
      expect(roundClockMsAt(rc, 22600)).toBe(0)
    })
    it('at the park/overtime-open frame: overtime is shown (300), not the parked main (720)', () => {
      expect(roundClockMsAt(rc, 23725)).toBe(300_000)
    })
    it('overtime running value after it starts', () => {
      expect(roundClockMsAt(rc, 23900)).toBe(300_000) // held at the 23819 point until the next overtime step
    })
    it('a later overtime value (near end of film, about frame 30000: still the overtime clock)', () => {
      expect(roundClockMsAt(rc, 30000)).toBe(300_000) // no further overtime points in this synthetic series: held
    })
  })
})

describe('awayWeaponLayout (the away weapon in the weapon corner)', () => {
  it('draws the away icon at the weapon slot screen\'s 0.48 / 0.8 of the in-hand box, same aspect', () => {
    const { icon } = awayWeaponLayout([3.6, 1.45])
    expect(WEAPON_SLOT_ICON.awayScale / WEAPON_SLOT_ICON.activeScale).toBeCloseTo(0.6)
    expect(icon[0]).toBeCloseTo(2.16)
    expect(icon[1]).toBeCloseTo(0.87)
    expect(icon[0] / icon[1]).toBeCloseTo(3.6 / 1.45)
    expect(HUD_CORNER.awayIcon).toEqual(icon)
  })
  it('puts its right edge the slot\'s 300 Res4k units left of the corner\'s right edge', () => {
    // 94 x 0.9 units of ability slot = 1.06 em: 79.8 units per em, so 300 units = 3.76 em.
    expect(HUD_CORNER_UNITS_PER_EM).toBeCloseTo(79.81, 1)
    expect(awayWeaponLayout([3.6, 1.45]).right).toBeCloseTo(3.759, 2)
    expect(HUD_CORNER.awayRight).toBeCloseTo(3.759, 2)
  })
})

describe('weaponArtSize (an atlas icon at its bitmap own size)', () => {
  const U = HUD_CORNER_UNITS_PER_EM
  it('draws the crop one Res4k unit per texel at the icon box scale, in corner ems', () => {
    // BR75 hudline-01 crop 329 x 111, in hand (0.8) and away (0.48).
    expect(weaponArtSize({ w: 329, h: 111 }, WEAPON_SLOT_ICON.activeScale)).toEqual([329 * 0.8 / U, 111 * 0.8 / U])
    expect(weaponArtSize({ w: 329, h: 111 }, WEAPON_SLOT_ICON.awayScale)).toEqual([329 * 0.48 / U, 111 * 0.48 / U])
  })
  it('keeps each weapon its own size: a pistol is far narrower than a rifle', () => {
    const rifle = weaponArtSize({ w: 329, h: 111 }, 0.8)!
    const pistol = weaponArtSize({ w: 136, h: 106 }, 0.8)!
    expect(pistol[0] / rifle[0]).toBeCloseTo(136 / 329)
    expect(pistol[1] / rifle[1]).toBeCloseTo(106 / 111)
  })
  it('is null without a known size, so the caller fits the box', () => {
    expect(weaponArtSize(null, 0.8)).toBeNull()
    expect(weaponArtSize({ w: 0, h: 10 }, 0.8)).toBeNull()
  })
})

describe('the ability slots in corner ems (one units rule)', () => {
  it('sizes both slots from the slot screen: 150 x 94 at 0.9, overlapping by the -20 gutter', () => {
    expect(HUD_CORNER.slotHeight).toBeCloseTo(1.06)
    expect(HUD_CORNER.grenadeSlotWidth).toBeCloseTo(cornerEm(135))
    expect(HUD_CORNER.equipmentSlotWidth).toBe(HUD_CORNER.grenadeSlotWidth)
    expect(HUD_CORNER.slotGutter).toBeCloseTo(cornerEm(ABILITY_SLOT.gutter))
    expect(HUD_CORNER.slotGutter).toBeLessThan(0)
  })
  it('fits the grenade glyph to 75 and the equipment glyph to 90 units, at the slot scale', () => {
    expect(HUD_CORNER.grenadeIcon[0]).toBeCloseTo(cornerEm(67.5))
    expect(HUD_CORNER.equipmentIcon[0]).toBeCloseTo(cornerEm(81))
  })
})

describe('grenade slot markers (one per type carried, the shown one bright)', () => {
  it('draws one marker with one type carried', () => {
    expect(grenadeMarkersFrom([2, 0, 0, 0], 0)).toEqual([{ rank: 0, selected: true }])
  })
  it('draws two once a second type is picked up, the selected first, the other dim', () => {
    expect(grenadeMarkersFrom([2, 2, 0, 0], 0)).toEqual([{ rank: 0, selected: true }, { rank: 1, selected: false }])
    // After switching to plasma: the first dim, the second bright.
    expect(grenadeMarkersFrom([2, 2, 0, 0], 1)).toEqual([{ rank: 0, selected: false }, { rank: 1, selected: true }])
  })
  it('follows the film selector through grenadeHudFrom, and draws none with nothing carried', () => {
    expect(grenadeHudFrom({ g: [2, 2], gs: 1, age: 0 }, undefined, 'en').markers).toEqual([{ rank: 0, selected: false }, { rank: 1, selected: true }])
    expect(grenadeHudFrom({ g: [0, 0], age: 0 }, undefined, 'en').markers).toEqual([])
    expect(grenadeHudFrom(null, undefined, 'en').markers).toEqual([])
  })
})
